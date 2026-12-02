/**
 * 预览页注入脚本（由服务端在返回 HTML 时注入，不改原型文件本身）。
 * 职责：元素拾取与高亮、生成选择器、画评论标记点、把失效元素报回去。
 *
 * 与宿主只通过 postMessage 通信。iframe 是 sandbox 无 same-origin 的，
 * 所以 origin 会是 "null"，宿主用 event.source === iframe.contentWindow 校验。
 */
(function () {
  if (window.__workbenchOverlay) return;
  window.__workbenchOverlay = true;

  var HOST = 'workbench';
  var SELF = 'workbench-overlay';
  var overlay = null;
  var highlightBox = null;
  var markerLayer = null;
  var commentMode = false;
  var comments = [];
  var hovered = null;

  function post(type, payload) {
    var msg = { source: SELF, type: type };
    if (payload) for (var k in payload) msg[k] = payload[k];
    try {
      window.parent.postMessage(msg, '*');
    } catch {
      /* 宿主不在时静默 */
    }
  }

  /* ---------------- 选择器（与服务端 selector.ts 同一套规则） ---------------- */

  function isIdent(v) {
    return typeof v === 'string' && /^[A-Za-z0-9_-]+$/.test(v);
  }

  function partOf(el) {
    var classes = el.classList ? Array.prototype.slice.call(el.classList) : [];
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || null,
      testId: el.getAttribute ? el.getAttribute('data-testid') : null,
      classes: classes.filter(isIdent).slice(0, 2),
    };
  }

  function partToSelector(p) {
    if (isIdent(p.id)) return '#' + p.id;
    var s = p.tag;
    if (isIdent(p.testId)) s += '[data-testid="' + p.testId + '"]';
    if (p.classes.length) s += p.classes.map(function (c) { return '.' + c; }).join('');
    if (p.index > 0) s += ':nth-of-type(' + p.index + ')';
    return s;
  }

  function nthOfType(el) {
    var parent = el.parentElement;
    if (!parent) return 0;
    var same = 0;
    var index = 0;
    for (var i = 0; i < parent.children.length; i++) {
      var sib = parent.children[i];
      if (sib.tagName === el.tagName) {
        same++;
        if (sib === el) index = same;
      }
    }
    return same === 1 ? 0 : index;
  }

  function buildSelector(el) {
    var parts = [];
    var node = el;
    while (node && node.nodeType === 1 && node.tagName.toLowerCase() !== 'html') {
      var p = partOf(node);
      if (isIdent(p.id)) return '#' + p.id;
      p.index = nthOfType(node);
      parts.unshift(p);
      node = node.parentElement;
    }
    return parts.map(partToSelector).join(' > ');
  }

  function pageRect(el) {
    var r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left + window.scrollX),
      y: Math.round(r.top + window.scrollY),
      w: Math.round(r.width),
      h: Math.round(r.height),
    };
  }

  /* ---------------------------- 覆盖层与标记点 ---------------------------- */

  function ensureOverlay() {
    if (overlay && overlay.isConnected) return;
    overlay = document.createElement('div');
    overlay.setAttribute('data-wb-overlay', '1');
    overlay.style.cssText =
      'position:absolute;left:0;top:0;width:0;height:0;z-index:2147483000;pointer-events:none;';
    markerLayer = document.createElement('div');
    markerLayer.setAttribute('data-wb-overlay', '1');
    markerLayer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;';
    overlay.appendChild(markerLayer);

    highlightBox = document.createElement('div');
    highlightBox.setAttribute('data-wb-overlay', '1');
    highlightBox.style.cssText =
      'position:absolute;display:none;border:1.5px solid #1d5fbf;background:rgba(29,95,191,0.08);' +
      'border-radius:2px;pointer-events:none;box-sizing:border-box;';
    overlay.appendChild(highlightBox);
    document.body.appendChild(overlay);
  }

  function clearHighlight() {
    hovered = null;
    if (highlightBox) highlightBox.style.display = 'none';
  }

  function showHighlight(el) {
    ensureOverlay();
    var r = el.getBoundingClientRect();
    highlightBox.style.display = 'block';
    highlightBox.style.left = r.left + window.scrollX + 'px';
    highlightBox.style.top = r.top + window.scrollY + 'px';
    highlightBox.style.width = r.width + 'px';
    highlightBox.style.height = r.height + 'px';
  }

  function clearMarkers() {
    if (markerLayer) markerLayer.innerHTML = '';
  }

  function renderMarkers() {
    ensureOverlay();
    clearMarkers();
    var stale = [];
    var alive = [];
    comments.forEach(function (c, i) {
      if (c.status === 'deleted') return;
      var el = null;
      try {
        el = document.querySelector(c.selector);
      } catch {
        el = null;
      }
      if (!el) {
        stale.push(c.id);
        return;
      }
      alive.push(c.id);
      var rect = pageRect(el);
      var dot = document.createElement('button');
      dot.setAttribute('data-wb-overlay', '1');
      dot.setAttribute('data-wb-comment', c.id);
      dot.setAttribute('title', c.text || '');
      dot.setAttribute('aria-label', '评论 ' + (c.text || '').slice(0, 20));
      dot.style.cssText =
        'position:absolute;width:18px;height:18px;padding:0;border-radius:50%;border:1.5px solid #fff;' +
        'background:' + (c.status === 'stale' ? '#92400e' : c.status === 'resolved' ? '#2e7d32' : '#1d5fbf') + ';' +
        'color:#fff;font:600 10px/15px system-ui,sans-serif;text-align:center;cursor:pointer;' +
        'pointer-events:auto;box-shadow:0 1px 3px rgba(0,0,0,0.25);' +
        'left:' + (rect.x + Math.max(rect.w - 9, 0)) + 'px;top:' + (rect.y - 9) + 'px;';
      dot.textContent = String(i + 1);
      dot.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        post('marker-click', { id: c.id });
      });
      markerLayer.appendChild(dot);
    });
    // 每次都回报完整命中结果：宿主才能既标失效、也把「元素回来了」的评论恢复成待处理。
    // 预览历史版本时宿主会推空列表，这里 checked=0，宿主据此跳过校验，不会误伤当前版本的评论。
    post('comments-checked', { alive: alive, stale: stale, checked: alive.length + stale.length });
    post('markers-rendered', { count: comments.length, stale: stale.length });
  }

  /* ------------------------- 画布里直接改文字 ------------------------- */

  var editMode = false;
  var editing = null;

  /** 当前 DOM 序列化回一份完整 HTML：去掉注入脚本、覆盖层和临时 contenteditable */
  function snapshot() {
    var copy = document.documentElement.cloneNode(true);
    var junk = copy.querySelectorAll('[data-wb-injected],[data-wb-overlay]');
    for (var i = 0; i < junk.length; i++) junk[i].parentNode.removeChild(junk[i]);
    var editable = copy.querySelectorAll('[contenteditable]');
    for (var j = 0; j < editable.length; j++) editable[j].removeAttribute('contenteditable');
    // 评论/改字模式设的光标是预览壳子的 UI 状态，不能写回原型文件
    copy.style.removeProperty('cursor');
    if (!copy.getAttribute('style')) copy.removeAttribute('style');
    return '<!doctype html>\n' + copy.outerHTML;
  }

  /** 只清编辑态，不动 DOM 里改过的文字，也不回报 */
  function stopEditing() {
    if (editing) editing.removeAttribute('contenteditable');
    editing = null;
  }

  /** 宿主点「保存修改」才调用：整页只回报一次，生成一个版本 */
  function commitEdit() {
    stopEditing();
    post('edited', { html: snapshot() });
  }

  function onEditClick(ev) {
    var el = ev.target;
    if (!el || el.nodeType !== 1) return;
    if (el.closest && el.closest('[data-wb-overlay]')) return;
    if (editing && (el === editing || editing.contains(el))) return;
    ev.preventDefault();
    ev.stopPropagation();
    // 换一个元素继续改，不提交；文字改动留在 DOM 里，点保存时一起存
    stopEditing();
    editing = el;
    el.setAttribute('contenteditable', 'true');
    el.focus();
    post('edit-start', { selector: buildSelector(el) });
  }

  /* ------------------------------ 事件绑定 ------------------------------ */

  function onMove(ev) {
    if (!commentMode) return;
    var el = ev.target;
    if (!el || el.nodeType !== 1) return;
    if (el.closest && el.closest('[data-wb-overlay]')) return;
    if (el === hovered) return;
    hovered = el;
    showHighlight(el);
  }

  function onClick(ev) {
    if (editMode) {
      onEditClick(ev);
      return;
    }
    if (!commentMode) return;
    var el = ev.target;
    if (!el || el.nodeType !== 1) return;
    if (el.closest && el.closest('[data-wb-overlay]')) return;
    ev.preventDefault();
    ev.stopPropagation();
    var selector = buildSelector(el);
    post('picked', {
      selector: selector,
      rect: pageRect(el),
      tag: el.tagName.toLowerCase(),
      text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60),
    });
    showHighlight(el);
  }

  /* ---------------- 取景状态：让服务端能截到当前滚动到的那一屏 ---------------- */

  // 有些原型是 body{overflow:hidden} + 内部容器滚动，此时 window.scrollY 恒为 0，
  // 要记住真正滚动的元素和它的选择器，服务端才能复现同一位置。
  var lastScrollTarget = null;
  var scrollTimer = null;

  function scrollState(requestId) {
    var x = window.pageXOffset || document.documentElement.scrollLeft || 0;
    var y = window.pageYOffset || document.documentElement.scrollTop || 0;
    var selector = null;
    var el = lastScrollTarget;
    if (el && el.isConnected && (el.scrollTop > 0 || el.scrollLeft > 0) &&
        (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)) {
      selector = buildSelector(el);
      x = el.scrollLeft;
      y = el.scrollTop;
    }
    post('scroll-state', {
      width: window.innerWidth,
      height: window.innerHeight,
      scrollX: x,
      scrollY: y,
      scrollTarget: selector,
      docHeight: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0),
      requestId: requestId || null,
    });
  }

  function scheduleScrollState() {
    if (scrollTimer) return;
    scrollTimer = setTimeout(function () {
      scrollTimer = null;
      scrollState(null);
    }, 80);
  }

  window.addEventListener('message', function (ev) {
    var data = ev.data;
    if (!data || data.source !== HOST) return;
    if (data.type === 'set-mode') {
      commentMode = !!data.enabled;
      if (commentMode) { stopEditing(); editMode = false; }
      document.documentElement.style.cursor = commentMode ? 'crosshair' : editMode ? 'text' : '';
      if (!commentMode) clearHighlight();
    } else if (data.type === 'set-edit') {
      editMode = !!data.enabled;
      // 退出改字只丢弃编辑态；未保存的改动由宿主重挂 iframe 恢复
      if (!editMode) stopEditing();
      if (editMode) commentMode = false;
      document.documentElement.style.cursor = editMode ? 'text' : '';
      clearHighlight();
    } else if (data.type === 'commit-edit') {
      commitEdit();
    } else if (data.type === 'set-comments') {
      comments = Array.isArray(data.comments) ? data.comments : [];
      renderMarkers();
    } else if (data.type === 'request-scroll-state') {
      // 点「截取画面」时主动拉一次，保证拿到的是按下按钮那一刻的位置
      scrollState(data.requestId || null);
    } else if (data.type === 'focus') {
      var target = null;
      try {
        target = data.selector ? document.querySelector(data.selector) : null;
      } catch {
        target = null;
      }
      if (target) {
        target.scrollIntoView({ block: 'center', behavior: 'smooth' });
        showHighlight(target);
        setTimeout(clearHighlight, 2000);
      }
    }
  });

  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('click', onClick, true);
  // 改动只通知宿主「有未保存改动」，绝不自动回报整页 HTML
  document.addEventListener(
    'input',
    function () {
      if (editMode && editing) post('edit-dirty');
    },
    true,
  );
  window.addEventListener('scroll', function (ev) {
    var t = ev.target;
    lastScrollTarget = t && t.nodeType === 1 && t !== document.documentElement && t !== document.body ? t : null;
    scheduleScrollState();
    if (commentMode) renderMarkers();
  }, true);
  window.addEventListener('resize', function () {
    scheduleScrollState();
    if (commentMode) renderMarkers();
  });

  function start() {
    ensureOverlay();
    post('ready');
    scrollState(null);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
