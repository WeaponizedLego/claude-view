#!/usr/bin/env node
/* pnpm demo — runs claude-view against made-up sessions instead of your real ones.

   Writes a fake Claude data folder to a temp dir (lib/demo-gen.js: three projects, subagents,
   task lists, edits, the odd failing test) with ~12 minutes of backfilled history, keeps
   appending new activity in real time, and starts the app pointed at it through
   CLAUDE_CONFIG_DIR. Nothing here reads or touches ~/.claude.

   Flags:  --data-only   only generate (prints the folder; set CLAUDE_CONFIG_DIR yourself)
           --seed=N      a different but repeatable run                                    */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const ClaudeDemo = require('../lib/demo-gen');

const DIR = path.join(os.tmpdir(), 'claude-view-demo');
const PROJECTS = path.join(DIR, 'projects');
const args = process.argv.slice(2);
const DATA_ONLY = args.includes('--data-only');
const seed = +((args.find(a => a.startsWith('--seed=')) || '').split('=')[1] || 7);

// where the watcher expects each transcript
const fileFor = f => f.agentId
  ? path.join(PROJECTS, f.project, f.sessionId, 'subagents', `agent-${f.agentId}.jsonl`)
  : path.join(PROJECTS, f.project, f.sessionId + '.jsonl');

fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(PROJECTS, { recursive: true });
ClaudeDemo.create({
  seed,
  sink: {
    open(f) { fs.mkdirSync(path.join(PROJECTS, f.project, f.sessionId, 'subagents'), { recursive: true }); },
    line(f, obj) { fs.appendFileSync(fileFor(f), JSON.stringify(obj) + '\n'); },
    meta(f, m) { fs.writeFileSync(fileFor(f).replace(/\.jsonl$/, '.meta.json'), JSON.stringify(m)); },
  },
});
console.log(`demo data in ${DIR}`);

if (DATA_ONLY) {
  console.log(`CLAUDE_CONFIG_DIR=${DIR} pnpm start`);
} else {
  const electron = require('electron');
  const env = Object.assign({}, process.env, { CLAUDE_CONFIG_DIR: DIR, CV_LABEL: process.env.CV_LABEL || 'demo sessions' });
  const app = spawn(electron, [path.join(__dirname, '..')], { stdio: 'inherit', env });
  app.on('exit', code => process.exit(code || 0));
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => app.kill(sig));
}
