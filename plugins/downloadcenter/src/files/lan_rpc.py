"""Opt-in HTTP JSON-RPC LAN listener; the aria2 core stays on loopback."""
import contextlib
import copy
import fcntl
import hashlib
import hmac
import http.client
import ipaddress
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from download_lib import DownloadError, atomic_json
from event_wait import Events
from lan_network import PRIVATE_NETWORKS, LanNotReady, discover_lan
from openlist_gateway import Gateway, client_allowed, map_path, safe_mkdir
from plugin_paths import MaintenanceBusy, plugin_activity
from runtime_lock import open_lock


INTERFACES = {
    'aria2': ('aria2-lan.json', 'rpc.port', '/jsonrpc'),
    'qbittorrent': ('openlist-lan.json', 'openlist.port', '/'),
}
LAN_STATE = 'lan-listeners.json'


def read_config(m, filename):
    try:
        raw = (m.var / filename).read_bytes()
    except FileNotFoundError:
        return None, None
    return raw, hashlib.sha256(raw).hexdigest()


def parse_lan_config(value):
    address = ipaddress.IPv4Address(value['address'])
    if not any(address in block for block in PRIVATE_NETWORKS):
        raise ValueError('局域网接口需要使用 NAS 的私有 IPv4 地址')
    networks = [ipaddress.IPv4Network(network) for network in value['allowedNetworks']]
    if not networks or not all(any(network.subnet_of(block) for block in PRIVATE_NETWORKS) for network in networks):
        raise ValueError('请明确填写允许访问的私有 IPv4 网段')
    return str(address), networks


def resolve_config(raw):
    value = json.loads(raw)
    if isinstance(value, dict) and value.get('mode') == 'auto':
        config = discover_lan()
        if config is None:
            raise LanNotReady('等待 NAS 获取局域网 IPv4 地址')
        return config
    return parse_lan_config(value)


def applied_states(m, pid):
    if not pid:
        return {}
    try:
        view = json.loads((m.runtime / LAN_STATE).read_bytes())
        if view['pid'] == pid:
            return view['interfaces']
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return {}


def save(m, data):
    from service import live

    interface = data.get('interface')
    enabled = data.get('enabled')
    if not isinstance(interface, str) or interface not in INTERFACES or type(enabled) is not bool:
        raise DownloadError('局域网接口设置无效')
    config = m.var / INTERFACES[interface][0]
    value = {'mode': 'auto'}
    if enabled and ('address' in data or 'allowedNetworks' in data):
        address = data.get('address')
        networks = data.get('allowedNetworks')
        if (not isinstance(address, str) or not isinstance(networks, list)
                or not all(isinstance(network, str) for network in networks)):
            raise DownloadError('请填写 NAS 的 IPv4 地址和允许访问的网段')
        try:
            address, networks = parse_lan_config({'address': address, 'allowedNetworks': networks})
        except ValueError as error:
            raise DownloadError('请填写有效的私有 IPv4 地址和网段，例如 192.168.1.20 和 192.168.1.0/24') from error
        value = {'address': address, 'allowedNetworks': [str(network) for network in networks]}

    m.ready()
    with open_lock(m.var / 'lan-settings.lock') as settings, \
            open_lock(m.var / 'core-update.lock') as core, open_lock(m.var / 'lifecycle.lock') as lifecycle:
        fcntl.flock(settings, fcntl.LOCK_EX)
        for lock in (core, lifecycle):
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as error:
                raise DownloadError('服务正在切换或更新，请稍后再试') from error
        if enabled:
            if config.is_symlink():
                raise DownloadError('局域网配置路径无效')
            atomic_json(config, value)
        else:
            config.unlink(missing_ok=True)
        _, revision = read_config(m, config.name)
        pid = live(m)
        # Wait on the LAN worker's acknowledgement only. Never signal a core or
        # take the task mutation lock as part of an interface change.
        deadline = time.monotonic() + 3
        while pid and time.monotonic() < deadline:
            applied = applied_states(m, pid).get(interface)
            if applied and applied['revision'] == revision:
                break
            time.sleep(.05)
        row = status(m, live(m))[interface]
    message = '局域网访问已开启' if row['listening'] else '局域网访问已关闭'
    if row.get('pending'):
        message = '设置已保存，正在应用局域网设置'
    elif row.get('awaitingNetwork'):
        message = '设置已保存，等待 NAS 获取局域网地址'
    elif row.get('bindFailed'):
        message = '设置已保存，局域网端口暂未监听，正在重试'
    elif enabled and not row['listening']:
        message = '设置已保存，下载服务启动时生效'
    return {'message': message, 'lanInterface': row}


def map_payload(m, payload, depth=0):
    """Map authenticated aria2 path options, including JSON-RPC multicalls."""
    if depth > 8: raise DownloadError('RPC 批量调用层级过多')
    if isinstance(payload, list):
        if len(payload) > 1000: raise DownloadError('RPC 批量调用过大')
        return [map_payload(m, call, depth + 1) for call in payload]
    if not isinstance(payload, dict): raise DownloadError('RPC 调用格式无效')
    call = copy.deepcopy(payload)
    method = call.get('method', call.get('methodName', ''))
    params = call.get('params', [])
    if not isinstance(params, list): raise DownloadError('RPC 参数格式无效')
    if method == 'system.multicall':
        if params: params[0] = map_payload(m, params[0], depth + 1)
        return call
    # Authenticate before inspecting or creating a requested directory.
    token = params[0] if params and isinstance(params[0], str) else ''
    secret = (m.var / 'rpc.secret').read_text().strip()
    if not hmac.compare_digest(token, 'token:' + secret): return call
    index = {'aria2.addUri':2, 'aria2.addTorrent':3, 'aria2.addMetalink':2,
             'aria2.changeOption':2, 'aria2.changeGlobalOption':1}.get(method)
    if index is None or len(params) <= index: return call
    options = params[index]
    if not isinstance(options, dict): raise DownloadError('下载选项格式无效')
    if 'dir' in options:
        if not isinstance(options['dir'], str): raise DownloadError('下载目录格式无效')
        target = map_path(m, options['dir'])
        safe_mkdir(m, target)
        options['dir'] = str(target)
    if 'out' in options:
        name = options['out']
        if not isinstance(name, str) or not name or name in ('.','..') or '/' in name or '\\' in name or any(ord(c)<32 for c in name):
            raise DownloadError('下载文件名无效')
    return call


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args): pass

    def allowed(self):
        peer = ipaddress.ip_address(self.client_address[0])
        return (self.server.accepting and client_allowed(peer, self.server.networks)
                and self.headers.get('Host', '').split(':')[0] == self.server.server_address[0]
                and self.path == '/jsonrpc')

    def respond(self, status, body=b''):
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        # AriaNg uses explicit RPC tokens, never browser cookies.
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        if not self.allowed(): return self.respond(403)
        self.send_response(204)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_GET(self): self.respond(405)

    def do_POST(self):
        upstream = None
        try:
            self.connection.settimeout(15)
            if not self.allowed() or self.headers.get('Transfer-Encoding'):
                return self.respond(403)
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 8 * 1024 * 1024: return self.respond(413)
            body = self.rfile.read(length)
            if not self.server.accepting:
                return self.respond(403)
            payload = json.loads(body)
            if not isinstance(payload, (dict, list)): return self.respond(400)
            reads = {'aria2.getVersion', 'aria2.getGlobalStat', 'aria2.tellStatus', 'aria2.tellActive',
                     'aria2.tellWaiting', 'aria2.tellStopped', 'aria2.getFiles', 'aria2.getGlobalOption',
                     'aria2.getOption', 'aria2.getPeers', 'aria2.getServers', 'aria2.getUris', 'system.listMethods'}
            readonly = isinstance(payload, dict) and payload.get('method') in reads
            with contextlib.nullcontext() if readonly else plugin_activity(self.server.manager.var):
                payload = map_payload(self.server.manager, payload)
                body = json.dumps(payload).encode()
                # Fixed upstream only. Core verifies the RPC token for protected methods.
                upstream = http.client.HTTPConnection('127.0.0.1', self.server.rpc_port, timeout=15)
                upstream.request('POST', '/jsonrpc', body, {'Content-Type': 'application/json'})
                result = upstream.getresponse()
                raw = result.read(16 * 1024 * 1024 + 1)
                if len(raw) > 16 * 1024 * 1024: return self.respond(502)
                self.respond(result.status, raw)
        except MaintenanceBusy:
            self.respond(503)
        except DownloadError:
            self.respond(400, json.dumps({'error': {'code': -32602, 'message': '下载路径或参数无效，请检查 NAS 下载目录'}}).encode())
        except (ValueError, OSError, http.client.HTTPException):
            self.respond(502)
        finally:
            if upstream: upstream.close()


def describe(m, name, raw, revision):
    _, portfile, suffix = INTERFACES[name]
    row = {'revision': revision, 'configured': raw is not None, 'listening': False,
           'address': '', 'allowedNetworks': [], 'port': None, 'url': ''}
    try:
        port = int((m.var / portfile).read_text())
        if 1 <= port <= 65535:
            row['port'] = port
    except (OSError, ValueError):
        pass
    if raw is None:
        return row
    try:
        address, networks = resolve_config(raw)
        if row['port'] is None:
            raise ValueError('invalid port')
        row.update(address=address, allowedNetworks=[str(network) for network in networks],
                   url='http://%s:%d%s' % (address, port, suffix))
    except LanNotReady:
        row['awaitingNetwork'] = True
    except (OSError, ValueError, KeyError, TypeError):
        row['invalid'] = True
    return row


def status(m, pid):
    applied = applied_states(m, pid)
    rows = {}
    for name, (filename, _, _) in INTERFACES.items():
        try:
            raw, revision = read_config(m, filename)
        except OSError:
            rows[name] = {'configured': True, 'listening': False, 'invalid': True}
            continue
        current = applied.get(name)
        if current is not None and current['revision'] == revision:
            rows[name] = current
        else:
            row = describe(m, name, raw, revision)
            if pid:
                row['pending'] = True
                if current is not None and current['listening']:
                    row.update({key: current[key] for key in ('listening', 'address', 'port', 'url')})
            rows[name] = row
    return rows


class LanListeners:
    """Watch only the two LAN adapters, independently of both download engines."""
    def __init__(self, m):
        self.m = m
        self.stopping = threading.Event()
        self.servers = {}
        self.events = Events()
        try:
            names = {file for config, port, _ in INTERFACES.values() for file in (config, port)}
            self.events.watch(m.var, names)
        except OSError:
            self.events.close()
            raise
        self.worker = threading.Thread(target=self.run, daemon=True)
        self.worker.start()

    def close(self, name):
        entry = self.servers.pop(name, None)
        if entry is not None:
            _, server = entry
            server.accepting = False
            server.shutdown()
            server.server_close()

    def reconcile(self, name):
        try:
            raw, revision = read_config(self.m, INTERFACES[name][0])
        except OSError:
            self.close(name)
            return {'revision': None, 'configured': True, 'listening': False, 'invalid': True}
        row = describe(self.m, name, raw, revision)
        if not row['address']:
            self.close(name)
            return row
        address, port = row['address'], row['port']
        networks = tuple(ipaddress.IPv4Network(value) for value in row['allowedNetworks'])
        target = address, port, networks
        existing = self.servers.get(name)
        if existing is not None and existing[0] == target:
            row['listening'] = True
            return row

        self.close(name)
        try:
            if name == 'qbittorrent':
                server = Gateway(self.m, address, networks, port)
            else:
                server = ThreadingHTTPServer((address, port), Handler)
                server.rpc_port, server.networks = port, networks
                server.manager = self.m
                server.accepting = True
        except OSError:
            row['bindFailed'] = True
            return row
        self.servers[name] = target, server
        threading.Thread(target=server.serve_forever, kwargs={'poll_interval': .1}, daemon=True).start()
        row['listening'] = True
        return row

    def run(self):
        try:
            while not self.stopping.is_set():
                rows = {name: self.reconcile(name) for name in INTERFACES}
                atomic_json(self.m.runtime / LAN_STATE, {'pid': os.getpid(), 'interfaces': rows})
                retry = any(row.get('awaitingNetwork') or row.get('bindFailed') for row in rows.values())
                self.events.wait(timeout=5 if retry else None)
        except OSError:
            print('LAN listener monitoring unavailable; download engines remain active', flush=True)
        finally:
            for name in tuple(self.servers):
                self.close(name)
            (self.m.runtime / LAN_STATE).unlink(missing_ok=True)

    def shutdown(self):
        self.stopping.set()
        self.events.wake()
        self.worker.join()
        self.events.close()
