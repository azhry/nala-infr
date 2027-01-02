import type { ResourceTablePreferences, ResourceTableSort } from './types'

export const RESOURCE_TABLE_PREFERENCES_KEY = 'nala.resource-table.preferences.v1'

type StorageReader = Pick<Storage, 'getItem'>
type StorageWriter = Pick<Storage, 'getItem' | 'setItem'>
type PersistedPreferences = {
  version: 1
  kinds: Record<string, ResourceTablePreferences>
}

const emptySort: ResourceTableSort | null = null

export function defaultResourceTablePreferences(columnIds: readonly string[]): ResourceTablePreferences {
  return {
    columnOrder: [...columnIds],
    hiddenColumnIds: [],
    columnWidths: {},
    density: 'comfortable',
    sort: emptySort,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parsePersisted(storage: StorageReader): PersistedPreferences {
  try {
    const raw = storage.getItem(RESOURCE_TABLE_PREFERENCES_KEY)
    if (!raw) return { version: 1, kinds: {} }
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.kinds)) {
      return { version: 1, kinds: {} }
    }
    return { version: 1, kinds: parsed.kinds as Record<string, ResourceTablePreferences> }
  } catch {
    return { version: 1, kinds: {} }
  }
}

export function loadResourceTablePreferences(
  kindId: string,
  columnIds: readonly string[],
  storage: StorageReader = window.localStorage,
): ResourceTablePreferences {
  const defaults = defaultResourceTablePreferences(columnIds)
  const saved: unknown = parsePersisted(storage).kinds[kindId]
  if (!isRecord(saved)) return defaults

  const allowed = new Set(columnIds)
  const savedOrder = Array.isArray(saved.columnOrder)
    ? saved.columnOrder.filter((id): id is string => typeof id === 'string' && allowed.has(id))
    : []
  const columnOrder = [...savedOrder, ...columnIds.filter((id) => !savedOrder.includes(id))]
  const hiddenColumnIds = Array.isArray(saved.hiddenColumnIds)
    ? saved.hiddenColumnIds.filter((id): id is string => typeof id === 'string' && allowed.has(id) && id !== 'name')
    : []
  const columnWidths: Record<string, number> = {}
  if (isRecord(saved.columnWidths)) {
    for (const [id, width] of Object.entries(saved.columnWidths)) {
      if (allowed.has(id) && typeof width === 'number' && Number.isFinite(width)) {
        columnWidths[id] = Math.max(80, Math.min(width, 800))
      }
    }
  }
  const savedSort = saved.sort
  const sort =
    isRecord(savedSort) &&
    typeof savedSort.columnId === 'string' &&
    allowed.has(savedSort.columnId) &&
    (savedSort.direction === 'asc' || savedSort.direction === 'desc')
      ? { columnId: savedSort.columnId, direction: savedSort.direction as 'asc' | 'desc' }
      : null

  return {
    columnOrder,
    hiddenColumnIds,
    columnWidths,
    density: saved.density === 'compact' ? 'compact' : 'comfortable',
    sort,
  }
}

export function saveResourceTablePreferences(
  kindId: string,
  preferences: ResourceTablePreferences,
  storage: StorageWriter = window.localStorage,
): void {
  const persisted = parsePersisted(storage)
  storage.setItem(
    RESOURCE_TABLE_PREFERENCES_KEY,
    JSON.stringify({
      version: 1,
      kinds: {
        ...persisted.kinds,
        [kindId]: {
          columnOrder: preferences.columnOrder,
          hiddenColumnIds: preferences.hiddenColumnIds,
          columnWidths: preferences.columnWidths,
          density: preferences.density,
          sort: preferences.sort,
        },
      },
    } satisfies PersistedPreferences),
  )
}
