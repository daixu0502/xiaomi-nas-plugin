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
  var containerSequence=0;
  var containerRows = new Map();
  var activeUpgrade = null;
  var toastTimer = null;
  var confirmCallback = null;
  var detailTrigger = null;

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
    state.page = page;
    document.querySelectorAll('.tab').forEach(function (tab) {
      tab.classList.toggle('active', tab.getAttribute('data-page') === page);
    });
    document.querySelectorAll('.page').forEach(function (section) {
      section.classList.toggle('active', section.id === 'page-' + page);
    });
    if (page === 'overview') return loadOverview();
    if (page === 'containers') return loadContainers();
    if (page === 'images') return loadImages();
    if (page === 'volumes') return loadVolumes();
    if (page === 'networks') return loadNetworks();
  }

  function alignResources(id) { byId(id).querySelectorAll('.resource-card').forEach(function(card){window.XiaomiPluginWorkbench.alignRow(card,'.resource-head','.resource-actions');}); }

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
        state.volumes = [];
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
        state.volumes = volumeData.volumes || [];
        byId('volumeMetric').textContent = state.volumes.length;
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
    var container = byId('containerList');
    var filtered = state.containers.filter(function (item) {
      if (state.containerFilter === 'running') return item.running;
      if (state.containerFilter === 'stopped') return !item.running;
      return true;
    });
    var running = state.containers.filter(function (item) { return item.running; }).length;
    byId('runningMetric').textContent=running;
    byId('stoppedMetric').textContent=state.containers.length-running;
    byId('containerSummary').textContent = state.containers.length + ' 个容器 · ' + running + ' 个运行中';
    if (!filtered.length) {
      containerRows.clear();
      container.className = 'empty-state';
      container.textContent = state.containers.length ? '当前筛选条件下没有容器。' : '还没有容器，可以点击右上角创建。';
      return;
    }
    if (container.className !== 'stack') {
      container.className = 'stack';
      container.textContent = '';
    }
    var visibleRows = new Set(filtered.map(function (item) { return item.name || item.id; }));
    containerRows.forEach(function (row, key) {
      if (visibleRows.has(key)) return;
      row.element.remove();
      containerRows.delete(key);
    });
    filtered.forEach(function (item, index) {
      var actions = [];
      if (item.paused) actions.push('<button class="primary-button" data-container-op="unpause" data-target="' + escapeHtml(item.id) + '">继续</button>');
      else if (item.running) {
        actions.push('<button class="action-button stop-button" data-container-op="stop" data-target="' + escapeHtml(item.id) + '">停止</button>');
        actions.push('<button class="action-button" data-container-op="restart" data-target="' + escapeHtml(item.id) + '">重启</button>');
        actions.push('<button class="action-button" data-container-op="pause" data-target="' + escapeHtml(item.id) + '">暂停</button>');
      } else actions.push('<button class="primary-button" data-container-op="start" data-target="' + escapeHtml(item.id) + '">启动</button>');
      actions.push('<button class="action-button upgrade-button" data-container-upgrade="' + escapeHtml(item.id) + '" data-name="' + escapeHtml(item.name) + '" data-image="' + escapeHtml(item.image) + '">升级</button>');
      actions.push('<button class="action-button" data-container-logs="' + escapeHtml(item.id) + '" data-name="' + escapeHtml(item.name) + '">日志</button>');
      actions.push('<button class="action-button" data-container-inspect="' + escapeHtml(item.id) + '" data-name="' + escapeHtml(item.name) + '">详情</button>');
      actions.push('<button class="danger-button" data-container-remove="' + escapeHtml(item.id) + '" data-name="' + escapeHtml(item.name) + '" data-running="' + item.running + '">删除</button>');
      var markup = '<div class="resource-head"><div class="resource-title"><h3>' + escapeHtml(item.name || item.id) +
        '</h3></div><div class="container-row-state"><span class="badge ' + escapeHtml(item.state) +
        (item.paused ? ' paused' : '') + '">' + escapeHtml(containerStateLabel(item)) +
        '</span></div></div><div class="resource-actions">' + actions.join('') + '</div>';
      var key = item.name || item.id;
      var previous = containerRows.get(key);
      var card = previous && previous.element;
      if (!previous || previous.markup !== markup) {
        var oldToggle = card && card.querySelector('.workbench-more');
        var restoreFocus = card && card.querySelector('button:focus');
        var next = document.createElement('article');
        next.className = 'resource-card';
        next.innerHTML = markup;
        var controls = next.querySelector('.resource-actions');
        window.XiaomiPluginWorkbench.actionsMenu(controls, function (button) {
          return button.hasAttribute('data-container-inspect') || button.hasAttribute('data-container-upgrade') ||
            ['start', 'stop', 'unpause'].includes(button.dataset.containerOp);
        });
        var toggle = controls.querySelector('.workbench-more');
        toggle.className = 'action-button workbench-more';
        if (oldToggle && oldToggle.getAttribute('aria-expanded') === 'true') toggle.click();
        window.XiaomiPluginWorkbench.alignRow(next, '.resource-head', '.resource-actions');
        if (card) card.replaceWith(next);
        card = next;
        containerRows.set(key, { element: card, markup: markup });
      }
      if (container.children[index] !== card) container.insertBefore(card, container.children[index] || null);
      if (restoreFocus) toggle.focus({ preventScroll: true });
    });
    updateUpgradeButtons();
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
      byId('containerSummary').textContent='刷新失败，当前为上次结果：'+error.message;showToast(error.message,true);
      if(state.page==='containers')statsTimer=window.XiaomiPluginClient.setTimer(loadContainers,10000);
    });
  }
  function runContainerAction(button, target, operation) {
    var inline = ['start', 'stop', 'restart'].indexOf(operation) >= 0;
    var progressLabels = { start: '启动中', stop: '停止中', restart: '重启中' };
    if (inline) setButtonLoading(button, true, progressLabels[operation]);
    else setBusy(true, '正在执行容器操作…');
    submitOperation('container_action', { target: target, operation: operation }).then(function (data) {
      showToast(data.message || '操作完成'); return loadContainers();
    }).catch(function (error) { showToast(error.message, true); }).finally(function () {
      if (inline) setButtonLoading(button, false);
      else setBusy(false);
    });
  }
  function updateUpgradeButtons() {
    byId('containerList').querySelectorAll('[data-container-upgrade]').forEach(function (button) {
      var upgrading = activeUpgrade && (activeUpgrade.name ? button.dataset.name === activeUpgrade.name :
        button.dataset.containerUpgrade === activeUpgrade.target);
      if (upgrading && !button.classList.contains('button-loading')) setButtonLoading(button, true, '升级中');
      if (!upgrading && button.classList.contains('button-loading')) setButtonLoading(button, false);
      button.disabled = Boolean(activeUpgrade);
      if (upgrading) button.setAttribute('aria-busy', 'true');
      else button.removeAttribute('aria-busy');
      button.title = upgrading ? activeUpgrade.message : activeUpgrade ? '请等当前容器升级完成' : '';
    });
  }

  function renderUpgrade(task) {
    var status = byId('upgradeStatus');
    var message = task.state === 'running' && task.name ? task.name + ' · ' + task.message : task.message;
    status.dataset.state = task.state;
    if (status.textContent !== message) status.textContent = message;
    status.hidden = false;
    updateUpgradeButtons();
  }

  function finishUpgrade(result) {
    activeUpgrade = null;
    renderUpgrade(result);
    showToast(result.message, result.state !== 'success');
    loadContainers();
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
      if (task.state === 'running') activeUpgrade = task;
      renderUpgrade(task);
      if (activeUpgrade) scheduleUpgradePoll(task, 1800);
    }).catch(function () {
      if (!statsDisposed && !activeUpgrade) window.XiaomiPluginClient.setTimer(resumeContainerUpgrade, 3500);
    });
  }

  function upgradeContainer(button) {
    if (activeUpgrade) return;
    var target = button.getAttribute('data-container-upgrade');
    var name = button.getAttribute('data-name') || target;
    var image = button.getAttribute('data-image') || '当前镜像';
    showConfirm(
      '升级容器',
      '将拉取“' + image + '”的最新镜像，并按容器“' + name + '”当前的端口、挂载、环境变量、网络、用户、命令和重启策略重新创建。\n命名存储卷和绑定目录不会删除；运行中的服务会短暂中断，失败时将自动恢复旧容器。',
      '开始升级',
      false,
      function () {
        if (activeUpgrade) return;
        var task = { state: 'running', target: target, name: name, message: '正在准备升级…', checks: 0 };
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
      }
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
      api('container_bulk_action', { operation: operation }).then(function (data) {
        if (!data.accepted || !data.taskId) return data;
        return waitForBulkContainerTask(data.taskId, Date.now());
      }).then(function (data) {
        showToast(data.message || '操作完成'); return loadContainers();
      }).catch(function (error) { showToast(error.message, true); }).finally(function () {
        setControlGroupLoading(group, button, false);
      });
    });
  }
  function waitForBulkContainerTask(taskId, startedAt) {
    return api('container_bulk_status', { taskId: taskId }).then(function (data) {
      if (data.state === 'success') return data;
      if (data.state === 'error') throw new Error(data.message || '批量操作失败');
      if (Date.now() - startedAt > 360000) throw new Error('批量操作仍在后台进行，请稍后刷新容器列表');
      return new Promise(function (resolve, reject) {
        window.XiaomiPluginClient.setTimer(function () { waitForBulkContainerTask(taskId, startedAt).then(resolve, reject); }, 1500);
      });
    });
  }
  function removeContainer(button) {
    var name = button.getAttribute('data-name');
    var running = button.getAttribute('data-running') === 'true';
    showConfirm('删除容器', '确定删除容器“' + name + '”吗？\n不会自动删除镜像和命名存储卷。', '删除', true, function () {
      setBusy(true, '正在删除容器…');
      submitOperation('container_action', { target: button.getAttribute('data-container-remove'), operation: 'remove', force: running, volumes: false }).then(function () {
        showToast('容器已删除'); return loadContainers();
      }).catch(function (error) { showToast(error.message, true); }).finally(function () { setBusy(false); });
    });
  }

  function showTextModal(title, subtitle, content) {
    byId('textModalTitle').textContent = title;
    byId('textModalSubtitle').textContent = subtitle || '';
    byId('textModalContent').textContent = content || '';
    openModal('textModal');
  }
  function loadLogs(target, name) {
    setBusy(true, '正在读取日志…');
    api('container_logs', { target: target, tail: 300 }).then(function (data) {
      showTextModal(name + ' 日志', '最近 ' + data.tail + ' 行', data.logs || '没有日志输出');
    }).catch(function (error) { showToast(error.message, true); }).finally(function () { setBusy(false); });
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
      byId('containerDetailsTitle').textContent = (data.container.name || name || target) + ' 详情';
      renderContainerDetails(data.container);
      detailTrigger = button;
      openModal('containerDetails');
      byId('containerDetailsContent').scrollTop = 0;
      byId('closeContainerDetails').focus({ preventScroll: true });
    }).catch(function (error) { showToast(error.message, true); }).finally(function () { setBusy(false); });
  }

  var imageRequest = 0;
  function loadImages() {
    var generation = ++imageRequest;
    byId('imageSummary').textContent = '正在读取镜像…';
    byId('imageList').className = 'stack loading-row';
    byId('imageList').textContent = '正在读取…';
    return api('image_list', { includeIntermediate: state.showIntermediate }).then(function (data) {
      if (generation !== imageRequest) return;
      state.images = data.images || [];
      renderImages();
    }).catch(function (error) { if (generation !== imageRequest) return; byId('imageSummary').textContent = '镜像读取失败，请刷新重试'; byId('imageList').className = 'empty-state'; byId('imageList').textContent = error.message; showToast(error.message, true); });
  }
  function renderImages() {
    var container = byId('imageList');
    var intermediate = state.images.filter(function (item) { return item.intermediate; }).length;
    byId('imageSummary').textContent = state.showIntermediate ? (state.images.length - intermediate) + ' 个普通镜像 · ' + intermediate + ' 个构建中间镜像' : state.images.length + ' 个普通镜像';
    if (!state.images.length) { container.className = 'empty-state'; container.textContent = '还没有镜像，可在上方输入名称拉取。'; return; }
    container.className = 'stack';
    container.innerHTML = state.images.map(function (item) {
      var title = item.tags.length ? item.tags[0] : (item.intermediate ? '构建中间镜像' : '<none>:<none>');
      var extra = item.tags.slice(1);
      return '<article class="resource-card"><div class="resource-head"><div class="resource-title"><h3>' + escapeHtml(title) + '</h3><p>' + escapeHtml(item.id) + ' · ' + escapeHtml(formatDate(item.created)) + '</p></div><span class="badge">' + escapeHtml(formatBytes(item.size)) + '</span></div><div class="resource-meta"><span class="meta-chip">' + escapeHtml(item.os + '/' + item.architecture) + '</span>' + extra.map(function (tag) { return '<span class="meta-chip">' + escapeHtml(tag) + '</span>'; }).join('') + '</div><div class="resource-actions"><button class="danger-button" data-image-remove="' + escapeHtml(item.fullId) + '" data-name="' + escapeHtml(title) + '">删除镜像</button></div></article>';
    }).join('');
    alignResources('imageList');
  }
  function pullImage() {
    var image = byId('pullImage').value.trim();
    if (!image) return showToast('请输入镜像名称', true);
    setBusy(true, '正在拉取镜像，这可能需要几分钟…');
    submitOperation('image_pull', { image: image }).then(function (data) {
      byId('pullImage').value = ''; showToast(data.message || '镜像拉取完成'); return loadImages();
    }).catch(function (error) { showToast(error.message, true); }).finally(function () { setBusy(false); });
  }
  function removeImage(button) {
    showConfirm('删除镜像', '确定删除镜像“' + button.getAttribute('data-name') + '”吗？\n正在被容器使用的镜像不会被删除。', '删除', true, function () {
      setBusy(true, '正在删除镜像…');
      api('image_remove', { target: button.getAttribute('data-image-remove'), force: false }).then(function () {
        showToast('镜像已删除'); return loadImages();
      }).catch(function (error) { showToast(error.message, true); }).finally(function () { setBusy(false); });
    });
  }

  var networks = [];
  function loadNetworks() {
    return api('network_list').then(function (data) {
      networks = data.networks || []; byId('networkSummary').textContent = networks.length + ' 个网络';
      byId('networkList').innerHTML = networks.length ? networks.map(function (n,i) { return '<article class="resource-card"><div class="resource-head"><div class="resource-title"><h3>'+escapeHtml(n.name)+'</h3><p>'+escapeHtml((n.subnets || []).join(' · ') || (n.driver==='host'?'共享主机网络':'无分配子网'))+'</p></div><span class="badge">'+escapeHtml(n.driver)+'</span></div><div class="resource-actions"><button class="action-button" data-network="'+i+'">查看详情</button></div></article>'; }).join('') : '<p class="empty-state">没有可显示的网络</p>';
      alignResources('networkList');
    }).catch(function (error) { byId('networkSummary').textContent = error.message; });
  }
  byId('refreshNetworks').onclick = function(){return window.XiaomiPluginWorkbench.refresh(this,loadNetworks);};
  byId('networkList').onclick = function (event) { var button=event.target.closest('[data-network]');if(!button)return;var n=networks[Number(button.dataset.network)];if(n)showTextModal(n.name,'网络详情','网络 ID：'+n.id+'\n驱动：'+n.driver+'\n作用域：'+n.scope+'\n子网：'+((n.subnets||[]).join(', ')||'无')+'\n内部网络：'+(n.internal?'是':'否')+'\n允许手动接入：'+(n.attachable?'是':'否')); };

  function loadVolumes() {
    return api('volume_list').then(function (data) {
      state.volumes = data.volumes || []; renderVolumes();
    }).catch(function (error) { byId('volumeList').className = 'empty-state'; byId('volumeList').textContent = error.message; showToast(error.message, true); });
  }
  function renderVolumes() {
    var container = byId('volumeList');
    byId('volumeSummary').textContent = state.volumes.length + ' 个存储卷';
    if (!state.volumes.length) { container.className = 'empty-state'; container.textContent = '还没有命名存储卷。'; return; }
    container.className = 'stack';
    container.innerHTML = state.volumes.map(function (item) {
      return '<article class="resource-card"><div class="resource-head"><div class="resource-title"><h3>' + escapeHtml(item.name) + '</h3><p>' + escapeHtml(item.mountpoint || '—') + '</p></div><span class="badge">' + escapeHtml(item.driver) + '</span></div><div class="resource-meta"><span class="meta-chip">创建于 ' + escapeHtml(formatDate(item.created)) + '</span><span class="meta-chip">作用域 ' + escapeHtml(item.scope || 'local') + '</span></div><div class="resource-actions"><button class="danger-button" data-volume-remove="' + escapeHtml(item.name) + '">删除存储卷</button></div></article>';
    }).join('');
    alignResources('volumeList');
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
  function showConfirm(title, message, buttonLabel, danger, callback) {
    confirmCallback = callback;
    byId('confirmModal').classList.toggle('danger', Boolean(danger));
    byId('confirmTitle').textContent = title;
    byId('confirmMessage').textContent = message;
    byId('confirmAcceptButton').textContent = buttonLabel || '确认';
    byId('confirmAcceptButton').className = danger ? 'danger-button' : 'primary-button';
    openModal('confirmModal');
  }
  function closeModals() {
    confirmCallback = null;
    byId('modalBackdrop').hidden = true;
    document.querySelectorAll('.modal').forEach(function (modal) { modal.hidden = true; });
    document.body.style.overflow = '';
    if (detailTrigger) {
      var row = containerRows.get(detailTrigger.dataset.name || detailTrigger.dataset.containerInspect);
      if (row) row.element.querySelector('[data-container-inspect]').focus({ preventScroll: true });
      detailTrigger = null;
    }
  }
  function acceptConfirm() {
    var callback = confirmCallback;
    confirmCallback = null;
    closeModals();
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
    if (!image) return showToast('镜像为必填项', true);
    var payload = {
      name: byId('containerName').value.trim(), image: image,
      restartPolicy: byId('restartPolicy').value, network: byId('containerNetwork').value,
      ports: lines(byId('containerPorts').value), volumes: lines(byId('containerVolumes').value),
      env: lines(byId('containerEnv').value), command: byId('containerCommand').value.trim(),
      pull: byId('containerPull').checked, start: byId('containerStart').checked,
      readOnly: byId('containerReadOnly').checked
    };
    setBusy(true, payload.pull ? '正在准备镜像并创建容器…' : '正在创建容器…');
    submitOperation('container_create', payload).then(function (data) {
      closeModals(); showToast(data.message || '容器已创建');
      ['containerName', 'containerImage', 'containerPorts', 'containerVolumes', 'containerEnv', 'containerCommand'].forEach(function (id) { byId(id).value = ''; });
      return loadContainers();
    }).catch(function (error) { showToast(error.message, true); }).finally(function () { setBusy(false); });
  }

  document.querySelectorAll('.tab').forEach(function (tab) { tab.addEventListener('click', function () { switchPage(tab.getAttribute('data-page')); }); });
  document.querySelectorAll('[data-go]').forEach(function (button) { button.addEventListener('click', function () { switchPage(button.getAttribute('data-go')); }); });
  document.querySelectorAll('.filter').forEach(function (button) {
    button.addEventListener('click', function () {
      state.containerFilter = button.getAttribute('data-filter');
      document.querySelectorAll('.filter').forEach(function (item) { item.classList.toggle('active', item === button); });
      renderContainers();
    });
  });
  document.querySelectorAll('.close-modal').forEach(function (button) { button.addEventListener('click', closeModals); });
  byId('containerDetails').addEventListener('keydown', function (event) {
    if (event.key === 'Escape') closeModals();
  });
  byId('modalBackdrop').addEventListener('click', closeModals);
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
  byId('refreshButton').addEventListener('click', function () { return window.XiaomiPluginWorkbench.refresh(this,function(){return state.page==='overview'?Promise.all([loadOverview(true),loadContainers()]):Promise.all([loadOverview(false),switchPage(state.page)]);}); });
  byId('pullImage').addEventListener('keydown', function (event) { if (event.key === 'Enter') pullImage(); });
  byId('volumeName').addEventListener('keydown', function (event) { if (event.key === 'Enter') createVolume(); });

  byId('containerList').addEventListener('click', function (event) {
    var button = event.target.closest('button'); if (!button) return;
    if (button.hasAttribute('data-container-op')) runContainerAction(button, button.getAttribute('data-target'), button.getAttribute('data-container-op'));
    if (button.hasAttribute('data-container-upgrade')) upgradeContainer(button);
    if (button.hasAttribute('data-container-remove')) removeContainer(button);
    if (button.hasAttribute('data-container-logs')) loadLogs(button.getAttribute('data-container-logs'), button.getAttribute('data-name'));
    if (button.hasAttribute('data-container-inspect')) inspectContainer(button);
  });
  byId('imageList').addEventListener('click', function (event) { var button = event.target.closest('[data-image-remove]'); if (button) removeImage(button); });
  byId('volumeList').addEventListener('click', function (event) { var button = event.target.closest('[data-volume-remove]'); if (button) removeVolume(button.getAttribute('data-volume-remove')); });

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
  function renderOperation(task) {
    var status=byId('operationStatus');status.hidden=task.state==='idle';
    status.textContent='最近操作：'+(task.message||'')+(task.updatedAt?' · '+formatDate(task.updatedAt*1000):'');
  }
  function waitForOperation(taskId) {
    return api('docker_operation_status', {taskId:taskId}).then(function(task) {
      renderOperation(task);
      if(task.state==='success')return task.result||{message:task.message};
      if(task.state==='error')throw new Error(task.message||'后台操作失败');
      if(task.state!=='running')throw new Error('后台记录不可用，请核对实际结果后再操作');
      if(!byId('busy').hidden)byId('busyText').textContent=task.message+'，关闭页面后仍会继续';
      return new Promise(function(resolve,reject) {
        window.XiaomiPluginClient.setTimer(function(){waitForOperation(taskId).then(resolve,reject);},1800);
      });
    });
  }
  function submitOperation(action,payload) {
    return api(action,payload).then(function(result) {
      return result.accepted&&result.taskId?waitForOperation(result.taskId):result;
    });
  }
  function resumeOperation() {
    return api('docker_operation_status',{}).then(function(task) {
      renderOperation(task);
      if(task.state==='running') {
        setBusy(true,task.message);
        return waitForOperation(task.taskId).then(function(result) {
          showToast(result.message||'后台操作已完成');return Promise.all([loadOverview(),loadContainers()]);
        }).finally(function(){setBusy(false);});
      }
      if(task.state==='error')showToast(task.message,true);
    }).catch(function(error){if(!statsDisposed)showToast(error.message,true);});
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
  function disposeStats(){statsDisposed=true;window.XiaomiPluginClient.clearTimer(statsTimer);}
  window.addEventListener('pagehide',disposeStats);window.addEventListener('unmount',disposeStats);
  document.addEventListener('visibilitychange',function(){if(document.hidden)window.XiaomiPluginClient.clearTimer(statsTimer);else loadContainerStats();});
  loadOverview();
  loadContainers();
  resumeOperation();
  resumeContainerUpgrade();
}());
