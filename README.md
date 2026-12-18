# claude-view

A glowing HUD that watches what Claude is doing on this machine. It's pure visual fluff, but the data is real: it tails Claude Code's local session transcripts and turns every tool call, subagent, message and task list into motion.

Built with Electron and [Nebula UI](renderer/vendor/) (no other dependencies).

```bash
npm install
npm start
```

## What you see

| Panel | Shows |
|---|---|
| 01 tool calls | calls per minute across all sessions, with a 2-minute sparkline |
| 02 tokens out | output tokens per minute, and thinking seconds per minute |
| 03 agents live | main agents and subagents that are working right now |
| 04 context | how full the focused session's context window is |
| 05 swarm | a 3D constellation: claude in the middle, sessions and their subagents, tool categories around the edge. Each tool call fires a pulse from the agent to the tool, and agent-to-agent traffic (spawns, briefs, reports, SendMessage) pulses pink. Errors pulse red |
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
npm run dump
```

## Dev aids

```bash
CV_SHOT=/tmp/shot.png CV_ZOOM=0.6 npm start   # screenshot after 9 s (CV_DELAY ms), then quit
```

`CV_KEEP=1` keeps the window open after the screenshot, and `CV_H` sets the window height.
