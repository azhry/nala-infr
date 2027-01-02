import type { ResourceKindId } from './catalog'

export const CONTEXTS_UPDATED_EVENT = 'cluster:contexts-updated'
export const CONNECTION_STATUS_EVENT = 'cluster:connection-status'
export const RESOURCE_CACHE_DELTA_EVENT = 'resource-cache:delta'

export const ERROR_MESSAGES = {
  kubeconfig_missing: 'Kubeconfig file was not found.',
  kubeconfig_invalid: 'Kubeconfig is invalid.',
  auth_expired: 'Cluster credentials are invalid or expired.',
  api_unreachable: 'Kubernetes API server is unreachable.',
  tls_failure: 'TLS verification with the Kubernetes API server failed.',
  rbac_forbidden: 'Access to the requested Kubernetes resource is forbidden.',
  context_not_found: 'The requested kubeconfig context does not exist.',
  namespace_not_found: 'The requested namespace does not exist.',
  not_connected: 'No cluster context is connected.',
  command_invalid: 'The request contains an invalid value.',
  operation_timeout: 'The Kubernetes operation timed out.',
  cancelled: 'The Kubernetes operation was cancelled.',
  state_storage_failed: 'Shell state could not be read or saved.',
  internal_error: 'An internal error occurred.',
} as const

export type ErrorCode = keyof typeof ERROR_MESSAGES

export type AppError = {
  code: ErrorCode
  message: string
}

export type ContextSummary = {
  name: string
  cluster: string
  server: string
  namespace: string | null
  is_current: boolean
}

export type ContextsPayload = {
  contexts: ContextSummary[]
  current_context: string | null
}

export type NamespaceSummary = {
  name: string
  status: string | null
}

export type NamespacesPayload = {
  context: string
  namespace: string
  namespaces: NamespaceSummary[]
}

export type ConnectionStatus =
  | { state: 'disconnected' }
  | { state: 'connecting'; context: string }
  | { state: 'connected'; context: string; namespace: string }
  | { state: 'reconnecting'; context: string; namespace: string; attempt: number }
  | { state: 'error'; context: string | null; error: AppError }

export type ResourceSyncState = 'pending' | 'syncing' | 'synced' | 'error'

export type ResourceRow = {
  kind: ResourceKindId
  name: string
  namespace: string | null
  uid: string
  status: string | null
  age: string | null
  metrics: Record<string, string>
}

export type ResourceSnapshot = {
  context: string
  generation: number
  kind: ResourceKindId
  namespace: string | null
  sync_state: ResourceSyncState
  error: AppError | null
  sequence: number
  rows: ResourceRow[]
}

export type ResourceDeltaOperation = 'added' | 'modified' | 'deleted'

export type ResourceDeltaChange = {
  operation: ResourceDeltaOperation
  row: ResourceRow
}

export type ResourceDeltaBatch = {
  context: string
  generation: number
  sequence: number
  kind: ResourceKindId
  namespace: string | null
  sync_state: ResourceSyncState
  error: AppError | null
  changes: ResourceDeltaChange[]
}

export type NamespaceSelection =
  | { kind: 'all' }
  | { kind: 'namespace'; name: string }

export type ShellTab = {
  id: string
  kind: string
}

export type ShellUiState = {
  last_context: string | null
  namespace_selection: NamespaceSelection | null
  open_tabs: ShellTab[]
  active_tab_id: string | null
}

export const DEFAULT_SHELL_UI_STATE: ShellUiState = {
  last_context: null,
  namespace_selection: null,
  open_tabs: [],
  active_tab_id: null,
}
