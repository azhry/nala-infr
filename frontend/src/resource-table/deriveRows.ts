import type {
  ResourceTableColumn,
  ResourceTableRow,
  ResourceTableSort,
} from './types'

export type ResourceTableFilters = {
  query: string
  namespace: string
  status: string
}

function fold(value: string): string {
  return value.toLowerCase()
}

function matchesQuery(row: ResourceTableRow, terms: readonly string[]): boolean {
  if (terms.length === 0) return true
  const name = fold(row.name)
  const namespace = fold(row.namespace ?? '')
  const labels = row.labels
  return terms.every((term) => {
    if (name.includes(term) || namespace.includes(term)) return true
    if (!labels) return false
    for (const key in labels) {
      if (fold(key).includes(term) || fold(labels[key] ?? '').includes(term)) return true
    }
    return false
  })
}

function compareValues(left: string | number | null | undefined, right: string | number | null | undefined): number {
  if (left == null && right == null) return 0
  if (left == null) return 1
  if (right == null) return -1
  if (typeof left === 'number' && typeof right === 'number') return left - right
  return String(left).localeCompare(String(right), undefined, { numeric: true, sensitivity: 'base' })
}

export function deriveRows<Row extends ResourceTableRow>(
  rows: readonly Row[],
  columns: readonly ResourceTableColumn<Row>[],
  filters: ResourceTableFilters,
  sort: ResourceTableSort | null,
): Row[] {
  const terms = fold(filters.query.trim())
    .split(/\s+/)
    .filter(Boolean)
  const matches = rows.filter((row) => {
    if (filters.namespace && filters.namespace !== '__all__' && (row.namespace ?? '') !== filters.namespace) {
      return false
    }
    if (filters.status && filters.status !== '__all__' && (row.status ?? '') !== filters.status) {
      return false
    }
    return matchesQuery(row, terms)
  })

  if (!sort) return matches
  const column = columns.find((candidate) => candidate.id === sort.columnId)
  if (!column?.sortValue) return matches
  const direction = sort.direction === 'asc' ? 1 : -1
  return matches
    .map((row, index) => ({ row, index, value: column.sortValue?.(row) }))
    .sort((left, right) => direction * compareValues(left.value, right.value) || left.index - right.index)
    .map(({ row }) => row)
}
