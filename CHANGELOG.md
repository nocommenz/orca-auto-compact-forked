# Changelog

## 0.3.0

### Bot-aware monitoring
- Orca bot chats (folder workspaces under `~/.orca/bots/<name>`) are detected through `workspace.list` and shown in the panel with their bot name.
- Bot chats have no terminal, so Auto Compact cannot type `/compact` into them. When an idle bot chat's live context crosses the threshold, it shows a notification ("Type /compact in its chat") and logs an `alert` entry in history. The cooldown and delta guard apply, tracked separately from compactions.
- New setting `botAlerts` (default on) and a panel switch.
- Sessions that Orca lists twice (e.g. `opencode` and `opencode2`) are shown once.
- New capabilities: `workspace:read` (to find bot folders) and `workspace:write` (for the Open button: `workspace.open` and focusing terminals). Orca asks for approval again.

### Claude transcripts outside `~/.claude`
- Claude transcripts are also searched in `$CLAUDE_CONFIG_DIR/projects`, Orca's Claude profiles (`Orca/claude-profiles/<id>/home/projects`), and the new `claudeConfigDirs` setting (comma-separated config dirs, e.g. a Parall instance at `~/Library/Application Support/Parall/Claude (LD)`). Fixes `—` for Claude sessions started with a custom config dir.

### OpenCode compaction
- After `/compact` in an OpenCode session (v2 DB), the context now drops right away: a completed `compaction` record newer than the last turn is read as the new context, estimated from the summary length (shown with `~`) until the next turn reports exact tokens. Before, the panel kept showing the pre-compaction size. OpenCode v1 summary messages are handled the same way.

### Panel
- **Open** button on each session: focuses its terminal pane (`terminal.focus`), or opens its workspace (`workspace.open`) for bot chats and sessions without a terminal.
- Cursor sessions show `n/a`: Cursor's session store is encrypted and has no readable token counts.
- Bot chat rows show the chat's real status (bot workspaces are queried directly).

## 0.2.0

### Security
- `compactCommand` now only accepts a single-line slash command (`/name` plus optional arguments). Unsafe values (`!` shell mode, plain prompts, newlines, or control characters) are ignored and `auto` is used, with a log message.
- Before typing into a terminal, the worker re-reads Orca's live agent and session lists. It sends only when the terminal still belongs to the same session, the agent is idle, and the session process is still running. This prevents typing into a shell prompt left behind by an exited agent.
- `agent.status.changed` events without a `sessionId` are ignored. The previous "only running session" fallback could target the wrong terminal.
- `autoCompact.compactSession` now requires a `sessionId` and refuses terminals that are not an idle agent of that session.
- WSL scanning no longer reads `/root` by default. The new `wslHome` setting limits scanning to one user's home. Distro names from `hostId` are validated.

### Fixes
- Persisted state updates are serialized. Concurrent compactions (status event + "Check now") no longer overwrite each other's history or cooldown ledger.
- Gemini and Grok whole-file JSON reads are skipped above 8 MB.
- An unreachable WSL distro is no longer cached as having no homes.
- Hermes SQL now uses a single-quoted string literal (`COALESCE(system_prompt, '')`).

## 0.1.0
- Initial release.
