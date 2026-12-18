/* Browser mode. Outside Electron there is no preload bridge and no ~/.claude to read, so this
   stands in for both: it runs the demo generator (lib/demo-gen.js) in the page, parses each
   line with the same parser the app uses (lib/parse.js), and hands the events to app.js through
   the same interface the preload script provides. Nothing leaves the page. */
(function () {
  'use strict';
  if (window.claudeView || !window.ClaudeDemo || !window.ClaudeParse) return;
  document.documentElement.classList.add('is-web');

  const ctxs = new Map();
  const keyOf = f => f.sessionId + '/' + (f.agentId || 'main');
  let backfilling = true, listener = null;
  const replay = [], pending = [];
  function emit(e) {
    if (backfilling) { e.replay = true; replay.push(e); } else pending.push(e);
  }

  ClaudeDemo.create({
    seed: 7,
    sink: {
      open(f) {
        if (ctxs.has(keyOf(f))) return;
        ctxs.set(keyOf(f), { sessionId: f.sessionId, agentId: f.agentId, project: f.project });
        emit({ k: 'session', s: f.sessionId, a: 'main', t: Date.now(), project: f.project });
      },
      line(f, obj) { for (const e of ClaudeParse.parseLine(obj, ctxs.get(keyOf(f)))) emit(e); },
      meta(f, m) { emit({ k: 'agent', s: f.sessionId, a: f.agentId, t: Date.now(), type: m.agentType || 'agent', desc: ClaudeParse.clip(m.description, 80) }); },
    },
  });
  backfilling = false;
  setInterval(() => { if (listener && pending.length) listener(pending.splice(0)); }, 60);

  window.claudeView = {
    web: true,
    hello: async () => ({ root: '', label: 'demo sessions, running in your browser', replay }),
    onEvents: fn => { listener = fn; },
    alwaysOnTop() {}, zoom() {}, onZoom() {},
  };
})();
