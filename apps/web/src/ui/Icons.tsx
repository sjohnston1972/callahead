import type { SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement> & {
  size?: number
}

function baseProps(size: number, props: SVGProps<SVGSVGElement>): SVGProps<SVGSVGElement> {
  return {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    focusable: 'false',
    ...props,
  }
}

export function HandsetMark({ size = 24, ...props }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      <path d="M6.6 3.5c-.7 0-1.4.4-1.8 1-.7 1.2-1 2.8-.4 4.6 1.1 3.7 4.3 6.9 8 8 1.8.6 3.4.3 4.6-.4.6-.4 1-1.1 1-1.8v-2c0-.8-.6-1.5-1.4-1.7l-2.4-.5c-.7-.1-1.4.2-1.8.8l-.8 1.1c-1.6-.8-2.9-2.1-3.7-3.7l1.1-.8c.6-.4.9-1.1.8-1.8l-.5-2.4c-.2-.8-.9-1.4-1.7-1.4H6.6z" />
    </svg>
  )
}

export function SearchIcon({ size = 20, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  )
}

export function PinIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M12 21s-6-5.3-6-10a6 6 0 1 1 12 0c0 4.7-6 10-6 10z" />
      <circle cx="12" cy="11" r="2.2" />
    </svg>
  )
}

export function ChevronDownIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="m6 9 6 6 6-6" />
    </svg>
  )
}

export function ChevronRightIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="m9 6 6 6-6 6" />
    </svg>
  )
}

export function ArrowLeftIcon({ size = 20, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M19 12H5" />
      <path d="m12 19-7-7 7-7" />
    </svg>
  )
}

export function BookmarkIcon({
  size = 20,
  filled = false,
  ...props
}: IconProps & { filled?: boolean }) {
  return (
    <svg {...baseProps(size, props)} fill={filled ? 'currentColor' : 'none'}>
      <path d="M6 4h12a1 1 0 0 1 1 1v16l-7-4-7 4V5a1 1 0 0 1 1-1z" />
    </svg>
  )
}

export function PhoneIcon({ size = 20, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.8 19.8 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.12.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.58 2.81.7A2 2 0 0 1 22 16.92z" />
    </svg>
  )
}

export function SlidersIcon({ size = 20, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M4 6h16" />
      <path d="M4 12h16" />
      <path d="M4 18h16" />
      <circle cx="9" cy="6" r="2" fill="currentColor" />
      <circle cx="15" cy="12" r="2" fill="currentColor" />
      <circle cx="10" cy="18" r="2" fill="currentColor" />
    </svg>
  )
}

export function DocumentIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M6 2h8l5 5v15H6z" />
      <path d="M14 2v5h5" />
      <path d="M9 12h6" />
      <path d="M9 16h6" />
    </svg>
  )
}

export function CheckIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="m5 12 5 5L20 7" />
    </svg>
  )
}

export function CloseIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  )
}

export function ExternalLinkIcon({ size = 15, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M14 3h7v7" />
      <path d="M10 14 21 3" />
      <path d="M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5" />
    </svg>
  )
}

export function InfoIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 16v-4" />
      <path d="M12 8h.01" />
    </svg>
  )
}

export function AlertIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M10.3 3.9 2.2 18a2 2 0 0 0 1.7 3h16.2a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </svg>
  )
}

export function WheelchairIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="10" cy="5" r="1.5" />
      <path d="M10 8v5h5l2 5" />
      <path d="M10 10h4" />
      <path d="M13 17a4.5 4.5 0 1 1-4.5-4.5" />
    </svg>
  )
}

export function NeutralCuisineIllustration() {
  return (
    <svg
      viewBox="0 0 640 360"
      className="h-full w-full object-cover"
      aria-hidden="true"
      focusable="false"
    >
      <rect width="640" height="360" fill="#F5EADB" />
      <rect x="0" y="250" width="640" height="110" fill="#EADAC3" />
      {/* Warm neutral dining table illustration */}
      <circle cx="320" cy="175" r="76" fill="#FFFFFF" stroke="#B7A48C" strokeWidth="4" />
      <circle cx="320" cy="175" r="52" fill="#FFF9F1" stroke="#D2C2AC" strokeWidth="3" />
      {/* Fork left */}
      <path
        d="M196 115v120M184 115v42c0 8 5 14 12 14s12-6 12-14v-42M196 115v42"
        stroke="#435953"
        strokeWidth="5"
        strokeLinecap="round"
        fill="none"
      />
      {/* Knife right */}
      <path
        d="M444 115v120M444 115c14 10 18 32 14 58h-14"
        stroke="#435953"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      {/* Small cup top right */}
      <circle cx="486" cy="116" r="22" fill="#FFE1C2" stroke="#703700" strokeWidth="3" />
      <path d="M508 116h8" stroke="#703700" strokeWidth="4" strokeLinecap="round" />
    </svg>
  )
}
