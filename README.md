# claude-view

A glowing HUD that watches what Claude is doing on this machine. It's pure visual fluff, but the data is real: it tails Claude Code's local session transcripts and turns every tool call, subagent, message and task list into motion.

![claude-view watching three demo sessions](docs/screenshots/overview.png)

Built with Electron and [Nebula UI](renderer/vendor/), my own small CSS and JavaScript kit for glowing HUD dashboards (MIT licensed, vendored here). There are no other dependencies.

```bash
pnpm install
pnpm start
```

To see it without your own sessions, run `pnpm demo` (see [Demo mode](#demo-mode)), or try the live demo on the [project page](https://weaponizedlego.github.io/claude-view/).

It uses pnpm (pinned in `package.json`, so `corepack pnpm` works too). [pnpm-workspace.yaml](pnpm-workspace.yaml) only allows package versions that have been public for at least 7 days.

## What you see

![The cluster view: sessions as task cards holding their agents, a column of tools, and the files they touch](docs/screenshots/cluster.png)

| Panel | Shows |
|---|---|
| 01 tool calls | calls per minute across all sessions, with a 2-minute sparkline |
| 02 tokens out | output tokens per minute, and thinking seconds per minute |
| 03 agents live | main agents and subagents that are working right now |
| 04 context | how full the focused session's context window is |
| 05 swarm | **cluster** (default): each session is a task card holding its agents as containers (main + subagents), next to a column of tools and a tree of the files touched in the last 30 min. Every call flies from its container through the tool to the file; edits make the file ripple, errors fly back red, agent-to-agent traffic loops between containers. **galaxy**: the 3D constellation view |
| 06 now | what the focused session is doing this second, its running subagents, and a transcript tail |
| 07 activity | calls per minute by category over the last 15 minutes |
| 08 task list | the focused session's plan (TodoWrite, TaskCreate/Update, or the desktop app's plan) |
| 09 tool stream | every tool call, all sessions |
| 10 comms | you → Claude, Claude → subagents, reports, handbacks, questions and recaps |
| 11 toolbox | most-used tools in the last 30 minutes, with average duration |
| 12 sessions | everything active in the last few hours. Click a row to pin focus to it |
| 13 tool heatmap | tool categories × 30-second buckets |

By default the dashboard follows whichever session moved last. Click a session to pin it, and click **follow active** to go back to following.

## Where the data comes from

Everything is read from `~/.claude/projects` (or `$CLAUDE_CONFIG_DIR/projects`):

```
<project>/<session>.jsonl                          the main conversation
<project>/<session>/subagents/agent-<id>.jsonl     each subagent
<project>/<session>/subagents/agent-<id>.meta.json its type and description
```

[watcher.js](watcher.js) watches that folder. Files touched in the last 3 hours are replayed at launch (the last ~600 KB of each, plus any task-list and title lines from earlier). After that, new lines are tailed as they're written. Each line becomes a small event (`tool`, `tool_end`, `spawn`, `comm`, `tasks`, `usage`…) that the renderer folds into its panels.

The app only reads. It never writes to Claude's files and makes no network calls, apart from loading the two web fonts.

To see the raw event stream in a terminal:

```bash
pnpm dump
```

## Demo mode

```bash
pnpm demo
```

[scripts/demo.js](scripts/demo.js) writes made-up sessions to a temp folder and points the app at it, so you can try it or take screenshots without showing your own session titles, prompts or files. It runs three fake projects with subagents, task lists, edits and the odd failing test. It backfills 12 minutes of history, then keeps generating activity until you quit. It never reads or touches `~/.claude`.

`pnpm demo -- --seed=3` gives a different (but repeatable) run. `pnpm demo -- --data-only` only generates the data and prints the `CLAUDE_CONFIG_DIR` to start the app with yourself.

## Project page

[site/](site/) is the project page, built with Nebula UI. It embeds the real dashboard running in browser mode: with no Electron bridge, [renderer/web.js](renderer/web.js) runs the demo generator in the page and feeds it through the same parser the app uses ([lib/](lib/)). `pnpm site` builds it into `_site/` and serves it on http://localhost:4180. The [pages workflow](.github/workflows/pages.yml) deploys it to GitHub Pages on every push to `main` that touches it.

## Dev aids

```bash
CV_SHOT=/tmp/shot.png CV_ZOOM=0.6 pnpm start  # screenshot after 9 s (CV_DELAY ms), then quit
```

`CV_KEEP=1` keeps the window open after the screenshot, `CV_W` and `CV_H` set the window size, `CV_THEME=cyan` forces a theme and `CV_LABEL` replaces the folder name in the header. The README screenshots were taken with:

```bash
CV_THEME=violet CV_SHOT=docs/screenshots/overview.png CV_W=1800 CV_H=1350 CV_ZOOM=0.85 CV_DELAY=15000 pnpm demo
```
