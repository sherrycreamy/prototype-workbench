/**
 * design-bundle 结构提取器：整段作为字符串交给 Playwright 的 page.evaluate 执行。
 * 只依赖浏览器 DOM，不联网、不改页面、不引用外部脚本。
 * 输出一棵带实测 bbox / computedStyle / 文本 / 图片 / 层级的节点树。
 *
 * 选择器规则与 preview-overlay.js 保持一致，方便下游把节点和元素评论对上。
 */
(function () {
  'use strict';

  var MAX_NODES = 2000;
  var MAX_TEXT = 300;
  var LOCAL_ORIGIN = 'http://sd.local';
  var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, SVG: 1, PATH: 1, IFRAME: 1 };
  var STYLE_KEYS = [
    'display', 'position', 'color', 'backgroundColor', 'backgroundImage', 'fontFamily', 'fontSize',
    'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'textAlign', 'textDecorationLine',
    'whiteSpace', 'opacity', 'borderTopWidth', 'borderTopColor', 'borderTopStyle', 'borderRadius',
    'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'marginTop', 'marginRight',
    'marginBottom', 'marginLeft', 'gap', 'flexDirection', 'justifyContent', 'alignItems',
    'boxShadow', 'overflow', 'width', 'height', 'zIndex', 'transform'
  ];
  var ATTR_KEYS = ['src', 'href', 'alt', 'aria-label', 'placeholder', 'type', 'role', 'title', 'id'];

  var counter = 0;
  var truncated = false;
  var nodes = [];
  var external = [];
  var fontFamilies = [];

  function isIdent(v) {
    return !!v && /^-?[a-zA-Z_][a-zA-Z0-9_-]*$/.test(v);
  }

  function partOf(el) {
    var classes = el.classList ? Array.prototype.slice.call(el.classList) : [];
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || null,
      testId: el.getAttribute ? el.getAttribute('data-testid') : null,
      classes: classes.filter(isIdent).slice(0, 2)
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

  /** computedStyle 的颜色统一成 #rrggbb，透明色返回 null，方便直接喂给 Figma Variables */
  function toHex(v) {
    if (!v) return null;
    var m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(v);
    if (!m) return null;
    var alpha = /rgba\([^)]*,\s*([\d.]+)\s*\)/i.exec(v);
    if (alpha && Number(alpha[1]) < 0.02) return null;
    return '#' + [m[1], m[2], m[3]].map(function (n) {
      var h = Number(n).toString(16);
      return h.length === 1 ? '0' + h : h;
    }).join('');
  }

  function addExternal(raw) {
    if (!raw) return;
    var v = String(raw).trim();
    if (!/^https?:\/\//i.test(v)) return;
    if (v.indexOf(LOCAL_ORIGIN) === 0) return;
    if (external.indexOf(v) < 0) external.push(v);
  }

  function directText(el) {
    var out = '';
    for (var i = 0; i < el.childNodes.length; i++) {
      var n = el.childNodes[i];
      if (n && n.nodeType === 3) out += n.nodeValue || '';
    }
    return out.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
  }

  function styleOf(cs) {
    var out = {};
    for (var i = 0; i < STYLE_KEYS.length; i++) {
      var key = STYLE_KEYS[i];
      var v = cs.getPropertyValue(key.replace(/[A-Z]/g, function (c) { return '-' + c.toLowerCase(); }));
      out[key] = v === undefined || v === null ? '' : String(v);
    }
    return out;
  }

  function attributesOf(el) {
    var out = {};
    for (var i = 0; i < ATTR_KEYS.length; i++) {
      var key = ATTR_KEYS[i];
      var v = el.getAttribute(key);
      if (v !== null && v !== '') out[key] = String(v).slice(0, 200);
    }
    return out;
  }

  function walk(el, parentId, depth) {
    if (!el || el.nodeType !== 1 || SKIP_TAGS[el.tagName]) return;
    if (counter >= MAX_NODES) { truncated = true; return; }

    var id = 'n' + counter++;
    var tag = el.tagName.toLowerCase();
    var rect = el.getBoundingClientRect();
    var cs = window.getComputedStyle(el);
    var style = styleOf(cs);
    var text = directText(el);
    var attrs = attributesOf(el);

    if (style.fontFamily && fontFamilies.indexOf(style.fontFamily) < 0) fontFamilies.push(style.fontFamily);

    var image = null;
    if (tag === 'img') {
      image = { src: el.currentSrc || el.getAttribute('src') || '', kind: 'img' };
    } else if (style.backgroundImage && style.backgroundImage !== 'none') {
      var m = /url\(\s*['"]?([^'")]+)['"]?\s*\)/.exec(style.backgroundImage);
      if (m) image = { src: m[1], kind: 'background' };
    }
    if (image) addExternal(image.src);

    var bbox = {
      x: Math.round(rect.left + window.scrollX),
      y: Math.round(rect.top + window.scrollY),
      width: Math.round(rect.width),
      height: Math.round(rect.height)
    };
    var visible = bbox.width > 0 && bbox.height > 0 &&
      style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity || 1) > 0.01;

    nodes.push({
      id: id,
      parentId: parentId,
      depth: depth,
      tag: tag,
      selector: buildSelector(el),
      bbox: bbox,
      visible: visible,
      text: text || null,
      label: attrs.alt || attrs['aria-label'] || attrs.placeholder || null,
      attributes: attrs,
      style: style,
      colors: {
        color: toHex(cs.color),
        backgroundColor: toHex(cs.backgroundColor),
        borderColor: toHex(cs.borderTopColor)
      },
      image: image
    });

    var children = el.children;
    for (var j = 0; j < children.length; j++) walk(children[j], id, depth + 1);
  }

  var docEl = document.documentElement;
  var body = document.body || docEl;
  // 页面里显式写的外链：即使被 route 拦掉也要记进清单，别让下游以为素材齐了
  var refs = document.querySelectorAll('img[src], link[href], script[src], source[src]');
  for (var i = 0; i < refs.length; i++) {
    var attr = refs[i].tagName === 'LINK' ? 'href' : 'src';
    addExternal(refs[i].getAttribute(attr));
    if (attr === 'src') addExternal(refs[i].currentSrc);
  }

  walk(body, null, 0);

  return {
    title: document.title || '',
    viewport: { width: window.innerWidth, height: window.innerHeight },
    docSize: {
      width: Math.max(docEl.scrollWidth, body.scrollWidth || 0, window.innerWidth),
      height: Math.max(docEl.scrollHeight, body.scrollHeight || 0, window.innerHeight)
    },
    nodeCount: nodes.length,
    truncated: truncated,
    fontFamilies: fontFamilies,
    externalResources: external,
    nodes: nodes
  };
})();
