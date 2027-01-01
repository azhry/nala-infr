import type { ResourceTableRow } from './types'

export type BenchmarkRow = ResourceTableRow & {
  type: string
}

export function createBenchmarkRows(): BenchmarkRow[] {
  return Array.from({ length: 10_000 }, (_, index) => {
    const id = String(index).padStart(5, '0')
    return {
      uid: 'synthetic-service-' + id,
      name: 'synthetic-service-' + id,
      namespace: 'benchmark-ns-' + String(index % 20).padStart(2, '0'),
      labels: {
        app: 'synthetic-app-' + String(index % 100).padStart(3, '0'),
        tier: index % 2 === 0 ? 'frontend' : 'backend',
      },
      type: index % 3 === 0 ? 'ClusterIP' : index % 3 === 1 ? 'NodePort' : 'LoadBalancer',
      status: index % 17 === 0 ? 'Pending' : 'Running',
      age: String(1 + (index % 180)) + 'd',
    }
  })
}
