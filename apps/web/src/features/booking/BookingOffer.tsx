import {
  TOPICS,
  type BookingDetails,
  type BookingOffer as BookingOfferData,
} from '@callahead/contract'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertIcon, Button, InfoIcon } from '../../ui'
import { formatBookingDateInWords, formatVenueTimeZoneShort } from './bookingForm'

const OFFER_TOTAL_SECONDS = 30
const OFFER_MAX_MS = OFFER_TOTAL_SECONDS * 1000
const OFFER_REPLACE_GUARD_MS = 500
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export interface BookingOfferProps {
  booking: BookingDetails
  timeZone: string
  /** Local deadline (ms) computed from server time; falls back to clamped expiresAt if omitted. */
  offerDeadlineMs?: number
  isSubmitting: boolean
  answerError: string | null
  onAnswer: (offerId: string, decision: 'book' | 'decline') => void
}

function computeRemainingSeconds(deadlineMs: number | undefined, nowMs: number): number {
  if (deadlineMs === undefined || Number.isNaN(deadlineMs)) return 0
  const remainingMs = Math.min(OFFER_MAX_MS, Math.max(0, deadlineMs - nowMs))
  return Math.min(OFFER_TOTAL_SECONDS, Math.max(0, Math.ceil(remainingMs / 1000)))
}

function formatConcernTopic(
  questionId: BookingOfferData['concerns'][number]['questionId'],
  customLabel: string,
): string {
  if (questionId === 'custom') return customLabel
  return TOPICS[questionId]?.label ?? questionId
}

/**
 * Renders the live booking status & interactive 30-second booking offer:
 * - status === 'offered' && offer.kind === 'all_met': accessible modal dialog
 *   (focus on heading, trapped in both directions, Escape does not answer, never shows a green tick or "booked").
 * - status === 'offered' && offer.kind === 'not_all_met': prominent panel on the page
 *   showing concerns first, then "Book anyway" and "Not now".
 * - offer.change === true: displays offer.previous beside the newly offered terms.
 * - Withdrawn offer (status returns to 'requested'/'booking' without a tap): closes and announces once.
 * - Ignores taps for 500 ms whenever a new offer replaces a previous offer.
 */
export function BookingOffer({
  booking,
  timeZone,
  offerDeadlineMs,
  isSubmitting,
  answerError,
  onAnswer,
}: BookingOfferProps) {
  const { t } = useTranslation()
  const offer = booking.status === 'offered' ? booking.offer : undefined
  const isDialog = Boolean(offer && offer.kind === 'all_met')
  const previousTerms = offer?.change ? offer.previous : undefined
  const headingId = useId()
  const dialogPanelRef = useRef<HTMLDivElement>(null)
  const dialogHeadingRef = useRef<HTMLHeadingElement>(null)
  const panelHeadingRef = useRef<HTMLHeadingElement>(null)
  const triggerRef = useRef<HTMLElement | null>(null)

  const [nowMs, setNowMs] = useState(() => Date.now())
  const [announcement, setAnnouncement] = useState('')
  const announcedOfferIdRef = useRef<string | null>(null)
  const announcedTenSecForOfferRef = useRef<string | null>(null)
  const prevActiveOfferIdRef = useRef<string | null>(null)
  const lastSeenOfferIdRef = useRef<string | null>(null)
  const answeredOfferIdRef = useRef<string | null>(null)
  const guardUntilMsRef = useRef<number>(0)
  const fallbackClockRef = useRef<{ offerId: string; deadlineMs: number } | null>(null)

  // Synchronously arm the 500 ms misdirection guard whenever a new offer replaces a previous one,
  // and anchor fallback clock once per offer ID when rendered standalone without offerDeadlineMs.
  if (offer) {
    if (lastSeenOfferIdRef.current !== null && lastSeenOfferIdRef.current !== offer.id) {
      guardUntilMsRef.current = Date.now() + OFFER_REPLACE_GUARD_MS
    }
    lastSeenOfferIdRef.current = offer.id

    if (offerDeadlineMs === undefined && fallbackClockRef.current?.offerId !== offer.id) {
      const now = Date.now()
      const expiresMs = Date.parse(offer.expiresAt)
      const remainingMs = Number.isNaN(expiresMs)
        ? 0
        : Math.min(OFFER_MAX_MS, Math.max(0, expiresMs - now))
      fallbackClockRef.current = { offerId: offer.id, deadlineMs: now + remainingMs }
    }
  } else {
    fallbackClockRef.current = null
  }

  const effectiveDeadlineMs = offer
    ? (offerDeadlineMs ?? fallbackClockRef.current?.deadlineMs)
    : undefined

  // Tick countdown cleanly while an offer is open (works with Vitest fake timers).
  useEffect(() => {
    if (!offer) return
    setNowMs(Date.now())
    const interval = window.setInterval(() => {
      setNowMs(Date.now())
    }, 250)
    return () => window.clearInterval(interval)
  }, [offer?.id])

  const remainingSeconds = offer ? computeRemainingSeconds(effectiveDeadlineMs, nowMs) : 0
  const localClockExpired = Boolean(offer && remainingSeconds <= 0)
  const zoneShort = formatVenueTimeZoneShort(timeZone, booking.date, booking.time)
  const previousZoneShort = previousTerms
    ? formatVenueTimeZoneShort(timeZone, previousTerms.date, previousTerms.time)
    : zoneShort
  const formattedDate = formatBookingDateInWords(booking.date)
  const formattedPeople = t('booking.personCount', { count: booking.partySize })
  const formattedTimeWithZone = `${booking.time} (${zoneShort})`

  // Screen reader announcements:
  // - Once when an offer opens (with initial seconds, clamped <= 30)
  // - Once at 10 seconds left
  // - Once with "We will ask you again in a moment." if an offer is withdrawn before its time
  useEffect(() => {
    if (!offer) {
      const departedOfferId = prevActiveOfferIdRef.current
      prevActiveOfferIdRef.current = null
      announcedOfferIdRef.current = null
      announcedTenSecForOfferRef.current = null
      if (
        departedOfferId !== null &&
        (booking.status === 'requested' || booking.status === 'booking') &&
        answeredOfferIdRef.current !== departedOfferId
      ) {
        setAnnouncement(t('booking.offer.withdrawnAnnouncement'))
      } else {
        setAnnouncement('')
      }
      return
    }

    prevActiveOfferIdRef.current = offer.id

    const title = offer.change
      ? offer.kind === 'all_met'
        ? t('booking.offer.allMetChangeTitle')
        : t('booking.offer.notAllMetChangeTitle')
      : offer.kind === 'all_met'
        ? t('booking.offer.allMetTitle')
        : t('booking.offer.notAllMetTitle')

    if (announcedOfferIdRef.current !== offer.id) {
      announcedOfferIdRef.current = offer.id
      announcedTenSecForOfferRef.current = null
      const initialSeconds = computeRemainingSeconds(effectiveDeadlineMs, Date.now())
      if (initialSeconds <= 10) {
        announcedTenSecForOfferRef.current = offer.id
      }
      const summary = `${formattedDate}, ${formattedTimeWithZone}, ${formattedPeople}`
      setAnnouncement(
        t('booking.offer.announcementOpen', {
          title,
          summary,
          seconds: initialSeconds,
        }),
      )
      return
    }

    if (
      remainingSeconds > 0 &&
      remainingSeconds <= 10 &&
      announcedTenSecForOfferRef.current !== offer.id
    ) {
      announcedTenSecForOfferRef.current = offer.id
      setAnnouncement(t('booking.offer.announcementTenSeconds'))
    }
  }, [
    booking.status,
    effectiveDeadlineMs,
    formattedDate,
    formattedPeople,
    formattedTimeWithZone,
    offer,
    remainingSeconds,
    t,
  ])

  // Move focus to the panel heading when a new not_all_met offer opens.
  useEffect(() => {
    if (!offer || isDialog) return
    panelHeadingRef.current?.focus()
  }, [isDialog, offer?.id])

  // Focus management and keyboard trap for the all_met modal dialog.
  // Escape NEVER answers or dismisses the offer.
  // Tab and Shift+Tab keep focus strictly inside the dialog, including from the heading itself.
  useEffect(() => {
    if (!isDialog || !offer) return

    triggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    dialogHeadingRef.current?.focus()

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        return
      }
      if (event.key !== 'Tab' || !dialogPanelRef.current) return
      const focusable = Array.from(
        dialogPanelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      )
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (!first || !last) return

      const active = document.activeElement
      const isInside = active instanceof Node && dialogPanelRef.current.contains(active)
      if (!isInside) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
        return
      }

      if (event.shiftKey) {
        if (active === first || active === dialogHeadingRef.current) {
          event.preventDefault()
          last.focus()
        }
      } else if (active === last || active === dialogHeadingRef.current) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = previousOverflow
      triggerRef.current?.focus()
    }
  }, [isDialog, offer?.id])

  function handleAnswerClick(decision: 'book' | 'decline') {
    if (!offer) return
    // Never move a tap meant for an earlier offer onto its replacement (500 ms guard).
    if (Date.now() < guardUntilMsRef.current) {
      return
    }
    answeredOfferIdRef.current = offer.id
    onAnswer(offer.id, decision)
  }

  const srAnnouncementRegion = (
    <div
      role="status"
      aria-live="assertive"
      aria-atomic="true"
      data-testid="booking-offer-announcement"
      className="sr-only"
    >
      {announcement}
    </div>
  )

  // Non-offer live status banners
  if (!offer) {
    if (booking.status === 'requested') {
      return (
        <>
          {srAnnouncementRegion}
          <section
            aria-label={t('booking.sectionHeading')}
            data-testid="booking-live-status"
            className="ca-card mt-2 flex items-start gap-2.5 rounded-2xl border border-border-subtle bg-surface px-3.5 py-2.5 text-sm text-ink"
          >
            <InfoIcon size={18} className="mt-0.5 shrink-0 text-action" />
            <p className="m-0 font-semibold">
              {t('booking.liveStatus.requestedBanner', {
                date: formattedDate,
                time: formattedTimeWithZone,
                people: formattedPeople,
              })}
            </p>
          </section>
        </>
      )
    }

    if (booking.status === 'booking') {
      return (
        <>
          {srAnnouncementRegion}
          <section
            aria-label={t('booking.sectionHeading')}
            data-testid="booking-live-status"
            className="ca-card mt-2 flex items-start gap-2.5 rounded-2xl border-2 border-selected-text/40 bg-selected px-4 py-3 text-selected-text"
          >
            <InfoIcon size={20} className="mt-0.5 shrink-0" />
            <div className="min-w-0 space-y-0.5">
              <p className="m-0 text-base font-bold">{t('booking.liveStatus.bookingBanner')}</p>
              <p className="m-0 text-sm font-medium">{t('booking.liveStatus.bookingSubtext')}</p>
            </div>
          </section>
        </>
      )
    }

    if (booking.status === 'checking') {
      return (
        <>
          {srAnnouncementRegion}
          <section
            aria-label={t('booking.sectionHeading')}
            data-testid="booking-live-status"
            className="ca-card mt-2 flex items-start gap-2.5 rounded-2xl border border-border-subtle bg-surface px-4 py-3 text-sm font-semibold text-ink"
          >
            <InfoIcon size={18} className="mt-0.5 shrink-0 text-action" />
            <p className="m-0">{t('booking.liveStatus.checkingBanner')}</p>
          </section>
        </>
      )
    }

    return srAnnouncementRegion
  }

  const title = offer.change
    ? offer.kind === 'all_met'
      ? t('booking.offer.allMetChangeTitle')
      : t('booking.offer.notAllMetChangeTitle')
    : offer.kind === 'all_met'
      ? t('booking.offer.allMetTitle')
      : t('booking.offer.notAllMetTitle')

  const primaryButtonLabel =
    offer.kind === 'all_met' ? t('booking.offer.bookThisTable') : t('booking.offer.bookAnyway')

  const progressPct = Math.min(100, Math.max(0, (remainingSeconds / OFFER_TOTAL_SECONDS) * 100))

  const countdownBlock = (
    <div className="space-y-1.5" data-testid="booking-offer-countdown">
      <p className="m-0 text-sm font-bold text-ink">
        {localClockExpired
          ? t('booking.offer.waitingForRestaurant')
          : t('booking.offer.secondsLeft', { count: remainingSeconds })}
      </p>
      <div
        aria-hidden="true"
        className="h-2 w-full overflow-hidden rounded-full bg-surface-subtle"
      >
        <div
          style={{ width: `${localClockExpired ? 0 : progressPct}%` }}
          className="h-full rounded-full bg-action motion-safe:transition-[width] motion-safe:duration-200 motion-reduce:transition-none"
        />
      </div>
    </div>
  )

  const changeComparisonBlock = offer.change ? (
    <div
      data-testid="booking-offer-change-comparison"
      className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
    >
      {previousTerms ? (
        <div className="rounded-xl border border-border-subtle bg-surface-subtle p-3 text-sm">
          <p className="m-0 text-xs font-bold uppercase tracking-wide text-ink-secondary">
            {t('booking.offer.oldTermsHeading')}
          </p>
          <p className="mt-1 mb-0 font-bold text-ink">
            {formatBookingDateInWords(previousTerms.date)}
          </p>
          <p className="m-0 text-ink">
            {previousTerms.time} ({previousZoneShort})
          </p>
          <p className="m-0 text-ink">
            {t('booking.personCount', { count: previousTerms.partySize })}
          </p>
          {previousTerms.condition ? (
            <p className="mt-1 mb-0 text-xs text-ink-secondary">{previousTerms.condition}</p>
          ) : null}
        </div>
      ) : null}

      <div className="rounded-xl border-2 border-action/45 bg-surface p-3 text-sm">
        <p className="m-0 text-xs font-bold uppercase tracking-wide text-action">
          {t('booking.offer.newTermsHeading')}
        </p>
        <p className="mt-1 mb-0 font-bold text-ink">{formattedDate}</p>
        <p className="m-0 font-bold text-ink">{formattedTimeWithZone}</p>
        <p className="m-0 font-bold text-ink">{formattedPeople}</p>
        {booking.condition ? (
          <p className="mt-1.5 mb-0 rounded-lg bg-unknown px-2.5 py-1 text-xs font-bold text-unknown-text">
            {t('booking.offer.conditionLabel')}: {booking.condition}
          </p>
        ) : null}
      </div>
    </div>
  ) : null

  const concernsBlock =
    offer.concerns.length > 0 ? (
      <div
        data-testid="booking-offer-concerns"
        className="space-y-2 rounded-xl border border-unknown-text/35 bg-unknown p-3.5 text-unknown-text"
      >
        <div className="flex items-center gap-2">
          <AlertIcon size={18} className="shrink-0" />
          <p className="m-0 text-sm font-bold">{t('booking.offer.concernsHeading')}</p>
        </div>
        <ul className="m-0 list-disc space-y-1.5 pl-5 text-sm font-medium">
          {offer.concerns.map((concern, index) => (
            <li key={`${concern.questionId}-${index}`}>
              <span className="font-bold">
                {formatConcernTopic(concern.questionId, t('booking.offer.customConcernLabel'))}:{' '}
              </span>
              <span>{concern.text}</span>
            </li>
          ))}
        </ul>
      </div>
    ) : null

  // Primary button comes FIRST, with booking details directly beside it.
  const actionAndDetailsBlock = (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex flex-col gap-2.5 sm:flex-row">
        <Button
          variant="primary"
          disabled={isSubmitting}
          onClick={() => handleAnswerClick('book')}
        >
          {isSubmitting ? t('booking.offer.sendingAnswer') : primaryButtonLabel}
        </Button>
        <Button
          variant="secondary"
          disabled={isSubmitting}
          onClick={() => handleAnswerClick('decline')}
        >
          {t('booking.offer.notNow')}
        </Button>
      </div>

      {!offer.change ? (
        <div
          data-testid="booking-offer-summary"
          className="rounded-xl border border-border-subtle bg-surface px-3.5 py-2.5 text-sm"
        >
          <p className="m-0 font-bold text-ink">{formattedDate}</p>
          <p className="m-0 font-semibold text-ink">
            {formattedTimeWithZone} · {formattedPeople}
          </p>
          {booking.condition ? (
            <p className="mt-1 mb-0 text-xs font-bold text-unknown-text">
              {t('booking.offer.conditionLabel')}: {booking.condition}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )

  const errorBlock = answerError ? (
    <div
      role="alert"
      className="rounded-xl border-2 border-destructive bg-surface px-3.5 py-2.5 text-sm font-bold text-destructive"
    >
      {answerError}
    </div>
  ) : null

  if (isDialog) {
    return (
      <>
        {srAnnouncementRegion}
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink/55 p-0 sm:items-center sm:p-5">
          <div
            ref={dialogPanelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={headingId}
            data-testid="booking-offer-dialog"
            className="ca-dialog flex max-h-[92dvh] w-full max-w-lg flex-col gap-4 overflow-y-auto rounded-t-2xl bg-canvas p-5 text-ink shadow-xl sm:rounded-2xl"
          >
            <div className="flex flex-col gap-3">
              <h2
                id={headingId}
                ref={dialogHeadingRef}
                tabIndex={-1}
                className="m-0 rounded-md text-xl font-bold text-ink"
              >
                {title}
              </h2>
              <p
                data-testid="booking-offer-subtext"
                className="m-0 text-sm font-semibold text-ink-secondary"
              >
                {t('booking.offer.nothingBookedYet')}
              </p>
            </div>

            {countdownBlock}
            {changeComparisonBlock}
            {concernsBlock}
            {errorBlock}
            {actionAndDetailsBlock}
          </div>
        </div>
      </>
    )
  }

  // not_all_met: prominent panel on the page, NOT a dialog.
  return (
    <>
      {srAnnouncementRegion}
      <section
        aria-labelledby={headingId}
        data-testid="booking-offer-panel"
        className="ca-card mt-3 flex flex-col gap-3.5 rounded-2xl border-2 border-unknown-text/50 bg-surface p-4 shadow-sm"
      >
        <div className="flex flex-col gap-3">
          <h2
            id={headingId}
            ref={panelHeadingRef}
            tabIndex={-1}
            className="m-0 rounded-md text-lg font-bold text-ink sm:text-xl"
          >
            {title}
          </h2>
          <p
            data-testid="booking-offer-subtext"
            className="m-0 text-sm font-semibold text-ink-secondary"
          >
            {t('booking.offer.nothingBookedYet')}
          </p>
        </div>

        {countdownBlock}
        {concernsBlock}
        {changeComparisonBlock}
        {errorBlock}
        {actionAndDetailsBlock}
      </section>
    </>
  )
}
