import type { ReactNode } from 'react'

export type ResourceHealthTone = 'healthy' | 'unhealthy' | 'attention' | 'neutral'

export type ResourceRowHealth = {
  tone: ResourceHealthTone
  label: string
  detail?: string
}

export type ResourceTableRow = {
  uid: string
  name: string
  namespace?: string | null
  labels?: Readonly<Record<string, string>>
  status?: string | null
  age?: string | null
  metrics?: Readonly<Record<string, string>>
  health?: ResourceRowHealth
}

export type ResourceActionIntent = {
  action: string
  selectedUids: readonly string[]
}

export type ResourceActionHandler = (intent: ResourceActionIntent) => void | Promise<void>

export type ResourceTableActionsConfig = {
  label?: string
  disabledReason: string
  disabledSummary?: string
  onIntent?: ResourceActionHandler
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
