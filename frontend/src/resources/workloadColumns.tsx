import type { ResourceTableColumn, ResourceRowHealth } from '../resource-table/types'
import type { ResourceRow } from '../shell/types'
import type { WorkloadKindId } from './resourceController'

export type WorkloadTableRow = ResourceRow & {
  health: ResourceRowHealth
}

function metricCell(row: ResourceRow, key: string, fallback = '—'): string {
  const value = row.metrics[key]
  return value === undefined || value === '' ? fallback : value
}

function metricNumber(row: ResourceRow, key: string): number | null {
  const value = row.metrics[key]
  if (value === undefined) {
    return null
  }
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) ? parsed : null
}

function suspendLabel(value: string | undefined): string {
  if (value === undefined || value === '') {
    return '-'
  }
  if (value === 'true') {
    return 'Yes'
  }
  if (value === 'false') {
    return 'No'
  }
  return value
}

function statusTone(status: string): 'positive' | 'warning' | 'danger' | 'neutral' {
  const normalized = status.toLowerCase()
  if (
    ['running', 'ready', 'active', 'complete', 'completed', 'succeeded', 'bound', 'available'].includes(
      normalized,
    )
  ) {
    return 'positive'
  }
  if (
    ['pending', 'containercreating', 'terminating', 'progressing', 'updating', 'scheduled'].includes(
      normalized,
    )
  ) {
    return 'warning'
  }
  if (['failed', 'error', 'unknown', 'crashloopbackoff'].includes(normalized)) {
    return 'danger'
  }
  return 'neutral'
}

function statusCell(row: ResourceRow) {
  if (!row.status) {
    return '—'
  }
  return (
    <span className={'workload-status workload-status-' + statusTone(row.status)}>
      {row.status}
    </span>
  )
}

const NAME: ResourceTableColumn<WorkloadTableRow> = {
  id: 'name',
  label: 'Name',
  width: 260,
  minWidth: 160,
  hideable: false,
  cell: (row) => row.name,
  sortValue: (row) => row.name,
}

const NAMESPACE: ResourceTableColumn<WorkloadTableRow> = {
  id: 'namespace',
  label: 'Namespace',
  width: 150,
  minWidth: 110,
  cell: (row) => row.namespace ?? '—',
  sortValue: (row) => row.namespace ?? '',
}

const STATUS: ResourceTableColumn<WorkloadTableRow> = {
  id: 'status',
  label: 'Status',
  width: 115,
  minWidth: 90,
  cell: (row) => statusCell(row),
  sortValue: (row) => row.status ?? '',
}

const AGE: ResourceTableColumn<WorkloadTableRow> = {
  id: 'age',
  label: 'Age',
  width: 80,
  minWidth: 64,
  cell: (row) => row.age ?? '—',
  sortValue: (row) => row.age ?? '',
}

function countColumn(
  id: string,
  label: string,
  metricKey: string,
  width = 90,
): ResourceTableColumn<WorkloadTableRow> {
  return {
    id,
    label,
    width,
    minWidth: 68,
    cell: (row) => metricCell(row, metricKey),
    sortValue: (row) => metricNumber(row, metricKey),
  }
}

const POD_COLUMNS: readonly ResourceTableColumn<WorkloadTableRow>[] = [
  NAME,
  NAMESPACE,
  STATUS,
  countColumn('ready', 'Ready', 'containers_ready'),
  countColumn('restarts', 'Restarts', 'restart_count'),
  {
    id: 'node',
    label: 'Node',
    width: 150,
    minWidth: 100,
    cell: (row) => metricCell(row, 'node'),
    sortValue: (row) => row.metrics.node ?? '',
  },
  AGE,
]

const DEPLOYMENT_COLUMNS: readonly ResourceTableColumn<WorkloadTableRow>[] = [
  NAME,
  NAMESPACE,
  countColumn('ready', 'Ready', 'ready'),
  countColumn('desired', 'Desired', 'desired'),
  countColumn('available', 'Available', 'available'),
  AGE,
]

const DAEMON_SET_COLUMNS: readonly ResourceTableColumn<WorkloadTableRow>[] = [
  NAME,
  NAMESPACE,
  countColumn('ready', 'Ready', 'ready'),
  countColumn('desired', 'Desired', 'desired'),
  countColumn('available', 'Available', 'available'),
  countColumn('updated', 'Updated', 'updated'),
  AGE,
]

const JOB_COLUMNS: readonly ResourceTableColumn<WorkloadTableRow>[] = [
  NAME,
  NAMESPACE,
  {
    id: 'completions',
    label: 'Completions',
    width: 110,
    minWidth: 80,
    cell: (row) => row.metrics.completions ?? row.metrics.succeeded ?? '—',
    sortValue: (row) =>
      metricNumber(row, 'completions') ?? metricNumber(row, 'succeeded') ?? null,
  },
  STATUS,
  AGE,
]

const CRON_JOB_COLUMNS: readonly ResourceTableColumn<WorkloadTableRow>[] = [
  NAME,
  NAMESPACE,
  {
    id: 'schedule',
    label: 'Schedule',
    width: 150,
    minWidth: 100,
    cell: (row) => metricCell(row, 'schedule'),
    sortValue: (row) => row.metrics.schedule ?? '',
  },
  {
    id: 'suspend',
    label: 'Suspend',
    width: 90,
    minWidth: 70,
    cell: (row) => suspendLabel(row.metrics.suspend),
    sortValue: (row) => suspendLabel(row.metrics.suspend),
  },
  {
    id: 'last_schedule',
    label: 'Last schedule',
    width: 170,
    minWidth: 110,
    cell: (row) => row.metrics.last_schedule ?? '',
    sortValue: (row) => row.metrics.last_schedule ?? '',
  },
  STATUS,
  AGE,
]

export function workloadColumns(kind: WorkloadKindId): readonly ResourceTableColumn<WorkloadTableRow>[] {
  switch (kind) {
    case 'pods':
      return POD_COLUMNS
    case 'deployments':
    case 'stateful_sets':
    case 'replica_sets':
      return DEPLOYMENT_COLUMNS
    case 'daemon_sets':
      return DAEMON_SET_COLUMNS
    case 'jobs':
      return JOB_COLUMNS
    case 'cron_jobs':
      return CRON_JOB_COLUMNS
  }
}
