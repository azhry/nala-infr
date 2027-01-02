import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App'
import { safeAppError } from './ipc'
import type { ResourceKindId } from './catalog'
import {
  connectedStatus,
  contextsPayload,
  deferred,
  fakeIpc,
  namespacesPayload,
  resourceDeltaBatch,
  resourceRow,
  resourceSnapshot,
} from './testSupport'
import {
  CONNECTION_STATUS_EVENT,
  CONTEXTS_UPDATED_EVENT,
  RESOURCE_CACHE_DELTA_EVENT,
  type ConnectionStatus,
  type NamespaceSelection,
  type ResourceSnapshot,
  type ShellUiState,
} from './types'

function savedState(overrides: Partial<ShellUiState> = {}): ShellUiState {
  return {
    last_context: null,
    namespace_selection: null,
    open_tabs: [],
    active_tab_id: null,
    ...overrides,
  }
}

function connectedIpc(overrides: Parameters<typeof fakeIpc>[0] = {}) {
  return fakeIpc({
    getShellState: () => Promise.resolve(savedState({ last_context: 'minikube' })),
    listContexts: () => Promise.resolve(contextsPayload(['minikube', 'other'], 'minikube')),
    listNamespaces: () =>
      Promise.resolve(namespacesPayload('minikube', 'default', ['default', 'kube-system'])),
    ...overrides,
  })
}

async function waitForConnected(ipc = connectedIpc()) {
  render(<App ipc={ipc} />)
  await waitFor(() => {
    expect(
      screen.getByRole('status', { name: /connection status: connected/i }),
    ).toBeInTheDocument()
  })
  return ipc
}

beforeEach(() => {
  sessionStorage.clear()
})

describe('First-run and disconnected states', () => {
  it('explains kubeconfig paths on first run and refreshes contexts', async () => {
    const user = userEvent.setup()
    const listContexts = vi
      .fn()
      .mockRejectedValueOnce(safeAppError('kubeconfig_missing'))
      .mockResolvedValueOnce(contextsPayload(['minikube'], 'minikube'))
    const ipc = fakeIpc({ listContexts })
    render(<App ipc={ipc} />)

    expect(
      await screen.findByRole('heading', { name: /kubernetes configuration not found/i }),
    ).toBeInTheDocument()
    expect(screen.getByText('~/.kube/config')).toBeInTheDocument()
    expect(screen.getByText('KUBECONFIG')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Kubeconfig file was not found.')
    expect(screen.queryByRole('button', { name: /connect to/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Refresh contexts' }))
    expect(
      await screen.findByRole('heading', { name: /connect to a cluster/i }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Connect to minikube' })).toBeInTheDocument()
    expect(listContexts).toHaveBeenCalledTimes(2)
  })

  it('shows an actionable error state for an unreachable context', async () => {
    const user = userEvent.setup()
    let connectCalls = 0
    let disconnectCalls = 0
    const listContexts = vi.fn(() =>
      Promise.resolve(contextsPayload(['offline-check', 'minikube'], 'offline-check')),
    )
    const ipc = fakeIpc({
      listContexts,
      connectContext: async (context): Promise<ConnectionStatus> => {
        connectCalls += 1
        if (connectCalls === 1) {
          return {
            state: 'error',
            context,
            error: safeAppError('api_unreachable'),
          }
        }
        return connectedStatus(context, 'default')
      },
      disconnectContext: async () => {
        disconnectCalls += 1
        return { state: 'disconnected' }
      },
      listNamespaces: () =>
        Promise.resolve(namespacesPayload('offline-check', 'default', ['default'])),
    })
    render(<App ipc={ipc} />)

    await user.click(await screen.findByRole('button', { name: 'Connect to offline-check' }))
    expect(
      await screen.findByRole('heading', { name: /connection failed/i }),
    ).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Kubernetes API server is unreachable.')
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Change context' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Refresh contexts' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Change context' }))
    const menu = await screen.findByRole('menu', { name: /kubeconfig contexts/i })
    expect(within(menu).getByRole('menuitem', { name: /offline-check/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /context: offline-check/i })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /context: offline-check/i })).toHaveAttribute(
      'aria-expanded',
      'false',
    )

    await user.click(screen.getByRole('button', { name: 'Refresh contexts' }))
    await waitFor(() => expect(listContexts).toHaveBeenCalledTimes(2))

    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(connectCalls).toBe(2))
    expect(
      await screen.findByRole('status', { name: /connection status: connected/i }),
    ).toBeInTheDocument()
    expect(screen.getByText(/connected to/i)).toHaveTextContent('Connected to offline-check')
    expect(disconnectCalls).toBe(0)
  })

  it('opens and closes the synthetic benchmark from a development-only disconnected path', async () => {
    const user = userEvent.setup()
    render(<App ipc={fakeIpc()} />)

    const openBenchmark = await screen.findByRole('button', {
      name: 'Open synthetic 10,000-row benchmark',
    })
    await user.click(openBenchmark)
    const benchmark = await screen.findByRole('region', {
      name: 'Synthetic resource table performance story',
    })
    expect(within(benchmark).getByRole('heading', { name: '10,000 generated rows' })).toBeInTheDocument()
    expect(
      within(benchmark).getByText(/not cluster data/i),
    ).toBeInTheDocument()
    expect(
      within(benchmark).getByRole('table', { name: 'Synthetic services resources' }),
    ).toHaveAttribute('aria-rowcount', '10001')
    expect(benchmark.querySelectorAll('[data-resource-row="true"]').length).toBeLessThan(100)

    await user.click(within(benchmark).getByRole('button', { name: 'Return to the connection screen' }))
    expect(
      await screen.findByRole('heading', { name: 'Connect to a cluster' }),
    ).toBeInTheDocument()
  })

  it('shows connecting progress with a working Cancel action', async () => {
    const user = userEvent.setup()
    const gate = deferred<ConnectionStatus>()
    let disconnectCalls = 0
    const ipc = fakeIpc({
      listContexts: () => Promise.resolve(contextsPayload(['minikube'], 'minikube')),
      connectContext: () => gate.promise,
      disconnectContext: async () => {
        disconnectCalls += 1
        return { state: 'disconnected' }
      },
    })
    render(<App ipc={ipc} />)

    await user.click(await screen.findByRole('button', { name: 'Connect to minikube' }))
    expect(
      await screen.findByRole('heading', { name: /connecting to minikube/i }),
    ).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: 'Connecting' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(disconnectCalls).toBe(1))
    expect(
      await screen.findByRole('heading', { name: /connect to a cluster/i }),
    ).toBeInTheDocument()

    await act(async () => {
      gate.resolve(connectedStatus('minikube', 'default'))
    })
    expect(
      screen.getByRole('status', { name: /connection status: disconnected/i }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('tabpanel')).not.toBeInTheDocument()
  })

  it('renders reconnecting attempts with Retry now and Disconnect', async () => {
    const user = userEvent.setup()
    let connectCalls = 0
    let disconnectCalls = 0
    const ipc = connectedIpc({
      connectContext: async (context) => {
        connectCalls += 1
        return connectedStatus(context, 'default')
      },
      disconnectContext: async () => {
        disconnectCalls += 1
        return { state: 'disconnected' }
      },
    })
    render(<App ipc={ipc} />)
    await waitFor(() => expect(connectCalls).toBe(1))

    act(() => {
      ipc.emit(CONNECTION_STATUS_EVENT, {
        state: 'reconnecting',
        context: 'minikube',
        namespace: 'default',
        attempt: 3,
      } satisfies ConnectionStatus)
    })
    expect(
      await screen.findByRole('heading', { name: /reconnecting to minikube/i }),
    ).toBeInTheDocument()
    expect(screen.getAllByText(/attempt 3/i).length).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: 'Retry now' }))
    await waitFor(() => expect(connectCalls).toBe(2))

    act(() => {
      ipc.emit(CONNECTION_STATUS_EVENT, {
        state: 'reconnecting',
        context: 'minikube',
        namespace: 'default',
        attempt: 4,
      } satisfies ConnectionStatus)
    })
    await user.click(await screen.findByRole('button', { name: 'Disconnect' }))
    await waitFor(() => expect(disconnectCalls).toBe(1))
    expect(
      await screen.findByRole('heading', { name: /connect to a cluster/i }),
    ).toBeInTheDocument()
  })
})

describe('Connected workbench', () => {
  it('renders grouped navigation, restored tabs, namespace controls, and honest kind scope', async () => {
    const user = userEvent.setup()
    const switchNamespace = vi.fn(async (namespace: string) =>
      connectedStatus('minikube', namespace),
    )
    const ipc = fakeIpc({
      getShellState: () =>
        Promise.resolve(
          savedState({
            last_context: 'minikube',
            namespace_selection: { kind: 'namespace', name: 'kube-system' },
            open_tabs: [
              { id: 'kind:pods', kind: 'pods' },
              { id: 'kind:services', kind: 'services' },
            ],
            active_tab_id: 'kind:services',
          }),
        ),
      listContexts: () => Promise.resolve(contextsPayload(['minikube', 'other'], 'minikube')),
      listNamespaces: () =>
        Promise.resolve(namespacesPayload('minikube', 'default', ['default', 'kube-system'])),
      switchNamespace,
    })
    render(<App ipc={ipc} />)

    const servicesTab = await screen.findByRole('tab', { name: 'Services' })
    expect(servicesTab).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Pods' })).toHaveAttribute('aria-selected', 'false')

    const panel = screen.getByRole('tabpanel', { name: 'Services' })
    expect(
      within(panel).getByText(/resource data is unavailable for this kind/i),
    ).toBeInTheDocument()
    expect(within(panel).getByRole('table', { name: 'Services resources' })).toBeInTheDocument()
    expect(within(panel).getByText('No resource data is available for this kind yet.')).toBeInTheDocument()
    expect(panel.querySelectorAll('[data-resource-row="true"]')).toHaveLength(0)
    expect(
      within(panel).getByRole('button', { name: 'Open synthetic 10,000-row benchmark' }),
    ).toBeInTheDocument()

    for (const group of ['Workloads', 'Network', 'Config', 'Storage', 'Cluster']) {
      expect(screen.getByRole('heading', { name: group })).toBeInTheDocument()
    }

    const namespaceSelect = screen.getByRole('combobox', { name: 'Namespace' })
    await waitFor(() => expect(namespaceSelect).toHaveValue('kube-system'))
    expect(switchNamespace).toHaveBeenCalledWith('kube-system')

    await user.click(screen.getByRole('button', { name: 'Pods' }))
    expect(await screen.findByRole('tab', { name: 'Pods' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(screen.getByRole('tabpanel', { name: 'Pods' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pods' })).toHaveAttribute('aria-current', 'page')

    await user.click(screen.getByRole('button', { name: 'Close Pods tab' }))
    expect(screen.queryByRole('tab', { name: 'Pods' })).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Services' })).toHaveAttribute(
      'aria-selected',
      'true',
    )

    const currentNamespaceSelect = screen.getByRole('combobox', { name: 'Namespace' })
    await user.selectOptions(currentNamespaceSelect, 'default')
    await waitFor(() => expect(switchNamespace).toHaveBeenCalledWith('default'))
    expect(screen.getByText(/connected to/i)).toHaveTextContent('Connected to minikube')
    expect(await screen.findByText(/namespace:/i)).toHaveTextContent('Namespace: default')

    const callsBeforeAll = switchNamespace.mock.calls.length
    await user.selectOptions(screen.getByRole('combobox', { name: 'Namespace' }), '__all__')
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Namespace' })).toHaveValue('__all__'),
    )
    expect(screen.getByText(/namespace:/i)).toHaveTextContent('Namespace: All namespaces')
    expect(switchNamespace.mock.calls.length).toBe(callsBeforeAll)
  })

  it('scrolls the active tab into view when switching tabs', async () => {
    const user = userEvent.setup()
    const originalScrollIntoView = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'scrollIntoView',
    )
    const scrollIntoView = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: scrollIntoView,
    })
    try {
      const ipc = connectedIpc({
        getShellState: () =>
          Promise.resolve(
            savedState({
              last_context: 'minikube',
              open_tabs: [
                { id: 'kind:pods', kind: 'pods' },
                { id: 'kind:services', kind: 'services' },
                { id: 'kind:deployments', kind: 'deployments' },
              ],
              active_tab_id: 'kind:pods',
            }),
          ),
      })
      render(<App ipc={ipc} />)

      const servicesTab = await screen.findByRole('tab', { name: 'Services' })
      scrollIntoView.mockClear()

      await user.click(servicesTab)
      await waitFor(() => {
        expect(servicesTab).toHaveAttribute('aria-selected', 'true')
      })
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
      expect(scrollIntoView.mock.contexts.at(-1)).toBe(servicesTab.closest('.tab-item'))
    } finally {
      if (originalScrollIntoView) {
        Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView)
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
      }
    }
  })

  it('recovers from a failed namespace switch with an actionable notice', async () => {
    const user = userEvent.setup()
    let switchCalls = 0
    const ipc = fakeIpc({
      getShellState: () =>
        Promise.resolve(
          savedState({
            last_context: 'minikube',
            namespace_selection: { kind: 'namespace', name: 'kube-system' },
          }),
        ),
      listContexts: () => Promise.resolve(contextsPayload(['minikube'], 'minikube')),
      listNamespaces: () =>
        Promise.resolve(namespacesPayload('minikube', 'default', ['default', 'kube-system'])),
      switchNamespace: async (namespace) => {
        switchCalls += 1
        if (switchCalls === 1) {
          throw safeAppError('rbac_forbidden')
        }
        return connectedStatus('minikube', namespace)
      },
    })
    const { unmount } = render(<App ipc={ipc} />)

    expect(
      await screen.findByText(/could not switch to namespace "kube-system"/i),
    ).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Namespace' })).toHaveValue('default')

    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(switchCalls).toBe(2))
    await waitFor(() =>
      expect(screen.queryByText(/could not switch to namespace/i)).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('combobox', { name: 'Namespace' })).toHaveValue('kube-system')
    unmount()
  })

  it('shows stale kubeconfig warnings without dropping the live connection', async () => {
    const user = userEvent.setup()
    let disconnectCalls = 0
    const ipc = connectedIpc({
      disconnectContext: async () => {
        disconnectCalls += 1
        return { state: 'disconnected' }
      },
    })
    await waitForConnected(ipc)

    act(() => {
      ipc.emit(CONTEXTS_UPDATED_EVENT, contextsPayload(['other'], 'other'))
    })
    expect(await screen.findByText(/no longer listed/i)).toBeInTheDocument()
    expect(
      screen.getByRole('status', { name: /connection status: connected/i }),
    ).toBeInTheDocument()
    expect(disconnectCalls).toBe(0)

    await user.click(screen.getByRole('button', { name: 'Dismiss stale contexts warning' }))
    expect(screen.queryByText(/no longer listed/i)).not.toBeInTheDocument()
    expect(
      screen.getByRole('status', { name: /connection status: connected/i }),
    ).toBeInTheDocument()
  })
})

describe('Command palette and keyboard navigation', () => {
  it('opens anywhere with Ctrl+K, filters with token prefixes, navigates, and runs commands', async () => {
    const user = userEvent.setup()
    const ipc = fakeIpc({
      listContexts: () =>
        Promise.resolve(contextsPayload(['minikube', 'offline'], 'minikube')),
    })
    render(<App ipc={ipc} />)
    await screen.findByRole('heading', { name: /connect to a cluster/i })

    await user.keyboard('{Control>}k{/Control}')
    const dialog = await screen.findByRole('dialog', { name: 'Command palette' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    const input = within(dialog).getByRole('combobox', { name: 'Search commands' })
    expect(input).toHaveFocus()
    expect(input).toHaveAttribute('aria-expanded', 'true')

    expect(within(dialog).getByRole('option', { name: 'Open Pods' })).toBeInTheDocument()
    expect(
      within(dialog).getByRole('option', { name: 'Connect to minikube' }),
    ).toBeInTheDocument()
    expect(within(dialog).getByRole('option', { name: 'Refresh contexts' })).toBeInTheDocument()
    expect(within(dialog).getByRole('option', { name: 'Retry connection' })).toBeInTheDocument()
    expect(within(dialog).queryByRole('option', { name: /all namespaces/i })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('option', { name: /namespace kube-system/i })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('option', { name: 'Disconnect' })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('option', { name: /close active tab/i })).not.toBeInTheDocument()
    expect(within(dialog).queryByText(/recent/i)).not.toBeInTheDocument()

    const firstOptionId = within(dialog)
      .getByRole('option', { name: 'Open Pods' })
      .getAttribute('id')
    expect(input).toHaveAttribute('aria-activedescendant', firstOptionId ?? '')

    await user.type(input, 'SERV')
    const servicesOption = within(dialog).getByRole('option', { name: 'Open Services' })
    expect(servicesOption).toHaveAttribute('id', 'command-palette-option-0')
    expect(input).toHaveAttribute('aria-activedescendant', 'command-palette-option-0')
    expect(within(dialog).queryByRole('option', { name: 'Open Pods' })).not.toBeInTheDocument()

    await user.clear(input)
    await user.type(input, 'open')
    const kindOptions = within(dialog).getAllByRole('option')
    expect(kindOptions.length).toBeGreaterThan(5)
    expect(input).toHaveAttribute('aria-activedescendant', 'command-palette-option-0')

    await user.keyboard('{ArrowDown}')
    expect(input).toHaveAttribute('aria-activedescendant', 'command-palette-option-1')
    await user.keyboard('{End}')
    expect(input).toHaveAttribute(
      'aria-activedescendant',
      `command-palette-option-${kindOptions.length - 1}`,
    )
    await user.keyboard('{Home}')
    expect(input).toHaveAttribute('aria-activedescendant', 'command-palette-option-0')
    await user.keyboard('{ArrowUp}')
    expect(input).toHaveAttribute(
      'aria-activedescendant',
      `command-palette-option-${kindOptions.length - 1}`,
    )
    await user.keyboard('{ArrowDown}')
    expect(input).toHaveAttribute('aria-activedescendant', 'command-palette-option-0')
    await user.keyboard('{Enter}')

    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Pods' })).toBeInTheDocument()
    expect(ipc.listeners.get(CONTEXTS_UPDATED_EVENT)?.size).toBe(1)
  })

  it('shows connected namespaces, Close active tab, and Disconnect only when actionable', async () => {
    const user = userEvent.setup()
    const switchNamespace = vi.fn(async (namespace: string) =>
      connectedStatus('minikube', namespace),
    )
    const ipc = connectedIpc({
      getShellState: () =>
        Promise.resolve(
          savedState({
            last_context: 'minikube',
            namespace_selection: { kind: 'all' },
            open_tabs: [{ id: 'kind:pods', kind: 'pods' }],
            active_tab_id: 'kind:pods',
          }),
        ),
      switchNamespace,
    })
    await waitForConnected(ipc)
    const callsBefore = switchNamespace.mock.calls.length

    await user.keyboard('{Control>}k{/Control}')
    const dialog = await screen.findByRole('dialog', { name: 'Command palette' })
    const input = within(dialog).getByRole('combobox', { name: 'Search commands' })
    expect(within(dialog).getByRole('option', { name: 'All namespaces' })).toBeInTheDocument()
    expect(
      within(dialog).getByRole('option', { name: 'Namespace kube-system' }),
    ).toBeInTheDocument()
    expect(within(dialog).getByRole('option', { name: 'Disconnect' })).toBeInTheDocument()
    expect(within(dialog).getByRole('option', { name: 'Close active tab' })).toBeInTheDocument()

    await user.type(input, 'KUBE SYS')
    expect(
      within(dialog).getByRole('option', { name: 'Namespace kube-system' }),
    ).toBeInTheDocument()
    expect(within(dialog).getAllByRole('option')).toHaveLength(1)
    await user.keyboard('{Enter}')
    await waitFor(() => expect(switchNamespace).toHaveBeenCalledWith('kube-system'))
    expect(switchNamespace.mock.calls.length).toBe(callsBefore + 1)
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Namespace' })).toHaveValue('kube-system')

    await user.keyboard('{Control>}k{/Control}')
    const secondDialog = await screen.findByRole('dialog', { name: 'Command palette' })
    const secondInput = within(secondDialog).getByRole('combobox', { name: 'Search commands' })
    await user.type(secondInput, 'close active tab')
    await user.keyboard('{Enter}')
    expect(screen.queryByRole('tab', { name: 'Pods' })).not.toBeInTheDocument()

    await user.keyboard('{Control>}k{/Control}')
    const thirdDialog = await screen.findByRole('dialog', { name: 'Command palette' })
    await user.click(within(thirdDialog).getByRole('option', { name: 'Disconnect' }))
    expect(
      await screen.findByRole('status', { name: /connection status: disconnected/i }),
    ).toBeInTheDocument()
  })

  it('traps focus, restores focus, and closes the topmost overlay on Escape', async () => {
    const user = userEvent.setup()
    const ipc = fakeIpc({
      listContexts: () => Promise.resolve(contextsPayload(['minikube'], 'minikube')),
    })
    render(<App ipc={ipc} />)
    await screen.findByRole('heading', { name: /connect to a cluster/i })

    const commandTrigger = screen.getByRole('button', { name: /commands/i })
    await user.click(commandTrigger)
    const dialog = await screen.findByRole('dialog', { name: 'Command palette' })
    const input = within(dialog).getByRole('combobox', { name: 'Search commands' })
    const closeButton = within(dialog).getByRole('button', { name: 'Close command palette' })
    expect(input).toHaveFocus()

    await user.tab()
    expect(closeButton).toHaveFocus()
    await user.tab()
    expect(input).toHaveFocus()
    await user.tab({ shift: true })
    expect(closeButton).toHaveFocus()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
    expect(commandTrigger).toHaveFocus()

    const contextTrigger = screen.getByRole('button', { name: 'Context: minikube' })
    await user.click(contextTrigger)
    expect(contextTrigger).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('menu')).toBeInTheDocument()

    await user.keyboard('{Control>}k{/Control}')
    expect(await screen.findByRole('dialog', { name: 'Command palette' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(contextTrigger).toHaveAttribute('aria-expanded', 'true')

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(contextTrigger).toHaveAttribute('aria-expanded', 'false')
    expect(contextTrigger).toHaveFocus()
  })

  it('toggles the narrow navigation drawer and closes it after choosing a kind', async () => {
    const user = userEvent.setup()
    await waitForConnected()

    const toggle = screen.getByRole('button', { name: 'Open navigation' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('complementary', { name: 'Resource navigation' })).not.toHaveClass(
      'is-open',
    )

    await user.click(toggle)
    expect(screen.getByRole('button', { name: 'Close navigation' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(screen.getByRole('complementary', { name: 'Resource navigation' })).toHaveClass(
      'is-open',
    )

    await user.click(screen.getByRole('button', { name: 'Deployments' }))
    expect(screen.getByRole('tab', { name: 'Deployments' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open navigation' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
  })

  it('opens representative kind tabs from the icon rail and tracks the active group', async () => {
    const user = userEvent.setup()
    await waitForConnected()

    const rail = screen.getByRole('navigation', { name: 'Resource groups' })
    expect(rail.querySelector('.icon-rail-logo')).not.toBeNull()
    const targets = [
      ['Open Workloads', 'Workloads', 'Pods'],
      ['Open Network', 'Network', 'Services'],
      ['Open Config', 'Config', 'ConfigMaps'],
      ['Open Storage', 'Storage', 'PersistentVolumeClaims'],
      ['Open Cluster', 'Cluster', 'Namespaces'],
    ] as const

    for (const [buttonName, groupLabel, tabLabel] of targets) {
      const button = within(rail).getByRole('button', { name: buttonName })
      expect(button).toHaveAttribute('title', groupLabel)
      await user.click(button)
      const tab = await screen.findByRole('tab', { name: tabLabel })
      expect(tab).toHaveAttribute('aria-selected', 'true')
      await waitFor(() => {
        const activeButton = within(rail).getByRole('button', { name: buttonName })
        expect(activeButton).toHaveClass('is-active')
        expect(activeButton).toHaveAttribute('aria-current', 'true')
      })
      for (const [otherName] of targets) {
        if (otherName !== buttonName) {
          expect(within(rail).getByRole('button', { name: otherName })).not.toHaveClass(
            'is-active',
          )
        }
      }
    }
  })

  it('keeps context in the Navigator and one authoritative namespace selector in the workspace toolbar', async () => {
    const user = userEvent.setup()
    await waitForConnected()

    const header = screen.getByRole('banner', { name: 'Workspace header' })
    expect(within(header).getByText('Nala Infr')).toBeInTheDocument()
    expect(
      within(header).getByRole('status', { name: /connection status: connected/i }),
    ).toBeInTheDocument()
    expect(within(header).getByRole('button', { name: /commands/i })).toBeInTheDocument()
    expect(header.querySelector('.topbar-avatar')).toHaveAttribute('aria-hidden', 'true')
    expect(within(header).queryByRole('button', { name: /context:/i })).not.toBeInTheDocument()
    expect(within(header).queryByRole('combobox')).not.toBeInTheDocument()

    const sidebar = screen.getByRole('complementary', { name: 'Resource navigation' })
    expect(within(sidebar).getByText('Navigator')).toBeInTheDocument()
    expect(
      within(sidebar).getByRole('button', { name: 'Context: minikube' }),
    ).toBeInTheDocument()
    expect(within(sidebar).queryByRole('combobox')).not.toBeInTheDocument()

    expect(await screen.findByRole('combobox', { name: 'Namespace' })).toBeInTheDocument()
    expect(screen.getAllByRole('combobox', { name: 'Namespace' })).toHaveLength(1)

    await user.click(within(sidebar).getByRole('button', { name: 'Pods' }))
    const panel = await screen.findByRole('tabpanel', { name: 'Pods' })
    expect(within(panel).getByRole('combobox', { name: 'Namespace' })).toBeInTheDocument()
    expect(screen.getAllByRole('combobox', { name: 'Namespace' })).toHaveLength(1)
    expect(screen.queryByRole('combobox', { name: 'Filter by namespace' })).not.toBeInTheDocument()
  })

  it('collapses and expands Navigator groups while keeping accessible headings', async () => {
    const user = userEvent.setup()
    await waitForConnected()

    const heading = screen.getByRole('heading', { name: 'Workloads' })
    const toggle = within(heading).getByRole('button', { name: 'Workloads' })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: 'Pods' })).toBeInTheDocument()

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: 'Pods' })).not.toBeInTheDocument()

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: 'Pods' })).toBeInTheDocument()
  })
})

type SnapshotFactory =
  | ResourceSnapshot
  | (() => Promise<ResourceSnapshot>)

async function renderWorkloadTab(options: {
  kind?: ResourceKindId
  namespaceSelection?: NamespaceSelection
  snapshots?: Partial<Record<ResourceKindId, SnapshotFactory>>
  overrides?: Parameters<typeof fakeIpc>[0]
} = {}) {
  const kind = options.kind ?? 'pods'
  const getResourceSnapshot = vi.fn((requestedKind: ResourceKindId) => {
    const provided = options.snapshots?.[requestedKind]
    if (typeof provided === 'function') return provided()
    if (provided) return Promise.resolve(provided)
    return Promise.resolve(resourceSnapshot(requestedKind))
  })
  const ipc = connectedIpc({
    getShellState: () =>
      Promise.resolve(
        savedState({
          last_context: 'minikube',
          namespace_selection: options.namespaceSelection ?? { kind: 'all' },
          open_tabs: [{ id: `kind:${kind}`, kind }],
          active_tab_id: `kind:${kind}`,
        }),
      ),
    getResourceSnapshot,
    listNamespaces: () =>
      Promise.resolve(
        namespacesPayload('minikube', 'default', ['default', 'alpha', 'beta', 'kube-system']),
      ),
    ...options.overrides,
  })
  render(<App ipc={ipc} />)
  await waitFor(() => {
    expect(
      screen.getByRole('status', { name: /connection status: connected/i }),
    ).toBeInTheDocument()
  })
  return { ipc, getResourceSnapshot }
}

function emitResourceDelta(ipc: ReturnType<typeof fakeIpc>, payload: unknown) {
  act(() => {
    ipc.emit(RESOURCE_CACHE_DELTA_EVENT, payload)
  })
}

describe('Workload views', () => {
  const cases: Array<{
    kind: ResourceKindId
    label: string
    row: ReturnType<typeof resourceRow>
    columns: string[]
    values: string[]
  }> = [
    {
      kind: 'pods',
      label: 'Pods',
      row: resourceRow('pods', {
        name: 'pod-a',
        namespace: 'alpha',
        uid: 'uid-pod-a',
        status: 'Running',
        age: '2m',
        metrics: { containers_ready: '2/2', restart_count: '0', node: 'node-a' },
      }),
      columns: ['Name', 'Namespace', 'Status', 'Ready', 'Restarts', 'Node', 'Age'],
      values: ['pod-a', 'alpha', 'Running', '2/2', '0', 'node-a', '2m'],
    },
    {
      kind: 'deployments',
      label: 'Deployments',
      row: resourceRow('deployments', {
        name: 'deploy-a',
        namespace: 'alpha',
        uid: 'uid-deploy-a',
        age: '4d',
        metrics: { ready: '2', desired: '3', available: '2' },
      }),
      columns: ['Name', 'Namespace', 'Ready', 'Desired', 'Available', 'Age'],
      values: ['deploy-a', 'alpha', '2', '3', '2', '4d'],
    },
    {
      kind: 'stateful_sets',
      label: 'StatefulSets',
      row: resourceRow('stateful_sets', {
        name: 'sts-a',
        namespace: 'alpha',
        uid: 'uid-sts-a',
        age: '1d',
        metrics: { ready: '1', desired: '2', available: '1' },
      }),
      columns: ['Name', 'Namespace', 'Ready', 'Desired', 'Available', 'Age'],
      values: ['sts-a', 'alpha', '1', '2', '1', '1d'],
    },
    {
      kind: 'daemon_sets',
      label: 'DaemonSets',
      row: resourceRow('daemon_sets', {
        name: 'ds-a',
        namespace: 'alpha',
        uid: 'uid-ds-a',
        age: '3h',
        metrics: { ready: '1', desired: '2', available: '1', updated: '1' },
      }),
      columns: ['Name', 'Namespace', 'Ready', 'Desired', 'Available', 'Updated', 'Age'],
      values: ['ds-a', 'alpha', '1', '2', '1', '1', '3h'],
    },
    {
      kind: 'replica_sets',
      label: 'ReplicaSets',
      row: resourceRow('replica_sets', {
        name: 'rs-a',
        namespace: 'alpha',
        uid: 'uid-rs-a',
        age: '2d',
        metrics: { ready: '2', desired: '2', available: '2' },
      }),
      columns: ['Name', 'Namespace', 'Ready', 'Desired', 'Available', 'Age'],
      values: ['rs-a', 'alpha', '2', '2', '2', '2d'],
    },
    {
      kind: 'jobs',
      label: 'Jobs',
      row: resourceRow('jobs', {
        name: 'job-a',
        namespace: 'alpha',
        uid: 'uid-job-a',
        status: 'Complete',
        age: '5m',
        metrics: { completions: '4', succeeded: '4' },
      }),
      columns: ['Name', 'Namespace', 'Completions', 'Status', 'Age'],
      values: ['job-a', 'alpha', '4', 'Complete', '5m'],
    },
    {
      kind: 'cron_jobs',
      label: 'CronJobs',
      row: resourceRow('cron_jobs', {
        name: 'cron-a',
        namespace: 'alpha',
        uid: 'uid-cron-a',
        status: 'Scheduled',
        age: '6d',
        metrics: { schedule: '*/5 * * * *', suspend: 'false' },
      }),
      columns: ['Name', 'Namespace', 'Schedule', 'Suspend', 'Last schedule', 'Status', 'Age'],
      values: ['cron-a', 'alpha', '*/5 * * * *', 'No', 'Scheduled', '6d'],
    },
  ]

  it.each(cases)('renders $label with kind-specific columns and values', async (entry) => {
    await renderWorkloadTab({
      kind: entry.kind,
      snapshots: {
        [entry.kind]: resourceSnapshot(entry.kind, [entry.row]),
      },
    })
    const table = await screen.findByRole('table', { name: entry.label + ' resources' })
    const headers = within(table)
      .getAllByRole('columnheader')
      .map(
        (header) =>
          header.querySelector('.resource-table-heading-label, .resource-table-sort span')
            ?.textContent ?? header.textContent?.trim(),
      )
    expect(headers).toEqual(['Selection', ...entry.columns])
    const row = within(table).getByRole('row', { name: new RegExp(entry.row.name) })
    for (const value of entry.values) {
      expect(within(row).getAllByText(value).length).toBeGreaterThan(0)
    }
    if (entry.kind === 'cron_jobs') {
      const cells = row.querySelectorAll('td')
      // Selection cell + Name + Namespace + Schedule + Suspend + Last schedule
      expect(cells[5]?.textContent).toBe('')
    }
  })

  it('formats boolean-like CronJob suspend values as Yes and No with raw fallback', async () => {
    await renderWorkloadTab({
      kind: 'cron_jobs',
      snapshots: {
        cron_jobs: resourceSnapshot('cron_jobs', [
          resourceRow('cron_jobs', {
            name: 'cron-suspended',
            namespace: 'alpha',
            uid: 'uid-cron-suspended',
            metrics: { schedule: '0 * * * *', suspend: 'true' },
          }),
          resourceRow('cron_jobs', {
            name: 'cron-active',
            namespace: 'alpha',
            uid: 'uid-cron-active',
            metrics: { schedule: '*/5 * * * *', suspend: 'false' },
          }),
          resourceRow('cron_jobs', {
            name: 'cron-unknown',
            namespace: 'alpha',
            uid: 'uid-cron-unknown',
            metrics: { schedule: '*/5 * * * *', suspend: 'unknown' },
          }),
          resourceRow('cron_jobs', {
            name: 'cron-missing',
            namespace: 'alpha',
            uid: 'uid-cron-missing',
            metrics: { schedule: '*/5 * * * *' },
          }),
        ]),
      },
    })
    const table = await screen.findByRole('table', { name: 'CronJobs resources' })
    const suspendedRow = within(table).getByRole('row', { name: /cron-suspended/ })
    expect(within(suspendedRow).getByText('Yes')).toBeInTheDocument()
    const activeRow = within(table).getByRole('row', { name: /cron-active/ })
    expect(within(activeRow).getByText('No')).toBeInTheDocument()
    const unknownRow = within(table).getByRole('row', { name: /cron-unknown/ })
    expect(within(unknownRow).getByText('unknown')).toBeInTheDocument()
    const missingRow = within(table).getByRole('row', { name: /cron-missing/ })
    expect(within(missingRow).getAllByText('-').length).toBeGreaterThan(0)
  })

  it('falls back to succeeded for jobs completions and keeps cron last_schedule blank when absent', async () => {
    await renderWorkloadTab({
      kind: 'jobs',
      snapshots: {
        jobs: resourceSnapshot('jobs', [
          resourceRow('jobs', {
            name: 'job-fallback',
            uid: 'uid-job-fallback',
            status: 'Complete',
            metrics: { succeeded: '2' },
          }),
        ]),
      },
    })
    const table = await screen.findByRole('table', { name: 'Jobs resources' })
    const row = within(table).getByRole('row', { name: /job-fallback/ })
    expect(within(row).getByText('2')).toBeInTheDocument()
  })

  it('shows loading before a snapshot installs and never over stale hydrated rows', async () => {
    const gate = deferred<ResourceSnapshot>()
    await renderWorkloadTab({
      snapshots: { pods: () => gate.promise },
    })
    expect(await screen.findByText('Loading resources…')).toBeInTheDocument()
    expect(screen.getByText('Loading pods…')).toBeInTheDocument()

    gate.resolve(
      resourceSnapshot('pods', [
        resourceRow('pods', {
          name: 'pod-loaded',
          uid: 'uid-pod-loaded',
          status: 'Running',
          metrics: { containers_ready: '1/1', restart_count: '0' },
        }),
      ]),
    )
    expect(await screen.findByText('pod-loaded')).toBeInTheDocument()
    expect(screen.queryByText('Loading resources…')).not.toBeInTheDocument()
  })

  it('shows empty and scoped empty states distinctly from loading and error', async () => {
    const first = await renderWorkloadTab({ snapshots: { pods: resourceSnapshot('pods', []) } })
    expect(await screen.findByText('No pods found.')).toBeInTheDocument()
    expect(screen.getByText('0 items')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(first.getResourceSnapshot).toHaveBeenCalledTimes(7)
    cleanup()

    await renderWorkloadTab({
      namespaceSelection: { kind: 'namespace', name: 'default' },
      snapshots: { pods: resourceSnapshot('pods', []) },
    })
    expect(await screen.findByText('No pods in namespace "default".')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Filter by namespace' })).not.toBeInTheDocument()
    expect(
      screen.getByRole('group', { name: 'Namespace scope: default (read-only)' }),
    ).toHaveTextContent('Namespace: default')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each([
    { name: 'All namespaces', selection: { kind: 'all' } as NamespaceSelection },
    {
      name: 'single namespace',
      selection: { kind: 'namespace', name: 'default' } as NamespaceSelection,
    },
  ])('shows error with zero rows in $name scope', async ({ selection }) => {
    await renderWorkloadTab({
      namespaceSelection: selection,
      snapshots: {
        pods: resourceSnapshot('pods', [], {
          sync_state: 'error',
          error: safeAppError('api_unreachable'),
        }),
      },
    })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Kubernetes API server is unreachable.',
    )
    expect(screen.getByText('Pods could not be loaded.')).toBeInTheDocument()
    expect(screen.queryByText(/No pods/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Loading resources/)).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Pod status summary' })).not.toBeInTheDocument()
  })

  it.each([
    { name: 'All namespaces', selection: { kind: 'all' } as NamespaceSelection },
    {
      name: 'single namespace',
      selection: { kind: 'namespace', name: 'default' } as NamespaceSelection,
    },
  ])('derives filtered-empty locally in $name scope', async ({ selection }) => {
    const user = userEvent.setup()
    await renderWorkloadTab({
      namespaceSelection: selection,
      snapshots: {
        pods: resourceSnapshot('pods', [
          resourceRow('pods', { name: 'pod-visible', namespace: 'default', uid: 'uid-visible' }),
        ]),
      },
    })
    expect(await screen.findByText('pod-visible')).toBeInTheDocument()
    await user.type(screen.getByRole('searchbox', { name: /search pods/i }), 'no-such-pod')
    expect(await screen.findByText('No resources match the current filters.')).toBeInTheDocument()
  })

  it('keeps hydrated rows visible under syncing and error notices and updates live', async () => {
    const { ipc, getResourceSnapshot } = await renderWorkloadTab({
      snapshots: {
        pods: resourceSnapshot('pods', [
          resourceRow('pods', {
            name: 'pod-live',
            uid: 'uid-live',
            status: 'Running',
            age: '1m',
            metrics: { containers_ready: '1/1', restart_count: '0', node: 'node-a' },
          }),
        ]),
      },
    })
    expect(await screen.findByText('pod-live')).toBeInTheDocument()
    expect(getResourceSnapshot).toHaveBeenCalledTimes(7)

    emitResourceDelta(
      ipc,
      resourceDeltaBatch('pods', [], { sequence: 1, sync_state: 'syncing' }),
    )
    expect(await screen.findByText(/syncing pods.*showing cached rows/i)).toBeInTheDocument()
    expect(screen.getByText('pod-live')).toBeInTheDocument()

    emitResourceDelta(
      ipc,
      resourceDeltaBatch(
        'pods',
        [
          {
            operation: 'modified',
            row: resourceRow('pods', {
              name: 'pod-live',
              uid: 'uid-live',
              status: 'Running',
              age: '2m',
              metrics: { containers_ready: '2/2', restart_count: '1', node: 'node-a' },
            }),
          },
        ],
        { sequence: 2, sync_state: 'synced' },
      ),
    )
    expect(await screen.findByText('2/2')).toBeInTheDocument()
    const liveRow = screen.getByRole('row', { name: /pod-live/ })
    expect(within(liveRow).getByText('Unhealthy')).toBeInTheDocument()

    emitResourceDelta(
      ipc,
      resourceDeltaBatch('pods', [], {
        sequence: 3,
        sync_state: 'error',
        error: safeAppError('api_unreachable'),
      }),
    )
    expect(
      await screen.findByText(/showing cached pods.*latest sync failed.*unreachable/i),
    ).toBeInTheDocument()
    expect(screen.getByText('pod-live')).toBeInTheDocument()
    expect(screen.queryByText('Loading resources…')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(getResourceSnapshot).toHaveBeenCalledTimes(7)
  })

  it('scopes pod summary to the active namespace and updates live with accessible health text', async () => {
    const user = userEvent.setup()
    const rows = [
      resourceRow('pods', {
        name: 'pod-ok',
        namespace: 'alpha',
        uid: 'uid-ok',
        status: 'Running',
        metrics: { containers_ready: '2/2', restart_count: '0' },
      }),
      resourceRow('pods', {
        name: 'pod-degraded',
        namespace: 'alpha',
        uid: 'uid-degraded',
        status: 'Running',
        metrics: { containers_ready: '1/2', restart_count: '0' },
      }),
      resourceRow('pods', {
        name: 'pod-beta-restarts',
        namespace: 'beta',
        uid: 'uid-beta-restarts',
        status: 'Running',
        metrics: { containers_ready: '2/2', restart_count: '2' },
      }),
      resourceRow('pods', {
        name: 'pod-pending',
        namespace: 'alpha',
        uid: 'uid-pending',
        status: 'Pending',
        metrics: {},
      }),
      resourceRow('pods', {
        name: 'pod-beta-failed',
        namespace: 'beta',
        uid: 'uid-beta-failed',
        status: 'Failed',
        metrics: {},
      }),
      resourceRow('pods', {
        name: 'pod-beta-done',
        namespace: 'beta',
        uid: 'uid-beta-done',
        status: 'Succeeded',
        metrics: { containers_ready: '1/1', restart_count: '5' },
      }),
    ]
    const { ipc, getResourceSnapshot } = await renderWorkloadTab({
      snapshots: { pods: resourceSnapshot('pods', rows) },
    })
    expect(await screen.findByText('pod-ok')).toBeInTheDocument()

    const summary = screen.getByRole('region', { name: 'Pod status summary' })
    function summaryValue(label: string) {
      return within(summary).getByText(label).nextElementSibling?.textContent
    }
    expect(summaryValue('Total pods')).toBe('6')
    expect(summaryValue('Running')).toBe('3')
    expect(summaryValue('Unhealthy')).toBe('4')
    expect(summaryValue('Needs attention')).toBe('2')

    const degradedRow = screen.getByRole('row', { name: /pod-degraded/ })
    expect(within(degradedRow).getByText('Unhealthy')).toBeVisible()
    const degradedHealth = within(degradedRow).getByLabelText('Health: Unhealthy')
    expect(degradedHealth).toHaveAttribute('title', '1 of 2 containers ready')
    const healthGlyph = degradedHealth.querySelector('.resource-table-health-glyph')
    expect(healthGlyph).not.toBeNull()
    expect(healthGlyph).toHaveAttribute('aria-hidden', 'true')
    const doneRow = screen.getByRole('row', { name: /pod-beta-done/ })
    expect(within(doneRow).queryByText('Unhealthy')).not.toBeInTheDocument()

    await user.selectOptions(screen.getByRole('combobox', { name: 'Namespace' }), 'alpha')
    await waitFor(() => {
      expect(summaryValue('Total pods')).toBe('3')
      expect(summaryValue('Running')).toBe('2')
      expect(summaryValue('Unhealthy')).toBe('2')
      expect(summaryValue('Needs attention')).toBe('1')
    })
    expect(screen.queryByText('pod-beta-failed')).not.toBeInTheDocument()
    expect(screen.getByText('pod-pending')).toBeInTheDocument()
    expect(getResourceSnapshot).toHaveBeenCalledTimes(7)

    emitResourceDelta(
      ipc,
      resourceDeltaBatch(
        'pods',
        [
          {
            operation: 'modified',
            row: resourceRow('pods', {
              name: 'pod-pending',
              namespace: 'alpha',
              uid: 'uid-pending',
              status: 'Running',
              metrics: { containers_ready: '1/1', restart_count: '0' },
            }),
          },
        ],
        { sequence: 1 },
      ),
    )
    await waitFor(() => {
      expect(summaryValue('Running')).toBe('3')
      expect(summaryValue('Unhealthy')).toBe('1')
      expect(summaryValue('Needs attention')).toBe('1')
    })
  })

  it('filters namespaces locally without snapshot refetches and keeps scope visible in all/single modes', async () => {
    const user = userEvent.setup()
    const { ipc, getResourceSnapshot } = await renderWorkloadTab({
      snapshots: {
        pods: resourceSnapshot('pods', [
          resourceRow('pods', { name: 'pod-alpha', namespace: 'alpha', uid: 'uid-alpha' }),
          resourceRow('pods', { name: 'pod-beta', namespace: 'beta', uid: 'uid-beta' }),
        ]),
      },
    })
    expect(await screen.findByText('pod-alpha')).toBeInTheDocument()
    expect(screen.getByText('pod-beta')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Filter by namespace' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: /Namespace scope:/ })).not.toBeInTheDocument()
    expect(getResourceSnapshot).toHaveBeenCalledTimes(7)

    await user.selectOptions(screen.getByRole('combobox', { name: 'Namespace' }), 'alpha')
    await waitFor(() => expect(screen.queryByText('pod-beta')).not.toBeInTheDocument())
    expect(screen.getByText('pod-alpha')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Namespace' })).toHaveValue('alpha')
    expect(screen.queryByRole('combobox', { name: 'Filter by namespace' })).not.toBeInTheDocument()
    expect(
      screen.getByRole('group', { name: 'Namespace scope: alpha (read-only)' }),
    ).toBeInTheDocument()
    expect(getResourceSnapshot).toHaveBeenCalledTimes(7)

    emitResourceDelta(
      ipc,
      resourceDeltaBatch(
        'pods',
        [
          {
            operation: 'added',
            row: resourceRow('pods', { name: 'pod-gamma', namespace: 'gamma', uid: 'uid-gamma' }),
          },
        ],
        { sequence: 1 },
      ),
    )
    await waitFor(() => expect(screen.queryByText('pod-gamma')).not.toBeInTheDocument())
    expect(getResourceSnapshot).toHaveBeenCalledTimes(7)

    await user.selectOptions(screen.getByRole('combobox', { name: 'Namespace' }), '__all__')
    expect(await screen.findByText('pod-gamma')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Filter by namespace' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: /Namespace scope:/ })).not.toBeInTheDocument()
    expect(getResourceSnapshot).toHaveBeenCalledTimes(7)
  })

  it('opens a live summary-only drawer from row activation, closes via Escape and close control, and has no per-row API calls', async () => {
    const user = userEvent.setup()
    const alpha = resourceRow('pods', {
      name: 'pod-alpha',
      namespace: 'default',
      uid: 'uid-drawer',
      status: 'Running',
      age: '4m',
      metrics: { containers_ready: '1/2', restart_count: '0', node: 'node-a' },
    })
    const beta = resourceRow('pods', {
      name: 'pod-beta',
      namespace: 'default',
      uid: 'uid-beta',
      status: 'Pending',
      age: '1m',
      metrics: {},
    })
    const { ipc, getResourceSnapshot } = await renderWorkloadTab({
      snapshots: { pods: resourceSnapshot('pods', [alpha, beta]) },
    })
    expect(await screen.findByText('pod-alpha')).toBeInTheDocument()
    expect(getResourceSnapshot).toHaveBeenCalledTimes(7)

    await user.click(screen.getByRole('checkbox', { name: 'Select pod-alpha' }))
    expect(screen.getByRole('checkbox', { name: 'Select pod-alpha' })).toBeChecked()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    const alphaRow = screen.getByRole('row', { name: /pod-alpha/ })
    await user.click(within(alphaRow).getByText('pod-alpha'))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: 'pod-alpha' })).toBeInTheDocument()
    expect(within(dialog).getAllByText('Pods').length).toBeGreaterThan(0)
    expect(within(dialog).getByText('default')).toBeInTheDocument()
    expect(within(dialog).getByText('uid-drawer')).toBeInTheDocument()
    expect(within(dialog).getByText('Running')).toBeInTheDocument()
    expect(within(dialog).getByText('4m')).toBeInTheDocument()
    expect(within(dialog).getByText('1/2')).toBeInTheDocument()
    expect(within(dialog).getByText('node-a')).toBeInTheDocument()
    expect(within(dialog).getByText(/Unhealthy/)).toBeInTheDocument()
    expect(within(dialog).getByText(/Raw objects, YAML, and logs are not shown/i)).toBeInTheDocument()
    const actions = within(dialog).getByRole('button', { name: 'Actions' })
    expect(actions).toBeDisabled()
    expect(within(dialog).getByText(/read-only workload view/i)).toBeInTheDocument()
    expect(getResourceSnapshot).toHaveBeenCalledTimes(7)

    emitResourceDelta(
      ipc,
      resourceDeltaBatch(
        'pods',
        [
          {
            operation: 'modified',
            row: {
              ...alpha,
              status: 'Running',
              age: '5m',
              metrics: { containers_ready: '2/2', restart_count: '0', node: 'node-a' },
            },
          },
        ],
        { sequence: 1 },
      ),
    )
    await waitFor(() => {
      expect(within(dialog).getByText('2/2')).toBeInTheDocument()
      expect(within(dialog).getByText('5m')).toBeInTheDocument()
      expect(within(dialog).getByText(/Healthy/)).toBeInTheDocument()
    })
    expect(within(dialog).queryByText(/Unhealthy/)).not.toBeInTheDocument()
    expect(getResourceSnapshot).toHaveBeenCalledTimes(7)

    emitResourceDelta(
      ipc,
      resourceDeltaBatch('pods', [{ operation: 'deleted', row: alpha }], { sequence: 2 }),
    )
    expect(await within(dialog).findByText('Resource deleted')).toBeInTheDocument()
    expect(within(dialog).getByText(/no longer in the cache/i)).toBeInTheDocument()
    expect(screen.queryByRole('row', { name: /pod-alpha/ })).not.toBeInTheDocument()
    expect(getResourceSnapshot).toHaveBeenCalledTimes(7)

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    const betaRow = screen.getByRole('row', { name: /pod-beta/ })
    betaRow.focus()
    await user.keyboard(' ')
    expect(screen.getByRole('checkbox', { name: 'Select pod-beta' })).toBeChecked()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    betaRow.focus()
    await user.keyboard('{Enter}')
    const secondDialog = await screen.findByRole('dialog')
    expect(within(secondDialog).getByRole('heading', { name: 'pod-beta' })).toBeInTheDocument()
    await user.click(within(secondDialog).getByRole('button', { name: 'Close resource details' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    await user.click(screen.getByRole('row', { name: /pod-beta/ }))
    await screen.findByRole('dialog')
    const backdrop = document.querySelector('.resource-detail-backdrop')
    expect(backdrop).not.toBeNull()
    await user.click(backdrop as HTMLElement)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(getResourceSnapshot).toHaveBeenCalledTimes(7)
  })

  it('shows the connection context suffix in tabs without changing their accessible names', async () => {
    await renderWorkloadTab()
    const tab = await screen.findByRole('tab', { name: 'Pods' })
    expect(tab).toHaveTextContent('Pods - minikube')
    expect(tab).toHaveAccessibleName('Pods')
    expect(tab.querySelector('.tab-context')).toHaveAttribute('aria-hidden', 'true')
  })

  it('places workload controls in one Lens toolbar alongside the read-only scope indicator', async () => {
    await renderWorkloadTab({
      namespaceSelection: { kind: 'namespace', name: 'alpha' },
      snapshots: {
        pods: resourceSnapshot('pods', [
          resourceRow('pods', {
            name: 'pod-a',
            namespace: 'alpha',
            uid: 'uid-toolbar-a',
            status: 'Running',
            age: '2m',
            metrics: { containers_ready: '1/1', restart_count: '0', node: 'node-a' },
          }),
        ]),
      },
    })
    expect(await screen.findByText('pod-a')).toBeInTheDocument()
    const panel = screen.getByRole('tabpanel', { name: 'Pods' })
    const toolbar = panel.querySelector('.resource-table-toolbar') as HTMLElement | null
    expect(toolbar).not.toBeNull()
    const controls = within(toolbar as HTMLElement)
    expect(controls.getByRole('combobox', { name: 'Namespace' })).toHaveValue('alpha')
    expect(controls.getByRole('searchbox', { name: /search pods/i })).toHaveAttribute(
      'placeholder',
      'Search Pods...',
    )
    expect(controls.getByRole('combobox', { name: 'Filter by status' })).toBeInTheDocument()
    expect(controls.getByRole('combobox', { name: 'Row density' })).toBeInTheDocument()
    expect(controls.getByText('Columns')).toBeInTheDocument()
    expect(controls.getByRole('button', { name: 'Clear filters' })).toBeInTheDocument()
    expect(controls.getByRole('status')).toHaveTextContent('1 item')
    const actions = controls.getByRole('button', { name: 'Actions' })
    expect(actions).toBeDisabled()
    expect(actions).toHaveAttribute('aria-disabled', 'true')
    const fullReason =
      'Actions are disabled in this read-only workload view. No cluster mutations are available.'
    expect(actions).toHaveAttribute('title', fullReason)
    expect(actions).toHaveAccessibleDescription(fullReason)
    expect(controls.getByText(fullReason)).toHaveClass('sr-only')
    const actionsSummary = controls.getByText('Read-only', {
      selector: '.resource-table-actions-summary',
    })
    expect(actionsSummary).toBeVisible()
    expect(actionsSummary).toHaveAttribute('title', fullReason)
    const scope = controls.getByRole('group', { name: 'Namespace scope: alpha (read-only)' })
    expect(scope).toHaveTextContent('Namespace: alpha')
    expect(scope).toHaveClass('is-compact')
    expect(within(scope).getByText('Read-only')).toBeVisible()
    expect(screen.getAllByRole('combobox', { name: 'Namespace' })).toHaveLength(1)
    expect(screen.queryByRole('combobox', { name: 'Filter by namespace' })).not.toBeInTheDocument()
  })
})
