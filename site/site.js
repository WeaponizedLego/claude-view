/* Project page behaviour: scale the live dashboard to fit, keep the decorative kit widgets
   moving, and switch themes on the page and inside the demo together. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);

  // the dashboard is laid out at 1600 px wide and scaled down to the panel's width
  const stage = $('#stage'), frame = stage.querySelector('iframe');
  const BASE_W = 1600, BASE_H = 1180;
  function fit() {
    const s = Math.min(1, stage.clientWidth / BASE_W);
    frame.style.transform = `scale(${s})`;
    stage.style.height = Math.round(BASE_H * s) + 'px';
  }
  new ResizeObserver(fit).observe(stage);
  fit();

  // hero constellation: a call now and then, routed through claude
  const graph = Nebula.get('#heroGraph');
  const agents = ['acme-shop', 'orbit-api', 'pixel-notes', 'explore·a3f2', 'general·9c1e', 'reviewer·b7d0'];
  const tools = ['read', 'edit', 'bash', 'web', 'agents'];
  const pick = a => a[Math.floor(Math.random() * a.length)];
  setInterval(() => {
    if (!graph || document.hidden) return;
    const r = Math.random();
    if (r < 0.75) graph.pulse(pick(agents), pick(tools), pick(['ok', 'ok', 'accent']));
    else if (r < 0.93) graph.pulse(pick(agents), pick(agents), 'accent');
    else graph.pulse(pick(tools), pick(agents), 'bad');
  }, 420);

  // kit: a streaming chart and a feed (decorative values)
  let a = 40, b = 22;
  setInterval(() => {
    a = Math.max(5, a + (Math.random() - 0.5) * 14); b = Math.max(3, b + (Math.random() - 0.5) * 10);
    Nebula.push('#kitChart', [a, b]);
  }, 500);
  const verbs = [['Read', ''], ['Edit', 'is-warn'], ['Bash', ''], ['Grep', ''], ['Agent', 'is-ok'], ['Bash', 'is-bad']];
  const files = ['cart.ts', 'payment.ts', 'money.ts', 'server.go', 'dark.css', 'pnpm test'];
  setInterval(() => {
    const d = new Date(), [v, cls] = pick(verbs);
    const t = [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
    Nebula.push('#kitFeed', { cls, cells: [t, v + ' · ' + pick(files), { text: Math.round(20 + Math.random() * 400) + 'ms', cls: 'nb-r' }] });
  }, 900);

  // themes: this page, and the demo inside the iframe (same origin)
  const buttons = document.querySelectorAll('[data-theme]');
  buttons.forEach(btn => btn.addEventListener('click', () => {
    const t = btn.dataset.theme;
    Nebula.setTheme(t);
    try { frame.contentWindow.Nebula.setTheme(t); } catch { /* demo not loaded yet */ }
    buttons.forEach(x => x.setAttribute('aria-pressed', String(x === btn)));
  }));
})();
