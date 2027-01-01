import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { matchesPaletteQuery } from './catalog'
import type { PaletteCommand } from './palette'

type CommandPaletteProps = {
  commands: PaletteCommand[]
  onClose: () => void
}

const OPTION_ID_PREFIX = 'command-palette-option-'
const LISTBOX_ID = 'command-palette-listbox'
const INPUT_ID = 'command-palette-input'

export function CommandPalette({ commands, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const dialogRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  const filtered = useMemo(
    () =>
      commands.filter((command) =>
        matchesPaletteQuery(query, [command.label, command.group, ...command.keywords]),
      ),
    [commands, query],
  )

  const safeActiveIndex = filtered.length === 0 ? -1 : Math.min(activeIndex, filtered.length - 1)
  const activeCommand = safeActiveIndex >= 0 ? filtered[safeActiveIndex] : null

  const groups = useMemo(() => {
    const grouped: Array<{ name: string; items: Array<{ command: PaletteCommand; index: number }> }> =
      []
    filtered.forEach((command, index) => {
      const existing = grouped.find((group) => group.name === command.group)
      if (existing) {
        existing.items.push({ command, index })
      } else {
        grouped.push({ name: command.group, items: [{ command, index }] })
      }
    })
    return grouped
  }, [filtered])

  useEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    inputRef.current?.focus()
    return () => {
      const previous = previousFocusRef.current
      if (previous && document.contains(previous)) {
        previous.focus()
      }
      previousFocusRef.current = null
    }
  }, [])

  useEffect(() => {
    if (safeActiveIndex < 0) {
      return
    }
    const element = document.getElementById(`${OPTION_ID_PREFIX}${safeActiveIndex}`)
    if (element && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'nearest' })
    }
  }, [safeActiveIndex])

  const execute = (command: PaletteCommand | null) => {
    if (!command) {
      return
    }
    onClose()
    void command.action()
  }

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (filtered.length > 0) {
        setActiveIndex((safeActiveIndex + 1) % filtered.length)
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (filtered.length > 0) {
        setActiveIndex((safeActiveIndex - 1 + filtered.length) % filtered.length)
      }
    } else if (event.key === 'Home') {
      event.preventDefault()
      setActiveIndex(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      setActiveIndex(Math.max(filtered.length - 1, 0))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      execute(activeCommand)
    }
  }

  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') {
      return
    }
    const dialog = dialogRef.current
    if (!dialog) {
      return
    }
    const focusable = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      ),
    )
    if (focusable.length === 0) {
      event.preventDefault()
      return
    }
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    const active = document.activeElement
    if (event.shiftKey) {
      if (active === first || !dialog.contains(active)) {
        event.preventDefault()
        last.focus()
      }
    } else if (active === last || !dialog.contains(active)) {
      event.preventDefault()
      first.focus()
    }
  }

  return (
    <div
      className="palette-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <div
        ref={dialogRef}
        className="palette-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={handleDialogKeyDown}
      >
        <div className="palette-search-row">
          <label className="sr-only" htmlFor={INPUT_ID}>
            Search commands
          </label>
          <svg className="palette-search-icon" viewBox="0 0 20 20" aria-hidden="true">
            <path
              d="M8.5 3a5.5 5.5 0 1 0 3.4 9.8l4.1 4.1 1.4-1.4-4.1-4.1A5.5 5.5 0 0 0 8.5 3Zm0 2a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7Z"
              fill="currentColor"
            />
          </svg>
          <input
            ref={inputRef}
            id={INPUT_ID}
            className="palette-input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={LISTBOX_ID}
            aria-autocomplete="list"
            aria-activedescendant={
              activeCommand ? `${OPTION_ID_PREFIX}${safeActiveIndex}` : undefined
            }
            autoComplete="off"
            spellCheck={false}
            placeholder="Search kinds, contexts, namespaces, and actions"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActiveIndex(0)
            }}
            onKeyDown={handleInputKeyDown}
          />
          <button
            type="button"
            className="palette-close"
            aria-label="Close command palette"
            onClick={onClose}
          >
            Esc
          </button>
        </div>

        <div className="palette-results" role="presentation">
          <div id={LISTBOX_ID} role="listbox" aria-label="Commands" className="palette-listbox">
            {groups.map((group) => (
              <div key={group.name} role="group" aria-label={group.name} className="palette-group">
                <div className="palette-group-label" aria-hidden="true">
                  {group.name}
                </div>
                {group.items.map(({ command, index }) => {
                  const selected = index === safeActiveIndex
                  return (
                    <div
                      key={command.id}
                      id={`${OPTION_ID_PREFIX}${index}`}
                      role="option"
                      aria-selected={selected}
                      className={`palette-option${selected ? ' is-active' : ''}`}
                      onMouseEnter={() => setActiveIndex(index)}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => execute(command)}
                    >
                      <span className="palette-option-label">{command.label}</span>
                      <span className="palette-option-group" aria-hidden="true">
                        {command.group}
                      </span>
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
          {filtered.length === 0 ? (
            <p className="palette-empty" role="status">
              No matching commands
            </p>
          ) : null}
        </div>

        <div className="palette-footer" aria-hidden="true">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> navigate
          </span>
          <span>
            <kbd>Enter</kbd> run
          </span>
          <span>
            <kbd>Esc</kbd> close
          </span>
        </div>
      </div>
    </div>
  )
}
