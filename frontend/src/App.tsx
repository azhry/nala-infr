import { useEffect, useState } from 'react'
import { ShellLayout } from './shell/ShellLayout'
import { createShellIpc, type ShellIpc } from './shell/ipc'
import { ShellController } from './shell/state'

export type AppProps = {
  ipc?: ShellIpc
}

export default function App({ ipc }: AppProps = {}) {
  const [controller] = useState(() => new ShellController(ipc ?? createShellIpc()))

  useEffect(() => {
    controller.start()
    return () => controller.dispose()
  }, [controller])

  return <ShellLayout controller={controller} />
}
