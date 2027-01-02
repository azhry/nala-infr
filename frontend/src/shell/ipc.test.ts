import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeIpc, resourceSnapshot } from './testSupport'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  isTauri: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mocks.invoke,
  isTauri: mocks.isTauri,
}))
vi.mock('@tauri-apps/api/event', () => ({
  listen: mocks.listen,
}))

import {
  EVENT_NAMES,
  createShellIpc,
  createTauriIpc,
  safeAppError,
} from './ipc'
import { RESOURCE_CACHE_DELTA_EVENT, type ResourceSnapshot } from './types'

beforeEach(() => {
  mocks.invoke.mockReset()
  mocks.listen.mockReset()
  mocks.isTauri.mockReset()
})

describe('Shell IPC resource cache bridge', () => {
  it('maps getResourceSnapshot to the snake_case Tauri command with kind and namespace', async () => {
    const snapshot = resourceSnapshot('pods')
    mocks.invoke.mockResolvedValue(snapshot)
    const ipc = createTauriIpc()

    await expect(ipc.getResourceSnapshot('pods', null)).resolves.toEqual(snapshot)
    expect(mocks.invoke).toHaveBeenCalledWith('get_resource_snapshot', {
      kind: 'pods',
      namespace: null,
    })

    await ipc.getResourceSnapshot('jobs', 'default')
    expect(mocks.invoke).toHaveBeenLastCalledWith('get_resource_snapshot', {
      kind: 'jobs',
      namespace: 'default',
    })
  })

  it('maps the delta event name and forwards the event payload to the handler', async () => {
    const unlisten = vi.fn()
    let registered: ((event: { payload: unknown }) => void) | undefined
    mocks.listen.mockImplementation(
      (event: string, handler: (event: { payload: unknown }) => void) => {
        expect(event).toBe('resource-cache:delta')
        registered = handler
        return Promise.resolve(unlisten)
      },
    )
    const ipc = createTauriIpc()
    const handler = vi.fn()

    const result = await ipc.listen(EVENT_NAMES.resourceCacheDelta, handler)
    expect(result).toBe(unlisten)
    expect(EVENT_NAMES.resourceCacheDelta).toBe(RESOURCE_CACHE_DELTA_EVENT)
    expect(RESOURCE_CACHE_DELTA_EVENT).toBe('resource-cache:delta')

    const payload = { kind: 'pods', sequence: 7 }
    registered?.({ payload })
    expect(handler).toHaveBeenCalledWith(payload)
  })

  it('rejects snapshot reads safely in the preview shell and provides a default test snapshot', async () => {
    mocks.isTauri.mockReturnValue(false)
    const preview = createShellIpc()
    await expect(preview.getResourceSnapshot('pods', null)).rejects.toEqual(
      safeAppError('not_connected'),
    )
    const unlisten = await preview.listen(RESOURCE_CACHE_DELTA_EVENT, vi.fn())
    expect(unlisten).toBeTypeOf('function')

    const fake = fakeIpc()
    const snapshot: ResourceSnapshot = await fake.getResourceSnapshot('pods', null)
    expect(snapshot.kind).toBe('pods')
    expect(snapshot.namespace).toBeNull()
    expect(snapshot.rows).toEqual([])
  })
})
