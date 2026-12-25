import { X } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'

export function Button({ icon: Icon, children, kind = 'plain', label, ...props }) {
  return (
    <button type="button" className={`button ${kind}${children ? '' : ' icon-only'}`} aria-label={label} title={props.title ?? label} {...props}>
      {Icon && <Icon size={16} aria-hidden />}
      {children && <span>{children}</span>}
    </button>
  )
}

/** A native modal dialog: focus trapping, Escape and the backdrop come from the browser. */
export function Dialog({ title, onClose, children, actions }) {
  const ref = useRef(null)
  const id = useId()
  useEffect(() => {
    const dialog = ref.current
    if (!dialog.open) dialog.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onPointerDown={(e) => e.target === ref.current && onClose()}
    >
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault()
          e.currentTarget.querySelector('[data-primary]')?.click()
        }}
      >
        <header>
          <h2 id={id}>{title}</h2>
          <Button icon={X} label="Close" onClick={onClose} />
        </header>
        <div className="dialog-body">{children}</div>
        {actions && <footer>{actions}</footer>}
      </form>
    </dialog>
  )
}

export function Field({ label, hint, children }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  )
}

/** A button that opens a small list of actions. */
export function Menu({ icon, label, children, kind }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return
    ref.current.querySelector('[role^=menuitem]')?.focus()
    const close = (e) => {
      if (e.type === 'keydown' ? e.key === 'Escape' : !ref.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])
  const move = (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const items = [...ref.current.querySelectorAll('[role^=menuitem]:not(:disabled)')]
    items[(items.indexOf(document.activeElement) + step + items.length) % items.length]?.focus()
  }
  return (
    <div className="menu" ref={ref}>
      <Button icon={icon} kind={kind} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {label}
      </Button>
      {open && (
        <div role="menu" onKeyDown={move} onClick={(e) => e.target.closest('[role=menuitem]') && setOpen(false)}>
          {children}
        </div>
      )}
    </div>
  )
}

export const MenuItem = ({ children, hint, ...props }) => (
  <button type="button" role="menuitem" {...props}>
    <span>{children}</span>
    {hint && <kbd>{hint}</kbd>}
  </button>
)

export function useStored(key, initial) {
  const [value, setValue] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(key)) ?? initial
    } catch {
      return initial
    }
  })
  const store = (next) => {
    setValue(next)
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch {
      // Private windows may refuse storage; the setting then lasts for this visit only.
    }
  }
  return [value, store]
}
