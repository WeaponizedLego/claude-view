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

const { parseLine, category, shortName, clip } = require('./lib/parse');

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
