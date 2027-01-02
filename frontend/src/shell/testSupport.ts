import type { UnlistenFn } from '@tauri-apps/api/event'
import type { ResourceKindId } from './catalog'
import type { ShellIpc } from './ipc'
import type {
  ConnectionStatus,
  ContextsPayload,
  NamespacesPayload,
  ResourceDeltaBatch,
  ResourceDeltaChange,
  ResourceRow,
  ResourceSnapshot,
  ResourceSyncState,
  ShellUiState,
} from './types'

export type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export function contextsPayload(
  names: string[],
  current: string | null = names[0] ?? null,
): ContextsPayload {
  return {
    contexts: names.map((name, index) => ({
      name,
      cluster: `cluster-${name}`,
      server: `https://${name}.example.test:6443`,
      namespace: null,
      is_current: name === current && index >= 0,
    })),
    current_context: current,
  }
}

export function namespacesPayload(
  context: string,
  namespace: string,
  names: string[] = [namespace, 'default', 'kube-system'],
): NamespacesPayload {
  return {
    context,
    namespace,
    namespaces: names.map((name) => ({ name, status: 'Active' })),
  }
}

export function resourceRow(
  kind: ResourceKindId,
  overrides: Partial<Omit<ResourceRow, 'kind'>> = {},
): ResourceRow {
  const name = overrides.name ?? `${kind}-row`
  return {
    kind,
    name,
    namespace: 'default',
    uid: `uid-${kind}-${name}`,
    status: null,
    age: null,
    metrics: {},
    ...overrides,
  }
}

export function resourceSnapshot(
  kind: ResourceKindId,
  rows: ResourceRow[] = [],
  overrides: Partial<Omit<ResourceSnapshot, 'kind' | 'rows'>> = {},
): ResourceSnapshot {
  return {
    context: 'minikube',
    generation: 1,
    kind,
    namespace: null,
    sync_state: 'synced',
    error: null,
    sequence: 0,
    rows,
    ...overrides,
  }
}

export function resourceDeltaBatch(
  kind: ResourceKindId,
  changes: ResourceDeltaChange[] = [],
  overrides: Partial<Omit<ResourceDeltaBatch, 'kind' | 'changes'>> = {},
): ResourceDeltaBatch {
  return {
    context: 'minikube',
    generation: 1,
    sequence: 1,
    kind,
    namespace: null,
    sync_state: 'synced',
    error: null,
    changes,
    ...overrides,
  }
}

export function statusErrorSnapshot(
  kind: ResourceKindId,
  syncState: ResourceSyncState,
  rows: ResourceRow[] = [],
  overrides: Partial<Omit<ResourceSnapshot, 'kind' | 'rows' | 'sync_state'>> = {},
): ResourceSnapshot {
  return resourceSnapshot(kind, rows, { sync_state: syncState, ...overrides })
}

export function fakeIpc(overrides: Partial<ShellIpc> = {}): ShellIpc & {
  emit: (event: string, payload: unknown) => void
  listeners: Map<string, Set<(payload: unknown) => void>>
} {
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  const base: ShellIpc = {
    appInfo: () => Promise.resolve({ name: 'Nala Infr', version: '0.1.0-dev' }),
    listContexts: () => Promise.resolve(contextsPayload(['minikube'])),
    connectContext: (context) =>
      Promise.resolve({ state: 'connected', context, namespace: 'default' }),
    disconnectContext: () => Promise.resolve({ state: 'disconnected' }),
    connectionStatus: () => Promise.resolve({ state: 'disconnected' }),
    listNamespaces: () => Promise.resolve(namespacesPayload('minikube', 'default')),
    switchNamespace: (namespace) =>
      Promise.resolve({ state: 'connected', context: 'minikube', namespace }),
    getShellState: () =>
      Promise.resolve({
        last_context: null,
        namespace_selection: null,
        open_tabs: [],
        active_tab_id: null,
      } satisfies ShellUiState),
    saveShellState: (state) => Promise.resolve(state),
    getResourceSnapshot: (kind) => Promise.resolve(resourceSnapshot(kind)),
    listen: (event, handler) => {
      const handlers = listeners.get(event) ?? new Set()
      handlers.add(handler)
      listeners.set(event, handlers)
      const unlisten: UnlistenFn = () => {
        handlers.delete(handler)
      }
      return Promise.resolve(unlisten)
    },
    ...overrides,
  }
  return {
    ...base,
    listeners,
    emit: (event, payload) => {
      for (const handler of [...(listeners.get(event) ?? [])]) {
        handler(payload)
      }
    },
  }
}

export function connectedStatus(
  context = 'minikube',
  namespace = 'default',
): ConnectionStatus {
  return { state: 'connected', context, namespace }
}
