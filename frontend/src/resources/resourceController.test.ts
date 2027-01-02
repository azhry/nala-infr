import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EVENT_NAMES, safeAppError } from '../shell/ipc'
import {
  connectedStatus,
  deferred,
  fakeIpc,
  resourceDeltaBatch,
  resourceRow,
  resourceSnapshot,
} from '../shell/testSupport'
import {
  ResourceController,
  WORKLOAD_KINDS,
  type WorkloadKindId,
} from './resourceController'

function connected(context = 'minikube', namespace = 'default') {
  return connectedStatus(context, namespace)
}

async function settle() {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve()
  }
}

function startController(ipc = fakeIpc()) {
  const controller = new ResourceController(ipc)
  controller.start()
  controller.setConnection(connected())
  return { controller, ipc }
}

function rowsOf(controller: ResourceController, kind: WorkloadKindId) {
  return controller.getSnapshot().kinds[kind].rows
}

describe('ResourceController', () => {
  beforeEach(() => {
    sessionStorage.clear()
  })

  async function seedPodsCache(
    row = resourceRow('pods', {
      uid: 'uid-cached',
      name: 'cached-pod',
      namespace: 'default',
      status: 'Running',
      age: '5m',
      metrics: { ready: '1/1', restarts: '0' },
    }),
  ) {
    const { controller } = startController(
      fakeIpc({
        getResourceSnapshot: (kind) =>
          Promise.resolve(kind === 'pods' ? resourceSnapshot('pods', [row]) : resourceSnapshot(kind)),
      }),
    )
    await vi.waitFor(() => expect(rowsOf(controller, 'pods')).toHaveLength(1))
    return controller
  }

  it('subscribes to deltas before requesting all canonical snapshots', async () => {
    const unlistenGate = deferred<() => void>()
    const listen = vi.fn((event: string) => {
      expect(event).toBe(EVENT_NAMES.resourceCacheDelta)
      return unlistenGate.promise
    })
    const getResourceSnapshot = vi.fn(
      (kind: WorkloadKindId, namespace: string | null) =>
        new Promise<never>(() => {
          void kind
          void namespace
        }),
    )
    const ipc = fakeIpc({ listen, getResourceSnapshot })
    const controller = new ResourceController(ipc)
    controller.start()
    controller.setConnection(connected())

    await settle()
    expect(listen).toHaveBeenCalledTimes(1)
    expect(getResourceSnapshot).not.toHaveBeenCalled()

    const initial = controller.getSnapshot()
    expect(initial.context).toBe('minikube')
    expect(initial.kinds.pods.loading).toBe(true)
    expect(initial.kinds.pods.syncState).toBe('pending')
    expect(initial.kinds.pods.hydrated).toBe(false)

    unlistenGate.resolve(() => undefined)
    await vi.waitFor(() => expect(getResourceSnapshot).toHaveBeenCalledTimes(WORKLOAD_KINDS.length))
    const requested = getResourceSnapshot.mock.calls.map(([kind, namespace]) => [kind, namespace])
    expect(requested).toEqual(WORKLOAD_KINDS.map((kind) => [kind, null]))
  })

  it('buffers deltas while snapshots are in flight, replays only newer sequences in order, and applies state-only batches', async () => {
    const podSnapshot = deferred<ReturnType<typeof resourceSnapshot>>()
    const getResourceSnapshot = vi.fn((kind: WorkloadKindId) =>
      kind === 'pods' ? podSnapshot.promise : Promise.resolve(resourceSnapshot(kind)),
    )
    const { controller, ipc } = startController(fakeIpc({ getResourceSnapshot }))
    await vi.waitFor(() => expect(getResourceSnapshot).toHaveBeenCalledTimes(WORKLOAD_KINDS.length))

    const base = resourceRow('pods', { uid: 'uid-base', name: 'base', status: 'Running' })
    const second = resourceRow('pods', { uid: 'uid-b', name: 'b', status: 'Pending' })
    const fourth = resourceRow('pods', { uid: 'uid-d', name: 'd', status: 'Running' })

    // Out-of-order batches arrive before the snapshot installs.
    ipc.emit(
      EVENT_NAMES.resourceCacheDelta,
      resourceDeltaBatch(
        'pods',
        [{ operation: 'added', row: fourth }],
        { sequence: 4, sync_state: 'syncing' },
      ),
    )
    ipc.emit(
      EVENT_NAMES.resourceCacheDelta,
      resourceDeltaBatch(
        'pods',
        [{ operation: 'added', row: second }],
        { sequence: 2, sync_state: 'syncing' },
      ),
    )
    ipc.emit(
      EVENT_NAMES.resourceCacheDelta,
      resourceDeltaBatch(
        'pods',
        [{ operation: 'added', row: resourceRow('pods', { uid: 'uid-ignored', name: 'old' }) }],
        { sequence: 1, sync_state: 'synced' },
      ),
    )
    ipc.emit(
      EVENT_NAMES.resourceCacheDelta,
      resourceDeltaBatch(
        'pods',
        [{ operation: 'added', row: resourceRow('pods', { uid: 'uid-wrong-gen', name: 'wrong' }) }],
        { sequence: 3, generation: 2, sync_state: 'synced' },
      ),
    )
    ipc.emit(
      EVENT_NAMES.resourceCacheDelta,
      resourceDeltaBatch(
        'pods',
        [{ operation: 'added', row: resourceRow('pods', { uid: 'uid-wrong-ctx', name: 'wrong' }) }],
        { sequence: 5, context: 'other', sync_state: 'synced' },
      ),
    )

    expect(rowsOf(controller, 'pods')).toHaveLength(0)

    podSnapshot.resolve(
      resourceSnapshot('pods', [base], {
        generation: 1,
        sequence: 1,
        sync_state: 'syncing',
      }),
    )
    await vi.waitFor(() => {
      const view = controller.getSnapshot().kinds.pods
      expect(view.hydrated).toBe(true)
      expect(view.syncState).toBe('syncing')
      expect(view.rows).toHaveLength(3)
    })
    expect(rowsOf(controller, 'pods').map((row) => row.uid)).toEqual([
      'uid-base',
      'uid-b',
      'uid-d',
    ])

    // State-only notice changes sync state/error without changing rows.
    ipc.emit(
      EVENT_NAMES.resourceCacheDelta,
      resourceDeltaBatch('pods', [], {
        sequence: 5,
        sync_state: 'error',
        error: safeAppError('api_unreachable'),
      }),
    )
    let view = controller.getSnapshot().kinds.pods
    expect(view.rows.map((row) => row.uid)).toEqual(['uid-base', 'uid-b', 'uid-d'])
    expect(view.syncState).toBe('error')
    expect(view.error?.code).toBe('api_unreachable')
    expect(view.loading).toBe(false)

    ipc.emit(
      EVENT_NAMES.resourceCacheDelta,
      resourceDeltaBatch('pods', [], { sequence: 6, sync_state: 'syncing' }),
    )
    view = controller.getSnapshot().kinds.pods
    expect(view.syncState).toBe('syncing')
    expect(view.error).toBeNull()
    expect(view.rows).toHaveLength(3)
  })

  it('ignores stale generations, stale sequences, duplicates, irrelevant kinds, and parses only safe fields', async () => {
    const getResourceSnapshot = vi.fn((kind: WorkloadKindId) =>
      Promise.resolve(
        kind === 'pods'
          ? resourceSnapshot(
              'pods',
              [
                {
                  ...resourceRow('pods', { uid: 'uid-a', name: 'a', status: 'Running' }),
                  raw: { data: { password: 'not-for-renderer' } },
                } as ReturnType<typeof resourceRow>,
              ],
              { generation: 2, sequence: 10 },
            )
          : resourceSnapshot(kind),
      ),
    )
    const { controller, ipc } = startController(fakeIpc({ getResourceSnapshot }))
    await vi.waitFor(() => expect(controller.getSnapshot().kinds.pods.hydrated).toBe(true))

    const viewRow = rowsOf(controller, 'pods')[0]
    expect(viewRow).toBeDefined()
    expect('raw' in (viewRow as object)).toBe(false)

    const updated = resourceRow('pods', {
      uid: 'uid-a',
      name: 'a',
      status: 'Failed',
    })
    ipc.emit(
      EVENT_NAMES.resourceCacheDelta,
      resourceDeltaBatch(
        'pods',
        [{ operation: 'added', row: resourceRow('pods', { uid: 'uid-stale-gen' }) }],
        { generation: 1, sequence: 11 },
      ),
    )
    ipc.emit(
      EVENT_NAMES.resourceCacheDelta,
      resourceDeltaBatch(
        'pods',
        [{ operation: 'modified', row: updated }],
        { generation: 2, sequence: 10 },
      ),
    )
    ipc.emit(
      EVENT_NAMES.resourceCacheDelta,
      resourceDeltaBatch(
        'pods',
        [{ operation: 'modified', row: { ...updated, status: 'Modified duplicate' } }],
        { generation: 2, sequence: 10 },
      ),
    )
    ipc.emit(
      EVENT_NAMES.resourceCacheDelta,
      resourceDeltaBatch(
        'services',
        [{ operation: 'added', row: resourceRow('services', { uid: 'uid-service' }) }],
        { sequence: 12 },
      ),
    )
    await settle()
    expect(rowsOf(controller, 'pods')).toHaveLength(1)
    expect(rowsOf(controller, 'pods')[0]?.status).toBe('Running')

    ipc.emit(
      EVENT_NAMES.resourceCacheDelta,
      resourceDeltaBatch(
        'pods',
        [{ operation: 'modified', row: updated }],
        { generation: 2, sequence: 11 },
      ),
    )
    await vi.waitFor(() => expect(rowsOf(controller, 'pods')[0]?.status).toBe('Failed'))

    ipc.emit(
      EVENT_NAMES.resourceCacheDelta,
      resourceDeltaBatch(
        'pods',
        [{ operation: 'modified', row: { ...updated, status: 'Stale sequence' } }],
        { generation: 2, sequence: 11 },
      ),
    )
    await settle()
    expect(rowsOf(controller, 'pods')[0]?.status).toBe('Failed')
  })

  it('merges same-UID rows across namespaces, replaces on modified, and removes on deleted', async () => {
    const row = resourceRow('pods', {
      uid: 'uid-shared',
      name: 'api',
      namespace: 'alpha',
      status: 'Running',
    })
    const { controller, ipc } = startController(
      fakeIpc({
        getResourceSnapshot: (kind) =>
          Promise.resolve(
            kind === 'pods' ? resourceSnapshot('pods', [row]) : resourceSnapshot(kind),
          ),
      }),
    )
    await vi.waitFor(() => expect(controller.getSnapshot().kinds.pods.hydrated).toBe(true))

    const moved = resourceRow('pods', {
      uid: 'uid-shared',
      name: 'api-v2',
      namespace: 'beta',
      status: 'Pending',
    })
    const otherUid = resourceRow('pods', {
      uid: 'uid-other',
      name: 'api',
      namespace: 'beta',
      status: 'Running',
    })
    ipc.emit(
      EVENT_NAMES.resourceCacheDelta,
      resourceDeltaBatch('pods', [{ operation: 'modified', row: moved }], { sequence: 1 }),
    )
    await vi.waitFor(() => {
      const rows = rowsOf(controller, 'pods')
      expect(rows).toHaveLength(1)
      expect(rows[0]?.name).toBe('api-v2')
      expect(rows[0]?.namespace).toBe('beta')
    })

    ipc.emit(
      EVENT_NAMES.resourceCacheDelta,
      resourceDeltaBatch('pods', [{ operation: 'added', row: otherUid }], { sequence: 2 }),
    )
    await vi.waitFor(() => expect(rowsOf(controller, 'pods')).toHaveLength(2))

    ipc.emit(
      EVENT_NAMES.resourceCacheDelta,
      resourceDeltaBatch('pods', [{ operation: 'deleted', row: moved }], { sequence: 3 }),
    )
    await vi.waitFor(() => {
      expect(rowsOf(controller, 'pods').map((item) => item.uid)).toEqual(['uid-other'])
    })
  })

  it('keeps hydrated rows under syncing or error states and distinguishes empty synced from error with zero rows', async () => {
    let podsSnapshot = Promise.resolve(
      resourceSnapshot('pods', [resourceRow('pods', { uid: 'uid-a', name: 'a' })]),
    )
    const getResourceSnapshot = vi.fn((kind: WorkloadKindId) =>
      kind === 'pods' ? podsSnapshot : Promise.resolve(resourceSnapshot(kind, [], { sync_state: 'synced' })),
    )
    const { controller } = startController(fakeIpc({ getResourceSnapshot }))
    await vi.waitFor(() => expect(rowsOf(controller, 'pods')).toHaveLength(1))

    // Healthy hydrated snapshot remains non-loading even when state is syncing.
    const initial = controller.getSnapshot().kinds.pods
    expect(initial.loading).toBe(false)
    expect(initial.hydrated).toBe(true)

    // Failed refresh after hydration preserves rows and reports an error.
    const refresh = deferred<ReturnType<typeof resourceSnapshot>>()
    podsSnapshot = refresh.promise
    controller.setConnection({ state: 'reconnecting', context: 'minikube', namespace: 'default', attempt: 1 })
    controller.setConnection(connected())
    await vi.waitFor(() => expect(getResourceSnapshot.mock.calls.filter(([kind]) => kind === 'pods')).toHaveLength(2))
    expect(rowsOf(controller, 'pods')).toHaveLength(1)
    expect(controller.getSnapshot().kinds.pods.syncState).toBe('syncing')
    expect(controller.getSnapshot().kinds.pods.loading).toBe(false)

    refresh.reject(safeAppError('api_unreachable'))
    await vi.waitFor(() => expect(controller.getSnapshot().kinds.pods.syncState).toBe('error'))
    const failedRefresh = controller.getSnapshot().kinds.pods
    expect(failedRefresh.rows).toHaveLength(1)
    expect(failedRefresh.error?.code).toBe('api_unreachable')
    expect(failedRefresh.loading).toBe(false)

    // Empty synced jobs snapshot is distinct from loading and error.
    const jobs = controller.getSnapshot().kinds.jobs
    expect(jobs.syncState).toBe('synced')
    expect(jobs.rows).toHaveLength(0)
    expect(jobs.error).toBeNull()
    expect(jobs.loading).toBe(false)

    // New controller in a fresh session where initial pods snapshot errors with zero rows.
    sessionStorage.clear()
    const errorController = new ResourceController(
      fakeIpc({
        getResourceSnapshot: () => Promise.reject(safeAppError('rbac_forbidden')),
      }),
    )
    errorController.start()
    errorController.setConnection(connected())
    await vi.waitFor(() => {
      const errorView = errorController.getSnapshot().kinds.pods
      expect(errorView.syncState).toBe('error')
      expect(errorView.error?.code).toBe('rbac_forbidden')
    })
    const zeroError = errorController.getSnapshot().kinds.pods
    expect(zeroError.rows).toHaveLength(0)
    expect(zeroError.loading).toBe(false)
  })

  it('keeps stale rows across reconnect until the new generation snapshot installs', async () => {
    let podsCall = 0
    const secondSnapshot = deferred<ReturnType<typeof resourceSnapshot>>()
    const getResourceSnapshot = vi.fn((kind: WorkloadKindId) => {
      if (kind !== 'pods') {
        return Promise.resolve(resourceSnapshot(kind, [], { generation: 1 }))
      }
      podsCall += 1
      if (podsCall === 1) {
        return Promise.resolve(
          resourceSnapshot(
            'pods',
            [resourceRow('pods', { uid: 'uid-old', name: 'old', status: 'Running' })],
            { generation: 1, sequence: 3 },
          ),
        )
      }
      return secondSnapshot.promise
    })
    const { controller } = startController(fakeIpc({ getResourceSnapshot }))
    await vi.waitFor(() => expect(rowsOf(controller, 'pods')).toHaveLength(1))

    controller.setConnection({ state: 'reconnecting', context: 'minikube', namespace: 'default', attempt: 2 })
    expect(rowsOf(controller, 'pods').map((row) => row.uid)).toEqual(['uid-old'])

    controller.setConnection(connected())
    await vi.waitFor(() => expect(getResourceSnapshot.mock.calls.filter(([kind]) => kind === 'pods')).toHaveLength(2))
    const syncing = controller.getSnapshot().kinds.pods
    expect(syncing.syncState).toBe('syncing')
    expect(syncing.loading).toBe(false)
    expect(syncing.rows.map((row) => row.uid)).toEqual(['uid-old'])

    secondSnapshot.resolve(
      resourceSnapshot(
        'pods',
        [resourceRow('pods', { uid: 'uid-new', name: 'new', status: 'Running' })],
        { generation: 2, sequence: 1 },
      ),
    )
    await vi.waitFor(() => {
      const view = controller.getSnapshot().kinds.pods
      expect(view.rows.map((row) => row.uid)).toEqual(['uid-new'])
      expect(view.syncState).toBe('synced')
    })
    expect(controller.getSnapshot().generation).toBe(2)
  })

  it('clears on context change and disconnect, ignores late old-session snapshots and deltas, and cleans up on dispose', async () => {
    const contextASnapshot = deferred<ReturnType<typeof resourceSnapshot>>()
    let calls = 0
    const getResourceSnapshot = vi.fn((kind: WorkloadKindId) => {
      calls += 1
      if (calls <= WORKLOAD_KINDS.length) {
        if (kind === 'pods') return contextASnapshot.promise
        return Promise.resolve(resourceSnapshot(kind, []))
      }
      return Promise.resolve(
        resourceSnapshot(
          kind,
          kind === 'pods' ? [resourceRow('pods', { uid: 'uid-b', name: 'b' })] : [],
          { context: 'ctx-b', generation: 1 },
        ),
      )
    })
    const ipc = fakeIpc({ getResourceSnapshot })
    const controller = new ResourceController(ipc)
    controller.start()
    controller.setConnection(connected('ctx-a'))
    await vi.waitFor(() => expect(getResourceSnapshot).toHaveBeenCalledTimes(WORKLOAD_KINDS.length))

    expect(ipc.listeners.get(EVENT_NAMES.resourceCacheDelta)?.size).toBe(1)

    // Switch contexts while the old snapshot is still in flight.
    controller.setConnection(connected('ctx-b'))
    expect(controller.getSnapshot().context).toBe('ctx-b')
    expect(rowsOf(controller, 'pods')).toHaveLength(0)
    expect(controller.getSnapshot().kinds.pods.loading).toBe(true)

    contextASnapshot.resolve(
      resourceSnapshot(
        'pods',
        [resourceRow('pods', { uid: 'uid-a', name: 'a' })],
        { context: 'ctx-a', generation: 1 },
      ),
    )
    await vi.waitFor(() => expect(rowsOf(controller, 'pods')).toHaveLength(1))
    expect(rowsOf(controller, 'pods')[0]?.uid).toBe('uid-b')

    // A delta from the old context/session is ignored.
    ipc.emit(
      EVENT_NAMES.resourceCacheDelta,
      resourceDeltaBatch(
        'pods',
        [{ operation: 'added', row: resourceRow('pods', { uid: 'uid-old-ctx', name: 'old' }) }],
        { context: 'ctx-a', sequence: 99 },
      ),
    )
    await settle()
    expect(rowsOf(controller, 'pods').map((row) => row.uid)).toEqual(['uid-b'])

    controller.setConnection({ state: 'disconnected' })
    expect(controller.getSnapshot().context).toBeNull()
    expect(controller.getSnapshot().kinds.pods.syncState).toBe('pending')
    expect(rowsOf(controller, 'pods')).toHaveLength(0)
    expect(ipc.listeners.get(EVENT_NAMES.resourceCacheDelta)?.size).toBe(0)

    controller.setConnection(connected('ctx-b'))
    await vi.waitFor(() => expect(rowsOf(controller, 'pods')).toHaveLength(1))
    controller.dispose()
    expect(ipc.listeners.get(EVENT_NAMES.resourceCacheDelta)?.size).toBe(0)
    expect(controller.getSnapshot().context).toBeNull()
    expect(rowsOf(controller, 'pods')).toHaveLength(0)
  })

  it('restores safe cached rows for the same connected context without loading and revalidates', async () => {
    const rowWithExtras = {
      ...resourceRow('pods', {
        uid: 'uid-cached',
        name: 'cached-pod',
        namespace: 'default',
        status: 'Running',
        age: '5m',
        metrics: { ready: '1/1', restarts: '0' },
      }),
      labels: { secret: 'not-allowed' },
      raw: { data: { password: 'not-for-storage' } },
    }
    const first = await seedPodsCache(rowWithExtras as ReturnType<typeof resourceRow>)
    const storedKey = sessionStorage.key(0)
    expect(storedKey).not.toBeNull()
    const stored = sessionStorage.getItem(storedKey as string) ?? ''
    expect(stored).not.toContain('secret')
    expect(stored).not.toContain('not-for-storage')
    expect(stored).toContain('uid-cached')
    first.dispose()
    expect(sessionStorage.getItem(storedKey as string)).not.toBeNull()

    const freshSnapshot = deferred<ReturnType<typeof resourceSnapshot>>()
    const getResourceSnapshot = vi.fn((kind: WorkloadKindId) =>
      kind === 'pods'
        ? freshSnapshot.promise
        : Promise.resolve(resourceSnapshot(kind)),
    )
    const reloaded = new ResourceController(fakeIpc({ getResourceSnapshot }))
    reloaded.start()
    reloaded.setConnection(connected())

    const restored = reloaded.getSnapshot().kinds.pods
    expect(restored.rows.map((row) => row.uid)).toEqual(['uid-cached'])
    expect(restored.hydrated).toBe(true)
    expect(restored.loading).toBe(false)
    expect(restored.syncState).toBe('synced')
    expect('labels' in (restored.rows[0] as object)).toBe(false)
    expect('raw' in (restored.rows[0] as object)).toBe(false)

    freshSnapshot.resolve(
      resourceSnapshot(
        'pods',
        [
          resourceRow('pods', {
            uid: 'uid-fresh',
            name: 'fresh-pod',
            namespace: 'default',
            status: 'Running',
          }),
        ],
        { generation: 1 },
      ),
    )
    await vi.waitFor(() => {
      const view = reloaded.getSnapshot().kinds.pods
      expect(view.rows.map((row) => row.uid)).toEqual(['uid-fresh'])
      expect(view.syncState).toBe('synced')
    })
    expect(sessionStorage.getItem(storedKey as string)).toContain('uid-fresh')
    reloaded.dispose()
  })

  it('does not restore cache across contexts or when disconnected, and clears stale storage', async () => {
    const live = await seedPodsCache()
    live.setConnection(connected('other-context'))
    expect(rowsOf(live, 'pods')).toHaveLength(0)
    expect(live.getSnapshot().kinds.pods.loading).toBe(true)
    expect(sessionStorage.length).toBe(0)
    live.dispose()

    const first = await seedPodsCache()
    first.dispose()
    const mismatched = new ResourceController(
      fakeIpc({ getResourceSnapshot: () => new Promise<never>(() => undefined) }),
    )
    mismatched.start()
    mismatched.setConnection(connected('other-context'))
    expect(rowsOf(mismatched, 'pods')).toHaveLength(0)
    expect(mismatched.getSnapshot().kinds.pods.loading).toBe(true)
    expect(sessionStorage.length).toBe(0)
    mismatched.dispose()

    const second = await seedPodsCache()
    second.dispose()
    const disconnected = new ResourceController(
      fakeIpc({ getResourceSnapshot: () => new Promise<never>(() => undefined) }),
    )
    disconnected.start()
    disconnected.setConnection({ state: 'disconnected' })
    expect(rowsOf(disconnected, 'pods')).toHaveLength(0)
    expect(sessionStorage.length).toBe(0)
    disconnected.dispose()
  })

  it('ignores and clears invalid stored cache payloads safely', async () => {
    const first = await seedPodsCache()
    const key = sessionStorage.key(0) as string
    first.dispose()

    sessionStorage.setItem(key, '{not-json')
    const malformed = new ResourceController(
      fakeIpc({ getResourceSnapshot: () => new Promise<never>(() => undefined) }),
    )
    malformed.start()
    malformed.setConnection(connected())
    expect(rowsOf(malformed, 'pods')).toHaveLength(0)
    expect(malformed.getSnapshot().kinds.pods.loading).toBe(true)
    expect(sessionStorage.getItem(key)).toBeNull()
    malformed.dispose()

    const second = await seedPodsCache()
    const secondKey = sessionStorage.key(0) as string
    second.dispose()
    sessionStorage.setItem(
      secondKey,
      JSON.stringify({
        version: 1,
        context: 'minikube',
        generation: 1,
        kinds: { pods: { generation: 1, sequence: 0, rows: [{ kind: 'pods', name: '' }] } },
      }),
    )
    const invalidRows = new ResourceController(
      fakeIpc({ getResourceSnapshot: () => new Promise<never>(() => undefined) }),
    )
    invalidRows.start()
    invalidRows.setConnection(connected())
    expect(rowsOf(invalidRows, 'pods')).toHaveLength(0)
    expect(invalidRows.getSnapshot().kinds.pods.loading).toBe(true)
    expect(sessionStorage.getItem(secondKey)).toBeNull()
    invalidRows.dispose()
  })

  it('clears persisted cache on explicit disconnect and connection error', async () => {
    const controller = await seedPodsCache()
    expect(sessionStorage.length).toBe(1)
    controller.setConnection({ state: 'disconnected' })
    expect(rowsOf(controller, 'pods')).toHaveLength(0)
    expect(sessionStorage.length).toBe(0)
    controller.dispose()

    const errorController = await seedPodsCache()
    expect(sessionStorage.length).toBe(1)
    errorController.setConnection({
      state: 'error',
      context: 'minikube',
      error: safeAppError('api_unreachable'),
    })
    expect(rowsOf(errorController, 'pods')).toHaveLength(0)
    expect(sessionStorage.length).toBe(0)
    errorController.dispose()
  })

  it('does not clear persisted cache on dispose', async () => {
    const controller = await seedPodsCache()
    expect(sessionStorage.length).toBe(1)
    controller.dispose()
    expect(sessionStorage.length).toBe(1)
  })

  it('does not fetch snapshots when only the selected namespace changes', async () => {
    const getResourceSnapshot = vi.fn((kind: WorkloadKindId) =>
      Promise.resolve(resourceSnapshot(kind)),
    )
    const { controller } = startController(fakeIpc({ getResourceSnapshot }))
    await vi.waitFor(() => expect(controller.getSnapshot().kinds.pods.hydrated).toBe(true))
    expect(getResourceSnapshot).toHaveBeenCalledTimes(WORKLOAD_KINDS.length)

    controller.setConnection(connected('minikube', 'kube-system'))
    controller.setConnection(connected('minikube', 'default'))
    await settle()
    expect(getResourceSnapshot).toHaveBeenCalledTimes(WORKLOAD_KINDS.length)
  })
})
