import type { ReactNode } from 'react'

export type ResourceTableRow = {
  uid: string
  name: string
  namespace?: string | null
  labels?: Readonly<Record<string, string>>
  status?: string | null
  age?: string | null
}

export type ResourceTableSort = {
  columnId: string
  direction: 'asc' | 'desc'
}

export type ResourceTableDensity = 'comfortable' | 'compact'

export type ResourceTablePreferences = {
  columnOrder: string[]
  hiddenColumnIds: string[]
  columnWidths: Record<string, number>
  density: ResourceTableDensity
  sort: ResourceTableSort | null
}

export type ResourceTableColumn<Row extends ResourceTableRow = ResourceTableRow> = {
  id: string
  label: string
  cell: (row: Row) => ReactNode
  sortValue?: (row: Row) => string | number | null | undefined
  width?: number
  minWidth?: number
  hideable?: boolean
}
