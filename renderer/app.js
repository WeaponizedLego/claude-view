/* claude-view renderer: turns the watcher's events into Nebula panels. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const api = window.claudeView;
  Nebula.init(document);

  /* ---------------------------------------------------------------- constants */
  const CATS = ['read', 'edit', 'bash', 'web', 'browser', 'agents', 'plan', 'mcp', 'other'];
  const HEAT_ROWS = ['other', 'mcp', 'plan', 'agents', 'browser', 'web', 'bash', 'edit', 'read'];   // bottom → top
  const SERIES = [
    { name: 'read', cats: ['read'], color: 'primary' },
    { name: 'edit', cats: ['edit'], color: 'accent' },
    { name: 'bash', cats: ['bash'], color: 'warn' },
    { name: 'web', cats: ['web', 'browser'], color: 'ok' },
    { name: 'agents', cats: ['agents'], color: 'accent-hi' },
    { name: 'other', cats: ['plan', 'mcp', 'other'], color: 'text-3' },
  ];
  const RESERVED = new Set(['claude', 'you', ...CATS]);
  const THEMES = ['violet', 'cyan', 'emerald', 'amber', 'crimson', 'graphite'];
  const LIVE_MS = 120e3;          // an agent counts as live this long after its last event…
  const LIVE_TOOL_MS = 15 * 60e3; // …or this long while a tool call is still open
  const ACT_WIN = 60e3;           // rolling window behind the per-minute numbers

  $('catLegend').replaceChildren(...SERIES.map(s => { const sp = document.createElement('span'); sp.style.setProperty('--nb-swatch', `var(--nb-${s.color})`); sp.textContent = s.name; return sp; }));

  /* ---------------------------------------------------------------- helpers */
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const hms = t => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
  const ago = t => { const s = Math.max(0, (Date.now() - t) / 1000); return s < 60 ? `${s | 0}s` : s < 3600 ? `${(s / 60) | 0}m` : s < 86400 ? `${(s / 3600) | 0}h` : `${(s / 86400) | 0}d`; };
  const dur = ms => ms < 1000 ? `${ms | 0}ms` : ms < 60e3 ? `${(ms / 1000).toFixed(ms < 10e3 ? 1 : 0)}s` : `${(ms / 60e3) | 0}m${pad(((ms % 60e3) / 1000) | 0)}s`;
  const compact = n => Nebula.format(n, 'compact');
  const clean = s => String(s || '').replace(/[|>*]/g, ' ').replace(/\s+/g, ' ').trim();
  const perfT = t => performance.now() - (Date.now() - t);       // wall clock → chart clock
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  function projectLabel(cwd, dir) {
    if (cwd) {
      const wt = cwd.match(/\/([^/]+)\/\.claude\/worktrees\/([^/]+)/);
      if (wt) return `${wt[1]}·${wt[2]}`;
      const parts = cwd.split('/').filter(Boolean);
      return parts[parts.length - 1] || cwd;
    }
    return String(dir || '?').replace(/^-Users-[^-]+-+/, '').replace(/^_?code-/, '').replace(/^personal-/, '') || dir;
  }

  /* ---------------------------------------------------------------- state */
  const S = {
    sessions: new Map(),
    toolLog: [],      // { t, cat, name }
    tokLog: [],       // { t, out }
    thinkLog: [],     // { t, ms }
    durations: new Map(),  // tool name → [ms, count]
    pending: new Map(),    // tool_use id → { t, sid, aid, name, cat }
    totals: { tools: 0, errors: 0, tokens: 0, turns: 0 },
    files: new Map(),      // path → { path, sid, last, reads, edits }
    links: [],             // recent calls { from: 'sid/aid', cat, path, t } for the cluster's standing lines
    focus: null, pinned: false,
  };

  function sess(sid, dir) {
    let s = S.sessions.get(sid);
    if (!s) {
      s = { id: sid, dir: dir || '', cwd: '', branch: '', title: '', strongTitle: false, model: '', ctx: 0, last: 0, tools: 0, out: 0,
        agents: new Map(), spawns: new Map(), tasks: [], intro: '', lines: [], tasksVer: 0 };
      s.agents.set('main', { id: 'main', sid, main: true, state: 'idle', last: 0, tools: 0, tool: null });
      S.sessions.set(sid, s);
    }
    if (dir && !s.dir) s.dir = dir;
    return s;
  }
  function agent(s, aid) {
    let a = s.agents.get(aid);
    if (!a) { a = { id: aid, sid: s.id, main: false, type: 'agent', desc: '', state: 'idle', last: 0, tools: 0, tool: null, done: false, lastSay: '' }; s.agents.set(aid, a); }
    return a;
  }
  const sessName = s => s.title || projectLabel(s.cwd, s.dir);
  const subLabel = a => `${clean(a.type).toLowerCase().replace(/^general-purpose$/, 'general').replace(/^claude$/, 'agent')}·${a.id.slice(0, 4)}`;
  const isLive = a => !a.done && a.state !== 'wait' && a.state !== 'idle' && Date.now() - a.last < (a.state === 'tool' ? LIVE_TOOL_MS : LIVE_MS);
  function agentName(s, a) { return a.main ? projectLabel(s.cwd, s.dir) : subLabel(a); }

  function addLine(s, cls, text) {
    s.lines.push({ cls, text });
    if (s.lines.length > 30) s.lines.shift();
    s.linesVer = (s.linesVer || 0) + 1;
  }

  /* ---------------------------------------------------------------- graph */
  let graph = { handle: null, api: null, sig: '', keys: new Map(), builtAt: 0, timer: 0 };
  const sessKey = s => graph.keys.get(s.id) || null;
  const agentKey = (s, a) => (a.main ? sessKey(s) : graph.keys.get(s.id + '/' + a.id)) || null;

  function graphMembers() {
    const now = Date.now();
    let list = [...S.sessions.values()].filter(s => s.last && now - s.last < 20 * 60e3).sort((a, b) => b.last - a.last).slice(0, 6);
    if (!list.length) list = [...S.sessions.values()].filter(s => s.last).sort((a, b) => b.last - a.last).slice(0, 3);
    if (S.focus && !list.includes(S.sessions.get(S.focus)) && S.sessions.get(S.focus)) list.push(S.sessions.get(S.focus));
    return list.map(s => ({
      s, subs: [...s.agents.values()].filter(a => !a.main && a.last && (isLive(a) || now - a.last < 10 * 60e3)).sort((a, b) => b.last - a.last).slice(0, 6),
    }));
  }

  function syncGraph(force) {
    if (view !== 'galaxy') return;
    const members = graphMembers();
    const keys = new Map(), used = new Set(RESERVED);
    const uniq = base => { let k = clean(base).toLowerCase() || 'session', n = 2; const b = k; while (used.has(k)) k = `${b}·${n++}`; used.add(k); return k; };
    const nodes = ['you*'], edges = ['claude>you'];
    for (const c of CATS) { nodes.push(c + '*'); edges.push('claude>' + c); }
    for (const { s, subs } of members) {
      const sk = uniq(projectLabel(s.cwd, s.dir));
      keys.set(s.id, sk); nodes.push(sk); edges.push('claude>' + sk);
      for (const a of subs) { const ak = uniq(subLabel(a)); keys.set(s.id + '/' + a.id, ak); nodes.push(ak); edges.push(sk + '>' + ak); }
    }
    const sig = edges.join('|');
    if (!force && sig === graph.sig) return;
    if (!force && Date.now() - graph.builtAt < 2500) {
      if (!graph.timer) graph.timer = setTimeout(() => { graph.timer = 0; syncGraph(); }, 2600 - (Date.now() - graph.builtAt));
      return;
    }

    const host = $('galaxyHost');
    const wrap = el('div', 'topo-wrap');
    const g = el('div', 'nb-graph');
    g.setAttribute('data-nb-graph', '');
    g.setAttribute('data-nb-hub', 'claude');
    g.setAttribute('data-nb-seed', '11');
    g.setAttribute('data-nb-spin', '0.035');
    g.setAttribute('data-nb-nodes', nodes.join('|'));
    g.setAttribute('data-nb-edges', edges.join('|'));
    g.style.setProperty('--nb-graph-min', '430px');
    wrap.appendChild(g);
    if (graph.handle) graph.handle.destroy();
    host.replaceChildren(wrap);
    graph.handle = Nebula.init(wrap);
    graph.api = Nebula.get(g);
    graph.sig = sig; graph.keys = keys; graph.builtAt = Date.now();
    const live = members.reduce((n, m) => n + m.subs.length, 0);
    $('swarmFoot').textContent = `claude in the middle · ${members.length} session${members.length === 1 ? '' : 's'} · ${live} subagent${live === 1 ? '' : 's'} · tools around the edge`;
    focusedKey = '';
    focusGraph();
  }

  // a and b are agents or fixed node keys ('you', 'claude', a tool category). Keys are resolved
  // when the pulse fires, so one aimed at an agent that is not drawn yet waits for the rebuild.
  function pulseAgents(s, a, b, kind, path) {
    toCluster(s, a, b, kind, path);
    if (view !== 'galaxy') return;
    const go = () => {
      const ka = typeof a === 'string' ? a : agentKey(s, a), kb = typeof b === 'string' ? b : agentKey(s, b);
      if (!ka || !kb || !graph.api) return false;
      graph.api.pulse(ka, kb, kind);       // routed through the graph's edges
      return true;
    };
    if (!go()) { syncGraph(); setTimeout(go, 3200); }
  }
  let focusedKey = '';
  function focusGraph() {
    if (view !== 'galaxy' || !graph.api || !S.focus) return;
    const s = S.sessions.get(S.focus); if (!s) return;
    let best = s.agents.get('main');
    for (const a of s.agents.values()) if (isLive(a) && a.last > best.last) best = a;
    const k = agentKey(s, best) || sessKey(s);
    if (k && k !== focusedKey) { focusedKey = k; graph.api.focus(k); }
  }

  /* ---------------------------------------------------------------- follow
     Auto-follow moves to another session only once the current one has been quiet for a
     while, so two busy sessions don't make every panel flick back and forth. */
  const FOLLOW_QUIET_MS = 20e3;
  function follow(s) {
    if (S.pinned || S.focus === s.id) return;
    const cur = S.focus && S.sessions.get(S.focus);
    if (!cur || Date.now() - cur.last > FOLLOW_QUIET_MS) S.focus = s.id;
  }

  /* ---------------------------------------------------------------- cluster view */
  let view = localStorage.getItem('cv-view') === 'galaxy' ? 'galaxy' : 'cluster';
  const cluster = createCluster($('clusterHost'), { onPick: id => pickSession(id) });

  function chipState(a) {
    if (isLive(a)) return a.state === 'tool' ? 'work' : 'think';
    if (a.main && a.state === 'wait') return 'wait';
    return a.done ? 'done' : 'idle';
  }
  function chipDetail(a, st) {
    if (st === 'work' && a.tool) return a.tool.name + (a.tool.detail ? ' · ' + a.tool.detail : '');
    if (st === 'think') return a.state === 'say' ? 'writing…' : 'thinking…';
    if (st === 'wait') return 'waiting for you';
    if (st === 'done') return 'done · ' + (a.desc || 'finished');
    return a.desc || (a.last ? 'idle · ' + ago(a.last) : 'idle');
  }
  function relPath(p, s) {
    const cwd = s && s.cwd;
    if (cwd && p.startsWith(cwd + '/')) return projectLabel(cwd, s.dir) + '/' + p.slice(cwd.length + 1);
    return p.replace(/^\/Users\/[^/]+/, '~');
  }
  function clusterModel() {
    const now = Date.now();
    let list = [...S.sessions.values()].filter(s => s.last && (now - s.last < 20 * 60e3 || s.id === S.focus));
    if (!list.length) list = [...S.sessions.values()].filter(s => s.last);
    list = list.sort((a, b) => b.last - a.last).slice(0, 8).sort((a, b) => a.born - b.born);   // stable: oldest first
    const sessions = list.map((s, i) => {
      // running subagents, plus finished ones for a few minutes so you see them wind down
      const subs = [...s.agents.values()].filter(a => !a.main && a.last && (isLive(a) || now - a.last < 3 * 60e3)).sort((a, b) => a.born - b.born).slice(-11);
      const agents = [s.agents.get('main'), ...subs].map(a => {
        const st = chipState(a);
        return { id: a.id, main: a.main, label: a.main ? 'main · ' + (s.model || 'claude').replace(/^claude-/, '') : subLabel(a), state: st, detail: chipDetail(a, st) };
      });
      const lab = projectLabel(s.cwd, s.dir);
      return { id: s.id, label: lab, short: lab.replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase() || 'S', title: s.title, focused: s.id === S.focus, agents };
    });
    const files = [...S.files.values()].filter(f => now - f.last < 30 * 60e3).map(f => {
      const r = relPath(f.path, S.sessions.get(f.sid)), cut = r.lastIndexOf('/');
      return { path: f.path, dir: cut > 0 ? r.slice(0, cut) : '.', name: r.slice(cut + 1), last: f.last, reads: f.reads, edits: f.edits };
    });
    const seen = new Map();
    for (const l of S.links) if (now - l.t < 10 * 60e3) seen.set(l.from + '|' + l.cat + '|' + (l.path || ''), l);
    const links = [...seen.values()].slice(-160);
    return { sessions, files, links };
  }
  function clusterUpdate() {
    if (view !== 'cluster') return;
    const m = clusterModel();
    cluster.update(m);
    const n = m.sessions.reduce((k, s) => k + s.agents.length, 0);
    $('swarmFoot').textContent = `${m.sessions.length} session${m.sessions.length === 1 ? '' : 's'} · ${n} container${n === 1 ? '' : 's'} · ${m.files.length} file${m.files.length === 1 ? '' : 's'} touched in the last 30 min · click a session to pin it`;
  }
  // translate a pulse between agents / tools / you into the cluster's animations
  function toCluster(s, a, b, kind, path) {
    if (view !== 'cluster') return;
    const isAgent = x => x && typeof x === 'object';
    clusterUpdate();          // make sure a brand-new container is laid out before something flies to it
    if (isAgent(a) && typeof b === 'string' && CATS.includes(b)) cluster.call(s.id, a.id, b, path);
    else if (typeof a === 'string' && CATS.includes(a) && isAgent(b)) cluster.error(s.id, b.id, a);
    else if (isAgent(a) && isAgent(b)) cluster.comm(s.id, a.id, b.id);
    else if ((a === 'you' || a === 'claude') && isAgent(b)) cluster.prompt(s.id);
    else if (isAgent(a) && b === 'you') cluster.toYou(s.id, a.id);
  }
  function setView(v) {
    view = v; localStorage.setItem('cv-view', v);
    $('clusterHost').hidden = v !== 'cluster'; $('galaxyHost').hidden = v !== 'galaxy';
    document.querySelectorAll('[data-view]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === v)));
    $('swarmLegend').hidden = v !== 'cluster'; $('galaxyLegend').hidden = v !== 'galaxy';
    if (v === 'galaxy') syncGraph(true); else clusterUpdate();
  }
  document.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => setView(b.dataset.view)));

  /* ---------------------------------------------------------------- feeds */
  function toolRow(s, a, e) {
    Nebula.push('#toolFeed', { cells: [hms(e.t), { text: agentName(s, a), cls: a.main ? '' : 'c-agents' }, { text: e.name, cls: 'c-' + e.cat }, e.detail || ''] });
  }
  function commRow(t, from, to, text, cls) {
    Nebula.push('#commFeed', { cls: cls || '', cells: [hms(t), `${from} → ${to}`, text || ''] });
  }

  /* ---------------------------------------------------------------- events */
  const ACTIVE_KINDS = new Set(['usage', 'think', 'say', 'tool', 'tool_end', 'turn_end', 'prompt', 'spawn', 'comm', 'agent_prompt', 'tasks', 'tasks_step']);

  function handle(e, live) {
    const s = sess(e.s, e.project);
    const a = agent(s, e.a);
    if (ACTIVE_KINDS.has(e.k)) {
      if (e.t > a.last) a.last = e.t;
      if (e.t > s.last) s.last = e.t;
      if (!a.born || e.t < a.born) a.born = e.t;
      if (!s.born || e.t < s.born) s.born = e.t;
      if (live && e.k !== 'tool_end') follow(s);
      if (e.a !== 'main' && e.k !== 'turn_end' && e.k !== 'agent_prompt') a.done = false;
    }
    switch (e.k) {
      case 'meta': if (e.a === 'main' || !s.cwd) { s.cwd = e.cwd; s.branch = e.branch || s.branch; } break;
      case 'title': if (!e.weak || !s.strongTitle) { s.title = e.title; if (!e.weak) s.strongTitle = true; } break;
      case 'usage':
        if (e.model && a.main) s.model = e.model;
        if (a.main) s.ctx = e.ctx; else a.ctx = e.ctx;
        s.out += e.out; S.totals.tokens += e.out;
        S.tokLog.push({ t: e.t, out: e.out });
        break;
      case 'think': a.state = 'think'; S.thinkLog.push({ t: e.t, ms: e.ms }); break;
      case 'say':
        a.state = 'say'; a.lastSay = e.text;
        if (a.main) addLine(s, 'is-say', e.text);
        break;
      case 'tool': {
        a.state = 'tool'; a.tool = { id: e.id, name: e.name, detail: e.detail, cat: e.cat, t: e.t };
        a.tools++; s.tools++; S.totals.tools++;
        S.toolLog.push({ t: e.t, cat: e.cat, name: e.name });
        S.pending.set(e.id, { t: e.t, sid: s.id, aid: a.id, name: e.name, cat: e.cat });
        addLine(s, 'is-tool', (a.main ? '' : subLabel(a) + ' · ') + e.name + (e.detail ? ' · ' + e.detail : ''));
        S.links.push({ from: s.id + '/' + a.id, cat: e.cat, path: e.path, t: e.t });
        if (e.path) {
          let f = S.files.get(e.path);
          if (!f) { f = { path: e.path, sid: s.id, last: 0, reads: 0, edits: 0 }; S.files.set(e.path, f); }
          f.last = Math.max(f.last, e.t); f.sid = s.id;
          if (e.cat === 'edit') f.edits++; else f.reads++;
        }
        if (live) { pulseAgents(s, a, e.cat, e.cat === 'edit' || e.cat === 'agents' ? 'accent' : 'ok', e.path); toolRow(s, a, e); }
        else S.replayTools.push([s, a, e]);
        break;
      }
      case 'tool_end': {
        const p = S.pending.get(e.id);
        if (p) {
          S.pending.delete(e.id);
          const d = S.durations.get(p.name) || [0, 0]; d[0] += Math.max(0, e.t - p.t); d[1]++; S.durations.set(p.name, d);
        }
        if (a.tool && a.tool.id === e.id) { a.state = 'think'; a.tool = null; }
        if (e.err) {
          S.totals.errors++;
          if (live && p) {
            pulseAgents(s, p.cat, a, 'bad');
            Nebula.push('#toolFeed', { cls: 'is-bad', cells: [hms(e.t), agentName(s, a), p.name, 'returned an error'] });
          }
        }
        break;
      }
      case 'turn_end':
        S.totals.turns++;
        if (a.main) { a.state = 'wait'; a.tool = null; }
        else {
          a.state = 'done'; a.done = true; a.tool = null;
          if (live) { commRow(e.t, subLabel(a), projectLabel(s.cwd, s.dir), a.lastSay ? 'report · ' + a.lastSay : 'finished', 'is-comm-agent'); pulseAgents(s, a, s.agents.get('main'), 'accent'); }
          else S.replayComms.push([e.t, subLabel(a), projectLabel(s.cwd, s.dir), a.lastSay ? 'report · ' + a.lastSay : 'finished', 'is-comm-agent']);
        }
        break;
      case 'prompt':
        a.state = 'think';
        addLine(s, 'is-prompt', '› ' + e.text);
        if (live) { commRow(e.t, 'you', projectLabel(s.cwd, s.dir), e.text, 'is-ok'); pulseAgents(s, 'you', a, 'accent'); }
        else S.replayComms.push([e.t, 'you', projectLabel(s.cwd, s.dir), e.text, 'is-ok']);
        break;
      case 'spawn': {
        s.spawns.set(e.toolId, { type: e.type, desc: e.desc });
        const row = [e.t, projectLabel(s.cwd, s.dir), `new ${clean(e.type).toLowerCase()}`, e.desc + (e.bg ? ' (background)' : ''), 'is-comm-agent'];
        if (live) { commRow(...row); graph.api && graph.api.flare(sessKey(s) || 'claude'); } else S.replayComms.push(row);
        break;
      }
      case 'agent': {
        a.type = e.type || a.type; a.desc = e.desc || a.desc;
        if (e.done && !isLive(a)) { a.done = true; if (a.state !== 'done') a.state = 'done'; }
        break;
      }
      case 'agent_link': {
        const sub = agent(s, e.agent), sp = s.spawns.get(e.toolId);
        if (sp) { if (sub.type === 'agent') sub.type = sp.type; sub.desc = sub.desc || sp.desc; }
        if (e.done) { sub.done = true; sub.state = 'done'; }
        break;
      }
      case 'agent_prompt': {
        a.brief = e.text; a.state = 'think';
        const row = [e.t, projectLabel(s.cwd, s.dir), subLabel(a), 'brief · ' + e.text, 'is-comm-agent'];
        if (live) { commRow(...row); pulseAgents(s, s.agents.get('main'), a, 'accent'); } else S.replayComms.push(row);
        break;
      }
      case 'comm': {
        const me = agentName(s, a);
        let to = '', path = null;
        if (e.kind === 'send') {
          const target = [...s.agents.values()].find(x => x.id === e.to || (e.to && e.to.includes(x.id)));
          to = target ? agentName(s, target) : clean(e.to).slice(0, 18) || 'agent';
          if (target) path = [a, target];
        } else if (e.kind === 'handback') { to = projectLabel(s.cwd, s.dir); path = [a, s.agents.get('main')]; }
        else if (e.kind === 'notify') { to = me; path = ['claude', a]; }
        else if (e.kind === 'ask' || e.kind === 'wrap') { to = 'you'; path = [a, 'you']; }
        else if (e.kind === 'to-agent') { to = me; path = [s.agents.get('main'), a]; }
        const from = e.kind === 'notify' ? 'system' : e.kind === 'to-agent' ? projectLabel(s.cwd, s.dir) : me;
        const cls = e.kind === 'ask' ? 'is-warn' : e.kind === 'wrap' ? '' : 'is-comm-agent';
        const label = { ask: 'asks · ', wrap: 'recap · ', handback: 'handback · ', send: '', notify: '', 'to-agent': '' }[e.kind] || '';
        if (live) { commRow(e.t, from, to, label + e.text, cls); if (path) pulseAgents(s, path[0], path[1], 'accent'); }
        else S.replayComms.push([e.t, from, to, label + e.text, cls]);
        if (a.main && e.kind !== 'notify') addLine(s, 'is-sys', label + e.text);
        break;
      }
      case 'sys':
        addLine(s, 'is-sys', e.text);
        if (live) commRow(e.t, 'system', projectLabel(s.cwd, s.dir), e.text, e.err ? 'is-bad' : 'is-warn');
        break;
      case 'tasks': s.tasks = e.items.map(x => Object.assign({}, x)); if (e.intro) s.intro = e.intro; s.tasksVer++; break;
      case 'tasks_step': {
        const T = s.tasks;
        if (e.advance) {
          const i = T.findIndex(x => x.status === 'in_progress');
          if (i >= 0) T[i].status = 'completed';
          const n = T.findIndex(x => x.status === 'pending');
          if (n >= 0) T[n].status = 'in_progress';
        }
        (e.done || []).forEach(n => { if (T[n - 1]) T[n - 1].status = 'completed'; });
        if (e.start && T[e.start - 1]) { T.forEach(x => { if (x.status === 'in_progress') x.status = 'pending'; }); T[e.start - 1].status = 'in_progress'; }
        s.tasksVer++;
        break;
      }
      case 'task_add': s.tasks.push({ id: String(s.tasks.length + 1), text: e.text, status: 'pending' }); s.tasksVer++; break;
      case 'task_upd': {
        const t = s.tasks.find(x => x.id === e.taskId);
        if (t) { if (e.status === 'deleted') s.tasks.splice(s.tasks.indexOf(t), 1); else if (e.status) t.status = e.status; s.tasksVer++; }
        break;
      }
    }
  }

  function ingest(batch, live) {
    for (const e of batch) handle(e, live);
    if (live) syncGraph();
  }

  /* ---------------------------------------------------------------- rollups */
  function countSince(log, from, to, fn) { let n = 0; for (let i = log.length - 1; i >= 0; i--) { const x = log[i]; if (x.t <= from) break; if (x.t <= to) n += fn ? fn(x) : 1; } return n; }
  function prune() {
    const cut = Date.now() - 32 * 60e3;
    for (const log of [S.toolLog, S.tokLog, S.thinkLog]) { let i = 0; while (i < log.length && log[i].t < cut) i++; if (i) log.splice(0, i); }
    for (const [id, p] of S.pending) if (Date.now() - p.t > 30 * 60e3) S.pending.delete(id);
    { let i = 0; const lc = Date.now() - 10 * 60e3; while (i < S.links.length && S.links[i].t < lc) i++; if (i) S.links.splice(0, i); }
    for (const [p, f] of S.files) if (f.last < cut) S.files.delete(p);
  }
  const seriesAt = T => SERIES.map(sr => countSince(S.toolLog, T - ACT_WIN, T, x => sr.cats.includes(x.cat) ? 1 : 0));
  const heatAt = T => HEAT_ROWS.map(c => countSince(S.toolLog, T - 30e3, T, x => x.cat === c ? 1 : 0));
  function liveCountAt(T) {
    let n = 0;
    for (const s of S.sessions.values()) for (const a of s.agents.values()) if (a.last && T - a.last < 90e3 && a.last <= T) n++;
    return n;
  }

  function backfillCharts() {
    const now = Date.now();
    S.toolLog.sort((a, b) => a.t - b.t); S.tokLog.sort((a, b) => a.t - b.t); S.thinkLog.sort((a, b) => a.t - b.t);
    for (let T = now - 900e3; T <= now; T += 5e3) Nebula.push('#activity', seriesAt(T), perfT(T));
    for (let T = now - 120e3; T <= now; T += 2e3) {
      Nebula.push('#callsSpark', countSince(S.toolLog, T - ACT_WIN, T), perfT(T));
      Nebula.push('#tokSpark', countSince(S.tokLog, T - ACT_WIN, T, x => x.out), perfT(T));
      Nebula.push('#liveSpark', liveCountAt(T), perfT(T));
    }
    for (let T = now - 59 * 30e3; T <= now; T += 30e3) Nebula.push('#heat', heatAt(T));
  }

  /* ---------------------------------------------------------------- panels */
  let prevCalls = null;
  function renderKpis() {
    const now = Date.now();
    const calls = countSince(S.toolLog, now - ACT_WIN, now);
    const toks = countSince(S.tokLog, now - ACT_WIN, now, x => x.out);
    const think = countSince(S.thinkLog, now - ACT_WIN, now, x => x.ms) / 1000;
    Nebula.set('#calls', calls); Nebula.set('#tokens', toks);
    Nebula.set('#callsTotal', S.totals.tools); Nebula.set('#errTotal', S.totals.errors);
    Nebula.set('#tokTotal', S.totals.tokens); Nebula.set('#turnTotal', S.totals.turns);
    $('thinkMeta').textContent = `thinking ${think.toFixed(0)} s/min`;
    const prev5 = countSince(S.toolLog, now - 6 * 60e3, now - ACT_WIN) / 5;
    const d = prev5 ? (calls - prev5) / prev5 * 100 : 0;
    $('callsDelta').textContent = prev5 || calls ? `${d >= 0 ? '▲' : '▼'} ${Math.abs(d).toFixed(0)}% vs 5m` : '–';
    $('callsDelta').className = 'nb-delta' + (Math.abs(d) < 15 ? '' : d > 0 ? ' is-good' : ' is-bad');

    let liveN = 0, subsLive = 0, sessLive = 0;
    for (const s of S.sessions.values()) {
      let any = false;
      for (const a of s.agents.values()) if (isLive(a)) { liveN++; any = true; if (!a.main) subsLive++; }
      if (any) sessLive++;
    }
    Nebula.set('#live', liveN); Nebula.set('#sessCount', sessLive); Nebula.set('#subCount', subsLive);
    $('agentsMeta').textContent = `${S.sessions.size} sessions watched`;
    Nebula.push('#callsSpark', calls); Nebula.push('#tokSpark', toks); Nebula.push('#liveSpark', liveN);
    $('p-swarm').classList.toggle('is-busy', liveN > 0);

    const tag = $('liveTag');
    let newest = 0;
    for (const s of S.sessions.values()) if (s.last > newest) newest = s.last;
    const recently = now - newest < 90e3;
    tag.classList.toggle('is-live', recently); tag.classList.toggle('is-idle', !recently);
    $('liveText').textContent = recently ? 'LIVE' : 'QUIET';
    prevCalls = calls;
  }

  const CONTEXT_WINDOW = 1e6;   // every session runs with the 1M-token window

  let lastLinesVer = -1, lastLinesSid = null, typing = null;
  function renderNow() {
    const s = S.focus && S.sessions.get(S.focus);
    if (!s) return;
    const main = s.agents.get('main');
    $('nowProject').textContent = [projectLabel(s.cwd, s.dir), s.branch].filter(Boolean).join(' · ');
    $('nowTitle').textContent = s.title || 'untitled session';
    $('nowMeta').textContent = S.pinned ? 'pinned' : 'following';
    // the busiest agent in this session decides the headline
    let lead = main;
    for (const a of s.agents.values()) if (isLive(a) && (!isLive(lead) || a.last > lead.last)) lead = a;
    const live = isLive(lead);
    let verb = 'idle', det = '', dot = 'is-idle', since = lead.last;
    if (live && lead.state === 'tool' && lead.tool) { verb = lead.tool.name; det = lead.tool.detail || lead.tool.cat; dot = 'is-work'; since = lead.tool.t; }
    else if (live && lead.state === 'think') { verb = 'thinking'; det = lead.main ? 'reasoning about the next step' : lead.desc || 'subagent'; dot = 'is-think'; }
    else if (live && lead.state === 'say') { verb = 'writing'; det = lead.lastSay; dot = 'is-think'; }
    else if (main.state === 'wait') { verb = 'your turn'; det = 'Claude finished and is waiting for you'; dot = 'is-wait'; }
    if (!lead.main && live) det = subLabel(lead) + ' · ' + det;
    $('nowVerb').textContent = verb; $('nowDetail').textContent = det || ' ';
    $('nowDot').className = 'nb-dot ' + dot;
    $('nowTimer').textContent = since ? (dot === 'is-work' ? dur(Date.now() - since) : ago(since) + ' ago') : '';
    $('p-now').classList.toggle('nb-scan', dot === 'is-work');

    // subagents
    const subs = [...s.agents.values()].filter(a => !a.main && a.last).sort((a, b) => (isLive(b) - isLive(a)) || b.last - a.last).slice(0, 4);
    const ul = $('subs');
    ul.replaceChildren(...subs.map(a => {
      const li = el('li', isLive(a) ? (a === lead ? 'is-selected' : '') : 'is-done');
      li.appendChild(el('span', '', subLabel(a)));
      li.appendChild(el('span', '', isLive(a) ? (a.state === 'tool' && a.tool ? a.tool.name + ' · ' + (a.tool.detail || '') : a.desc || a.state) : (a.done ? 'done · ' : 'idle · ') + (a.desc || '')));
      return li;
    }));

    // transcript tail, with the newest line typed out
    if (s.linesVer !== lastLinesVer || s.id !== lastLinesSid) {
      const fresh = s.id === lastLinesSid;
      lastLinesVer = s.linesVer; lastLinesSid = s.id;
      const term = $('term');
      const lines = s.lines.slice(-7);
      term.replaceChildren(...lines.map((l, i) => {
        const d = el('div', 'nb-term-line ' + l.cls, l.text);
        if (i === lines.length - 1 && fresh && l.cls !== 'is-tool') { typing = { node: d, text: l.text, i: 0 }; d.textContent = ''; }
        return d;
      }));
    }

    // context gauge
    const ctx = s.ctx || 0, max = CONTEXT_WINDOW;
    Nebula.set('#ctxRing', Math.min(1, ctx / max)); Nebula.set('#ctxPct', Math.min(100, ctx / max * 100)); Nebula.set('#ctxTok', ctx);
    const ring = $('ctxRing'); ring.classList.toggle('is-bad', ctx / max > .85); ring.classList.toggle('is-warn', ctx / max > .6 && ctx / max <= .85);
    $('model').textContent = s.model || '–';
    $('ctxMeta').textContent = `of ${compact(max)}`;

    focusGraph();
  }
  // typewriter for the newest transcript line
  (function type() {
    if (typing) {
      typing.i = Math.min(typing.text.length, typing.i + 3);
      typing.node.textContent = typing.text.slice(0, typing.i);
      if (typing.i >= typing.text.length) typing = null;
    }
    requestAnimationFrame(type);
  })();

  let tasksKey = '';
  function renderTasks() {
    const s = S.focus && S.sessions.get(S.focus);
    const key = s ? s.id + ':' + s.tasksVer : '';
    if (key === tasksKey) return;
    tasksKey = key;
    const T = s ? s.tasks : [];
    const done = T.filter(x => x.status === 'completed').length;
    $('taskIntro').textContent = T.length ? (s.intro || sessName(s)) : 'no task list in this session yet';
    $('taskCount').textContent = T.length ? `${done} / ${T.length}` : '';
    $('taskMeta').textContent = s ? projectLabel(s.cwd, s.dir) : '–';
    Nebula.set('#taskBar', T.length ? done / T.length : 0);
    $('tasks').replaceChildren(...T.map(x => el('li', x.status === 'completed' ? 'is-done' : x.status === 'in_progress' ? 'is-selected' : '', x.text)));
  }

  // toolbox: top tools in the last 30 min
  const rankRows = [];
  for (let i = 0; i < 7; i++) {
    const li = el('li'); const nm = el('span', 'nb-rank-name', '–'); const val = el('span', 'nb-rank-value', ''); const bar = el('div', 'nb-bar');
    li.append(nm, val, bar); li.style.visibility = 'hidden'; $('rank').appendChild(li);
    rankRows.push({ li, nm, val, bar });
  }
  function renderRank() {
    const counts = new Map(), cats = new Map();
    for (const x of S.toolLog) { counts.set(x.name, (counts.get(x.name) || 0) + 1); cats.set(x.name, x.cat); }
    const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, rankRows.length);
    const max = top.length ? top[0][1] : 1;
    rankRows.forEach((r, i) => {
      const t = top[i];
      r.li.style.visibility = t ? '' : 'hidden';
      if (!t) return;
      const d = S.durations.get(t[0]);
      r.nm.textContent = t[0]; r.nm.className = 'nb-rank-name c-' + cats.get(t[0]);
      r.val.textContent = `${t[1]}×` + (d && d[1] ? ` · ${dur(d[0] / d[1])}` : '');
      Nebula.set(r.bar, t[1] / max);
    });
  }

  function agentState(a) {
    if (isLive(a)) return a.state === 'tool' ? 'is-work' : 'is-think';
    return a.state === 'wait' ? 'is-wait' : 'is-idle';
  }
  function renderSessions() {
    const list = [...S.sessions.values()].filter(s => s.last).sort((a, b) => b.last - a.last).slice(0, 9);
    const tb = $('sessions').tBodies[0];
    tb.replaceChildren(...list.map(s => {
      const main = s.agents.get('main');
      const subs = [...s.agents.values()].filter(a => !a.main);
      const liveSubs = subs.filter(isLive).length;
      let st = agentState(main);
      if (liveSubs && st !== 'is-work') st = 'is-work';
      const tr = el('tr', (s.id === S.focus ? 'is-selected' : '') + (s.id === S.focus && S.pinned ? ' is-pinned' : ''));
      const td0 = el('td');
      td0.append(el('span', 'nb-dot ' + st), el('span', 's-title', s.title || projectLabel(s.cwd, s.dir)));
      if (s.title) td0.append(el('span', 's-proj', projectLabel(s.cwd, s.dir)));
      const label = { 'is-work': liveSubs ? `working · ${liveSubs} sub` : main.tool ? main.tool.name : 'working', 'is-think': 'thinking', 'is-wait': 'your turn', 'is-idle': 'idle' }[st];
      tr.append(td0, el('td', '', label), el('td', 'nb-r', subs.length ? `${liveSubs}/${subs.length}` : '–'), el('td', 'nb-r', String(s.tools)),
        el('td', 'nb-r', compact(s.out)), el('td', 'nb-r', s.ctx ? compact(s.ctx) : '–'), el('td', 'nb-r', ago(s.last)));
      tr.addEventListener('click', () => pickSession(s.id));
      return tr;
    }));
  }

  function renderAll() { renderNow(); renderTasks(); renderSessions(); renderRank(); clusterUpdate(); }

  function pickSession(id) {
    if (S.pinned && S.focus === id) { S.pinned = false; } else { S.focus = id; S.pinned = true; }
    $('followBtn').setAttribute('aria-pressed', String(!S.pinned));
    syncGraph(); renderAll();
  }

  /* ---------------------------------------------------------------- controls */
  $('followBtn').addEventListener('click', e => {
    S.pinned = false;   // the button always returns to follow mode
    e.currentTarget.setAttribute('aria-pressed', 'true');
    const best = [...S.sessions.values()].sort((a, b) => b.last - a.last)[0];
    if (best) S.focus = best.id;
    renderAll();
  });
  let themeI = 0;
  $('themeBtn').addEventListener('click', e => {
    themeI = (themeI + 1) % THEMES.length;
    Nebula.setTheme(THEMES[themeI]);
    e.currentTarget.textContent = 'theme · ' + THEMES[themeI];
    localStorage.setItem('cv-theme', THEMES[themeI]);
  });
  const savedTheme = localStorage.getItem('cv-theme');
  if (savedTheme && THEMES.includes(savedTheme)) { themeI = THEMES.indexOf(savedTheme); Nebula.setTheme(savedTheme); $('themeBtn').textContent = 'theme · ' + savedTheme; }
  const showZoom = z => { $('zoomReset').textContent = Math.round(z * 100) + '%'; };
  $('zoomIn').addEventListener('click', () => api && api.zoom(0.1));
  $('zoomOut').addEventListener('click', () => api && api.zoom(-0.1));
  $('zoomReset').addEventListener('click', () => api && api.zoom(0));
  if (api && api.onZoom) api.onZoom(showZoom);
  $('topBtn').addEventListener('click', e => {
    const on = e.currentTarget.getAttribute('aria-pressed') !== 'true';
    e.currentTarget.setAttribute('aria-pressed', String(on));
    api && api.alwaysOnTop(on);
  });

  /* ---------------------------------------------------------------- boot */
  async function boot() {
    if (!api) { $('liveText').textContent = 'NO BRIDGE'; return; }
    const early = [];
    let ready = false;
    api.onEvents(batch => { if (ready) ingest(batch, true); else early.push(batch); });
    const hello = await api.hello();
    if (hello.zoom) showZoom(hello.zoom);
    $('watching').textContent = `watching ${hello.label || hello.root.replace(/^\/Users\/[^/]+/, '~')}`;
    if (hello.theme && THEMES.includes(hello.theme)) { themeI = THEMES.indexOf(hello.theme); Nebula.setTheme(hello.theme); $('themeBtn').textContent = 'theme · ' + hello.theme; }
    setView(view);
    S.replayTools = []; S.replayComms = [];
    hello.replay.sort((a, b) => a.t - b.t);
    ingest(hello.replay, false);
    // seed the streams with the most recent history
    S.replayTools.slice(-24).forEach(([s, a, e]) => toolRow(s, a, e));
    S.replayComms.slice(-14).forEach(r => commRow(...r));
    S.replayTools = S.replayComms = null;
    const best = [...S.sessions.values()].sort((a, b) => b.last - a.last)[0];
    if (best) S.focus = best.id;
    backfillCharts();
    S.links.sort((a, b) => a.t - b.t);
    syncGraph(true);
    clusterUpdate();
    ready = true;
    early.forEach(b => ingest(b, true));
    renderKpis(); renderAll();

    setInterval(renderNow, 500);
    setInterval(renderKpis, 2000);
    setInterval(() => { renderTasks(); renderSessions(); renderRank(); syncGraph(); }, 2000);
    setInterval(clusterUpdate, 1000);
    setInterval(() => Nebula.push('#activity', seriesAt(Date.now())), 5000);
    setInterval(() => { Nebula.push('#heat', heatAt(Date.now())); prune(); }, 30e3);
  }
  boot();
})();
