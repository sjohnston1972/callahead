import { useId } from 'react'

/** One line on the menu: where it is, how long the dish name is, and that a price follows it. */
const LINES = [
  { y: 41, length: 34 },
  { y: 53, length: 26 },
  { y: 65, length: 38 },
  { y: 77, length: 30 },
]

function MenuLines() {
  return LINES.map(({ y, length }) => (
    <g key={y}>
      <path d={`M31 ${y}h${length}`} />
      <path d={`M80 ${y}h7`} />
    </g>
  ))
}

function Page() {
  return (
    <>
      <rect className="reading-sheet" x="23" y="8" width="72" height="84" rx="6" />
      <rect className="reading-title" x="31" y="18" width="30" height="8" rx="4" />
      <g className="reading-unread">
        <MenuLines />
      </g>
    </>
  )
}

/**
 * Shown while we read a restaurant's website: a magnifying glass goes along the lines of a menu, and then to the next page.
 * It shows only that we are reading, never that something was found. The words beside it say the same, so it is hidden from
 * screen readers. The movement is in index.css, and stands still for people who prefer that.
 */
export function WebsiteReading() {
  const glass = `glass-${useId()}`
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      data-testid="website-reading"
      viewBox="18 4 106 100"
      className="website-reading h-auto w-24 shrink-0"
    >
      <clipPath id={glass}>
        <circle r="15" />
      </clipPath>
      <rect className="reading-sheet" x="23" y="8" width="72" height="84" rx="6" transform="rotate(7 59 92)" />
      {/* The next page, already in its place under this one. So the start of a new round is not seen. */}
      <Page />
      <g className="reading-page">
        <Page />
        <g className="reading-read">
          {LINES.map(({ y, length }, index) => (
            <path key={y} className={`reading-line-${index + 1}`} d={`M31 ${y}h${length}M80 ${y}h7`} />
          ))}
        </g>
      </g>
      <g className="reading-glass">
        <path className="reading-handle" d="M11 11l12 12" />
        <circle className="reading-lens" r="15" />
        <g clipPath={`url(#${glass})`}>
          <g transform="scale(1.7)">
            {/* Moves against the glass, so the lines under it are really the ones on the page, but larger. */}
            <g className="reading-glass-inside reading-read">
              <MenuLines />
            </g>
          </g>
        </g>
        <circle className="reading-rim" r="15" />
      </g>
    </svg>
  )
}
