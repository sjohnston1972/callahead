import type { BookingDetails } from '@callahead/contract'
import { useTranslation } from 'react-i18next'
import { AlertIcon, CheckIcon, InfoIcon, PhoneIcon, StatusBadge } from '../../ui'
import { formatBookingDateInWords, formatVenueTimeZoneShort } from './bookingForm'

export interface BookingResultProps {
  booking: BookingDetails
  timeZone: string
  isDemo?: boolean
}

/**
 * Displays the table booking result at the top of the Call summary screen,
 * handling every BookingStatus, all 11 BookingReason values, late warnings
 * (always first, with tel: link), note confirmation, and confirmation email status.
 */
export function BookingResult({ booking, timeZone, isDemo = false }: BookingResultProps) {
  const { t } = useTranslation()
  const formattedDate = formatBookingDateInWords(booking.date)
  const zoneShort = formatVenueTimeZoneShort(timeZone, booking.date, booking.time)
  const formattedTime = `${booking.time} (${zoneShort})`
  const formattedPeople = t('booking.personCount', { count: booking.partySize })
  const showLateWarning =
    Boolean(booking.lateWarning) &&
    (booking.status === 'confirmed' || booking.status === 'unconfirmed')

  const phoneLink = booking.restaurantPhone ? (
    <a
      href={`tel:${booking.restaurantPhone}`}
      className="inline-flex min-h-12 items-center gap-2 font-bold text-action underline underline-offset-4"
    >
      <PhoneIcon size={18} />
      <span>{t('booking.result.ringRestaurantLabel', { phone: booking.restaurantPhone })}</span>
    </a>
  ) : null

  const tableDetails = (
    <dl className="m-0 grid grid-cols-1 gap-2 rounded-xl border border-border-subtle bg-canvas p-3.5 text-sm sm:grid-cols-2">
      <div>
        <dt className="text-xs font-bold text-ink-secondary">{t('booking.result.detailsDate')}</dt>
        <dd className="m-0 mt-0.5 font-bold text-ink">{formattedDate}</dd>
      </div>
      <div>
        <dt className="text-xs font-bold text-ink-secondary">{t('booking.result.detailsTime')}</dt>
        <dd className="m-0 mt-0.5 font-bold text-ink">
          {formattedTime} ({t('booking.restaurantLocalTimeLabel')})
        </dd>
      </div>
      <div>
        <dt className="text-xs font-bold text-ink-secondary">{t('booking.result.detailsPeople')}</dt>
        <dd className="m-0 mt-0.5 font-bold text-ink">{formattedPeople}</dd>
      </div>
      {booking.name ? (
        <div>
          <dt className="text-xs font-bold text-ink-secondary">{t('booking.result.detailsName')}</dt>
          <dd className="m-0 mt-0.5 font-bold text-ink">{booking.name}</dd>
        </div>
      ) : null}
      {booking.condition ? (
        <div className="sm:col-span-2">
          <dt className="text-xs font-bold text-ink-secondary">
            {t('booking.result.detailsCondition')}
          </dt>
          <dd className="m-0 mt-0.5 font-semibold text-ink">{booking.condition}</dd>
        </div>
      ) : null}
    </dl>
  )

  return (
    <section
      aria-labelledby="booking-result-heading"
      data-testid="booking-result"
      data-booking-status={booking.status}
      className="mt-5 flex flex-col gap-3"
    >
      {/* Late warning MUST come first when an answer got worse after the diner tapped to book */}
      {showLateWarning ? (
        <aside
          role="alert"
          data-testid="booking-late-warning"
          className="ca-card flex items-start gap-3 rounded-2xl border-2 border-destructive bg-surface p-4 text-ink"
        >
          <AlertIcon size={22} className="mt-0.5 shrink-0 text-destructive" />
          <div className="min-w-0 space-y-2">
            <h2 className="m-0 text-lg font-bold text-destructive">
              {t('booking.result.lateWarningHeading')}
            </h2>
            <p className="m-0 text-sm font-semibold leading-relaxed text-ink">
              {t('booking.result.lateWarningBody')}
            </p>
            {phoneLink}
          </div>
        </aside>
      ) : null}

      <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
        <h2 id="booking-result-heading" className="m-0">
          {t('booking.result.sectionHeading')}
        </h2>
      </div>

      {booking.status === 'confirmed' ? (
        <div className="ca-card space-y-3.5 rounded-2xl border-2 border-action/50 bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CheckIcon size={22} className="shrink-0 text-action" />
              <h3 className="m-0 text-xl font-bold text-ink">
                {t('booking.result.confirmedHeading')}
              </h3>
            </div>
            <StatusBadge label={t('booking.result.confirmedBadge')} tone="positive" icon="check" />
          </div>

          {tableDetails}

          {booking.noteConfirmed === false ? (
            <div className="flex items-start gap-2.5 rounded-xl border border-unknown-text/35 bg-unknown px-3.5 py-2.5 text-sm font-semibold text-unknown-text">
              <InfoIcon size={18} className="mt-0.5 shrink-0" />
              <p className="m-0">{t('booking.result.noteNotConfirmed')}</p>
            </div>
          ) : null}

          {booking.emailStatus ? (
            <p
              data-testid="booking-email-status"
              className="m-0 rounded-xl bg-surface-subtle px-3.5 py-2.5 text-sm font-semibold text-ink"
            >
              {booking.emailStatus === 'sending'
                ? t('booking.result.emailSending')
                : booking.emailStatus === 'sent'
                  ? t('booking.result.emailSent')
                  : booking.emailStatus === 'failed'
                    ? t('booking.result.emailFailed')
                    : isDemo
                      ? t('booking.result.emailNoAddressDemo')
                      : t('booking.result.emailNoAddress')}
            </p>
          ) : null}

          <div className="space-y-1 text-sm text-ink-secondary">
            <p className="m-0">{t('booking.result.confirmedCancelHint')}</p>
            {phoneLink}
          </div>
        </div>
      ) : booking.status === 'unconfirmed' ? (
        <div className="ca-card space-y-3.5 rounded-2xl border-2 border-unknown-text/50 bg-surface p-4">
          <div className="flex items-start gap-2.5">
            <AlertIcon size={22} className="mt-0.5 shrink-0 text-unknown-text" />
            <div className="min-w-0 space-y-1">
              <h3 className="m-0 text-lg font-bold text-ink">
                {t('booking.result.unconfirmedHeading')}
              </h3>
              <p className="m-0 text-base font-semibold text-unknown-text">
                {t('booking.result.unconfirmedBody')}
              </p>
            </div>
          </div>

          {tableDetails}
          {phoneLink}
        </div>
      ) : booking.status === 'not_booked' ? (
        <div className="ca-card space-y-3 rounded-2xl border border-border-subtle bg-surface p-4">
          <div className="flex items-start gap-2.5">
            <InfoIcon size={20} className="mt-0.5 shrink-0 text-ink-secondary" />
            <div className="min-w-0 space-y-1">
              <h3 className="m-0 text-lg font-bold text-ink">
                {t('booking.result.notBookedHeading')}
              </h3>
              {booking.reason ? (
                <p className="m-0 text-base text-ink">
                  {t(`booking.result.reasons.${booking.reason}`)}
                </p>
              ) : null}
            </div>
          </div>

          {tableDetails}
          {phoneLink}
        </div>
      ) : booking.status === 'checking' ? (
        <div className="ca-card space-y-3 rounded-2xl border border-border-subtle bg-surface p-4">
          <h3 className="m-0 text-lg font-bold text-ink">{t('booking.result.checkingHeading')}</h3>
          <p className="m-0 text-base text-ink-secondary">{t('booking.result.checkingBody')}</p>
          {tableDetails}
        </div>
      ) : (
        <div className="ca-card space-y-3 rounded-2xl border border-border-subtle bg-surface p-4">
          <h3 className="m-0 text-lg font-bold text-ink">
            {t('booking.result.inProgressHeading')}
          </h3>
          <p className="m-0 text-base text-ink-secondary">{t('booking.result.inProgressBody')}</p>
          {tableDetails}
        </div>
      )}
    </section>
  )
}
