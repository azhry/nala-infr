import { describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App'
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

    await user.selectOptions(namespaceSelect, 'default')
    await waitFor(() => expect(switchNamespace).toHaveBeenCalledWith('default'))
    expect(screen.getByText(/connected to/i)).toHaveTextContent('Connected to minikube')
    expect(await screen.findByText(/namespace:/i)).toHaveTextContent('Namespace: default')

    const callsBeforeAll = switchNamespace.mock.calls.length
    await user.selectOptions(namespaceSelect, '__all__')
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Namespace' })).toHaveValue('__all__'),
    )
    expect(screen.getByText(/namespace:/i)).toHaveTextContent('Namespace: All namespaces')
    expect(switchNamespace.mock.calls.length).toBe(callsBeforeAll)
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
})
