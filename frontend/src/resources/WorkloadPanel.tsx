import { useState, type ReactNode } from 'react'
import { ResourceTable } from '../resource-table/ResourceTable'
import type { ResourceKindView, WorkloadKindId } from './resourceController'
import { ResourceDetailDrawer } from './ResourceDetailDrawer'
import { READ_ONLY_ACTION_REASON } from './workloadActions'
import { workloadColumns, type WorkloadTableRow } from './workloadColumns'
import { evaluateWorkloadHealth, summarizePods } from './workloadHealth'
import './workloads.css'

type WorkloadPanelProps = {
  kind: WorkloadKindId
  label: string
  view: ResourceKindView
  namespaceScope: string | null
  namespaceControl?: ReactNode
}

export function WorkloadPanel({
  kind,
  label,
  view,
  namespaceScope,
  namespaceControl,
}: WorkloadPanelProps) {
  const [detail, setDetail] = useState<{ uid: string; name: string } | null>(null)

  const scopedRows =
    namespaceScope === null
      ? view.rows
      : view.rows.filter((row) => row.namespace === namespaceScope)
  const tableRows: WorkloadTableRow[] = scopedRows.map((row) => ({
    ...row,
    health: evaluateWorkloadHealth(kind, row),
  }))

  const liveDetailRow = detail
    ? view.rows.find((row) => row.uid === detail.uid) ?? null
    : null
  const detailRow: WorkloadTableRow | null = liveDetailRow
    ? { ...liveDetailRow, health: evaluateWorkloadHealth(kind, liveDetailRow) }
    : null

  const loading = view.loading
  const emptyInCache = view.rows.length === 0
  const fullError = !loading && scopedRows.length === 0 && emptyInCache && view.error !== null
  const tableError = fullError ? view.error?.message ?? null : null
  const syncingNotice =
    view.hydrated && view.syncState === 'syncing' ? `Syncing ${label.toLowerCase()}… showing cached rows.` : null
  const errorNotice =
    !fullError && view.error !== null && (view.hydrated || view.rows.length > 0)
      ? `Showing cached ${label.toLowerCase()}; latest sync failed: ${view.error.message}`
      : null
  const emptyMessage =
    namespaceScope === null
      ? `No ${label.toLowerCase()} found.`
      : `No ${label.toLowerCase()} in namespace "${namespaceScope}".`

  const summary = kind === 'pods' ? summarizePods(scopedRows) : null
  const podSummary =
    summary && !loading && !fullError ? (
      <section className="pod-summary" aria-label="Pod status summary">
        <dl className="pod-summary-list">
          <div>
            <dt>Total pods</dt>
            <dd>{summary.total}</dd>
          </div>
          <div>
            <dt>Running</dt>
            <dd>{summary.running}</dd>
          </div>
          <div>
            <dt>Unhealthy</dt>
            <dd>{summary.unhealthy}</dd>
          </div>
          <div>
            <dt>Needs attention</dt>
            <dd>{summary.needsAttention}</dd>
          </div>
        </dl>
      </section>
    ) : null
  const notices =
    syncingNotice || errorNotice ? (
      <>
        {syncingNotice ? (
          <div className="banner banner-info workload-notice" role="status">
            <span>{syncingNotice}</span>
          </div>
        ) : null}
        {errorNotice ? (
          <div className="banner banner-warning workload-notice" role="status">
            <span>{errorNotice}</span>
          </div>
        ) : null}
      </>
    ) : null

  return (
    <div className="workload-panel">
      <ResourceTable<WorkloadTableRow>
        kindId={kind}
        label={label}
        rows={tableRows}
        columns={workloadColumns(kind)}
        emptyMessage={emptyMessage}
        loading={loading}
        error={tableError}
        namespaceScope={namespaceScope}
        namespaceControl={namespaceControl}
        summary={podSummary}
        notices={notices}
        actions={{
          label: 'Actions',
          disabledReason: READ_ONLY_ACTION_REASON,
          disabledSummary: 'Read-only',
        }}
        onRowActivate={(row) => {
          setDetail({ uid: row.uid, name: row.name })
        }}
      />

      {detail ? (
        <ResourceDetailDrawer
          kind={kind}
          kindLabel={label}
          uid={detail.uid}
          name={detail.name}
          row={detailRow}
          onClose={() => setDetail(null)}
        />
      ) : null}
    </div>
  )
}
