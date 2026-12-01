(function () {
  'use strict';
var document = window.XiaomiPluginClient.document;

  var state = {
    page: 'containers',
    containers: [],
    images: [],
    showIntermediate: false,
    volumes: [],
    engineRunning: false,
    containersLoaded: false,
    containerFilter: 'all'
  };
  var pageOrder = ['containers', 'images', 'networks', 'volumes', 'overview'];
  var resourceTables = {
    containers: { title: '容器', columns: [['名称', 'name'], ['状态', 'state'], ['创建时间', 'created']], empty: '还没有容器。' },
    images: { title: '镜像', columns: [['仓库 / 标签', 'name'], ['镜像 ID', 'id'], ['平台', 'platform'], ['大小', 'size'], ['创建时间', 'created']], empty: '还没有镜像。' },
    networks: { title: '网络', columns: [['名称', 'name'], ['驱动', 'driver'], ['子网', 'subnet'], ['作用域', 'scope']], empty: '还没有网络。' },
    volumes: { title: '存储卷', columns: [['名称', 'name'], ['驱动', 'driver'], ['挂载路径', 'mount'], ['作用域', 'scope'], ['创建时间', 'created']], empty: '还没有命名存储卷。' }
  };
  var resourceNameOrder = new Intl.Collator('zh-CN', { numeric: true });
  var resourceDateFormat = new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
  });
  var containerSequence=0;
  var activeUpgrade = null;
  var lastUpgrade = null;
  var toastTimer = null;
  var confirmCallback = null;
  var confirmReturnsToDetails = false;
  var detailContainer = null;

  function byId(id) { return document.getElementById(id); }
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function formatBytes(value) {
    var bytes = Number(value || 0);
    if (!isFinite(bytes) || bytes <= 0) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    return (bytes / Math.pow(1024, index)).toFixed(index ? 1 : 0) + ' ' + units[index];
  }
  function formatDate(value) {
    if (!value) return '—';
    var date = new Date(value);
    if (isNaN(date.getTime())) return value;
    return date.toLocaleString('zh-CN', { hour12: false });
  }
  function lines(value) {
    return String(value || '').split(/\r?\n/).map(function (line) { return line.trim(); }).filter(Boolean);
  }
  function showToast(message, error) {
    var toast = byId('toast');
    toast.textContent = message;
    toast.className = 'toast show' + (error ? ' error' : '');
    window.XiaomiPluginClient.clearTimer(toastTimer);
    toastTimer = window.XiaomiPluginClient.setTimer(function () { toast.className = 'toast'; }, 2800);
  }
  function setBusy(active, text) {
    byId('busy').hidden = !active;
    if (text) byId('busyText').textContent = text;
  }
  function setButtonLoading(button, active, label) {
    if (!button) return;
    if (active) {
      if (!button.hasAttribute('data-idle-label')) button.setAttribute('data-idle-label', button.textContent.trim());
      button.dataset.idleDisabled=String(button.disabled);
      button.textContent = '';
      var spinner = document.createElement('span');
      spinner.className = 'button-spinner';
      spinner.setAttribute('aria-hidden', 'true');
      var text = document.createElement('span');
      text.textContent = label || '处理中';
      button.appendChild(spinner);
      button.appendChild(text);
      button.classList.add('button-loading');
      button.disabled = true;
    } else {
      button.textContent = button.getAttribute('data-idle-label') || button.textContent;
      button.removeAttribute('data-idle-label');
      button.classList.remove('button-loading');
      button.disabled=button.dataset.idleDisabled==='true';delete button.dataset.idleDisabled;
    }
  }
  function setControlGroupLoading(ids, button, active, label) {
    if (active) {
      ids.forEach(function (id) { byId(id).disabled = true; });
      setButtonLoading(button, true, label);
    } else {
      setButtonLoading(button, false);
      setEngineControls(state.engineRunning);
    }
  }

  function api(action, payload) {
    return window.XiaomiPluginClient.request({
      plugin: 'dockermanager',
      cgi: 'dockermanager.cgi',
      action: action,
      options: {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify(payload || {}),
        cache: 'no-store',
        credentials: 'same-origin'
      }
    }).then(function (response) {
      return response.text().then(function (text) {
        var data;
        try { data = JSON.parse(text); } catch (error) {
          throw new Error(response.ok ? '设备返回了无法解析的数据' : '设备请求超时或响应异常（HTTP ' + response.status + '）');
        }
        if (!data.ok) {
          var failure = new Error(data.error || '操作失败');
          failure.rejected = data.ok === false && response.ok;
          throw failure;
        }
        if (data.pluginVersion) byId('pluginVersion').textContent = '插件版本 ' + data.pluginVersion + ' · 公共权限组件 ' + (data.helperVersion || '不可用');
        return data;
      });
    });
  }

  function switchPage(page) {
    if (pageOrder.indexOf(page) < 0) return;
    var changed = state.page !== page;
    state.page = page;
    document.querySelectorAll('.tab').forEach(function (tab) {
      tab.classList.toggle('active', tab.getAttribute('data-page') === page);
    });
    document.querySelectorAll('.page').forEach(function (section) {
      section.classList.toggle('active', section.id === 'page-' + page);
    });
    if (changed) {
      if (document.documentElement.classList.contains('desktop-client')) byId('shell').scrollTop = 0;
      else window.scrollTo(0, 0);
    }
    if (page === 'overview') return loadOverview();
    if (page === 'containers') return loadContainers();
    if (page === 'images') return loadImages();
    if (page === 'volumes') return loadVolumes();
    if (page === 'networks') return loadNetworks();
  }

  function initResourceTable(page) {
    var view = resourceTables[page];
    var host = byId(page + 'Table');
    view.search = byId(page + 'Search');
    view.rows = new Map();
    view.page = 0;
    view.pageSize = 25;
    view.sortColumn = 0;
    view.descending = false;
    view.items = null;
    host.innerHTML = '<table role="table" aria-labelledby="' + page + 'Title" hidden><thead role="rowgroup"><tr role="row">' +
      view.columns.map(function (column, index) {
        return '<th role="columnheader" scope="col" class="docker-column-' + column[1] + '">' +
          '<button type="button" class="docker-sort" data-sort="' + index + '">' + column[0] + '<span aria-hidden="true"></span></button></th>';
      }).join('') + '<th scope="col" role="columnheader" class="docker-column-actions">操作</th></tr></thead><tbody role="rowgroup"></tbody></table>' +
      '<p class="docker-table-message" role="status">正在读取' + view.title + '…</p>' +
      '<footer class="docker-table-footer" hidden><p class="docker-table-count" role="status"></p>' +
      '<div class="docker-table-pages"><label>每页 <select aria-label="每页条数"><option>10</option><option selected>25</option><option>50</option></select></label>' +
      '<button class="action-button" type="button" data-page-step="-1">上一页</button>' +
      '<button class="action-button" type="button" data-page-step="1">下一页</button></div></footer>';
    view.table = host.querySelector('table');
    view.body = host.querySelector('tbody');
    view.message = host.querySelector('.docker-table-message');
    view.footer = host.querySelector('.docker-table-footer');
    view.count = host.querySelector('.docker-table-count');
    view.sortButtons = host.querySelectorAll('[data-sort]');
    view.pageButtons = host.querySelectorAll('[data-page-step]');
    var size = host.querySelector('select');
    window.XiaomiPluginClient.enhanceSelect(size);
    size.addEventListener('change', function () {
      view.pageSize = Number(size.value);
      view.page = 0;
      renderResourceTable(view);
    });
    view.search.addEventListener('input', function () {
      view.page = 0;
      renderResourceTable(view);
    });
    view.sortButtons.forEach(function (button) {
      button.addEventListener('click', function () {
        var column = Number(button.dataset.sort);
        view.descending = view.sortColumn === column && !view.descending;
        view.sortColumn = column;
        view.page = 0;
        renderResourceTable(view);
      });
    });
    view.pageButtons.forEach(function (button) {
      button.addEventListener('click', function () {
        view.page += Number(button.dataset.pageStep);
        renderResourceTable(view);
      });
    });
  }

  function tableDate(value) {
    var timestamp = Date.parse(value);
    return { text: Number.isFinite(timestamp) ? resourceDateFormat.format(timestamp) : '—', sort: timestamp || 0 };
  }

  function tableSortValue(item, column) {
    var value = item.cells[column];
    return value && typeof value === 'object' ? (value.sort == null ? value.text : value.sort) : value;
  }

  function setResourceRows(view, items) {
    view.items = items;
    renderResourceTable(view);
  }

  function showResourceError(view, error) {
    if (view.items === null) view.message.textContent = error.message;
    showToast(error.message, true);
  }

  function renderResourceTable(view) {
    if (view.items === null) return;
    var query = view.search.value.trim().toLocaleLowerCase();
    var filtered = view.items.filter(function (item) { return item.search.toLocaleLowerCase().includes(query); });
    filtered.sort(function (left, right) {
      var a = tableSortValue(left, view.sortColumn), b = tableSortValue(right, view.sortColumn);
      var result = typeof a === 'number' && typeof b === 'number' ? a - b : resourceNameOrder.compare(String(a || ''), String(b || ''));
      return view.descending ? -result : result;
    });
    view.page = Math.max(0, Math.min(view.page, Math.ceil(filtered.length / view.pageSize) - 1));
    var start = view.page * view.pageSize;
    var visible = filtered.slice(start, start + view.pageSize);
    view.table.hidden = !visible.length;
    view.message.hidden = Boolean(visible.length);
    if (!visible.length) view.message.textContent = view.items.length || query ? '没有符合条件的' + view.title + '。' : view.empty;
    view.footer.hidden = !visible.length;
    var count = visible.length ? '第 ' + (start + 1) + '–' + (start + visible.length) + ' 条，共 ' + filtered.length + ' 条' : '';
    if (view.count.textContent !== count) view.count.textContent = count;
    view.pageButtons[0].disabled = view.page === 0;
    view.pageButtons[1].disabled = start + visible.length >= filtered.length;
    view.sortButtons.forEach(function (button, index) {
      var active = index === view.sortColumn;
      if (active) button.parentElement.setAttribute('aria-sort', view.descending ? 'descending' : 'ascending');
      else button.parentElement.removeAttribute('aria-sort');
      var indicator = button.querySelector('span');
      var arrow = active ? (view.descending ? '↓' : '↑') : '↕';
      if (indicator.textContent !== arrow) indicator.textContent = arrow;
    });
    var keys = new Set(visible.map(function (item) { return item.key; }));
    view.rows.forEach(function (row, key) {
      if (keys.has(key)) return;
      row.element.remove();
      view.rows.delete(key);
    });
    visible.forEach(function (item, index) { renderResourceRow(view, item, index); });
    if (view === resourceTables.containers) updateUpgradeIndicators();
  }

  function renderResourceRow(view, item, index) {
    var markup = item.cells.map(function (value, columnIndex) {
      var cell = value && typeof value === 'object' ? value : { text: value };
      var column = view.columns[columnIndex];
      var nameColumn = columnIndex === 0;
      var content = escapeHtml(cell.text || '—');
      if (cell.badge) content = '<span class="badge ' + escapeHtml(cell.badge) + '">' + content + '</span>';
      if (cell.upgradeIndicator) content += '<span class="badge docker-upgrading" hidden>升级中</span>';
      if (cell.secondary) content += '<span class="docker-cell-secondary">' + escapeHtml(cell.secondary) + '</span>';
      var label = nameColumn ? '' : '<span class="docker-cell-label" aria-hidden="true">' + column[0] + '</span>';
      var tag = nameColumn ? 'th scope="row" role="rowheader"' : 'td role="cell"';
      return '<' + tag + ' class="docker-column-' + column[1] + '">' + label + '<span class="docker-cell-value">' + content + '</span>' +
        (nameColumn ? '</th>' : '</td>');
    }).join('') + '<td class="docker-column-actions" role="cell"><div class="docker-row-actions">' + item.actions + '</div></td>';
    var previous = view.rows.get(item.key);
    var row = previous && previous.element;
    var focusTarget = null;
    if (!previous || previous.markup !== markup) {
      var focused = row && row.querySelector('button:focus');
      var next = document.createElement('tr');
      next.setAttribute('role', 'row');
      next.innerHTML = markup;
      if (focused) {
        var attribute = focused.getAttributeNames().find(function (name) { return name.startsWith('data-'); });
        if (focused.dataset.containerOp) focusTarget = next.querySelector('[data-container-op="' + focused.dataset.containerOp + '"]');
        if (!focusTarget && attribute) focusTarget = next.querySelector('[' + attribute + ']');
      }
      if (row) row.replaceWith(next);
      row = next;
      view.rows.set(item.key, { element: row, markup: markup });
    }
    if (view.body.children[index] !== row) {
      focusTarget = focusTarget || row.querySelector('button:focus');
      view.body.insertBefore(row, view.body.children[index] || null);
    }
    if (focusTarget) focusTarget.focus({ preventScroll: true });
  }

  function detailItem(label, value) {
    return '<div class="detail-item"><span>' + escapeHtml(label) + '</span><strong title="' + escapeHtml(value) + '">' + escapeHtml(value) + '</strong></div>';
  }

  function setEngineControls(running) {
    byId('startDockerButton').disabled = running;
    byId('restartDockerButton').disabled = !running;
    byId('stopDockerButton').disabled = !running;
    ['startAllContainersButton', 'restartAllContainersButton', 'stopAllContainersButton'].forEach(function (id) {
      byId(id).disabled = !running;
    });
  }

  function loadOverview(forceDisk) {
    byId('engineSubtitle').textContent = '正在读取设备信息…';
    return api('system_summary').then(function (data) {
      state.engineRunning = data.engineRunning !== false;
      setEngineControls(state.engineRunning);
      if (!state.engineRunning) {
        byId('engineBadge').className = 'status-pill stopped';
        byId('engineBadge').innerHTML = '<i></i>已停止';
        byId('engineSubtitle').textContent = 'Docker 服务当前未运行';
        ['runningMetric', 'stoppedMetric', 'imageMetric', 'volumeMetric'].forEach(function (id) { byId(id).textContent = '0'; });
        byId('systemInfo').className = 'detail-list';
        byId('systemInfo').innerHTML = [detailItem('服务状态', data.serviceState || 'inactive'), detailItem('Docker Socket', data.socketAvailable ? '已就绪' : '已停止')].join('');
        byId('diskUsage').className = 'empty-state';
        byId('diskUsage').textContent = '启动 Docker 后显示空间占用。';
        return;
      }
      byId('engineBadge').className = 'status-pill running';
      byId('engineBadge').innerHTML = '<i></i>运行中';
      byId('engineSubtitle').textContent = (data.name || '小米智能存储') + ' · Docker ' + (data.serverVersion || '未知版本');
      if(!state.containersLoaded){byId('runningMetric').textContent=data.running;byId('stoppedMetric').textContent=data.stopped;}
      byId('imageMetric').textContent = data.images;
      byId('volumeMetric').textContent = '…';
      byId('systemInfo').className = 'detail-list';
      byId('systemInfo').innerHTML = [
        detailItem('Docker 版本', data.serverVersion || '—'),
        detailItem('主机名', data.name || '—'),
        detailItem('系统', data.operatingSystem || '—'),
        detailItem('架构', data.architecture || '—'),
        detailItem('CPU', String(data.cpus || 0) + ' 核'),
        detailItem('内存', formatBytes(data.memory)),
        detailItem('容器总数', String(data.containers || 0)),
        detailItem('Docker 数据目录', data.dockerRootDir || '—')
      ].join('');
      byId('diskUsage').className='empty-state';byId('diskUsage').textContent='正在统计空间占用…';
      var diskRequest=state.page!=='overview'&&forceDisk!==true?Promise.resolve():api('system_disk',{force:forceDisk===true}).then(function(result){renderDisk(result.disk||[]);}).catch(function(error){byId('diskUsage').textContent=error.message;});
      var volumesRequest=api('volume_list').then(function (volumeData) {
        byId('volumeMetric').textContent = (volumeData.volumes || []).length;
      }).catch(function () { byId('volumeMetric').textContent = '—'; });
      return Promise.all([diskRequest,volumesRequest]);
    }).catch(function (error) {
      state.engineRunning = false;
      setEngineControls(false);
      byId('engineBadge').className = 'status-pill failed';
      byId('engineBadge').innerHTML = '<i></i>连接失败';
      byId('engineSubtitle').textContent = error.message;
      byId('systemInfo').className = 'empty-state';
      byId('systemInfo').textContent = error.message;
      showToast(error.message, true);
    });
  }

  function diskValue(row, names) {
    for (var i = 0; i < names.length; i += 1) {
      if (row[names[i]] != null) return row[names[i]];
    }
    return '—';
  }
  function renderDisk(rows) {
    var container = byId('diskUsage');
    if (!rows.length) {
      container.className = 'empty-state';
      container.textContent = '当前 Docker 版本未返回空间汇总。';
      return;
    }
    container.className = 'stack';
    container.innerHTML = rows.map(function (row) {
      var type = diskValue(row, ['Type', 'type']);
      var total = diskValue(row, ['TotalCount', 'Total', 'totalCount']);
      var size = diskValue(row, ['Size', 'size']);
      var reclaim = diskValue(row, ['Reclaimable', 'reclaimable']);
      return '<div class="resource-card"><div class="resource-head"><div class="resource-title"><h3>' + escapeHtml(type) + '</h3><p>' + escapeHtml(total) + ' 项</p></div><span class="badge">' + escapeHtml(size) + '</span></div><div class="resource-meta"><span class="meta-chip">可回收 ' + escapeHtml(reclaim) + '</span></div></div>';
    }).join('');
  }

  function containerStateLabel(container) {
    if (container.paused) return '已暂停';
    var labels = { running: '运行中', exited: '已停止', created: '已创建', restarting: '重启中', dead: '异常', removing: '删除中' };
    return labels[container.state] || '未知';
  }
  function renderContainers() {
    var filtered = state.containers.filter(function (item) {
      if (state.containerFilter === 'running') return item.running;
      if (state.containerFilter === 'stopped') return !item.running;
      return true;
    });
    var running = state.containers.filter(function (item) { return item.running; }).length;
    byId('runningMetric').textContent=running;
    byId('stoppedMetric').textContent=state.containers.length-running;
    byId('containerSummary').textContent = state.containers.length + ' 个容器 · ' + running + ' 个运行中';
    var view = resourceTables.containers;
    view.empty = state.containers.length ? '当前状态下没有容器。' : '还没有容器。';
    setResourceRows(view, filtered.map(function (item) {
      var actions = [];
      if (item.paused) actions.push('<button class="primary-button" data-container-op="unpause" data-target="' + escapeHtml(item.id) + '">继续</button>');
      else if (item.running) {
        actions.push('<button class="danger-button" data-container-op="stop" data-target="' + escapeHtml(item.id) + '">停止</button>');
        actions.push('<button class="action-button" data-container-op="restart" data-target="' + escapeHtml(item.id) + '">重启</button>');
        actions.push('<button class="action-button" data-container-op="pause" data-target="' + escapeHtml(item.id) + '">暂停</button>');
      } else actions.push('<button class="primary-button" data-container-op="start" data-target="' + escapeHtml(item.id) + '">启动</button>');
      actions.push('<button class="action-button" data-container-inspect="' + escapeHtml(item.id) + '" data-name="' + escapeHtml(item.name) + '">详情</button>');
      actions.push('<button class="danger-button" data-container-remove="' + escapeHtml(item.id) + '" data-name="' + escapeHtml(item.name) + '" data-running="' + item.running + '">删除</button>');
      var key = item.name || item.id;
      var status = { text: containerStateLabel(item), badge: item.paused ? 'paused' : (item.state || 'unknown'), upgradeIndicator: true };
      return { key: key, cells: [key, status, tableDate(item.created)], search: [key, item.image].join(' '), actions: actions.join('') };
    }));
  }
  function loadContainers() {
    var sequence=++containerSequence;
    return api('container_list').then(function (data) {
      if(sequence!==containerSequence||statsDisposed)return;
      state.containersLoaded=true;
      state.containers = data.containers || [];
      renderContainers(); return loadContainerStats();
    }).catch(function (error) {
      if(sequence!==containerSequence||statsDisposed)return;
      byId('containerSummary').textContent = state.containersLoaded ? '刷新失败，显示上次结果' : '容器读取失败，请刷新重试';
      showResourceError(resourceTables.containers, error);
      if(state.page==='containers')statsTimer=window.XiaomiPluginClient.setTimer(loadContainers,10000);
    });
  }
  function runContainerAction(button, target, operation) {
    var progressLabels = { start: '启动中', stop: '停止中', restart: '重启中', pause: '暂停中', unpause: '继续中' };
    setButtonLoading(button, true, progressLabels[operation]);
    submitOperation('container_action', { target: target, operation: operation }).then(function (data) {
      showToast(data.message || '操作完成'); return loadContainers();
    }).catch(function (error) { showToast(error.message, true); }).finally(function () {
      setButtonLoading(button, false);
    });
  }
  function upgradeMatches(task, target, name) {
    if (!task) return false;
    if (task.name && name) return task.name === name;
    return task.target === target || task.target === name;
  }

  var upgradeStages = {
    queued: ['准备中', 10], pull: ['拉取镜像', 25], stop: ['停止旧容器', 50],
    create: ['重建容器', 70], start: ['启动验证', 90]
  };

  function renderTaskCard(id, task) {
    var panel = byId(id);
    if (!task) {
      panel.hidden = true;
      delete panel.dataset.state;
      return;
    }
    if (!panel.firstElementChild) {
      panel.innerHTML = '<div class="docker-task-heading"><strong></strong><span></span></div>' +
        '<progress max="100" aria-label="任务阶段进度"></progress>' +
        '<p><span role="status"></span><span class="docker-task-elapsed" aria-hidden="true"></span></p>';
    }
    var running = task.state === 'running';
    var phase = task.phase;
    var label = running ? (phase ? phase[0] : '进行中') : task.state === 'success' ? '完成' : task.state === 'missing' ? '待确认' : '失败';
    var value = running && !phase ? null : task.state === 'success' ? 100 : phase ? phase[1] : 0;
    var progress = panel.querySelector('progress');
    if (value === null) progress.removeAttribute('value');
    else progress.value = value;
    progress.setAttribute('aria-valuetext', label);
    panel.querySelector('strong').textContent = task.title;
    panel.querySelector('.docker-task-heading span').textContent = label;
    var message = panel.querySelector('[role="status"]');
    if (message.textContent !== task.message) message.textContent = task.message || label;
    var started = task.startedAt || Number(String(task.taskId || '').split('-')[0]);
    var ended = !running && (typeof task.updatedAt === 'number' ? task.updatedAt * 1000 : Date.parse(task.updatedAt));
    panel.querySelector('.docker-task-elapsed').textContent = started > 1e12 ? ' · ' + Math.max(0, Math.round(((ended || Date.now()) - started) / 1000)) + ' 秒' : '';
    panel.dataset.state = task.state;
    panel.hidden = false;
  }

  function upgradeProgress(task, showName) {
    return Object.assign({}, task, { title: '升级容器' + (showName && task.name ? ' · ' + task.name : ''), phase: upgradeStages[task.stage] });
  }

  function updateUpgradeIndicators() {
    resourceTables.containers.rows.forEach(function (row) {
      var button = row.element.querySelector('[data-container-inspect]');
      var indicator = row.element.querySelector('.docker-upgrading');
      indicator.hidden = !upgradeMatches(activeUpgrade, button.dataset.containerInspect, button.dataset.name);
    });
    if (!detailContainer) return;
    var button = byId('containerUpgradeButton');
    var upgrading = upgradeMatches(activeUpgrade, detailContainer.target, detailContainer.name);
    if (upgrading && !button.classList.contains('button-loading')) setButtonLoading(button, true, '升级中');
    if (!upgrading && button.classList.contains('button-loading')) setButtonLoading(button, false);
    button.disabled = Boolean(activeUpgrade || detailContainer.refreshing);
    if (upgrading) button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');
    var task = upgradeMatches(lastUpgrade, detailContainer.target, detailContainer.name) ? lastUpgrade : null;
    if (task) renderTaskCard('containerDetailsUpgradeStatus', upgradeProgress(task, false));
    else renderTaskCard('containerDetailsUpgradeStatus', activeUpgrade && Object.assign(upgradeProgress(activeUpgrade, true), {
      message: '另一个容器正在升级，请等待完成'
    }));
  }

  function renderUpgrade(task) {
    lastUpgrade = task;
    if (task.state === 'running' && byId('operationStatus').dataset.state !== 'running') renderTaskCard('operationStatus', null);
    renderTaskCard('upgradeStatus', upgradeProgress(task, true));
    updateUpgradeIndicators();
  }

  function finishUpgrade(result) {
    result = Object.assign({ target: activeUpgrade.target, name: activeUpgrade.name, taskId: activeUpgrade.taskId,
      startedAt: activeUpgrade.startedAt, stage: activeUpgrade.stage }, result);
    activeUpgrade = null;
    renderUpgrade(result);
    showToast(result.message, result.state !== 'success');
    loadContainers();
    if (result.state === 'success') refreshUpgradedDetails(result);
  }

  function scheduleUpgradePoll(task, delay) {
    window.XiaomiPluginClient.setTimer(function () { pollContainerUpgrade(task); }, delay);
  }

  function pollContainerUpgrade(task) {
    if (statsDisposed || activeUpgrade !== task) return;
    return api('container_upgrade_status', { taskId: task.taskId }).then(function (result) {
      if (statsDisposed || activeUpgrade !== task) return;
      if (result.state === 'running') {
        Object.assign(task, result);
        renderUpgrade(task);
        scheduleUpgradePoll(task, 1800);
      } else if (result.state === 'maintenance') {
        task.message = result.message;
        renderUpgrade(task);
        scheduleUpgradePoll(task, 3500);
      } else if (!task.taskId) {
        // A disconnected submit may still be preparing the background task.
        task.checks += 1;
        if (task.checks < 3) scheduleUpgradePoll(task, 2500);
        else finishUpgrade({ state: 'error', message: '未能确认升级是否启动，请核对容器和镜像状态' });
      } else {
        finishUpgrade(result);
        if (result.state === 'missing') resumeContainerUpgrade();
      }
    }).catch(function (error) {
      if (statsDisposed || activeUpgrade !== task) return;
      if (error.code !== 'REQUEST_CANCELLED') {
        task.message = '暂时无法读取升级进度，正在重新连接…';
        renderUpgrade(task);
      }
      scheduleUpgradePoll(task, 3500);
    });
  }

  function resumeContainerUpgrade() {
    if (statsDisposed || activeUpgrade) return;
    return api('container_upgrade_status', {}).then(function (task) {
      if (statsDisposed || activeUpgrade || task.state === 'idle') return;
      if (task.state === 'maintenance') {
        window.XiaomiPluginClient.setTimer(resumeContainerUpgrade, 3500);
        return;
      }
      if (task.state !== 'running') return;
      activeUpgrade = task;
      renderUpgrade(task);
      scheduleUpgradePoll(task, 1800);
    }).catch(function () {
      if (!statsDisposed && !activeUpgrade) window.XiaomiPluginClient.setTimer(resumeContainerUpgrade, 3500);
    });
  }

  function upgradeContainer() {
    if (activeUpgrade || !detailContainer) return;
    var target = detailContainer.target;
    var name = detailContainer.name || target;
    var image = detailContainer.image || '当前镜像';
    showConfirm(
      '升级容器',
      '将拉取“' + image + '”的最新镜像，并按容器“' + name + '”当前的端口、挂载、环境变量、网络、用户、命令和重启策略重新创建。\n命名存储卷和绑定目录不会删除；运行中的服务会短暂中断，失败时将自动恢复旧容器。',
      '开始升级',
      false,
      function () {
        if (activeUpgrade) return;
        var task = { state: 'running', target: target, name: name, stage: 'queued', message: '正在准备升级…', checks: 0, startedAt: Date.now() };
        activeUpgrade = task;
        renderUpgrade(task);
        api('container_upgrade', { target: target }).then(function (data) {
          if (statsDisposed) return;
          Object.assign(task, data);
          if (data.accepted === false) showToast('另一个容器正在升级，请等待完成');
          renderUpgrade(task);
          pollContainerUpgrade(task);
        }).catch(function (error) {
          if (statsDisposed) return;
          if (error.rejected) finishUpgrade({ state: 'error', message: error.message });
          else {
            task.message = '提交响应中断，正在查询后台任务…';
            renderUpgrade(task);
            pollContainerUpgrade(task);
          }
        });
      },
      true
    );
  }
  function runEngineAction(operation) {
    var labels = {
      start: { title: '启动 Docker', message: '将启动 Docker 引擎，并按各容器的重启策略恢复容器。', button: '启动', danger: false },
      restart: { title: '重启 Docker', message: '将短暂中断所有容器服务，完成后自动恢复。', button: '重启', danger: false },
      stop: { title: '停止 Docker', message: '将停止 Docker 引擎和所有容器，但不会删除容器、镜像或存储卷。', button: '停止', danger: true }
    };
    var copy = labels[operation]; if (!copy) return;
    var button = byId({ start: 'startDockerButton', restart: 'restartDockerButton', stop: 'stopDockerButton' }[operation]);
    var group = ['startDockerButton', 'restartDockerButton', 'stopDockerButton'];
    showConfirm(copy.title, copy.message, copy.button, copy.danger, function () {
      setControlGroupLoading(group, button, true, copy.button + '中');
      submitOperation('engine_action', { operation: operation }).then(function (data) {
        showToast(data.message || '操作完成'); return loadOverview();
      }).catch(function (error) { showToast(error.message, true); }).finally(function () {
        setControlGroupLoading(group, button, false);
      });
    });
  }
  function runBulkContainerAction(operation) {
    var labels = {
      start: { title: '启动全部容器', message: '将启动所有已创建的容器。', button: '启动全部', danger: false },
      restart: { title: '重启全部容器', message: '将重启所有已创建的容器，相关服务会短暂中断。', button: '重启全部', danger: false },
      stop: { title: '停止全部容器', message: '将停止所有正在运行的容器，不会删除容器和数据。', button: '停止全部', danger: true }
    };
    var copy = labels[operation]; if (!copy) return;
    var button = byId({ start: 'startAllContainersButton', restart: 'restartAllContainersButton', stop: 'stopAllContainersButton' }[operation]);
    var group = ['startAllContainersButton', 'restartAllContainersButton', 'stopAllContainersButton'];
    showConfirm(copy.title, copy.message, copy.button, copy.danger, function () {
      setControlGroupLoading(group, button, true, copy.button.replace('全部', '') + '中');
      submitOperation('container_bulk_action', { operation: operation }).then(function (data) {
        showToast(data.message || '操作完成'); return loadContainers();
      }).catch(function (error) { showToast(error.message, true); }).finally(function () {
        setControlGroupLoading(group, button, false);
      });
    });
  }
  function removeContainer(button) {
    var name = button.getAttribute('data-name');
    var running = button.getAttribute('data-running') === 'true';
    showConfirm('删除容器', '确定删除容器“' + name + '”吗？\n不会自动删除镜像和命名存储卷。', '删除', true, function () {
      setButtonLoading(button, true, '删除中');
      submitOperation('container_action', { target: button.getAttribute('data-container-remove'), operation: 'remove', force: running, volumes: false }).then(function () {
        showToast('容器已删除'); return loadContainers();
      }).catch(function (error) { showToast(error.message, true); }).finally(function () { setButtonLoading(button, false); });
    });
  }

  function showTextModal(title, subtitle, content) {
    byId('textModalTitle').textContent = title;
    byId('textModalSubtitle').textContent = subtitle || '';
    byId('textModalContent').textContent = content || '';
    openModal('textModal');
  }
  function showContainerDetailPanel(logs) {
    byId('containerOverviewButton').setAttribute('aria-pressed', String(!logs));
    byId('containerLogsButton').setAttribute('aria-pressed', String(logs));
    byId('containerDetailsContent').hidden = logs;
    byId('containerLogsPanel').hidden = !logs;
    if (logs && detailContainer && !detailContainer.logsLoaded && !detailContainer.logsLoading) loadContainerLogs();
  }

  function loadContainerLogs() {
    var detail = detailContainer;
    if (!detail) return;
    var request = ++detail.logRequest;
    var output = byId('containerLogOutput');
    var status = byId('containerLogStatus');
    var button = byId('refreshContainerLogs');
    detail.logsLoading = true;
    button.disabled = true;
    status.textContent = '正在读取日志…';
    return api('container_logs', { target: detail.target, tail: 300 }).then(function (data) {
      if (detail !== detailContainer || request !== detail.logRequest) return;
      detail.logsLoaded = true;
      output.textContent = data.logs || '没有日志输出';
      output.hidden = false;
      status.textContent = '最近 ' + data.tail + ' 行';
    }).catch(function (error) {
      if (detail !== detailContainer || request !== detail.logRequest) return;
      status.textContent = '日志读取失败：' + error.message;
    }).finally(function () {
      if (detail !== detailContainer || request !== detail.logRequest) return;
      detail.logsLoading = false;
      button.disabled = false;
    });
  }

  function inspectFields(fields) {
    return '<dl class="inspect-fields">' + fields.map(function (field) {
      return '<div' + (field[2] ? ' class="inspect-wide"' : '') + '><dt>' + escapeHtml(field[0]) +
        '</dt><dd>' + escapeHtml(field[1]) + '</dd></div>';
    }).join('') + '</dl>';
  }

  function inspectSection(label, content, emptyText) {
    return '<section class="inspect-section"><h3>' + label + '</h3>' +
      (content || '<p class="inspect-empty">' + emptyText + '</p>') + '</section>';
  }

  function inspectPorts(ports) {
    var rows = Object.keys(ports || {}).map(function (key) {
      var port = key.split('/');
      var label = escapeHtml(port[0] + (port[1] ? ' · ' + port[1].toUpperCase() : ''));
      var bindings = ports[key] || [];
      if (!bindings.length) return '<tr><th scope="row">' + label + '</th><td colspan="2">未发布到主机</td></tr>';
      return bindings.map(function (binding) {
        var address = binding.HostIp;
        if (address === '::') address = '所有 IPv6 地址';
        else if (address === '0.0.0.0') address = '所有 IPv4 地址';
        return '<tr><th scope="row">' + label + '</th><td>' + escapeHtml(address || '所有地址') +
          '</td><td>' + escapeHtml(binding.HostPort || '—') + '</td></tr>';
      }).join('');
    }).join('');
    if (!rows) return '';
    return '<table class="inspect-ports"><thead><tr><th scope="col">容器端口</th><th scope="col">主机地址</th>' +
      '<th scope="col">主机端口</th></tr></thead><tbody>' + rows + '</tbody></table>';
  }

  function renderContainerDetails(item) {
    var restartPolicies = { no: '关闭', always: '始终重启', 'on-failure': '失败时重启', 'unless-stopped': '手动停止前自动重启' };
    var healthLabels = { starting: '检查中', healthy: '健康', unhealthy: '异常' };
    var networkModes = { default: '默认桥接', bridge: '桥接网络', host: '主机网络', none: '无网络' };
    var mountTypes = { volume: '存储卷', bind: '主机目录或文件', tmpfs: '临时内存' };
    var basicFields = [
      ['镜像', item.image || item.imageId || '—', true],
      ['容器 ID', item.fullId || item.id || '—', true],
      ['创建时间', formatDate(item.created)],
      ['重启策略', restartPolicies[item.restartPolicy] || item.restartPolicy || '—']
    ];
    if (item.startedAt && !item.startedAt.startsWith('0001-01-01')) basicFields.push(['上次启动', formatDate(item.startedAt)]);
    if (!item.running && item.finishedAt && !item.finishedAt.startsWith('0001-01-01')) {
      basicFields.push(['上次停止', formatDate(item.finishedAt)]);
      if (item.exitCode != null) basicFields.push(['退出代码', item.exitCode]);
    }
    if (item.health) basicFields.push(['健康检查', healthLabels[item.health] || item.health]);
    var networks = (item.networks || []).map(function (network) {
      var fields = [
        ['IPv4 地址', network.ip], ['IPv4 网关', network.gateway],
        ['IPv6 地址', network.ipv6], ['IPv6 网关', network.ipv6Gateway], ['MAC 地址', network.mac]
      ].filter(function (field) { return field[1]; });
      return '<div class="inspect-card"><h4>' + escapeHtml(network.name) + '</h4>' + (fields.length ? inspectFields(fields) : '') + '</div>';
    }).join('');
    var mode = item.networkMode || '';
    var networkMode = networkModes[mode] || (mode.startsWith('container:') ? '共享其他容器网络' : mode);
    var networkInfo = (networkMode ? '<p class="inspect-network-mode">' + escapeHtml(networkMode) + '</p>' : '') + networks;
    var mounts = (item.mounts || []).map(function (mount) {
      return '<div class="inspect-card"><h4>' + escapeHtml(mountTypes[mount.type] || mount.type || '挂载') +
        '<span class="badge">' + (mount.rw ? '读写' : '只读') + '</span></h4>' +
        inspectFields([['来源', mount.name || mount.source || '—'], ['容器内路径', mount.destination || '—']]) + '</div>';
    }).join('');
    var badge = byId('containerDetailsState');
    badge.className = 'badge ' + (item.state || '') + (item.paused ? ' paused' : '');
    badge.textContent = containerStateLabel(item);
    byId('containerDetailsContent').innerHTML = inspectSection('基本信息', inspectFields(basicFields)) +
      inspectSection('端口映射', inspectPorts(item.ports), mode === 'host' ? '主机网络模式直接使用主机端口' : '未配置端口映射') +
      inspectSection('网络', networkInfo, '未连接网络') + inspectSection('挂载', mounts, '没有挂载');
  }

  function inspectContainer(button) {
    var target = button.dataset.containerInspect;
    var name = button.dataset.name;
    setBusy(true, '正在读取容器详情…');
    api('container_inspect', { target: target }).then(function (data) {
      var item = data.container;
      detailContainer = { target: item.id || target, name: item.name || name, image: item.image, logRequest: 0 };
      byId('containerDetailsTitle').textContent = (detailContainer.name || target) + ' 详情';
      renderContainerDetails(item);
      byId('containerLogOutput').textContent = '';
      byId('containerLogOutput').hidden = true;
      byId('refreshContainerLogs').disabled = false;
      showContainerDetailPanel(false);
      updateUpgradeIndicators();
      openModal('containerDetails');
      byId('containerDetailsContent').scrollTop = 0;
      byId('closeContainerDetails').focus({ preventScroll: true });
    }).catch(function (error) { showToast(error.message, true); }).finally(function () { setBusy(false); });
  }

  function refreshUpgradedDetails(result) {
    var detail = detailContainer;
    if (!detail || !upgradeMatches(result, detail.target, detail.name)) return;
    detail.refreshing = true;
    updateUpgradeIndicators();
    return api('container_inspect', { target: detail.name || detail.target }).then(function (data) {
      if (detail !== detailContainer) return;
      detail.target = data.container.id || detail.target;
      detail.image = data.container.image;
      renderContainerDetails(data.container);
      detail.logsLoaded = false;
      detail.logsLoading = false;
      detail.logRequest += 1;
      byId('containerLogOutput').textContent = '';
      byId('containerLogOutput').hidden = true;
      byId('refreshContainerLogs').disabled = false;
      if (!byId('containerLogsPanel').hidden) loadContainerLogs();
    }).catch(function (error) {
      if (detail === detailContainer) showToast(error.message, true);
    }).finally(function () {
      if (detail !== detailContainer) return;
      detail.refreshing = false;
      updateUpgradeIndicators();
    });
  }

  var imageRequest = 0;
  function loadImages() {
    var generation = ++imageRequest;
    byId('imageSummary').textContent = '正在读取镜像…';
    return api('image_list', { includeIntermediate: state.showIntermediate }).then(function (data) {
      if (generation !== imageRequest || statsDisposed) return;
      state.images = data.images || [];
      renderImages();
    }).catch(function (error) {
      if (generation !== imageRequest || statsDisposed) return;
      byId('imageSummary').textContent = '镜像读取失败，请刷新重试';
      showResourceError(resourceTables.images, error);
    });
  }
  function renderImages() {
    var intermediate = state.images.filter(function (item) { return item.intermediate; }).length;
    byId('imageMetric').textContent = state.images.length - intermediate;
    byId('imageSummary').textContent = state.showIntermediate ? (state.images.length - intermediate) + ' 个普通镜像 · ' + intermediate + ' 个构建中间镜像' : state.images.length + ' 个普通镜像';
    setResourceRows(resourceTables.images, state.images.map(function (item) {
      var tags = item.tags || [];
      var title = tags[0] || (item.intermediate ? '构建中间镜像' : '无标签镜像');
      var platform = [item.os, item.architecture].filter(Boolean).join(' / ');
      return {
        key: item.fullId || item.id,
        cells: [{ text: title, secondary: tags.slice(1).join(' · ') }, item.id, platform, { text: formatBytes(item.size), sort: Number(item.size) || 0 }, tableDate(item.created)],
        search: [title, tags.join(' '), item.id, item.fullId, platform].join(' '),
        actions: '<button class="danger-button" type="button" data-image-remove="' + escapeHtml(item.fullId) + '" data-name="' + escapeHtml(title) + '">删除</button>'
      };
    }));
  }
  function pullImage() {
    var input = byId('pullImage');
    var image = input.value.trim();
    var button = byId('pullImageButton');
    if (button.disabled) return;
    if (!image) return showToast('请输入镜像名称', true);
    input.disabled = true;
    setButtonLoading(button, true, '拉取中');
    submitOperation('image_pull', { image: image }).then(function (data) {
      input.value = ''; showToast(data.message || '镜像拉取完成'); return loadImages();
    }).catch(function (error) { showToast(error.message, true); }).finally(function () {
      input.disabled = false;
      setButtonLoading(button, false);
    });
  }
  function removeImage(button) {
    showConfirm('删除镜像', '确定删除镜像“' + button.getAttribute('data-name') + '”吗？\n正在被容器使用的镜像不会被删除。', '删除', true, function () {
      setBusy(true, '正在删除镜像…');
      api('image_remove', { target: button.getAttribute('data-image-remove'), force: false }).then(function () {
        showToast('镜像已删除'); return loadImages();
      }).catch(function (error) { showToast(error.message, true); }).finally(function () { setBusy(false); });
    });
  }

  var networks = [], networkRequest = 0;
  function loadNetworks() {
    var generation = ++networkRequest;
    return api('network_list').then(function (data) {
      if (generation !== networkRequest || statsDisposed) return;
      networks = data.networks || [];
      byId('networkSummary').textContent = networks.length + ' 个网络';
      setResourceRows(resourceTables.networks, networks.map(function (item) {
        var subnet = (item.subnets || []).join(' · ') || (item.driver === 'host' ? '共享主机网络' : '—');
        var key = item.id || item.name;
        return {
          key: key,
          cells: [item.name, item.driver, subnet, item.scope],
          search: [item.name, item.driver, subnet, item.scope].join(' '),
          actions: '<button class="action-button" type="button" data-network="' + escapeHtml(key) + '">详情</button>'
        };
      }));
    }).catch(function (error) {
      if (generation !== networkRequest || statsDisposed) return;
      byId('networkSummary').textContent = '网络读取失败，请刷新重试';
      showResourceError(resourceTables.networks, error);
    });
  }

  var volumeRequest = 0;
  function loadVolumes() {
    var generation = ++volumeRequest;
    return api('volume_list').then(function (data) {
      if (generation !== volumeRequest || statsDisposed) return;
      state.volumes = data.volumes || [];
      renderVolumes();
    }).catch(function (error) {
      if (generation !== volumeRequest || statsDisposed) return;
      byId('volumeSummary').textContent = '存储卷读取失败，请刷新重试';
      showResourceError(resourceTables.volumes, error);
    });
  }
  function renderVolumes() {
    byId('volumeMetric').textContent = state.volumes.length;
    byId('volumeSummary').textContent = state.volumes.length + ' 个存储卷';
    setResourceRows(resourceTables.volumes, state.volumes.map(function (item) {
      var scope = item.scope || 'local';
      return {
        key: item.name,
        cells: [item.name, item.driver, item.mountpoint, scope, tableDate(item.created)],
        search: [item.name, item.driver, item.mountpoint, scope].join(' '),
        actions: '<button class="danger-button" type="button" data-volume-remove="' + escapeHtml(item.name) + '">删除</button>'
      };
    }));
  }
  function createVolume() {
    var name = byId('volumeName').value.trim();
    if (!name) return showToast('请输入存储卷名称', true);
    setBusy(true, '正在创建存储卷…');
    api('volume_create', { name: name }).then(function () {
      byId('volumeName').value = ''; showToast('存储卷已创建'); return loadVolumes();
    }).catch(function (error) { showToast(error.message, true); }).finally(function () { setBusy(false); });
  }
  function removeVolume(name) {
    showConfirm('删除存储卷', '确定删除存储卷“' + name + '”吗？\n其中的数据将无法通过该存储卷恢复。', '删除', true, function () {
      setBusy(true, '正在删除存储卷…');
      api('volume_remove', { target: name, force: false }).then(function () {
        showToast('存储卷已删除'); return loadVolumes();
      }).catch(function (error) { showToast(error.message, true); }).finally(function () { setBusy(false); });
    });
  }

  function openModal(id) {
    byId('modalBackdrop').hidden = false;
    byId(id).hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function showConfirm(title, message, buttonLabel, danger, callback, returnToDetails) {
    confirmCallback = callback;
    confirmReturnsToDetails = Boolean(returnToDetails);
    byId('confirmModal').classList.toggle('danger', Boolean(danger));
    byId('confirmTitle').textContent = title;
    byId('confirmMessage').textContent = message;
    byId('confirmAcceptButton').textContent = buttonLabel || '确认';
    byId('confirmAcceptButton').className = danger ? 'danger-button' : 'primary-button';
    if (confirmReturnsToDetails) byId('containerDetails').hidden = true;
    openModal('confirmModal');
    if (confirmReturnsToDetails) byId('confirmCancelButton').focus({ preventScroll: true });
  }
  function closeModals() {
    confirmCallback = null;
    confirmReturnsToDetails = false;
    byId('modalBackdrop').hidden = true;
    document.querySelectorAll('.modal').forEach(function (modal) { modal.hidden = true; });
    document.body.style.overflow = '';
    if (detailContainer) {
      var row = resourceTables.containers.rows.get(detailContainer.name || detailContainer.target);
      if (row) row.element.querySelector('[data-container-inspect]').focus({ preventScroll: true });
      detailContainer = null;
    }
  }
  function closeConfirm() {
    if (!confirmReturnsToDetails) return closeModals();
    confirmCallback = null;
    confirmReturnsToDetails = false;
    byId('confirmModal').hidden = true;
    byId('containerDetails').hidden = false;
    byId('containerUpgradeButton').focus({ preventScroll: true });
  }
  function acceptConfirm() {
    var callback = confirmCallback;
    closeConfirm();
    if (callback) callback();
  }
  function openCreateContainer() {
    openModal('createContainerModal');
    api('network_list').then(function (data) {
      var select = byId('containerNetwork');
      select.innerHTML = (data.networks || []).map(function (network) { return '<option value="' + escapeHtml(network.name) + '">' + escapeHtml(network.name + ' · ' + network.driver) + '</option>'; }).join('');
      if (!select.options.length) select.innerHTML = '<option value="bridge">bridge</option>';
    }).catch(function (error) { showToast(error.message, true); });
  }
  function createContainer() {
    var image = byId('containerImage').value.trim();
    var button = byId('createContainerButton');
    if (button.disabled) return;
    if (!image) return showToast('镜像为必填项', true);
    var payload = {
      name: byId('containerName').value.trim(), image: image,
      restartPolicy: byId('restartPolicy').value, network: byId('containerNetwork').value,
      ports: lines(byId('containerPorts').value), volumes: lines(byId('containerVolumes').value),
      env: lines(byId('containerEnv').value), command: byId('containerCommand').value.trim(),
      pull: byId('containerPull').checked, start: byId('containerStart').checked,
      readOnly: byId('containerReadOnly').checked
    };
    byId('openCreateContainer').disabled = true;
    setButtonLoading(button, true, '创建中');
    submitOperation('container_create', payload, function () {
      if (!byId('createContainerModal').hidden) closeModals();
    }).then(function (data) {
      if (!byId('createContainerModal').hidden) closeModals();
      showToast(data.message || '容器已创建');
      ['containerName', 'containerImage', 'containerPorts', 'containerVolumes', 'containerEnv', 'containerCommand'].forEach(function (id) { byId(id).value = ''; });
      return loadContainers();
    }).catch(function (error) { showToast(error.message, true); }).finally(function () {
      byId('openCreateContainer').disabled = false;
      setButtonLoading(button, false);
    });
  }

  Object.keys(resourceTables).forEach(initResourceTable);
  document.querySelectorAll('.tab').forEach(function (tab) { tab.addEventListener('click', function () { switchPage(tab.getAttribute('data-page')); }); });
  document.querySelectorAll('[data-go]').forEach(function (button) { button.addEventListener('click', function () { switchPage(button.getAttribute('data-go')); }); });
  document.querySelectorAll('.filter').forEach(function (button) {
    button.addEventListener('click', function () {
      state.containerFilter = button.getAttribute('data-filter');
      resourceTables.containers.page = 0;
      document.querySelectorAll('.filter').forEach(function (item) {
        item.classList.toggle('active', item === button);
        item.setAttribute('aria-pressed', String(item === button));
      });
      renderContainers();
    });
  });
  document.querySelectorAll('.close-modal').forEach(function (button) { button.addEventListener('click', closeModals); });
  byId('containerDetails').addEventListener('keydown', function (event) {
    if (event.key === 'Escape') closeModals();
  });
  byId('modalBackdrop').addEventListener('click', function () {
    if (byId('confirmModal').hidden) closeModals();
    else closeConfirm();
  });
  byId('containerOverviewButton').addEventListener('click', function () { showContainerDetailPanel(false); });
  byId('containerLogsButton').addEventListener('click', function () { showContainerDetailPanel(true); });
  byId('refreshContainerLogs').addEventListener('click', loadContainerLogs);
  byId('containerUpgradeButton').addEventListener('click', upgradeContainer);
  byId('openCreateContainer').addEventListener('click', openCreateContainer);
  byId('createContainerButton').addEventListener('click', createContainer);
  byId('pullImageButton').addEventListener('click', pullImage);
  byId('showIntermediateImages').addEventListener('change', function () { state.showIntermediate = this.checked; loadImages(); });
  byId('createVolumeButton').addEventListener('click', createVolume);
  byId('startDockerButton').addEventListener('click', function () { runEngineAction('start'); });
  byId('restartDockerButton').addEventListener('click', function () { runEngineAction('restart'); });
  byId('stopDockerButton').addEventListener('click', function () { runEngineAction('stop'); });
  byId('startAllContainersButton').addEventListener('click', function () { runBulkContainerAction('start'); });
  byId('restartAllContainersButton').addEventListener('click', function () { runBulkContainerAction('restart'); });
  byId('stopAllContainersButton').addEventListener('click', function () { runBulkContainerAction('stop'); });
  byId('confirmAcceptButton').addEventListener('click', acceptConfirm);
  byId('confirmCancelButton').addEventListener('click', closeConfirm);
  byId('confirmModal').addEventListener('keydown', function (event) { if (event.key === 'Escape') closeConfirm(); });
  byId('refreshButton').addEventListener('click', function () { return window.XiaomiPluginWorkbench.refresh(this,function(){return state.page==='overview'?Promise.all([loadOverview(true),loadContainers()]):Promise.all([loadOverview(false),switchPage(state.page)]);}); });
  byId('pullImage').addEventListener('keydown', function (event) { if (event.key === 'Enter') pullImage(); });
  byId('volumeName').addEventListener('keydown', function (event) { if (event.key === 'Enter') createVolume(); });

  resourceTables.containers.body.addEventListener('click', function (event) {
    var button = event.target.closest('button'); if (!button) return;
    if (button.hasAttribute('data-container-op')) runContainerAction(button, button.getAttribute('data-target'), button.getAttribute('data-container-op'));
    if (button.hasAttribute('data-container-remove')) removeContainer(button);
    if (button.hasAttribute('data-container-inspect')) inspectContainer(button);
  });
  resourceTables.images.body.addEventListener('click', function (event) { var button = event.target.closest('[data-image-remove]'); if (button) removeImage(button); });
  resourceTables.volumes.body.addEventListener('click', function (event) { var button = event.target.closest('[data-volume-remove]'); if (button) removeVolume(button.getAttribute('data-volume-remove')); });
  byId('refreshNetworks').addEventListener('click', function () { return window.XiaomiPluginWorkbench.refresh(this, loadNetworks); });
  resourceTables.networks.body.addEventListener('click', function (event) {
    var button = event.target.closest('[data-network]');
    if (!button) return;
    var item = networks.find(function (network) { return (network.id || network.name) === button.dataset.network; });
    if (item) showTextModal(item.name, '网络详情', '网络 ID：' + item.id + '\n驱动：' + item.driver + '\n作用域：' + item.scope +
      '\n子网：' + ((item.subnets || []).join(', ') || '无') + '\n内部网络：' + (item.internal ? '是' : '否') +
      '\n允许手动接入：' + (item.attachable ? '是' : '否'));
  });

  var swipeStart = null;
  byId('shell').addEventListener('touchstart', function (event) {
    if (!byId('modalBackdrop').hidden || event.touches.length !== 1) return;
    if (event.target.closest('input,textarea,select,button,pre')) return;
    swipeStart = { x: event.touches[0].clientX, y: event.touches[0].clientY };
  }, { passive: true });
  byId('shell').addEventListener('touchend', function (event) {
    if (!swipeStart || !event.changedTouches.length) return;
    var dx = event.changedTouches[0].clientX - swipeStart.x;
    var dy = event.changedTouches[0].clientY - swipeStart.y;
    swipeStart = null;
    if (Math.abs(dx) < 65 || Math.abs(dx) < Math.abs(dy) * 1.35) return;
    var index = pageOrder.indexOf(state.page);
    if (dx < 0 && index < pageOrder.length - 1) switchPage(pageOrder[index + 1]);
    if (dx > 0 && index > 0) switchPage(pageOrder[index - 1]);
  }, { passive: true });

  var statsTimer=null,statsBusy=false,statsDisposed=false;
  var visibilityDocument = document.documentElement.ownerDocument || document;
  var operationTitles = { image_pull: '拉取镜像', container_create: '创建容器', engine_action: 'Docker 服务操作',
    container_action: '容器操作', container_bulk_action: '批量容器操作' };
  var operationVerbs = { start: '启动', stop: '停止', restart: '重启', pause: '暂停', unpause: '继续', remove: '删除' };

  function operationTitle(action, verb) {
    if (!operationVerbs[verb]) return operationTitles[action] || 'Docker 后台操作';
    var resource = action === 'engine_action' ? ' Docker' : action === 'container_bulk_action' ? '全部容器' : '容器';
    return operationVerbs[verb] + resource;
  }

  function renderOperation(task) {
    if (task.state === 'running' && !activeUpgrade) renderTaskCard('upgradeStatus', null);
    renderTaskCard('operationStatus', task);
  }
  function waitForOperation(task, statusAction) {
    function pollAgain(delay) {
      return new Promise(function (resolve, reject) {
        window.XiaomiPluginClient.setTimer(function () { waitForOperation(task, statusAction).then(resolve, reject); }, delay);
      });
    }
    return api(statusAction, { taskId: task.taskId }).catch(function (error) {
      if (statsDisposed) throw error;
      if (error.rejected) {
        renderOperation(Object.assign({}, task, { state: 'missing', message: error.message }));
        throw error;
      }
      if (error.code !== 'REQUEST_CANCELLED') {
        task.message = '暂时无法读取进度，正在重新连接…';
        renderOperation(task);
      }
      return null;
    }).then(function (status) {
      if (!status) return pollAgain(3500);
      if (status.state === 'maintenance') {
        task.message = status.message;
        renderOperation(task);
        return pollAgain(3500);
      }
      Object.assign(task, status);
      renderOperation(task);
      if (task.state === 'success') return task.result || task;
      if (task.state === 'error') throw new Error(task.message || '后台操作失败');
      if (task.state !== 'running') throw new Error('后台记录不可用，请核对实际结果后再操作');
      return pollAgain(1800);
    });
  }
  function submitOperation(action, payload, onAccepted) {
    return api(action, payload).then(function (result) {
      if (!result.accepted || !result.taskId) return result;
      if (onAccepted) onAccepted();
      var statusAction = action === 'container_bulk_action' ? 'container_bulk_status' : 'docker_operation_status';
      var task = Object.assign({ state: 'running', title: operationTitle(action, payload.operation) }, result);
      renderOperation(task);
      return waitForOperation(task, statusAction);
    });
  }
  function resumeOperation(statusAction) {
    return api(statusAction, {}).then(function (task) {
      if (statsDisposed) return;
      if (task.state === 'maintenance') {
        window.XiaomiPluginClient.setTimer(function () { resumeOperation(statusAction); }, 3500);
        return;
      }
      if (task.state !== 'running' || !task.taskId) return;
      task.title = operationTitle(statusAction === 'container_bulk_status' ? 'container_bulk_action' : task.action, task.operation);
      renderOperation(task);
      return waitForOperation(task, statusAction).then(function (result) {
        showToast(result.message || '后台操作已完成');
        return Promise.all([loadOverview(), switchPage(state.page)]);
      }).catch(function (error) { if (!statsDisposed) showToast(error.message, true); });
    }).catch(function () { /* Status lookups can be unavailable on older helpers. */ });
  }
  function memoryBytes(text) {var m=String(text||'').trim().match(/^([\d.]+)\s*([kmgt]?i?b)/i);if(!m)return 0;var unit=m[2].toLowerCase(),index='kmgt'.indexOf(unit[0])+1;return Number(m[1])*Math.pow(unit.includes('i')?1024:1000,index);}
  function loadContainerStats() {
    window.XiaomiPluginClient.clearTimer(statsTimer);if(statsBusy||statsDisposed||state.page!=='containers'||document.hidden)return;
    statsBusy=true;return api('container_stats').then(function (data) {
      var rows=data.stats||[];byId('containerCpu').textContent=rows.reduce(function(sum,r){return sum+(parseFloat(r.CPUPerc)||0);},0).toFixed(1)+'%';
      byId('containerMemory').textContent=formatBytes(rows.reduce(function(sum,r){return sum+memoryBytes(String(r.MemUsage||'').split('/')[0]);},0));
      byId('statsNote').textContent='当前 '+rows.length+' 个运行容器 · 每 10 秒更新 · '+new Date().toLocaleTimeString();
    }).catch(function(){byId('containerCpu').textContent='—';byId('containerMemory').textContent='—';byId('statsNote').textContent='资源采样暂不可用，可稍后刷新';}).finally(function(){statsBusy=false;if(!statsDisposed&&state.page==='containers')statsTimer=window.XiaomiPluginClient.setTimer(loadContainers,10000);});
  }
  function visibilityChanged() {
    if (byId('operationStatus').dataset.state !== 'running') renderTaskCard('operationStatus', null);
    if (lastUpgrade && !activeUpgrade) {
      lastUpgrade = null;
      renderTaskCard('upgradeStatus', null);
      updateUpgradeIndicators();
    }
    if (visibilityDocument.hidden) window.XiaomiPluginClient.clearTimer(statsTimer);
    else loadContainerStats();
  }
  function disposeStats() {
    statsDisposed = true;
    window.XiaomiPluginClient.clearTimer(statsTimer);
    visibilityDocument.removeEventListener('visibilitychange', visibilityChanged);
  }
  window.addEventListener('pagehide',disposeStats);window.addEventListener('unmount',disposeStats);
  visibilityDocument.addEventListener('visibilitychange', visibilityChanged);
  loadOverview();
  loadContainers();
  resumeOperation('docker_operation_status');
  resumeOperation('container_bulk_status');
  resumeContainerUpgrade();
}());
