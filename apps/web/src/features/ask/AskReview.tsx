import type { useAskDraft } from './useAskDraft'
import { TOPICS } from '@callahead/contract'
import { formatLanguageName, hasSevereAllergyTopic } from '../../lib/format'
import { Button, StickyActions, PhoneIcon, StatusBadge } from '../../ui'
import { formatBookingDateInWords, formatVenueTimeZoneShort } from '../booking/bookingForm'
import { type IntroduceChoice } from './askReducer'

interface Props {
  model: ReturnType<typeof useAskDraft>
  canCall: boolean
  getIntroduceLabel: (choice: IntroduceChoice) => string
  handleStartCall: () => void
  hasUnresolvedStart: boolean
}
export function AskReview({
  model,
  canCall,
  getIntroduceLabel,
  handleStartCall,
  hasUnresolvedStart,
}: Props) {
  const {
    t,
    draft,
    dispatch,
    setSubmitError,
    reviewHeadingRef,
    session,
    branch,
    startCallMutation,
  } = model
  if (!branch || !session) return null
  const dailyLimit = session.calling.quota?.dailyLimit ?? 3
  const usedToday = session.calling.quota?.usedToday ?? 0
  const usedThisMonth = session.calling.quota?.usedThisMonth ?? 0
  const monthlyLimit = session.calling.quota?.monthlyLimit ?? 10
  const reviewed = draft.reviewedPayload
  const reviewSpokenLang = reviewed?.spokenLang ?? draft.spokenLang
  const reviewReadingLang = reviewed?.readingLang ?? draft.readingLang
  const reviewIntroduceChoice = reviewed ? (reviewed.introduceAs ?? 'none') : draft.introduceChoice
  const reviewTopics = reviewed?.questionIds ?? draft.selectedTopics
  const reviewCustom = reviewed ? (reviewed.customQuestion ?? '') : draft.customQuestion.trim()
  const reviewSevereAllergy = hasSevereAllergyTopic(reviewTopics)

  return (
    <section aria-labelledby="review-call-heading" className="review mt-2 flex flex-col gap-2">
      <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
        <h2 id="review-call-heading" ref={reviewHeadingRef} tabIndex={-1} className="m-0">
          {t('ask.reviewHeading')}
        </h2>
      </div>

      <div className="ca-card space-y-4 rounded-2xl border border-border-subtle bg-surface p-4">
        <dl className="m-0 space-y-1 text-base">
          <div className="border-t border-border-subtle pt-1">
            <dt className="text-sm font-bold text-ink-secondary">
              {t('ask.reviewLanguagesLabel')}
            </dt>
            <dd className="m-0 mt-0.5 text-ink">
              {t('ask.reviewSpokenRow', { lang: formatLanguageName(reviewSpokenLang) })}
            </dd>
            <dd className="m-0 text-ink">
              {t('ask.reviewReadingRow', { lang: formatLanguageName(reviewReadingLang) })}
            </dd>
          </div>

          <div className="border-t border-border-subtle pt-1">
            <dt className="text-sm font-bold text-ink-secondary">
              {t('ask.reviewIntroduceLabel')}
            </dt>
            <dd className="m-0 mt-0.5 text-ink">{getIntroduceLabel(reviewIntroduceChoice)}</dd>
          </div>

          <div className="border-t border-border-subtle pt-1">
            <dt className="text-sm font-bold text-ink-secondary">
              {t('ask.reviewQuestionsLabel')}
            </dt>
            <dd className="m-0 mt-1.5">
              <ul className="m-0 space-y-2 pl-5 list-disc">
                {reviewTopics.map((topic) => (
                  <li key={topic}>
                    <span className="font-bold text-ink">{TOPICS[topic].label}: </span>
                    <span className="text-ink-secondary">{TOPICS[topic].question}</span>
                  </li>
                ))}
                {reviewCustom.length > 0 ? (
                  <li>
                    <span className="font-bold text-ink">
                      {t('ask.reviewCustomQuestionLabel')}:{' '}
                    </span>
                    <span className="text-ink-secondary">{reviewCustom}</span>
                  </li>
                ) : null}
              </ul>
            </dd>
          </div>

          {reviewed?.booking ? (
            <div data-testid="ask-review-booking" className="border-t border-border-subtle pt-1">
              <dt className="text-sm font-bold text-ink-secondary">{t('booking.reviewHeading')}</dt>
              <dd className="m-0 mt-1 space-y-1 text-sm text-ink">
                <p className="m-0 font-bold">
                  {t('booking.reviewDateAndTime', {
                    date: formatBookingDateInWords(reviewed.booking.date),
                    time: `${reviewed.booking.time} (${formatVenueTimeZoneShort(branch.timeZone, reviewed.booking.date, reviewed.booking.time)})`,
                    localLabel: t('booking.restaurantLocalTimeLabel'),
                  })}
                </p>
                <p className="m-0">
                  {t('booking.personCount', { count: reviewed.booking.partySize })}
                </p>
                <p className="m-0">
                  <span className="font-semibold">{t('booking.reviewNameLabel')}: </span>
                  <span>
                    {reviewed.booking.firstName} {reviewed.booking.lastName}
                  </span>
                </p>
                <p className="m-0">
                  <span className="font-semibold">{t('booking.reviewPhoneLabel')}: </span>
                  <span>{reviewed.booking.phoneNumber}</span>
                </p>
                <p className="m-0">
                  <span className="font-semibold">{t('booking.reviewNoteLabel')}: </span>
                  <span>{reviewed.booking.note ?? t('booking.reviewNoNote')}</span>
                </p>
                <p className="mt-1.5 mb-0 rounded-xl bg-unknown px-3 py-2 text-xs font-semibold text-unknown-text">
                  {t('booking.keepPageOpenNotice')}
                </p>
              </dd>
            </div>
          ) : null}

          <div className="border-t border-border-subtle pt-1">
            <dt className="text-sm font-bold text-ink-secondary">{t('ask.reviewQuotaLabel')}</dt>
            <dd className="m-0 mt-0.5 flex flex-wrap items-center gap-2">
              <StatusBadge
                label={t('ask.reviewQuotaUse', { dailyLimit })}
                tone="selected"
                icon="info"
              />
            </dd>
            <dd className="m-0 mt-1 text-xs text-ink-secondary">
              {t('ask.reviewQuotaUsedDetail', {
                usedToday,
                dailyLimit,
                usedThisMonth,
                monthlyLimit,
              })}
            </dd>
          </div>
        </dl>
      </div>

      {/* Required disclosures & SPEC section 13 retention wording */}
      <div className="rounded-xl bg-section-band p-3">
        <h3 className="m-0 text-base font-bold text-ink">{t('ask.reviewBeforeCallHeading')}</h3>
        <ul className="m-0 list-disc space-y-1 pl-5 text-sm text-ink">
          <li>{t('ask.reviewAutomatedDisclosure')}</li>
          <li>{t('ask.reviewPrivateByDefault')}</li>
          <li className="font-semibold">{t('warnings.callRetention')}</li>
          {reviewSevereAllergy && (
            <li className="font-semibold">{t('warnings.emergencyMedication')}</li>
          )}
        </ul>
      </div>
      <StickyActions>
        <div className="review-actions flex flex-col items-center gap-2">
          <Button
            variant="primary"
            fullWidth
            disabled={!canCall || startCallMutation.isPending}
            onClick={handleStartCall}
          >
            <PhoneIcon size={20} />
            <span>
              {startCallMutation.isPending ? t('ask.startingCallButton') : t('ask.startCallButton')}
            </span>
          </Button>
          <Button
            variant="ghost"
            disabled={startCallMutation.isPending || hasUnresolvedStart}
            onClick={() => {
              setSubmitError(null)
              dispatch({ type: 'back_to_form' })
            }}
          >
            {t('ask.editQuestionsButton')}
          </Button>
        </div>
      </StickyActions>
    </section>
  )
}
