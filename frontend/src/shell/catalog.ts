export type ResourceKindId =
  | 'pods'
  | 'deployments'
  | 'stateful_sets'
  | 'daemon_sets'
  | 'replica_sets'
  | 'jobs'
  | 'cron_jobs'
  | 'services'
  | 'endpoints'
  | 'endpoint_slices'
  | 'ingresses'
  | 'config_maps'
  | 'secrets'
  | 'persistent_volume_claims'
  | 'persistent_volumes'
  | 'storage_classes'
  | 'namespaces'
  | 'nodes'
  | 'events'

export type KindGroupId = 'workloads' | 'network' | 'config' | 'storage' | 'cluster'

export type KindDefinition = {
  id: ResourceKindId
  label: string
  group: KindGroupId
}

export type KindGroup = {
  id: KindGroupId
  label: string
  kinds: KindDefinition[]
}

export const KIND_GROUPS: KindGroup[] = [
  {
    id: 'workloads',
    label: 'Workloads',
    kinds: [
      { id: 'pods', label: 'Pods', group: 'workloads' },
      { id: 'deployments', label: 'Deployments', group: 'workloads' },
      { id: 'stateful_sets', label: 'StatefulSets', group: 'workloads' },
      { id: 'daemon_sets', label: 'DaemonSets', group: 'workloads' },
      { id: 'replica_sets', label: 'ReplicaSets', group: 'workloads' },
      { id: 'jobs', label: 'Jobs', group: 'workloads' },
      { id: 'cron_jobs', label: 'CronJobs', group: 'workloads' },
    ],
  },
  {
    id: 'network',
    label: 'Network',
    kinds: [
      { id: 'services', label: 'Services', group: 'network' },
      { id: 'endpoints', label: 'Endpoints', group: 'network' },
      { id: 'endpoint_slices', label: 'EndpointSlices', group: 'network' },
      { id: 'ingresses', label: 'Ingresses', group: 'network' },
    ],
  },
  {
    id: 'config',
    label: 'Config',
    kinds: [
      { id: 'config_maps', label: 'ConfigMaps', group: 'config' },
      { id: 'secrets', label: 'Secrets', group: 'config' },
    ],
  },
  {
    id: 'storage',
    label: 'Storage',
    kinds: [
      { id: 'persistent_volume_claims', label: 'PersistentVolumeClaims', group: 'storage' },
      { id: 'persistent_volumes', label: 'PersistentVolumes', group: 'storage' },
      { id: 'storage_classes', label: 'StorageClasses', group: 'storage' },
    ],
  },
  {
    id: 'cluster',
    label: 'Cluster',
    kinds: [
      { id: 'namespaces', label: 'Namespaces', group: 'cluster' },
      { id: 'nodes', label: 'Nodes', group: 'cluster' },
      { id: 'events', label: 'Events', group: 'cluster' },
    ],
  },
]

export const RESOURCE_KINDS: KindDefinition[] = KIND_GROUPS.flatMap((group) => group.kinds)

const KIND_BY_ID = new Map<string, KindDefinition>(RESOURCE_KINDS.map((kind) => [kind.id, kind]))
const GROUP_LABEL_BY_ID = new Map<string, string>(KIND_GROUPS.map((group) => [group.id, group.label]))

export function isKnownKind(kind: string): kind is ResourceKindId {
  return KIND_BY_ID.has(kind)
}

export function kindDefinition(kind: string): KindDefinition | undefined {
  return KIND_BY_ID.get(kind)
}

export function kindLabel(kind: string): string {
  return KIND_BY_ID.get(kind)?.label ?? kind
}

export function kindGroupLabel(kind: string): string {
  const definition = KIND_BY_ID.get(kind)
  return definition ? (GROUP_LABEL_BY_ID.get(definition.group) ?? '') : ''
}

export function kindTabId(kind: string): string {
  return `kind:${kind}`
}

export function tabDomId(tabId: string): string {
  return `shell-tab-${tabId.replace(/[^a-zA-Z0-9_-]/g, '-')}`
}

function tokenize(value: string): string[] {
  return value
    .toLocaleLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter(Boolean)
}

export function matchesPaletteQuery(query: string, values: string[]): boolean {
  const queryTokens = tokenize(query)
  if (queryTokens.length === 0) {
    return true
  }
  const lowerValues = values.map((value) => value.toLocaleLowerCase())
  const haystackTokens = values.flatMap(tokenize)
  return queryTokens.every(
    (queryToken) =>
      lowerValues.some((value) => value.startsWith(queryToken)) ||
      haystackTokens.some((token) => token.startsWith(queryToken)),
  )
}
