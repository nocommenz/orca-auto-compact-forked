# Changelog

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
