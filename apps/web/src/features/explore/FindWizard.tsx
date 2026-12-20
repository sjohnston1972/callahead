import { TOPICS, type Topic } from '@callahead/contract'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { LocationSelection } from '../../app/ExploreStateContext'
import { CUISINE_IDS, type Cuisine } from '../../lib/cuisines'
import { hasSevereAllergyTopic } from '../../lib/format'
import { Button, CheckboxRow, CheckIcon, Dialog, InfoIcon, PinIcon, TopicIcon } from '../../ui'
import { useMyLocation } from './useMyLocation'

export interface FindChoices {
  location: LocationSelection
  cuisine: Cuisine | null
  topics: Topic[]
}

interface FindWizardProps {
  initial: FindChoices
  /** Called once, at the end. Closing the wizard earlier changes nothing. */
  onFinish: (choices: FindChoices) => void
  onClose: () => void
}

const STEPS = ['where', 'food', 'allergies', 'access'] as const
const CITIES = ['Lisbon', 'Porto', 'Madrid', 'Barcelona', 'Paris', 'London']

const ALL_TOPICS = Object.keys(TOPICS) as Topic[]
const ACCESS_TOPICS = ALL_TOPICS.filter((topic) => TOPICS[topic].group === 'access')
const COMMON_ALLERGIES: Topic[] = [
  'peanuts',
  'tree_nuts',
  'gluten_coeliac',
  'milk',
  'egg',
  'fish',
  'shellfish',
  'sesame',
]
const MORE_ALLERGIES = ALL_TOPICS.filter(
  (topic) => !ACCESS_TOPICS.includes(topic) && !COMMON_ALLERGIES.includes(topic),
)
const GRID = 'grid grid-cols-[repeat(auto-fit,minmax(min(8rem,100%),1fr))] gap-2.5'

/** One large button for a question with one answer. Tapping it also moves to the next step. */
function Choice({
  selected,
  onClick,
  wide = false,
  disabled = false,
  children,
}: {
  selected: boolean
  onClick: () => void
  wide?: boolean
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
      className={`flex min-h-14 cursor-pointer items-center justify-center gap-2 rounded-[14px] border-2 px-3 py-2 text-base font-bold disabled:cursor-not-allowed disabled:opacity-55 ${
        selected
          ? 'ca-selected border-selected-text/60 bg-selected text-selected-text'
          : 'border-border-control bg-surface text-ink hover:bg-surface-subtle'
      } ${wide ? 'col-span-full' : ''}`}
    >
      {selected ? <CheckIcon size={18} strokeWidth={3} /> : null}
      {children}
    </button>
  )
}

/** "Find a restaurant": four short questions, answered by tapping. */
export function FindWizard({ initial, onFinish, onClose }: FindWizardProps) {
  const { t } = useTranslation()
  const [step, setStep] = useState(0)
  const [location, setLocation] = useState(initial.location)
  const [cuisine, setCuisine] = useState(initial.cuisine)
  const [topics, setTopics] = useState(initial.topics)
  const [otherCityOpen, setOtherCityOpen] = useState(false)
  const [cityInput, setCityInput] = useState('')
  const [cityError, setCityError] = useState(false)
  // Start open when one of these is already ticked, so that no choice is hidden.
  const [moreOpen, setMoreOpen] = useState(() =>
    initial.topics.some((topic) => MORE_ALLERGIES.includes(topic)),
  )
  const myLocation = useMyLocation(chooseLocation)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const cityInputRef = useRef<HTMLInputElement>(null)
  const shownStepRef = useRef(0)

  // Each new step starts at its question, for screen readers and for the scroll position.
  useEffect(() => {
    if (shownStepRef.current === step) return
    shownStepRef.current = step
    headingRef.current?.focus()
  }, [step])

  useEffect(() => {
    if (otherCityOpen) cityInputRef.current?.focus()
  }, [otherCityOpen])

  const stepName = STEPS[step] ?? 'where'
  const isLast = step === STEPS.length - 1
  const currentCity = location.mode === 'city' ? location.city : null
  // Keep a city that was typed earlier in the list, so that the current choice is always visible.
  const cities = currentCity && !CITIES.includes(currentCity) ? [currentCity, ...CITIES] : CITIES

  function goTo(next: number) {
    myLocation.cancel()
    setStep(next)
  }

  function chooseLocation(next: LocationSelection) {
    setLocation(next)
    setOtherCityOpen(false)
    goTo(1)
  }

  function handleCitySubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const city = cityInput.trim()
    if (!city) {
      setCityError(true)
      return
    }
    chooseLocation({ mode: 'city', city })
  }

  function chooseCuisine(next: Cuisine | null) {
    setCuisine(next)
    goTo(2)
  }

  function topicRows(list: Topic[]) {
    return list.map((topic) => (
      <CheckboxRow
        key={topic}
        id={`find-topic-${topic}`}
        icon={<TopicIcon topic={topic} />}
        label={TOPICS[topic].label}
        checked={topics.includes(topic)}
        onChange={(checked) =>
          setTopics((current) =>
            checked ? [...current, topic] : current.filter((item) => item !== topic),
          )
        }
      />
    ))
  }

  return (
    <Dialog
      open
      tall
      title={t('explore.find.title')}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap items-center gap-3">
          {step > 0 ? (
            <Button variant="secondary" className="min-h-14" onClick={() => goTo(step - 1)}>
              {t('explore.find.back')}
            </Button>
          ) : null}
          <Button
            className="flex-1"
            onClick={() => (isLast ? onFinish({ location, cuisine, topics }) : goTo(step + 1))}
          >
            {isLast ? t('explore.find.show') : t('explore.find.next')}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="space-y-1">
          <div aria-hidden="true" className="mb-3 flex gap-1.5">
            {STEPS.map((name, index) => (
              <span
                key={name}
                className={`h-1.5 flex-1 rounded-full ${index <= step ? 'bg-action' : 'bg-border-subtle'}`}
              />
            ))}
          </div>
          <h3 ref={headingRef} tabIndex={-1} className="m-0 text-lg font-bold text-ink">
            <span className="block text-sm font-semibold text-ink-secondary">
              {t('explore.find.progress', { step: step + 1, total: STEPS.length })}
            </span>{' '}
            {t(`explore.find.${stepName}Question`)}
          </h3>
          {stepName === 'allergies' || stepName === 'access' ? (
            <p className="m-0 text-sm text-ink-secondary">{t('explore.find.tickHint')}</p>
          ) : null}
        </div>

        {stepName === 'where' ? (
          <>
            <div className={GRID}>
              <Choice
                wide
                selected={location.mode === 'coordinates'}
                disabled={myLocation.status === 'locating'}
                onClick={myLocation.locate}
              >
                <PinIcon size={20} />
                {myLocation.status === 'locating' ? t('explore.locating') : t('explore.nearMe')}
              </Choice>
              {cities.map((city) => (
                <Choice
                  key={city}
                  selected={city === currentCity}
                  onClick={() => chooseLocation({ mode: 'city', city })}
                >
                  {city}
                </Choice>
              ))}
            </div>
            <div role="status">
              {myLocation.status === 'denied' || myLocation.status === 'unavailable' ? (
                <p className="m-0 rounded-xl border border-unknown-text/30 bg-unknown px-3.5 py-2.5 text-sm font-medium text-unknown-text">
                  {t(`explore.find.${myLocation.status}`)}
                </p>
              ) : null}
            </div>
            {otherCityOpen ? (
              <form onSubmit={handleCitySubmit} noValidate className="space-y-2">
                <label htmlFor="find-city" className="block text-base font-bold text-ink">
                  {t('explore.cityLabel')}
                </label>
                <div className="flex flex-wrap gap-2">
                  <input
                    ref={cityInputRef}
                    id="find-city"
                    type="text"
                    maxLength={120}
                    autoComplete="address-level2"
                    value={cityInput}
                    onChange={(event) => {
                      setCityInput(event.target.value)
                      setCityError(false)
                    }}
                    aria-invalid={cityError || undefined}
                    aria-describedby={cityError ? 'find-city-error' : undefined}
                    className="min-h-12 min-w-0 flex-[1_1_10rem] rounded-xl border border-border-control bg-surface px-4 text-base text-ink"
                  />
                  <Button type="submit" variant="secondary">
                    {t('explore.find.useCity')}
                  </Button>
                </div>
                {cityError ? (
                  <p
                    id="find-city-error"
                    role="alert"
                    className="m-0 text-sm font-semibold text-destructive"
                  >
                    {t('explore.cityRequired')}
                  </p>
                ) : null}
              </form>
            ) : (
              <Button variant="ghost" fullWidth onClick={() => setOtherCityOpen(true)}>
                {t('explore.find.otherCity')}
              </Button>
            )}
          </>
        ) : null}

        {stepName === 'food' ? (
          <div className={GRID}>
            <Choice wide selected={cuisine === null} onClick={() => chooseCuisine(null)}>
              {t('explore.find.anyFood')}
            </Choice>
            {CUISINE_IDS.map((id) => (
              <Choice key={id} selected={cuisine === id} onClick={() => chooseCuisine(id)}>
                {t(`cuisines.${id}`)}
              </Choice>
            ))}
          </div>
        ) : null}

        {stepName === 'allergies' ? (
          <>
            <div>
              {topicRows(COMMON_ALLERGIES)}
              {moreOpen ? topicRows(MORE_ALLERGIES) : null}
            </div>
            {moreOpen ? null : (
              <Button
                variant="ghost"
                fullWidth
                onClick={() => {
                  setMoreOpen(true)
                  // This button goes away, so give the keyboard a place to continue from.
                  document.getElementById(`find-topic-${COMMON_ALLERGIES.at(-1)}`)?.focus()
                }}
              >
                {t('explore.find.moreAllergies')}
              </Button>
            )}
            {hasSevereAllergyTopic(topics) ? (
              <div className="flex items-start gap-2.5 rounded-xl border border-unknown-text/30 bg-unknown px-3.5 py-2.5 text-sm font-semibold text-unknown-text">
                <InfoIcon size={18} className="mt-0.5 shrink-0" />
                <p className="m-0">{t('warnings.emergencyMedication')}</p>
              </div>
            ) : null}
            <p className="m-0 text-sm text-ink-secondary">{t('explore.topicsHelper')}</p>
          </>
        ) : null}

        {stepName === 'access' ? <div>{topicRows(ACCESS_TOPICS)}</div> : null}
      </div>
    </Dialog>
  )
}
