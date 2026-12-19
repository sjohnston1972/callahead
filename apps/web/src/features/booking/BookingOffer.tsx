import {
  TOPICS,
  type BookingDetails,
  type BookingOffer as BookingOfferData,
} from '@callahead/contract'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertIcon, Button, InfoIcon } from '../../ui'
import type { BookingTermsSnapshot } from '../live/liveCallReducer'
import { formatBookingDateInWords, formatVenueTimeZoneShort } from './bookingForm'

const OFFER_TOTAL_SECONDS = 30
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export interface BookingOfferProps {
  booking: BookingDetails
  timeZone: string
  previousTerms?: BookingTermsSnapshot
  isSubmitting: boolean
  answerError: string | null
  onAnswer: (offerId: string, decision: 'book' | 'decline') => void
}

function computeRemainingSeconds(expiresAtIso: string, nowMs: number): number {
  const expiresMs = Date.parse(expiresAtIso)
  if (Number.isNaN(expiresMs)) return 0
  return Math.max(0, Math.ceil((expiresMs - nowMs) / 1000))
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
 *   (focus on heading, Escape does not answer, never shows a green tick or "booked").
 * - status === 'offered' && offer.kind === 'not_all_met': prominent panel on the page
 *   showing concerns first, then "Book anyway" and "Not now".
 * - offer.change === true: displays old and new terms side by side.
 * - status === 'requested' / 'booking' / 'checking': plain-English live status banner.
 */
export function BookingOffer({
  booking,
  timeZone,
  previousTerms,
  isSubmitting,
  answerError,
  onAnswer,
}: BookingOfferProps) {
  const { t } = useTranslation()
  const offer = booking.status === 'offered' ? booking.offer : undefined
  const isDialog = Boolean(offer && offer.kind === 'all_met')
  const headingId = useId()
  const dialogPanelRef = useRef<HTMLDivElement>(null)
  const dialogHeadingRef = useRef<HTMLHeadingElement>(null)
  const triggerRef = useRef<HTMLElement | null>(null)

  const [nowMs, setNowMs] = useState(() => Date.now())
  const [announcement, setAnnouncement] = useState('')
  const announcedOfferIdRef = useRef<string | null>(null)
  const announcedTenSecForOfferRef = useRef<string | null>(null)

  // Tick countdown cleanly while an offer is open (works with Vitest fake timers).
  useEffect(() => {
    if (!offer) return
    setNowMs(Date.now())
    const interval = window.setInterval(() => {
      setNowMs(Date.now())
    }, 250)
    return () => window.clearInterval(interval)
  }, [offer])

  const remainingSeconds = offer ? computeRemainingSeconds(offer.expiresAt, nowMs) : 0
  const localClockExpired = Boolean(offer && remainingSeconds <= 0)
  const zoneShort = formatVenueTimeZoneShort(timeZone)
  const formattedDate = formatBookingDateInWords(booking.date)
  const formattedPeople = t('booking.personCount', { count: booking.partySize })
  const formattedTimeWithZone = `${booking.time} (${zoneShort})`

  // Announce once when an offer opens (with initial seconds), and once at 10 seconds left.
  useEffect(() => {
    if (!offer) {
      announcedOfferIdRef.current = null
      announcedTenSecForOfferRef.current = null
      setAnnouncement('')
      return
    }

    const title = offer.change
      ? offer.kind === 'all_met'
        ? t('booking.offer.allMetChangeTitle')
        : t('booking.offer.notAllMetChangeTitle')
      : offer.kind === 'all_met'
        ? t('booking.offer.allMetTitle')
        : t('booking.offer.notAllMetTitle')

    if (announcedOfferIdRef.current !== offer.id) {
      announcedOfferIdRef.current = offer.id
      const initialSeconds = computeRemainingSeconds(offer.expiresAt, Date.now())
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
  }, [formattedDate, formattedPeople, formattedTimeWithZone, offer, remainingSeconds, t])

  // Focus management and keyboard trap for the all_met modal dialog.
  // Escape NEVER answers or dismisses the offer.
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

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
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
            {previousTerms.time} ({zoneShort})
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
          onClick={() => onAnswer(offer.id, 'book')}
        >
          {isSubmitting ? t('booking.offer.sendingAnswer') : primaryButtonLabel}
        </Button>
        <Button
          variant="secondary"
          disabled={isSubmitting}
          onClick={() => onAnswer(offer.id, 'decline')}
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
            <div className="space-y-2.5">
              <h2
                id={headingId}
                ref={dialogHeadingRef}
                tabIndex={-1}
                className="m-0 text-xl font-bold text-ink"
              >
                {title}
              </h2>
              <p className="m-0 text-sm font-semibold text-ink-secondary">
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
        <div className="space-y-1">
          <h2 id={headingId} className="m-0 text-lg font-bold text-ink sm:text-xl">
            {title}
          </h2>
          <p className="m-0 text-sm font-semibold text-ink-secondary">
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
