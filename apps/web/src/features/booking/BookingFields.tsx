import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { buildE164PhoneNumber, DEMO_COUNTRIES } from '../../lib/demoPhone'
import { TopicIcon, CheckboxRow, InfoIcon } from '../../ui'
import {
  BOOKING_MAX_PARTY_SIZE,
  BOOKING_MIN_PARTY_SIZE,
  BOOKING_NOTE_MAX,
  DEMO_BOOKING_FIXED_NAME,
  DEMO_BOOKING_FIXED_PHONE,
  formatVenueTimeZoneShort,
  getBookingDateBounds,
  type BookingFieldErrors,
  type BookingFieldKey,
  type BookingFormDraft,
} from './bookingForm'

export interface BookingFieldRefs {
  date?: RefObject<HTMLInputElement | null>
  time?: RefObject<HTMLInputElement | null>
  partySize?: RefObject<HTMLSelectElement | null>
  firstName?: RefObject<HTMLInputElement | null>
  lastName?: RefObject<HTMLInputElement | null>
  phoneNumber?: RefObject<HTMLInputElement | null>
  note?: RefObject<HTMLTextAreaElement | null>
}

export interface BookingFieldsProps {
  idPrefix: 'ask' | 'demo'
  mode: 'real' | 'demo'
  timeZone: string
  accountEmail?: string | null
  draft: BookingFormDraft
  errors: BookingFieldErrors
  disabled?: boolean
  fieldRefs?: BookingFieldRefs
  onChange: (patch: Partial<BookingFormDraft>) => void
  onClearError: (field: BookingFieldKey) => void
}

const PARTY_SIZE_OPTIONS = Array.from(
  { length: BOOKING_MAX_PARTY_SIZE - BOOKING_MIN_PARTY_SIZE + 1 },
  (_, idx) => BOOKING_MIN_PARTY_SIZE + idx,
)

/**
 * Optional "Book a table if this goes well" fields rendered on Ask and Demo
 * only when GET /session returns calling.bookings === true.
 * Never persists private booking details to URL, storage, or console.
 */
export function BookingFields({
  idPrefix,
  mode,
  timeZone,
  accountEmail,
  draft,
  errors,
  disabled = false,
  fieldRefs,
  onChange,
  onClearError,
}: BookingFieldsProps) {
  const { t } = useTranslation()
  const { minDate, maxDate } = getBookingDateBounds(timeZone)
  const zoneShort = formatVenueTimeZoneShort(timeZone, draft.date, draft.time)
  const normalizedPhone =
    mode === 'real' ? buildE164PhoneNumber(draft.countryDialCode, draft.localPhone) : ''

  const toggleId = `${idPrefix}-booking-enabled`
  const dateId = `${idPrefix}-booking-date`
  const timeId = `${idPrefix}-booking-time`
  const partyId = `${idPrefix}-booking-party-size`
  const firstNameId = `${idPrefix}-booking-first-name`
  const lastNameId = `${idPrefix}-booking-last-name`
  const countryId = `${idPrefix}-booking-country`
  const phoneId = `${idPrefix}-booking-phone`
  const noteId = `${idPrefix}-booking-note`

  return (
    <section
      aria-labelledby={`${idPrefix}-booking-heading`}
      className="ca-card flex flex-col gap-4 rounded-2xl border border-border-subtle bg-surface p-4"
    >
      <div className="sr-only">
        <h2 id={`${idPrefix}-booking-heading`} className="m-0 text-lg font-bold text-ink">
          {t('booking.sectionHeading')}
        </h2>
      </div>

      <CheckboxRow
        id={toggleId}
        label={t('booking.toggleLabel')}
        icon={<TopicIcon topic="calendar"/>}
        checked={draft.enabled}
        disabled={disabled}
        onChange={(checked) => onChange({ enabled: checked })}
      />

      {draft.enabled ? (
        <div className="flex flex-col gap-4 pt-1">
          <p>{t("booking.toggleDescription")}</p>
          {/* Date, time, and people in the restaurant's local time zone */}
          <p className="m-0 text-sm font-semibold text-ink-secondary">
            {t('booking.restaurantLocalTimeHint', { zone: zoneShort })}
          </p>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 sm:items-end">
            <div className="min-w-0">
              <label htmlFor={dateId} className="mb-1.5 block text-sm font-bold text-ink">
                {t('booking.dateLabel')}
              </label>
              <input
                ref={fieldRefs?.date}
                id={dateId}
                type="date"
                min={minDate}
                max={maxDate}
                disabled={disabled}
                value={draft.date}
                aria-invalid={errors.date ? 'true' : undefined}
                aria-describedby={errors.date ? `${dateId}-error` : undefined}
                onChange={(e) => {
                  onClearError('date')
                  onChange({ date: e.target.value })
                }}
                className={`min-h-12 w-full rounded-xl border bg-canvas px-3 py-2 text-base font-semibold text-ink disabled:opacity-60 ${
                  errors.date ? 'border-2 border-destructive' : 'border-border-control'
                }`}
              />
              {errors.date ? (
                <p id={`${dateId}-error`} role="alert" className="mt-1 mb-0 text-sm font-bold text-destructive">
                  {errors.date}
                </p>
              ) : null}
            </div>

            <div className="min-w-0">
              <label htmlFor={timeId} className="mb-1.5 block text-sm font-bold text-ink">
                {t('booking.timeLabel')} ({t('booking.restaurantLocalTimeLabel')})
              </label>
              <input
                ref={fieldRefs?.time}
                id={timeId}
                type="time"
                disabled={disabled}
                value={draft.time}
                aria-invalid={errors.time ? 'true' : undefined}
                aria-describedby={errors.time ? `${timeId}-error` : undefined}
                onChange={(e) => {
                  onClearError('time')
                  onChange({ time: e.target.value })
                }}
                className={`min-h-12 w-full rounded-xl border bg-canvas px-3 py-2 text-base font-semibold text-ink disabled:opacity-60 ${
                  errors.time ? 'border-2 border-destructive' : 'border-border-control'
                }`}
              />
              {errors.time ? (
                <p id={`${timeId}-error`} role="alert" className="mt-1 mb-0 text-sm font-bold text-destructive">
                  {errors.time}
                </p>
              ) : null}
            </div>

            <div className="min-w-0">
              <label htmlFor={partyId} className="mb-1.5 block text-sm font-bold text-ink">
                {t('booking.partySizeLabel')}
              </label>
              <select
                ref={fieldRefs?.partySize}
                id={partyId}
                disabled={disabled}
                value={draft.partySize}
                aria-invalid={errors.partySize ? 'true' : undefined}
                aria-describedby={errors.partySize ? `${partyId}-error` : undefined}
                onChange={(e) => {
                  onClearError('partySize')
                  onChange({ partySize: Number(e.target.value) })
                }}
                className={`min-h-12 w-full rounded-xl border bg-canvas px-3 py-2 text-base font-semibold text-ink disabled:opacity-60 ${
                  errors.partySize ? 'border-2 border-destructive' : 'border-border-control'
                }`}
              >
                {PARTY_SIZE_OPTIONS.map((count) => (
                  <option key={count} value={count}>
                    {t('booking.personCount', { count })}
                  </option>
                ))}
              </select>
              {errors.partySize ? (
                <p id={`${partyId}-error`} role="alert" className="mt-1 mb-0 text-sm font-bold text-destructive">
                  {errors.partySize}
                </p>
              ) : null}
            </div>
          </div>

          {mode === 'real' ? (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="min-w-0">
                  <label htmlFor={firstNameId} className="mb-1.5 block text-sm font-bold text-ink">
                    {t('booking.firstNameLabel')}
                  </label>
                  <input
                    ref={fieldRefs?.firstName}
                    id={firstNameId}
                    type="text"
                    autoComplete="off"
                    maxLength={40}
                    disabled={disabled}
                    value={draft.firstName}
                    aria-invalid={errors.firstName ? 'true' : undefined}
                    aria-describedby={errors.firstName ? `${firstNameId}-error` : undefined}
                    onChange={(e) => {
                      onClearError('firstName')
                      onChange({ firstName: e.target.value })
                    }}
                    className={`min-h-12 w-full rounded-xl border bg-canvas px-3.5 py-2 text-base text-ink disabled:opacity-60 ${
                      errors.firstName ? 'border-2 border-destructive' : 'border-border-control'
                    }`}
                  />
                  {errors.firstName ? (
                    <p
                      id={`${firstNameId}-error`}
                      role="alert"
                      className="mt-1 mb-0 text-sm font-bold text-destructive"
                    >
                      {errors.firstName}
                    </p>
                  ) : null}
                </div>

                <div className="min-w-0">
                  <label htmlFor={lastNameId} className="mb-1.5 block text-sm font-bold text-ink">
                    {t('booking.lastNameLabel')}
                  </label>
                  <input
                    ref={fieldRefs?.lastName}
                    id={lastNameId}
                    type="text"
                    autoComplete="off"
                    maxLength={40}
                    disabled={disabled}
                    value={draft.lastName}
                    aria-invalid={errors.lastName ? 'true' : undefined}
                    aria-describedby={errors.lastName ? `${lastNameId}-error` : undefined}
                    onChange={(e) => {
                      onClearError('lastName')
                      onChange({ lastName: e.target.value })
                    }}
                    className={`min-h-12 w-full rounded-xl border bg-canvas px-3.5 py-2 text-base text-ink disabled:opacity-60 ${
                      errors.lastName ? 'border-2 border-destructive' : 'border-border-control'
                    }`}
                  />
                  {errors.lastName ? (
                    <p
                      id={`${lastNameId}-error`}
                      role="alert"
                      className="mt-1 mb-0 text-sm font-bold text-destructive"
                    >
                      {errors.lastName}
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="min-w-0">
                  <label htmlFor={countryId} className="mb-1.5 block text-sm font-bold text-ink">
                    {t('booking.countryLabel')}
                  </label>
                  <select
                    id={countryId}
                    disabled={disabled}
                    value={draft.countryDialCode}
                    onChange={(e) => {
                      onClearError('phoneNumber')
                      onChange({ countryDialCode: e.target.value })
                    }}
                    className="min-h-12 w-full rounded-xl border border-border-control bg-canvas px-3 py-2 text-base font-semibold text-ink disabled:opacity-60"
                  >
                    {DEMO_COUNTRIES.map((country) => (
                      <option key={country.key} value={country.dialCode}>
                        {country.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="min-w-0">
                  <label htmlFor={phoneId} className="mb-1.5 block text-sm font-bold text-ink">
                    {t('booking.phoneLabel')}
                  </label>
                  <input
                    ref={fieldRefs?.phoneNumber}
                    id={phoneId}
                    type="tel"
                    inputMode="tel"
                    autoComplete="off"
                    disabled={disabled}
                    value={draft.localPhone}
                    placeholder={t('booking.phonePlaceholder')}
                    aria-invalid={errors.phoneNumber ? 'true' : undefined}
                    aria-describedby={errors.phoneNumber ? `${phoneId}-error` : undefined}
                    onChange={(e) => {
                      onClearError('phoneNumber')
                      onChange({ localPhone: e.target.value })
                    }}
                    className={`min-h-12 w-full rounded-xl border bg-canvas px-3.5 py-2 text-base text-ink placeholder:text-ink-secondary disabled:opacity-60 ${
                      errors.phoneNumber ? 'border-2 border-destructive' : 'border-border-control'
                    }`}
                  />
                  {errors.phoneNumber ? (
                    <p
                      id={`${phoneId}-error`}
                      role="alert"
                      className="mt-1 mb-0 text-sm font-bold text-destructive"
                    >
                      {errors.phoneNumber}
                    </p>
                  ) : null}
                </div>
              </div>

              {normalizedPhone ? (
                <p className="m-0 text-xs font-semibold text-ink-secondary">
                  {t('booking.phonePreview', { phone: normalizedPhone })}
                </p>
              ) : null}

              {/* Exact design texts beside the fields */}
              <div className="space-y-1.5 rounded-xl bg-surface-subtle px-3.5 py-3 text-sm text-ink">
                <p className="m-0 font-semibold">{t('booking.privacyNotice')}</p>
                {accountEmail ? (
                  <p className="m-0 text-ink-secondary">
                    {t('booking.emailConfirmationNotice', { email: accountEmail })}
                  </p>
                ) : null}
              </div>
            </>
          ) : (
            <div
              data-testid="booking-demo-fixed-contact"
              className="rounded-xl border border-border-subtle bg-surface-subtle px-3.5 py-3 text-sm text-ink"
            >
              <p className="m-0 font-bold">{t('booking.demoFixedHeading')}</p>
              <p className="mt-1 mb-0 text-ink-secondary">
                {t('booking.demoFixedBody', {
                  name: DEMO_BOOKING_FIXED_NAME,
                  phone: DEMO_BOOKING_FIXED_PHONE,
                })}
              </p>
            </div>
          )}

          {/* Note for the restaurant */}
          <div className="space-y-1.5">
            <label htmlFor={noteId} className="block text-sm font-bold text-ink">
              {t('booking.noteLabel')}
            </label>
            <textarea
              ref={fieldRefs?.note}
              id={noteId}
              rows={2}
              maxLength={BOOKING_NOTE_MAX}
              disabled={disabled}
              value={draft.note}
              aria-invalid={errors.note ? 'true' : undefined}
              aria-describedby={
                errors.note ? `${noteId}-error ${noteId}-hint ${noteId}-count` : `${noteId}-hint ${noteId}-count`
              }
              onChange={(e) => {
                onClearError('note')
                onChange({
                  note: e.target.value.slice(0, BOOKING_NOTE_MAX),
                  noteEdited: true,
                })
              }}
              className={`w-full rounded-xl border bg-canvas px-3.5 py-2.5 text-base text-ink disabled:opacity-60 ${
                errors.note ? 'border-2 border-destructive' : 'border-border-control'
              }`}
            />
            {errors.note ? (
              <p id={`${noteId}-error`} role="alert" className="m-0 text-sm font-bold text-destructive">
                {errors.note}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-secondary">
              <span id={`${noteId}-hint`}>{t('booking.noteHint', { max: BOOKING_NOTE_MAX })}</span>
              <span id={`${noteId}-count`} className="font-semibold">
                {t('ask.characterCount', {
                  count: draft.note.length,
                  max: BOOKING_NOTE_MAX,
                })}
              </span>
            </div>
          </div>

          {/* Exact design text */}
          <div className="flex items-start gap-2.5 rounded-xl border border-unknown-text/35 bg-unknown px-3.5 py-3 text-sm font-semibold text-unknown-text">
            <InfoIcon size={18} className="mt-0.5 shrink-0" />
            <p className="m-0">{t('booking.keepPageOpenNotice')}</p>
          </div>
        </div>
      ) : null}
    </section>
  )
}
