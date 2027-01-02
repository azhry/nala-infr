import { beforeEach, describe, expect, it } from 'vitest'
import {
  defaultResourceTablePreferences,
  loadResourceTablePreferences,
  RESOURCE_TABLE_PREFERENCES_KEY,
  saveResourceTablePreferences,
} from './preferences'

const columns = ['name', 'namespace', 'status']

beforeEach(() => {
  window.localStorage.clear()
})

describe('resource table preferences', () => {
  it('round trips per-kind columns, density, widths, and sort', () => {
    const preferences = {
      columnOrder: ['name', 'status', 'namespace'],
      hiddenColumnIds: ['namespace'],
      columnWidths: { name: 310, status: 150 },
      density: 'compact' as const,
      sort: { columnId: 'status', direction: 'desc' as const },
    }
    saveResourceTablePreferences('services', preferences)
    saveResourceTablePreferences('pods', defaultResourceTablePreferences(columns))

    expect(loadResourceTablePreferences('services', columns)).toEqual(preferences)
    expect(loadResourceTablePreferences('pods', columns)).toEqual(defaultResourceTablePreferences(columns))
    expect(loadResourceTablePreferences('deployments', columns)).toEqual(defaultResourceTablePreferences(columns))
  })

  it('persists only view preferences and excludes resources, query, and filters', () => {
    saveResourceTablePreferences('services', {
      columnOrder: ['name', 'namespace', 'status'],
      hiddenColumnIds: [],
      columnWidths: { name: 260 },
      density: 'comfortable',
      sort: { columnId: 'name', direction: 'asc' },
    })

    const persisted = JSON.parse(window.localStorage.getItem(RESOURCE_TABLE_PREFERENCES_KEY) ?? '{}')
    expect(Object.keys(persisted).sort()).toEqual(['kinds', 'version'])
    expect(Object.keys(persisted.kinds.services).sort()).toEqual([
      'columnOrder',
      'columnWidths',
      'density',
      'hiddenColumnIds',
      'sort',
    ])
    expect(JSON.stringify(persisted)).not.toMatch(/resource rows|query|namespace filter|search text/i)
  })

  it('drops unknown columns, locks the name column visible, clamps widths, and tolerates invalid data', () => {
    window.localStorage.setItem(
      RESOURCE_TABLE_PREFERENCES_KEY,
      JSON.stringify({
        version: 1,
        kinds: {
          services: {
            columnOrder: ['status', 'unknown'],
            hiddenColumnIds: ['name', 'unknown', 'namespace'],
            columnWidths: { name: 9000, unknown: 200, status: 60 },
            density: 'unknown',
            sort: { columnId: 'unknown', direction: 'sideways' },
          },
        },
      }),
    )
    expect(loadResourceTablePreferences('services', columns)).toEqual({
      columnOrder: ['status', 'name', 'namespace'],
      hiddenColumnIds: ['namespace'],
      columnWidths: { name: 800, status: 80 },
      density: 'comfortable',
      sort: null,
    })

    window.localStorage.setItem(RESOURCE_TABLE_PREFERENCES_KEY, '{broken json')
    expect(loadResourceTablePreferences('services', columns)).toEqual(defaultResourceTablePreferences(columns))
  })
})
