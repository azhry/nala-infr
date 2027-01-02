import { beforeEach, describe, expect, it } from 'vitest'
import { waitFor } from '@testing-library/react'
import { ShellController, sanitizeShellUiState } from './state'
import { safeAppError } from './ipc'
import {
  connectedStatus,
  contextsPayload,
  deferred,
  fakeIpc,
  namespacesPayload,
} from './testSupport'
import {
  CONNECTION_STATUS_EVENT,
  CONTEXTS_UPDATED_EVENT,
  type ConnectionStatus,
  type ShellUiState,
} from './types'

async function startController(ipc = fakeIpc()): Promise<{
  ipc: ReturnType<typeof fakeIpc>
  controller: ShellController
}> {
  const controller = new ShellController(ipc)
  controller.start()
  await waitFor(() => expect(controller.getSnapshot().ready).toBe(true))
  return { ipc, controller }
}

function savedState(overrides: Partial<ShellUiState> = {}): ShellUiState {
  return {
    last_context: null,
    namespace_selection: null,
    open_tabs: [],
    active_tab_id: null,
    ...overrides,
  }
}

beforeEach(() => {
  sessionStorage.clear()
})

describe('sanitizeShellUiState', () => {
  it('drops unknown kinds, duplicates and mismatched ids, caps at 8, and clears invalid active tabs', () => {
    const kinds = [
      'pods',
      'deployments',
      'stateful_sets',
      'daemon_sets',
      'replica_sets',
      'jobs',
      'cron_jobs',
      'services',
      'endpoints',
    ]
    const rawTabs = [
      ...kinds.map((kind) => ({ id: `kind:${kind}`, kind })),
      { id: 'kind:pods', kind: 'pods' },
      { id: 'kind:widgets', kind: 'widgets' },
      { id: 'wrong-id', kind: 'ingresses' },
    ]
    const parsed = sanitizeShellUiState({
      last_context: '  minikube  ',
      namespace_selection: { kind: 'namespace', name: 'kube-system' },
      open_tabs: rawTabs,
      active_tab_id: 'kind:widgets',
    })
    expect(parsed.changed).toBe(true)
    expect(parsed.state.last_context).toBe('minikube')
    expect(parsed.state.namespace_selection).toEqual({ kind: 'namespace', name: 'kube-system' })
    expect(parsed.state.open_tabs).toHaveLength(8)
    expect(parsed.state.open_tabs.map((tab) => tab.kind)).toEqual(kinds.slice(0, 8))
    expect(parsed.state.active_tab_id).toBeNull()
  })

  it('keeps valid active tabs and All selection, and drops invalid namespaces', () => {
    const raw = {
      last_context: 'ctx-a',
      namespace_selection: { kind: 'all' },
      open_tabs: [{ id: 'kind:pods', kind: 'pods' }],
      active_tab_id: 'kind:pods',
    }
    const parsed = sanitizeShellUiState(raw)
    expect(parsed.state).toEqual(raw)
    expect(parsed.changed).toBe(false)
    expect(
      sanitizeShellUiState({ ...raw, namespace_selection: { kind: 'namespace', name: 'Bad Name' } })
        .state.namespace_selection,
    ).toBeNull()
    expect(
      sanitizeShellUiState({ ...raw, active_tab_id: 'kind:services' }).state.active_tab_id,
    ).toBeNull()
    expect(sanitizeShellUiState(null).state).toEqual({
      last_context: null,
      namespace_selection: null,
      open_tabs: [],
      active_tab_id: null,
    })
  })
})

describe('ShellController restore and persistence', () => {
  it('auto-connects a valid saved context once and restores All without switch_namespace', async () => {
    let connects = 0
    let switches = 0
    const savedCalls: ShellUiState[] = []
    const ipc = fakeIpc({
      listContexts: () => Promise.resolve(contextsPayload(['minikube', 'other'])),
      connectContext: async (context) => {
        connects += 1
        return connectedStatus(context, 'default')
      },
      switchNamespace: async (namespace) => {
        switches += 1
        return connectedStatus('minikube', namespace)
      },
      getShellState: () =>
        Promise.resolve(
          savedState({
            last_context: 'minikube',
            namespace_selection: { kind: 'all' },
            open_tabs: [{ id: 'kind:pods', kind: 'pods' }],
            active_tab_id: 'kind:pods',
          }),
        ),
      saveShellState: (state) => {
        savedCalls.push(state)
        return Promise.resolve(state)
      },
    })
    const { controller } = await startController(ipc)
    await waitFor(() => {
      expect(controller.getSnapshot().connection).toEqual(connectedStatus('minikube', 'default'))
    })
    await waitFor(() => {
      expect(controller.getSnapshot().namespaces).toHaveLength(3)
    })
    expect(connects).toBe(1)
    expect(switches).toBe(0)
    expect(controller.getSnapshot().shell.namespace_selection).toEqual({ kind: 'all' })

    ipc.emit(CONTEXTS_UPDATED_EVENT, contextsPayload(['minikube', 'other']))
    await controller.refreshContexts()
    expect(connects).toBe(1)
    controller.openKindTab('services')
    await controller.flushPersistence()
    expect(savedCalls.at(-1)).toMatchObject({
      last_context: 'minikube',
      namespace_selection: { kind: 'all' },
      open_tabs: [
        { id: 'kind:pods', kind: 'pods' },
        { id: 'kind:services', kind: 'services' },
      ],
      active_tab_id: 'kind:services',
    })
  })

  it.each(['kubeconfig_missing', 'kubeconfig_invalid'] as const)(
    'clears only absent last_context when kubeconfig is %s',
    async (code) => {
      const marker = 'SECRET_MARKER_DO_NOT_RENDER'
      let connects = 0
      const savedCalls: ShellUiState[] = []
      const ipc = fakeIpc({
        listContexts: () => Promise.reject({ code, message: `raw ${marker}` }),
        connectContext: async () => {
          connects += 1
          return connectedStatus()
        },
        getShellState: () =>
          Promise.resolve(
            savedState({
              last_context: 'minikube',
              namespace_selection: { kind: 'namespace', name: 'kube-system' },
              open_tabs: [{ id: 'kind:pods', kind: 'pods' }],
              active_tab_id: 'kind:pods',
            }),
          ),
        saveShellState: (state) => {
          savedCalls.push(state)
          return Promise.resolve(state)
        },
      })
      const { controller } = await startController(ipc)
      const snapshot = controller.getSnapshot()
      expect(snapshot.contextsError).toEqual(safeAppError(code))
      expect(snapshot.contexts).toBeNull()
      expect(snapshot.shell).toEqual({
        last_context: null,
        namespace_selection: { kind: 'namespace', name: 'kube-system' },
        open_tabs: [{ id: 'kind:pods', kind: 'pods' }],
        active_tab_id: 'kind:pods',
      })
      expect(JSON.stringify(snapshot)).not.toContain(marker)
      expect(connects).toBe(0)
      await controller.flushPersistence()
      expect(savedCalls.at(-1)?.last_context).toBeNull()
      expect(savedCalls.at(-1)?.namespace_selection).toEqual({
        kind: 'namespace',
        name: 'kube-system',
      })
    },
  )

  it('does not auto-connect a missing saved context and clears only last_context', async () => {
    let connects = 0
    const ipc = fakeIpc({
      listContexts: () => Promise.resolve(contextsPayload(['other'])),
      connectContext: async () => {
        connects += 1
        return connectedStatus()
      },
      getShellState: () =>
        Promise.resolve(
          savedState({
            last_context: 'gone',
            namespace_selection: { kind: 'all' },
            open_tabs: [{ id: 'kind:services', kind: 'services' }],
            active_tab_id: 'kind:services',
          }),
        ),
    })
    const { controller } = await startController(ipc)
    await controller.flushPersistence()
    expect(connects).toBe(0)
    expect(controller.getSnapshot().shell).toEqual({
      last_context: null,
      namespace_selection: { kind: 'all' },
      open_tabs: [{ id: 'kind:services', kind: 'services' }],
      active_tab_id: 'kind:services',
    })
  })
})

describe('ShellController namespace semantics', () => {
  it('never calls switch_namespace for All and switches concrete namespaces', async () => {
    const calls: string[] = []
    const ipc = fakeIpc({
      getShellState: () =>
        Promise.resolve(
          savedState({
            last_context: 'minikube',
            namespace_selection: { kind: 'all' },
          }),
        ),
      switchNamespace: async (namespace) => {
        calls.push(namespace)
        return connectedStatus('minikube', namespace)
      },
      listNamespaces: () => Promise.resolve(namespacesPayload('minikube', 'default')),
    })
    const { controller } = await startController(ipc)
    await waitFor(() =>
      expect(controller.getSnapshot().connection.state).toBe('connected'),
    )
    await controller.selectNamespace({ kind: 'all' })
    expect(calls).toEqual([])
    expect(controller.getSnapshot().shell.namespace_selection).toEqual({ kind: 'all' })

    await controller.selectNamespace({ kind: 'namespace', name: 'kube-system' })
    expect(calls).toEqual(['kube-system'])
    expect(controller.getSnapshot().connection).toEqual(
      connectedStatus('minikube', 'kube-system'),
    )
    expect(controller.getSnapshot().shell.namespace_selection).toEqual({
      kind: 'namespace',
      name: 'kube-system',
    })

    await controller.selectNamespace({ kind: 'all' })
    expect(calls).toEqual(['kube-system'])
    expect(controller.getSnapshot().shell.namespace_selection).toEqual({ kind: 'all' })
    expect(controller.getSnapshot().connection).toEqual(
      connectedStatus('minikube', 'kube-system'),
    )
  })

  it('applies a saved concrete namespace after connect', async () => {
    const calls: string[] = []
    const ipc = fakeIpc({
      getShellState: () =>
        Promise.resolve(
          savedState({
            last_context: 'minikube',
            namespace_selection: { kind: 'namespace', name: 'kube-system' },
          }),
        ),
      switchNamespace: async (namespace) => {
        calls.push(namespace)
        return connectedStatus('minikube', namespace)
      },
    })
    const { controller } = await startController(ipc)
    await waitFor(() => {
      expect(controller.getSnapshot().shell.namespace_selection).toEqual({
        kind: 'namespace',
        name: 'kube-system',
      })
    })
    expect(calls).toEqual(['kube-system'])
    expect(controller.getSnapshot().connection).toEqual(
      connectedStatus('minikube', 'kube-system'),
    )
  })

  it.each(['namespace_not_found', 'command_invalid'] as const)(
    'falls back to the backend namespace when switch fails with %s',
    async (code) => {
      const ipc = fakeIpc({
        getShellState: () =>
          Promise.resolve(
            savedState({
              last_context: 'minikube',
              namespace_selection: { kind: 'namespace', name: 'kube-system' },
            }),
          ),
        switchNamespace: () => Promise.reject(safeAppError(code)),
      })
      const { controller } = await startController(ipc)
      await waitFor(() => {
        expect(controller.getSnapshot().namespaceNotice).not.toBeNull()
      })
      const snapshot = controller.getSnapshot()
      expect(snapshot.connection).toEqual(connectedStatus('minikube', 'default'))
      expect(snapshot.shell.namespace_selection).toEqual({
        kind: 'namespace',
        name: 'default',
      })
      expect(snapshot.namespaceNotice).toMatchObject({ tone: 'warning' })
      expect(snapshot.namespaceNotice?.message).toContain('Using "default"')
      expect(snapshot.namespacePending).toBeNull()
      await controller.flushPersistence()
      expect(snapshot.shell.namespace_selection).toEqual({
        kind: 'namespace',
        name: 'default',
      })
    },
  )

  it('keeps the actual namespace on transient switch failure and retries actionably', async () => {
    let fail = true
    const ipc = fakeIpc({
      getShellState: () =>
        Promise.resolve(
          savedState({
            last_context: 'minikube',
            namespace_selection: { kind: 'namespace', name: 'kube-system' },
          }),
        ),
      switchNamespace: async (namespace) => {
        if (fail) {
          throw safeAppError('rbac_forbidden')
        }
        return connectedStatus('minikube', namespace)
      },
    })
    const { controller } = await startController(ipc)
    await waitFor(() => {
      expect(controller.getSnapshot().namespaceNotice?.retryNamespace).toBe('kube-system')
    })
    let snapshot = controller.getSnapshot()
    expect(snapshot.connection).toEqual(connectedStatus('minikube', 'default'))
    expect(snapshot.shell.namespace_selection).toEqual({
      kind: 'namespace',
      name: 'default',
    })
    expect(snapshot.namespaceNotice?.tone).toBe('error')

    fail = false
    controller.retryNamespaceSwitch()
    await waitFor(() => {
      expect(controller.getSnapshot().shell.namespace_selection).toEqual({
        kind: 'namespace',
        name: 'kube-system',
      })
    })
    snapshot = controller.getSnapshot()
    expect(snapshot.connection).toEqual(connectedStatus('minikube', 'kube-system'))
    expect(snapshot.namespaceNotice).toBeNull()
  })
})

describe('ShellController stale async response guards', () => {
  it('ignores a stale connect response after a newer connect starts', async () => {
    const first = deferred<ConnectionStatus>()
    const second = deferred<ConnectionStatus>()
    const ipc = fakeIpc({
      listContexts: () => Promise.resolve(contextsPayload(['a', 'b'])),
      connectContext: (context) => (context === 'a' ? first.promise : second.promise),
    })
    const { controller } = await startController(ipc)
    const connectA = controller.connectContext('a')
    const connectB = controller.connectContext('b')
    second.resolve(connectedStatus('b', 'default'))
    await connectB
    await waitFor(() =>
      expect(controller.getSnapshot().connection).toEqual(connectedStatus('b', 'default')),
    )
    first.resolve(connectedStatus('a', 'default'))
    await connectA
    expect(controller.getSnapshot().connection).toEqual(connectedStatus('b', 'default'))
    expect(controller.getSnapshot().shell.last_context).toBe('b')
  })

  it('ignores a stale namespace list from an older connection and stale switch responses', async () => {
    const listA = deferred<ReturnType<typeof namespacesPayload>>()
    const listB = deferred<ReturnType<typeof namespacesPayload>>()
    const switchA = deferred<ConnectionStatus>()
    const switchB = deferred<ConnectionStatus>()
    let listCalls = 0
    const ipc = fakeIpc({
      listContexts: () => Promise.resolve(contextsPayload(['a', 'b'])),
      connectContext: async (context) => connectedStatus(context, 'default'),
      listNamespaces: () => {
        listCalls += 1
        return listCalls === 1 ? listA.promise : listB.promise
      },
      switchNamespace: (namespace) =>
        namespace === 'alpha' ? switchA.promise : switchB.promise,
    })
    const { controller } = await startController(ipc)
    await controller.connectContext('a')
    await waitFor(() =>
      expect(controller.getSnapshot().connection).toEqual(connectedStatus('a', 'default')),
    )
    await waitFor(() => expect(listCalls).toBe(1))
    await controller.connectContext('b')
    await waitFor(() =>
      expect(controller.getSnapshot().connection).toEqual(connectedStatus('b', 'default')),
    )
    await waitFor(() => expect(listCalls).toBe(2))
    listB.resolve(namespacesPayload('b', 'default', ['beta']))
    await waitFor(() =>
      expect(controller.getSnapshot().namespaces.map((ns) => ns.name)).toEqual(['beta']),
    )
    listA.resolve(namespacesPayload('a', 'default', ['alpha']))
    await Promise.resolve()
    expect(controller.getSnapshot().namespaces.map((ns) => ns.name)).toEqual(['beta'])

    const switchToAlpha = controller.selectNamespace({ kind: 'namespace', name: 'alpha' })
    const switchToBeta = controller.selectNamespace({ kind: 'namespace', name: 'beta' })
    switchB.resolve(connectedStatus('b', 'beta'))
    await switchToBeta
    await waitFor(() =>
      expect(controller.getSnapshot().connection).toEqual(connectedStatus('b', 'beta')),
    )
    switchA.resolve(connectedStatus('b', 'alpha'))
    await switchToAlpha
    expect(controller.getSnapshot().connection).toEqual(connectedStatus('b', 'beta'))
    expect(controller.getSnapshot().shell.namespace_selection).toEqual({
      kind: 'namespace',
      name: 'beta',
    })
  })

  it('ignores an older contexts refresh that resolves last', async () => {
    const first = deferred<ReturnType<typeof contextsPayload>>()
    const second = deferred<ReturnType<typeof contextsPayload>>()
    let calls = 0
    const ipc = fakeIpc({
      listContexts: () => {
        calls += 1
        if (calls === 1) {
          return Promise.resolve(contextsPayload(['minikube']))
        }
        return calls === 2 ? first.promise : second.promise
      },
    })
    const { controller } = await startController(ipc)
    const refreshOne = controller.refreshContexts()
    const refreshTwo = controller.refreshContexts()
    second.resolve(contextsPayload(['newer']))
    await refreshTwo
    first.resolve(contextsPayload(['older']))
    await refreshOne
    expect(controller.getSnapshot().contexts?.contexts.map((context) => context.name)).toEqual([
      'newer',
    ])
  })
})

describe('ShellController events and safe errors', () => {
  it('warns on a stale contexts-updated event without killing a live connection', async () => {
    let disconnects = 0
    const ipc = fakeIpc({
      getShellState: () =>
        Promise.resolve(
          savedState({
            last_context: 'minikube',
            namespace_selection: { kind: 'all' },
            open_tabs: [{ id: 'kind:pods', kind: 'pods' }],
            active_tab_id: 'kind:pods',
          }),
        ),
      disconnectContext: async () => {
        disconnects += 1
        return { state: 'disconnected' }
      },
    })
    const { controller } = await startController(ipc)
    await waitFor(() =>
      expect(controller.getSnapshot().connection.state).toBe('connected'),
    )
    ipc.emit(CONTEXTS_UPDATED_EVENT, contextsPayload(['other'], 'other'))
    await waitFor(() => {
      expect(controller.getSnapshot().staleContextsWarning).toContain('minikube')
    })
    const snapshot = controller.getSnapshot()
    expect(snapshot.connection).toEqual(connectedStatus('minikube', 'default'))
    expect(disconnects).toBe(0)
    expect(snapshot.shell.last_context).toBeNull()
    expect(snapshot.shell.open_tabs).toEqual([{ id: 'kind:pods', kind: 'pods' }])
    expect(snapshot.staleContextsWarning).toContain('no longer listed')

    ipc.emit(CONTEXTS_UPDATED_EVENT, contextsPayload(['minikube', 'other'], 'minikube'))
    await waitFor(() => {
      expect(controller.getSnapshot().staleContextsWarning).toBeNull()
    })
    expect(controller.getSnapshot().connection).toEqual(connectedStatus('minikube', 'default'))
  })

  it('normalizes raw IPC failures and error events to fixed safe messages', async () => {
    const marker = 'SECRET_TOKEN_MARKER_DO_NOT_LEAK'
    const ipc = fakeIpc({
      listContexts: () => Promise.resolve(contextsPayload(['minikube'])),
      connectContext: () => Promise.reject(new Error(`raw server error ${marker}`)),
    })
    const { controller } = await startController(ipc)
    await controller.connectContext('minikube')
    const snapshot = controller.getSnapshot()
    expect(snapshot.connection).toEqual({
      state: 'error',
      context: 'minikube',
      error: safeAppError('internal_error'),
    })
    expect(JSON.stringify(snapshot)).not.toContain(marker)

    ipc.emit(CONNECTION_STATUS_EVENT, {
      state: 'error',
      context: 'minikube',
      error: { code: 'api_unreachable', message: `raw ${marker}` },
    })
    await waitFor(() => {
      expect(controller.getSnapshot().connection).toEqual({
        state: 'error',
        context: 'minikube',
        error: safeAppError('api_unreachable'),
      })
    })
    expect(JSON.stringify(controller.getSnapshot())).not.toContain(marker)
  })

  it('handles connecting, reconnecting, disconnect and tab operations as actionable state changes', async () => {
    const connectGate = deferred<ConnectionStatus>()
    const ipc = fakeIpc({
      connectContext: () => connectGate.promise,
      listContexts: () => Promise.resolve(contextsPayload(['minikube'])),
    })
    const { controller } = await startController(ipc)
    expect(controller.getSnapshot().ready).toBe(true)
    const connectPromise = controller.connectContext('minikube')
    expect(controller.getSnapshot().connection).toEqual({
      state: 'connecting',
      context: 'minikube',
    })
    await controller.disconnect()
    connectGate.resolve(connectedStatus('minikube', 'default'))
    await connectPromise
    expect(controller.getSnapshot().connection).toEqual({ state: 'disconnected' })
    expect(controller.getSnapshot().namespaces).toEqual([])

    await controller.connectContext('minikube')
    expect(controller.openKindTab('unknown_kind')).toBeNull()
    expect(controller.openKindTab('pods')).toBe('kind:pods')
    expect(controller.openKindTab('services')).toBe('kind:services')
    controller.activateTab('kind:pods')
    controller.closeTab('kind:pods')
    expect(controller.getSnapshot().shell.open_tabs).toEqual([
      { id: 'kind:services', kind: 'services' },
    ])
    expect(controller.getSnapshot().shell.active_tab_id).toBe('kind:services')

    const reconnecting: ConnectionStatus = {
      state: 'reconnecting',
      context: 'minikube',
      namespace: 'default',
      attempt: 3,
    }
    ipc.emit(CONNECTION_STATUS_EVENT, reconnecting)
    await waitFor(() => {
      expect(controller.getSnapshot().connection).toEqual(reconnecting)
    })
  })
})
