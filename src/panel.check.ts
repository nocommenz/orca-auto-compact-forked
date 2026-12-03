// Scenarios rendered by `orca plugin check` against the real worker on a fresh mock host.
import { defineCheck } from 'orca/testing'

const BASE_RESULTS = {
  'statusBar.update': { ok: true },
  'terminal.sendText': { accepted: true },
  'notifications.show': { delivered: true },
  'workspace.list': { workspaces: [], truncated: false }
}

export default defineCheck({
  empty: {
    results: {
      ...BASE_RESULTS,
      'agent.listSessions': { sessions: [], truncated: false },
      'agents.list': { agents: [] }
    }
  },
  active: {
    settings: { enabled: true, thresholdTokens: 200000, compactCommand: 'auto', agents: '' },
    storage: {
      autoCompactState: {
        bySession: {
          'sess-1': { lastCompactedAt: 1764350000000, lastCompactedTokens: 210000, count: 1 },
          'sess-3': { lastCompactedAt: 1764348000000, lastCompactedTokens: 205000, count: 1 }
        },
        history: [
          {
            at: 1764350000000,
            sessionId: 'sess-1',
            terminalId: 'term-1',
            agent: 'claude',
            title: 'Refactor streaming parser',
            tokens: 210000,
            command: '/compact',
            trigger: 'auto'
          },
          {
            at: 1764348000000,
            sessionId: 'sess-3',
            terminalId: 'term-3',
            agent: 'hermes',
            title: 'Draft API migration plan',
            tokens: 205000,
            command: '/compress',
            trigger: 'auto'
          }
        ],
        totalCompactions: 2
      }
    },
    results: {
      ...BASE_RESULTS,
      'agent.listSessions': {
        sessions: [
          {
            sessionId: 'sess-1',
            agent: 'claude',
            title: 'Refactor streaming parser',
            workspaceId: 'ws-1',
            hostId: 'local',
            branch: 'main',
            createdAt: 1764340000000,
            updatedAt: 1764350100000,
            messageCount: 38,
            totalTokens: 224000,
            running: true
          },
          {
            sessionId: 'sess-2',
            agent: 'codex',
            title: 'Review cache invalidation',
            workspaceId: 'ws-1',
            hostId: 'local',
            branch: 'main',
            createdAt: 1764345000000,
            updatedAt: 1764350200000,
            messageCount: 12,
            totalTokens: 84000,
            running: true
          },
          {
            sessionId: 'sess-3',
            agent: 'hermes',
            title: 'Draft API migration plan',
            workspaceId: 'ws-1',
            hostId: 'local',
            branch: 'main',
            createdAt: 1764346000000,
            updatedAt: 1764350250000,
            messageCount: 18,
            totalTokens: 205000,
            running: true
          }
        ],
        truncated: false
      },
      'agents.list': {
        agents: [
          {
            terminalId: 'term-1',
            title: 'Claude Code',
            agent: 'claude',
            state: 'waiting',
            stateStartedAt: 1764350100000,
            sessionId: 'sess-1'
          },
          {
            terminalId: 'term-2',
            title: 'Codex',
            agent: 'codex',
            state: 'working',
            stateStartedAt: 1764350200000,
            sessionId: 'sess-2'
          },
          {
            terminalId: 'term-3',
            title: 'Hermes',
            agent: 'hermes',
            state: 'waiting',
            stateStartedAt: 1764350250000,
            sessionId: 'sess-3'
          }
        ]
      }
    }
  },
  bots: {
    settings: { enabled: true, thresholdTokens: 200000, botAlerts: true },
    storage: {
      autoCompactState: {
        bySession: {},
        history: [
          {
            at: 1764350000000,
            sessionId: 'ses_orcy',
            terminalId: '',
            agent: 'opencode',
            title: 'Home',
            tokens: 231000,
            command: '/compact',
            trigger: 'alert',
            bot: 'Orcy'
          }
        ],
        totalCompactions: 0
      }
    },
    results: {
      ...BASE_RESULTS,
      'workspace.list': {
        workspaces: [
          {
            id: 'folder:orcy',
            kind: 'folder',
            name: 'Orcy',
            path: '/Users/me/.orca/bots/orcy',
            branch: null,
            hostId: null
          }
        ],
        truncated: false
      },
      'agent.listSessions': {
        sessions: [
          {
            sessionId: 'ses_orcy',
            agent: 'opencode',
            title: 'Home',
            workspaceId: 'folder:orcy',
            hostId: 'local',
            branch: null,
            createdAt: 1764340000000,
            updatedAt: 1764350100000,
            messageCount: 31,
            totalTokens: 409052,
            running: true
          },
          {
            sessionId: 'ses_orcy',
            agent: 'opencode2',
            title: 'Home',
            workspaceId: 'folder:orcy',
            hostId: 'local',
            branch: null,
            createdAt: 1764340000000,
            updatedAt: 1764350100000,
            messageCount: 37,
            totalTokens: 409052,
            running: true
          }
        ],
        truncated: false
      },
      'agents.list': { agents: [] }
    }
  },
  paused: {
    settings: { enabled: false, thresholdTokens: 200000 },
    results: {
      ...BASE_RESULTS,
      'agent.listSessions': { sessions: [], truncated: false },
      'agents.list': { agents: [] }
    }
  }
})
