import type { UnlistenFn } from '@tauri-apps/api/event'
import type { ResourceKindId } from '../shell/catalog'
import { EVENT_NAMES, normalizeError, type ShellIpc } from '../shell/ipc'
import type {
  AppError,
  ConnectionStatus,
  ResourceDeltaBatch,
  ResourceDeltaChange,
  ResourceRow,
  ResourceSnapshot,
  ResourceSyncState,
} from '../shell/types'

export const WORKLOAD_KINDS = [
  'pods',
  'deployments',
  'stateful_sets',
  'daemon_sets',
  'replica_sets',
  'jobs',
  'cron_jobs',
] as const

export type WorkloadKindId = (typeof WORKLOAD_KINDS)[number]

export function isWorkloadKind(kind: string): kind is WorkloadKindId {
  return (WORKLOAD_KINDS as readonly string[]).includes(kind)
}

export type ResourceKindView = {
  kind: WorkloadKindId
  syncState: ResourceSyncState
  error: AppError | null
  rows: readonly ResourceRow[]
  hydrated: boolean
  loading: boolean
}

export type ResourceCacheSnapshot = {
  context: string | null
  generation: number | null
  kinds: Record<WorkloadKindId, ResourceKindView>
}

type KindState = {
  rows: Map<string, ResourceRow>
  rowList: readonly ResourceRow[]
  syncState: ResourceSyncState
  error: AppError | null
  hydrated: boolean
  snapshotInFlight: boolean
  requestedInSession: boolean
  requestId: number
  generation: number | null
  lastSequence: number
  buffered: ResourceDeltaBatch[]
}

const SYNC_STATES: readonly ResourceSyncState[] = ['pending', 'syncing', 'synced', 'error']
const DELTA_OPERATIONS = ['added', 'modified', 'deleted'] as const
const RESOURCE_CACHE_VERSION = 1
const RESOURCE_CACHE_KEY = `nala-infr.resource-cache.v${RESOURCE_CACHE_VERSION}`

type PersistedKindCache = {
  generation: number
  sequence: number
  rows: ResourceRow[]
}

type PersistedResourceCache = {
  version: typeof RESOURCE_CACHE_VERSION
  context: string
  generation: number | null
  kinds: Partial<Record<WorkloadKindId, PersistedKindCache>>
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSyncState(value: unknown): value is ResourceSyncState {
  return typeof value === 'string' && (SYNC_STATES as readonly string[]).includes(value)
}

function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function safeError(value: unknown): AppError | null {
  if (value === null || value === undefined) {
    return null
  }
  return normalizeError(value)
}

function parseRow(raw: unknown, expectedKind: WorkloadKindId): ResourceRow | null {
  if (!isObject(raw) || raw.kind !== expectedKind) {
    return null
  }
  if (typeof raw.name !== 'string' || !raw.name || typeof raw.uid !== 'string' || !raw.uid) {
    return null
  }
  const metrics: Record<string, string> = {}
  if (isObject(raw.metrics)) {
    for (const [key, value] of Object.entries(raw.metrics)) {
      if (typeof value === 'string') {
        metrics[key] = value
      }
    }
  }
  return {
    kind: expectedKind,
    name: raw.name,
    namespace: typeof raw.namespace === 'string' ? raw.namespace : null,
    uid: raw.uid,
    status: typeof raw.status === 'string' ? raw.status : null,
    age: typeof raw.age === 'string' ? raw.age : null,
    metrics,
  }
}

function parseSnapshot(raw: unknown): ResourceSnapshot | null {
  if (!isObject(raw)) {
    return null
  }
  const kind = typeof raw.kind === 'string' && isWorkloadKind(raw.kind) ? raw.kind : null
  if (!kind) {
    return null
  }
  if (
    typeof raw.context !== 'string' ||
    !raw.context ||
    !isRevision(raw.generation) ||
    !isRevision(raw.sequence) ||
    !isSyncState(raw.sync_state) ||
    !Array.isArray(raw.rows)
  ) {
    return null
  }
  if (raw.namespace !== null && typeof raw.namespace !== 'string') {
    return null
  }
  const rows: ResourceRow[] = []
  for (const item of raw.rows) {
    const row = parseRow(item, kind)
    if (row) {
      rows.push(row)
    }
  }
  return {
    context: raw.context,
    generation: raw.generation,
    kind,
    namespace: typeof raw.namespace === 'string' ? raw.namespace : null,
    sync_state: raw.sync_state,
    error: safeError(raw.error),
    sequence: raw.sequence,
    rows,
  }
}

function parseBatch(raw: unknown): ResourceDeltaBatch | null {
  if (!isObject(raw)) {
    return null
  }
  const kind = typeof raw.kind === 'string' && isWorkloadKind(raw.kind) ? raw.kind : null
  if (!kind) {
    return null
  }
  if (
    typeof raw.context !== 'string' ||
    !raw.context ||
    !isRevision(raw.generation) ||
    !isRevision(raw.sequence) ||
    !isSyncState(raw.sync_state) ||
    !Array.isArray(raw.changes)
  ) {
    return null
  }
  const changes: ResourceDeltaChange[] = []
  for (const item of raw.changes) {
    if (!isObject(item)) {
      continue
    }
    const operation = item.operation
    if (
      typeof operation !== 'string' ||
      !(DELTA_OPERATIONS as readonly string[]).includes(operation)
    ) {
      continue
    }
    const row = parseRow(item.row, kind)
    if (!row) {
      continue
    }
    changes.push({ operation, row } as ResourceDeltaChange)
  }
  return {
    context: raw.context,
    generation: raw.generation,
    sequence: raw.sequence,
    kind,
    namespace: typeof raw.namespace === 'string' ? raw.namespace : null,
    sync_state: raw.sync_state,
    error: safeError(raw.error),
    changes,
  }
}

function getSessionStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null
  }
}

function parsePersistedCache(raw: unknown): PersistedResourceCache | null {
  if (!isObject(raw) || raw.version !== RESOURCE_CACHE_VERSION) {
    return null
  }
  if (typeof raw.context !== 'string' || !raw.context || !isObject(raw.kinds)) {
    return null
  }
  let generation: number | null = null
  if (raw.generation !== null) {
    if (!isRevision(raw.generation)) {
      return null
    }
    generation = raw.generation
  }
  const kinds: Partial<Record<WorkloadKindId, PersistedKindCache>> = {}
  for (const kind of WORKLOAD_KINDS) {
    const entry = raw.kinds[kind]
    if (entry === undefined) {
      continue
    }
    if (
      !isObject(entry) ||
      !isRevision(entry.generation) ||
      !isRevision(entry.sequence) ||
      !Array.isArray(entry.rows)
    ) {
      return null
    }
    const rows: ResourceRow[] = []
    for (const rawRow of entry.rows) {
      const row = parseRow(rawRow, kind)
      if (!row) {
        return null
      }
      rows.push(row)
    }
    kinds[kind] = {
      generation: entry.generation,
      sequence: entry.sequence,
      rows,
    }
  }
  return {
    version: RESOURCE_CACHE_VERSION,
    context: raw.context,
    generation,
    kinds,
  }
}

function safeStoredRow(row: ResourceRow): ResourceRow {
  const metrics: Record<string, string> = {}
  for (const [key, value] of Object.entries(row.metrics)) {
    if (typeof value === 'string') {
      metrics[key] = value
    }
  }
  return {
    kind: row.kind,
    name: row.name,
    namespace: row.namespace,
    uid: row.uid,
    status: row.status,
    age: row.age,
    metrics,
  }
}

function emptyKindState(): KindState {
  return {
    rows: new Map(),
    rowList: [],
    syncState: 'pending',
    error: null,
    hydrated: false,
    snapshotInFlight: false,
    requestedInSession: false,
    requestId: 0,
    generation: null,
    lastSequence: 0,
    buffered: [],
  }
}

export class ResourceController {
  private readonly ipc: ShellIpc
  private readonly kindStates = new Map<WorkloadKindId, KindState>()
  private snapshot: ResourceCacheSnapshot
  private readonly listeners = new Set<() => void>()
  private disposed = false
  private sessionContext: string | null = null
  private resourcesLive = false
  private sessionToken = 0
  private requestSeq = 0
  private unlisten: UnlistenFn | null = null
  private subscriptionToken = 0
  private subscribePromise: Promise<boolean> | null = null
  private sessionGeneration: number | null = null

  constructor(ipc: ShellIpc) {
    this.ipc = ipc
    for (const kind of WORKLOAD_KINDS) {
      this.kindStates.set(kind, emptyKindState())
    }
    this.snapshot = this.buildSnapshot()
  }

  private buildSnapshot(): ResourceCacheSnapshot {
    const kinds = {} as Record<WorkloadKindId, ResourceKindView>
    for (const kind of WORKLOAD_KINDS) {
      const state = this.kindStates.get(kind) ?? emptyKindState()
      const loading =
        !state.hydrated && (state.syncState === 'pending' || state.syncState === 'syncing')
      kinds[kind] = {
        kind,
        syncState: state.syncState,
        error: state.error,
        rows: state.rowList,
        hydrated: state.hydrated,
        loading,
      }
    }
    return {
      context: this.sessionContext,
      generation: this.sessionGeneration,
      kinds,
    }
  }

  getSnapshot = (): ResourceCacheSnapshot => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(): void {
    if (this.disposed) {
      return
    }
    this.snapshot = this.buildSnapshot()
    for (const listener of [...this.listeners]) {
      listener()
    }
  }

  start(): void {
    this.disposed = false
  }

  dispose(): void {
    if (this.disposed && this.sessionContext === null && !this.unlisten) {
      return
    }
    this.disposed = true
    this.sessionToken += 1
    this.subscriptionToken += 1
    this.sessionContext = null
    this.resourcesLive = false
    this.sessionGeneration = null
    this.subscribePromise = null
    this.teardownSubscription()
    this.resetKindStates()
    this.snapshot = this.buildSnapshot()
  }

  private teardownSubscription(): void {
    const unlisten = this.unlisten
    this.unlisten = null
    if (unlisten) {
      try {
        unlisten()
      } catch {
        // Disposal cleanup is best-effort and never throws into the renderer.
      }
    }
  }

  private resetKindStates(): void {
    for (const kind of WORKLOAD_KINDS) {
      this.kindStates.set(kind, emptyKindState())
    }
  }

  private clearPersistedCache(): void {
    const storage = getSessionStorage()
    if (!storage) {
      return
    }
    try {
      storage.removeItem(RESOURCE_CACHE_KEY)
    } catch {
      // Storage access is best-effort and never breaks the renderer.
    }
  }

  private clearPersistedCacheForOtherContext(context: string): void {
    const storage = getSessionStorage()
    if (!storage) {
      return
    }
    let raw: string | null
    try {
      raw = storage.getItem(RESOURCE_CACHE_KEY)
    } catch {
      return
    }
    if (raw === null) {
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      this.clearPersistedCache()
      return
    }
    const cache = parsePersistedCache(parsed)
    if (!cache || cache.context !== context) {
      this.clearPersistedCache()
    }
  }

  private restorePersistedCache(context: string): boolean {
    const storage = getSessionStorage()
    if (!storage) {
      return false
    }
    let raw: string | null
    try {
      raw = storage.getItem(RESOURCE_CACHE_KEY)
    } catch {
      return false
    }
    if (raw === null) {
      return false
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      this.clearPersistedCache()
      return false
    }
    const cache = parsePersistedCache(parsed)
    if (!cache || cache.context !== context) {
      this.clearPersistedCache()
      return false
    }
    let restoredKind = false
    this.sessionGeneration = cache.generation
    for (const kind of WORKLOAD_KINDS) {
      const entry = cache.kinds[kind]
      if (!entry) {
        continue
      }
      const state = this.ensureKind(kind)
      const rows = new Map<string, ResourceRow>()
      for (const row of entry.rows) {
        rows.set(row.uid, row)
      }
      state.rows = rows
      state.rowList = [...rows.values()]
      state.syncState = 'synced'
      state.error = null
      state.hydrated = true
      state.snapshotInFlight = false
      state.requestedInSession = false
      state.requestId = 0
      state.generation = entry.generation
      state.lastSequence = entry.sequence
      state.buffered = []
      restoredKind = true
    }
    return restoredKind
  }

  private persistCache(): void {
    if (this.disposed || this.sessionContext === null) {
      return
    }
    const storage = getSessionStorage()
    if (!storage) {
      return
    }
    const kinds: Partial<Record<WorkloadKindId, PersistedKindCache>> = {}
    for (const kind of WORKLOAD_KINDS) {
      const state = this.kindStates.get(kind)
      if (!state?.hydrated || state.generation === null) {
        continue
      }
      kinds[kind] = {
        generation: state.generation,
        sequence: state.lastSequence,
        rows: state.rowList.map(safeStoredRow),
      }
    }
    if (Object.keys(kinds).length === 0) {
      return
    }
    const cache: PersistedResourceCache = {
      version: RESOURCE_CACHE_VERSION,
      context: this.sessionContext,
      generation: this.sessionGeneration,
      kinds,
    }
    try {
      storage.setItem(RESOURCE_CACHE_KEY, JSON.stringify(cache))
    } catch {
      // Quota or unavailable storage must never affect live table rendering.
    }
  }

  private markHydratedForRefresh(): void {
    for (const kind of WORKLOAD_KINDS) {
      const state = this.ensureKind(kind)
      state.snapshotInFlight = false
      state.requestedInSession = false
      state.buffered = []
      state.requestId = ++this.requestSeq
      if (state.hydrated) {
        state.syncState = 'syncing'
      } else {
        state.syncState = 'pending'
      }
      state.error = null
    }
  }

  private ensureKind(kind: WorkloadKindId): KindState {
    let state = this.kindStates.get(kind)
    if (!state) {
      state = emptyKindState()
      this.kindStates.set(kind, state)
    }
    return state
  }

  /**
   * Synchronize resource-cache lifecycle with the shell connection state.
   * Namespace changes keep the same context and do not trigger fetches.
   */
  setConnection(connection: ConnectionStatus): void {
    if (this.disposed) {
      return
    }
    if (connection.state === 'connected') {
      if (this.sessionContext === null) {
        this.beginSession(connection.context, true)
        return
      }
      if (this.sessionContext !== connection.context) {
        this.beginSession(connection.context, false)
        return
      }
      if (!this.resourcesLive) {
        this.resourcesLive = true
        this.markHydratedForRefresh()
        this.emit()
        this.ensureSubscribed(this.sessionToken).then((subscribed) => {
          if (subscribed && this.resourcesLive && this.sessionContext === connection.context) {
            this.requestAllKinds(this.sessionToken)
          }
        })
      }
      return
    }

    if (connection.state === 'reconnecting' || connection.state === 'connecting') {
      if (this.sessionContext === connection.context) {
        // Keep cached rows and the active subscription during a same-context reconnect.
        this.resourcesLive = false
        return
      }
      if (connection.state === 'reconnecting' && this.sessionContext === null) {
        this.sessionToken += 1
        this.subscriptionToken += 1
        if (this.restorePersistedCache(connection.context)) {
          this.sessionContext = connection.context
          this.resourcesLive = false
          this.emit()
        }
        return
      }
      if (this.sessionContext === null) {
        this.clearPersistedCacheForOtherContext(connection.context)
        return
      }
      // A different context or an in-progress connection to another context clears old data.
      this.endSession()
      return
    }

    // Disconnected or connection-level error: clear caches and stale subscriptions/tokens.
    if (this.sessionContext !== null || this.unlisten || this.subscribePromise) {
      this.endSession()
    } else {
      this.clearPersistedCache()
    }
  }

  private beginSession(context: string, restore: boolean): void {
    this.sessionToken += 1
    this.subscriptionToken += 1
    this.teardownSubscription()
    this.subscribePromise = null
    this.resetKindStates()
    this.sessionContext = context
    this.sessionGeneration = null
    this.resourcesLive = true
    if (restore) {
      this.restorePersistedCache(context)
    } else {
      this.clearPersistedCache()
    }
    const token = this.sessionToken
    this.emit()
    this.ensureSubscribed(token).then((subscribed) => {
      if (subscribed && token === this.sessionToken && this.resourcesLive) {
        this.requestAllKinds(token)
      }
    })
  }

  private endSession(): void {
    this.sessionToken += 1
    this.subscriptionToken += 1
    this.sessionContext = null
    this.sessionGeneration = null
    this.resourcesLive = false
    this.subscribePromise = null
    this.teardownSubscription()
    this.resetKindStates()
    this.clearPersistedCache()
    this.emit()
  }

  private ensureSubscribed(token: number): Promise<boolean> {
    if (this.unlisten) {
      return Promise.resolve(token === this.sessionToken)
    }
    if (this.subscribePromise) {
      return this.subscribePromise
    }
    const subscriptionToken = ++this.subscriptionToken
    const promise = this.ipc
      .listen(EVENT_NAMES.resourceCacheDelta, (payload) => {
        this.handleDeltaBatch(token, payload)
      })
      .then(
        (unlisten) => {
          if (
            this.disposed ||
            token !== this.sessionToken ||
            subscriptionToken !== this.subscriptionToken
          ) {
            try {
              unlisten()
            } catch {
              // Stale listener cleanup is best-effort.
            }
            return false
          }
          this.unlisten = unlisten
          return true
        },
        () => false,
      )
    this.subscribePromise = promise
    return promise
  }

  private requestAllKinds(token: number): void {
    if (this.disposed || token !== this.sessionToken || !this.resourcesLive) {
      return
    }
    for (const kind of WORKLOAD_KINDS) {
      this.requestSnapshot(kind, token)
    }
  }

  private requestSnapshot(kind: WorkloadKindId, token: number): void {
    const state = this.ensureKind(kind)
    if (
      token !== this.sessionToken ||
      !this.resourcesLive ||
      state.snapshotInFlight ||
      state.requestedInSession
    ) {
      return
    }
    state.requestedInSession = true
    state.snapshotInFlight = true
    state.buffered = []
    const requestId = ++this.requestSeq
    state.requestId = requestId
    Promise.resolve()
      .then(() => this.ipc.getResourceSnapshot(kind, null))
      .then(
        (raw) => {
          this.installSnapshot(kind, token, requestId, raw)
        },
        (error) => {
          this.failSnapshot(kind, token, requestId, error)
        },
      )
  }

  /** Ensure a kind is cached in the current connection session without refetching hydrated data. */
  ensureKindLoaded(kind: WorkloadKindId): void {
    if (
      this.disposed ||
      this.resourcesLive === false ||
      this.sessionContext === null ||
      !isWorkloadKind(kind)
    ) {
      return
    }
    const state = this.ensureKind(kind)
    if (state.hydrated || state.requestedInSession || state.snapshotInFlight) {
      return
    }
    const token = this.sessionToken
    this.ensureSubscribed(token).then((subscribed) => {
      if (subscribed && token === this.sessionToken && this.resourcesLive) {
        this.requestSnapshot(kind, token)
      }
    })
  }

  private installSnapshot(
    kind: WorkloadKindId,
    token: number,
    requestId: number,
    raw: unknown,
  ): void {
    if (this.disposed || token !== this.sessionToken) {
      return
    }
    const state = this.ensureKind(kind)
    if (state.requestId !== requestId || !state.snapshotInFlight) {
      return
    }
    const snapshot = parseSnapshot(raw)
    if (
      !snapshot ||
      snapshot.kind !== kind ||
      snapshot.context !== this.sessionContext ||
      snapshot.namespace !== null
    ) {
      state.snapshotInFlight = false
      state.requestedInSession = true
      state.error = normalizeError({ code: 'internal_error' })
      state.syncState = 'error'
      this.emit()
      return
    }
    if (state.generation !== null && snapshot.generation < state.generation) {
      // Stale generation snapshot: ignore it and keep the already installed cache.
      state.snapshotInFlight = false
      this.emit()
      return
    }

    const rows = new Map<string, ResourceRow>()
    for (const row of snapshot.rows) {
      rows.set(row.uid, row)
    }
    state.rows = rows
    state.rowList = [...rows.values()]
    state.syncState = snapshot.sync_state
    state.error = snapshot.error
    state.hydrated = true
    state.snapshotInFlight = false
    state.requestedInSession = true
    state.generation = snapshot.generation
    state.lastSequence = snapshot.sequence
    this.sessionGeneration = snapshot.generation
    const buffered = state.buffered.splice(0).sort((left, right) => left.sequence - right.sequence)
    for (const batch of buffered) {
      if (
        batch.context !== this.sessionContext ||
        batch.generation !== snapshot.generation ||
        batch.sequence <= state.lastSequence
      ) {
        continue
      }
      this.applyBatchToState(state, batch)
    }
    this.persistCache()
    this.emit()
  }

  private failSnapshot(
    kind: WorkloadKindId,
    token: number,
    requestId: number,
    error: unknown,
  ): void {
    if (this.disposed || token !== this.sessionToken) {
      return
    }
    const state = this.ensureKind(kind)
    if (state.requestId !== requestId || !state.snapshotInFlight) {
      return
    }
    state.snapshotInFlight = false
    state.buffered = []
    state.syncState = 'error'
    state.error = normalizeError(error)
    if (state.hydrated) {
      // Preserve cached rows on refresh/list failure.
      state.requestedInSession = true
    }
    this.emit()
  }

  private applyBatchToState(state: KindState, batch: ResourceDeltaBatch): void {
    let rowsChanged = false
    for (const change of batch.changes) {
      if (change.operation === 'deleted') {
        if (state.rows.delete(change.row.uid)) {
          rowsChanged = true
        }
      } else {
        const existing = state.rows.get(change.row.uid)
        if (
          !existing ||
          existing.name !== change.row.name ||
          existing.namespace !== change.row.namespace ||
          existing.status !== change.row.status ||
          existing.age !== change.row.age ||
          JSON.stringify(existing.metrics) !== JSON.stringify(change.row.metrics)
        ) {
          rowsChanged = true
        }
        state.rows.set(change.row.uid, change.row)
      }
    }
    if (rowsChanged) {
      state.rowList = [...state.rows.values()]
    }
    state.syncState = batch.sync_state
    state.error = batch.error
    state.lastSequence = batch.sequence
  }

  private handleDeltaBatch(token: number, raw: unknown): void {
    if (this.disposed || token !== this.sessionToken) {
      return
    }
    const batch = parseBatch(raw)
    if (!batch) {
      return
    }
    if (this.sessionContext === null || batch.context !== this.sessionContext) {
      return
    }
    if (!isWorkloadKind(batch.kind)) {
      return
    }
    const state = this.ensureKind(batch.kind)
    if (state.snapshotInFlight) {
      state.buffered.push(batch)
      return
    }
    if (state.generation === null || batch.generation !== state.generation) {
      return
    }
    if (batch.sequence <= state.lastSequence) {
      return
    }
    this.applyBatchToState(state, batch)
    this.sessionGeneration = state.generation
    this.persistCache()
    this.emit()
  }
}

export type { ResourceKindId }
