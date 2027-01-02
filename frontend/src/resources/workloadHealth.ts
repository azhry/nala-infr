import type { ResourceRowHealth } from '../resource-table/types'
import type { ResourceRow } from '../shell/types'
import type { WorkloadKindId } from './resourceController'

export type PodSummary = {
  total: number
  running: number
  unhealthy: number
  needsAttention: number
}

function parseInteger(value: string | undefined): number | null {
  if (value === undefined) {
    return null
  }
  const trimmed = value.trim()
  if (!/^-?\d+$/.test(trimmed)) {
    return null
  }
  const parsed = Number.parseInt(trimmed, 10)
  return Number.isFinite(parsed) ? parsed : null
}

function parseReadyRatio(metrics: Readonly<Record<string, string>>): {
  ready: number
  total: number
} | null {
  const raw = metrics.containers_ready
  if (!raw) {
    return null
  }
  const match = /^(\d+)\/(\d+)$/.exec(raw.trim())
  if (!match) {
    return null
  }
  return { ready: Number.parseInt(match[1] ?? '0', 10), total: Number.parseInt(match[2] ?? '0', 10) }
}

function podUnhealthyReason(row: ResourceRow): string | null {
  const phase = row.status ?? ''
  if (phase === 'Failed' || phase === 'Unknown' || phase === 'Pending') {
    return 'Phase ' + phase
  }
  if (phase !== 'Running') {
    return null
  }
  const readiness = parseReadyRatio(row.metrics)
  if (readiness && readiness.ready < readiness.total) {
    return readiness.ready + ' of ' + readiness.total + ' containers ready'
  }
  const restarts = parseInteger(row.metrics.restart_count) ?? 0
  if (restarts > 0) {
    return restarts === 1 ? '1 restart' : restarts + ' restarts'
  }
  return null
}

function podNeedsAttention(row: ResourceRow): boolean {
  if (row.status !== 'Running') {
    return false
  }
  const readiness = parseReadyRatio(row.metrics)
  const shortfall = Boolean(readiness && readiness.ready < readiness.total)
  const restarts = parseInteger(row.metrics.restart_count) ?? 0
  return shortfall || restarts > 0
}

export function evaluateWorkloadHealth(kind: WorkloadKindId, row: ResourceRow): ResourceRowHealth {
  if (kind === 'pods') {
    const reason = podUnhealthyReason(row)
    if (reason) {
      return { tone: 'unhealthy', label: 'Unhealthy', detail: reason }
    }
    return { tone: 'healthy', label: 'Healthy' }
  }
  if (kind === 'jobs') {
    if (row.status === 'Failed') {
      return { tone: 'unhealthy', label: 'Unhealthy', detail: 'Job failed' }
    }
    return { tone: 'healthy', label: 'Healthy' }
  }
  if (kind === 'cron_jobs') {
    return { tone: 'neutral', label: 'Informational' }
  }
  const desired = parseInteger(row.metrics.desired) ?? 0
  const ready = parseInteger(row.metrics.ready) ?? 0
  if (ready < desired) {
    return {
      tone: 'unhealthy',
      label: 'Unhealthy',
      detail: ready + ' of ' + desired + ' replicas ready',
    }
  }
  return { tone: 'healthy', label: 'Healthy' }
}

export function summarizePods(rows: readonly ResourceRow[]): PodSummary {
  let running = 0
  let unhealthy = 0
  let needsAttention = 0
  for (const row of rows) {
    if (row.kind !== 'pods') {
      continue
    }
    if (row.status === 'Running') {
      running += 1
    }
    if (podUnhealthyReason(row)) {
      unhealthy += 1
    }
    if (podNeedsAttention(row)) {
      needsAttention += 1
    }
  }
  return {
    total: rows.filter((row) => row.kind === 'pods').length,
    running,
    unhealthy,
    needsAttention,
  }
}

export function metricText(row: ResourceRow, key: string, fallback = '—'): string {
  const value = row.metrics[key]
  return value === undefined || value === '' ? fallback : value
}
