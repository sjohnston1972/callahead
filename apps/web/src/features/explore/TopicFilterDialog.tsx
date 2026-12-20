import { TOPICS, type Topic } from '@callahead/contract'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { hasSevereAllergyTopic, topicsByGroup } from '../../lib/format'
import { Button, CheckboxRow, Dialog, InfoIcon,TopicIcon } from '../../ui'

interface TopicFilterDialogProps {
  open: boolean
  selectedTopics: readonly Topic[]
  onApply: (topics: Topic[]) => void
  onClose: () => void
}

const GROUPS = topicsByGroup()

export function TopicFilterDialog({
  open,
  selectedTopics,
  onApply,
  onClose,
}: TopicFilterDialogProps) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState<Topic[]>([...selectedTopics])

  useEffect(() => {
    if (open) {
      setDraft([...selectedTopics])
    }
  }, [open, selectedTopics])

  function toggleTopic(topic: Topic, checked: boolean) {
    setDraft((current) => {
      if (checked) {
        return current.includes(topic) ? current : [...current, topic]
      }
      return current.filter((item) => item !== topic)
    })
  }

  const showMedicationWarning = hasSevereAllergyTopic(draft)

  return (
    <Dialog
      open={open}
      title={t('explore.topicsDialogTitle')}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button variant="secondary" onClick={() => setDraft([])} disabled={draft.length === 0}>
            {t('explore.clearFilters')}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              onApply(draft)
              onClose()
            }}
          >
            {t('common.apply')}
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <p className="m-0 rounded-xl bg-surface-subtle px-3.5 py-2.5 text-sm text-ink-secondary">
          {t('explore.topicsHelper')}
        </p>

        {showMedicationWarning ? (
          <div className="flex items-start gap-2.5 rounded-xl border border-unknown-text/30 bg-unknown px-3.5 py-2.5 text-sm font-semibold text-unknown-text">
            <InfoIcon size={18} className="mt-0.5 shrink-0" />
            <p className="m-0">{t('warnings.emergencyMedication')}</p>
          </div>
        ) : null}

        {GROUPS.map(({ group, topics }) => (
          <fieldset key={group} className="m-0 border-0 p-0">
            <legend className="mb-2.5 text-base font-bold text-ink">
              {t(`topicGroups.${group}`)}
            </legend>
            <div className="space-y-2">
              {topics.map((topic) => (
                <CheckboxRow icon={<TopicIcon topic={topic}/>}
                  key={topic}
                  id={`filter-topic-${topic}`}
                  label={TOPICS[topic].label}
                  checked={draft.includes(topic)}
                  onChange={(checked) => toggleTopic(topic, checked)}
                />
              ))}
            </div>
          </fieldset>
        ))}
      </div>
    </Dialog>
  )
}
