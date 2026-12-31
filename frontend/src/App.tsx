import { useEffect, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { FALLBACK_INFO, type AppInfo } from './appInfo'
import './App.css'

const COMMANDS = [
  {
    command: 'make dev',
    detail: 'Run the Tauri desktop app with frontend live reload.',
  },
  {
    command: 'make build',
    detail: 'Build the native desktop executable for this platform.',
  },
  {
    command: 'make check',
    detail: 'Run Rust format, clippy, and tests plus frontend typecheck, lint, and production build.',
  },
]

export default function App() {
  const [info, setInfo] = useState<AppInfo>(FALLBACK_INFO)
  const [source, setSource] = useState<'tauri' | 'preview'>('preview')

  useEffect(() => {
    if (!isTauri()) {
      return
    }

    let cancelled = false

    invoke<AppInfo>('app_info')
      .then((next) => {
        if (cancelled) {
          return
        }
        if (next?.name?.trim() && next?.version?.trim()) {
          setInfo({ name: next.name, version: next.version })
          setSource('tauri')
        }
      })
      .catch(() => {
        // Keep the static shell metadata when the native binding is unavailable.
      })

    return () => {
      cancelled = true
    }
  }, [])

  return (
    <main className="shell">
      <section className="hero" aria-labelledby="app-title">
        <div className="eyebrow">Kubernetes desktop workspace</div>
        <header className="hero-header">
          <div className="mark" aria-hidden="true">
            NI
          </div>
          <div className="hero-copy">
            <h1 id="app-title">{info.name}</h1>
            <p className="tagline">A fast, focused desktop shell for cluster operations.</p>
          </div>
          <span className="version" aria-label={`Version ${info.version}`}>
            v{info.version}
          </span>
        </header>
        <div className="status-row">
          <span className="badge">Bootstrap shell</span>
          <span className="source">
            {source === 'tauri' ? 'Native Tauri binding connected' : 'Browser preview'}
          </span>
        </div>
      </section>

      <section className="panel" aria-labelledby="commands-heading">
        <div className="panel-heading">
          <h2 id="commands-heading">Developer commands</h2>
          <span className="panel-note">Run from the repository root</span>
        </div>
        <ul className="command-list">
          {COMMANDS.map(({ command, detail }) => (
            <li key={command}>
              <code>{command}</code>
              <span>{detail}</span>
            </li>
          ))}
        </ul>
      </section>

      <footer className="footer">
        <span>Bootstrap shell only — Kubernetes views arrive in later milestones.</span>
      </footer>
    </main>
  )
}
