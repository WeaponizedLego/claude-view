/* Cluster view: sessions drawn like container tasks (main agent + subagents as containers),
   a column of tools, and a file tree. Calls travel container → tool → file as particles.
   Nodes tween to new positions, so sessions appearing or going quiet never make it jump.

   const c = createCluster(hostEl, { onPick: sid => … })
   c.update(model)            // { sessions:[{id,label,title,focused,agents:[{id,label,state,detail}]}], files:[…], links:[…] }
   c.call(sid, aid, cat, path)  c.error(sid, aid, cat)  c.comm(sid, fromAid, toAid)
   c.prompt(sid)  c.toYou(sid, aid)  c.destroy()                                                     */
(function (global) {
  'use strict';
  const TOOLS = ['read', 'edit', 'bash', 'web', 'browser', 'agents', 'plan', 'mcp', 'other'];

  function createCluster(host, opts = {}) {
    const canvas = document.createElement('canvas');
    canvas.className = 'cluster-canvas';
    host.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    let W = 10, H = 10, dpr = 1, pal = null, raf = 0, alive = true;
    let model = { sessions: [], files: [], links: [] };
    const nodes = new Map();     // key → { x, y, w, h, tx, ty, tw, th, a, flash, flashC, kind, data }
    const particles = [];
    const ripples = [];
    let cardHits = [];

    /* ---------- palette (Nebula tokens are oklch; resolve them to rgb once per theme) */
    const probe = document.createElement('canvas'); probe.width = probe.height = 1;
    const pctx = probe.getContext('2d', { willReadFrequently: true });
    function rgb(v) {
      const css = getComputedStyle(host).getPropertyValue(v).trim() || '#888';
      pctx.clearRect(0, 0, 1, 1); pctx.fillStyle = '#888'; pctx.fillStyle = css; pctx.fillRect(0, 0, 1, 1);
      const d = pctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2]];
    }
    function readPal() {
      const cs = getComputedStyle(host);
      pal = {
        text: rgb('--nb-text'), text2: rgb('--nb-text-2'), text3: rgb('--nb-text-3'), text4: rgb('--nb-text-4'),
        line: rgb('--nb-line'), lineHi: rgb('--nb-line-hi'), panel: rgb('--nb-panel'), panel2: rgb('--nb-panel-2'), sunken: rgb('--nb-sunken'),
        primary: rgb('--nb-primary'), primaryHi: rgb('--nb-primary-hi'), primaryFill: rgb('--nb-primary-fill'),
        accent: rgb('--nb-accent'), accentHi: rgb('--nb-accent-hi'), ok: rgb('--nb-ok'), warn: rgb('--nb-warn'), bad: rgb('--nb-bad'),
        mono: cs.getPropertyValue('--nb-font-mono').trim() || 'monospace',
        display: cs.getPropertyValue('--nb-font-display').trim() || 'sans-serif',
      };
      pal.cat = {
        read: pal.primaryHi, edit: pal.accent, bash: pal.warn, web: pal.ok, browser: [120, 205, 235],
        agents: pal.accentHi, plan: pal.text3, mcp: [170, 215, 120], other: pal.text3,
      };
    }
    const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
    readPal();
    const onTheme = () => setTimeout(readPal, 60);
    document.addEventListener('nb:theme', onTheme);

    /* ---------- sizing */
    function resize() {
      const r = host.getBoundingClientRect();
      dpr = window.devicePixelRatio || 1;
      W = Math.max(50, r.width); H = Math.max(50, r.height);
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
      layout();
    }
    const ro = new ResizeObserver(resize);
    ro.observe(host);

    /* ---------- text helpers */
    const fitCache = new Map();
    function fit(text, maxW, font) {
      text = String(text || '');
      const k = font + '|' + maxW + '|' + text;
      if (fitCache.has(k)) return fitCache.get(k);
      ctx.font = font;
      let out = text;
      if (ctx.measureText(text).width > maxW) {
        let lo = 0, hi = text.length;
        while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ctx.measureText(text.slice(0, m) + '…').width <= maxW) lo = m; else hi = m - 1; }
        out = lo > 0 ? text.slice(0, lo) + '…' : '';
      }
      if (fitCache.size > 4000) fitCache.clear();
      fitCache.set(k, out);
      return out;
    }
    function rrect(x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
    }

    /* ---------- layout: compute targets, nodes ease towards them */
    function place(key, kind, x, y, w, h, data) {
      let n = nodes.get(key);
      if (!n) { n = { x, y: y + 12, w, h, a: 0, flash: 0, flashC: null, kind }; nodes.set(key, n); }
      n.tx = x; n.ty = y; n.tw = w; n.th = h; n.data = data; n.seen = true; n.kind = kind;
      return n;
    }
    function layout() {
      if (!pal) return;
      nodes.forEach(n => { n.seen = false; });
      cardHits = [];
      const pad = 16;
      const leftW = Math.max(260, W * 0.42);
      const toolX = leftW + Math.max(70, (W - leftW) * 0.16);
      const fileX = toolX + Math.max(90, (W - leftW) * 0.2);

      // session cards, packed into one or two columns (shortest column first)
      const sess = model.sessions;
      const cols = sess.length > 3 && leftW > 520 ? 2 : 1;
      const cw = (leftW - pad * (cols + 1)) / cols;
      // try roomy chips, then one-line chips, then one-line chips one column denser
      const steps = [{ chipH: 40, compact: false, extra: 0 }, { chipH: 26, compact: true, extra: 0 }, { chipH: 24, compact: true, extra: 1 }];
      let step = steps[0];
      const measure = (s, st) => {
        const n = s.agents.length, cc = Math.max(1, Math.min(n, (cw > 420 ? 3 : cw > 250 ? 2 : 1) + st.extra));
        return { cc, h: 30 + 8 + Math.ceil(n / cc) * (st.chipH + 6) - 6 + 10 };
      };
      const total = hs => { const colH = new Array(cols).fill(0); hs.forEach(m => { const i = colH.indexOf(Math.min(...colH)); colH[i] += m.h + 10; }); return Math.max(0, ...colH); };
      let heights;
      for (const st of steps) { step = st; heights = sess.map(s => measure(s, st)); if (total(heights) <= H - pad * 2) break; }
      const chipH = step.chipH, compact = step.compact;
      const colY = new Array(cols).fill(0), slots = [];
      heights.forEach((m, i) => { const c = colY.indexOf(Math.min(...colY)); slots[i] = { c, y: colY[c] }; colY[c] += m.h + 10; });
      const offY = Math.max(pad, (H - Math.max(...colY, 0)) / 2);
      sess.forEach((s, i) => {
        const m = heights[i], x = pad + slots[i].c * (cw + pad), y = offY + slots[i].y;
        place('s:' + s.id, 'card', x, y, cw, m.h, s);
        cardHits.push({ id: s.id, key: 's:' + s.id });
        const chipW = (cw - 20 - (m.cc - 1) * 6) / m.cc;
        s.agents.forEach((a, j) => {
          const r = Math.floor(j / m.cc), c = j % m.cc;
          place('c:' + s.id + '/' + a.id, 'chip', x + 10 + c * (chipW + 6), y + 38 + r * (chipH + 6), chipW, chipH, Object.assign({ compact, sid: s.id }, a));
        });
      });

      // tools
      const tTop = pad + 10, tH = H - pad * 2 - 20;
      TOOLS.forEach((t, i) => place('t:' + t, 'tool', toolX, tTop + (i + 0.5) * tH / TOOLS.length, 0, 0, { name: t }));

      // files, grouped by folder, most recent folders first, as many rows as fit
      const rowH = 18, maxRows = Math.max(3, Math.floor((H - pad * 2) / rowH));
      const groups = new Map();
      for (const f of model.files) { if (!groups.has(f.dir)) groups.set(f.dir, []); groups.get(f.dir).push(f); }
      const ordered = [...groups].map(([dir, fs]) => ({ dir, fs: fs.sort((a, b) => b.last - a.last), last: Math.max(...fs.map(f => f.last)) })).sort((a, b) => b.last - a.last);
      let rows = 0;
      const shown = [];
      for (const g of ordered) {
        if (rows + 2 > maxRows) break;
        const take = g.fs.slice(0, Math.min(g.fs.length, maxRows - rows - 1, 8));
        shown.push({ dir: g.dir, fs: take, more: g.fs.length - take.length }); rows += 1 + take.length;
      }
      // keep the folder order stable while it fits: sort what we show by folder name
      shown.sort((a, b) => a.dir.localeCompare(b.dir));
      let fy = Math.max(pad, (H - rows * rowH) / 2);
      for (const g of shown) {
        place('d:' + g.dir, 'dir', fileX, fy, W - fileX - pad, rowH, { dir: g.dir, more: g.more, n: g.fs.length });
        fy += rowH;
        g.fs.sort((a, b) => a.name.localeCompare(b.name));
        for (const f of g.fs) { place('f:' + f.path, 'file', fileX + 16, fy, W - fileX - 16 - pad, rowH, Object.assign({ dirKey: 'd:' + g.dir }, f)); fy += rowH; }
      }
      nodes.forEach((n, k) => { if (!n.seen) n.gone = true; else n.gone = false; });
    }

    /* ---------- anchors for curves */
    const chipOut = n => ({ x: n.x + n.w, y: n.y + n.h / 2 });
    const chipIn = n => ({ x: n.x, y: n.y + n.h / 2 });
    const fileIn = n => ({ x: n.x - 4, y: n.y + n.h / 2 });
    function live(key) { const n = nodes.get(key); return n && !n.gone ? n : null; }
    function bez(p0, p3, bend) {
      const dx = Math.max(30, Math.abs(p3.x - p0.x) * (bend || 0.5));
      return [p0, { x: p0.x + dx, y: p0.y }, { x: p3.x - dx, y: p3.y }, p3];
    }
    function at(seg, t) {
      const [a, b, c, d] = seg, u = 1 - t;
      return { x: u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * c.x + t * t * t * d.x, y: u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * c.y + t * t * t * d.y };
    }
    function strokeBez(seg) { ctx.beginPath(); ctx.moveTo(seg[0].x, seg[0].y); ctx.bezierCurveTo(seg[1].x, seg[1].y, seg[2].x, seg[2].y, seg[3].x, seg[3].y); ctx.stroke(); }

    // a particle's route is a list of node keys + how to connect them; resolved every frame
    function route(p) {
      const segs = [];
      for (let i = 0; i < p.hops.length - 1; i++) {
        const A = live(p.hops[i]), B = live(p.hops[i + 1]);
        if (!A || !B) return segs.length ? segs : null;
        const ka = p.hops[i][0], kb = p.hops[i + 1][0];
        let p0, p3;
        if (ka === 'c' && kb === 'c') {           // container ↔ container: loop out to the left
          const a = chipIn(A), b = chipIn(B), dx = 40 + Math.abs(a.y - b.y) * 0.2;
          segs.push([a, { x: a.x - dx, y: a.y }, { x: b.x - dx, y: b.y }, b]); continue;
        }
        p0 = ka === 'c' ? chipOut(A) : ka === 't' ? { x: A.x, y: A.y } : ka === 'y' ? { x: A.x, y: A.y } : fileIn(A);
        p3 = kb === 'c' ? (ka === 't' ? chipOut(B) : chipIn(B)) : kb === 't' ? { x: B.x, y: B.y } : fileIn(B);
        segs.push(ka === 'y' ? [p0, { x: p0.x, y: p0.y + 30 }, { x: p3.x, y: p3.y - 40 }, p3] : bez(p0, p3));
      }
      return segs;
    }
    function spawn(hops, color, opts2 = {}) {
      if (particles.length > 260) particles.shift();
      particles.push({ hops, color, t: 0, speed: opts2.speed || 1.6, size: opts2.size || 2.6, onHop: opts2.onHop, last: -1, trail: [] });
    }
    function flash(key, color, amt = 1) { const n = nodes.get(key); if (n) { n.flash = Math.min(1.5, (n.flash || 0) + amt); n.flashC = color; } }

    /* ---------- drawing */
    let lastT = performance.now();
    function frame(now) {
      raf = alive ? requestAnimationFrame(frame) : 0;
      if (document.hidden) return;
      const dt = Math.min(0.05, (now - lastT) / 1000); lastT = now;
      const ease = 1 - Math.exp(-dt * 6);     // ~95% of the way in half a second
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      nodes.forEach((n, key) => {
        n.x += (n.tx - n.x) * ease; n.y += (n.ty - n.y) * ease;
        n.w += (n.tw - n.w) * ease; n.h += (n.th - n.h) * ease;
        n.a = n.gone ? Math.max(0, n.a - dt * 3) : Math.min(1, n.a + dt * 2.5);
        if (n.flash) n.flash = Math.max(0, n.flash - dt * 1.4);
        if (n.gone && n.a <= 0) nodes.delete(key);
      });

      drawLinks(now);
      nodes.forEach(n => { if (n.kind === 'card') drawCard(n, now); });
      nodes.forEach(n => { if (n.kind === 'chip') drawChip(n, now); });
      drawTools(now);
      drawFiles(now);
      drawParticles(dt);
      drawRipples(dt);
    }

    function drawLinks(now) {
      // faint standing links for recent calls: container → tool → file
      ctx.lineWidth = 1;
      for (const l of model.links) {
        const A = live('c:' + l.from), T = live('t:' + l.cat);
        if (!A || !T) continue;
        const age = Math.max(0, (Date.now() - l.t) / 600e3);
        const al = (0.05 + 0.22 * (1 - age)) * Math.min(A.a, T.a);
        if (al <= 0.02) continue;
        const c = pal.cat[l.cat] || pal.text3;
        ctx.strokeStyle = rgba(c, al);
        strokeBez(bez(chipOut(A), { x: T.x, y: T.y }));
        if (l.path) { const F = live('f:' + l.path); if (F) { ctx.strokeStyle = rgba(c, al * 0.9 * F.a); strokeBez(bez({ x: T.x, y: T.y }, fileIn(F))); } }
      }
    }

    function drawCard(n, now) {
      const s = n.data, a = n.a;
      if (a <= 0) return;
      ctx.save();
      ctx.globalAlpha = a;
      rrect(n.x, n.y, n.w, n.h, 7);
      const g = ctx.createLinearGradient(0, n.y, 0, n.y + n.h);
      g.addColorStop(0, rgba(pal.panel2, 0.92)); g.addColorStop(1, rgba(pal.sunken, 0.92));
      ctx.fillStyle = g; ctx.fill();
      const busy = s.agents.some(x => x.state === 'work' || x.state === 'think');
      if (s.focused) { ctx.shadowColor = rgba(pal.primary, 0.7); ctx.shadowBlur = 18; }
      ctx.strokeStyle = s.focused ? rgba(pal.lineHi, 0.95) : rgba(pal.line, busy ? 0.95 : 0.7);
      ctx.lineWidth = s.focused ? 1.5 : 1; ctx.stroke();
      ctx.shadowBlur = 0;
      // header: a task-ish id badge, name, title, container count
      ctx.fillStyle = rgba(pal.sunken, 1); rrect(n.x + 10, n.y + 8, 22, 15, 3); ctx.fill();
      ctx.strokeStyle = rgba(busy ? pal.accent : pal.line, 1); ctx.lineWidth = 1; ctx.stroke();
      ctx.font = `600 9px ${pal.mono}`; ctx.fillStyle = rgba(busy ? pal.accentHi : pal.text3, 1); ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
      ctx.fillText(s.short || 'S', n.x + 21, n.y + 15.5);
      ctx.textAlign = 'left';
      const f1 = `700 12px ${pal.mono}`, f2 = `400 11px ${pal.mono}`;
      ctx.font = f1; ctx.fillStyle = rgba(pal.text, 1);
      const nameW = Math.min(n.w * 0.45, ctx.measureText(s.label).width);
      ctx.fillText(fit(s.label, n.w * 0.45, f1), n.x + 40, n.y + 16);
      const right = `${s.agents.length} container${s.agents.length === 1 ? '' : 's'}`;
      ctx.font = f2; const rw = ctx.measureText(right).width;
      ctx.fillStyle = rgba(pal.text3, 1); ctx.fillText(right, n.x + n.w - 10 - rw, n.y + 16);
      if (s.title) { ctx.fillStyle = rgba(pal.text3, 1); ctx.fillText(fit(s.title, n.w - 40 - nameW - rw - 34, f2), n.x + 40 + nameW + 12, n.y + 16); }
      ctx.strokeStyle = rgba(pal.line, 0.6); ctx.beginPath(); ctx.moveTo(n.x + 1, n.y + 30.5); ctx.lineTo(n.x + n.w - 1, n.y + 30.5); ctx.stroke();
      ctx.restore();
    }

    const STATE_C = () => ({ work: pal.accent, think: pal.primaryHi, wait: pal.warn, idle: pal.text4, done: pal.text4 });
    function drawChip(n, now) {
      const a = n.data, al = n.a;
      if (al <= 0) return;
      const sc = STATE_C()[a.state] || pal.text4;
      const activeish = a.state === 'work' || a.state === 'think';
      ctx.save();
      ctx.globalAlpha = al * (a.state === 'done' || a.state === 'idle' ? 0.55 : 1);
      rrect(n.x, n.y, n.w, n.h, 4);
      ctx.fillStyle = rgba(activeish ? pal.primaryFill : pal.sunken, activeish ? 0.38 : 0.9); ctx.fill();
      if (a.state === 'work') { ctx.shadowColor = rgba(sc, 0.85); ctx.shadowBlur = 10 + 6 * Math.sin(now / 260); }
      if (n.flash > 0.01 && n.flashC) { ctx.shadowColor = rgba(n.flashC, 1); ctx.shadowBlur = 22 * n.flash; }
      ctx.strokeStyle = rgba(n.flash > 0.2 && n.flashC ? n.flashC : sc, activeish ? 0.95 : 0.6); ctx.lineWidth = activeish ? 1.4 : 1; ctx.stroke();
      ctx.shadowBlur = 0;
      // status dot (breathes while thinking)
      const pulse = a.state === 'think' ? 0.6 + 0.4 * Math.sin(now / 380) : 1;
      ctx.fillStyle = rgba(sc, pulse); ctx.beginPath(); ctx.arc(n.x + 10, n.y + (a.compact ? n.h / 2 : 13), 3.2, 0, Math.PI * 2); ctx.fill();
      ctx.textBaseline = 'middle';
      const f1 = `${a.main ? 700 : 600} 11px ${pal.mono}`, f2 = `400 10px ${pal.mono}`;
      ctx.font = f1; ctx.fillStyle = rgba(a.main ? pal.text : pal.text2, 1);
      ctx.fillText(fit(a.label, n.w - 26, f1), n.x + 19, n.y + (a.compact ? n.h / 2 : 13));
      if (!a.compact) { ctx.font = f2; ctx.fillStyle = rgba(activeish ? pal.text2 : pal.text4, 1); ctx.fillText(fit(a.detail, n.w - 26, f2), n.x + 19, n.y + 28); }
      ctx.restore();
    }

    function drawTools(now) {
      ctx.save();
      ctx.textBaseline = 'middle';
      for (const t of TOOLS) {
        const n = nodes.get('t:' + t); if (!n) continue;
        const c = pal.cat[t] || pal.text3, fl = n.flash || 0;
        const r = 7 + fl * 4;
        if (fl > 0.02) { ctx.shadowColor = rgba(c, 1); ctx.shadowBlur = 16 * fl; }
        // hexagon
        ctx.beginPath();
        for (let i = 0; i < 6; i++) { const an = Math.PI / 6 + i * Math.PI / 3; ctx.lineTo(n.x + r * Math.cos(an), n.y + r * Math.sin(an)); }
        ctx.closePath();
        ctx.fillStyle = rgba(c, 0.18 + 0.6 * Math.min(1, fl)); ctx.fill();
        ctx.strokeStyle = rgba(c, 0.85); ctx.lineWidth = 1.2; ctx.stroke();
        ctx.shadowBlur = 0;
        // label on a dark patch so the link lines behind it don't scribble over it
        ctx.font = `600 11px ${pal.mono}`;
        const lw = ctx.measureText(t).width;
        ctx.fillStyle = rgba(pal.sunken, 0.85); rrect(n.x + 10, n.y - 8, lw + 8, 16, 3); ctx.fill();
        ctx.fillStyle = rgba(fl > 0.1 ? pal.text : pal.text2, 1);
        ctx.fillText(t, n.x + 14, n.y + 0.5);
      }
      ctx.restore();
    }

    function drawFiles(now) {
      ctx.save();
      ctx.textBaseline = 'middle';
      const fdir = `600 11px ${pal.mono}`, ffile = `400 11px ${pal.mono}`;
      nodes.forEach(n => {
        if (n.kind !== 'dir' || n.a <= 0) return;
        ctx.globalAlpha = n.a;
        ctx.fillStyle = rgba(pal.text4, 1); ctx.font = fdir;
        ctx.fillText('▸', n.x, n.y + n.h / 2);
        ctx.fillStyle = rgba(pal.text2, 1);
        const label = n.data.dir + '/' + (n.data.more > 0 ? `  +${n.data.more}` : '');
        ctx.fillText(fit(label, n.w - 14, fdir), n.x + 12, n.y + n.h / 2);
      });
      nodes.forEach(n => {
        if (n.kind !== 'file' || n.a <= 0) return;
        const f = n.data, D = nodes.get(f.dirKey);
        ctx.globalAlpha = n.a;
        // tree connector from its folder
        if (D) { ctx.strokeStyle = rgba(pal.line, 0.9); ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(D.x + 4, D.y + D.h - 3); ctx.lineTo(D.x + 4, n.y + n.h / 2); ctx.lineTo(n.x - 6, n.y + n.h / 2); ctx.stroke(); }
        const recent = Math.max(0, 1 - (Date.now() - f.last) / 300e3);
        const c = f.edits ? pal.accent : pal.primaryHi;
        const fl = n.flash || 0;
        const r = 2.4 + Math.min(3, Math.log2(1 + f.edits + f.reads * 0.4)) + fl * 2.5;
        if (fl > 0.02 || recent > 0.5) { ctx.shadowColor = rgba(n.flashC || c, 1); ctx.shadowBlur = 6 + 14 * fl; }
        ctx.fillStyle = rgba(n.flashC && fl > 0.05 ? n.flashC : c, 0.45 + 0.55 * Math.max(recent, Math.min(1, fl)));
        ctx.beginPath(); ctx.arc(n.x, n.y + n.h / 2, r, 0, Math.PI * 2); ctx.fill();
        ctx.shadowBlur = 0;
        ctx.font = ffile; ctx.fillStyle = rgba(fl > 0.1 ? pal.text : recent > 0.3 ? pal.text2 : pal.text3, 1);
        const tag = (f.edits ? ` ✎${f.edits}` : '') + (f.reads ? ` ◉${f.reads}` : '');
        const nm = fit(f.name, n.w - 12 - (tag ? 70 : 0), ffile);
        ctx.fillText(nm, n.x + 9, n.y + n.h / 2);
        if (tag) { const w = ctx.measureText(nm).width; ctx.fillStyle = rgba(pal.text4, 1); ctx.fillText(tag, n.x + 9 + w + 4, n.y + n.h / 2); }
      });
      ctx.restore();
    }

    function drawParticles(dt) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        const segs = route(p);
        if (!segs || !segs.length) { particles.splice(i, 1); continue; }
        p.t += dt * p.speed;
        const hop = Math.floor(p.t);
        if (hop !== p.last && hop > 0 && p.onHop) p.onHop(hop, p);
        p.last = hop;
        if (p.t >= segs.length) { particles.splice(i, 1); continue; }
        const pos = at(segs[hop], p.t - hop);
        p.trail.push(pos); if (p.trail.length > 14) p.trail.shift();
        for (let j = 0; j < p.trail.length; j++) {
          const q = p.trail[j], f = j / p.trail.length;
          ctx.fillStyle = rgba(p.color, 0.35 * f); ctx.beginPath(); ctx.arc(q.x, q.y, p.size * (0.4 + 0.6 * f), 0, Math.PI * 2); ctx.fill();
        }
        const g = ctx.createRadialGradient(pos.x, pos.y, 0, pos.x, pos.y, p.size * 4);
        g.addColorStop(0, rgba([255, 255, 255], 0.95)); g.addColorStop(0.25, rgba(p.color, 0.9)); g.addColorStop(1, rgba(p.color, 0));
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(pos.x, pos.y, p.size * 4, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }

    function drawRipples(dt) {
      ctx.save();
      for (let i = ripples.length - 1; i >= 0; i--) {
        const r = ripples[i], n = live(r.key);
        r.t += dt * 1.4;
        if (!n || r.t >= 1) { ripples.splice(i, 1); continue; }
        const cx = n.kind === 'file' ? n.x : n.kind === 'tool' ? n.x : n.x + n.w / 2;
        const cy = n.kind === 'file' ? n.y + n.h / 2 : n.kind === 'tool' ? n.y : n.y + n.h / 2;
        ctx.strokeStyle = rgba(r.color, 0.8 * (1 - r.t)); ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(cx, cy, 4 + r.t * (r.size || 22), 0, Math.PI * 2); ctx.stroke();
      }
      ctx.restore();
    }

    /* ---------- interaction */
    canvas.addEventListener('click', e => {
      const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      for (const h of cardHits) { const n = nodes.get(h.key); if (n && x >= n.x && x <= n.x + n.w && y >= n.y && y <= n.y + n.h) { opts.onPick && opts.onPick(h.id); return; } }
    });
    canvas.addEventListener('mousemove', e => {
      const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      canvas.style.cursor = cardHits.some(h => { const n = nodes.get(h.key); return n && x >= n.x && x <= n.x + n.w && y >= n.y && y <= n.y + n.h; }) ? 'pointer' : '';
    });

    resize();
    raf = requestAnimationFrame(frame);

    const ck = (sid, aid) => 'c:' + sid + '/' + aid;
    return {
      update(m) { model = m; layout(); },
      // a tool call: container → tool (→ file); the file flashes on arrival
      call(sid, aid, cat, path) {
        const c = pal.cat[cat] || pal.text3, edit = cat === 'edit';
        flash(ck(sid, aid), c, 0.5);
        const hops = [ck(sid, aid), 't:' + cat];
        if (path) hops.push('f:' + path);
        spawn(hops, c, { speed: path ? 1.5 : 1.8, size: edit ? 3.2 : 2.6, onHop: hop => {
          if (hop === 1) flash('t:' + cat, c, 0.9);
          if (hop === 2 && path) { flash('f:' + path, edit ? pal.accent : pal.primaryHi, 1.2); ripples.push({ key: 'f:' + path, t: 0, color: edit ? pal.accent : pal.primaryHi, size: edit ? 30 : 16 }); }
        } });
        if (!path) { const back = () => spawn(['t:' + cat, ck(sid, aid)], c, { speed: 2.2, size: 1.8 }); setTimeout(back, 520); }
      },
      error(sid, aid, cat) {
        spawn(['t:' + cat, ck(sid, aid)], pal.bad, { speed: 2, size: 3.2, onHop: () => {} });
        setTimeout(() => { flash(ck(sid, aid), pal.bad, 1.5); ripples.push({ key: ck(sid, aid), t: 0, color: pal.bad, size: 40 }); }, 550);
      },
      comm(sid, fromAid, toAid) {
        spawn([ck(sid, fromAid), ck(sid, toAid)], pal.accentHi, { speed: 1.1, size: 3, onHop: () => {} });
        setTimeout(() => flash(ck(sid, toAid), pal.accentHi, 1.2), 850);
      },
      prompt(sid) { flash('s:' + sid, pal.accentHi, 1); flash(ck(sid, 'main'), pal.accentHi, 1.3); ripples.push({ key: ck(sid, 'main'), t: 0, color: pal.accentHi, size: 46 }); },
      toYou(sid, aid) { flash(ck(sid, aid), pal.warn, 1.2); ripples.push({ key: ck(sid, aid), t: 0, color: pal.warn, size: 46 }); },
      destroy() { alive = false; cancelAnimationFrame(raf); ro.disconnect(); document.removeEventListener('nb:theme', onTheme); canvas.remove(); },
    };
  }
  global.createCluster = createCluster;
})(window);
