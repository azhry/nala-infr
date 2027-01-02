import { useEffect, useId } from 'react'
import type { WorkloadKindId } from './resourceController'
import { READ_ONLY_ACTION_REASON } from './workloadActions'
import type { WorkloadTableRow } from './workloadColumns'

type ResourceDetailDrawerProps = {
  kind: WorkloadKindId
  kindLabel: string
  uid: string
  name: string
  row: WorkloadTableRow | null
  onClose: () => void
}

export function ResourceDetailDrawer({
  kind,
  kindLabel,
  uid,
  name,
  row,
  onClose,
}: ResourceDetailDrawerProps) {
  const titleId = useId()
  const actionsNoteId = useId()
  const metrics = row ? Object.entries(row.metrics).sort(([left], [right]) => left.localeCompare(right)) : []

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  return (
    <div className="resource-detail-layer">
      <div className="resource-detail-backdrop" aria-hidden="true" onClick={onClose} />
      <aside
        className="resource-detail-drawer"
        data-kind={kind}
        role="dialog"
        aria-labelledby={titleId}
        aria-label={'Resource details: ' + (row?.name ?? name)}
      >
        <header className="resource-detail-header">
          <div>
            <p className="state-eyebrow">{kindLabel}</p>
            <h2 id={titleId}>{row?.name ?? name}</h2>
          </div>
          <button
            type="button"
            className="resource-detail-close"
            aria-label="Close resource details"
            onClick={onClose}
          >
            Close
          </button>
        </header>

        {row ? (
          <div className="resource-detail-body">
            <dl className="resource-detail-fields">
              <div>
                <dt>Kind</dt>
                <dd>{kindLabel}</dd>
              </div>
              <div>
                <dt>Name</dt>
                <dd>{row.name}</dd>
              </div>
              <div>
                <dt>Namespace</dt>
                <dd>{row.namespace ?? '—'}</dd>
              </div>
              <div>
                <dt>UID</dt>
                <dd>{row.uid}</dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>{row.status ?? '—'}</dd>
              </div>
              <div>
                <dt>Age</dt>
                <dd>{row.age ?? '—'}</dd>
              </div>
              <div>
                <dt>Health</dt>
                <dd>
                  <span
                    className={'resource-table-health tone-' + row.health.tone}
                    data-health={row.health.tone}
                  >
                    {row.health.label}
                    {row.health.detail ? ' — ' + row.health.detail : ''}
                  </span>
                </dd>
              </div>
            </dl>

            <section className="resource-detail-section" aria-label="Cached metrics">
              <h3>Cached metrics</h3>
              {metrics.length > 0 ? (
                <dl className="resource-detail-metrics">
                  {metrics.map(([key, value]) => (
                    <div key={key}>
                      <dt>{key}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="state-detail">No cached metrics available.</p>
              )}
            </section>

            <p className="resource-detail-footnote">
              Summary-only view from cached safe fields. Raw objects, YAML, and logs are not shown.
            </p>
          </div>
        ) : (
          <div className="resource-detail-body">
            <div className="resource-detail-deleted" role="status">
              <p className="kind-scope-title">Resource deleted</p>
              <p className="state-detail">
                This {kindLabel.toLowerCase().replace(/s$/, '')} ({name}, UID {uid}) is no longer in the
                cache. Close this panel to continue.
              </p>
            </div>
          </div>
        )}

        <section className="resource-detail-section resource-detail-actions-section" aria-label="Actions">
          <h3>Actions</h3>
          <div className="resource-detail-actions">
            <button
              type="button"
              className="button resource-detail-action-button"
              disabled
              aria-disabled="true"
              aria-describedby={actionsNoteId}
              title={READ_ONLY_ACTION_REASON}
            >
              Actions
            </button>
            <p id={actionsNoteId} className="state-detail">
              {READ_ONLY_ACTION_REASON}
            </p>
          </div>
        </section>
      </aside>
    </div>
  )
}
