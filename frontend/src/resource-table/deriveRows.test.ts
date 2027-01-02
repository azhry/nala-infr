import { describe, expect, it } from 'vitest'
import { deriveRows } from './deriveRows'
import type { ResourceTableColumn, ResourceTableRow } from './types'

type TestRow = ResourceTableRow & { sequence: number }

const columns: readonly ResourceTableColumn<TestRow>[] = [
  { id: 'name', label: 'Name', cell: (row) => row.name, sortValue: (row) => row.name },
  { id: 'sequence', label: 'Sequence', cell: (row) => row.sequence, sortValue: (row) => row.sequence },
]

const source: TestRow[] = [
  {
    uid: 'uid-b',
    name: 'worker-b',
    namespace: 'apps',
    labels: { app: 'edge', owner: 'team-blue' },
    status: 'Ready',
    sequence: 2,
  },
  {
    uid: 'uid-a2',
    name: 'worker-a',
    namespace: 'apps',
    labels: { app: 'edge' },
    status: 'Ready',
    sequence: 3,
  },
  {
    uid: 'uid-a1',
    name: 'worker-a',
    namespace: 'system',
    labels: { app: 'control' },
    status: 'Pending',
    sequence: 1,
  },
]

describe('deriveRows', () => {
  it('searches names, namespaces, and label keys and values while applying namespace and status filters', () => {
    expect(
      deriveRows(source, columns, { query: 'worker-b', namespace: '__all__', status: '__all__' }, null).map(
        (row) => row.uid,
      ),
    ).toEqual(['uid-b'])
    expect(
      deriveRows(source, columns, { query: 'system', namespace: '__all__', status: '__all__' }, null).map(
        (row) => row.uid,
      ),
    ).toEqual(['uid-a1'])
    expect(
      deriveRows(source, columns, { query: 'app edge', namespace: 'apps', status: 'Ready' }, null).map(
        (row) => row.uid,
      ),
    ).toEqual(['uid-b', 'uid-a2'])
    expect(
      deriveRows(source, columns, { query: '', namespace: '__all__', status: 'Pending' }, null).map(
        (row) => row.uid,
      ),
    ).toEqual(['uid-a1'])
  })

  it('sorts stably and leaves source rows and order untouched', () => {
    const sourceBefore = [...source]
    const rowBefore = source.map((row) => ({ ...row, labels: { ...row.labels } }))
    const result = deriveRows(
      source,
      columns,
      { query: '', namespace: '__all__', status: '__all__' },
      { columnId: 'name', direction: 'asc' },
    )

    expect(result.map((row) => row.uid)).toEqual(['uid-a2', 'uid-a1', 'uid-b'])
    expect(source).toEqual(sourceBefore)
    expect(source.map((row) => row.labels)).toEqual(rowBefore.map((row) => row.labels))
    expect(result[0]).toBe(source[1])
  })
})
