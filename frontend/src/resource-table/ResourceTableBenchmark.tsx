import { useEffect, useMemo, useRef, useState } from 'react'
import { createBenchmarkRows, type BenchmarkRow } from './benchmarkData'
import { deriveRows } from './deriveRows'
import { ResourceTable } from './ResourceTable'
import type { ResourceTableColumn } from './types'
import './resource-table-benchmark.css'

const BENCHMARK_COLUMNS: readonly ResourceTableColumn<BenchmarkRow>[] = [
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
    width: 170,
    minWidth: 120,
    cell: (row) => row.namespace ?? '—',
    sortValue: (row) => row.namespace ?? '',
  },
  {
    id: 'type',
    label: 'Type',
    width: 140,
    minWidth: 110,
    cell: (row) => row.type,
    sortValue: (row) => row.type,
  },
  {
    id: 'age',
    label: 'Age',
    width: 100,
    minWidth: 80,
    cell: (row) => row.age ?? '—',
    sortValue: (row) => row.age ?? '',
  },
  {
    id: 'status',
    label: 'Status',
    width: 130,
    minWidth: 100,
    cell: (row) => row.status ?? '—',
    sortValue: (row) => row.status ?? '',
  },
]

export function ResourceTableBenchmark({
  onClose,
  returnLabel = 'Return to the kind table',
}: {
  onClose: () => void
  returnLabel?: string
}) {
  const rows = useMemo(() => createBenchmarkRows(), [])
  const [filterMs, setFilterMs] = useState<number | null>(null)
  const [scrollFps, setScrollFps] = useState<number | null>(null)
  const lastScrollAt = useRef(-Infinity)
  const sampleStartedAt = useRef<number | null>(null)
  const sampledFrames = useRef(0)

  useEffect(() => {
    let frame = 0
    const tick = (time: number) => {
      const active = performance.now() - lastScrollAt.current < 900
      if (active) {
        if (sampleStartedAt.current === null) {
          sampleStartedAt.current = time
          sampledFrames.current = 0
        }
        sampledFrames.current += 1
        const elapsed = time - sampleStartedAt.current
        if (elapsed >= 500) {
          setScrollFps(Math.round((sampledFrames.current * 1000) / elapsed))
          sampleStartedAt.current = time
          sampledFrames.current = 0
        }
      } else {
        sampleStartedAt.current = null
        sampledFrames.current = 0
      }
      frame = window.requestAnimationFrame(tick)
    }
    frame = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(frame)
  }, [])

  function measureFilter() {
    const started = performance.now()
    deriveRows(
      rows,
      BENCHMARK_COLUMNS,
      { query: 'synthetic-service-09999', namespace: '__all__', status: '__all__' },
      null,
    )
    setFilterMs(performance.now() - started)
  }

  return (
    <section className="resource-table-benchmark" aria-label="Synthetic resource table performance story">
      <header className="resource-table-benchmark-header">
        <div>
          <span className="resource-table-benchmark-badge">Development benchmark · synthetic data</span>
          <h3>10,000 generated rows</h3>
          <p>These deterministic rows exist only to measure local table rendering. They are not cluster data.</p>
        </div>
        <button type="button" className="resource-table-benchmark-close" onClick={onClose}>
          {returnLabel}
        </button>
      </header>
      <div className="resource-table-benchmark-metrics">
        <button type="button" onClick={measureFilter}>
          Measure simple 10k filter
        </button>
        <p role="status" aria-live="polite">
          {filterMs === null ? 'Filter timing has not been measured.' : 'Simple filter: ' + filterMs.toFixed(2) + ' ms'}
        </p>
        <p role="status" aria-live="polite">
          {scrollFps === null ? 'Scroll to measure frame rate.' : 'Observed scrolling: ' + scrollFps + ' fps'}
        </p>
      </div>
      <ResourceTable
        kindId="__synthetic_benchmark__"
        label="Synthetic services"
        rows={rows}
        columns={BENCHMARK_COLUMNS}
        emptyMessage="No synthetic rows found."
        onScroll={() => {
          lastScrollAt.current = performance.now()
        }}
      />
    </section>
  )
}
