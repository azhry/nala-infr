import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { FALLBACK_INFO, type AppInfo } from '../appInfo'
import type { ResourceKindId } from './catalog'
import {
  CONTEXTS_UPDATED_EVENT,
  CONNECTION_STATUS_EVENT,
  DEFAULT_SHELL_UI_STATE,
  ERROR_MESSAGES,
  RESOURCE_CACHE_DELTA_EVENT,
  type AppError,
  type ConnectionStatus,
  type ContextsPayload,
  type ErrorCode,
  type NamespacesPayload,
  type ResourceSnapshot,
  type ShellUiState,
} from './types'

export interface ShellIpc {
  appInfo(): Promise<AppInfo>
  listContexts(): Promise<ContextsPayload>
  connectContext(context: string): Promise<ConnectionStatus>
  disconnectContext(): Promise<ConnectionStatus>
  connectionStatus(): Promise<ConnectionStatus>
  listNamespaces(): Promise<NamespacesPayload>
  switchNamespace(namespace: string): Promise<ConnectionStatus>
  getShellState(): Promise<ShellUiState>
  saveShellState(state: ShellUiState): Promise<ShellUiState>
  getResourceSnapshot(kind: ResourceKindId, namespace: string | null): Promise<ResourceSnapshot>
  listen(event: string, handler: (payload: unknown) => void): Promise<UnlistenFn>
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && value in ERROR_MESSAGES
}

export function safeAppError(code: ErrorCode): AppError {
  return { code, message: ERROR_MESSAGES[code] }
}

/**
 * Convert any bridge rejection into a renderer-safe AppError with a fixed message.
 * Raw strings, paths, server details, and credentials are never retained.
 */
export function normalizeError(error: unknown): AppError {
  if (typeof error === 'object' && error !== null) {
    const candidate = error as { code?: unknown }
    if (isErrorCode(candidate.code)) {
      return safeAppError(candidate.code)
    }
  }
  return safeAppError('internal_error')
}

export function createTauriIpc(): ShellIpc {
  return {
    appInfo: () => invoke<AppInfo>('app_info'),
    listContexts: () => invoke<ContextsPayload>('list_contexts'),
    connectContext: (context) => invoke<ConnectionStatus>('connect_context', { context }),
    disconnectContext: () => invoke<ConnectionStatus>('disconnect_context'),
    connectionStatus: () => invoke<ConnectionStatus>('connection_status'),
    listNamespaces: () => invoke<NamespacesPayload>('list_namespaces'),
    switchNamespace: (namespace) => invoke<ConnectionStatus>('switch_namespace', { namespace }),
    getShellState: () => invoke<ShellUiState>('get_shell_state'),
    saveShellState: (state) => invoke<ShellUiState>('save_shell_state', { state }),
    getResourceSnapshot: (kind, namespace) =>
      invoke<ResourceSnapshot>('get_resource_snapshot', { kind, namespace }),
    listen: (event, handler) =>
      listen<unknown>(event, (eventPayload) => {
        handler(eventPayload.payload)
      }),
  }
}

function createPreviewIpc(): ShellIpc {
  let state: ShellUiState = { ...DEFAULT_SHELL_UI_STATE }
  const previewError = (): Promise<never> => Promise.reject(safeAppError('kubeconfig_missing'))
  return {
    appInfo: () => Promise.resolve(FALLBACK_INFO),
    listContexts: previewError,
    connectContext: () => Promise.resolve({ state: 'disconnected' }),
    disconnectContext: () => Promise.resolve({ state: 'disconnected' }),
    connectionStatus: () => Promise.resolve({ state: 'disconnected' }),
    listNamespaces: () => Promise.reject(safeAppError('not_connected')),
    switchNamespace: () => Promise.reject(safeAppError('not_connected')),
    getShellState: () => Promise.resolve(state),
    saveShellState: (next) => {
      state = next
      return Promise.resolve(next)
    },
    getResourceSnapshot: () => Promise.reject(safeAppError('not_connected')),
    listen: () => Promise.resolve(() => undefined),
  }
}

export function createShellIpc(): ShellIpc {
  return isTauri() ? createTauriIpc() : createPreviewIpc()
}

export const EVENT_NAMES = {
  contextsUpdated: CONTEXTS_UPDATED_EVENT,
  connectionStatus: CONNECTION_STATUS_EVENT,
  resourceCacheDelta: RESOURCE_CACHE_DELTA_EVENT,
} as const
