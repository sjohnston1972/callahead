import { TOPICS, type Topic } from '@callahead/contract'
import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { hasSevereAllergyTopic, topicsByGroup } from '../../lib/format'
import { CheckboxRow, InfoIcon } from '../../ui'

export const CUSTOM_QUESTION_MAX = 300

export interface QuestionSelectorProps {
  idPrefix: string
  selectedTopics: readonly Topic[]
  customQuestion: string
  customQuestionError?: string | null
  customQuestionInputRef?: RefObject<HTMLTextAreaElement | null>
  disabled?: boolean
  onToggleTopic: (topic: Topic) => void
  onCustomQuestionChange: (value: string) => void
}

/**
 * Shared accessible question selector used by both Ask the restaurant (/restaurants/:id/ask)
 * and Judge demo (/demo), grouping all SPEC section 10 topics in native fieldsets.
 */
export function QuestionSelector({
  idPrefix,
  selectedTopics,
  customQuestion,
  customQuestionError = null,
  customQuestionInputRef,
  disabled = false,
  onToggleTopic,
  onCustomQuestionChange,
}: QuestionSelectorProps) {
  const { t } = useTranslation()
  const groupedTopics = topicsByGroup()
  const severeAllergySelected = hasSevereAllergyTopic(selectedTopics)

  const headingId = `${idPrefix}-questions-heading`
  const customHeadingId = `${idPrefix}-custom-question-heading`
  const customInputId =
    idPrefix === 'ask' ? 'custom-question-input' : `${idPrefix}-custom-question-input`
  const customHintId = `${idPrefix}-custom-question-hint`
  const customCountId = `${idPrefix}-custom-question-count`
  const customErrorId = `${idPrefix}-custom-question-error`

  const customDescribedBy = customQuestionError
    ? `${customErrorId} ${customHintId} ${customCountId}`
    : `${customHintId} ${customCountId}`

  return (
    <div className="space-y-6">
      <section aria-labelledby={headingId} className="space-y-4">
        <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
          <h2 id={headingId} className="m-0">
            {t('ask.questionsHeading')}
          </h2>
        </div>
        <p className="m-0 text-sm text-ink-secondary">{t('ask.questionsHelper')}</p>

        {severeAllergySelected ? (
          <aside
            aria-label={t('warnings.importantNotice')}
            className="ca-card flex items-start gap-3 rounded-2xl border border-unknown-text/35 bg-unknown px-4 py-3 text-unknown-text"
          >
            <InfoIcon size={20} className="mt-0.5 shrink-0" />
            <p className="m-0 text-sm font-semibold">{t('warnings.emergencyMedication')}</p>
          </aside>
        ) : null}

        <div className="flex flex-col gap-5">
          {groupedTopics.map(({ group, topics }) => (
            <fieldset
              key={group}
              className="ca-card flex flex-col gap-2.5 rounded-2xl border border-border-subtle bg-surface p-4"
            >
              <legend className="px-1 text-base font-bold text-ink">
                {t(`topicGroups.${group}`)}
              </legend>
              <div className="space-y-2">
                {topics.map((topic) => (
                  <CheckboxRow
                    key={topic}
                    id={`${idPrefix}-topic-${topic}`}
                    label={TOPICS[topic].label}
                    description={TOPICS[topic].question}
                    checked={selectedTopics.includes(topic)}
                    disabled={disabled}
                    onChange={() => onToggleTopic(topic)}
                  />
                ))}
              </div>
            </fieldset>
          ))}
        </div>
      </section>

      <section
        aria-labelledby={customHeadingId}
        className="ca-card space-y-2 rounded-2xl border border-border-subtle bg-surface p-4"
      >
        <h2 id={customHeadingId} className="m-0 text-lg font-bold text-ink">
          {t('ask.customQuestionHeading')}
        </h2>
        <label htmlFor={customInputId} className="block text-sm font-semibold text-ink">
          {t('ask.customQuestionLabel')}
        </label>
        <textarea
          ref={customQuestionInputRef}
          id={customInputId}
          rows={3}
          maxLength={CUSTOM_QUESTION_MAX}
          disabled={disabled}
          value={customQuestion}
          placeholder={t('ask.customQuestionPlaceholder')}
          aria-invalid={customQuestionError ? 'true' : undefined}
          aria-describedby={customDescribedBy}
          onChange={(e) => onCustomQuestionChange(e.target.value.slice(0, CUSTOM_QUESTION_MAX))}
          className={`w-full rounded-xl border bg-canvas px-3.5 py-2.5 text-base text-ink placeholder:text-ink-secondary disabled:opacity-60 ${
            customQuestionError ? 'border-2 border-destructive' : 'border-border-control'
          }`}
        />
        {customQuestionError ? (
          <p
            id={customErrorId}
            role="alert"
            className="m-0 text-sm font-bold text-destructive"
          >
            {customQuestionError}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-secondary">
          <span id={customHintId}>
            {t('ask.customQuestionHint', { max: CUSTOM_QUESTION_MAX })}
          </span>
          <span id={customCountId} className="font-semibold">
            {t('ask.characterCount', {
              count: customQuestion.length,
              max: CUSTOM_QUESTION_MAX,
            })}
          </span>
        </div>
      </section>
    </div>
  )
}
