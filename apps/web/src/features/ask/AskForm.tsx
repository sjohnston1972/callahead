import type { useAskDraft } from './useAskDraft'
import { type Language } from '@callahead/contract'
import { formatLanguageName } from '../../lib/format'
import { Button, StickyActions, LanguageFlag } from '../../ui'
import { getStillUnansweredTopics } from '../restaurant/evidenceHelpers'
import { BookingFields } from '../booking/BookingFields'
import { type BookingFieldErrors } from '../booking/bookingForm'
import { type IntroduceChoice } from './askReducer'
import { QuestionSelector } from './QuestionSelector'

interface Props {
  model: ReturnType<typeof useAskDraft>
  canCall: boolean
  getIntroduceLabel: (choice: IntroduceChoice) => string
  unansweredSuggestions: ReturnType<typeof getStillUnansweredTopics>
  allSuggestedSelected: boolean
  onReview: (event: React.FormEvent) => void
}
export function AskForm({
  model,
  canCall,
  getIntroduceLabel,
  unansweredSuggestions,
  allSuggestedSelected,
  onReview,
}: Props) {
  const {
    t,
    savedNeeds,
    featured,
    changing,
    setChanging,
    topicsTouchedRef,
    spokenLangTouchedRef,
    readingLangTouchedRef,
    draft,
    dispatch,
    validationError,
    setValidationError,
    customQuestionError,
    setCustomQuestionError,
    bookingDraft,
    setBookingDraft,
    bookingErrors,
    setBookingErrors,
    validationRef,
    customQuestionInputRef,
    bookingFieldRefs,
    session,
    branch,
  } = model
  if (!branch || !session) return null
  return (
    <form onSubmit={onReview} noValidate className="mt-4 flex flex-col">
      <div className="flex items-center gap-2 rounded-xl bg-section-band px-2 py-1">
        <LanguageFlag locale={draft.spokenLang} />
        <div className="min-w-0 flex-1 text-sm">
          <strong className="block text-base">
            {t('compact.call', { lang: formatLanguageName(draft.spokenLang).split(' (')[0] })}
          </strong>
          {t('compact.read', { lang: formatLanguageName(draft.readingLang).split(' (')[0] })}
        </div>
        <button
          type="button"
          className="min-h-12 font-bold text-action underline"
          aria-expanded={changing}
          onClick={() => setChanging(!changing)}
        >
          {t('compact.change')}
        </button>
      </div>
      {changing && (
        <section aria-label={t('ask.languagesHeading')}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="min-w-0">
              <label htmlFor="spoken-lang-select" className="block text-sm font-bold text-ink">
                {t('ask.spokenLangLabel')}
              </label>
              <p id="spoken-lang-hint" className="mt-0.5 mb-1.5 text-xs text-ink-secondary">
                {t('ask.spokenLangHint')}
              </p>
              <select
                id="spoken-lang-select"
                aria-describedby="spoken-lang-hint"
                value={draft.spokenLang}
                disabled={!canCall}
                onChange={(e) => {
                  spokenLangTouchedRef.current = true
                  dispatch({ type: 'set_spoken_lang', lang: e.target.value as Language })
                }}
                className="min-h-12 w-full rounded-xl border border-border-control bg-surface px-3 py-2 text-base font-semibold text-ink disabled:opacity-60"
              >
                {session.languages.spoken.map((lang) => (
                  <option key={lang} value={lang}>
                    {formatLanguageName(lang)}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0">
              <label htmlFor="reading-lang-select" className="block text-sm font-bold text-ink">
                {t('ask.readingLangLabel')}
              </label>
              <p id="reading-lang-hint" className="mt-0.5 mb-1.5 text-xs text-ink-secondary">
                {t('ask.readingLangHint')}
              </p>
              <select
                id="reading-lang-select"
                aria-describedby="reading-lang-hint"
                value={draft.readingLang}
                disabled={!canCall}
                onChange={(e) => {
                  readingLangTouchedRef.current = true
                  dispatch({ type: 'set_reading_lang', lang: e.target.value as Language })
                }}
                className="min-h-12 w-full rounded-xl border border-border-control bg-surface px-3 py-2 text-base font-semibold text-ink disabled:opacity-60"
              >
                {session.languages.reading.map((lang) => (
                  <option key={lang} value={lang}>
                    {formatLanguageName(lang)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </section>
      )}
      {!allSuggestedSelected && unansweredSuggestions.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between text-sm">
          <strong>{t('compact.suggested')}</strong>
          <Button
            variant="ghost"
            className="text-sm underline"
            disabled={!canCall}
            onClick={() => {
              topicsTouchedRef.current = true
              setValidationError(null)
              dispatch({
                type: 'add_topics',
                topics: unansweredSuggestions.map((item) => item.topic),
              })
            }}
          >
            {t('ask.suggestedAddAll')}
          </Button>
        </div>
      ) : null}
      {/* Temporary changes notice when user has saved preferences */}
      {savedNeeds.length > 0 ? (
        <div className="ca-card flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border-subtle bg-surface px-4 py-3 text-sm">
          <p className="m-0 text-ink-secondary">{t('ask.savedNeedsTemporaryNote')}</p>
          {!savedNeeds.every((topic) => draft.selectedTopics.includes(topic)) ? (
            <Button
              variant="secondary"
              disabled={!canCall}
              onClick={() => {
                topicsTouchedRef.current = true
                setValidationError(null)
                dispatch({ type: 'add_topics', topics: savedNeeds })
              }}
            >
              {t('ask.addSavedNeedsButton')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {/* All topics from TOPICS grouped in native fieldsets + optional custom question */}
      <QuestionSelector
        featured={[
          ...new Set([
            ...unansweredSuggestions.map((item) => item.topic),
            ...featured,
            // Always on top, ticked or not, so that a row never jumps away when it is used.
            ...savedNeeds,
          ]),
        ]}
        idPrefix="ask"
        selectedTopics={draft.selectedTopics}
        customQuestion={draft.customQuestion}
        customQuestionError={customQuestionError}
        customQuestionInputRef={customQuestionInputRef}
        disabled={!canCall}
        onToggleTopic={(topic) => {
          topicsTouchedRef.current = true
          setValidationError(null)
          dispatch({ type: 'toggle_topic', topic })
        }}
        onCustomQuestionChange={(value) => {
          topicsTouchedRef.current = true
          setValidationError(null)
          setCustomQuestionError(null)
          dispatch({ type: 'set_custom_question', value })
        }}
      />

      <details>
        <summary>
          {t('compact.introduce')}{' '}
          <small className="block font-normal">{getIntroduceLabel(draft.introduceChoice)}</small>
        </summary>
        <fieldset className="ca-card flex flex-col gap-2.5 rounded-2xl border border-border-subtle bg-surface p-4">
          <legend className="px-1 text-lg font-bold text-ink">{t('ask.introduceHeading')}</legend>
          <p className="mt-0 mb-1 text-sm text-ink-secondary">
            {session.calling.bookings === true
              ? t('ask.introduceHintWithBooking')
              : t('ask.introduceHint')}
          </p>

          {(
            [
              { value: 'none', label: t('ask.introduceJustCustomer') },
              { value: 'cannot_phone', label: t('ask.introduceCannotPhone') },
              { value: 'language_barrier', label: t('ask.introduceLanguageBarrier') },
            ] as const
          ).map((option) => {
            const checked = draft.introduceChoice === option.value
            return (
              <label
                key={option.value}
                htmlFor={`introduce-${option.value}`}
                className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2.5 transition-colors ${
                  checked
                    ? 'ca-selected border-selected-text/40 bg-selected text-selected-text'
                    : 'border-border-subtle bg-canvas text-ink hover:bg-surface-subtle'
                } ${!canCall ? 'cursor-not-allowed opacity-60' : ''}`}
              >
                <input
                  id={`introduce-${option.value}`}
                  type="radio"
                  name="introduceAs"
                  value={option.value}
                  checked={checked}
                  disabled={!canCall}
                  onChange={() => dispatch({ type: 'set_introduce', choice: option.value })}
                  className="h-5 w-5 shrink-0 accent-action"
                />
                <span className="text-base font-semibold">{option.label}</span>
              </label>
            )
          })}
        </fieldset>
      </details>

      {/* Optional table booking fields, only shown when BOOKINGS_ENABLED (session.calling.bookings) is true */}
      {session.calling.bookings === true ? (
        <BookingFields
          idPrefix="ask"
          mode="real"
          timeZone={branch.timeZone}
          accountEmail={session.user?.email}
          draft={bookingDraft}
          errors={bookingErrors}
          disabled={!canCall}
          fieldRefs={bookingFieldRefs}
          onChange={(patch) => {
            setValidationError(null)
            setBookingDraft((prev) => ({ ...prev, ...patch }))
          }}
          onClearError={(field) => {
            setBookingErrors((prev) => {
              if (!prev[field]) return prev
              return Object.fromEntries(
                Object.entries(prev).filter(([key]) => key !== field),
              ) as BookingFieldErrors
            })
          }}
        />
      ) : null}

      {/* Inline validation notice */}
      {validationError ? (
        <div
          ref={validationRef}
          tabIndex={-1}
          role="alert"
          className="rounded-2xl border-2 border-destructive bg-surface p-4 text-sm font-bold text-destructive"
        >
          {validationError}
        </div>
      ) : null}

      <StickyActions>
        <Button type="submit" variant="primary" fullWidth disabled={!canCall}>
          {t('ask.reviewButton')}
        </Button>
      </StickyActions>
    </form>
  )
}
