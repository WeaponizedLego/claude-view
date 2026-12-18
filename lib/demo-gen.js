// Made-up Claude Code sessions for demos: three projects with subagents, task lists, edits and
// the odd failing test. Writes transcript lines through a sink, so the same generator feeds
// files on disk (scripts/demo.js) or the dashboard directly in a browser (the project page).
//
//   const demo = ClaudeDemo.create({ seed, sink: { open(file), line(file, obj), meta(file, meta) } })
//   // file = { sessionId, agentId (null for the main conversation), project }
//   demo.stop()
//
// It backfills BACKFILL_MS of history straight away (lines carry past timestamps), then keeps
// writing in real time.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ClaudeDemo = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const BACKFILL_MS = 12 * 60e3;

  function create(opts) {
    const sink = opts.sink;
    /* ---------------------------------------------------------------- randomness (seeded) */
    let seed = opts.seed == null ? 7 : +opts.seed;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    const pick = a => a[Math.floor(rnd() * a.length)];
    const between = (a, b) => a + rnd() * (b - a);
    const chance = p => rnd() < p;
    const hex = n => Array.from({ length: n }, () => '0123456789abcdef'[Math.floor(rnd() * 16)]).join('');
    const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
    function weighted(table) {
      const total = table.reduce((s, x) => s + x[1], 0);
      let r = rnd() * total;
      for (const [v, w] of table) if ((r -= w) <= 0) return v;
      return table[0][0];
    }

    /* ---------------------------------------------------------------- virtual clock
       Everything is scheduled with after(). During the backfill the clock jumps straight
       to each event's time; once it catches up with the wall clock it runs in real time. */
    let vnow = Date.now() - BACKFILL_MS, live = false, stopped = false;
    const queue = [], timers = new Set();
    function later(fn, ms) {
      const h = setTimeout(() => { timers.delete(h); if (stopped) return; vnow = Date.now(); fn(); }, Math.max(0, ms));
      timers.add(h);
    }
    function after(ms, fn) {
      const t = vnow + Math.max(0, ms);
      if (live) later(fn, t - Date.now());
      else { let i = queue.length; while (i > 0 && queue[i - 1].t > t) i--; queue.splice(i, 0, { t, fn }); }
    }
    function runBackfill() {
      while (queue.length && queue[0].t <= Date.now()) { const it = queue.shift(); vnow = it.t; it.fn(); }
      live = true;
      const rest = queue.splice(0);
      vnow = Date.now();
      for (const it of rest) later(it.fn, it.t - Date.now());
    }

    /* ---------------------------------------------------------------- scenarios */
    const SCENARIOS = [
      {
        project: 'acme-shop', branch: 'feat/checkout-v2', title: 'Checkout refactor',
        prompts: ['refactor the checkout flow so payment and summary are separate steps', 'add tests for the new checkout steps', 'the coupon code breaks the total, can you look?'],
        files: ['src/checkout/cart.ts', 'src/checkout/payment.ts', 'src/checkout/summary.tsx', 'src/checkout/coupons.ts', 'src/lib/money.ts', 'src/lib/api.ts', 'src/components/Button.tsx', 'test/checkout.test.ts', 'test/money.test.ts', 'package.json'],
        bash: ['pnpm test checkout', 'pnpm typecheck', 'pnpm lint --fix', 'git diff --stat', 'pnpm test money'],
        web: ['https://stripe.com/docs/payments', 'https://developer.mozilla.org/en-US/docs/Web/API/Intl/NumberFormat'],
        tasks: [['Read the current checkout flow', 'Split payment into its own step', 'Move the summary after payment', 'Update tests', 'Run the full suite'],
                ['Find where coupons change the total', 'Fix rounding in money helpers', 'Add a regression test', 'Run the checkout tests']],
        subs: [['Explore', 'Map the checkout modules'], ['Explore', 'Find money formatting call sites'], ['general-purpose', 'Write checkout step tests'], ['code-reviewer', 'Review the payment step']],
        browser: true, tempo: 1,
      },
      {
        project: 'orbit-api', branch: 'rate-limits', title: 'Rate limiter for public API',
        prompts: ['add a per-key rate limiter to the public API', 'make the limiter work across instances with redis', 'why is the 429 test flaky?'],
        files: ['src/middleware/rateLimit.go', 'src/middleware/auth.go', 'src/store/redis.go', 'src/server.go', 'src/handlers/orders.go', 'config/limits.yaml', 'internal/clock/clock.go', 'test/ratelimit_test.go', 'go.mod'],
        bash: ['go test ./...', 'go test ./src/middleware -run TestRateLimit', 'go vet ./...', 'docker compose up -d redis', 'golangci-lint run'],
        web: ['https://redis.io/docs/latest/commands/incr/', 'https://pkg.go.dev/golang.org/x/time/rate'],
        tasks: [['Read the middleware chain', 'Write a token bucket limiter', 'Back it with redis', 'Return 429 with Retry-After', 'Load test it'],
                ['Reproduce the flaky 429 test', 'Inject a fake clock', 'Make the test deterministic']],
        subs: [['Explore', 'Find how middleware is wired'], ['general-purpose', 'Benchmark the limiter'], ['Explore', 'Check redis usage elsewhere']],
        browser: false, tempo: 1.25,
      },
      {
        project: 'pixel-notes', branch: 'main', title: 'Dark mode polish',
        prompts: ['dark mode looks muddy, tidy up the colours', 'the code blocks are unreadable in dark mode'],
        files: ['src/theme/tokens.css', 'src/theme/dark.css', 'src/components/Editor.vue', 'src/components/CodeBlock.vue', 'src/App.vue', 'README.md'],
        bash: ['pnpm dev --port 5175', 'pnpm build', 'pnpm test:unit'],
        web: ['https://web.dev/articles/prefers-color-scheme'],
        tasks: [['Audit the dark palette', 'Raise text contrast', 'Fix code block colours', 'Check it in the browser']],
        subs: [['Explore', 'List hard-coded colours']],
        browser: true, tempo: 1.9,
      },
    ];

    /* ---------------------------------------------------------------- writing lines */
    const iso = () => new Date(vnow).toISOString();

    class Session {
      constructor(sc, startDelay) {
        Object.assign(this, sc);
        this.id = uuid();
        this.cwd = `/Users/demo/code/${sc.project}`;
        this.projectDir = '-Users-demo-code-' + sc.project;
        this.main = { id: 'main', file: { sessionId: this.id, agentId: null, project: this.projectDir }, ctx: between(120e3, 380e3), sidechain: false };
        sink.open(this.main.file);
        this.subs = []; this.subPool = sc.subs.slice(); this.taskSet = 0; this.prompt = 0;
        this.write(this.main, { type: 'custom-title', customTitle: sc.title });
        after(startDelay, () => this.userPrompt());
      }
      write(agent, obj) {
        const base = { timestamp: iso(), cwd: this.cwd, sessionId: this.id, gitBranch: this.branch, uuid: uuid(), isSidechain: agent.sidechain };
        sink.line(agent.file, Object.assign(base, obj));
      }
      assistant(agent, content, stop = 'tool_use', extra = {}) {
        agent.ctx += between(400, 2200);
        if (agent.ctx > 620e3) agent.ctx = between(90e3, 140e3);     // as if the context was compacted
        this.write(agent, Object.assign({
          type: 'assistant',
          message: { id: 'msg_' + hex(20), model: agent.model || 'claude-opus-5-5', role: 'assistant', stop_reason: stop, content,
            usage: { input_tokens: 4, cache_read_input_tokens: Math.round(agent.ctx), cache_creation_input_tokens: 900, output_tokens: Math.round(between(80, 900)) } },
        }, extra));
      }
      result(agent, id, err, toolUseResult) {
        this.write(agent, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: !!err, content: err ? 'exit code 1' : 'ok' }] }, toolUseResult });
      }
      pace(ms) { return ms * this.tempo; }

      /* ---- the human side */
      userPrompt() {
        const text = this.prompts[this.prompt++ % this.prompts.length];
        this.write(this.main, { type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: text } });
        this.tasks = this.taskList();
        this.main.busy = true; this.main.steps = 0;
        after(this.pace(between(1200, 2600)), () => {
          this.think(this.main);
          this.tool(this.main, 'TodoWrite', { todos: this.todoPayload() }, 120);
          after(this.pace(900), () => this.step(this.main));
        });
      }
      taskList() {
        const list = this.tasks_[this.taskSet++ % this.tasks_.length];
        return list.map((t, i) => ({ content: t, activeForm: t, status: i === 0 ? 'in_progress' : 'pending' }));
      }
      get tasks_() { return SCENARIOS.find(s => s.project === this.project).tasks; }
      todoPayload() { return this.tasks.map(t => Object.assign({}, t)); }
      advanceTasks() {
        const i = this.tasks.findIndex(t => t.status === 'in_progress');
        if (i >= 0) this.tasks[i].status = 'completed';
        const n = this.tasks.findIndex(t => t.status === 'pending');
        if (n >= 0) this.tasks[n].status = 'in_progress';
        this.tool(this.main, 'TodoWrite', { todos: this.todoPayload() }, 100);
        return n >= 0;
      }

      /* ---- agents doing things */
      think(agent) { this.assistant(agent, [{ type: 'thinking', thinking: '', signature: '' }], 'tool_use', { thinkingDurationMs: Math.round(between(800, 6000)) }); }
      say(agent, text, stop = 'tool_use') { this.assistant(agent, [{ type: 'text', text }], stop); }
      tool(agent, name, input, durMs, opts = {}) {
        const id = 'toolu_' + hex(22);
        this.assistant(agent, [{ type: 'tool_use', id, name, input }]);
        after(durMs, () => { this.result(agent, id, opts.err, opts.toolUseResult); opts.done && opts.done(); });
        return id;
      }
      action(agent) {
        const f = () => this.cwd + '/' + pick(this.files);
        const isSub = agent !== this.main;
        const table = isSub
          ? [['read', 6], ['grep', 4], ['glob', 1], ['bash', 1], ['web', 0.6], ['edit', agent.writes ? 3 : 0], ['msg', 0.5]]
          : [['read', 4], ['grep', 1.5], ['edit', 4], ['write', 0.8], ['bash', 2.5], ['web', 0.6], ['browser', this.browser ? 1.2 : 0], ['mcp', 0.4], ['burst', 1.2]];
        const kind = weighted(table);
        switch (kind) {
          case 'read': return [this.tool(agent, 'Read', { file_path: f() }, between(60, 220)), between(400, 1400)];
          case 'grep': return [this.tool(agent, 'Grep', { pattern: pick(['formatMoney', 'TODO', 'useCheckout', 'RateLimit', 'theme', 'export function', 'retryAfter']), path: this.cwd }, between(90, 300)), between(400, 1200)];
          case 'glob': return [this.tool(agent, 'Glob', { pattern: '**/*.' + pick(['ts', 'tsx', 'go', 'vue', 'css']) }, 80), 500];
          case 'edit': return [this.tool(agent, 'Edit', { file_path: f(), old_string: 'a', new_string: 'b' }, between(80, 260)), between(1200, 3000)];
          case 'write': return [this.tool(agent, 'Write', { file_path: this.cwd + '/' + pick(this.files), content: '…' }, 150), 2400];
          case 'bash': {
            const cmd = pick(this.bash), long = /test|build|bench|load/.test(cmd), err = /test|lint|vet/.test(cmd) && chance(0.22);
            return [this.tool(agent, 'Bash', { command: cmd, description: pick(['Run ', 'Check ', '']) + cmd.split(' ').slice(0, 3).join(' ') }, long ? between(4000, 11000) : between(400, 1500), { err }), long ? 11500 : 1600];
          }
          case 'web': return [this.tool(agent, chance(0.5) ? 'WebFetch' : 'WebSearch', chance(0.5) ? { url: pick(this.web), prompt: 'summarise' } : { query: pick(['token bucket vs sliding window', 'Intl.NumberFormat currency rounding', 'prefers-color-scheme contrast']) }, between(1500, 3500)), 3800];
          case 'browser': return [this.tool(agent, 'mcp__Claude_Browser__' + pick(['navigate', 'computer', 'read_page']), { url: 'http://localhost:5173/' + pick(['checkout', 'notes', '']), action_summary: pick(['Opens the checkout page', 'Clicks Pay now', 'Toggles dark mode']) }, between(700, 2200)), 2600];
          case 'mcp': return [this.tool(agent, 'mcp__github__' + pick(['list_issues', 'get_pull_request']), { repo: 'demo/' + this.project }, 900), 1400];
          case 'msg': return [this.tool(agent, 'SendMessage', { to: 'main', summary: pick(['found 4 call sites', 'tests pass locally', 'one edge case left', 'redis is only used in two places']) }, 120), 900];
          case 'burst': { // parallel reads
            const n = 2 + Math.floor(rnd() * 3);
            for (let i = 0; i < n; i++) this.tool(agent, 'Read', { file_path: f() }, between(80, 300));
            return [null, 1500];
          }
        }
      }
      step(agent) {
        if (!agent.busy) return;
        agent.steps = (agent.steps || 0) + 1;
        const isSub = agent !== this.main;
        if (chance(0.35)) this.think(agent);
        if (chance(0.12)) this.say(agent, pick(isSub ? ['Looking at the next module.', 'That narrows it down.', 'Checking the tests too.'] : ['Next I will update the tests.', 'That works; moving on.', 'The types line up now.', 'One more place needs the change.']));

        if (isSub && agent.steps >= agent.budget) return this.finishSub(agent);
        if (!isSub) {
          const live = this.subs.filter(s => s.busy).length;
          if (this.subPool.length && live < 2 && agent.steps > 4 && chance(0.07)) return this.spawn();
          if (agent.steps % Math.round(between(7, 11)) === 0 && !this.advanceTasks()) return this.finishTurn();
        }
        const [, gap] = this.action(agent);
        after(this.pace(gap + between(200, 900)), () => this.step(agent));
      }

      /* ---- subagents */
      spawn() {
        const [type, desc] = this.subPool.splice(Math.floor(rnd() * this.subPool.length), 1)[0];
        const aid = 'a' + hex(16), bg = chance(0.7);
        const sub = { id: aid, file: { sessionId: this.id, agentId: aid, project: this.projectDir }, sidechain: true, ctx: between(15e3, 25e3), model: type === 'Explore' ? 'claude-haiku-5-5' : 'claude-opus-5-5',
          busy: true, steps: 0, budget: Math.round(between(7, 15)), writes: type !== 'Explore', bg, type, desc };
        sink.open(sub.file);
        sink.meta(sub.file, { agentType: type, description: desc, spawnDepth: 1 });
        sub.toolId = this.tool(this.main, 'Agent', { description: desc, subagent_type: type, prompt: desc + '. Report back briefly.', run_in_background: bg }, 400, {
          toolUseResult: bg ? { isAsync: true, status: 'async_launched', agentId: aid } : undefined,
        });
        this.subs.push(sub);
        after(300, () => { this.write(sub, { type: 'user', parentUuid: null, agentId: aid, message: { role: 'user', content: desc + '. Report back briefly.' } }); after(700, () => this.step(sub)); });
        // the main agent keeps going while a background agent works; a sync one makes it wait
        if (bg) after(this.pace(1500), () => this.step(this.main));
      }
      finishSub(sub) {
        sub.busy = false;
        const report = pick(['Found what you need: 4 call sites, all in the checkout module.', 'Done. The tests cover the happy path and two failure cases.', 'Looks good overall; one nit in error handling.', 'The middleware order is auth, then limits, then handlers.']);
        this.say(sub, report, 'end_turn');
        after(500, () => {
          if (sub.bg) this.write(this.main, { type: 'user', origin: { kind: 'task-notification' }, message: { role: 'user', content: `<task-notification><summary>Agent "${sub.desc}" finished</summary></task-notification>` } });
          else { this.result(this.main, sub.toolId, false, { status: 'completed', agentId: sub.id }); after(this.pace(800), () => this.step(this.main)); }
        });
      }

      /* ---- end of a turn: recap, wait for the human, start again */
      finishTurn() {
        this.main.busy = false;
        this.subs.forEach(s => { if (s.busy) this.finishSub(s); });
        this.say(this.main, pick(['All done: the change is in and the tests pass.', 'Fixed. I added a regression test and the suite is green.', 'Done, with one follow-up noted for later.']), 'end_turn');
        after(between(14e3, 30e3), () => { this.subPool = SCENARIOS.find(s => s.project === this.project).subs.slice(); this.userPrompt(); });
      }
    }

    SCENARIOS.forEach((sc, i) => new Session(sc, i * between(30e3, 90e3)));
    runBackfill();
    return { stop() { stopped = true; timers.forEach(clearTimeout); timers.clear(); } };
  }
  return { create, BACKFILL_MS };
});
