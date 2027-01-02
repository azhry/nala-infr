import type { ResourceActionIntent } from '../resource-table/types'

export const READ_ONLY_ACTION_REASON =
  'Actions are disabled in this read-only workload view. No cluster mutations are available.'

export type DisabledActionSeam = {
  readonly enabled: false
  readonly reason: string
  request(intent: ResourceActionIntent): void
}

export function createReadOnlyActionSeam(): DisabledActionSeam {
  return {
    enabled: false,
    reason: READ_ONLY_ACTION_REASON,
    request: () => undefined,
  }
}
