/*!
 * RTL Smart Engine v1.1.0
 * Dynamic, per-block bidirectional text direction engine for WebView2 / Chromium
 * and WebKit (WebKitGTK / WKWebView) pages.
 *
 * - Persian / Arabic / Hebrew text blocks get dir="rtl" (right aligned).
 * - Latin text blocks stay dir="ltr"; Latin blocks nested inside an RTL block
 *   are explicitly switched back to dir="ltr" (left aligned).
 * - Mixed text is decided with a weighted heuristic (share of RTL letters +
 *   first strong character) instead of blind dir="auto".
 * - Inputs, textareas and contenteditable editors follow the text as you type.
 *
 * The engine only touches elements that directly hold text (never flex/grid
 * layout containers, never html/body) so the page layout is preserved.
 */
(function () {
  'use strict';

  if (window.__RTL_SMART_ENGINE__) return;

  var BOOT = Object.assign(
    {
      enabled: true,
      rtlThreshold: 0.30,
      ltrThreshold: 0.15,
      maxTextLength: 6000,
      observeShadowRoots: true
    },
    (typeof window.__RTL_SMART_BOOT_CONFIG__ === 'object' && window.__RTL_SMART_BOOT_CONFIG__) || {}
  );

  if (!BOOT.enabled) {
    window.__RTL_SMART_ENGINE__ = { version: '1.1.0', disabled: true };
    return;
  }

  var HTML_NS = 'http://www.w3.org/1999/xhtml';
  var ATTR_DIR = 'data-rtl-smart';
  var ATTR_ALIGN = 'data-rtl-smart-align';
  var ATTR_LIST = 'data-rtl-smart-list';
  var STYLE_ID = 'rtl-smart-engine-style';

  /* Subtrees that are never text blocks and never descended into. */
  var SKIP_SUBTREE = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE', 'META', 'LINK', 'BASE',
    'CANVAS', 'VIDEO', 'AUDIO', 'IFRAME', 'FRAME', 'FRAMESET', 'OBJECT', 'EMBED',
    'MAP', 'AREA', 'SOURCE', 'TRACK', 'PARAM', 'PROGRESS', 'METER',
    'CODE', 'PRE', 'KBD', 'SAMP', 'VAR',
    'SVG', 'MATH', 'SELECT', 'OPTION', 'OPTGROUP', 'DATALIST',
    'BR', 'WBR', 'HR', 'IMG', 'PICTURE', 'SLOT'
  ]);

  /* Inline elements whose text is part of the parent's text run. */
  var INLINE_TEXT = new Set([
    'SPAN', 'A', 'B', 'STRONG', 'EM', 'I', 'U', 'S', 'STRIKE', 'SMALL', 'BIG', 'MARK',
    'SUB', 'SUP', 'ABBR', 'ACRONYM', 'CITE', 'Q', 'TIME', 'DATA', 'DFN', 'BDI', 'BDO',
    'FONT', 'TT', 'NOBR', 'LABEL', 'INS', 'DEL', 'RUBY', 'RB', 'RT', 'RP', 'RTC'
  ]);

  /* Inline elements that take part in the flow but contribute no text. */
  var IGNORED_INLINE = new Set([
    'BR', 'WBR', 'IMG', 'PICTURE', 'SOURCE', 'SVG', 'MATH', 'CANVAS', 'VIDEO', 'AUDIO',
    'IFRAME', 'FRAME', 'OBJECT', 'EMBED', 'MAP', 'AREA', 'TRACK', 'PARAM',
    'PROGRESS', 'METER', 'HR', 'INPUT', 'SELECT', 'TEXTAREA', 'DATALIST', 'SLOT',
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'CODE', 'PRE', 'KBD', 'SAMP', 'VAR'
  ]);

  var NEVER_DIRECT = new Set(['HTML', 'BODY']);

  /* ------------------------------------------------------------------ */
  /* Direction analysis                                                  */
  /* ------------------------------------------------------------------ */

  var LETTER_RE = /\p{L}/u;

  function isRtlLetter(cp) {
    return (
      (cp >= 0x05D0 && cp <= 0x05EA) || (cp >= 0x05EF && cp <= 0x05F2) ||            // Hebrew
      (cp >= 0x0620 && cp <= 0x064A) || (cp >= 0x066E && cp <= 0x066F) ||            // Arabic
      (cp >= 0x0671 && cp <= 0x06D3) || cp === 0x06D5 || (cp >= 0x06E5 && cp <= 0x06E6) ||
      (cp >= 0x06EE && cp <= 0x06EF) || (cp >= 0x06FA && cp <= 0x06FC) || cp === 0x06FF ||
      (cp >= 0x0750 && cp <= 0x077F) || (cp >= 0x08A0 && cp <= 0x08C9) ||            // Arabic Supplement / Extended-A
      (cp >= 0xFB50 && cp <= 0xFBC2) || (cp >= 0xFBD3 && cp <= 0xFD3D) ||            // Presentation Forms-A
      (cp >= 0xFD50 && cp <= 0xFD8F) || (cp >= 0xFD92 && cp <= 0xFDC7) ||
      (cp >= 0xFDF0 && cp <= 0xFDFB) ||
      (cp >= 0xFE70 && cp <= 0xFE74) || (cp >= 0xFE76 && cp <= 0xFEFC)              // Presentation Forms-B
    );
  }

  /**
   * Decide the base direction of a piece of text.
   * Returns { dir: 'rtl' | 'ltr' | null, rtl, ltr, first, share }.
   *   null  -> no strong directional character (neutral text, leave untouched)
   */
  function analyze(text) {
    if (!text) return { dir: null, rtl: 0, ltr: 0, first: null, share: 0 };
    var rtl = 0;
    var ltr = 0;
    var first = null;
    var limit = Math.min(text.length, BOOT.maxTextLength);
    for (var i = 0; i < limit; i++) {
      var cp = text.codePointAt(i);
      if (cp > 0xFFFF) i++;
      if (cp < 0x41) continue;                                   // digits, punctuation, controls, space
      if (cp <= 0x5A || (cp >= 0x61 && cp <= 0x7A)) {            // A-Z a-z
        ltr++;
        if (!first) first = 'ltr';
        continue;
      }
      if (cp <= 0x7F) continue;
      if (cp === 0x200F || cp === 0x061C) {                       // RLM / ALM
        rtl++;
        if (!first) first = 'rtl';
        continue;
      }
      if (cp === 0x200E) { if (!first) first = 'ltr'; continue; } // LRM
      if (cp >= 0xE000 && cp <= 0xF8FF) continue;                 // private use area (icon fonts)
      if (cp >= 0x1F000) continue;                                // emoji & symbols
      if (isRtlLetter(cp)) {
        rtl++;
        if (!first) first = 'rtl';
        continue;
      }
      if (LETTER_RE.test(String.fromCodePoint(cp))) {             // other letters (accented Latin, Greek, CJK, ...)
        ltr++;
        if (!first) first = 'ltr';
      }
    }
    if (!rtl && !ltr) return { dir: null, rtl: 0, ltr: 0, first: null, share: 0 };
    var share = rtl / (rtl + ltr);
    var dir;
    if (!rtl) dir = 'ltr';
    else if (!ltr) dir = 'rtl';
    else if (share >= BOOT.rtlThreshold) dir = 'rtl';
    else if (share <= BOOT.ltrThreshold) dir = 'ltr';
    else dir = first === 'rtl' ? 'rtl' : 'ltr';
    return { dir: dir, rtl: rtl, ltr: ltr, first: first, share: share };
  }

  /* ------------------------------------------------------------------ */
  /* Text collection (text that belongs to ONE block, inline children included) */
  /* ------------------------------------------------------------------ */

  function ownText(el) {
    var out = '';
    var nodes = el.childNodes;
    for (var i = 0; i < nodes.length; i++) {
      var c = nodes[i];
      var t = c.nodeType;
      if (t === 3) {
        out += c.data;
      } else if (t === 1) {
        if (c.namespaceURI !== HTML_NS) continue;
        var tag = c.tagName;
        if (IGNORED_INLINE.has(tag)) continue;
        if (INLINE_TEXT.has(tag)) {
          var s = inlineOnlyText(c, 0);
          if (s !== null) out += ' ' + s + ' ';
        }
        /* boundary elements (div, p, button, custom elements, ...) are processed on their own */
      }
      if (out.length > BOOT.maxTextLength * 2) break;
    }
    return out;
  }

  /* Text of an inline element, or null if it (illegally) contains block-level children. */
  function inlineOnlyText(node, depth) {
    if (depth > 24) return null;
    var out = '';
    var nodes = node.childNodes;
    for (var i = 0; i < nodes.length; i++) {
      var c = nodes[i];
      var t = c.nodeType;
      if (t === 3) {
        out += c.data;
      } else if (t === 1) {
        if (c.namespaceURI !== HTML_NS) continue;
        var tag = c.tagName;
        if (IGNORED_INLINE.has(tag)) continue;
        if (INLINE_TEXT.has(tag)) {
          var s = inlineOnlyText(c, depth + 1);
          if (s === null) return null;
          out += ' ' + s + ' ';
        } else {
          return null;
        }
      }
      if (out.length > BOOT.maxTextLength * 2) break;
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Applying direction                                                  */
  /* ------------------------------------------------------------------ */

  var state = new WeakMap();
  var listState = new WeakMap();
  var observedRoots = new WeakSet();
  var scannedShadowRoots = new WeakSet();
  var observers = [];

  var styleEl = null;

  function ensureStyle() {
    if (styleEl && styleEl.isConnected) return;
    var doc = document;
    if (!doc.documentElement) return;
    var existing = doc.getElementById(STYLE_ID);
    if (existing) { styleEl = existing; return; }
    var s = doc.createElement('style');
    s.id = STYLE_ID;
    s.textContent =
      '[' + ATTR_DIR + '="rtl"]{direction:rtl !important;}' +
      '[' + ATTR_DIR + '="ltr"]{direction:ltr !important;}' +
      '[' + ATTR_ALIGN + '="right"]{text-align:right !important;}' +
      '[' + ATTR_ALIGN + '="left"]{text-align:left !important;}';
    (doc.head || doc.documentElement).appendChild(s);
    styleEl = s;
  }

  function isFlexOrGrid(el) {
    var d = getComputedStyle(el).display;
    return d === 'flex' || d === 'inline-flex' || d === 'grid' || d === 'inline-grid';
  }

  /**
   * Force direction of el to `want` (unless it already has it naturally) and fix
   * physical alignment when the site uses explicit text-align:left/right.
   * Returns the effective direction ('rtl' | 'ltr').
   */
  function applyDir(el, want) {
    if (!styleEl || !styleEl.isConnected) ensureStyle();
    var st = state.get(el);
    if (st && st.dir === want) return want;
    var cs = getComputedStyle(el);
    if (!st && cs.direction === want) return want;

    if (!st) {
      st = { dir: null, hadDir: el.hasAttribute('dir'), origDir: el.getAttribute('dir') };
      state.set(el, st);
    }

    var ta = cs.textAlign;
    var disp = cs.display;
    var blockish = disp !== 'inline' && disp !== 'contents';
    var align = null;
    if (blockish) {
      if (want === 'rtl' && (ta === 'left' || ta === 'end')) align = 'right';
      else if (want === 'ltr' && (ta === 'right' || ta === 'end')) align = 'left';
    }

    el.setAttribute('dir', want);
    el.setAttribute(ATTR_DIR, want);
    if (align) el.setAttribute(ATTR_ALIGN, align);
    else el.removeAttribute(ATTR_ALIGN);
    st.dir = want;

    /* shadow root hosts: nothing else to do, the root's children are traversed separately */
    return want;
  }

  function restoreEl(el, st) {
    state.delete(el);
    if (st.hadDir) el.setAttribute('dir', st.origDir);
    else el.removeAttribute('dir');
    el.removeAttribute(ATTR_DIR);
    el.removeAttribute(ATTR_ALIGN);
  }

  /* ------------------------------------------------------------------ */
  /* Lists (li markers follow the li's own direction, not the text's)    */
  /* ------------------------------------------------------------------ */

  /* Text of a list item, excluding nested lists so sub-items don't decide the parent item. */
  function listItemText(el) {
    var out = '';
    (function walk(node) {
      var nodes = node.childNodes;
      for (var i = 0; i < nodes.length; i++) {
        var c = nodes[i];
        if (c.nodeType === 3) {
          out += c.data;
        } else if (c.nodeType === 1) {
          if (c.namespaceURI !== HTML_NS) continue;
          var tag = c.tagName;
          if (tag === 'UL' || tag === 'OL') continue;
          if (SKIP_SUBTREE.has(tag)) continue;
          walk(c);
        }
        if (out.length > BOOT.maxTextLength * 2) return;
      }
    })(el);
    return out;
  }

  /* Combined text of the direct list items of a ul/ol. */
  function listText(el) {
    var out = '';
    var kids = el.children;
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].tagName === 'LI') out += ' ' + listItemText(kids[i]) + ' ';
      if (out.length > BOOT.maxTextLength * 2) break;
    }
    return out;
  }

  function restoreListPadding(el, lst) {
    if (lst.pl) el.style.setProperty('padding-left', lst.pl, lst.plp);
    else el.style.removeProperty('padding-left');
    if (lst.pr) el.style.setProperty('padding-right', lst.pr, lst.prp);
    else el.style.removeProperty('padding-right');
  }

  function applyListDir(el, want) {
    if (!styleEl || !styleEl.isConnected) ensureStyle();
    var lst = listState.get(el);
    if (lst && lst.dir === want) return want;
    if (!lst) {
      var cs = getComputedStyle(el);
      if (cs.direction === want) return want;
      lst = {
        dir: null,
        hadDir: el.hasAttribute('dir'),
        origDir: el.getAttribute('dir'),
        swapped: false,
        pl: el.style.getPropertyValue('padding-left'),
        plp: el.style.getPropertyPriority('padding-left'),
        pr: el.style.getPropertyValue('padding-right'),
        prp: el.style.getPropertyPriority('padding-right'),
        origPL: cs.paddingLeft,
        origPR: cs.paddingRight
      };
      listState.set(el, lst);
    }
    if (want === 'rtl' && !lst.swapped) {
      /* mirror the list indentation so the outside marker stays inside the list box */
      el.style.setProperty('padding-left', lst.origPR, 'important');
      el.style.setProperty('padding-right', lst.origPL, 'important');
      lst.swapped = true;
    } else if (want === 'ltr' && lst.swapped) {
      restoreListPadding(el, lst);
      lst.swapped = false;
    }
    el.setAttribute('dir', want);
    el.setAttribute(ATTR_DIR, want);
    if (want === 'rtl') el.setAttribute(ATTR_LIST, 'rtl');
    else el.removeAttribute(ATTR_LIST);
    lst.dir = want;
    return want;
  }

  function restoreList(el, lst) {
    listState.delete(el);
    if (lst.swapped) restoreListPadding(el, lst);
    if (lst.hadDir) el.setAttribute('dir', lst.origDir);
    else el.removeAttribute('dir');
    el.removeAttribute(ATTR_DIR);
    el.removeAttribute(ATTR_LIST);
  }

  function processList(el, inheritedRtl) {
    var dec = analyze(listText(el));
    var lst = listState.get(el);
    if (!dec.dir) {
      if (lst) restoreList(el, lst);
      return inheritedRtl;
    }
    /* never flip a flex/grid list: that would reverse the visual order of its items */
    if (isFlexOrGrid(el)) return inheritedRtl;
    if (dec.dir === 'rtl' || lst || inheritedRtl || getComputedStyle(el).direction === 'rtl') {
      return applyListDir(el, dec.dir) === 'rtl';
    }
    return inheritedRtl;
  }

  function isEditableRoot(el) {
    if (!el.isContentEditable) return false;
    if (el.tagName === 'HTML' || el.tagName === 'BODY') return false;
    var p = el.parentElement;
    return !(p && p.isContentEditable);
  }

  function isTextControl(el) {
    if (el.tagName === 'TEXTAREA') return true;
    if (el.tagName !== 'INPUT') return false;
    var t = el.getAttribute('type');
    t = (t || 'text').toLowerCase();
    return t === 'text' || t === 'search' || t === '';
  }

  function processField(el) {
    var tag = el.tagName;
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'DIV' && tag !== 'P' && tag !== 'SPAN') {
      /* contenteditable roots are usually div/p; generic path below still works for any tag */
    }
    var text;
    if (tag === 'INPUT' || tag === 'TEXTAREA') text = el.value || '';
    else if (el.isContentEditable) text = el.innerText || el.textContent || '';
    else return;

    var dec = analyze(text);
    var st = state.get(el);
    if (!dec.dir) {
      if (st) restoreEl(el, st);
      return;
    }
    if (dec.dir === 'rtl' || st || getComputedStyle(el).direction === 'rtl') {
      applyDir(el, dec.dir);
    }
  }

  /**
   * Process ONE element (no descent). Returns the direction context for its children.
   */
  function processSingle(el, inheritedRtl) {
    var tag = el.tagName;
    if (el.namespaceURI !== HTML_NS) return inheritedRtl;
    if (SKIP_SUBTREE.has(tag)) return inheritedRtl;

    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      if (isTextControl(el)) processField(el);
      return inheritedRtl;
    }

    if (tag === 'UL' || tag === 'OL') {
      return processList(el, inheritedRtl);
    }

    var rtlCtx = inheritedRtl;

    if (isEditableRoot(el)) {
      processField(el);
      var est = state.get(el);
      if (est && est.dir) rtlCtx = est.dir === 'rtl';
      else rtlCtx = getComputedStyle(el).direction === 'rtl';
    } else {
      var dirAttr = el.getAttribute('dir');
      if (dirAttr === 'rtl' && !state.has(el)) rtlCtx = true;
      else if (dirAttr === 'ltr' && !state.has(el)) rtlCtx = false;
    }

    if (tag === 'LI') {
      var liText = listItemText(el);
      if (liText && liText.trim().length) {
        var liDec = analyze(liText);
        var liSt = state.get(el);
        if (liDec.dir === null) {
          if (liSt) restoreEl(el, liSt);
        } else if (liDec.dir === 'rtl' || rtlCtx || liSt) {
          if (!isFlexOrGrid(el)) {
            rtlCtx = applyDir(el, liDec.dir) === 'rtl';
          } else if (liSt) {
            rtlCtx = liSt.dir === 'rtl';
          }
        } else {
          rtlCtx = false;
        }
      }
      return rtlCtx;
    }

    var text = ownText(el);
    if (text && text.trim().length) {
      var dec = analyze(text);
      var st = state.get(el);
      if (dec.dir === null) {
        if (st) restoreEl(el, st);
      } else if (!NEVER_DIRECT.has(tag)) {
        if (dec.dir === 'rtl' || rtlCtx || st) {
          if (!isFlexOrGrid(el)) {
            rtlCtx = applyDir(el, dec.dir) === 'rtl';
          } else if (st) {
            rtlCtx = st.dir === 'rtl';
          }
        } else {
          rtlCtx = false;
        }
      }
    }
    return rtlCtx;
  }

  function contextOf(parent) {
    if (!parent) return false;
    if (parent.nodeType === 11) parent = parent.host || null; /* ShadowRoot */
    if (!parent || parent.nodeType !== 1) return false;
    var st = state.get(parent);
    if (st && st.dir) return st.dir === 'rtl';
    try {
      return getComputedStyle(parent).direction === 'rtl';
    } catch (e) {
      return false;
    }
  }

  function observeRoot(root) {
    if (observedRoots.has(root)) return;
    observedRoots.add(root);
    var obs = new MutationObserver(onMutations);
    obs.observe(root, { childList: true, subtree: true, characterData: true });
    observers.push(obs);
  }

  function scanShadowRoot(host, ctx) {
    var sr = host.shadowRoot;
    if (!sr || !BOOT.observeShadowRoots) return;
    observeRoot(sr);
    if (scannedShadowRoots.has(sr)) return;
    scannedShadowRoots.add(sr);
    var kids = sr.children;
    for (var i = 0; i < kids.length; i++) processSubtree(kids[i], ctx);
  }

  /*
   * A shadow root attached after the host was already processed is invisible to
   * MutationObserver (attachShadow is not a DOM mutation), so wrap attachShadow
   * once to start observing every new shadow root immediately. This also covers
   * closed shadow roots created after the engine booted.
   */
  function patchAttachShadow() {
    var proto = window.Element && window.Element.prototype;
    if (!proto || !proto.attachShadow || proto.attachShadow.__rtlSmartPatched) return;
    var orig = proto.attachShadow;
    var patched = function (init) {
      var sr = orig.call(this, init);
      try {
        if (sr && BOOT.observeShadowRoots) {
          observeRoot(sr);
          if (sr.children && sr.children.length) {
            scannedShadowRoots.add(sr);
            processSubtreeChildren(sr, contextOf(this.parentElement || null));
          }
        }
      } catch (e) {}
      return sr;
    };
    try {
      patched.toString = function () { return orig.toString(); };
      patched.__rtlSmartPatched = true;
      proto.attachShadow = patched;
    } catch (e) {}
  }

  function processSubtreeChildren(parent, ctx) {
    var kids = parent.children;
    for (var i = 0; i < kids.length; i++) processSubtree(kids[i], ctx);
  }

  function processSubtree(rootEl, inheritedRtl) {
    if (!rootEl || rootEl.nodeType !== 1) return;
    if (!styleEl || !styleEl.isConnected) ensureStyle();
    var stack = [{ el: rootEl, ctx: inheritedRtl }];
    while (stack.length) {
      var item = stack.pop();
      var el = item.el;
      var tag = el.tagName;
      if (el.namespaceURI !== HTML_NS) continue;
      if (SKIP_SUBTREE.has(tag)) continue;

      var ctx = processSingle(el, item.ctx);

      if (el.shadowRoot) scanShadowRoot(el, ctx);

      var kids = el.children;
      for (var i = kids.length - 1; i >= 0; i--) {
        var k = kids[i];
        var kt = k.tagName;
        if (SKIP_SUBTREE.has(kt)) continue;
        stack.push({ el: k, ctx: ctx });
      }
    }
  }

  /* Re-evaluate an element and every ancestor that we marked (their aggregated text may have changed). */
  function reprocess(el) {
    if (!el || el.nodeType !== 1) return;
    /* contenteditable roots are fields: keep them in sync too */
    var ec = el.closest ? el.closest('[contenteditable]') : null;
    if (ec) {
      var root = ec;
      while (root.parentElement && root.parentElement.isContentEditable) root = root.parentElement;
      if (isEditableRoot(root)) processField(root);
    }
    var cur = el;
    var guard = 0;
    while (cur && cur.nodeType === 1 && guard++ < 300) {
      var tag = cur.tagName;
      if (tag === 'HTML' || tag === 'BODY') break;
      if (cur.namespaceURI !== HTML_NS || SKIP_SUBTREE.has(tag)) break;
      var hadMarker = cur.hasAttribute(ATTR_DIR) || state.has(cur);
      var isList = tag === 'LI' || tag === 'UL' || tag === 'OL';
      /* elements inside a list may inherit their direction without a marker, so keep
         walking up to the list itself (its padding / marker side may need updating) */
      var inList = !!(cur.closest && cur.closest('li, ul, ol'));
      processSingle(cur, contextOf(cur.parentElement));
      if (!hadMarker && !isList && !inList) break;
      cur = cur.parentElement;
    }
  }

  function onMutations(records) {
    for (var r = 0; r < records.length; r++) {
      var rec = records[r];
      if (rec.type === 'childList') {
        var added = rec.addedNodes;
        for (var i = 0; i < added.length; i++) {
          var n = added[i];
          if (n.nodeType === 1) {
            var tag = n.tagName;
            if (tag === 'STYLE' || tag === 'SCRIPT' || SKIP_SUBTREE.has(tag)) continue;
            processSubtree(n, contextOf(n.parentElement || (n.parentNode && n.parentNode.host) || null));
          } else if (n.nodeType === 3) {
            if (n.data && /\S/.test(n.data) && n.parentElement) reprocess(n.parentElement);
          }
        }
        /* items added to / removed from a list can change the list's own direction */
        if (rec.target && rec.target.nodeType === 1) {
          var rt = rec.target.tagName;
          if (rt === 'UL' || rt === 'OL') reprocess(rec.target);
        }
      } else if (rec.type === 'characterData') {
        var p = rec.target.parentElement;
        if (p) reprocess(p);
      }
    }
  }

  function onInput(e) {
    var t = e.target;
    if (!t || t.nodeType !== 1) return;
    if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') {
      if (isTextControl(t)) processField(t);
    } else if (t.isContentEditable) {
      var root = t;
      while (root.parentElement && root.parentElement.isContentEditable) root = root.parentElement;
      if (isEditableRoot(root)) processField(root);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Boot                                                                */
  /* ------------------------------------------------------------------ */

  ensureStyle();
  patchAttachShadow();
  observeRoot(document);
  document.addEventListener('input', onInput, true);
  document.addEventListener('change', onInput, true);
  document.addEventListener('compositionend', onInput, true);

  if (document.documentElement) processSubtree(document.documentElement, false);

  window.__RTL_SMART_ENGINE__ = {
    version: '1.1.0',
    config: BOOT,
    analyze: analyze,
    rescan: function () {
      ensureStyle();
      if (document.documentElement) processSubtree(document.documentElement, false);
      return true;
    },
    get markedCount() {
      return document.querySelectorAll('[' + ATTR_DIR + ']').length;
    }
  };
})();
