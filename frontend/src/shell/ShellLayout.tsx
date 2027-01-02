import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import {
  KIND_GROUPS,
  isKnownKind,
  kindDefinition,
  kindGroupLabel,
  kindLabel,
  tabDomId,
  type KindGroupId,
  type ResourceKindId,
} from './catalog'
import { CommandPalette } from './CommandPalette'
import { buildPaletteCommands } from './palette'
import { ResourceTable } from '../resource-table/ResourceTable'
import { ResourceTableBenchmark } from '../resource-table/ResourceTableBenchmark'
import { COMMON_RESOURCE_COLUMNS } from '../resource-table/defaultColumns'
import type { ResourceTableRow } from '../resource-table/types'
import { WorkloadPanel } from '../resources/WorkloadPanel'
import { isWorkloadKind, type ResourceCacheSnapshot } from '../resources/resourceController'
import type { ShellController, ShellSnapshot } from './state'
import type { ConnectionStatus, ContextsPayload } from './types'
import './shell.css'

type ShellLayoutProps = {
  controller: ShellController
}

function connectionLabel(status: ConnectionStatus): string {
  switch (status.state) {
    case 'disconnected':
      return 'Disconnected'
    case 'connecting':
      return 'Connecting'
    case 'connected':
      return 'Connected'
    case 'reconnecting':
      return 'Reconnecting'
    case 'error':
      return 'Connection error'
  }
}

function connectionTone(status: ConnectionStatus): string {
  switch (status.state) {
    case 'disconnected':
      return 'neutral'
    case 'connecting':
    case 'reconnecting':
      return 'progress'
    case 'connected':
      return 'positive'
    case 'error':
      return 'danger'
  }
}

function activeWorkloadNamespace(snapshot: ShellSnapshot): string | null {
  const selection = snapshot.shell.namespace_selection
  if (selection?.kind === 'all') {
    return null
  }
  if (selection?.kind === 'namespace') {
    return selection.name
  }
  const connection = snapshot.connection
  if (connection.state === 'connected' || connection.state === 'reconnecting') {
    return connection.namespace
  }
  return null
}

function currentNamespaceLabel(snapshot: ShellSnapshot): string {
  const selection = snapshot.shell.namespace_selection
  const connection = snapshot.connection
  if (connection.state === 'connected') {
    if (selection?.kind === 'all') {
      return 'All namespaces'
    }
    if (selection?.kind === 'namespace') {
      return selection.name
    }
    return connection.namespace
  }
  if (connection.state === 'reconnecting') {
    return selection?.kind === 'all' ? 'All namespaces' : connection.namespace
  }
  return 'No namespace'
}

const RAIL_TARGETS: Record<KindGroupId, ResourceKindId> = {
  workloads: 'pods',
  network: 'services',
  config: 'config_maps',
  storage: 'persistent_volume_claims',
  cluster: 'namespaces',
}

function GroupIcon({ group }: { group: KindGroupId }) {
  return (
    <svg
      className="group-icon"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {group === 'workloads' ? (
        <>
          <rect x="2" y="2" width="5" height="5" rx="0.5" />
          <rect x="9" y="2" width="5" height="5" rx="0.5" />
          <rect x="2" y="9" width="5" height="5" rx="0.5" />
          <rect x="9" y="9" width="5" height="5" rx="0.5" />
        </>
      ) : group === 'network' ? (
        <>
          <circle cx="8" cy="8" r="5.5" />
          <path d="M2.5 8h11M8 2.5c1.8 1.7 2.7 3.5 2.7 5.5S9.8 11.8 8 13.5C6.2 11.8 5.3 10 5.3 8S6.2 4.2 8 2.5Z" />
        </>
      ) : group === 'config' ? (
        <>
          <path d="M3 4h10M3 8h10M3 12h10" />
          <circle cx="6" cy="4" r="1.2" fill="currentColor" stroke="none" />
          <circle cx="10" cy="8" r="1.2" fill="currentColor" stroke="none" />
          <circle cx="5" cy="12" r="1.2" fill="currentColor" stroke="none" />
        </>
      ) : group === 'storage' ? (
        <>
          <ellipse cx="8" cy="3.5" rx="5" ry="2" />
          <path d="M3 3.5v4c0 1.1 2.2 2 5 2s5-.9 5-2v-4M3 7.5v4c0 1.1 2.2 2 5 2s5-.9 5-2v-4" />
        </>
      ) : (
        <>
          <path d="M8 1.8 13.4 4.8v6.4L8 14.2 2.6 11.2V4.8L8 1.8Z" />
          <path d="M2.6 4.8 8 7.8l5.4-3M8 7.8v6.4" />
        </>
      )}
    </svg>
  )
}

function ContextIcon() {
  return (
    <svg
      className="context-icon"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="8" cy="8" r="5.5" />
      <path d="M2.5 8h11M8 2.5c1.8 1.7 2.7 3.5 2.7 5.5S9.8 11.8 8 13.5C6.2 11.8 5.3 10 5.3 8S6.2 4.2 8 2.5Z" />
    </svg>
  )
}

function KindGlyph() {
  return (
    <svg
      className="tab-glyph"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M8 1.8 13.2 4.7v6.6L8 14.2 2.8 11.3V4.7L8 1.8Z" />
      <path d="M2.8 4.7 8 7.6l5.2-2.9M8 7.6v6.6" />
    </svg>
  )
}

// ---- Context switcher -------------------------------------------------------

type ContextSwitcherProps = {
  controller: ShellController
  contexts: ContextsPayload | null
  connection: ConnectionStatus
  connectedContext: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

function ContextSwitcher({
  controller,
  contexts,
  connection,
  connectedContext,
  open,
  onOpenChange,
}: ContextSwitcherProps) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const firstItemRef = useRef<HTMLButtonElement>(null)
  const wasOpenRef = useRef(false)

  useEffect(() => {
    if (open) {
      wasOpenRef.current = true
      firstItemRef.current?.focus()
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false
      triggerRef.current?.focus()
    }
  }, [open])

  const list = contexts?.contexts ?? []
  const activeName =
    connection.state === 'disconnected' ? null : connection.context
  const displayName =
    activeName ??
    (list.length > 0
      ? (contexts?.current_context ?? list[0]?.name ?? 'Select context')
      : 'No context')

  if (list.length === 0) {
    return (
      <span className="context-fallback" title="Active kubeconfig context">
        <ContextIcon />
        <span className="context-name">{displayName}</span>
      </span>
    )
  }

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const menu = menuRef.current
    if (!menu) {
      return
    }
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    if (items.length === 0) {
      return
    }
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      items[(index + 1 + items.length) % items.length]?.focus()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      items[(index - 1 + items.length) % items.length]?.focus()
    } else if (event.key === 'Home') {
      event.preventDefault()
      items[0]?.focus()
    } else if (event.key === 'End') {
      event.preventDefault()
      items[items.length - 1]?.focus()
    } else if (event.key === 'Tab') {
      onOpenChange(false)
    }
  }

  return (
    <div className="context-switcher">
      <button
        ref={triggerRef}
        type="button"
        className="context-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Context: ${displayName}`}
        onClick={() => onOpenChange(!open)}
      >
        <ContextIcon />
        <span className="context-name">{displayName}</span>
        <span className="chevron" aria-hidden="true">
          ▾
        </span>
      </button>
      {open ? (
        <div
          ref={menuRef}
          className="context-menu"
          role="menu"
          aria-label="Kubeconfig contexts"
          onKeyDown={handleMenuKeyDown}
        >
          {list.map((context, index) => {
            const isLive = context.name === connectedContext
            return (
              <button
                key={context.name}
                ref={index === 0 ? firstItemRef : undefined}
                type="button"
                role="menuitem"
                className={`context-menu-item${isLive ? ' is-live' : ''}`}
                onClick={() => {
                  onOpenChange(false)
                  void controller.connectContext(context.name)
                }}
              >
                <span className="context-menu-name">{context.name}</span>
                <span className="context-menu-meta">
                  {isLive ? 'Connected' : context.cluster || 'Context'}
                  {context.namespace ? ` · ${context.namespace}` : ''}
                </span>
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

// ---- Namespace selector -----------------------------------------------------

type NamespaceSelectorProps = {
  controller: ShellController
  snapshot: ShellSnapshot
}

function NamespaceSelector({ controller, snapshot }: NamespaceSelectorProps) {
  const { connection, namespaces, shell, namespacePending } = snapshot
  if (connection.state !== 'connected' && connection.state !== 'reconnecting') {
    return null
  }

  const actual = connection.namespace
  const selectedConcrete =
    shell.namespace_selection?.kind === 'namespace' ? shell.namespace_selection.name : null
  const optionNames = Array.from(
    new Set([
      actual,
      ...namespaces.map((namespace) => namespace.name),
      ...(selectedConcrete ? [selectedConcrete] : []),
    ]),
  ).sort((left, right) => left.localeCompare(right))

  const selectionValue = shell.namespace_selection?.kind === 'all' ? '__all__' : (selectedConcrete ?? actual)
  const value =
    connection.state === 'connected' && selectionValue === '__all__' ? '__all__' : actual

  return (
    <label className="namespace-picker">
      <span className="sr-only">Namespace</span>
      <span className="select-wrap">
        <select
          className="namespace-select"
          aria-label="Namespace"
          value={value}
          disabled={connection.state !== 'connected' || namespacePending !== null}
          aria-busy={namespacePending !== null || snapshot.namespacesLoading}
          onChange={(event) => {
            const next = event.target.value
            if (next === '__all__') {
              void controller.selectNamespace({ kind: 'all' })
            } else {
              void controller.selectNamespace({ kind: 'namespace', name: next })
            }
          }}
        >
          <option value="__all__">All namespaces</option>
          {optionNames.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <span className="chevron select-chevron" aria-hidden="true">
          ▾
        </span>
      </span>
    </label>
  )
}

// ---- Connection state panel -------------------------------------------------

type StatePanelProps = {
  controller: ShellController
  snapshot: ShellSnapshot
  onChangeContext: () => void
}

function StatePanel({ controller, snapshot, onChangeContext }: StatePanelProps) {
  const {
    contexts,
    contextsError,
    contextsLoading,
    connection,
    shell,
  } = snapshot
  const contextList = contexts?.contexts ?? []
  const retryTarget =
    connection.state === 'error'
      ? (connection.context ??
        shell.last_context ??
        contexts?.current_context ??
        contextList[0]?.name ??
        null)
      : null

  if (!snapshot.ready) {
    return (
      <section className="state-panel" aria-labelledby="shell-state-title">
        <h2 id="shell-state-title">Loading workspace…</h2>
        <p role="status">Restoring shell state.</p>
      </section>
    )
  }

  if (connection.state === 'connecting') {
    return (
      <section className="state-panel" aria-labelledby="shell-state-title" aria-busy="true">
        <p className="state-eyebrow">Connecting</p>
        <h2 id="shell-state-title">Connecting to {connection.context}…</h2>
        <p className="state-detail">Waiting for the Kubernetes API server to respond.</p>
        <div
          className="progress-track"
          role="progressbar"
          aria-label="Connecting"
          aria-valuetext={`Connecting to ${connection.context}`}
        >
          <div className="progress-bar" />
        </div>
        <div className="state-actions">
          <button type="button" className="button" onClick={() => void controller.disconnect()}>
            Cancel
          </button>
        </div>
      </section>
    )
  }

  if (connection.state === 'reconnecting') {
    return (
      <section className="state-panel" aria-labelledby="shell-state-title" aria-busy="true">
        <p className="state-eyebrow state-eyebrow-warning">Reconnecting</p>
        <h2 id="shell-state-title">Reconnecting to {connection.context}…</h2>
        <p className="state-detail">
          The connection was interrupted. Reconnecting, attempt {connection.attempt}.
        </p>
        <div className="state-actions">
          <button
            type="button"
            className="button button-primary"
            onClick={() => controller.retryConnection()}
          >
            Retry now
          </button>
          <button type="button" className="button" onClick={() => void controller.disconnect()}>
            Disconnect
          </button>
        </div>
      </section>
    )
  }

  if (connection.state === 'error') {
    return (
      <section className="state-panel" aria-labelledby="shell-state-title">
        <p className="state-eyebrow state-eyebrow-danger">Connection error</p>
        <h2 id="shell-state-title">Connection failed</h2>
        {connection.context ? (
          <p className="state-detail">
            Context: <code>{connection.context}</code>
          </p>
        ) : null}
        <p className="state-error-message" role="alert">
          {connection.error.message}
        </p>
        <div className="state-actions">
          <button
            type="button"
            className="button button-primary"
            disabled={retryTarget === null}
            onClick={() => controller.retryConnection()}
          >
            Retry
          </button>
          {contextList.length > 0 ? (
            <button type="button" className="button" onClick={onChangeContext}>
              Change context
            </button>
          ) : null}
          <button
            type="button"
            className="button"
            disabled={contextsLoading}
            onClick={() => void controller.refreshContexts()}
          >
            {contextsLoading ? 'Refreshing contexts…' : 'Refresh contexts'}
          </button>
          <button type="button" className="button" onClick={() => void controller.disconnect()}>
            Dismiss
          </button>
        </div>
      </section>
    )
  }

  // Disconnected / first-run
  if (contextsError) {
    const kubeconfigMissing = contextsError.code === 'kubeconfig_missing'
    const kubeconfigInvalid = contextsError.code === 'kubeconfig_invalid'
    return (
      <section className="state-panel" aria-labelledby="shell-state-title">
        <p className="state-eyebrow">
          {kubeconfigMissing || kubeconfigInvalid ? 'Get started' : 'Unavailable'}
        </p>
        <h2 id="shell-state-title">
          {kubeconfigMissing
            ? 'Kubernetes configuration not found'
            : kubeconfigInvalid
              ? 'Kubeconfig is invalid'
              : 'Could not load contexts'}
        </h2>
        {kubeconfigMissing ? (
          <>
            <p className="state-detail">
              Nala Infr reads cluster access from <code>~/.kube/config</code> or the file path in
              the <code>KUBECONFIG</code> environment variable.
            </p>
            <p className="state-detail">
              Add a kubeconfig with at least one context, then refresh contexts.
            </p>
          </>
        ) : null}
        {kubeconfigInvalid ? (
          <>
            <p className="state-detail">
              Nala Infr could not read any contexts from <code>~/.kube/config</code> or the file
              path in the <code>KUBECONFIG</code> environment variable.
            </p>
            <p className="state-detail">Fix the kubeconfig file, then refresh contexts.</p>
          </>
        ) : null}
        <p className="state-error-message" role="alert">
          {contextsError.message}
        </p>
        <div className="state-actions">
          <button
            type="button"
            className="button button-primary"
            disabled={contextsLoading}
            onClick={() => void controller.refreshContexts()}
          >
            {contextsLoading ? 'Refreshing contexts…' : 'Refresh contexts'}
          </button>
        </div>
      </section>
    )
  }

  if (!contexts) {
    return (
      <section className="state-panel" aria-labelledby="shell-state-title" aria-busy={contextsLoading}>
        <p className="state-eyebrow">Get started</p>
        <h2 id="shell-state-title">Loading contexts…</h2>
        <p className="state-detail" role="status">
          Reading available kubeconfig contexts.
        </p>
      </section>
    )
  }

  if (contextList.length === 0) {
    return (
      <section className="state-panel" aria-labelledby="shell-state-title">
        <p className="state-eyebrow">Get started</p>
        <h2 id="shell-state-title">No contexts found</h2>
        <p className="state-detail">
          Your kubeconfig does not define any contexts. Add a context to{' '}
          <code>~/.kube/config</code> or the file path in <code>KUBECONFIG</code>, then refresh
          contexts.
        </p>
        <div className="state-actions">
          <button
            type="button"
            className="button button-primary"
            disabled={contextsLoading}
            onClick={() => void controller.refreshContexts()}
          >
            {contextsLoading ? 'Refreshing contexts…' : 'Refresh contexts'}
          </button>
        </div>
      </section>
    )
  }

  return (
    <section className="state-panel" aria-labelledby="shell-state-title">
      <p className="state-eyebrow">Get started</p>
      <h2 id="shell-state-title">Connect to a cluster</h2>
      <p className="state-detail">Choose a kubeconfig context to connect.</p>
      <ul className="context-list">
        {contextList.map((context) => (
          <li key={context.name} className="context-row">
            <div className="context-row-info">
              <span className="context-row-name">{context.name}</span>
              <span className="context-row-meta">
                {context.cluster}
                {context.server ? ` · ${context.server}` : ''}
              </span>
              {context.namespace ? (
                <span className="context-row-meta">Default namespace: {context.namespace}</span>
              ) : null}
            </div>
            <div className="context-row-actions">
              {context.is_current ? <span className="tag">Current</span> : null}
              <button
                type="button"
                className="button button-primary"
                aria-label={`Connect to ${context.name}`}
                onClick={() => void controller.connectContext(context.name)}
              >
                Connect
              </button>
            </div>
          </li>
        ))}
      </ul>
      <div className="state-actions">
        <button
          type="button"
          className="button"
          disabled={contextsLoading}
          onClick={() => void controller.refreshContexts()}
        >
          {contextsLoading ? 'Refreshing contexts…' : 'Refresh contexts'}
        </button>
      </div>
    </section>
  )
}

// ---- Workspace tabs ---------------------------------------------------------

type TabStripProps = {
  controller: ShellController
  snapshot: ShellSnapshot
}

function TabStrip({ controller, snapshot }: TabStripProps) {
  const { open_tabs: tabs, active_tab_id: activeTabId } = snapshot.shell
  const activeTabRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = activeTabRef.current
    if (element && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, [activeTabId])

  if (tabs.length === 0) {
    return null
  }
  const tabContext =
    snapshot.connection.state === 'connected' || snapshot.connection.state === 'reconnecting'
      ? snapshot.connection.context
      : (snapshot.contexts?.current_context ?? null)

  const handleTabKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    currentIndex: number,
  ) => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) {
      return
    }
    event.preventDefault()
    let nextIndex = currentIndex
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % tabs.length
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + tabs.length) % tabs.length
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = tabs.length - 1
    }
    const target = tabs[nextIndex]
    if (!target) {
      return
    }
    controller.activateTab(target.id)
    const element = document.getElementById(tabDomId(target.id))
    if (element instanceof HTMLElement) {
      element.focus()
    }
  }

  return (
    <div className="tab-strip" role="tablist" aria-label="Open resource kinds">
      {tabs.map((tab, index) => {
        const active = tab.id === activeTabId
        const label = kindLabel(tab.kind)
        const tabDom = tabDomId(tab.id)
        const panelDom = `shell-tabpanel-${tab.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`
        return (
          <div
            key={tab.id}
            ref={active ? activeTabRef : undefined}
            className={`tab-item${active ? ' is-active' : ''}`}
          >
            <button
              type="button"
              role="tab"
              id={tabDom}
              className="tab-button"
              aria-selected={active}
              aria-controls={panelDom}
              aria-label={label}
              tabIndex={active ? 0 : -1}
              onClick={() => controller.activateTab(tab.id)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
            >
              <KindGlyph />
              <span className="tab-label">{label}</span>
              {tabContext ? (
                <span className="tab-context" aria-hidden="true">
                  {' '}
                  - {tabContext}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              className="tab-close"
              aria-label={`Close ${label} tab`}
              onClick={() => controller.closeTab(tab.id)}
            >
              <span aria-hidden="true">×</span>
            </button>
          </div>
        )
      })}
    </div>
  )
}

type TabContentProps = {
  snapshot: ShellSnapshot
  resourceSnapshot: ResourceCacheSnapshot
  namespaceScope: string | null
  namespaceControl: ReactNode
}

function TabContent({
  snapshot,
  resourceSnapshot,
  namespaceScope,
  namespaceControl,
}: TabContentProps) {
  const [benchmarkOpen, setBenchmarkOpen] = useState(false)
  const activeTab = snapshot.shell.open_tabs.find(
    (tab) => tab.id === snapshot.shell.active_tab_id,
  )
  if (!activeTab) {
    return (
      <>
        {namespaceControl ? (
          <div className="resource-table-toolbar workspace-toolbar">{namespaceControl}</div>
        ) : null}
        <section className="workspace-empty" aria-label="Workspace">
          <h2>Select a resource kind</h2>
          <p>
            Choose a kind from the sidebar, or press <kbd>Ctrl</kbd> <kbd>K</kbd> to search
            commands.
          </p>
        </section>
      </>
    )
  }

  const definition = isKnownKind(activeTab.kind) ? kindDefinition(activeTab.kind) : undefined
  const label = kindLabel(activeTab.kind)
  const groupLabel = kindGroupLabel(activeTab.kind)
  const panelDom = `shell-tabpanel-${activeTab.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`
  if (isWorkloadKind(activeTab.kind)) {
    const kind = activeTab.kind
    return (
      <section
        className="kind-panel"
        role="tabpanel"
        id={panelDom}
        aria-labelledby={tabDomId(activeTab.id)}
        tabIndex={0}
      >
        <header className="kind-panel-header sr-only">
          <p className="state-eyebrow">{groupLabel}</p>
          <h2>{label}</h2>
        </header>
        <div className="kind-panel-body">
          <WorkloadPanel
            kind={kind}
            label={label}
            view={resourceSnapshot.kinds[kind]}
            namespaceScope={namespaceScope}
            namespaceControl={namespaceControl}
          />
        </div>
      </section>
    )
  }
  const scopeNotice = (
    <div className="kind-unavailable-notice">
      <p className="kind-scope-title">Resource data is unavailable for this kind.</p>
      <p className="state-detail">
        {definition
          ? `This shell has no ${label.toLowerCase()} resource-list source yet. The table is empty until a resource-data boundary is implemented.`
          : 'This shell has no resource-list source for this kind yet.'}
      </p>
      {import.meta.env.DEV && !benchmarkOpen ? (
        <div className="resource-table-dev-tools">
          <button type="button" onClick={() => setBenchmarkOpen(true)}>
            Open synthetic 10,000-row benchmark
          </button>
        </div>
      ) : null}
    </div>
  )
  return (
    <section
      className="kind-panel"
      role="tabpanel"
      id={panelDom}
      aria-labelledby={tabDomId(activeTab.id)}
      tabIndex={0}
    >
      <header className="kind-panel-header sr-only">
        <p className="state-eyebrow">{groupLabel}</p>
        <h2>{label}</h2>
      </header>
      <div className="kind-panel-body">
        {benchmarkOpen && import.meta.env.DEV ? (
          <>
            {scopeNotice}
            <ResourceTableBenchmark onClose={() => setBenchmarkOpen(false)} />
          </>
        ) : (
          <ResourceTable<ResourceTableRow>
            key={activeTab.id}
            kindId={activeTab.kind}
            label={label}
            rows={EMPTY_RESOURCE_ROWS}
            columns={COMMON_RESOURCE_COLUMNS}
            emptyMessage="No resource data is available for this kind yet."
            namespaceControl={namespaceControl}
            notices={scopeNotice}
          />
        )}
      </div>
    </section>
  )
}

const EMPTY_RESOURCE_ROWS: readonly ResourceTableRow[] = []

// ---- Shell layout -----------------------------------------------------------

export function ShellLayout({ controller }: ShellLayoutProps) {
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  )
  const resourceSnapshot = useSyncExternalStore(
    controller.resources.subscribe,
    controller.resources.getSnapshot,
    controller.resources.getSnapshot,
  )
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [contextMenuOpen, setContextMenuOpen] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [collapsedGroups, setCollapsedGroups] = useState<Partial<Record<KindGroupId, boolean>>>({})
  const [disconnectedBenchmarkOpen, setDisconnectedBenchmarkOpen] = useState(false)

  const navToggleRef = useRef<HTMLButtonElement>(null)
  const contextAreaRef = useRef<HTMLDivElement>(null)

  const commands = useMemo(() => buildPaletteCommands(snapshot, controller), [snapshot, controller])

  const connectedContext =
    snapshot.connection.state === 'connected' || snapshot.connection.state === 'reconnecting'
      ? snapshot.connection.context
      : null

  const closeSidebar = useCallback((returnFocus: boolean) => {
    setSidebarOpen(false)
    if (returnFocus) {
      window.requestAnimationFrame(() => navToggleRef.current?.focus())
    }
  }, [])

  useEffect(() => {
    if (!contextMenuOpen) {
      return
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (contextAreaRef.current && !contextAreaRef.current.contains(event.target as Node)) {
        setContextMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handlePointerDown)
    return () => document.removeEventListener('mousedown', handlePointerDown)
  }, [contextMenuOpen])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase()
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && key === 'k') {
        event.preventDefault()
        event.stopPropagation()
        setPaletteOpen((open) => !open)
        return
      }
      if (event.key === 'Escape') {
        if (paletteOpen) {
          event.preventDefault()
          event.stopPropagation()
          setPaletteOpen(false)
          return
        }
        if (contextMenuOpen) {
          event.preventDefault()
          event.stopPropagation()
          setContextMenuOpen(false)
          return
        }
        if (sidebarOpen) {
          event.preventDefault()
          event.stopPropagation()
          closeSidebar(true)
        }
      }
    }
    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [paletteOpen, contextMenuOpen, sidebarOpen, closeSidebar])

  const openContextMenuFromPanel = () => {
    if ((snapshot.contexts?.contexts.length ?? 0) > 0) {
      setContextMenuOpen(true)
    }
  }

  const activeKind = (() => {
    const active = snapshot.shell.open_tabs.find(
      (tab) => tab.id === snapshot.shell.active_tab_id,
    )
    return active?.kind ?? null
  })()

  const activeGroup =
    activeKind && isKnownKind(activeKind) ? kindDefinition(activeKind)?.group ?? null : null
  const isConnected = snapshot.connection.state === 'connected'
  const activeTab = snapshot.shell.open_tabs.find(
    (tab) => tab.id === snapshot.shell.active_tab_id,
  )
  const avatarInitial = connectedContext ? connectedContext.charAt(0).toUpperCase() : 'N'
  const namespaceControl = (
    <NamespaceSelector controller={controller} snapshot={snapshot} />
  )

  return (
    <div className="app-shell">
      <header className="topbar" aria-label="Workspace header">
        <div className="topbar-start">
          <button
            ref={navToggleRef}
            type="button"
            className="nav-toggle"
            aria-label={sidebarOpen ? 'Close navigation' : 'Open navigation'}
            aria-controls="shell-sidebar"
            aria-expanded={sidebarOpen}
            onClick={() => setSidebarOpen((open) => !open)}
          >
            <span aria-hidden="true" className="nav-toggle-bars" />
          </button>
          <div className="brand" aria-label="Nala Infr">
            <span className="brand-mark" aria-hidden="true">
              N
            </span>
            <span className="brand-name">Nala Infr</span>
          </div>
          <span
            className={`status-pill topbar-status tone-${connectionTone(snapshot.connection)}`}
            role="status"
            aria-label={`Connection status: ${connectionLabel(snapshot.connection)}`}
          >
            <span className="status-dot" aria-hidden="true" />
            <span>{connectionLabel(snapshot.connection)}</span>
          </span>
        </div>

        <div className="topbar-controls">
          <button
            type="button"
            className="command-trigger"
            aria-keyshortcuts="Control+K Meta+K"
            onClick={() => setPaletteOpen(true)}
          >
            <svg
              className="command-trigger-icon"
              viewBox="0 0 16 16"
              aria-hidden="true"
              focusable="false"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M5.5 5.5 2.8 8l2.7 2.5M10.5 5.5 13.2 8l-2.7 2.5M9.3 3.5 6.7 12.5" />
            </svg>
            <span className="sr-only">Commands</span>
            <kbd className="command-trigger-kbd">Ctrl K</kbd>
          </button>
          <span className="topbar-avatar" aria-hidden="true">
            {avatarInitial}
          </span>
        </div>
      </header>

      <div className="shell-body">
        <nav className="icon-rail" aria-label="Resource groups">
          <span className="icon-rail-logo" aria-hidden="true">
            <GroupIcon group="cluster" />
          </span>
          {KIND_GROUPS.map((group) => {
            const active = activeGroup === group.id
            return (
              <button
                key={group.id}
                type="button"
                className={`icon-rail-button${active ? ' is-active' : ''}`}
                aria-label={`Open ${group.label}`}
                title={group.label}
                aria-current={active ? 'true' : undefined}
                data-group={group.id}
                onClick={() => controller.openKindTab(RAIL_TARGETS[group.id])}
              >
                <GroupIcon group={group.id} />
              </button>
            )
          })}
        </nav>

        <aside
          id="shell-sidebar"
          className={`sidebar${sidebarOpen ? ' is-open' : ''}`}
          aria-label="Resource navigation"
        >
          <div className="sidebar-header">
            <span className="sidebar-title">Navigator</span>
            <button
              type="button"
              className="sidebar-close"
              aria-label="Close sidebar"
              onClick={() => closeSidebar(true)}
            >
              <span aria-hidden="true">×</span>
            </button>
          </div>
          <div className="context-area" ref={contextAreaRef}>
            <ContextSwitcher
              controller={controller}
              contexts={snapshot.contexts}
              connection={snapshot.connection}
              connectedContext={connectedContext}
              open={contextMenuOpen}
              onOpenChange={setContextMenuOpen}
            />
          </div>
          <nav className="sidebar-nav" aria-label="Resource kinds">
            {KIND_GROUPS.map((group) => {
              const collapsed = collapsedGroups[group.id] === true
              return (
                <section
                  key={group.id}
                  className={`sidebar-group${collapsed ? ' is-collapsed' : ''}`}
                  aria-labelledby={`group-${group.id}`}
                >
                  <h2 id={`group-${group.id}`} className="sidebar-group-title">
                    <button
                      type="button"
                      className="sidebar-group-toggle"
                      aria-expanded={!collapsed}
                      aria-controls={`group-${group.id}-kinds`}
                      onClick={() =>
                        setCollapsedGroups((current) => ({
                          ...current,
                          [group.id]: !collapsed,
                        }))
                      }
                    >
                      <span className="group-chevron" aria-hidden="true">
                        {collapsed ? '▸' : '▾'}
                      </span>
                      <GroupIcon group={group.id} />
                      <span>{group.label}</span>
                    </button>
                  </h2>
                  {collapsed ? null : (
                    <ul id={`group-${group.id}-kinds`} className="sidebar-list">
                      {group.kinds.map((kind) => (
                        <li key={kind.id}>
                          <button
                            type="button"
                            className={`nav-item${activeKind === kind.id ? ' is-active' : ''}`}
                            aria-current={activeKind === kind.id ? 'page' : undefined}
                            onClick={() => {
                              controller.openKindTab(kind.id)
                              closeSidebar(true)
                            }}
                          >
                            {kind.label}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )
            })}
          </nav>
        </aside>
        {sidebarOpen ? (
          <div
            className="sidebar-backdrop"
            aria-hidden="true"
            onClick={() => closeSidebar(false)}
          />
        ) : null}

        <main className="workspace" id="main-content" aria-label="Workspace">
          {snapshot.storageNotice ? (
            <div className="banner banner-error" role="alert">
              <span>{snapshot.storageNotice}</span>
            </div>
          ) : null}
          {snapshot.staleContextsWarning ? (
            <div className="banner banner-warning" role="status">
              <span>{snapshot.staleContextsWarning}</span>
              <button
                type="button"
                className="banner-action"
                aria-label="Dismiss stale contexts warning"
                onClick={() => controller.clearStaleContextsWarning()}
              >
                Dismiss
              </button>
            </div>
          ) : null}
          {snapshot.namespaceNotice ? (
            <div
              className={`banner banner-${snapshot.namespaceNotice.tone}`}
              role={snapshot.namespaceNotice.tone === 'error' ? 'alert' : 'status'}
            >
              <span>{snapshot.namespaceNotice.message}</span>
              <span className="banner-actions">
                {snapshot.namespaceNotice.retryNamespace ? (
                  <button
                    type="button"
                    className="banner-action"
                    onClick={() => controller.retryNamespaceSwitch()}
                  >
                    Retry
                  </button>
                ) : null}
                <button
                  type="button"
                  className="banner-action"
                  aria-label="Dismiss namespace notice"
                  onClick={() => controller.dismissNamespaceNotice()}
                >
                  Dismiss
                </button>
              </span>
            </div>
          ) : null}
          {isConnected && snapshot.namespacesError ? (
            <div className="banner banner-error" role="alert">
              <span>Could not load namespaces: {snapshot.namespacesError.message}</span>
              <button
                type="button"
                className="banner-action"
                onClick={() => controller.retryNamespaces()}
              >
                Retry namespaces
              </button>
            </div>
          ) : null}

          <TabStrip controller={controller} snapshot={snapshot} />

          {!isConnected && import.meta.env.DEV && !disconnectedBenchmarkOpen ? (
            <div className="resource-table-dev-launcher">
              <button type="button" onClick={() => setDisconnectedBenchmarkOpen(true)}>
                Open synthetic 10,000-row benchmark
              </button>
            </div>
          ) : null}

          {disconnectedBenchmarkOpen && import.meta.env.DEV ? (
            <ResourceTableBenchmark
              onClose={() => setDisconnectedBenchmarkOpen(false)}
              returnLabel="Return to the connection screen"
            />
          ) : isConnected ? (
            <TabContent
              key={snapshot.shell.active_tab_id ?? 'empty'}
              snapshot={snapshot}
              resourceSnapshot={resourceSnapshot}
              namespaceScope={activeWorkloadNamespace(snapshot)}
              namespaceControl={namespaceControl}
            />
          ) : (
            <StatePanel
              controller={controller}
              snapshot={snapshot}
              onChangeContext={openContextMenuFromPanel}
            />
          )}
        </main>
      </div>

      <footer className="statusbar" aria-label="Status bar">
        <span className="statusbar-item statusbar-connection">
          <span
            className={`status-dot tone-${connectionTone(snapshot.connection)}`}
            aria-hidden="true"
          />
          {snapshot.connection.state === 'connected' ? (
            <span>
              Connected to <strong>{snapshot.connection.context}</strong>
            </span>
          ) : snapshot.connection.state === 'error' ? (
            <span>
              Connection failed
              {snapshot.connection.context ? `: ${snapshot.connection.context}` : ''}
            </span>
          ) : snapshot.connection.state === 'connecting' ? (
            <span>Connecting to {snapshot.connection.context}…</span>
          ) : snapshot.connection.state === 'reconnecting' ? (
            <span>
              Reconnecting to {snapshot.connection.context} (attempt {snapshot.connection.attempt})
            </span>
          ) : (
            <span>Disconnected</span>
          )}
        </span>
        <span className="statusbar-item statusbar-namespace">
          Namespace: <strong>{currentNamespaceLabel(snapshot)}</strong>
          {snapshot.namespacesLoading && isConnected ? ' · Loading namespaces…' : ''}
        </span>
        <span className="statusbar-item statusbar-tabs">
          {snapshot.shell.open_tabs.length} {snapshot.shell.open_tabs.length === 1 ? 'tab' : 'tabs'}
          {activeTab ? ` · ${kindLabel(activeTab.kind)}` : ''}
        </span>
      </footer>

      {paletteOpen ? (
        <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} />
      ) : null}
    </div>
  )
}
