/*! Nebula UI v0.2.0 — motion + live-data engine. Driven by data-nb-* attributes. MIT */
(function (global) {
  'use strict';

  var VERSION = '0.2.0';
  var doc = global.document;
  var mqReduce = global.matchMedia ? global.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  var instances = [];

  /* ------------------------------------------------------------------ utils */
  function toArray(list) { return Array.prototype.slice.call(list); }
  function num(v, d) { var n = parseFloat(v); return isFinite(n) ? n : d; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function parseList(v) {
    if (!v) return [];
    v = String(v).trim();
    if (v.charAt(0) === '[') { try { return JSON.parse(v); } catch (e) { /* fall through */ } }
    return v.split('|').map(function (s) { return s.trim(); }).filter(Boolean);
  }
  function normKey(s) { return String(s || '').trim().replace(/^[▶·✓\s]+/, '').replace(/\/+$/, '').toLowerCase(); }
  function keyOf(el) { return normKey(el.getAttribute('data-key') || el.textContent); }
  function hash(str) { var h = 2166136261; for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function rng(seed) { // mulberry32
    var a = seed >>> 0;
    return function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  function fmtNum(n, mode, dec) {
    if (!isFinite(n)) return '–';
    dec = dec || 0;
    if (mode === 'compact') {
      var a = Math.abs(n);
      if (a >= 1e9) return (n / 1e9).toFixed(1) + 'B';
      if (a >= 1e6) return (n / 1e6).toFixed(1) + 'M';
      if (a >= 1e3) return (n / 1e3).toFixed(1) + 'K';
      return n.toFixed(dec);
    }
    if (mode === 'raw') return n.toFixed(dec);
    return n.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }
  function niceCeil(v) {
    if (!(v > 0)) return 1;
    var e = Math.pow(10, Math.floor(Math.log10(v))), f = v / e;
    var steps = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
    for (var i = 0; i < steps.length; i++) if (f <= steps[i] + 1e-9) return steps[i] * e;
    return 10 * e;
  }
  function cssVar(el, name, fallback) {
    var v = global.getComputedStyle(el).getPropertyValue(name).trim();
    return v || fallback;
  }
  function resolveEl(target) { return typeof target === 'string' ? doc.querySelector(target) : target; }

  // Resolve any CSS colour (oklch, calc, color-mix…) to [r,g,b] via a 1px canvas.
  var probe = null;
  function resolveColor(el, name, fallback) {
    if (!probe) { var c = doc.createElement('canvas'); c.width = c.height = 1; probe = c.getContext('2d', { willReadFrequently: true }); }
    var raw = cssVar(el, name, fallback);
    probe.clearRect(0, 0, 1, 1);
    probe.fillStyle = fallback;
    probe.fillStyle = raw;
    probe.fillRect(0, 0, 1, 1);
    var d = probe.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2]];
  }
  function rgba(c, a) { return 'rgba(' + (c[0] | 0) + ',' + (c[1] | 0) + ',' + (c[2] | 0) + ',' + a + ')'; }
  function mix(a, b, f) { return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]; }

  function makeSprite(c, core) {
    var s = doc.createElement('canvas'); s.width = s.height = 64;
    var g = s.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, rgba(core, 1));
    gr.addColorStop(0.18, rgba(c, 0.75));
    gr.addColorStop(0.45, rgba(c, 0.18));
    gr.addColorStop(1, rgba(c, 0));
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    return s;
  }
  function readPalette(el) {
    var p = {
      primary: resolveColor(el, '--nb-primary', '#8f74f0'),
      primaryHi: resolveColor(el, '--nb-primary-hi', '#c9b8ff'),
      accent: resolveColor(el, '--nb-accent', '#f06fd6'),
      accentHi: resolveColor(el, '--nb-accent-hi', '#ffc4ef'),
      text: resolveColor(el, '--nb-text', '#f1edff'),
      text3: resolveColor(el, '--nb-text-3', '#8a7fb5'),
      fill: resolveColor(el, '--nb-primary-fill', '#3b2a78'),
      panel: resolveColor(el, '--nb-sunken', '#0d0920'),
      line: resolveColor(el, '--nb-line', '#2a214d'),
      bad: resolveColor(el, '--nb-bad', '#f0584d'),
      badHi: resolveColor(el, '--nb-bad-hi', '#ffb3a8'),
      font: cssVar(el, '--nb-font-mono', 'monospace')
    };
    p.sp = {
      p: makeSprite(p.primary, p.primaryHi),
      a: makeSprite(p.accent, p.accentHi),
      w: makeSprite(p.primaryHi, p.text),
      b: makeSprite(p.bad, p.badHi)
    };
    return p;
  }

  /* ----------------------------------------------------------- canvas host
     DPR, resize, pause off-screen / hidden tab, repaint on theme change.  */
  function surface(eng, el, draw, opts) {
    var canvas = doc.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    el.appendChild(canvas);
    var s = { canvas: canvas, ctx: canvas.getContext('2d'), W: 0, H: 0, dpr: 1, t: 0, running: false };
    var raf = 0, prev = 0, vis = true;
    function paintNow() {
      if (!s.W) return;
      s.t = performance.now();
      s.ctx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
      draw(s, 0);
    }
    function frame(t) {
      raf = requestAnimationFrame(frame);
      var dt = prev ? Math.min(0.05, (t - prev) / 1000) : 0;
      prev = t; s.t = t;
      s.ctx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
      draw(s, dt);
    }
    function play() { if (s.running || !opts.loop || eng.reduce || !vis || doc.hidden) return; s.running = true; prev = 0; raf = requestAnimationFrame(frame); }
    function pause() { s.running = false; cancelAnimationFrame(raf); }
    function resize() {
      var r = el.getBoundingClientRect();
      s.dpr = Math.min(2, global.devicePixelRatio || 1);
      s.W = Math.max(1, r.width); s.H = Math.max(1, r.height);
      canvas.width = Math.round(s.W * s.dpr); canvas.height = Math.round(s.H * s.dpr);
      paintNow();
    }
    s.paint = function () { if (!s.running) paintNow(); };
    var ro = new ResizeObserver(resize); ro.observe(el);
    var io = new IntersectionObserver(function (es) { vis = es[0].isIntersecting; if (vis) play(); else pause(); }); io.observe(el);
    var onVis = function () { if (doc.hidden) pause(); else play(); };
    doc.addEventListener('visibilitychange', onVis);
    var onTheme = function () { if (opts.theme) opts.theme(); s.paint(); };
    doc.addEventListener('nb:theme', onTheme);
    resize();
    eng.cleanup(function () {
      pause(); ro.disconnect(); io.disconnect();
      doc.removeEventListener('visibilitychange', onVis);
      doc.removeEventListener('nb:theme', onTheme);
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
      delete el.__nbApi;
    });
    return s;
  }

  /* ----------------------------------------------------------------- groups
     A group is a shared clock. Everything with the same data-nb-group steps
     together, so a stepper, a heading and a graph can move as one.        */
  function Group(name, interval) {
    this.name = name; this.interval = interval; this.index = 0; this.key = '';
    this.sources = []; this.sinks = []; this.timer = null; this.pausedUntil = 0;
  }
  Group.prototype.emit = function () {
    var i;
    for (i = 0; i < this.sources.length; i++) this.sources[i](this.index, this);
    for (i = 0; i < this.sinks.length; i++) this.sinks[i](this.index, this);
  };
  Group.prototype.set = function (index, pauseMs) {
    this.index = index;
    if (pauseMs) this.pausedUntil = Date.now() + pauseMs;
    this.emit();
  };
  Group.prototype.start = function (eng) {
    var self = this;
    var loop = function () {
      self.timer = setTimeout(loop, self.interval / eng.speed);
      if (doc.hidden || Date.now() < self.pausedUntil) return;
      self.index++;
      self.emit();
    };
    self.timer = setTimeout(loop, (self.interval * (0.6 + Math.random() * 0.6)) / eng.speed);
  };
  Group.prototype.stop = function () { clearTimeout(this.timer); };

  /* ----------------------------------------------------------------- engine */
  function Engine(root) {
    this.root = root;
    this.groups = new Map();
    this.cleanups = [];
    this.uid = 0;
    this.reduce = !!mqReduce.matches;
    this.host = root.nodeType === 9 ? root.documentElement : root;
    this.speed = num(cssVar(this.host, '--nb-speed', '1'), 1) || 1;
  }
  Engine.prototype.join = function (el, fn, sink, defInterval) {
    var name = el.getAttribute('data-nb-group') || ('_nb' + (++this.uid));
    var g = this.groups.get(name);
    if (!g) { g = new Group(name, num(el.getAttribute('data-nb-interval'), defInterval || 2400)); this.groups.set(name, g); }
    (sink ? g.sinks : g.sources).push(fn);
    return g;
  };
  Engine.prototype.cleanup = function (fn) { this.cleanups.push(fn); };
  Engine.prototype.each = function (selector, feature, fn) {
    var root = this.root, list = toArray(root.querySelectorAll(selector));
    if (root.nodeType === 1 && root.matches(selector)) list.unshift(root);
    var self = this;
    list.forEach(function (el) {
      el.__nb = el.__nb || {};
      if (el.__nb[feature]) return;
      el.__nb[feature] = true;
      self.cleanup(function () { if (el.__nb) delete el.__nb[feature]; });
      fn.call(self, el);
    });
  };

  function itemsOf(el, fallbackSel) {
    var sel = el.getAttribute('data-nb-items') || fallbackSel;
    return sel ? toArray(el.querySelectorAll(sel)) : toArray(el.children);
  }
  function follow(container, item, reduce) {
    if (!item) return;
    var top = item.offsetTop - (container.clientHeight - item.offsetHeight) / 2;
    top = clamp(top, 0, Math.max(0, container.scrollHeight - container.clientHeight));
    if (Math.abs(container.scrollTop - top) < 1) return;
    try { container.scrollTo({ top: top, behavior: reduce ? 'auto' : 'smooth' }); }
    catch (e) { container.scrollTop = top; }
  }

  /* ---------------------------------------------------------------- cycle
     Items are re-read on every tick, so lists rendered by Vue/React keep
     working when rows are added or removed.                                */
  function setupCycle(el, defaults) {
    defaults = defaults || {};
    var eng = this;
    var mode = el.getAttribute('data-nb-mode') || defaults.mode || 'select';
    var cls = el.getAttribute('data-nb-class') || defaults.cls || 'is-selected';
    var getItems = function () { return itemsOf(el, defaults.items); };
    var items = getItems();
    if (!items.length) return;
    var doFollow = el.hasAttribute('data-nb-follow');
    var trailLen = num(el.getAttribute('data-nb-trail'), 3);
    var clickable = !el.hasAttribute('data-nb-static') && !defaults.static;
    var start = 0;
    for (var s = 0; s < items.length; s++) if (items[s].classList.contains(cls)) { start = s; break; }
    var r = rng(hash(el.className + items.length + (el.id || '')));
    var last = null, trail = [], forced = null;

    function apply(idx, group) {
      items = getItems();
      var n = items.length, i;
      if (!n) return;
      var lastIdx = last ? items.indexOf(last) : -1;
      if (forced && items.indexOf(forced) >= 0) { i = items.indexOf(forced); forced = null; }
      else if (mode === 'random' || mode === 'trail') {
        if (!last) i = Math.min(start, n - 1);
        else { do { i = Math.floor(r() * n); } while (n > 1 && i === lastIdx); }
      } else if (mode === 'bounce') {
        var p = Math.max(1, 2 * (n - 1)), k = ((idx + start) % p + p) % p;
        i = k < n ? k : p - k;
      } else {
        i = ((idx + start) % n + n) % n;
      }
      if (mode === 'trail' && last && last !== items[i]) {
        trail.push(last);
        if (trail.length > trailLen) trail.shift();
      }
      last = items[i];
      for (var j = 0; j < n; j++) {
        if (mode === 'progress') items[j].classList.toggle('is-done', j < i);
        if (mode === 'trail') items[j].classList.toggle('is-done', trail.indexOf(items[j]) >= 0 && j !== i);
        items[j].classList.toggle(cls, j === i);
        if (clickable) items[j].setAttribute('data-nb-pick', '');
      }
      if (doFollow) follow(el, items[i], eng.reduce);
      group.key = keyOf(items[i]);
      group.item = items[i];
      el.dispatchEvent(new CustomEvent('nb:select', { bubbles: true, detail: { index: i, item: items[i], key: group.key, group: group.name } }));
    }

    var group = eng.join(el, apply, false, defaults.interval);

    if (clickable) {
      var onClick = function (e) {
        items = getItems();
        var hit = -1;
        for (var j = 0; j < items.length; j++) if (items[j] === e.target || items[j].contains(e.target)) { hit = j; break; }
        if (hit < 0) return;
        if (mode === 'random' || mode === 'trail') { forced = items[hit]; group.set(group.index, 9000); }
        else group.set(hit - start, 9000);
      };
      el.addEventListener('click', onClick);
      eng.cleanup(function () { el.removeEventListener('click', onClick); getItems().forEach(function (it) { it.removeAttribute('data-nb-pick'); }); });
    }
  }

  /* ----------------------------------------------------------------- text */
  function setupText(el) {
    var vals = parseList(el.getAttribute('data-nb-text'));
    if (!vals.length) return;
    this.join(el, function (idx) {
      var v = vals[((idx % vals.length) + vals.length) % vals.length];
      if (el.textContent !== v) el.textContent = v;
    }, true);
  }

  /* -------------------------------------------------------------- shuffle */
  function setupShuffle(el) {
    var eng = this;
    var cls = el.getAttribute('data-nb-shuffle') || 'is-on';
    if (!itemsOf(el).length) return;
    var restore = num(el.getAttribute('data-nb-restore'), 1400);
    var flips = num(el.getAttribute('data-nb-flips'), 1);
    var timers = [];
    eng.join(el, function (idx) {
      if (idx === 0) return;
      var items = itemsOf(el);
      if (!items.length) return;
      for (var f = 0; f < flips; f++) {
        var it = items[Math.floor(Math.random() * items.length)];
        it.classList.toggle(cls);
        if (restore > 0) timers.push(setTimeout(function (x) { x.classList.toggle(cls); }, restore / eng.speed, it));
      }
      if (timers.length > 40) timers.splice(0, 20);
    }, true, 1900);
    eng.cleanup(function () { timers.forEach(clearTimeout); });
  }

  /* --------------------------------------------------------------- jitter */
  function setupJitter(el) {
    var amt = num(el.getAttribute('data-nb-jitter'), 0.3);
    var items = itemsOf(el, '.nb-bar, [style*="--v"]');
    if (!items.length) return;
    var base = items.map(function (it) { return num(it.style.getPropertyValue('--v'), 0.5); });
    this.join(el, function (idx) {
      if (idx === 0) return;
      items.forEach(function (it, i) {
        if (Math.random() < 0.35) return;
        it.style.setProperty('--v', clamp(base[i] * (1 + (Math.random() * 2 - 1) * amt), 0.02, 1).toFixed(3));
      });
    }, true, 2200);
  }

  /* ----------------------------------------------------------------- type */
  function setupType(el) {
    var eng = this;
    var lines = parseList(el.getAttribute('data-nb-type'));
    if (!lines.length) lines = [el.textContent.trim()];
    var original = el.innerHTML;
    el.textContent = '';
    var txt = doc.createElement('span');
    var cur = doc.createElement('span');
    cur.className = 'nb-cursor';
    el.appendChild(txt); el.appendChild(cur);
    eng.cleanup(function () { el.innerHTML = original; });
    if (eng.reduce) { txt.textContent = lines[0]; return; }
    var speed = num(el.getAttribute('data-nb-speed'), 42);
    var hold = num(el.getAttribute('data-nb-hold'), 2600);
    var li = 0, ci = 0, phase = 'type', t;
    function tick() {
      var line = lines[li];
      if (phase === 'type') {
        ci++;
        txt.textContent = line.slice(0, ci);
        if (ci >= line.length) { phase = 'erase'; t = setTimeout(tick, hold / eng.speed); return; }
        t = setTimeout(tick, (speed * (0.5 + Math.random())) / eng.speed);
      } else {
        ci = Math.max(0, ci - 3);
        txt.textContent = line.slice(0, ci);
        if (!ci) { phase = 'type'; li = (li + 1) % lines.length; t = setTimeout(tick, 450 / eng.speed); return; }
        t = setTimeout(tick, 16);
      }
    }
    t = setTimeout(tick, 500);
    eng.cleanup(function () { clearTimeout(t); });
  }

  /* ---------------------------------------------------------- live values
     Nebula.set(el, n) tweens a number from what is shown to n and flashes
     .nb-flash-good / .nb-flash-bad when it moves more than data-nb-flash
     (relative, default 0.1). data-nb-good="down" for latency, errors…     */
  function setValue(el, to) {
    var st = el.__nbVal || (el.__nbVal = { v: NaN, shown: NaN, raf: 0 });
    var mode = el.getAttribute('data-nb-format') || 'plain';
    var dec = num(el.getAttribute('data-nb-decimals'), 0);
    var thr = num(el.getAttribute('data-nb-flash'), 0.1);
    if (isFinite(st.v) && thr > 0 && to !== st.v) {
      var rel = Math.abs(to - st.v) / Math.max(Math.abs(st.v), 1e-9);
      if (rel >= thr) {
        var up = to > st.v, good = el.getAttribute('data-nb-good') === 'down' ? !up : up;
        el.classList.remove('nb-flash-good', 'nb-flash-bad'); void el.offsetWidth;
        el.classList.add(good ? 'nb-flash-good' : 'nb-flash-bad');
      }
    }
    st.v = to;
    var from = isFinite(st.shown) ? st.shown : to;
    cancelAnimationFrame(st.raf);
    if (mqReduce.matches || from === to || doc.hidden) { st.shown = to; el.textContent = fmtNum(to, mode, dec); return; }
    var t0 = performance.now(), dur = num(el.getAttribute('data-nb-duration'), 650);
    var step = function (now) {
      var p = clamp((now - t0) / dur, 0, 1), e = 1 - Math.pow(1 - p, 3);
      st.shown = from + (to - from) * e;
      el.textContent = fmtNum(st.shown, mode, dec);
      if (p < 1) st.raf = requestAnimationFrame(step);
    };
    st.raf = requestAnimationFrame(step);
  }

  /* --------------------------------------------------------------- count */
  function setupCount(el) {
    var eng = this;
    var target = num(el.getAttribute('data-nb-count'), num(el.textContent.replace(/[^\d.\-]/g, ''), 0));
    var mode = el.getAttribute('data-nb-format') || 'plain';
    var dec = num(el.getAttribute('data-nb-decimals'), 0);
    var from = num(el.getAttribute('data-nb-from'), 0);
    var value = target;
    var render = function (v) { el.textContent = fmtNum(v, mode, dec); };
    el.__nbVal = { v: target, shown: target, raf: 0 };
    render(eng.reduce ? target : from);
    if (!eng.reduce) {
      var raf, started = false;
      var run = function () {
        if (started) return; started = true;
        var t0 = performance.now(), dur = num(el.getAttribute('data-nb-duration'), 1800) / eng.speed;
        var step = function (now) {
          var p = clamp((now - t0) / dur, 0, 1), e = 1 - Math.pow(1 - p, 4);
          if (el.__nbVal.v !== target) return; // a live value took over
          render(from + (target - from) * e);
          if (p < 1) raf = requestAnimationFrame(step);
        };
        raf = requestAnimationFrame(step);
      };
      var io = new IntersectionObserver(function (es) { if (es[0].isIntersecting) { run(); io.disconnect(); } });
      io.observe(el);
      eng.cleanup(function () { io.disconnect(); cancelAnimationFrame(raf); });
    }
    if (el.hasAttribute('data-nb-live') && !eng.reduce) {
      var every = num(el.getAttribute('data-nb-live'), 4000) || 4000;
      var timer = setInterval(function () {
        if (doc.hidden || Math.random() < 0.3) return;
        value += 1 + Math.floor(Math.random() * 3);
        render(value);
        el.classList.remove('is-bumped'); void el.offsetWidth; el.classList.add('is-bumped');
      }, every / eng.speed);
      eng.cleanup(function () { clearInterval(timer); });
    }
  }

  /* -------------------------------------------------------------- marquee */
  function setupMarquee(el) {
    var eng = this;
    var pps = num(el.getAttribute('data-nb-marquee'), 14) || 14;
    var track = doc.createElement('div');
    track.className = 'nb-marquee-track';
    var kids = toArray(el.childNodes);
    kids.forEach(function (k) { track.appendChild(k); });
    var clone = track.cloneNode(true);
    toArray(clone.childNodes).forEach(function (k) { if (k.nodeType === 1) k.setAttribute('aria-hidden', 'true'); track.appendChild(k); });
    el.classList.add('nb-marquee');
    el.appendChild(track);
    track.style.setProperty('--nb-marquee-dur', (track.scrollHeight / 2 / pps / eng.speed).toFixed(1) + 's');
    eng.cleanup(function () { el.removeChild(track); kids.forEach(function (k) { el.appendChild(k); }); el.classList.remove('nb-marquee'); });
  }

  /* ----------------------------------------------------------------- ring
     data-nb-ring="18"            segments; a highlight travels round it
     data-nb-gauge="0.7"          gauge mode: Nebula.set(el, 0..1) fills it  */
  function sector(r1, r2, a0, a1) {
    var p = function (r, a) { return (r * Math.cos(a)).toFixed(2) + ' ' + (r * Math.sin(a)).toFixed(2); };
    var large = a1 - a0 > Math.PI ? 1 : 0;
    return 'M' + p(r2, a0) + 'A' + r2 + ' ' + r2 + ' 0 ' + large + ' 1 ' + p(r2, a1) +
           'L' + p(r1, a1) + 'A' + r1 + ' ' + r1 + ' 0 ' + large + ' 0 ' + p(r1, a0) + 'Z';
  }
  function setupRing(el) {
    var eng = this;
    var n = Math.max(3, Math.round(num(el.getAttribute('data-nb-ring'), 24)));
    var gauge = el.hasAttribute('data-nb-gauge');
    var trailN = Math.round(num(el.getAttribute('data-nb-trail'), 0));
    var NS = 'http://www.w3.org/2000/svg';
    var svg = doc.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '-100 -100 200 200');
    svg.setAttribute('aria-hidden', 'true');
    var r = rng(hash('ring' + n));
    var gap = Math.min(0.06, (Math.PI * 2 / n) * 0.18);
    var segs = [];
    var inner = doc.createElementNS(NS, 'circle');
    inner.setAttribute('r', '58'); inner.setAttribute('class', 'nb-ring-inner');
    svg.appendChild(inner);
    for (var i = 0; i < n; i++) {
      var a0 = -Math.PI / 2 + (i / n) * Math.PI * 2 + gap / 2;
      var a1 = -Math.PI / 2 + ((i + 1) / n) * Math.PI * 2 - gap / 2;
      var path = doc.createElementNS(NS, 'path');
      path.setAttribute('d', sector(66, 84, a0, a1));
      path.setAttribute('class', 'nb-ring-seg');
      if (!gauge) path.style.opacity = (0.38 + r() * 0.5).toFixed(2);
      svg.appendChild(path);
      segs.push(path);
      if (r() < 0.55) {
        var am = -Math.PI / 2 + (i / n) * Math.PI * 2;
        var t = doc.createElementNS(NS, 'line');
        var ri = 89, ro = 89 + 3 + r() * 5;
        t.setAttribute('x1', (ri * Math.cos(am)).toFixed(2)); t.setAttribute('y1', (ri * Math.sin(am)).toFixed(2));
        t.setAttribute('x2', (ro * Math.cos(am)).toFixed(2)); t.setAttribute('y2', (ro * Math.sin(am)).toFixed(2));
        t.setAttribute('class', 'nb-ring-tick');
        svg.appendChild(t);
      }
    }
    el.insertBefore(svg, el.firstChild);
    eng.cleanup(function () { if (svg.parentNode) svg.parentNode.removeChild(svg); delete el.__nbApi; });
    if (gauge) {
      var setG = function (v) {
        v = clamp(+v || 0, 0, 1);
        var f = Math.round(v * n);
        for (var k = 0; k < n; k++) { segs[k].classList.toggle('is-on', k < f); segs[k].classList.toggle('is-selected', k === f - 1); }
        el.__nbGauge = v;
      };
      el.__nbApi = { set: setG, value: function () { return el.__nbGauge; } };
      setG(num(el.getAttribute('data-nb-gauge'), 0));
      return;
    }
    eng.join(el, function (idx) {
      var a = ((idx % n) + n) % n;
      for (var k = 0; k < n; k++) {
        var back = (a - k + n) % n;
        segs[k].classList.toggle('is-selected', k === a);
        segs[k].classList.toggle('is-trail', back > 0 && back <= trailN);
      }
    }, true, 950);
  }

  /* ---------------------------------------------------------------- chart
     data-nb-chart                 streaming time chart on a canvas
     data-nb-series="a|b"          series names (one value each per push)
     data-nb-colors="primary|bad"  token names (--nb-…) per series
     data-nb-window="60"           seconds shown
     data-nb-kind                  area | line | bars
     data-nb-max                   fixed y max (default: auto, eased)
     data-nb-unit, data-nb-mini, data-nb-stack
     Nebula.push(el, value | [values], t?)                                  */
  function setupChart(el) {
    var eng = this;
    var names = parseList(el.getAttribute('data-nb-series'));
    if (!names.length) names = ['value'];
    var toks = parseList(el.getAttribute('data-nb-colors'));
    var defaults = ['primary', 'accent', 'primary-hi', 'ok', 'warn'];
    var windowMs = num(el.getAttribute('data-nb-window'), 60) * 1000;
    var kind = el.getAttribute('data-nb-kind') || 'area';
    var mini = el.hasAttribute('data-nb-mini');
    var stack = el.hasAttribute('data-nb-stack');
    var fixedMax = num(el.getAttribute('data-nb-max'), NaN);
    var unit = el.getAttribute('data-nb-unit') || '';
    var pts = [], shownMax = 0, heldAt = 0, lag = 1000, pal, sc;
    function colors() {
      pal = readPalette(el);
      sc = names.map(function (nm, i) { return resolveColor(el, '--nb-' + (toks[i] || defaults[i % defaults.length]), '#999'); });
    }
    colors();

    function draw(s) {
      var ctx = s.ctx, W = s.W, H = s.H, now = heldAt || s.t || performance.now();
      ctx.clearRect(0, 0, W, H);
      var padT = mini ? 3 : 16, padB = mini ? 2 : 14, h = Math.max(4, H - padT - padB), floor = padT + h;
      if (pts.length > 1) lag = clamp(pts[pts.length - 1].t - pts[pts.length - 2].t, 50, 5000);
      var right = now - lag;
      var X = function (t) { return W - (right - t) / windowMs * W; };
      var first = 0;
      while (first < pts.length - 1 && X(pts[first + 1].t) < 0) first++;
      var vmax = 0, i, k;
      for (i = first; i < pts.length; i++) {
        var sum = 0;
        for (k = 0; k < names.length; k++) { var vv = pts[i].v[k] || 0; if (stack) sum += vv; else if (vv > vmax) vmax = vv; }
        if (stack && sum > vmax) vmax = sum;
      }
      var target = isFinite(fixedMax) ? fixedMax : niceCeil(vmax * 1.12);
      shownMax = shownMax ? shownMax + (target - shownMax) * (s.running ? 0.08 : 1) : target;
      var Y = function (v) { return floor - clamp(v / (shownMax || 1), 0, 1.04) * h; };

      if (!mini) {
        ctx.strokeStyle = rgba(pal.line, 0.55); ctx.lineWidth = 1; ctx.setLineDash([2, 4]);
        for (var g = 1; g <= 3; g++) { var gy = Math.round(floor - h * g / 3) + 0.5; ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(W, gy); ctx.stroke(); }
        ctx.setLineDash([]);
        ctx.font = '400 9px ' + pal.font; ctx.fillStyle = rgba(pal.text3, 0.95);
        ctx.textBaseline = 'top';
        ctx.fillText(fmtNum(target, target >= 10000 ? 'compact' : 'plain', target < 10 && target % 1 ? 1 : 0) + (unit ? ' ' + unit : ''), 2, 1);
        ctx.textBaseline = 'bottom';
        ctx.fillText('-' + Math.round(windowMs / 1000) + 's', 2, H);
        ctx.fillText('now', W - ctx.measureText('now').width - 2, H);
      }

      var base = stack ? new Array(pts.length).fill(0) : null;
      for (var si = 0; si < names.length; si++) {
        var c = sc[si], xs = [], ys = [];
        for (i = first; i < pts.length; i++) {
          var val = pts[i].v[si] || 0;
          if (stack) { val += base[i]; base[i] = val; }
          xs.push(X(pts[i].t)); ys.push(Y(val));
        }
        if (xs.length < 1) continue;
        if (kind === 'bars') {
          var bw = Math.max(1, lag / windowMs * W * 0.62);
          ctx.fillStyle = rgba(c, 0.85);
          for (k = 0; k < xs.length; k++) ctx.fillRect(xs[k] - bw / 2, ys[k], bw, floor - ys[k]);
          continue;
        }
        var trace = function () {
          ctx.beginPath(); ctx.moveTo(xs[0], ys[0]);
          for (var q = 1; q < xs.length; q++) {
            var mx = (xs[q - 1] + xs[q]) / 2, my = (ys[q - 1] + ys[q]) / 2;
            ctx.quadraticCurveTo(xs[q - 1], ys[q - 1], mx, my);
          }
          ctx.lineTo(xs[xs.length - 1], ys[ys.length - 1]);
        };
        if (kind === 'area') {
          trace();
          ctx.lineTo(xs[xs.length - 1], floor); ctx.lineTo(xs[0], floor); ctx.closePath();
          var gr = ctx.createLinearGradient(0, padT, 0, floor);
          gr.addColorStop(0, rgba(c, mini ? 0.3 : 0.34)); gr.addColorStop(1, rgba(c, 0));
          ctx.fillStyle = gr; ctx.fill();
        }
        trace();
        ctx.lineWidth = mini ? 1.2 : 1.5; ctx.strokeStyle = rgba(c, 1);
        ctx.shadowColor = rgba(c, 0.8); ctx.shadowBlur = mini ? 4 : 8;
        ctx.stroke(); ctx.shadowBlur = 0;
        // head: where the line meets the right edge
        var hx = xs[xs.length - 1], hy = ys[ys.length - 1];
        for (k = xs.length - 1; k > 0; k--) {
          if (xs[k - 1] <= W - 1 && xs[k] >= W - 1) { var f = (W - 1 - xs[k - 1]) / Math.max(1e-6, xs[k] - xs[k - 1]); hx = W - 1; hy = ys[k - 1] + (ys[k] - ys[k - 1]) * f; break; }
        }
        if (hx <= W + 1) {
          var sz = mini ? 12 : 20;
          ctx.globalCompositeOperation = 'lighter';
          ctx.drawImage(si === 0 ? pal.sp.w : pal.sp.a, hx - sz / 2, hy - sz / 2, sz, sz);
          ctx.globalCompositeOperation = 'source-over';
          ctx.fillStyle = rgba(pal.text, 1);
          ctx.beginPath(); ctx.arc(hx, hy, mini ? 1.6 : 2, 0, 6.283); ctx.fill();
        }
      }
    }
    var s = surface(eng, el, draw, { loop: true, theme: colors });
    el.__nbApi = {
      push: function (v, t) {
        pts.push({ t: t || performance.now(), v: Array.isArray(v) ? v.slice() : [v] });
        var cut = (heldAt || performance.now()) - windowMs - 6000;
        while (pts.length > 2 && pts[1].t < cut) pts.shift();
        s.paint();
      },
      clear: function () { pts = []; s.paint(); },
      hold: function (on) {
        if (on && !heldAt) heldAt = performance.now();
        else if (!on && heldAt) { var d = performance.now() - heldAt; pts.forEach(function (p) { p.t += d; }); heldAt = 0; }
        s.paint();
      },
      data: function () { return pts; }
    };
  }

  /* ----------------------------------------------------------------- heat
     data-nb-heat                  scrolling heatmap (time × buckets)
     data-nb-rows="<10|<25|…"      row labels, bottom → top (or a count)
     data-nb-cols="60"             columns kept
     Nebula.push(el, [countPerRow…])                                        */
  function setupHeat(el) {
    var eng = this;
    var labels = parseList(el.getAttribute('data-nb-rows'));
    var nRows = labels.length || 8;
    if (labels.length === 1 && /^\d+$/.test(labels[0])) { nRows = +labels[0]; labels = []; }
    var nCols = num(el.getAttribute('data-nb-cols'), 60);
    var fixedMax = num(el.getAttribute('data-nb-max'), NaN);
    var mini = el.hasAttribute('data-nb-mini');
    var cols = [], shownMax = 0, pal = readPalette(el);
    function ramp(n) {
      var stops = [[pal.fill, 0.45], [pal.primary, 0.8], [pal.accent, 0.95], [pal.accentHi, 1]];
      var p = clamp(n, 0, 1) * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(p)), f = p - i;
      return rgba(mix(stops[i][0], stops[i + 1][0], f), (stops[i][1] + (stops[i + 1][1] - stops[i][1]) * f).toFixed(3));
    }
    function draw(s) {
      var ctx = s.ctx, W = s.W, H = s.H;
      ctx.clearRect(0, 0, W, H);
      ctx.font = '400 9px ' + pal.font;
      var lw = labels.length && !mini ? Math.ceil(Math.max.apply(null, labels.map(function (l) { return ctx.measureText(l).width; }))) + 8 : 0;
      var bh = mini ? 0 : 13;
      var cw = (W - lw) / nCols, ch = (H - bh) / nRows, gap = cw > 4 ? 1 : 0;
      var vals = [];
      cols.forEach(function (c) { c.forEach(function (v) { if (v > 0) vals.push(v); }); });
      vals.sort(function (a, b) { return a - b; });
      var target = isFinite(fixedMax) ? fixedMax : Math.max(1, vals.length ? vals[Math.floor((vals.length - 1) * 0.99)] : 1);
      shownMax = shownMax ? shownMax + (target - shownMax) * 0.35 : target;
      var off = nCols - cols.length;
      for (var c = 0; c < nCols; c++) {
        var col = c >= off ? cols[c - off] : null;
        for (var r = 0; r < nRows; r++) {
          var x = lw + c * cw, y = H - bh - (r + 1) * ch, v = col ? (col[r] || 0) : 0;
          ctx.fillStyle = v > 0 ? ramp(0.06 + 0.94 * v / shownMax) : rgba(pal.line, col ? 0.32 : 0.14);
          ctx.fillRect(x + gap / 2, y + gap / 2, Math.max(0.5, cw - gap), Math.max(0.5, ch - gap));
        }
      }
      if (lw) {
        ctx.fillStyle = rgba(pal.text3, 0.95); ctx.textBaseline = 'middle';
        for (var j = 0; j < nRows; j++) if (ch >= 9 || j % 2 === 0) ctx.fillText(labels[j] || '', 0, H - bh - (j + 0.5) * ch);
      }
      if (bh) {
        ctx.fillStyle = rgba(pal.text3, 0.95); ctx.textBaseline = 'bottom';
        ctx.fillText('-' + nCols + 's', lw, H);
        ctx.fillText('now', W - ctx.measureText('now').width, H);
      }
    }
    var s = surface(eng, el, draw, { loop: false, theme: function () { pal = readPalette(el); } });
    el.__nbApi = {
      push: function (arr) { cols.push(toArray(arr).slice(0, nRows)); if (cols.length > nCols) cols.shift(); s.paint(); },
      clear: function () { cols = []; s.paint(); }
    };
  }

  /* ----------------------------------------------------------------- feed
     data-nb-feed                  newest-first event list
     data-nb-max="40"              rows kept
     data-nb-rate="10"             rows inserted per second (excess queues)
     Nebula.push(el, { cells: ['12:00:01', {text:'503', cls:'nb-c-bad'}], cls: 'is-bad' })  */
  function setupFeed(el) {
    var eng = this;
    var max = num(el.getAttribute('data-nb-max'), 40);
    var rate = num(el.getAttribute('data-nb-rate'), 10);
    var queue = [], last = 0, raf = 0;
    function render(row) {
      var li = doc.createElement('li');
      var cells = Array.isArray(row) ? row : (row.cells || [row.text == null ? '' : row.text]);
      if (row.cls) li.className = row.cls;
      cells.forEach(function (c) {
        var sp = doc.createElement('span');
        if (c && typeof c === 'object') { sp.textContent = c.text == null ? '' : String(c.text); if (c.cls) sp.className = c.cls; }
        else sp.textContent = c == null ? '' : String(c);
        li.appendChild(sp);
      });
      return li;
    }
    function flush(now) {
      raf = 0;
      if (!queue.length) return;
      if (eng.reduce || now - last >= 1000 / rate) {
        var li = render(queue.shift());
        if (!eng.reduce) li.classList.add('is-new');
        el.insertBefore(li, el.firstChild);
        last = now;
        while (el.children.length > max) el.removeChild(el.lastChild);
      }
      if (queue.length) raf = requestAnimationFrame(flush);
    }
    el.__nbApi = {
      push: function (row) {
        queue.push(row);
        if (queue.length > max) queue.splice(0, queue.length - max);
        if (!raf) raf = requestAnimationFrame(flush);
      },
      clear: function () { queue = []; while (el.firstChild) el.removeChild(el.firstChild); }
    };
    eng.cleanup(function () { cancelAnimationFrame(raf); delete el.__nbApi; });
  }

  /* ---------------------------------------------------------------- graph
     data-nb-graph                 3D constellation on a canvas
     data-nb-from="#list"          labels from a list (li.is-tagged → tag)
     data-nb-nodes="a|b*|c"        labels inline (* = tag)
     data-nb-edges="a>b|b>c"       explicit topology (tree laid out from the hub)
     data-nb-hub, data-nb-seed, data-nb-spin, data-nb-autofocus, data-nb-group
     API: pulse(from, to | null, kind) — or pulse(['a','b','c'], null, kind)
          flare(key, kind?), mark(key, 'bad' | null), focus(key)           */
  function setupGraph(el) {
    var eng = this;
    var labels = [], tagged = {};
    var from = el.getAttribute('data-nb-from');
    if (from) {
      var src = doc.querySelector(from);
      if (src) toArray(src.querySelectorAll('li, [data-key]')).forEach(function (li) {
        var k = (li.getAttribute('data-key') || li.textContent).trim();
        if (!k) return;
        labels.push(k);
        if (li.classList.contains('is-tagged')) tagged[normKey(k)] = true;
      });
    }
    parseList(el.getAttribute('data-nb-nodes')).forEach(function (k) {
      var t = /\*$/.test(k); k = k.replace(/\*$/, '');
      labels.push(k); if (t) tagged[normKey(k)] = true;
    });
    var edgeSpec = parseList(el.getAttribute('data-nb-edges'))
      .map(function (p) { return p.split('>').map(normKey); })
      .filter(function (p) { return p.length === 2 && p[0] && p[1]; });
    var anon = !labels.length && !edgeSpec.length;
    if (anon) for (var a = 0; a < 18; a++) labels.push('');
    var hubLabel = el.getAttribute('data-nb-hub') || '';
    var seed = num(el.getAttribute('data-nb-seed'), 7);
    var spin = num(el.getAttribute('data-nb-spin'), 0.07);
    var R = rng(seed);
    var gauss = function () { return (R() + R() + R() - 1.5) / 1.5; };

    // ---- nodes
    var nodes = [{ x: 0, y: 0, z: 0, label: hubLabel, hub: true, key: normKey(hubLabel) }];
    labels.forEach(function (lab) { nodes.push({ x: 0, y: 0, z: 0, label: lab, key: normKey(lab), tag: !!tagged[normKey(lab)] }); });
    var index = {};
    nodes.forEach(function (n, i) { if (n.key && !(n.key in index)) index[n.key] = i; });
    edgeSpec.forEach(function (p) { p.forEach(function (k) { if (!(k in index)) { index[k] = nodes.length; nodes.push({ x: 0, y: 0, z: 0, label: k, key: k }); } }); });
    var edges = [];
    function fib(i, n) {
      var u = clamp(1 - 2 * (i + 0.5) / n + (R() - 0.5) * 0.25, -0.95, 0.95), th = i * 2.39996 + R() * 0.6, r0 = Math.sqrt(1 - u * u);
      return [r0 * Math.cos(th), u, r0 * Math.sin(th)];
    }
    function norm3(v) { var l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }

    if (edgeSpec.length) {
      // explicit topology: BFS tree from the hub, children fan out from their parent
      edges = edgeSpec.map(function (p) { return [index[p[0]], index[p[1]]]; });
      var kids = nodes.map(function () { return []; });
      edges.forEach(function (e) { kids[e[0]].push(e[1]); });
      var parent = { 0: -1 }, order = [0], dirs = {}, qi = 0;
      while (qi < order.length) {
        var cur = order[qi++];
        kids[cur].forEach(function (c) { if (!(c in parent)) { parent[c] = cur; order.push(c); } });
      }
      for (var o = 1; o < nodes.length; o++) if (!(o in parent)) { parent[o] = 0; order.push(o); edges.push([0, o]); }
      var firstLevel = order.filter(function (i) { return parent[i] === 0; });
      firstLevel.forEach(function (i, k) {
        var d = fib(k, firstLevel.length), dist = 0.5 + R() * 0.12;
        dirs[i] = d; nodes[i].x = d[0] * dist; nodes[i].y = d[1] * dist; nodes[i].z = d[2] * dist;
      });
      order.forEach(function (i) {
        var p = parent[i];
        if (p <= 0) return;
        var pd = dirs[p] || [1, 0, 0];
        var d = norm3([pd[0] + gauss() * 0.75, pd[1] + gauss() * 0.75, pd[2] + gauss() * 0.75]), dist = 0.4 + R() * 0.12;
        dirs[i] = d;
        nodes[i].x = nodes[p].x + d[0] * dist; nodes[i].y = nodes[p].y + d[1] * dist; nodes[i].z = nodes[p].z + d[2] * dist;
      });
    } else {
      // branches radiating from the hub + a few cross links
      var arms = Math.max(3, Math.min(6, Math.round(labels.length / 3.5)));
      var armDirs = [];
      for (var d = 0; d < arms; d++) armDirs.push(fib(d, arms));
      var armLast = armDirs.map(function () { return 0; }), armDepth = armDirs.map(function () { return 0; });
      for (var li = 1; li < nodes.length; li++) {
        var arm = (li - 1) % arms;
        armDepth[arm]++;
        var dist = 0.3 * armDepth[arm] + R() * 0.12, dv = armDirs[arm];
        nodes[li].x = dv[0] * dist + gauss() * 0.22; nodes[li].y = dv[1] * dist + gauss() * 0.22; nodes[li].z = dv[2] * dist + gauss() * 0.22;
        edges.push([armLast[arm], li]);
        armLast[arm] = li;
      }
    }
    var maxR = 0.001;
    nodes.forEach(function (n) { maxR = Math.max(maxR, Math.hypot(n.x, n.y, n.z)); });
    nodes.forEach(function (n) { n.x /= maxR; n.y /= maxR; n.z /= maxR; });
    if (!edgeSpec.length) {
      for (var c = 1; c < nodes.length; c++) {
        if (R() > 0.3) continue;
        var best = -1, bd = 9;
        for (var o2 = 1; o2 < nodes.length; o2++) {
          if (o2 === c) continue;
          var dd = Math.hypot(nodes[o2].x - nodes[c].x, nodes[o2].y - nodes[c].y, nodes[o2].z - nodes[c].z);
          if (dd < bd && dd > 0.12) { bd = dd; best = o2; }
        }
        if (best > 0) edges.push([c, best]);
      }
    }
    // particles: clusters around nodes, dust along edges, far stars
    var parts = [];
    nodes.forEach(function (n) {
      var k = n.hub ? 26 : 6 + Math.floor(R() * 12);
      for (var p = 0; p < k; p++) {
        var sd = n.hub ? 0.1 : 0.06;
        parts.push({ x: n.x + gauss() * sd, y: n.y + gauss() * sd, z: n.z + gauss() * sd, r: 0.4 + R() * 0.9, a: 0.25 + R() * 0.55, hot: n.tag && R() < 0.5, tw: R() * 6.28 });
      }
    });
    edges.forEach(function (e) {
      var A = nodes[e[0]], B = nodes[e[1]], k = 1 + Math.floor(R() * 3);
      for (var p = 0; p < k; p++) {
        var t = 0.2 + R() * 0.6;
        parts.push({ x: A.x + (B.x - A.x) * t, y: A.y + (B.y - A.y) * t, z: A.z + (B.z - A.z) * t, r: 0.7 + R() * 0.6, a: 0.55, dust: true, tw: R() * 6.28 });
      }
    });
    var stars = [];
    for (var st = 0; st < 160; st++) {
      var u = R() * 2 - 1, phi = R() * Math.PI * 2, rr = 0.6 + R() * 1.1;
      stars.push({ x: Math.sqrt(1 - u * u) * Math.cos(phi) * rr, y: u * rr * 0.7, z: Math.sqrt(1 - u * u) * Math.sin(phi) * rr, a: 0.08 + R() * 0.3, tw: R() * 6.28 });
    }

    // routing for pulses
    var adj = nodes.map(function () { return []; });
    edges.forEach(function (e) { adj[e[0]].push(e[1]); adj[e[1]].push(e[0]); });
    var routes = {};
    function idxOf(k) { k = normKey(k); return k in index ? index[k] : -1; }
    function route(a, b) {
      var key = a + '>' + b;
      if (routes[key]) return routes[key];
      var prev = {}, q = [a], h = 0; prev[a] = -1;
      while (h < q.length && !(b in prev)) { var x = q[h++]; adj[x].forEach(function (y) { if (!(y in prev)) { prev[y] = x; q.push(y); } }); }
      var path = [];
      if (b in prev) { for (var v = b; v !== -1; v = prev[v]) path.unshift(v); } else path = [a, b];
      return (routes[key] = path);
    }

    // ---- state + render
    var pal = readPalette(el);
    var focus = null, focusAmt = 0, pulses = [], angle = R() * Math.PI * 2, GW = 1, GH = 1, RX = 1, RY = 1;
    function proj(p, cy, sy, cx, sx) {
      var x1 = p.x * cy - p.z * sy, z1 = p.x * sy + p.z * cy;
      var y1 = p.y * cx - z1 * sx, z2 = p.y * sx + z1 * cx;
      var f = 3.4 / (3.4 - z2);
      return { x: GW / 2 + x1 * f * RX, y: GH / 2 + y1 * f * RY, z: z2, f: f };
    }
    function draw(s, dt) {
      var ctx = s.ctx, t = s.t;
      GW = s.W; GH = s.H;
      if (dt) {
        angle += dt * spin * eng.speed;
        for (var pi = pulses.length - 1; pi >= 0; pi--) {
          var pp = pulses[pi];
          pp.t += dt * pp.speed * eng.speed;
          if (pp.t >= pp.path.length - 1) {
            var tn = nodes[pp.path[pp.path.length - 1]];
            tn.flare = Math.min(1.4, (tn.flare || 0) + (pp.kind === 'bad' ? 0.8 : 0.2));
            if (pp.kind === 'bad') tn.flareBad = 1;
            pulses.splice(pi, 1);
          }
        }
        nodes.forEach(function (n) { if (n.flare) { n.flare = Math.max(0, n.flare - dt * 1.3); if (!n.flare) n.flareBad = 0; } });
        focusAmt = Math.min(1, focusAmt + dt * 2.4);
      }
      ctx.clearRect(0, 0, GW, GH);
      RX = Math.min(GW * 0.44, GH * 0.95);
      RY = Math.min(GH * 0.43, GW * 0.6);
      var tilt = -0.32 + Math.sin(t * 0.00011) * 0.06;
      var cy = Math.cos(angle), sy = Math.sin(angle), cx = Math.cos(tilt), sx = Math.sin(tilt);
      var depthA = function (z) { return 0.35 + (z + 1) * 0.325; };

      // nebula wash: an ellipse that fades out before the canvas edge
      ctx.save();
      ctx.translate(GW / 2, GH / 2); ctx.scale(GW / GH, 1);
      var bg = ctx.createRadialGradient(0, 0, 0, 0, 0, GH * 0.5);
      bg.addColorStop(0, rgba(pal.fill, 0.42)); bg.addColorStop(0.45, rgba(pal.fill, 0.16)); bg.addColorStop(1, rgba(pal.fill, 0));
      ctx.fillStyle = bg; ctx.fillRect(-GH / 2, -GH / 2, GH, GH);
      ctx.restore();

      ctx.globalCompositeOperation = 'lighter';
      var i;
      for (i = 0; i < stars.length; i++) {
        var sr = stars[i], q = proj(sr, cy, sy, cx, sx);
        ctx.fillStyle = rgba(pal.primaryHi, sr.a * depthA(q.z) * (0.75 + 0.25 * Math.sin(t * 0.002 + sr.tw)));
        ctx.fillRect(q.x, q.y, 1, 1);
      }
      var P = nodes.map(function (n) { var q2 = proj(n, cy, sy, cx, sx); q2.n = n; return q2; });
      ctx.lineWidth = 0.7;
      for (i = 0; i < edges.length; i++) {
        var A = P[edges[i][0]], B = P[edges[i][1]];
        ctx.strokeStyle = rgba(pal.primaryHi, 0.1 + 0.22 * depthA((A.z + B.z) / 2));
        ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke();
      }
      for (i = 0; i < parts.length; i++) {
        var pt = parts[i], pq = proj(pt, cy, sy, cx, sx);
        var al = pt.a * depthA(pq.z) * (0.7 + 0.3 * Math.sin(t * 0.0025 + pt.tw));
        if (!pt.dust && pt.r > 0.9) {
          var gsz = 11 * pq.f;
          ctx.globalAlpha = al * 0.6;
          ctx.drawImage(pt.hot ? pal.sp.a : pal.sp.p, pq.x - gsz / 2, pq.y - gsz / 2, gsz, gsz);
          ctx.globalAlpha = 1;
        }
        ctx.fillStyle = rgba(pt.hot ? pal.accentHi : pal.primaryHi, al);
        ctx.beginPath(); ctx.arc(pq.x, pq.y, pt.r * pq.f * 0.8, 0, 6.283); ctx.fill();
      }
      for (i = 0; i < P.length; i++) {
        var qn = P[i], nd = qn.n, isF = nd === focus, fl = nd.flare || 0;
        var bad = nd.state === 'bad' || (nd.flareBad && fl > 0.05);
        var base = nd.hub ? 96 : nd.tag ? 46 : 30;
        var pulse = isF ? 1 + 0.9 * focusAmt + 0.15 * Math.sin(t * 0.006) : 1;
        if (nd.state === 'bad') pulse *= 1.3 + 0.25 * Math.sin(t * 0.008);
        var size = base * qn.f * pulse * (1 + fl * 0.9);
        ctx.globalAlpha = (nd.hub ? 0.95 : 0.75) * depthA(qn.z);
        ctx.drawImage(bad ? pal.sp.b : nd.tag ? pal.sp.a : (nd.hub || isF) ? pal.sp.w : pal.sp.p, qn.x - size / 2, qn.y - size / 2, size, size);
        ctx.globalAlpha = 1;
        ctx.fillStyle = rgba(bad ? pal.badHi : nd.tag ? pal.accentHi : pal.text, 0.95);
        ctx.beginPath(); ctx.arc(qn.x, qn.y, (nd.hub ? 3.2 : nd.tag ? 2.4 : 1.8) * qn.f, 0, 6.283); ctx.fill();
      }
      // pulses with a short trail
      for (i = 0; i < pulses.length; i++) {
        var pu = pulses[i], seg = Math.min(pu.path.length - 2, Math.floor(pu.t)), f0 = pu.t - seg;
        var PA = P[pu.path[seg]], PB = P[pu.path[seg + 1]];
        var spr = pu.kind === 'bad' ? pal.sp.b : pu.kind === 'accent' ? pal.sp.a : pal.sp.w;
        for (var k = 0; k < 3; k++) {
          var ff = f0 - k * 0.07;
          if (ff < 0) break;
          var px = PA.x + (PB.x - PA.x) * ff, py = PA.y + (PB.y - PA.y) * ff, psz = (14 - k * 4) * (PA.f + PB.f) / 2;
          ctx.globalAlpha = 1 - k * 0.35;
          ctx.drawImage(spr, px - psz / 2, py - psz / 2, psz, psz);
        }
        ctx.globalAlpha = 1;
      }
      ctx.globalCompositeOperation = 'source-over';

      if (!anon) {
        var fsz = 9;
        ctx.textBaseline = 'middle';
        P.slice().sort(function (a, b) { return a.z - b.z; }).forEach(function (q3) {
          var n = q3.n;
          if (!n.label) return;
          var isF = n === focus, x = q3.x + 7 * q3.f, y = q3.y;
          if (n.hub) {
            ctx.font = '700 ' + (fsz + 2) + 'px ' + pal.font;
            var hw = ctx.measureText(n.label).width + 8;
            ctx.fillStyle = rgba(pal.panel, 0.78); ctx.fillRect(q3.x + 8, q3.y - 8, hw, 16);
            ctx.fillStyle = rgba(pal.text, 1);
            ctx.fillText(n.label, q3.x + 12, q3.y + 0.5);
            return;
          }
          if (n.tag || isF || n.state === 'bad') {
            ctx.font = '600 ' + fsz + 'px ' + pal.font;
            var w = ctx.measureText(n.label).width + 8, h = 13;
            var stroke = n.state === 'bad' ? pal.bad : isF ? pal.primaryHi : pal.accent;
            var txt = n.state === 'bad' ? pal.badHi : isF ? pal.text : pal.accentHi;
            ctx.globalAlpha = n.state === 'bad' ? 1 : isF ? Math.max(0.35, focusAmt) : depthA(q3.z);
            ctx.fillStyle = rgba(pal.panel, 0.9); ctx.fillRect(x, y - h / 2, w, h);
            ctx.strokeStyle = rgba(stroke, 0.95); ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y - h / 2 + 0.5, w - 1, h - 1);
            ctx.fillStyle = rgba(txt, 1); ctx.fillText(n.label, x + 4, y + 0.5);
            ctx.globalAlpha = 1;
          } else {
            ctx.font = '400 ' + (fsz - 0.5) + 'px ' + pal.font;
            ctx.fillStyle = rgba(pal.text3, 0.25 + 0.5 * (q3.z + 1) / 2);
            ctx.fillText(n.label, x, y);
          }
        });
      }
    }
    var s = surface(eng, el, draw, { loop: true, theme: function () { pal = readPalette(el); } });

    function nodeOf(k) { var i = idxOf(k); return i >= 0 ? nodes[i] : null; }
    function setFocus(n) { if (n !== focus) { focus = n; focusAmt = eng.reduce ? 1 : 0; } s.paint(); }
    var labelled = nodes.filter(function (n) { return n.label && !n.hub; });
    var autoFocus = el.hasAttribute('data-nb-autofocus');
    if (el.hasAttribute('data-nb-group') || autoFocus) {
      eng.join(el, function (idx, group) {
        var key = autoFocus && !el.hasAttribute('data-nb-group')
          ? (labelled.length ? labelled[Math.floor(Math.random() * labelled.length)].key : '')
          : group.key;
        setFocus(nodeOf(key));
      }, true, 2600);
    }
    el.__nbApi = {
      pulse: function (a, b, kind, opts) {
        if (!s.running || pulses.length > 220) return false;
        var path;
        if (Array.isArray(a)) path = a.map(idxOf).filter(function (i) { return i >= 0; });
        else { var ia = idxOf(a), ib = idxOf(b); if (ia < 0 || ib < 0) return false; path = route(ia, ib); }
        if (path.length < 2) return false;
        pulses.push({ path: path, t: 0, kind: kind || 'ok', speed: (opts && opts.speed) || 1.7 });
        return true;
      },
      flare: function (k, kind) { var n = nodeOf(k); if (!n) return; n.flare = Math.min(1.4, (n.flare || 0) + 0.6); if (kind === 'bad') n.flareBad = 1; s.paint(); },
      mark: function (k, state) { var n = nodeOf(k); if (!n) return; n.state = state || null; s.paint(); },
      focus: function (k) { setFocus(k ? nodeOf(k) : null); },
      nodes: function () { return nodes.map(function (n) { return n.key; }); }
    };
  }

  /* ------------------------------------------------------------------ init */
  function init(root) {
    root = root || doc;
    var eng = new Engine(root);
    eng.each('[data-nb-spotlight]', 'spot', function (el) {
      setupCycle.call(eng, el, { cls: 'is-active', items: ':scope > .nb-panel', mode: 'random', interval: 4200, static: true });
    });
    eng.each('[data-nb-cycle]', 'cycle', function (el) { setupCycle.call(eng, el); });
    eng.each('[data-nb-text]', 'text', setupText);
    eng.each('[data-nb-shuffle]', 'shuffle', setupShuffle);
    eng.each('[data-nb-jitter]', 'jitter', setupJitter);
    eng.each('[data-nb-type]', 'type', setupType);
    eng.each('[data-nb-count]', 'count', setupCount);
    eng.each('[data-nb-marquee]', 'marquee', setupMarquee);
    eng.each('[data-nb-ring]', 'ring', setupRing);
    eng.each('[data-nb-chart]', 'chart', setupChart);
    eng.each('[data-nb-heat]', 'heat', setupHeat);
    eng.each('[data-nb-feed]', 'feed', setupFeed);
    eng.each('[data-nb-graph]', 'graph', setupGraph);

    eng.groups.forEach(function (g) { g.emit(); if (!eng.reduce) g.start(eng); });

    var handle = {
      root: root,
      groups: eng.groups,
      select: function (name, index, pauseMs) { var g = eng.groups.get(name); if (g) g.set(index, pauseMs == null ? 9000 : pauseMs); },
      destroy: function () {
        eng.groups.forEach(function (g) { g.stop(); });
        eng.cleanups.splice(0).forEach(function (fn) { try { fn(); } catch (e) { /* ignore */ } });
        var at = instances.indexOf(handle);
        if (at >= 0) instances.splice(at, 1);
      }
    };
    instances.push(handle);
    return handle;
  }

  function destroyAll() { instances.slice().forEach(function (h) { h.destroy(); }); }

  function setTheme(name, el) {
    el = el || doc.documentElement;
    if (name) el.setAttribute('data-nb-theme', name); else el.removeAttribute('data-nb-theme');
    doc.dispatchEvent(new CustomEvent('nb:theme', { detail: { theme: name } }));
  }

  /** Live data: set a value. Bars take 0..1 (--v); gauges take 0..1; anything else tweens a number. */
  function set(target, value) {
    var el = resolveEl(target);
    if (!el) return;
    if (el.__nbApi && el.__nbApi.set) return el.__nbApi.set(value);
    if (el.classList.contains('nb-bar')) { el.style.setProperty('--v', clamp(+value || 0, 0, 1).toFixed(4)); return; }
    setValue(el, +value);
  }
  /** The component API of a chart, heat, feed, graph or gauge (or null). */
  function get(target) { var el = resolveEl(target); return (el && el.__nbApi) || null; }
  /** Push a sample / column / row into a chart, heat or feed. */
  function push(target, value, t) { var api = get(target); if (api && api.push) api.push(value, t); }

  global.Nebula = { version: VERSION, init: init, destroyAll: destroyAll, setTheme: setTheme, set: set, get: get, push: push, format: fmtNum };

  // Auto-init only when loaded by a classic <script> tag without data-nb-manual.
  // Bundled / module imports (Nuxt, Vite) have no currentScript: call Nebula.init(root) yourself.
  var current = doc.currentScript;
  if (current && !current.hasAttribute('data-nb-manual')) {
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', function () { init(doc); });
    else init(doc);
  }
})(window);
