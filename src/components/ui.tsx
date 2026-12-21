import type { ReactNode } from 'react'

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  className = '',
  label,
}: {
  value: T
  options: { id: T; label: ReactNode }[]
  onChange: (v: T) => void
  className?: string
  label: string
}) {
  return (
    <div role="radiogroup" aria-label={label} className={`inline-flex rounded-full border border-line bg-panel-2/80 p-1 ${className}`}>
      {options.map((o) => {
        const on = o.id === value
        return (
          <button
            key={o.id}
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.id)}
            className={`rounded-full px-3.5 py-1.5 text-[11px] font-semibold tracking-wide transition-colors ${
              on ? 'bg-slate-700/80 text-slate-50 shadow-inner' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

export function Chip({ active, children, onClick, label }: { active?: boolean; children: ReactNode; onClick: () => void; label?: string }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      aria-label={label}
      className={`shrink-0 rounded-full border px-2.5 py-1.5 text-[13px] font-semibold tabular-nums transition-all ${
        active
          ? 'border-neon bg-neon text-slate-950 shadow-[0_0_18px_rgba(34,197,94,0.55)]'
          : 'border-line bg-panel-2 text-slate-200 hover:border-slate-500'
      }`}
    >
      {children}
    </button>
  )
}

export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  if (!open) return null
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center" role="dialog" aria-modal="true" aria-label={title}>
      <button aria-label="Close" className="absolute inset-0 bg-black/60 backdrop-blur-[2px]" onClick={onClose} />
      <div className="sheet-in relative w-full max-w-md rounded-t-3xl border border-line bg-panel px-5 pt-3 pb-[calc(env(safe-area-inset-bottom)+20px)] shadow-2xl">
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-slate-600" />
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-bold tracking-widest text-slate-100 uppercase">{title}</h2>
          <button onClick={onClose} className="rounded-full px-3 py-1 text-xs font-semibold text-neon hover:bg-slate-800">
            DONE
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}

export function Slider({
  label,
  value,
  min,
  max,
  onChange,
  disabled,
  right,
}: {
  label: string
  value: number
  min: number
  max: number
  onChange: (v: number) => void
  disabled?: boolean
  right: ReactNode
}) {
  const fill = `${((value - min) / (max - min)) * 100}%`
  return (
    <label className={`block ${disabled ? 'opacity-50' : ''}`}>
      <div className="mb-2 flex items-baseline justify-between text-xs font-semibold tracking-wider text-slate-400 uppercase">
        <span>{label}</span>
        <span className="text-slate-100 tabular-nums normal-case">{right}</span>
      </div>
      <input
        type="range"
        className="slider w-full"
        style={{ ['--fill' as string]: fill }}
        min={min}
        max={max}
        step={1}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  )
}

export const PlayIcon = () => (
  <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor" aria-hidden>
    <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5Z" />
  </svg>
)
export const StopIcon = () => (
  <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor" aria-hidden>
    <rect x="5" y="5" width="14" height="14" rx="2.5" />
  </svg>
)
export const SpeakerIcon = ({ muted }: { muted: boolean }) => (
  <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M4 9v6h4l5 4V5L8 9H4Z" fill="currentColor" />
    {muted ? (
      <path d="m17 9 5 6M22 9l-5 6" />
    ) : (
      <>
        <path d="M16.5 8.5a5 5 0 0 1 0 7" />
        <path d="M19 6a8.5 8.5 0 0 1 0 12" />
      </>
    )}
  </svg>
)
