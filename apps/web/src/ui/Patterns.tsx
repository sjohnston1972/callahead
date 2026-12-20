import { useLayoutEffect, useRef, type ReactNode } from 'react'
import type { QuestionId } from '@callahead/contract'

const paths = {
  peanuts:
    'M3 14C5 10 9 12 11 6S23 2 21 9C20 14 15 12 13 18S0 23 3 14ZM15 7l1 -1m-9 11 1 -1m3 -4 1 1',
  tree_nuts: 'M5 10Q4 19 12 22Q20 19 19 10M4 10Q4 4 12 4T20 10ZM12 4l2 -3m-5 13 1 3',
  fish: 'M6 12Q14 2 22 12Q14 22 6 12L2 7V17ZM17 11h.2M10 8l2 -4 4 4',
  shellfish:
    'M22 6H9a7 7 0 0 0 0 14l6 -3 -5 -2a2 2 0 0 1 0 -4Q18 14 22 6ZM11 6v5M6 7l2 5M3 14h5M16 6Q16 2 9 2',
  molluscs: 'M8 21L2 12C0 1 24 1 22 12L16 21ZM12 20V5M10 20L6 8M14 20l4 -12',
  wheat:
    'M12 22V9M12 18Q5 18 5 12Q12 13 12 18Q19 18 19 12Q12 13 12 18M12 12Q5 12 5 6Q12 7 12 12Q19 12 19 6Q12 7 12 12M12 9Q8 5 12 2Q16 5 12 9',
  gluten_coeliac:
    'M2 2L22 22M12 22V15M12 9Q7 5 12 1Q17 5 12 9M12 18Q5 18 5 12Q11 13 12 18M13 12Q13 7 20 6Q20 12 13 12',
  milk: 'M8 3H16V7L19 12V21H5V12L8 7ZM8 7h8M5 13h14',
  egg: 'M12 2C5 2 -1 22 12 22S19 2 12 2ZM8 14l1 -3',
  sesame: 'M5 10Q0 21 6 20Q10 20 5 10ZM14 2Q6 13 13 12Q17 12 14 2ZM19 12Q11 21 18 21Q22 21 19 12Z',
  soya: 'M2 20Q3 2 22 3Q20 22 2 20ZM7 15h1m3 -4h1m3 -4h1',
  cross_contact: 'M3 9H21V18Q21 21 18 21H6Q3 21 3 18ZM1 11h2m18 0h2M4 8Q12 1 20 8M10 5V3h4v2',
  allergen_menu: 'M4 2H20V22H4ZM8 7h8M8 12h8M8 17h4',
  step_free_route: 'M9 5a2 2 0 1 0 0-4a2 2 0 1 0 0 4V13H16L20 21L23 19M9 9H14M6 9A7 7 0 1 0 15 17',
  doors_and_steps: 'M3 22H21M6 22V3H18V22M14 13h1',
  accessible_toilet: 'M4 2H20V10H4ZM7 5H9M3 10H21V12H3ZM4 12Q5 16 9 18L8 22H16L15 18Q19 16 20 12',
  custom: 'M4 16C-6 -1 28 -1 21 14Q18 20 10 19L3 22Z',
  eye: 'M1 12Q12 -5 23 12Q12 29 1 12ZM15 12a3 3 0 1 1 -6 0a3 3 0 1 1 6 0',
  lock: 'M5 10H19V22H5ZM8 10V6a4 4 0 1 1 8 0V10M12 15v2',
  share: 'M8 10H4V22H20V10H16M12 15V2L7 7M12 2l5 5',
  hangup: 'M2 16Q-1 4 19 9Q23 10 22 16L16 14V12H8V14Z',
  person: 'M16 7a4 4 0 1 1 -8 0a4 4 0 1 1 8 0M3 21Q3 14 12 14T21 21Z',
  calendar: 'M3 5H21V21H3ZM7 2V8M17 2V8M3 11H21',
  assistant: 'M12 22V10M8 10V15Q8 17 12 17T16 15V10',
  pause: 'M8 4v16M16 4v16',
  play: 'M6 4L20 12L6 20Z',
}
export type SymbolName = QuestionId | keyof typeof paths
export function TopicIcon({ topic, size = 24 }: { topic: SymbolName; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      className="shrink-0"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {topic === 'assistant' && (
        <path stroke="none" fill="#f39709" d="M12 10Q4 10 3 2Q11 2 12 10Q13 1 21 1Q20 10 12 10" />
      )}
      <path d={topic in paths ? paths[topic as keyof typeof paths] : paths.tree_nuts} />
    </svg>
  )
}
export function SectionBand({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h2 id={id} className="ca-band flex items-center gap-2 rounded-xl bg-section-band px-3 py-2">
      {children}
    </h2>
  )
}
export function TopicRow({
  children,
  icon,
  slot,
  htmlFor,
  as: Tag = 'div',
  disabled = false,
}: {
  children: ReactNode
  icon?: ReactNode
  slot?: ReactNode
  htmlFor?: string
  as?: 'label' | 'div'
  disabled?: boolean
}) {
  return (
    <Tag
      htmlFor={htmlFor}
      className={`topic-row flex min-h-12 items-center gap-3 border-b border-border-subtle py-1 ${disabled ? 'is-disabled cursor-not-allowed opacity-60' : ''}`}
    >
      {icon}
      <span className="min-w-0 flex-1">{children}</span>
      {slot}
    </Tag>
  )
}
export function LanguageFlag({ locale }: { locale: string }) {
  return (
    <svg aria-hidden="true" className="shrink-0 rounded" width="32" height="22" viewBox="0 0 30 20">
      {locale === 'pt-PT' ? (
        <>
          <path fill="#d51018" d="M0 0h30v20H0z" />
          <path fill="#006440" d="M0 0h12v20H0z" />
          <circle cx="12" cy="10" r="5" fill="gold" />
          <path fill="white" stroke="red" d="M9 7h6v4q-3 5 -6 0z" />
        </>
      ) : locale === 'es-ES' ? (
        <>
          <path fill="#ad1519" d="M0 0h30v20H0z" />
          <path fill="gold" d="M0 5h30v10H0z" />
        </>
      ) : locale === 'fr-FR' ? (
        <>
          <path fill="white" d="M0 0h30v20H0z" />
          <path fill="#002395" d="M0 0h10v20H0z" />
          <path fill="#ed2939" d="M20 0h10v20H20z" />
        </>
      ) : locale === 'en-GB' ? (
        <>
          <path fill="#012169" d="M0 0h30v20H0z" />
          {['white', '#c8102e'].map((stroke, i) => (
            <g key={stroke} stroke={stroke}>
              <path strokeWidth={i ? 1 : 4} d="M0 0l30 20M30 0L0 20" />
              <path strokeWidth={i ? 4 : 7} d="M15 0v20M0 10h30" />
            </g>
          ))}
        </>
      ) : null}
    </svg>
  )
}

// Sticky elements stay in flow. Reserve their measured height for focus scrolling.
// `above` is an optional part over the buttons. When both together would cover more than 40% of the
// screen, only `above` goes back into the page: the buttons (End call) always stay in reach.
export function StickyActions({
  children,
  nav = false,
  live = false,
  above,
}: {
  children: ReactNode
  above?: ReactNode
  nav?: boolean
  live?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const aboveRef = useRef<HTMLDivElement>(null)
  const hasAbove = Boolean(above)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const viewport = window.visualViewport
    const root = document.documentElement
    const measure = () => {
      const height = el.offsetHeight
      const upper = aboveRef.current
      // Pinch zoom makes the visual viewport smaller, but must not change how the bar is docked.
      const scale = viewport?.scale ?? 1
      const visible = (viewport?.height ?? innerHeight) * scale
      const limit = visible * 0.4
      const stick = height <= limit
      const stickUpper = upper !== null && stick && height + upper.offsetHeight <= limit
      el.style.position = stick ? 'sticky' : 'static'
      // Height of an on-screen keyboard that covers the bottom of the page. A smaller gap is only the
      // address bar sliding in or out while scrolling, and then the bar must stay where it is.
      const keyboardOpen = innerHeight - visible > 120
      const visibleEnd = (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight)
      const bottom = keyboardOpen ? Math.max(0, innerHeight - visibleEnd) : 0
      el.style.bottom = bottom + 'px'
      if (upper) {
        upper.style.position = stickUpper ? 'sticky' : 'static'
        upper.style.bottom = bottom + height + 'px'
      }
      const covered = height + (stickUpper && upper ? upper.offsetHeight : 0)
      root.style.scrollPaddingBottom = stick ? bottom + covered + 16 + 'px' : ''
      const loose = !stick ? el : !stickUpper ? upper : null
      if (live && loose?.contains(document.activeElement)) {
        const focused = document.activeElement
        if (focused instanceof HTMLElement) focused.scrollIntoView?.({ block: 'center' })
      }
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(el)
    if (aboveRef.current) observer?.observe(aboveRef.current)
    viewport?.addEventListener('resize', measure)
    viewport?.addEventListener('scroll', measure)
    window.addEventListener('resize', measure)
    measure()
    return () => {
      observer?.disconnect()
      viewport?.removeEventListener('resize', measure)
      viewport?.removeEventListener('scroll', measure)
      window.removeEventListener('resize', measure)
      root.style.scrollPaddingBottom = ''
    }
  }, [live, hasAbove])
  return (
    <>
    {hasAbove ? (
      <div ref={aboveRef} className="actions-above z-20 mt-auto bg-canvas pt-3">
        {above}
      </div>
    ) : null}
    <div
      ref={ref}
      className={
        'actions z-20 bg-canvas pb-[calc(16px+env(safe-area-inset-bottom))] ' +
        (nav ? 'md:hidden' : hasAbove ? '' : 'mt-auto pt-3')
      }
    >
      {children}
    </div>
    </>
  )
}
