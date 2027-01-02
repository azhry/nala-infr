import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createBenchmarkRows } from './benchmarkData'
import { deriveRows } from './deriveRows'
import { ResourceTable } from './ResourceTable'
import type { ResourceTableColumn, ResourceTableRow } from './types'

type TestRow = ResourceTableRow & { sequence: number }

const columns: readonly ResourceTableColumn<TestRow>[] = [
  {
    id: 'name',
    label: 'Name',
    width: 220,
    cell: (row) => row.name,
    sortValue: (row) => row.name,
  },
  {
    id: 'sequence',
    label: 'Sequence',
    width: 110,
    cell: (row) => row.sequence,
    sortValue: (row) => row.sequence,
  },
]

const benchmarkColumns: readonly ResourceTableColumn<ResourceTableRow>[] = [
  {
    id: 'name',
    label: 'Name',
    width: 240,
    cell: (row) => row.name,
    sortValue: (row) => row.name,
  },
]

const rows: TestRow[] = [
  {
    uid: 'uid-1',
    name: 'edge-api',
    namespace: 'apps',
    labels: { app: 'gateway', owner: 'platform' },
    status: 'Ready',
    age: '4d',
    sequence: 2,
  },
  {
    uid: 'uid-2',
    name: 'batch-runner',
    namespace: 'jobs',
    labels: { app: 'worker' },
    status: 'Pending',
    age: '1h',
    sequence: 1,
  },
  {
    uid: 'uid-3',
    name: 'edge-cache',
    namespace: 'apps',
    labels: { app: 'gateway' },
    status: 'Ready',
    age: '8d',
    sequence: 3,
  },
]

beforeEach(() => {
  window.localStorage.clear()
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
    window.setTimeout(() => callback(performance.now()), 0),
  )
  vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id))
})

describe('ResourceTable', () => {
  it('shows a truthful empty state and loading, error, and filtered-empty states', async () => {
    const { rerender } = render(
      <ResourceTable kindId="services" label="Services" rows={[]} columns={columns} emptyMessage="No resource data is connected." />,
    )
    expect(screen.getByText('No resource data is connected.')).toBeInTheDocument()

    rerender(
      <ResourceTable kindId="services" label="Services" rows={[]} columns={columns} loading />,
    )
    expect(screen.getByRole('status')).toHaveTextContent('Loading services…')
    expect(screen.getByText('Loading resources…')).toBeInTheDocument()

    rerender(
      <ResourceTable kindId="services" label="Services" rows={[]} columns={columns} error="Read failed." />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Read failed.')

    rerender(<ResourceTable kindId="services" label="Services" rows={rows} columns={columns} />)
    await userEvent.setup().type(screen.getByRole('searchbox'), 'no-such-item')
    expect(await screen.findByText('No resources match the current filters.')).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(await screen.findByText('3 items')).toBeInTheDocument()
  })

  it('debounces local search, filters by namespace and status, and clears all filters', async () => {
    const user = userEvent.setup()
    render(<ResourceTable kindId="services" label="Services" rows={rows} columns={columns} />)

    const search = screen.getByRole('searchbox')
    await user.type(search, 'gateway')
    expect(await screen.findByText('2 items')).toBeInTheDocument()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter by namespace' }), 'apps')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter by status' }), 'Ready')
    expect(screen.getByText('2 items')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(await screen.findByText('3 items')).toBeInTheDocument()
    expect(search).toHaveValue('')
  })

  it('keeps selected UIDs across row updates and removes selections after UID removal', async () => {
    const user = userEvent.setup()
    const onSelectionChange = vi.fn()
    const { rerender } = render(
      <ResourceTable kindId="services" label="Services" rows={rows} columns={columns} onSelectionChange={onSelectionChange} />,
    )
    await user.click(screen.getByRole('checkbox', { name: 'Select edge-api' }))
    expect(await screen.findByText('1 row selected')).toBeInTheDocument()

    const updatedRows = rows.map((row) =>
      row.uid === 'uid-1' ? { ...row, name: 'edge-api-renamed' } : row,
    )
    rerender(
      <ResourceTable kindId="services" label="Services" rows={updatedRows} columns={columns} onSelectionChange={onSelectionChange} />,
    )
    expect(screen.getByRole('checkbox', { name: 'Select edge-api-renamed' })).toBeChecked()
    expect(screen.getByText('1 row selected')).toBeInTheDocument()

    rerender(
      <ResourceTable kindId="services" label="Services" rows={updatedRows.slice(1)} columns={columns} onSelectionChange={onSelectionChange} />,
    )
    expect(await screen.findByText('No rows selected')).toBeInTheDocument()
    expect(onSelectionChange).toHaveBeenLastCalledWith([])
  })

  it('supports keyboard row movement and selection', async () => {
    const user = userEvent.setup()
    render(<ResourceTable kindId="services" label="Services" rows={rows} columns={columns} />)
    const firstRow = screen.getByRole('row', { name: /edge-api/ })
    firstRow.focus()
    await user.keyboard('{ArrowDown}')
    const secondRow = screen.getByRole('row', { name: /batch-runner/ })
    await waitFor(() => expect(secondRow).toHaveFocus())
    await user.keyboard('{Enter}')
    expect(screen.getByRole('checkbox', { name: 'Select batch-runner' })).toBeChecked()
  })

  it('virtualizes 10,000 clearly synthetic rows to fewer than 100 rendered resource rows', () => {
    const syntheticRows = createBenchmarkRows()
    const sourceSnapshot = syntheticRows.map((row) => row.uid)
    render(
      <ResourceTable
        kindId="__test_benchmark__"
        label="Synthetic services"
        rows={syntheticRows}
        columns={benchmarkColumns}
      />,
    )

    expect(screen.getByRole('table', { name: 'Synthetic services resources' })).toHaveAttribute(
      'aria-rowcount',
      '10001',
    )
    expect(document.querySelectorAll('[data-resource-row="true"]').length).toBeLessThan(100)
    expect(syntheticRows.map((row) => row.uid)).toEqual(sourceSnapshot)
    expect(screen.queryByText(/minikube|10\.0\.0\./i)).not.toBeInTheDocument()
  })

  it('keeps a filtered result visible after filtering from the bottom of a virtual list', async () => {
    const user = userEvent.setup()
    render(
      <ResourceTable
        kindId="__test_scrolled_benchmark__"
        label="Synthetic services"
        rows={createBenchmarkRows()}
        columns={benchmarkColumns}
      />,
    )
    const viewport = screen.getByLabelText('Synthetic services table scroll area')
    Object.defineProperty(viewport, 'scrollTop', { configurable: true, value: 500_000, writable: true })
    fireEvent.scroll(viewport)
    expect(screen.getByText('synthetic-service-09999')).toBeInTheDocument()

    await user.type(screen.getByRole('searchbox'), 'synthetic-service-00001')
    expect(await screen.findByText('1 item')).toBeInTheDocument()
    expect(screen.getByText('synthetic-service-00001')).toBeInTheDocument()
  })

  it('filters 10,000 rows within the 50 ms local budget without changing source objects', () => {
    const syntheticRows = createBenchmarkRows()
    const firstRow = syntheticRows[0]
    const sourceOrder = syntheticRows.slice(0, 20)
    const startedAt = performance.now()
    const filtered = deriveRows(
      syntheticRows,
      benchmarkColumns,
      { query: 'synthetic-service-09999', namespace: '__all__', status: '__all__' },
      null,
    )
    const elapsedMs = performance.now() - startedAt

    expect(filtered).toHaveLength(1)
    expect(elapsedMs).toBeLessThanOrEqual(50)
    expect(syntheticRows[0]).toBe(firstRow)
    expect(syntheticRows.slice(0, 20)).toEqual(sourceOrder)
  })

  it('activates rows with click and Enter while checkbox and Space only select', async () => {
    const user = userEvent.setup()
    const onRowActivate = vi.fn()
    render(
      <ResourceTable
        kindId="workloads"
        label="Pods"
        rows={rows}
        columns={columns}
        onRowActivate={onRowActivate}
      />,
    )

    const firstRow = screen.getByRole('row', { name: /edge-api/ })
    await user.click(within(firstRow).getByText('edge-api'))
    expect(onRowActivate).toHaveBeenCalledTimes(1)
    expect(onRowActivate).toHaveBeenLastCalledWith(rows[0])

    const checkbox = screen.getByRole('checkbox', { name: 'Select edge-api' })
    await user.click(checkbox)
    expect(checkbox).toBeChecked()
    expect(onRowActivate).toHaveBeenCalledTimes(1)

    firstRow.focus()
    await user.keyboard('{Enter}')
    expect(onRowActivate).toHaveBeenCalledTimes(2)
    expect(checkbox).toBeChecked()

    await user.keyboard(' ')
    expect(checkbox).not.toBeChecked()
    expect(onRowActivate).toHaveBeenCalledTimes(2)

    await user.keyboard(' ')
    expect(checkbox).toBeChecked()
    expect(onRowActivate).toHaveBeenCalledTimes(2)
  })

  it('replaces the local namespace selector with a read-only scope indicator and resets a stale local filter', async () => {
    const user = userEvent.setup()
    const { rerender } = render(
      <ResourceTable kindId="scoped" label="Pods" rows={rows} columns={columns} />,
    )
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter by namespace' }), 'jobs')
    expect(screen.getByText('1 item')).toBeInTheDocument()

    const scopedRows = rows.filter((row) => row.namespace === 'apps')
    rerender(
      <ResourceTable
        kindId="scoped"
        label="Pods"
        rows={scopedRows}
        columns={columns}
        namespaceScope="apps"
      />,
    )
    expect(screen.queryByRole('combobox', { name: 'Filter by namespace' })).not.toBeInTheDocument()
    const appsScope = screen.getByRole('group', {
      name: 'Namespace scope: apps (read-only)',
    })
    expect(within(appsScope).getByText('Namespace:')).toBeInTheDocument()
    expect(within(appsScope).getByText('apps')).toBeInTheDocument()
    expect(within(appsScope).getByText('Read-only scope')).toBeInTheDocument()
    expect(screen.getByText('2 items')).toBeInTheDocument()

    rerender(
      <ResourceTable
        kindId="scoped"
        label="Pods"
        rows={rows.filter((row) => row.namespace === 'jobs')}
        columns={columns}
        namespaceScope="jobs"
      />,
    )
    const jobsScope = screen.getByRole('group', {
      name: 'Namespace scope: jobs (read-only)',
    })
    expect(within(jobsScope).getByText('jobs')).toBeInTheDocument()
    expect(screen.getByText('1 item')).toBeInTheDocument()
    expect(screen.getByText('batch-runner')).toBeInTheDocument()

    // Empty and filtered-empty states remain consistent in scoped use.
    rerender(
      <ResourceTable
        kindId="scoped"
        label="Pods"
        rows={[]}
        columns={columns}
        namespaceScope="jobs"
        emptyMessage="No pods in namespace jobs."
      />,
    )
    expect(screen.getByText('No pods in namespace jobs.')).toBeInTheDocument()
    rerender(
      <ResourceTable
        kindId="scoped"
        label="Pods"
        rows={rows.filter((row) => row.namespace === 'apps')}
        columns={columns}
        namespaceScope="apps"
      />,
    )
    await user.type(screen.getByRole('searchbox'), 'no-such-pod')
    expect(await screen.findByText('No resources match the current filters.')).toBeInTheDocument()
  })

  it('renders a shell namespace slot in place of the local filter and uses the kind placeholder', () => {
    render(
      <ResourceTable
        kindId="services"
        label="Services"
        rows={rows}
        columns={columns}
        namespaceControl={
          <select aria-label="Namespace" defaultValue="apps">
            <option value="apps">apps</option>
          </select>
        }
      />,
    )

    expect(screen.getByRole('combobox', { name: 'Namespace' })).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Filter by namespace' })).not.toBeInTheDocument()
    expect(screen.getByRole('searchbox')).toHaveAttribute('placeholder', 'Search Services...')
  })

  it('uses truthful name and namespace search copy when rows have no labels', async () => {
    const user = userEvent.setup()
    const labelFree = rows.map(({ uid, name, namespace, status, age, sequence }) => ({
      uid,
      name,
      namespace,
      status,
      age,
      sequence,
    }))
    render(<ResourceTable kindId="pods" label="Pods" rows={labelFree} columns={columns} />)

    const search = screen.getByRole('searchbox', {
      name: 'Search pods by name or namespace',
    })
    expect(search).toHaveAttribute('placeholder', 'Search name or namespace…')
    expect(screen.queryByText(/label/i)).not.toBeInTheDocument()

    await user.type(search, 'jobs')
    expect(await screen.findByText('1 item')).toBeInTheDocument()
    expect(screen.getByText('batch-runner')).toBeInTheDocument()
  })

  it('renders accessible text health emphasis and a disabled actions affordance', () => {
    const healthRows: TestRow[] = [
      {
        ...rows[0],
        health: { tone: 'unhealthy', label: 'Unhealthy', detail: 'Phase Pending' },
      },
      {
        ...rows[1],
        health: { tone: 'healthy', label: 'Healthy' },
      },
    ]
    render(
      <ResourceTable
        kindId="pods-health"
        label="Pods"
        rows={healthRows}
        columns={columns}
        actions={{
          label: 'Actions',
          disabledReason: 'Read-only workload view.',
        }}
      />,
    )

    const unhealthyRow = screen.getByRole('row', { name: /edge-api/ })
    expect(unhealthyRow).toHaveAttribute('data-health', 'unhealthy')
    expect(within(unhealthyRow).getByText('Unhealthy')).toBeVisible()
    const badge = within(unhealthyRow).getByLabelText('Health: Unhealthy')
    expect(badge).toHaveAttribute('data-health', 'unhealthy')
    expect(badge).toHaveClass('tone-unhealthy')
    expect(badge).toHaveAttribute('title', 'Phase Pending')
    const glyph = badge.querySelector('.resource-table-health-glyph')
    expect(glyph).not.toBeNull()
    expect(glyph).toHaveAttribute('aria-hidden', 'true')

    const healthyRow = screen.getByRole('row', { name: /batch-runner/ })
    expect(healthyRow).toHaveAttribute('data-health', 'healthy')

    const actions = screen.getByRole('button', { name: 'Actions' })
    expect(actions).toBeDisabled()
    expect(actions).toHaveAttribute('aria-disabled', 'true')
    expect(actions).toHaveAttribute('title', 'Read-only workload view.')
    expect(actions).toHaveAccessibleDescription('Read-only workload view.')
    const reason = screen.getByText('Read-only workload view.')
    expect(reason).toBeVisible()
    expect(reason).toHaveClass('resource-table-actions-note')
  })

  it('shows a compact disabled actions summary while keeping the full reason accessible', () => {
    const reason =
      'Actions are disabled in this read-only workload view. No cluster mutations are available.'
    render(
      <ResourceTable
        kindId="pods-actions-summary"
        label="Pods"
        rows={rows}
        columns={columns}
        actions={{
          label: 'Actions',
          disabledReason: reason,
          disabledSummary: 'Read-only',
        }}
      />,
    )

    const actions = screen.getByRole('button', { name: 'Actions' })
    expect(actions).toBeDisabled()
    expect(actions).toHaveAttribute('aria-disabled', 'true')
    expect(actions).toHaveAttribute('title', reason)
    expect(actions).toHaveAccessibleDescription(reason)

    const summary = screen.getByText('Read-only')
    expect(summary).toBeVisible()
    expect(summary).toHaveClass('resource-table-actions-summary')
    expect(summary).toHaveAttribute('title', reason)
    expect(screen.getByText(reason)).toHaveClass('sr-only')
  })

  it('supports accessible sort, column visibility/order, and density preferences', async () => {
    const user = userEvent.setup()
    render(<ResourceTable kindId="services" label="Services" rows={rows} columns={columns} />)

    await user.click(screen.getByRole('button', { name: 'Sort by Sequence' }))
    expect(screen.getByRole('button', { name: 'Sort by Sequence, ascending' })).toBeInTheDocument()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Row density' }), 'compact')
    const columnMenu = screen.getByRole('group', { name: 'Column visibility and order' })
    await user.click(within(columnMenu).getByRole('checkbox', { name: 'Sequence' }))
    expect(screen.queryByRole('columnheader', { name: 'Sequence' })).not.toBeInTheDocument()
    await user.click(within(columnMenu).getByRole('checkbox', { name: 'Sequence' }))
    await user.click(within(columnMenu).getByRole('button', { name: 'Move Sequence column left' }))
    expect(screen.getAllByRole('columnheader')[1]).toHaveTextContent('Sequence')
    const resizeName = screen.getByRole('button', { name: 'Resize Name column' })
    resizeName.focus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getAllByRole('columnheader')[2]).toHaveStyle({ width: '236px' })
    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(window.localStorage.getItem('nala.resource-table.preferences.v1')).toContain('compact')
    expect(window.localStorage.getItem('nala.resource-table.preferences.v1')).toContain('236')
  })
})
