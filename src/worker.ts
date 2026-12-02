// Auto Compact worker: watches CLI agent status changes, reads exact last-turn context
// tokens from local & WSL transcripts across all supported Orca harnesses, sends each
// harness's compact command (`/compact` or `/compress`) to idle terminals past the
// threshold, and sets Claude Code's auto-compact window env var on launch.
import type { OrcaWorkerApi } from 'orca/worker'
import { readSessionContextTokens, type ContextReading } from './context_reader'
import type {
  AutoCompactSettings,
  CompactionRecord,
  Snapshot,
  TrackedSession
} from './protocol'

const STATE_KEY = 'autoCompactState'
const MAX_HISTORY = 20

const COMPRESS_AGENTS = new Set(['hermes', 'gemini', 'qwen-code'])

/**
 * A custom compact command must be a single-line slash command: `/name` plus optional
 * printable arguments. This blocks shell-mode prefixes (`!`), plain prompts, and embedded
 * newlines/control characters that would submit extra lines to the agent or a shell.
 */
const SAFE_COMMAND = /^\/[a-z][a-z0-9-]{0,31}( [^\x00-\x1f\x7f]{1,95})?$/i

/** WSL user names we accept for the `wslHome` setting (POSIX portable user name). */
const SAFE_WSL_USER = /^[a-z_][a-z0-9_-]{0,31}$/i

const DEFAULTS: AutoCompactSettings = {
  enabled: true,
  thresholdTokens: 200000,
  deltaTokens: 50000,
  cooldownSeconds: 120,
  compactCommand: 'auto',
  agents: '',
  injectClaudeEnv: true,
  notifyOnCompact: true,
  wslHome: ''
}

interface SessionLedger {
  lastCompactedAt: number
  lastCompactedTokens: number
  count: number
}

interface PersistedState {
  bySession: Record<string, SessionLedger>
  history: CompactionRecord[]
  totalCompactions: number
}

interface ListedSession {
  sessionId: string
  agent: string
  title: string
  workspaceId: string | null
  hostId?: string
  totalTokens: number
  running: boolean
}

interface ListedAgent {
  terminalId: string | null
  title: string | null
  agent: string | null
  state: 'working' | 'blocked' | 'waiting' | 'done'
  sessionId?: string | null
}

export type ContextReader = (
  agent: string,
  sessionId: string,
  hostId?: string,
  opts?: { wslUser?: string }
) => Promise<ContextReading | null>

const defaultContextReader: ContextReader = (agent, sessionId, hostId, opts) =>
  readSessionContextTokens(agent, sessionId, hostId, undefined, opts)

let activeContextReader: ContextReader = defaultContextReader

export function setContextReader(reader: ContextReader | null): void {
  activeContextReader = reader ?? defaultContextReader
}

/** True when a custom compact command is a safe single-line slash command. */
export function isSafeCompactCommand(command: string): boolean {
  return SAFE_COMMAND.test(command)
}

/**
 * Resolves the slash command to send. `auto` (or empty) picks the harness default.
 * An unsafe custom value never reaches the terminal: it falls back to the harness default.
 */
export function resolveCompactCommand(agent: string, setting: string): string {
  const trimmed = setting.trim()
  if (trimmed && trimmed.toLowerCase() !== 'auto' && isSafeCompactCommand(trimmed)) return trimmed
  return COMPRESS_AGENTS.has(agent.toLowerCase()) ? '/compress' : '/compact'
}

function asBool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback
}

function asInt(v: unknown, fallback: number, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback
  return Math.max(min, Math.min(max, Math.round(v)))
}

function asStr(v: unknown, fallback: string): string {
  return typeof v === 'string' ? v : fallback
}

function parseCompactCommand(raw: unknown): string {
  const value = asStr(raw, DEFAULTS.compactCommand).trim()
  if (!value || value.toLowerCase() === 'auto') return DEFAULTS.compactCommand
  return isSafeCompactCommand(value) ? value : DEFAULTS.compactCommand
}

function parseWslHome(raw: unknown): string {
  const value = asStr(raw, DEFAULTS.wslHome).trim()
  return SAFE_WSL_USER.test(value) ? value : ''
}

function parseSettings(raw: Record<string, unknown>): AutoCompactSettings {
  return {
    enabled: asBool(raw.enabled, DEFAULTS.enabled),
    thresholdTokens: asInt(raw.thresholdTokens, DEFAULTS.thresholdTokens, 20000, 2000000),
    deltaTokens: asInt(raw.deltaTokens, DEFAULTS.deltaTokens, 0, 1000000),
    cooldownSeconds: asInt(raw.cooldownSeconds, DEFAULTS.cooldownSeconds, 10, 3600),
    compactCommand: parseCompactCommand(raw.compactCommand),
    agents: asStr(raw.agents, DEFAULTS.agents),
    injectClaudeEnv: asBool(raw.injectClaudeEnv, DEFAULTS.injectClaudeEnv),
    notifyOnCompact: asBool(raw.notifyOnCompact, DEFAULTS.notifyOnCompact),
    wslHome: parseWslHome(raw.wslHome)
  }
}

export function formatK(tokens: number): string {
  if (tokens >= 1000000) {
    const m = tokens / 1000000
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`
  }
  return `${Math.round(tokens / 1000)}k`
}

function agentAllowed(agent: string, allowList: string): boolean {
  const kind = agent.toLowerCase()
  if (kind === 'antigravity') return false
  const entries = allowList
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)
  if (entries.length === 0) return true
  return entries.includes(kind)
}

function isIdle(state: string): boolean {
  return state === 'waiting' || state === 'done'
}

export function shouldCompact(
  contextTokens: number | null,
  ledger: SessionLedger | undefined,
  settings: AutoCompactSettings,
  now: number
): boolean {
  if (!settings.enabled || contextTokens === null || contextTokens < settings.thresholdTokens) return false
  if (!ledger) return true
  if (now - ledger.lastCompactedAt < settings.cooldownSeconds * 1000) return false
  if (contextTokens < ledger.lastCompactedTokens) return true
  return contextTokens - ledger.lastCompactedTokens >= settings.deltaTokens
}

async function readState(orca: OrcaWorkerApi): Promise<PersistedState> {
  const raw = await orca.storage.get(STATE_KEY)
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>
    const bySession =
      obj.bySession && typeof obj.bySession === 'object' && !Array.isArray(obj.bySession)
        ? (obj.bySession as Record<string, SessionLedger>)
        : {}
    const history = Array.isArray(obj.history) ? (obj.history as CompactionRecord[]) : []
    const totalCompactions = typeof obj.totalCompactions === 'number' ? obj.totalCompactions : history.length
    return { bySession, history, totalCompactions }
  }
  return { bySession: {}, history: [], totalCompactions: 0 }
}

async function writeState(orca: OrcaWorkerApi, state: PersistedState): Promise<void> {
  await orca.storage.set(STATE_KEY, {
    bySession: state.bySession,
    history: state.history.slice(0, MAX_HISTORY),
    totalCompactions: state.totalCompactions
  })
}

async function listSessionsSafe(
  orca: OrcaWorkerApi,
  workspaceId?: string
): Promise<ListedSession[]> {
  try {
    const params = workspaceId ? { workspaceId, limit: 50 } : { limit: 50 }
    const res = await orca.host.call('agent.listSessions', params)
    return Array.isArray(res.sessions) ? res.sessions : []
  } catch (err) {
    orca.log(`agent.listSessions failed: ${err instanceof Error ? err.message : String(err)}`)
    return []
  }
}

async function listAgentsSafe(orca: OrcaWorkerApi): Promise<ListedAgent[]> {
  try {
    const res = await orca.host.call('agents.list')
    return Array.isArray(res.agents) ? res.agents : []
  } catch (err) {
    orca.log(`agents.list failed: ${err instanceof Error ? err.message : String(err)}`)
    return []
  }
}

/** Live agent + session pair that is safe to type a compact command into. */
interface VerifiedTarget {
  agent: ListedAgent
  session: ListedSession
}

/**
 * Re-reads Orca's live agent and session lists and confirms that `terminalId` is still the
 * terminal of `sessionId`, that the agent is idle, and that the session process is still
 * running (so we never type into a shell prompt left behind by an exited agent).
 */
export function findVerifiedTarget(
  terminalId: string,
  sessionId: string,
  agents: readonly ListedAgent[],
  sessions: readonly ListedSession[]
): VerifiedTarget | null {
  if (!terminalId || !sessionId) return null
  const agent = agents.find((a) => a.terminalId === terminalId)
  if (!agent || agent.sessionId !== sessionId || !isIdle(agent.state)) return null
  const session = sessions.find((s) => s.sessionId === sessionId)
  if (!session || !session.running) return null
  if (session.agent.toLowerCase() === 'antigravity') return null
  return { agent, session }
}

export default function activate(orca: OrcaWorkerApi): void {
  let cachedSettings: AutoCompactSettings = { ...DEFAULTS }
  let lastRejectedCommand: string | null = null
  const inflight = new Set<string>()

  // Serialize every read-modify-write of persisted state so concurrent compactions
  // (status event + "Check now", or two sessions going idle together) never drop updates.
  let stateQueue: Promise<unknown> = Promise.resolve()
  function updateState<T>(fn: (state: PersistedState) => T | Promise<T>): Promise<T> {
    const run = stateQueue.then(async () => {
      const state = await readState(orca)
      const out = await fn(state)
      await writeState(orca, state)
      return out
    })
    stateQueue = run.catch(() => {})
    return run
  }

  function readerOpts(settings: AutoCompactSettings): { wslUser?: string } {
    return settings.wslHome ? { wslUser: settings.wslHome } : {}
  }

  async function loadSettings(): Promise<AutoCompactSettings> {
    const raw = await orca.settings.get()
    cachedSettings = parseSettings(raw)
    const rawCommand = typeof raw.compactCommand === 'string' ? raw.compactCommand.trim() : ''
    if (rawCommand && rawCommand.toLowerCase() !== 'auto' && !isSafeCompactCommand(rawCommand)) {
      if (lastRejectedCommand !== rawCommand) {
        lastRejectedCommand = rawCommand
        orca.log(
          'Ignoring unsafe compactCommand setting (must be a single-line slash command such as "/compact"); using auto.'
        )
      }
    } else {
      lastRejectedCommand = null
    }
    return cachedSettings
  }

  async function updateStatusBar(settings: AutoCompactSettings, totalCompactions: number): Promise<void> {
    try {
      await orca.host.call('statusBar.update', {
        id: 'auto-compact-status',
        text: settings.enabled ? `Auto-Compact ${formatK(settings.thresholdTokens)}` : 'Auto-Compact Off',
        tone: settings.enabled ? 'neutral' : 'warning',
        tooltip: settings.enabled
          ? `Auto-compacting idle CLI sessions at ${settings.thresholdTokens.toLocaleString()} context tokens (${totalCompactions} run)`
          : 'Auto Compact is paused — click to enable'
      })
    } catch {
      // Status bar is desktop-only; ignore when unavailable.
    }
  }

  async function buildSnapshot(): Promise<Snapshot> {
    const [settings, state, sessions, agents] = await Promise.all([
      loadSettings(),
      readState(orca),
      listSessionsSafe(orca),
      listAgentsSafe(orca)
    ])

    const agentBySession = new Map<string, ListedAgent>()
    for (const a of agents) {
      if (a.sessionId) agentBySession.set(a.sessionId, a)
    }

    const runningCli = sessions.filter((s) => {
      if (!s.running) return false
      const live = agentBySession.get(s.sessionId)
      if (s.agent.toLowerCase() === 'antigravity' && !live?.terminalId) return false
      return true
    })

    const readings = await Promise.all(
      runningCli.map((s) => activeContextReader(s.agent, s.sessionId, s.hostId, readerOpts(settings)))
    )

    const tracked: TrackedSession[] = runningCli.map((s, idx) => {
      const live = agentBySession.get(s.sessionId)
      const ledger = state.bySession[s.sessionId]
      const reading = readings[idx]
      const contextTokens = reading?.contextTokens ?? null
      return {
        sessionId: s.sessionId,
        agent: s.agent,
        title: s.title || s.sessionId,
        contextTokens,
        contextWindow: reading?.contextWindow ?? null,
        estimated: Boolean(reading?.estimated),
        compactCommand: resolveCompactCommand(s.agent, settings.compactCommand),
        terminalId: live?.terminalId ?? null,
        state: live?.state ?? 'unknown',
        compactionCount: ledger?.count ?? 0,
        lastCompactedAt: ledger?.lastCompactedAt ?? null,
        overThreshold: contextTokens !== null && contextTokens >= settings.thresholdTokens
      }
    })
    tracked.sort((a, b) => (b.contextTokens ?? -1) - (a.contextTokens ?? -1))

    return {
      settings,
      sessions: tracked,
      history: state.history,
      totalCompactions: state.totalCompactions
    }
  }

  async function broadcast(): Promise<Snapshot> {
    const snapshot = await buildSnapshot()
    await updateStatusBar(snapshot.settings, snapshot.totalCompactions)
    orca.panels.post('autoCompact.updated', snapshot)
    return snapshot
  }

  async function triggerCompact(args: {
    terminalId: string
    sessionId: string
    tokens: number
    trigger: 'auto' | 'manual'
    settings: AutoCompactSettings
    fallbackTitle?: string
    workspaceId?: string
  }): Promise<boolean> {
    if (!args.terminalId || !args.sessionId) return false
    const lockKey = args.sessionId
    if (inflight.has(lockKey) || inflight.has(`t:${args.terminalId}`)) return false
    inflight.add(lockKey)
    inflight.add(`t:${args.terminalId}`)
    try {
      // Re-verify right before typing: the terminal must still belong to this session,
      // the agent must still be idle, and the session process must still be running.
      const [agents, sessions] = await Promise.all([
        listAgentsSafe(orca),
        listSessionsSafe(orca, args.workspaceId)
      ])
      const target = findVerifiedTarget(args.terminalId, args.sessionId, agents, sessions)
      if (!target) {
        orca.log(`Skipped compact for ${args.terminalId}: terminal is not an idle, running agent session.`)
        return false
      }
      const agentId = target.session.agent
      const title = target.session.title || target.agent.title || args.fallbackTitle || args.sessionId
      const command = resolveCompactCommand(agentId, args.settings.compactCommand)

      let res: { accepted: boolean }
      try {
        res = await orca.host.call('terminal.sendText', {
          terminalId: args.terminalId,
          text: command,
          enter: true
        })
      } catch (err) {
        orca.log(
          `terminal.sendText skipped for ${args.terminalId}: ${err instanceof Error ? err.message : String(err)}`
        )
        return false
      }
      if (!res.accepted) return false

      const now = Date.now()
      await updateState((state) => {
        const prev = state.bySession[args.sessionId]
        state.bySession[args.sessionId] = {
          lastCompactedAt: now,
          lastCompactedTokens: args.tokens,
          count: (prev?.count ?? 0) + 1
        }
        const record: CompactionRecord = {
          at: now,
          sessionId: args.sessionId,
          terminalId: args.terminalId,
          agent: agentId,
          title,
          tokens: args.tokens,
          command,
          trigger: args.trigger
        }
        state.history = [record, ...state.history].slice(0, MAX_HISTORY)
        state.totalCompactions += 1
      })

      orca.log(`Sent ${command} to ${args.terminalId} (${agentId}, ${args.tokens} context tokens, ${args.trigger})`)
      if (args.trigger === 'auto' && args.settings.notifyOnCompact) {
        void orca.host
          .call('notifications.show', {
            title: 'Auto Compact',
            body: `Sent ${command} to ${agentId} at ${formatK(args.tokens)} context tokens.`
          })
          .catch(() => {})
      }
      return true
    } finally {
      inflight.delete(lockKey)
      inflight.delete(`t:${args.terminalId}`)
    }
  }

  async function checkIdleSessions(): Promise<{ compacted: number; snapshot: Snapshot }> {
    const [settings, state, sessions, agents] = await Promise.all([
      loadSettings(),
      readState(orca),
      listSessionsSafe(orca),
      listAgentsSafe(orca)
    ])
    const now = Date.now()
    const sessionById = new Map(sessions.map((s) => [s.sessionId, s]))
    let compacted = 0

    for (const a of agents) {
      if (!a.terminalId || !a.sessionId || !isIdle(a.state)) continue
      const s = sessionById.get(a.sessionId)
      if (!s || !s.running) continue
      if (!agentAllowed(s.agent, settings.agents)) continue
      const reading = await activeContextReader(s.agent, s.sessionId, s.hostId, readerOpts(settings))
      const contextTokens = reading?.contextTokens ?? null
      if (!shouldCompact(contextTokens, state.bySession[s.sessionId], settings, now)) continue
      const sent = await triggerCompact({
        terminalId: a.terminalId,
        sessionId: s.sessionId,
        tokens: contextTokens ?? 0,
        trigger: 'auto',
        settings,
        fallbackTitle: a.title ?? undefined
      })
      if (sent) compacted += 1
    }

    const snapshot = await broadcast()
    return { compacted, snapshot }
  }

  // React to CLI agents finishing a turn in a terminal pane.
  orca.events.on('agent.status.changed', async (payload) => {
    if (!payload.terminalId || !isIdle(payload.state)) return
    const settings = await loadSettings()
    if (!settings.enabled) return

    // Without a sessionId we cannot prove which agent owns the terminal, so do nothing
    // rather than guessing (the old "only running session" fallback could type into the
    // wrong terminal).
    if (!payload.sessionId) return

    const sessions = await listSessionsSafe(orca, payload.workspaceId ?? undefined)
    const matched = sessions.find((s) => s.sessionId === payload.sessionId)
    if (!matched || !matched.running) return
    if (!agentAllowed(matched.agent, settings.agents)) return

    const reading = await activeContextReader(
      matched.agent,
      matched.sessionId,
      matched.hostId,
      readerOpts(settings)
    )
    const contextTokens = reading?.contextTokens ?? null
    const state = await readState(orca)
    if (!shouldCompact(contextTokens, state.bySession[matched.sessionId], settings, Date.now())) {
      return
    }

    const sent = await triggerCompact({
      terminalId: payload.terminalId,
      sessionId: matched.sessionId,
      tokens: contextTokens ?? 0,
      trigger: 'auto',
      settings,
      fallbackTitle: payload.title ?? undefined,
      workspaceId: payload.workspaceId ?? undefined
    })
    if (sent) await broadcast()
  })

  // Inject CLAUDE_CODE_AUTO_COMPACT_WINDOW on Claude Code terminal launches using cached settings.
  orca.hooks.on('agent.launch.before', (event, next) => {
    if (!cachedSettings.enabled || !cachedSettings.injectClaudeEnv) return next(event)
    if (event.agent !== 'claude') return next(event)
    if (event.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW) return next(event)
    return next({
      ...event,
      env: {
        ...event.env,
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(cachedSettings.thresholdTokens)
      }
    })
  })

  // Commands
  orca.commands.register('auto-compact.toggle', async () => {
    const settings = await loadSettings()
    const nextEnabled = !settings.enabled
    await orca.settings.set('enabled', nextEnabled)
    await broadcast()
    return nextEnabled
      ? `Auto Compact enabled (${formatK(settings.thresholdTokens)} context tokens)`
      : 'Auto Compact paused'
  })

  orca.commands.register('auto-compact.checkNow', async () => {
    const { compacted } = await checkIdleSessions()
    return compacted > 0
      ? `Auto Compact compacted ${compacted} idle session(s).`
      : 'No idle sessions over threshold.'
  })

  // Panel handlers
  orca.panels.handle('autoCompact.snapshot', async () => buildSnapshot())

  orca.panels.handle('autoCompact.setEnabled', async ({ enabled }) => {
    await orca.settings.set('enabled', enabled)
    return broadcast()
  })

  orca.panels.handle('autoCompact.setThreshold', async ({ thresholdTokens }) => {
    const clamped = asInt(thresholdTokens, DEFAULTS.thresholdTokens, 20000, 2000000)
    await orca.settings.set('thresholdTokens', clamped)
    return broadcast()
  })

  orca.panels.handle('autoCompact.checkNow', async () => checkIdleSessions())

  orca.panels.handle('autoCompact.compactSession', async ({ terminalId, sessionId }) => {
    const settings = await loadSettings()
    let sent = false
    // Manual compaction requires a known session; triggerCompact re-verifies that the
    // terminal belongs to it and is idle before anything is typed.
    if (typeof terminalId === 'string' && typeof sessionId === 'string' && terminalId && sessionId) {
      const sessions = await listSessionsSafe(orca)
      const matched = sessions.find((s) => s.sessionId === sessionId)
      if (matched) {
        const reading = await activeContextReader(
          matched.agent,
          matched.sessionId,
          matched.hostId,
          readerOpts(settings)
        )
        sent = await triggerCompact({
          terminalId,
          sessionId: matched.sessionId,
          tokens: reading?.contextTokens ?? 0,
          trigger: 'manual',
          settings
        })
      }
    }
    const snapshot = await broadcast()
    return { sent, snapshot }
  })

  orca.panels.handle('autoCompact.clearHistory', async () => {
    await updateState((state) => {
      state.history = []
    })
    return broadcast()
  })

  orca.settings.onDidChange(() => {
    void broadcast()
  })

  void (async () => {
    const [settings, state] = await Promise.all([loadSettings(), readState(orca)])
    await updateStatusBar(settings, state.totalCompactions)
  })()
}
