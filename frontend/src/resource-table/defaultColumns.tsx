import type { ResourceTableColumn, ResourceTableRow } from './types'

export const COMMON_RESOURCE_COLUMNS: readonly ResourceTableColumn<ResourceTableRow>[] = [
  {
    id: 'name',
    label: 'Name',
    width: 240,
    minWidth: 150,
    hideable: false,
    cell: (row) => row.name,
    sortValue: (row) => row.name,
  },
  {
    id: 'namespace',
    label: 'Namespace',
    width: 180,
    minWidth: 120,
    cell: (row) => row.namespace ?? '—',
    sortValue: (row) => row.namespace ?? '',
  },
  {
    id: 'status',
    label: 'Status',
    width: 130,
    minWidth: 100,
    cell: (row) => row.status ?? '—',
    sortValue: (row) => row.status ?? '',
  },
  {
    id: 'age',
    label: 'Age',
    width: 100,
    minWidth: 80,
    cell: (row) => row.age ?? '—',
    sortValue: (row) => row.age ?? '',
  },
]
