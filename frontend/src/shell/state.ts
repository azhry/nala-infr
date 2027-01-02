import type { UnlistenFn } from '@tauri-apps/api/event'
import { ResourceController } from '../resources/resourceController'
import { isKnownKind, kindTabId } from './catalog'
import { EVENT_NAMES, normalizeError, safeAppError, type ShellIpc } from './ipc'
import {
  DEFAULT_SHELL_UI_STATE,
  type AppError,
  type ConnectionStatus,
  type ContextSummary,
  type ContextsPayload,
  type NamespaceSelection,
  type NamespaceSummary,
  type NamespacesPayload,
  type ShellTab,
  type ShellUiState,
} from './types'

export type NoticeTone = 'info' | 'warning' | 'error'

export type NamespaceNotice = {
  tone: NoticeTone
  message: string
  retryNamespace?: string
}

export type ShellSnapshot = {
  ready: boolean
  shell: ShellUiState
  contexts: ContextsPayload | null
  contextsLoading: boolean
  contextsError: AppError | null
  connection: ConnectionStatus
  namespaces: NamespaceSummary[]
  namespacesLoading: boolean
  namespacesError: AppError | null
  namespacePending: string | null
  namespaceNotice: NamespaceNotice | null
  staleContextsWarning: string | null
  storageNotice: string | null
}

const MAX_OPEN_TABS = 8
const MAX_TEXT_LEN = 512
const MAX_KIND_LEN = 64
const NAMESPACE_PATTERN = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/

function isControlFreeText(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) < 0x20 || value.charCodeAt(index) === 0x7f) {
      return false
    }
  }
  return true
}

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_TEXT_LEN || !isControlFreeText(trimmed)) {
    return null
  }
  return trimmed
}

function validKind(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  if (
    !trimmed ||
    trimmed.length > MAX_KIND_LEN ||
    !/^[a-z0-9_-]+$/.test(trimmed) ||
    !isKnownKind(trimmed)
  ) {
    return null
  }
  return trimmed
}

function validNamespaceName(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const name = value.trim()
  if (!name || name.length > 63 || !NAMESPACE_PATTERN.test(name)) {
    return null
  }
  return name
}

export type SanitizedShellState = {
  state: ShellUiState
  changed: boolean
}

export function sanitizeShellUiState(raw: unknown): SanitizedShellState {
  const input = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const lastContext = cleanText(input.last_context)

  let namespaceSelection: NamespaceSelection | null = null
  if (typeof input.namespace_selection === 'object' && input.namespace_selection !== null) {
    const candidate = input.namespace_selection as Record<string, unknown>
    if (candidate.kind === 'all') {
      namespaceSelection = { kind: 'all' }
    } else if (candidate.kind === 'namespace') {
      const name = validNamespaceName(candidate.name)
      if (name) {
        namespaceSelection = { kind: 'namespace', name }
      }
    }
  }

  const openTabs: ShellTab[] = []
  const seen = new Set<string>()
  if (Array.isArray(input.open_tabs)) {
    for (const rawTab of input.open_tabs) {
      if (openTabs.length >= MAX_OPEN_TABS) {
        break
      }
      if (typeof rawTab !== 'object' || rawTab === null) {
        continue
      }
      const tab = rawTab as Record<string, unknown>
      const kind = validKind(tab.kind)
      if (!kind) {
        continue
      }
      const id = kindTabId(kind)
      if (tab.id !== id || seen.has(kind)) {
        continue
      }
      seen.add(kind)
      openTabs.push({ id, kind })
    }
  }

  let activeTabId: string | null = null
  if (
    typeof input.active_tab_id === 'string' &&
    openTabs.some((tab) => tab.id === input.active_tab_id)
  ) {
    activeTabId = input.active_tab_id
  }

  const state: ShellUiState = {
    last_context: lastContext,
    namespace_selection: namespaceSelection,
    open_tabs: openTabs,
    active_tab_id: activeTabId,
  }
  const changed = !sameShellState(state, input as unknown as ShellUiState)
  return { state, changed }
}

function sameShellState(left: ShellUiState, right: ShellUiState): boolean {
  return (
    left.last_context === right.last_context &&
    JSON.stringify(left.namespace_selection) === JSON.stringify(right.namespace_selection) &&
    JSON.stringify(left.open_tabs) === JSON.stringify(right.open_tabs) &&
    left.active_tab_id === right.active_tab_id
  )
}

function cloneSelection(selection: NamespaceSelection | null): NamespaceSelection | null {
  if (!selection) {
    return null
  }
  return selection.kind === 'all' ? { kind: 'all' } : { kind: 'namespace', name: selection.name }
}

function parseContextsPayload(raw: unknown): ContextsPayload | null {
  if (typeof raw !== 'object' || raw === null) {
    return null
  }
  const payload = raw as Record<string, unknown>
  if (!Array.isArray(payload.contexts)) {
    return null
  }
  const contexts: ContextSummary[] = []
  for (const item of payload.contexts) {
    if (typeof item !== 'object' || item === null) {
      return null
    }
    const entry = item as Record<string, unknown>
    if (typeof entry.name !== 'string' || !entry.name.trim()) {
      return null
    }
    contexts.push({
      name: entry.name,
      cluster: typeof entry.cluster === 'string' ? entry.cluster : '',
      server: typeof entry.server === 'string' ? entry.server : '',
      namespace: typeof entry.namespace === 'string' ? entry.namespace : null,
      is_current: entry.is_current === true,
    })
  }
  return {
    contexts,
    current_context: typeof payload.current_context === 'string' ? payload.current_context : null,
  }
}

function parseNamespacesPayload(raw: unknown): NamespacesPayload | null {
  if (typeof raw !== 'object' || raw === null) {
    return null
  }
  const payload = raw as Record<string, unknown>
  if (
    typeof payload.context !== 'string' ||
    typeof payload.namespace !== 'string' ||
    !Array.isArray(payload.namespaces)
  ) {
    return null
  }
  const namespaces: NamespaceSummary[] = []
  for (const item of payload.namespaces) {
    if (typeof item !== 'object' || item === null) {
      return null
    }
    const entry = item as Record<string, unknown>
    if (typeof entry.name !== 'string' || !entry.name) {
      return null
    }
    namespaces.push({
      name: entry.name,
      status: typeof entry.status === 'string' ? entry.status : null,
    })
  }
  return { context: payload.context, namespace: payload.namespace, namespaces }
}

function parseConnectionStatus(raw: unknown): ConnectionStatus | null {
  if (typeof raw !== 'object' || raw === null) {
    return null
  }
  const status = raw as Record<string, unknown>
  switch (status.state) {
    case 'disconnected':
      return { state: 'disconnected' }
    case 'connecting':
      return typeof status.context === 'string'
        ? { state: 'connecting', context: status.context }
        : null
    case 'connected':
      return typeof status.context === 'string' && typeof status.namespace === 'string'
        ? { state: 'connected', context: status.context, namespace: status.namespace }
        : null
    case 'reconnecting':
      return typeof status.context === 'string' &&
        typeof status.namespace === 'string' &&
        typeof status.attempt === 'number'
        ? {
            state: 'reconnecting',
            context: status.context,
            namespace: status.namespace,
            attempt: status.attempt,
          }
        : null
    case 'error':
      return {
        state: 'error',
        context: typeof status.context === 'string' ? status.context : null,
        error: normalizeError(status.error),
      }
    default:
      return null
  }
}

function liveConnectedContext(connection: ConnectionStatus): string | null {
  return connection.state === 'connected' || connection.state === 'reconnecting'
    ? connection.context
    : null
}

type PendingConnect = {
  epoch: number
  context: string
  selection: NamespaceSelection | null
}

export class ShellController {
  private readonly ipc: ShellIpc
  readonly resources: ResourceController
  private snapshot: ShellSnapshot
  private readonly listeners = new Set<() => void>()
  private unlisteners: UnlistenFn[] = []
  private started = false
  private disposed = false
  private lifecycle = 0
  private hydrated = false
  private autoConnectAttempted = false

  private connectionEpoch = 0
  private pendingConnect: PendingConnect | null = null
  private namespaceSwitchSeq = 0
  private namespacesRequestSeq = 0
  private namespacesLoadedContext: string | null = null
  private namespacesInFlightContext: string | null = null
  private contextsRequestSeq = 0

  private saving = false
  private pendingPersist: ShellUiState | null = null
  private persistWaiters: Array<() => void> = []

  constructor(ipc: ShellIpc) {
    this.ipc = ipc
    this.resources = new ResourceController(ipc)
    this.snapshot = {
      ready: false,
      shell: { ...DEFAULT_SHELL_UI_STATE },
      contexts: null,
      contextsLoading: true,
      contextsError: null,
      connection: { state: 'disconnected' },
      namespaces: [],
      namespacesLoading: false,
      namespacesError: null,
      namespacePending: null,
      namespaceNotice: null,
      staleContextsWarning: null,
      storageNotice: null,
    }
  }

  getSnapshot = (): ShellSnapshot => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  start(): void {
    if (this.started) {
      return
    }
    this.started = true
    this.disposed = false
    this.resources.start()
    const lifecycle = ++this.lifecycle
    void this.initialize(lifecycle)
  }

  dispose(): void {
    this.started = false
    this.disposed = true
    this.hydrated = false
    this.lifecycle += 1
    for (const unlisten of this.unlisteners.splice(0)) {
      unlisten()
    }
    this.resources.dispose()
  }

  private emit(): void {
    if (this.disposed) {
      return
    }
    for (const listener of [...this.listeners]) {
      listener()
    }
  }

  private update(patch: Partial<ShellSnapshot>): void {
    if (this.disposed) {
      return
    }
    this.snapshot = { ...this.snapshot, ...patch }
    if (patch.connection !== undefined) {
      this.resources.setConnection(patch.connection)
    }
    this.emit()
  }

  private updateShell(patch: Partial<ShellUiState>, persist: boolean): void {
    const next = sanitizeShellUiState({ ...this.snapshot.shell, ...patch }).state
    if (sameShellState(next, this.snapshot.shell)) {
      return
    }
    this.snapshot = { ...this.snapshot, shell: next }
    this.emit()
    if (persist) {
      this.queuePersist()
    }
  }

  private queuePersist(): void {
    if (this.disposed || !this.hydrated) {
      return
    }
    this.pendingPersist = this.snapshot.shell
    if (!this.saving) {
      void this.drainPersistence()
    }
  }

  private async drainPersistence(): Promise<void> {
    this.saving = true
    while (this.pendingPersist && !this.disposed) {
      const state = this.pendingPersist
      this.pendingPersist = null
      try {
        await this.ipc.saveShellState(state)
        if (!this.pendingPersist && this.snapshot.storageNotice) {
          this.update({ storageNotice: null })
        }
      } catch (error) {
        if (!this.disposed) {
          this.update({ storageNotice: normalizeError(error).message })
        }
      }
    }
    this.saving = false
    for (const resolve of this.persistWaiters.splice(0)) {
      resolve()
    }
  }

  flushPersistence(): Promise<void> {
    if (!this.saving && !this.pendingPersist) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      this.persistWaiters.push(resolve)
    })
  }

  private async initialize(lifecycle: number): Promise<void> {
    const listenerResults = await Promise.allSettled([
      this.ipc.listen(EVENT_NAMES.connectionStatus, (payload) => {
        if (this.disposed || lifecycle !== this.lifecycle) {
          return
        }
        this.handleConnectionStatusEvent(payload)
      }),
      this.ipc.listen(EVENT_NAMES.contextsUpdated, (payload) => {
        if (this.disposed || lifecycle !== this.lifecycle) {
          return
        }
        this.handleContextsUpdatedEvent(payload)
      }),
    ])
    for (const result of listenerResults) {
      if (result.status === 'fulfilled') {
        if (this.disposed || lifecycle !== this.lifecycle) {
          result.value()
        } else {
          this.unlisteners.push(result.value)
        }
      }
    }
    if (this.disposed || lifecycle !== this.lifecycle) {
      return
    }

    const [shellResult, contextsResult, statusResult] = await Promise.allSettled([
      this.ipc.getShellState(),
      this.ipc.listContexts(),
      this.ipc.connectionStatus(),
    ])
    if (this.disposed || lifecycle !== this.lifecycle) {
      return
    }

    let shellState: ShellUiState = { ...DEFAULT_SHELL_UI_STATE }
    let shellChanged = false
    let contexts: ContextsPayload | null = null
    let contextsError: AppError | null = null
    let storageNotice: string | null = null

    if (shellResult.status === 'fulfilled') {
      const sanitized = sanitizeShellUiState(shellResult.value)
      shellState = sanitized.state
      shellChanged = sanitized.changed
    } else {
      storageNotice = normalizeError(shellResult.reason).message
    }

    if (contextsResult.status === 'fulfilled') {
      const parsed = parseContextsPayload(contextsResult.value)
      if (parsed) {
        contexts = parsed
      } else {
        contextsError = safeAppError('internal_error')
      }
    } else {
      contextsError = normalizeError(contextsResult.reason)
      if (
        (contextsError.code === 'kubeconfig_missing' ||
          contextsError.code === 'kubeconfig_invalid') &&
        shellState.last_context !== null
      ) {
        shellState = { ...shellState, last_context: null }
        shellChanged = true
      }
    }

    let connection: ConnectionStatus = { state: 'disconnected' }
    if (statusResult.status === 'fulfilled') {
      const parsed = parseConnectionStatus(statusResult.value)
      if (parsed) {
        connection = parsed
      }
    }

    this.hydrated = true
    this.snapshot = {
      ...this.snapshot,
      ready: true,
      shell: shellState,
      contexts,
      contextsLoading: false,
      contextsError,
      connection,
      storageNotice,
    }
    this.resources.setConnection(connection)
    this.emit()

    if (shellChanged) {
      this.queuePersist()
    }

    if (connection.state === 'connected') {
      void this.loadNamespaces(connection.context, false)
      return
    }
    if (
      connection.state === 'connecting' ||
      connection.state === 'reconnecting' ||
      connection.state === 'error'
    ) {
      return
    }

    if (contexts && contexts.contexts.length > 0) {
      const saved = shellState.last_context
      if (saved) {
        if (contexts.contexts.some((context) => context.name === saved)) {
          if (!this.autoConnectAttempted) {
            this.autoConnectAttempted = true
            void this.connectContext(saved)
          }
        } else {
          this.updateShell({ last_context: null }, true)
        }
      }
    }
  }

  // ---- Contexts -----------------------------------------------------------

  private applyContextsPayload(payload: ContextsPayload): void {
    const connectedContext = liveConnectedContext(this.snapshot.connection)
    const contextNames = new Set(payload.contexts.map((context) => context.name))
    const connectedMissing = connectedContext !== null && !contextNames.has(connectedContext)

    const saved = this.snapshot.shell.last_context
    const savedMissing = saved !== null && !contextNames.has(saved)

    let staleWarning = this.snapshot.staleContextsWarning
    if (connectedMissing) {
      staleWarning = `Kubeconfig changed: the connected context "${connectedContext}" is no longer listed. The current connection stays active.`
    } else if (connectedContext !== null) {
      staleWarning = null
    }

    this.snapshot = {
      ...this.snapshot,
      contexts: payload,
      contextsLoading: false,
      contextsError: null,
      staleContextsWarning: staleWarning,
    }
    this.emit()

    if (savedMissing) {
      this.updateShell({ last_context: null }, true)
    }
  }

  async refreshContexts(): Promise<void> {
    const seq = ++this.contextsRequestSeq
    this.update({ contextsLoading: true })
    try {
      const raw = await this.ipc.listContexts()
      if (this.disposed || seq !== this.contextsRequestSeq) {
        return
      }
      const payload = parseContextsPayload(raw)
      if (!payload) {
        throw safeAppError('internal_error')
      }
      this.applyContextsPayload(payload)
    } catch (error) {
      if (this.disposed || seq !== this.contextsRequestSeq) {
        return
      }
      const appError = normalizeError(error)
      const connected = liveConnectedContext(this.snapshot.connection) !== null
      const kubeconfigAbsent =
        appError.code === 'kubeconfig_missing' || appError.code === 'kubeconfig_invalid'
      const patch: Partial<ShellSnapshot> = {
        contextsLoading: false,
        contextsError: appError,
      }
      if (kubeconfigAbsent) {
        if (!connected) {
          patch.contexts = null
        } else {
          patch.staleContextsWarning =
            'Kubeconfig could not be refreshed. The current connection stays active.'
        }
      }
      this.update(patch)
      if (kubeconfigAbsent && this.snapshot.shell.last_context !== null) {
        this.updateShell({ last_context: null }, true)
      }
    }
  }

  private handleContextsUpdatedEvent(raw: unknown): void {
    const payload = parseContextsPayload(raw)
    if (!payload) {
      return
    }
    this.applyContextsPayload(payload)
  }

  clearStaleContextsWarning(): void {
    if (this.snapshot.staleContextsWarning !== null) {
      this.update({ staleContextsWarning: null })
    }
  }

  // ---- Connection ---------------------------------------------------------

  async connectContext(contextName: string): Promise<void> {
    const context = contextName.trim()
    if (!context) {
      return
    }
    const epoch = ++this.connectionEpoch
    this.namespaceSwitchSeq += 1
    this.clearNamespacesState()
    this.pendingConnect = {
      epoch,
      context,
      selection: cloneSelection(this.snapshot.shell.namespace_selection),
    }
    this.update({
      connection: { state: 'connecting', context },
      namespacePending: null,
      namespaceNotice: null,
      staleContextsWarning: null,
    })
    this.updateShell({ last_context: context }, true)

    try {
      const raw = await this.ipc.connectContext(context)
      if (this.disposed || epoch !== this.connectionEpoch) {
        return
      }
      const status = parseConnectionStatus(raw)
      if (!status) {
        this.finishConnectError(epoch, context, safeAppError('internal_error'))
        return
      }
      if (status.state === 'connected') {
        if (
          this.pendingConnect &&
          this.pendingConnect.epoch === epoch &&
          this.pendingConnect.context === context
        ) {
          const pending = this.pendingConnect
          this.pendingConnect = null
          this.applyConnectedWithIntent(epoch, pending, status)
        } else if (this.pendingConnect && this.pendingConnect.epoch === epoch) {
          // The backend answered for a different context than requested; keep the UI safe.
          this.finishConnectError(epoch, context, safeAppError('internal_error'))
        } else {
          void this.loadNamespaces(status.context, false)
        }
      } else if (status.state === 'error') {
        this.finishConnectError(epoch, context, status.error)
      } else if (status.state === 'disconnected') {
        this.pendingConnect = null
        this.update({ connection: status })
        this.clearNamespacesState()
      } else {
        this.update({ connection: status })
      }
    } catch (error) {
      if (this.disposed || epoch !== this.connectionEpoch) {
        return
      }
      const appError = normalizeError(error)
      if (appError.code === 'cancelled') {
        if (
          this.pendingConnect?.epoch === epoch &&
          this.snapshot.connection.state === 'connecting'
        ) {
          this.pendingConnect = null
          this.update({ connection: { state: 'disconnected' } })
          this.clearNamespacesState()
        }
        return
      }
      this.finishConnectError(epoch, context, appError)
    }
  }

  private finishConnectError(epoch: number, context: string, error: AppError): void {
    if (this.disposed || epoch !== this.connectionEpoch) {
      return
    }
    if (this.pendingConnect?.epoch === epoch) {
      this.pendingConnect = null
    }
    this.namespaceSwitchSeq += 1
    this.clearNamespacesState()
    this.update({
      connection: { state: 'error', context, error },
      namespacePending: null,
      namespaceNotice: null,
    })
  }

  private applyConnectedWithIntent(
    epoch: number,
    pending: PendingConnect,
    status: Extract<ConnectionStatus, { state: 'connected' }>,
  ): void {
    if (this.disposed || epoch !== this.connectionEpoch) {
      return
    }
    this.update({ connection: status })
    void this.loadNamespaces(status.context, false)

    const selection = pending.selection
    if (selection?.kind === 'all') {
      this.update({
        namespaceNotice: null,
      })
      this.updateShell({ namespace_selection: { kind: 'all' } }, true)
      return
    }
    if (selection?.kind === 'namespace') {
      this.update({ namespaceNotice: null })
      this.updateShell(
        { namespace_selection: { kind: 'namespace', name: status.namespace } },
        true,
      )
      if (selection.name !== status.namespace) {
        void this.performNamespaceSwitch(selection.name, status, true)
      }
      return
    }
    this.update({ namespaceNotice: null })
    this.updateShell(
      { namespace_selection: { kind: 'namespace', name: status.namespace } },
      true,
    )
  }

  private handleConnectionStatusEvent(raw: unknown): void {
    const status = parseConnectionStatus(raw)
    if (!status) {
      return
    }
    const pending = this.pendingConnect

    if (status.state === 'connecting') {
      if (!pending || pending.context !== status.context) {
        return
      }
      this.update({ connection: status })
      return
    }

    if (status.state === 'disconnected') {
      if (pending) {
        return
      }
      this.namespaceSwitchSeq += 1
      this.clearNamespacesState()
      this.update({
        connection: status,
        namespacePending: null,
        staleContextsWarning: null,
      })
      return
    }

    if (status.state === 'connected') {
      if (pending && pending.context !== status.context) {
        return
      }
      if (pending && pending.epoch === this.connectionEpoch) {
        this.pendingConnect = null
        this.applyConnectedWithIntent(pending.epoch, pending, status)
        return
      }
      this.update({ connection: status })
      void this.loadNamespaces(status.context, false)
      this.syncConcreteNamespaceSelection(status.namespace)
      return
    }

    if (status.state === 'reconnecting') {
      if (pending && pending.context !== status.context) {
        return
      }
      if (this.snapshot.connection.state === 'disconnected') {
        return
      }
      this.update({ connection: status })
      this.syncConcreteNamespaceSelection(status.namespace)
      return
    }

    if (status.state === 'error') {
      if (pending) {
        if (status.context !== null && status.context !== pending.context) {
          return
        }
        this.finishConnectError(pending.epoch, pending.context, status.error)
        return
      }
      if (
        this.snapshot.connection.state === 'connected' ||
        this.snapshot.connection.state === 'reconnecting'
      ) {
        return
      }
      this.namespaceSwitchSeq += 1
      this.clearNamespacesState()
      this.update({
        connection: status,
        namespacePending: null,
      })
    }
  }

  private syncConcreteNamespaceSelection(actualNamespace: string): void {
    const selection = this.snapshot.shell.namespace_selection
    if (selection?.kind === 'all') {
      return
    }
    if (selection?.kind === 'namespace' && selection.name === actualNamespace) {
      return
    }
    this.updateShell(
      { namespace_selection: { kind: 'namespace', name: actualNamespace } },
      true,
    )
  }

  async disconnect(): Promise<void> {
    const epoch = ++this.connectionEpoch
    this.pendingConnect = null
    this.namespaceSwitchSeq += 1
    this.clearNamespacesState()
    this.update({
      connection: { state: 'disconnected' },
      namespacePending: null,
      namespaceNotice: null,
      staleContextsWarning: null,
    })
    try {
      const raw = await this.ipc.disconnectContext()
      if (this.disposed || epoch !== this.connectionEpoch) {
        return
      }
      const status = parseConnectionStatus(raw)
      if (status?.state === 'disconnected') {
        this.update({ connection: status })
      }
    } catch {
      // Optimistic local state remains disconnected; no raw error is exposed.
    }
  }

  retryConnection(): Promise<void> | void {
    const connection = this.snapshot.connection
    if (connection.state === 'error') {
      return this.connectContext(
        connection.context ??
          this.snapshot.shell.last_context ??
          this.snapshot.contexts?.current_context ??
          this.snapshot.contexts?.contexts[0]?.name ??
          '',
      )
    }
    if (connection.state === 'connected' || connection.state === 'reconnecting') {
      return this.connectContext(connection.context)
    }
    if (connection.state === 'disconnected') {
      return this.connectContext(
        this.snapshot.shell.last_context ??
          this.snapshot.contexts?.current_context ??
          this.snapshot.contexts?.contexts[0]?.name ??
          '',
      )
    }
    return undefined
  }

  // ---- Namespaces ---------------------------------------------------------

  private clearNamespacesState(): void {
    this.namespacesRequestSeq += 1
    this.namespacesInFlightContext = null
    this.namespacesLoadedContext = null
    this.update({
      namespaces: [],
      namespacesLoading: false,
      namespacesError: null,
    })
  }

  private async loadNamespaces(context: string, force: boolean): Promise<void> {
    if (!force && this.namespacesLoadedContext === context) {
      return
    }
    if (
      !force &&
      this.snapshot.namespacesLoading &&
      this.namespacesInFlightContext === context
    ) {
      return
    }
    const connected = this.snapshot.connection
    if (connected.state !== 'connected' || connected.context !== context) {
      return
    }
    const seq = ++this.namespacesRequestSeq
    this.namespacesInFlightContext = context
    this.update({ namespacesLoading: true, namespacesError: null })
    try {
      const raw = await this.ipc.listNamespaces()
      if (this.disposed || seq !== this.namespacesRequestSeq) {
        return
      }
      const current = this.snapshot.connection
      if (current.state !== 'connected' || current.context !== context) {
        return
      }
      const payload = parseNamespacesPayload(raw)
      if (!payload || payload.context !== context) {
        throw safeAppError('internal_error')
      }
      this.namespacesInFlightContext = null
      this.namespacesLoadedContext = context
      this.update({
        namespaces: payload.namespaces,
        namespacesLoading: false,
        namespacesError: null,
      })
    } catch (error) {
      if (this.disposed || seq !== this.namespacesRequestSeq) {
        return
      }
      const current = this.snapshot.connection
      if (current.state !== 'connected' || current.context !== context) {
        return
      }
      this.namespacesInFlightContext = null
      this.update({
        namespacesLoading: false,
        namespacesError: normalizeError(error),
      })
    }
  }

  retryNamespaces(): void {
    const connection = this.snapshot.connection
    if (connection.state === 'connected') {
      void this.loadNamespaces(connection.context, true)
    }
  }

  async selectNamespace(selection: NamespaceSelection): Promise<void> {
    const connection = this.snapshot.connection
    if (selection.kind === 'all') {
      if (connection.state !== 'connected') {
        return
      }
      this.namespaceSwitchSeq += 1
      this.update({ namespacePending: null, namespaceNotice: null })
      this.updateShell({ namespace_selection: { kind: 'all' } }, true)
      return
    }
    if (connection.state !== 'connected') {
      return
    }
    if (connection.namespace === selection.name) {
      this.namespaceSwitchSeq += 1
      this.update({ namespacePending: null, namespaceNotice: null })
      this.updateShell(
        { namespace_selection: { kind: 'namespace', name: connection.namespace } },
        true,
      )
      return
    }
    await this.performNamespaceSwitch(selection.name, connection, false)
  }

  private async performNamespaceSwitch(
    target: string,
    baseStatus: Extract<ConnectionStatus, { state: 'connected' }>,
    savedRestore: boolean,
  ): Promise<void> {
    const seq = ++this.namespaceSwitchSeq
    const epoch = this.connectionEpoch
    const actualAtStart = baseStatus.namespace
    this.update({ namespacePending: target, namespaceNotice: null })
    try {
      const raw = await this.ipc.switchNamespace(target)
      if (this.disposed || seq !== this.namespaceSwitchSeq || epoch !== this.connectionEpoch) {
        return
      }
      const status = parseConnectionStatus(raw)
      if (!status || status.state !== 'connected' || status.context !== baseStatus.context) {
        throw safeAppError('internal_error')
      }
      this.update({
        connection: status,
        namespacePending: null,
        namespaceNotice: null,
      })
      this.updateShell(
        { namespace_selection: { kind: 'namespace', name: status.namespace } },
        true,
      )
    } catch (error) {
      if (this.disposed || seq !== this.namespaceSwitchSeq || epoch !== this.connectionEpoch) {
        return
      }
      const appError = normalizeError(error)
      if (appError.code === 'cancelled') {
        this.update({ namespacePending: null })
        return
      }
      const currentConnection = this.snapshot.connection
      const actual =
        currentConnection.state === 'connected' ? currentConnection.namespace : actualAtStart
      const failingCodes: string[] = ['namespace_not_found', 'command_invalid']
      if (failingCodes.includes(appError.code)) {
        this.update({
          namespacePending: null,
          namespaceNotice: {
            tone: 'warning',
            message: savedRestore
              ? `Saved namespace "${target}" is not available. Using "${actual}".`
              : `Namespace "${target}" is not available. Using "${actual}".`,
          },
        })
        this.updateShell(
          { namespace_selection: { kind: 'namespace', name: actual } },
          true,
        )
        return
      }
      this.update({
        namespacePending: null,
        namespaceNotice: {
          tone: 'error',
          message: `Could not switch to namespace "${target}". Keeping "${actual}".`,
          retryNamespace: target,
        },
      })
      this.syncConcreteNamespaceSelection(actual)
    }
  }

  retryNamespaceSwitch(): void {
    const target = this.snapshot.namespaceNotice?.retryNamespace
    const connection = this.snapshot.connection
    if (target && connection.state === 'connected') {
      void this.performNamespaceSwitch(target, connection, false)
    }
  }

  dismissNamespaceNotice(): void {
    if (this.snapshot.namespaceNotice !== null) {
      this.update({ namespaceNotice: null })
    }
  }

  // ---- Tabs ---------------------------------------------------------------

  openKindTab(kind: string): string | null {
    if (!isKnownKind(kind)) {
      return null
    }
    const id = kindTabId(kind)
    const tabs = this.snapshot.shell.open_tabs
    const existing = tabs.find((tab) => tab.id === id)
    if (existing) {
      if (this.snapshot.shell.active_tab_id !== id) {
        this.updateShell({ active_tab_id: id }, true)
      }
      return id
    }
    const nextTabs =
      tabs.length >= MAX_OPEN_TABS
        ? [...tabs.slice(tabs.length - (MAX_OPEN_TABS - 1)), { id, kind }]
        : [...tabs, { id, kind }]
    this.updateShell({ open_tabs: nextTabs, active_tab_id: id }, true)
    return id
  }

  activateTab(tabId: string): void {
    if (!this.snapshot.shell.open_tabs.some((tab) => tab.id === tabId)) {
      return
    }
    this.updateShell({ active_tab_id: tabId }, true)
  }

  closeTab(tabId: string): void {
    const tabs = this.snapshot.shell.open_tabs
    const index = tabs.findIndex((tab) => tab.id === tabId)
    if (index < 0) {
      return
    }
    const remaining = tabs.filter((tab) => tab.id !== tabId)
    let active = this.snapshot.shell.active_tab_id
    if (active === tabId) {
      active = remaining[Math.min(index, remaining.length - 1)]?.id ?? null
    }
    this.updateShell({ open_tabs: remaining, active_tab_id: active }, true)
  }

  closeActiveTab(): void {
    const active = this.snapshot.shell.active_tab_id
    if (active) {
      this.closeTab(active)
    }
  }
}
