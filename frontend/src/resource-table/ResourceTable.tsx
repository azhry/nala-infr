import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { deriveRows } from './deriveRows'
import {
  defaultResourceTablePreferences,
  loadResourceTablePreferences,
  saveResourceTablePreferences,
} from './preferences'
import type {
  ResourceRowHealth,
  ResourceTableActionsConfig,
  ResourceTableColumn,
  ResourceTableDensity,
  ResourceTablePreferences,
  ResourceTableRow,
  ResourceTableSort,
} from './types'
import './resource-table.css'

export type ResourceTableProps<Row extends ResourceTableRow> = {
  kindId: string
  label: string
  rows: readonly Row[]
  columns: readonly ResourceTableColumn<Row>[]
  emptyMessage?: string
  loading?: boolean
  error?: string | null
  namespaceScope?: string | null
  namespaceControl?: ReactNode
  summary?: ReactNode
  notices?: ReactNode
  actions?: ResourceTableActionsConfig
  onScroll?: () => void
  onSelectionChange?: (selectedUids: readonly string[]) => void
  onRowActivate?: (row: Row) => void
}

const OVERSCAN_ROWS = 8
const VIEWPORT_HEIGHT = 360
const VIRTUAL_WINDOW_HEIGHT = 1800

function clampWidth(width: number, minimum = 80): number {
  return Math.max(minimum, Math.min(800, width))
}

function sortLabel(
  sort: ResourceTableSort | null,
  columnId: string,
): 'none' | 'ascending' | 'descending' {
  if (sort?.columnId !== columnId) return 'none'
  return sort.direction === 'asc' ? 'ascending' : 'descending'
}

function moveColumn(order: readonly string[], id: string, direction: -1 | 1): string[] {
  const index = order.indexOf(id)
  const nextIndex = index + direction
  if (index < 0 || nextIndex < 0 || nextIndex >= order.length) return [...order]
  const next = [...order]
  ;[next[index], next[nextIndex]] = [next[nextIndex], next[index]]
  return next
}

function HealthBadge({ health }: { health: ResourceRowHealth }) {
  return (
    <span
      className={'resource-table-health tone-' + health.tone}
      aria-label={'Health: ' + health.label}
      title={health.detail}
      data-health={health.tone}
    >
      <svg
        className="resource-table-health-glyph"
        viewBox="0 0 16 16"
        aria-hidden="true"
        focusable="false"
      >
        <path
          d="M8 1.8 14.2 13H1.8L8 1.8Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
        <path
          d="M8 5.6v3.6"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        <circle cx="8" cy="11.1" r="0.8" fill="currentColor" />
      </svg>
      {health.label}
    </span>
  )
}

export function ResourceTable<Row extends ResourceTableRow>({
  kindId,
  label,
  rows,
  columns,
  emptyMessage = 'No resources found.',
  loading = false,
  error = null,
  namespaceScope,
  namespaceControl,
  summary,
  notices,
  actions,
  onScroll,
  onSelectionChange,
  onRowActivate,
}: ResourceTableProps<Row>) {
  const actionsNoteId = useId()
  const columnIds = columns.map((column) => column.id)
  const [preferences, setPreferences] = useState<ResourceTablePreferences>(() =>
    loadResourceTablePreferences(kindId, columnIds),
  )
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [namespace, setNamespace] = useState('__all__')
  const [status, setStatus] = useState('__all__')
  const [selectedUids, setSelectedUids] = useState<Set<string>>(() => new Set())
  const [selectionRows, setSelectionRows] = useState(rows)
  const [scrollTop, setScrollTop] = useState(0)
  const [resizeStart, setResizeStart] = useState<{
    columnId: string
    startX: number
    startWidth: number
  } | null>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const rowRefs = useRef(new Map<string, HTMLTableRowElement>())

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query), 120)
    return () => window.clearTimeout(timer)
  }, [query])

  useEffect(() => {
    saveResourceTablePreferences(kindId, preferences)
  }, [kindId, preferences])

  if (selectionRows !== rows) {
    const available = new Set(rows.map((row) => row.uid))
    setSelectionRows(rows)
    setSelectedUids((current) => new Set([...current].filter((uid) => available.has(uid))))
  }

  const scopedNamespace = typeof namespaceScope === 'string' ? namespaceScope : null
  if (scopedNamespace !== null && namespace !== '__all__') {
    setNamespace('__all__')
  }
  const effectiveNamespace = scopedNamespace === null ? namespace : '__all__'

  useEffect(() => {
    onSelectionChange?.([...selectedUids])
  }, [onSelectionChange, selectedUids])

  useEffect(() => {
    if (!resizeStart) return
    const move = (event: PointerEvent) => {
      const delta = event.clientX - resizeStart.startX
      const column = columns.find((candidate) => candidate.id === resizeStart.columnId)
      const minimum = column?.minWidth ?? 100
      setPreferences((current) => ({
        ...current,
        columnWidths: {
          ...current.columnWidths,
          [resizeStart.columnId]: clampWidth(resizeStart.startWidth + delta, minimum),
        },
      }))
    }
    const stop = () => setResizeStart(null)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
    }
  }, [columns, resizeStart])

  const columnsById = useMemo(
    () => new Map(columns.map((column) => [column.id, column])),
    [columns],
  )
  const orderedColumns = useMemo(() => {
    const knownOrder = preferences.columnOrder.filter((id) => columnsById.has(id))
    const missing = columns.map((column) => column.id).filter((id) => !knownOrder.includes(id))
    return [...knownOrder, ...missing]
      .map((id) => columnsById.get(id))
      .filter((column): column is ResourceTableColumn<Row> => Boolean(column))
  }, [columns, columnsById, preferences.columnOrder])
  const visibleColumns = useMemo(
    () =>
      orderedColumns.filter(
        (column) => column.id === 'name' || !preferences.hiddenColumnIds.includes(column.id),
      ),
    [orderedColumns, preferences.hiddenColumnIds],
  )
  const visibleRows = useMemo(
    () =>
      deriveRows(
        rows,
        visibleColumns,
        { query: debouncedQuery, namespace: effectiveNamespace, status },
        preferences.sort,
      ),
    [debouncedQuery, effectiveNamespace, preferences.sort, rows, status, visibleColumns],
  )

  const namespaceOptions = useMemo(
    () =>
      [...new Set(rows.map((row) => row.namespace).filter((value): value is string => Boolean(value)))].sort(
        (left, right) => left.localeCompare(right),
      ),
    [rows],
  )
  const statusOptions = useMemo(
    () =>
      [...new Set(rows.map((row) => row.status).filter((value): value is string => Boolean(value)))].sort(
        (left, right) => left.localeCompare(right),
      ),
    [rows],
  )

  const density: ResourceTableDensity = preferences.density
  const rowHeight = density === 'compact' ? 30 : 40
  const windowSize = Math.ceil(VIRTUAL_WINDOW_HEIGHT / rowHeight) + OVERSCAN_ROWS * 2
  const maxStartIndex = Math.max(0, visibleRows.length - windowSize)
  const startIndex = Math.min(
    maxStartIndex,
    Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN_ROWS),
  )
  const endIndex = Math.min(visibleRows.length, startIndex + windowSize)
  const renderedRows = visibleRows.slice(startIndex, endIndex)
  const topSpacerHeight = startIndex * rowHeight
  const bottomSpacerHeight = Math.max(0, (visibleRows.length - endIndex) * rowHeight)
  const hasFilters = Boolean(
    query.trim() || (scopedNamespace === null && namespace !== '__all__') || status !== '__all__',
  )
  const hasLabels = rows.some((row) => row.labels && Object.keys(row.labels).length > 0)
  const searchCopy = hasLabels
    ? 'Search ' + label.toLowerCase() + ' by name, namespace, or label'
    : 'Search ' + label.toLowerCase() + ' by name or namespace'
  const searchPlaceholder = hasLabels ? 'Search name, namespace, labels…' : 'Search name or namespace…'

  function updatePreferences(update: (current: ResourceTablePreferences) => ResourceTablePreferences) {
    setPreferences((current) => update(current))
  }

  function toggleColumn(column: ResourceTableColumn<Row>, checked: boolean) {
    if (column.id === 'name') return
    updatePreferences((current) => ({
      ...current,
      hiddenColumnIds: checked
        ? current.hiddenColumnIds.filter((id) => id !== column.id)
        : [...new Set([...current.hiddenColumnIds, column.id])],
    }))
  }

  function changeSort(column: ResourceTableColumn<Row>) {
    if (!column.sortValue) return
    updatePreferences((current) => {
      const direction =
        current.sort?.columnId === column.id && current.sort.direction === 'asc' ? 'desc' : 'asc'
      return { ...current, sort: { columnId: column.id, direction } }
    })
  }

  function toggleSelected(uid: string) {
    setSelectedUids((current) => {
      const next = new Set(current)
      if (next.has(uid)) next.delete(uid)
      else next.add(uid)
      return next
    })
  }

  function focusRow(index: number) {
    if (index < 0 || index >= visibleRows.length) return
    const row = visibleRows[index]
    const top = index * rowHeight
    const bottom = top + rowHeight
    const viewport = viewportRef.current
    if (viewport) {
      const height = viewport.clientHeight || VIEWPORT_HEIGHT
      if (top < viewport.scrollTop) viewport.scrollTop = top
      else if (bottom > viewport.scrollTop + height) viewport.scrollTop = bottom - height
      setScrollTop(viewport.scrollTop)
    }
    window.requestAnimationFrame(() => rowRefs.current.get(row.uid)?.focus())
  }

  function handleRowKeyDown(
    event: ReactKeyboardEvent<HTMLTableRowElement>,
    index: number,
    row: Row,
  ) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      focusRow(index + 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      focusRow(index - 1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      focusRow(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      focusRow(visibleRows.length - 1)
    } else if (event.key === ' ') {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLButtonElement) return
      event.preventDefault()
      toggleSelected(row.uid)
    } else if (event.key === 'Enter') {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLButtonElement) return
      event.preventDefault()
      if (onRowActivate) {
        onRowActivate(row)
      } else {
        toggleSelected(row.uid)
      }
    }
  }

  function handleResizeStart(event: ReactPointerEvent<HTMLButtonElement>, columnId: string) {
    event.preventDefault()
    const column = columnsById.get(columnId)
    if (!column) return
    const currentWidth = preferences.columnWidths[columnId] ?? column.width ?? 180
    setResizeStart({ columnId, startX: event.clientX, startWidth: currentWidth })
  }

  function clearFilters() {
    setQuery('')
    setDebouncedQuery('')
    setNamespace('__all__')
    setStatus('__all__')
  }

  function clearPreferences() {
    setPreferences(defaultResourceTablePreferences(columnIds))
  }

  const emptyCellCount = visibleColumns.length + 1
  const hasNamespaceControl = namespaceControl !== undefined && namespaceControl !== null
  const resolvedPlaceholder = hasNamespaceControl ? 'Search ' + label + '...' : searchPlaceholder
  return (
    <section className={'resource-table-shell density-' + density}>
      <div className="resource-table-toolbar">
        {hasNamespaceControl ? namespaceControl : null}
        {scopedNamespace === null ? (
          hasNamespaceControl ? null : (
            <label className="resource-table-filter resource-table-namespace-filter">
              <span className="sr-only">Namespace filter</span>
              <select
                aria-label="Filter by namespace"
                value={namespace}
                onChange={(event) => setNamespace(event.currentTarget.value)}
              >
                <option value="__all__">All namespaces</option>
                {namespaceOptions.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
          )
        ) : (
          <div
            className={'resource-table-scope' + (hasNamespaceControl ? ' is-compact' : '')}
            role="group"
            aria-label={'Namespace scope: ' + scopedNamespace + ' (read-only)'}
          >
            {hasNamespaceControl ? (
              <>
                <span className="sr-only">Namespace:</span>{' '}
                <span className="sr-only">{scopedNamespace}</span>{' '}
                <span
                  className="resource-table-scope-compact"
                  title={'Namespace scope: ' + scopedNamespace + ' (read-only)'}
                >
                  Read-only
                </span>
                <span className="sr-only">Read-only scope</span>
              </>
            ) : (
              <>
                <span className="resource-table-scope-label">Namespace:</span>{' '}
                <span className="resource-table-scope-value">{scopedNamespace}</span>{' '}
                <span className="resource-table-scope-hint">Read-only scope</span>
              </>
            )}
          </div>
        )}
        <label className="resource-table-search">
          <span className="sr-only">{searchCopy}</span>
          <svg
            className="resource-table-search-icon"
            viewBox="0 0 20 20"
            aria-hidden="true"
            focusable="false"
          >
            <path
              d="M8.5 3a5.5 5.5 0 1 0 3.4 9.8l4.1 4.1 1.4-1.4-4.1-4.1A5.5 5.5 0 0 0 8.5 3Zm0 2a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7Z"
              fill="currentColor"
            />
          </svg>
          <input
            type="search"
            aria-label={searchCopy}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            placeholder={resolvedPlaceholder}
          />
        </label>
        <label className="resource-table-filter resource-table-status-filter">
          <span className="sr-only">Status filter</span>
          <select
            aria-label="Filter by status"
            value={status}
            onChange={(event) => setStatus(event.currentTarget.value)}
          >
            <option value="__all__">All statuses</option>
            {statusOptions.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
        <label className="resource-table-density">
          <span className="sr-only">Row density</span>
          <select
            aria-label="Row density"
            value={density}
            onChange={(event) => {
              const nextDensity: ResourceTableDensity =
                event.currentTarget.value === 'compact' ? 'compact' : 'comfortable'
              updatePreferences((current) => ({
                ...current,
                density: nextDensity,
              }))
            }}
          >
            <option value="comfortable">Comfortable</option>
            <option value="compact">Compact</option>
          </select>
        </label>
        <details className="resource-table-columns-menu">
          <summary aria-label="Configure table columns">Columns</summary>
          <div className="resource-table-column-popover" role="group" aria-label="Column visibility and order">
            {orderedColumns.map((column, index) => {
              const checked = !preferences.hiddenColumnIds.includes(column.id)
              return (
                <div className="resource-table-column-option" key={column.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={column.id === 'name' || (checked && visibleColumns.length === 1)}
                      onChange={(event) => toggleColumn(column, event.currentTarget.checked)}
                    />
                    <span>{column.label}</span>
                  </label>
                  <div className="resource-table-column-order">
                    <button
                      type="button"
                      aria-label={'Move ' + column.label + ' column left'}
                      disabled={index === 0}
                      onClick={() =>
                        updatePreferences((current) => ({
                          ...current,
                          columnOrder: moveColumn(current.columnOrder, column.id, -1),
                        }))
                      }
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      aria-label={'Move ' + column.label + ' column right'}
                      disabled={index === orderedColumns.length - 1}
                      onClick={() =>
                        updatePreferences((current) => ({
                          ...current,
                          columnOrder: moveColumn(current.columnOrder, column.id, 1),
                        }))
                      }
                    >
                      ↓
                    </button>
                  </div>
                </div>
              )
            })}
            <button type="button" className="resource-table-reset" onClick={clearPreferences}>
              Reset saved view
            </button>
          </div>
        </details>
        <button
          type="button"
          className="resource-table-clear"
          onClick={clearFilters}
          disabled={!hasFilters}
        >
          Clear filters
        </button>
        <div className="resource-table-meta" role="status" aria-live="polite">
          {loading
            ? 'Loading ' + label.toLowerCase() + '…'
            : error
              ? label + ' could not be loaded.'
              : visibleRows.length.toLocaleString() +
                ' ' +
                (visibleRows.length === 1 ? 'item' : 'items')}
        </div>
        {actions ? (
          <div className="resource-table-actions">
            <button
              type="button"
              className="resource-table-action-button"
              disabled
              aria-disabled="true"
              aria-describedby={actionsNoteId}
              title={actions.disabledReason}
            >
              {actions.label ?? 'Actions'}
            </button>
            <span
              id={actionsNoteId}
              className={actions.disabledSummary ? 'sr-only' : 'resource-table-actions-note'}
              title={actions.disabledReason}
            >
              {actions.disabledReason}
            </span>
            {actions.disabledSummary ? (
              <span className="resource-table-actions-summary" title={actions.disabledReason}>
                {actions.disabledSummary}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      {summary}

      {notices}

      <div
        className="resource-table-viewport"
        ref={viewportRef}
        onScroll={(event) => {
          setScrollTop(event.currentTarget.scrollTop)
          onScroll?.()
        }}
        tabIndex={0}
        aria-label={label + ' table scroll area'}
      >
        <table
          className="resource-table"
          role="table"
          aria-label={label + ' resources'}
          aria-rowcount={visibleRows.length + 1}
          aria-colcount={visibleColumns.length + 1}
        >
          <thead>
            <tr role="row" aria-rowindex={1}>
              <th scope="col" role="columnheader" className="resource-table-select-header">
                <span className="sr-only">Selection</span>
              </th>
              {visibleColumns.map((column) => {
                const sort = preferences.sort
                const isSorted = sort?.columnId === column.id
                const width = preferences.columnWidths[column.id] ?? column.width ?? 180
                const sortState = isSorted
                  ? ', ' + (sort?.direction === 'asc' ? 'ascending' : 'descending')
                  : ''
                return (
                  <th
                    scope="col"
                    role="columnheader"
                    aria-sort={sortLabel(sort, column.id)}
                    data-column={column.id}
                    key={column.id}
                    style={{ width, minWidth: column.minWidth ?? 100 }}
                  >
                    <div className="resource-table-heading">
                      {column.sortValue ? (
                        <button
                          type="button"
                          className="resource-table-sort"
                          aria-label={'Sort by ' + column.label + sortState}
                          onClick={() => changeSort(column)}
                        >
                          <span>{column.label}</span>
                          <span aria-hidden="true" className="resource-table-sort-indicator">
                            {isSorted ? (sort?.direction === 'asc' ? '↑' : '↓') : '↕'}
                          </span>
                        </button>
                      ) : (
                        <span className="resource-table-heading-label">{column.label}</span>
                      )}
                      <button
                        type="button"
                        className="resource-table-resize"
                        aria-label={'Resize ' + column.label + ' column'}
                        onPointerDown={(event) => handleResizeStart(event, column.id)}
                        onKeyDown={(event) => {
                          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                          event.preventDefault()
                          const currentWidth =
                            preferences.columnWidths[column.id] ?? column.width ?? 180
                          const delta = event.key === 'ArrowRight' ? 16 : -16
                          updatePreferences((current) => ({
                            ...current,
                            columnWidths: {
                              ...current.columnWidths,
                              [column.id]: clampWidth(currentWidth + delta, column.minWidth ?? 100),
                            },
                          }))
                        }}
                      >
                        <span aria-hidden="true" />
                      </button>
                    </div>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr role="row">
                <td role="cell" colSpan={emptyCellCount}>
                  <div className="resource-table-state">
                    <span className="resource-table-skeleton" aria-hidden="true" />
                    Loading resources…
                  </div>
                </td>
              </tr>
            ) : error ? (
              <tr role="row">
                <td role="cell" colSpan={emptyCellCount}>
                  <div className="resource-table-state is-error" role="alert">
                    {error}
                  </div>
                </td>
              </tr>
            ) : visibleRows.length === 0 ? (
              <tr role="row">
                <td role="cell" colSpan={emptyCellCount}>
                  <div className="resource-table-state" role="note">
                    {rows.length > 0 && hasFilters
                      ? 'No resources match the current filters.'
                      : emptyMessage}
                  </div>
                </td>
              </tr>
            ) : (
              <>
                {topSpacerHeight > 0 ? (
                  <tr className="resource-table-spacer" aria-hidden="true">
                    <td colSpan={emptyCellCount} style={{ height: topSpacerHeight }} />
                  </tr>
                ) : null}
                {renderedRows.map((row, visibleIndex) => {
                  const rowIndex = startIndex + visibleIndex
                  const selected = selectedUids.has(row.uid)
                  return (
                    <tr
                      role="row"
                      aria-rowindex={rowIndex + 2}
                      aria-selected={selected}
                      data-resource-row="true"
                      data-health={row.health?.tone}
                      key={row.uid}
                      tabIndex={0}
                      ref={(element) => {
                        if (element) rowRefs.current.set(row.uid, element)
                        else rowRefs.current.delete(row.uid)
                      }}
                      onKeyDown={(event) => handleRowKeyDown(event, rowIndex, row)}
                      onClick={(event) => {
                        if (
                          event.target instanceof HTMLInputElement ||
                          event.target instanceof HTMLButtonElement
                        ) {
                          return
                        }
                        if (onRowActivate) {
                          onRowActivate(row)
                        } else {
                          toggleSelected(row.uid)
                        }
                      }}
                    >
                      <td role="cell" className="resource-table-select-cell">
                        <input
                          type="checkbox"
                          aria-label={'Select ' + row.name}
                          checked={selected}
                          onChange={() => toggleSelected(row.uid)}
                        />
                      </td>
                      {visibleColumns.map((column) => (
                        <td
                          role="cell"
                          data-column={column.id}
                          key={column.id}
                          style={{ width: preferences.columnWidths[column.id] ?? column.width ?? 180 }}
                        >
                          {column.id === 'name' ? (
                            <span className="resource-table-name-cell">
                              <span className="resource-table-name-text">{column.cell(row)}</span>
                              {row.health &&
                              (row.health.tone === 'unhealthy' || row.health.tone === 'attention') ? (
                                <HealthBadge health={row.health} />
                              ) : null}
                            </span>
                          ) : (
                            column.cell(row)
                          )}
                        </td>
                      ))}
                    </tr>
                  )
                })}
                {bottomSpacerHeight > 0 ? (
                  <tr className="resource-table-spacer" aria-hidden="true">
                    <td colSpan={emptyCellCount} style={{ height: bottomSpacerHeight }} />
                  </tr>
                ) : null}
              </>
            )}
          </tbody>
        </table>
      </div>
      <p className="resource-table-selection sr-only" aria-live="polite">
        {selectedUids.size === 0
          ? 'No rows selected'
          : selectedUids.size.toLocaleString() + (selectedUids.size === 1 ? ' row selected' : ' rows selected')}
      </p>
    </section>
  )
}
