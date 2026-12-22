"""Choose a directly attached LAN using Linux interface and route information."""
import fcntl
import ipaddress
import os
from pathlib import Path
import socket
import struct


PRIVATE_NETWORKS = tuple(ipaddress.IPv4Network(value) for value in (
    '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16',
))

SIOCGIFADDR = 0x8915
SIOCGIFNETMASK = 0x891b


class LanNotReady(ValueError):
    pass


def default_metrics(routes):
    metrics = {}
    for row in routes.splitlines()[1:]:
        fields = row.split()
        if len(fields) < 8 or fields[1] != '00000000' or fields[7] != '00000000':
            continue
        if int(fields[3], 16) & 1:
            name, metric = fields[0], int(fields[6])
            metrics[name] = min(metric, metrics.get(name, metric))
    return metrics


def physical_link(interface):
    # Bridges, bonds and VLANs qualify when backed by a real interface. An
    # isolated container bridge or tunnel must never become the automatic LAN.
    return (interface / 'device').exists() or any(
        physical_link(lower.resolve()) for lower in interface.glob('lower_*')
    )


def interface_ipv4(sock, name):
    request = struct.pack('16s24x', os.fsencode(name))
    address = socket.inet_ntoa(fcntl.ioctl(sock, SIOCGIFADDR, request)[20:24])
    mask = socket.inet_ntoa(fcntl.ioctl(sock, SIOCGIFNETMASK, request)[20:24])
    return ipaddress.IPv4Interface(address + '/' + mask)


def discover_lan():
    """Return the preferred private IPv4 and its actual connected subnet."""
    try:
        metrics = default_metrics(Path('/proc/net/route').read_text())
        interfaces = socket.if_nameindex()
    except (OSError, ValueError):
        return None
    # Prefer the lowest-metric default route of eligible LAN links. A NAS
    # with no gateway can still serve a directly connected private subnet.
    interfaces.sort(key=lambda item: (item[1] not in metrics, metrics.get(item[1], 0), item[0]))
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        for _, name in interfaces:
            device = Path('/sys/class/net') / name
            try:
                if not physical_link(device) or (device / 'carrier').read_text().strip() != '1':
                    continue
                address = interface_ipv4(sock, name)
            except (OSError, ValueError):
                continue
            network = address.network
            if network.prefixlen < 32 and any(network.subnet_of(block) for block in PRIVATE_NETWORKS):
                return str(address.ip), [network]
    return None
