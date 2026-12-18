// Tails Claude's local session transcripts (~/.claude/projects/**/*.jsonl) and turns
// each line into small, normalised events for the dashboard.
//
//   <projects>/<project>/<sessionId>.jsonl                       main conversation
//   <projects>/<project>/<sessionId>/subagents/agent-<id>.jsonl  a subagent
//   <projects>/<project>/<sessionId>/subagents/agent-<id>.meta.json  { agentType, description, toolUseId }
//
// Run `node watcher.js` to print the event stream in a terminal.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { EventEmitter } = require('events');

const DEFAULT_ROOT = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
const ACTIVE_WINDOW_MS = 3 * 3600e3;   // files touched this recently are picked up at launch
const BACKFILL_BYTES = 600 * 1024;     // how much history to replay from each of them
const MAX_READ = 4 * 1024 * 1024;      // per read, so a huge file never blocks the loop

/* ------------------------------------------------------------ tool naming */
const CATS = {
  read: /^(Read|Grep|Glob|LS|LSP|NotebookRead)$/,
  edit: /^(Edit|Write|MultiEdit|NotebookEdit)$/,
  bash: /^(Bash|BashOutput|KillShell|KillBash|Monitor|TaskStop|TaskOutput)$/,
  web: /^(WebFetch|WebSearch)$/,
  browser: /^mcp__(claude-in-chrome|Claude_Browser|playwright|puppeteer)/i,
  agents: /^(Agent|Task|SendMessage|SubagentHandback|Workflow)$|^mcp__ccd_session/,
  plan: /^(TodoWrite|TaskCreate|TaskUpdate|TaskList|TaskGet|ExitPlanMode|EnterPlanMode|AskUserQuestion|Skill|ToolSearch)$|update_plan|wrap_up|plan-progress|mark_chapter/,
};
function category(name) {
  for (const k in CATS) if (CATS[k].test(name)) return k;
  return name.startsWith('mcp__') ? 'mcp' : 'other';
}
function shortName(name) {
  if (!name.startsWith('mcp__')) return name;
  const parts = name.split('__');            // mcp__<server>__<tool>
  const server = parts[1] || '', tool = parts.slice(2).join('__') || server;
  if (/claude-in-chrome/i.test(server)) return 'chrome.' + tool;
  if (/Claude_Browser/i.test(server)) return 'browser.' + tool;
  if (/^ccd_/.test(server)) return tool;
  if (/^[0-9a-f-]{20,}$/i.test(server)) return tool;          // connector ids are uuids
  return server.replace(/^plugin_/, '') + '.' + tool;
}
const clip = (s, n = 90) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const base = p => (p ? path.basename(String(p)) : '');
function host(u) { try { return new URL(u).host; } catch { return clip(u, 50); } }

function detail(name, i) {
  if (!i || typeof i !== 'object') return '';
  switch (name) {
    case 'Bash': return clip(i.description || i.command);
    case 'Read': case 'Edit': case 'Write': case 'MultiEdit': case 'NotebookEdit': return base(i.file_path || i.notebook_path);
    case 'Grep': return clip(i.pattern, 60);
    case 'Glob': return clip(i.pattern, 60);
    case 'WebFetch': return host(i.url);
    case 'WebSearch': return clip(i.query);
    case 'Agent': case 'Task': return clip(i.description);
    case 'SendMessage': return clip(i.summary || i.message);
    case 'Skill': return clip(i.skill);
    case 'ToolSearch': return clip(i.query, 60);
  }
  if (i.action_summary) return clip(i.action_summary);
  if (i.url) return host(i.url);
  if (i.action) return clip(i.action + (i.text ? ' ' + i.text : ''));
  if (i.intro) return clip(i.intro);
  for (const k in i) if (typeof i[k] === 'string' && i[k].length < 400) return clip(i[k]);
  return '';
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter(b => b && b.type === 'text').map(b => b.text).join('\n');
  return '';
}
const tag = (s, name) => { const m = String(s).match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`)); return m ? m[1].trim() : ''; };

/* ------------------------------------------------------------ line → events */
function parseLine(d, ctx) {
  const out = [];
  const t = Date.parse(d.timestamp) || Date.now();
  const ev = (k, x) => out.push(Object.assign({ k, s: ctx.sessionId, a: ctx.agentId || 'main', t }, x));

  if (d.cwd && d.cwd !== ctx.cwd) { ctx.cwd = d.cwd; ev('meta', { cwd: d.cwd, branch: d.gitBranch || '' }); }
  switch (d.type) {
    case 'custom-title': if (d.customTitle) ev('title', { title: clip(d.customTitle, 80) }); return out;
    case 'ai-title': case 'summary': if (d.title || d.summary) ev('title', { title: clip(d.title || d.summary, 80), weak: true }); return out;
    case 'system':
      if (d.subtype === 'compact_boundary') ev('sys', { text: 'context compacted' });
      if (d.subtype === 'api_error' || d.level === 'error') ev('sys', { text: clip(d.content || 'api error'), err: true });
      return out;
    case 'user': {
      const m = d.message || {};
      const c = m.content;
      if (Array.isArray(c)) {
        for (const b of c) {
          if (b && b.type === 'tool_result') {
            ev('tool_end', { id: b.tool_use_id, err: !!b.is_error });
          }
        }
        const r = d.toolUseResult;
        if (r && typeof r === 'object' && r.agentId) {
          // the parent's Agent call returns the subagent id (sync or background)
          const toolId = (c.find(b => b && b.type === 'tool_result') || {}).tool_use_id;
          ev('agent_link', { toolId, agent: r.agentId, async: !!r.isAsync, done: r.status === 'completed' });
        }
      }
      const text = textOf(c);
      if (!text) return out;
      const origin = d.origin && d.origin.kind;
      if (text.includes('<task-notification>')) {
        ev('comm', { kind: 'notify', text: clip(tag(text, 'summary') || tag(text, 'task-type') || 'task notification', 140) });
      } else if (ctx.agentId && d.parentUuid == null) {
        ev('agent_prompt', { text: clip(text, 200) });                 // the brief a subagent was given
      } else if (ctx.agentId && !d.isMeta && !Array.isArray(c)) {
        ev('comm', { kind: 'to-agent', text: clip(text, 140) });       // e.g. SendMessage arriving
      } else if (!ctx.agentId && (origin === 'human' || (!origin && !d.isMeta && typeof c === 'string')) && !text.startsWith('<')) {
        ev('prompt', { text: clip(text, 200) });
      }
      return out;
    }
    case 'assistant': {
      const m = d.message || {};
      if (m.usage && m.id && m.id !== ctx.lastMsgId) {
        ctx.lastMsgId = m.id;
        const u = m.usage;
        ev('usage', {
          out: u.output_tokens || 0,
          ctx: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0),
          model: m.model || '',
        });
      }
      if (m.stop_reason === 'end_turn') ev('turn_end', {});
      for (const b of Array.isArray(m.content) ? m.content : []) {
        if (!b) continue;
        if (b.type === 'text' && b.text && b.text.trim()) ev('say', { text: clip(b.text, 400) });
        else if (b.type === 'thinking') ev('think', { ms: d.thinkingDurationMs || 0 });
        else if (b.type === 'tool_use') parseTool(b, ev);
      }
      return out;
    }
  }
  return out;
}

function parseTool(b, ev) {
  const name = b.name || '?', i = b.input || {};
  const file = /^(Read|Edit|Write|MultiEdit|NotebookEdit|NotebookRead)$/.test(name) ? (i.file_path || i.notebook_path || '') : '';
  ev('tool', { id: b.id, name: shortName(name), cat: category(name), detail: detail(name, i), path: file ? String(file) : undefined });
  if ((name === 'Agent' || name === 'Task') && (i.prompt || i.subagent_type)) {
    ev('spawn', { toolId: b.id, type: i.subagent_type || 'agent', desc: clip(i.description, 80), bg: !!i.run_in_background });
  } else if (name === 'SendMessage') {
    ev('comm', { kind: 'send', to: String(i.to || ''), text: clip(i.summary || i.message, 140) });
  } else if (name === 'SubagentHandback') {
    ev('comm', { kind: 'handback', text: clip(String(i.message || '').split('\n').find(l => l.trim()) || 'handback', 140) });
  } else if (name === 'AskUserQuestion') {
    const q = (i.questions || [])[0];
    ev('comm', { kind: 'ask', text: clip(q && q.question, 140) });
  } else if (name === 'TodoWrite' && Array.isArray(i.todos)) {
    ev('tasks', { items: i.todos.map(x => ({ text: clip(x.activeForm && x.status === 'in_progress' ? x.activeForm : x.content, 90), status: x.status })) });
  } else if (/update_plan$/.test(name)) {
    if (Array.isArray(i.items)) ev('tasks', { items: i.items.map(x => ({ text: clip(x.content, 90), status: x.status })), intro: clip(i.intro, 120) });
    else ev('tasks_step', { advance: !!i.advance, done: i.done || [], start: i.start });
  } else if (/plan_set$/.test(name) && Array.isArray(i.phases)) {
    ev('tasks', { items: i.phases.flatMap(p => (p.steps || []).map(s => ({ text: clip(p.title + ' · ' + s, 90), status: 'pending' }))) });
  } else if (name === 'TaskCreate' && i.subject) {
    ev('task_add', { text: clip(i.subject, 90) });
  } else if (name === 'TaskUpdate' && i.taskId) {
    ev('task_upd', { taskId: String(i.taskId), status: i.status });
  } else if (/wrap_up$/.test(name)) {
    ev('comm', { kind: 'wrap', text: clip(i.recap, 160) });
  }
}

/* ------------------------------------------------------------ the watcher */
class Watcher extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.root = opts.root || DEFAULT_ROOT;
    this.files = new Map();
    this.pending = [];
    this.timers = [];
    this.flushQueued = false;
  }

  start() {
    this.replay = true;
    for (const f of this.scan()) {
      try { if (Date.now() - fs.statSync(f).mtimeMs < ACTIVE_WINDOW_MS) this.track(f, false); } catch { /* gone */ }
    }
    // replay oldest first so later lines win
    this.pending.sort((a, b) => a.t - b.t);
    this.replay = false;
    this.flush(true);

    try {
      this.fsw = fs.watch(this.root, { recursive: true }, (_, name) => {
        if (name && name.endsWith('.jsonl')) this.touch(path.join(this.root, name));
      });
    } catch (e) { this.emit('warn', 'fs.watch failed, polling only: ' + e.message); }
    // safety net: poll tracked files, and rescan for new ones now and then
    this.timers.push(setInterval(() => this.files.forEach((_, f) => this.read(f)), 1500));
    this.timers.push(setInterval(() => {
      for (const f of this.scan()) if (!this.files.has(f)) {
        try { if (Date.now() - fs.statSync(f).mtimeMs < 60e3) this.track(f, true); } catch { /* gone */ }
      }
    }, 10e3));
    return this;
  }

  stop() { this.timers.forEach(clearInterval); if (this.fsw) this.fsw.close(); }

  scan() {
    const out = [];
    let projects = [];
    try { projects = fs.readdirSync(this.root, { withFileTypes: true }); } catch { return out; }
    for (const p of projects) {
      if (!p.isDirectory()) continue;
      const dir = path.join(this.root, p.name);
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (e.isFile() && e.name.endsWith('.jsonl')) out.push(path.join(dir, e.name));
        else if (e.isDirectory()) {
          const sub = path.join(dir, e.name, 'subagents');
          try { for (const n of fs.readdirSync(sub)) if (n.endsWith('.jsonl')) out.push(path.join(sub, n)); } catch { /* none */ }
        }
      }
    }
    return out;
  }

  ctxFor(file) {
    const rel = path.relative(this.root, file).split(path.sep);
    if (rel.length === 2) return { sessionId: rel[1].replace(/\.jsonl$/, ''), agentId: null, project: rel[0] };
    if (rel.length === 4 && rel[2] === 'subagents') {
      return { sessionId: rel[1], agentId: rel[3].replace(/^agent-/, '').replace(/\.jsonl$/, ''), project: rel[0] };
    }
    return null;
  }

  touch(file) {
    if (this.files.has(file)) return this.read(file);
    if (this.ctxFor(file)) this.track(file, true);
  }

  track(file, isNew) {
    const ctx = this.ctxFor(file);
    if (!ctx || this.files.has(file)) return;
    let size = 0;
    try { size = fs.statSync(file).size; } catch { return; }
    const st = { ctx, offset: isNew ? 0 : Math.max(0, size - BACKFILL_BYTES), partial: '', skipFirst: !isNew && size > BACKFILL_BYTES, metaTries: 0 };
    this.files.set(file, st);
    this.pending.push({ k: 'session', s: ctx.sessionId, a: 'main', t: Date.now(), project: ctx.project });
    if (ctx.agentId) this.readMeta(file, st);
    if (st.offset > 0) this.scanPrefix(file, st);
    this.read(file);
  }

  // The backfill only replays the tail of a big file. Task lists, titles and the cwd are
  // usually set earlier, so pick out just those lines from the part that was skipped.
  scanPrefix(file, st) {
    const WANT = /"(TodoWrite|TaskCreate|TaskUpdate)"|update_plan"|plan_set"|"custom-title"|"ai-title"/;
    const keep = new Set(['tasks', 'tasks_step', 'task_add', 'task_upd', 'title', 'meta']);
    let fd;
    try {
      fd = fs.openSync(file, 'r');
      const CH = 1 << 20, buf = Buffer.alloc(CH);
      let pos = 0, rest = '', sawCwd = false;
      while (pos < st.offset) {
        const n = fs.readSync(fd, buf, 0, Math.min(CH, st.offset - pos), pos);
        if (!n) break;
        pos += n;
        const lines = (rest + buf.toString('utf8', 0, n)).split('\n');
        rest = lines.pop();
        for (const line of lines) {
          const cwdLine = !sawCwd && line.includes('"cwd"');
          if (!cwdLine && !WANT.test(line)) continue;
          let d; try { d = JSON.parse(line); } catch { continue; }
          if (cwdLine) sawCwd = true;
          for (const e of parseLine(d, st.ctx)) if (keep.has(e.k)) this.push(e);
        }
      }
    } catch { /* unreadable: the tail is still replayed */ } finally {
      if (fd != null) try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    st.ctx.lastMsgId = null;
  }

  readMeta(file, st) {
    if (st.meta || st.metaTries++ > 20) return;
    try {
      const m = JSON.parse(fs.readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8'));
      st.meta = m;
      this.push({ k: 'agent', s: st.ctx.sessionId, a: st.ctx.agentId, t: Date.now(), type: m.agentType || 'agent', desc: clip(m.description, 80), toolId: m.toolUseId, done: !!m.finished });
    } catch { /* not written yet */ }
  }

  read(file) {
    const st = this.files.get(file);
    if (!st || st.reading) return;
    let fd;
    try {
      const size = fs.statSync(file).size;
      if (size < st.offset) { st.offset = 0; st.partial = ''; }     // truncated / rewritten
      if (size === st.offset) return;
      st.reading = true;
      const len = Math.min(size - st.offset, MAX_READ);
      const buf = Buffer.alloc(len);
      fd = fs.openSync(file, 'r');
      fs.readSync(fd, buf, 0, len, st.offset);
      st.offset += len;
      let text = st.partial + buf.toString('utf8');
      const lines = text.split('\n');
      st.partial = lines.pop();
      if (st.skipFirst) { lines.shift(); st.skipFirst = false; }
      for (const line of lines) {
        if (!line || line[0] !== '{') continue;
        let d; try { d = JSON.parse(line); } catch { continue; }
        for (const e of parseLine(d, st.ctx)) this.push(e);
      }
      if (st.ctx.agentId && !st.meta) this.readMeta(file, st);
      if (st.offset < size) setImmediate(() => this.read(file));
    } catch { /* file vanished mid-read */ } finally {
      if (fd != null) try { fs.closeSync(fd); } catch { /* ignore */ }
      st.reading = false;
    }
  }

  push(e) {
    if (this.replay) e.replay = true;
    this.pending.push(e);
    if (!this.replay && !this.flushQueued) { this.flushQueued = true; setTimeout(() => this.flush(), 60); }
  }

  flush(replay) {
    this.flushQueued = false;
    if (!this.pending.length) return;
    const batch = this.pending.splice(0);
    this.emit('events', batch, !!replay);
  }
}

module.exports = { Watcher, parseLine, category, shortName, DEFAULT_ROOT };

if (require.main === module) {
  const w = new Watcher();
  w.on('events', (batch, replay) => {
    if (replay) return console.log(`replayed ${batch.length} events from ${w.files.size} files`);
    for (const e of batch) console.log(new Date(e.t).toISOString().slice(11, 19), e.s.slice(0, 8), e.a.slice(0, 8).padEnd(8), e.k.padEnd(11), e.name || '', e.detail || e.text || e.title || e.type || '');
  });
  w.start();
  console.log('watching', w.root);
}
