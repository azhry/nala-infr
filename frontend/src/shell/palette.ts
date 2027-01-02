import { RESOURCE_KINDS, KIND_GROUPS } from './catalog'
import type { ShellController, ShellSnapshot } from './state'

export type PaletteCommand = {
  id: string
  group: string
  label: string
  keywords: string[]
  action: () => void | Promise<void>
}

const GROUP_LABEL = new Map(KIND_GROUPS.map((group) => [group.id, group.label]))

function retryTarget(snapshot: ShellSnapshot): string | null {
  const { connection, contexts } = snapshot
  if (connection.state === 'error') {
    return (
      connection.context ??
      snapshot.shell.last_context ??
      contexts?.current_context ??
      contexts?.contexts[0]?.name ??
      null
    )
  }
  if (connection.state === 'disconnected') {
    return (
      snapshot.shell.last_context ??
      contexts?.current_context ??
      contexts?.contexts[0]?.name ??
      null
    )
  }
  if (connection.state === 'reconnecting') {
    return connection.context
  }
  return null
}

export function buildPaletteCommands(
  snapshot: ShellSnapshot,
  controller: ShellController,
): PaletteCommand[] {
  const commands: PaletteCommand[] = []

  for (const kind of RESOURCE_KINDS) {
    const groupLabel = GROUP_LABEL.get(kind.group) ?? kind.group
    commands.push({
      id: `kind:${kind.id}`,
      group: 'Resource kinds',
      label: `Open ${kind.label}`,
      keywords: [kind.id, kind.group, groupLabel, kind.label],
      action: () => {
        controller.openKindTab(kind.id)
      },
    })
  }

  const liveContext =
    snapshot.connection.state === 'connected' || snapshot.connection.state === 'reconnecting'
      ? snapshot.connection.context
      : null

  for (const context of snapshot.contexts?.contexts ?? []) {
    const sameContext = context.name === liveContext
    commands.push({
      id: `context:${context.name}`,
      group: 'Contexts',
      label: sameContext ? `Reconnect to ${context.name}` : `Connect to ${context.name}`,
      keywords: [context.name, context.cluster, context.server, 'context'],
      action: () => controller.connectContext(context.name),
    })
  }

  if (snapshot.connection.state === 'connected') {
    commands.push({
      id: 'namespace:all',
      group: 'Namespaces',
      label: 'All namespaces',
      keywords: ['namespace', 'all'],
      action: () => controller.selectNamespace({ kind: 'all' }),
    })
    for (const namespace of snapshot.namespaces) {
      commands.push({
        id: `namespace:${namespace.name}`,
        group: 'Namespaces',
        label: `Namespace ${namespace.name}`,
        keywords: ['namespace', namespace.name],
        action: () => controller.selectNamespace({ kind: 'namespace', name: namespace.name }),
      })
    }
  }

  commands.push({
    id: 'action:refresh-contexts',
    group: 'Actions',
    label: 'Refresh contexts',
    keywords: ['contexts', 'kubeconfig', 'reload'],
    action: () => controller.refreshContexts(),
  })

  if (retryTarget(snapshot) !== null) {
    commands.push({
      id: 'action:retry-connection',
      group: 'Actions',
      label: 'Retry connection',
      keywords: ['connection', 'retry', 'reconnect'],
      action: () => controller.retryConnection(),
    })
  }

  if (snapshot.connection.state !== 'disconnected') {
    commands.push({
      id: 'action:disconnect',
      group: 'Actions',
      label: 'Disconnect',
      keywords: ['connection', 'disconnect', 'cancel'],
      action: () => controller.disconnect(),
    })
  }

  if (snapshot.shell.active_tab_id !== null) {
    commands.push({
      id: 'action:close-active-tab',
      group: 'Actions',
      label: 'Close active tab',
      keywords: ['tab', 'close'],
      action: () => controller.closeActiveTab(),
    })
  }

  return commands
}
