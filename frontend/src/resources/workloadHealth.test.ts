import { describe, expect, it } from 'vitest'
import { resourceRow } from '../shell/testSupport'
import { evaluateWorkloadHealth, summarizePods } from './workloadHealth'
import type { WorkloadKindId } from './resourceController'

function pod(status: string | null, metrics: Record<string, string> = {}) {
  return resourceRow('pods', { status, metrics })
}

describe('workload health rules', () => {
  it('marks pods unhealthy for bad phases or running shortfalls and restarts only while running', () => {
    for (const phase of ['Failed', 'Unknown', 'Pending']) {
      expect(evaluateWorkloadHealth('pods', pod(phase))).toMatchObject({
        tone: 'unhealthy',
        label: 'Unhealthy',
      })
    }
    expect(
      evaluateWorkloadHealth(
        'pods',
        pod('Running', { containers_ready: '1/2', restart_count: '0' }),
      ),
    ).toMatchObject({ tone: 'unhealthy', label: 'Unhealthy' })
    expect(
      evaluateWorkloadHealth(
        'pods',
        pod('Running', { containers_ready: '2/2', restart_count: '3' }),
      ),
    ).toMatchObject({ tone: 'unhealthy', label: 'Unhealthy' })
    expect(
      evaluateWorkloadHealth(
        'pods',
        pod('Running', { containers_ready: '2/2', restart_count: '0' }),
      ),
    ).toMatchObject({ tone: 'healthy', label: 'Healthy' })
    expect(
      evaluateWorkloadHealth(
        'pods',
        pod('Succeeded', { containers_ready: '1/1', restart_count: '4' }),
      ),
    ).toMatchObject({ tone: 'healthy', label: 'Healthy' })
  })

  it('marks controllers unhealthy when ready is below desired and jobs only when failed', () => {
    const kinds: WorkloadKindId[] = [
      'deployments',
      'stateful_sets',
      'daemon_sets',
      'replica_sets',
    ]
    for (const kind of kinds) {
      expect(
        evaluateWorkloadHealth(
          kind,
          resourceRow(kind, { metrics: { desired: '3', ready: '2', available: '2' } }),
        ),
      ).toMatchObject({ tone: 'unhealthy', label: 'Unhealthy' })
      expect(
        evaluateWorkloadHealth(
          kind,
          resourceRow(kind, { metrics: { desired: '3', ready: '3', available: '3' } }),
        ),
      ).toMatchObject({ tone: 'healthy', label: 'Healthy' })
    }

    expect(
      evaluateWorkloadHealth('jobs', resourceRow('jobs', { status: 'Failed' })),
    ).toMatchObject({ tone: 'unhealthy', label: 'Unhealthy' })
    expect(
      evaluateWorkloadHealth('jobs', resourceRow('jobs', { status: 'Complete' })),
    ).toMatchObject({ tone: 'healthy', label: 'Healthy' })
    expect(
      evaluateWorkloadHealth('cron_jobs', resourceRow('cron_jobs', { status: 'Suspended' })),
    ).toMatchObject({ tone: 'neutral', label: 'Informational' })
  })

  it('summarizes only pods with totals, running, unhealthy, and needs-attention counts', () => {
    const rows = [
      pod('Running', { containers_ready: '2/2', restart_count: '0' }),
      pod('Running', { containers_ready: '1/2', restart_count: '0' }),
      pod('Running', { containers_ready: '2/2', restart_count: '2' }),
      pod('Pending'),
      pod('Failed'),
      pod('Succeeded', { containers_ready: '1/1', restart_count: '0' }),
      resourceRow('jobs', { status: 'Failed' }),
    ]
    expect(summarizePods(rows)).toEqual({
      total: 6,
      running: 3,
      unhealthy: 4,
      needsAttention: 2,
    })
  })
})
