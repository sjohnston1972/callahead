import { TOPICS, type Topic } from '@callahead/contract'
import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { LocationSelection } from '../../app/ExploreStateContext'
import { CUISINE_IDS, type Cuisine } from '../../lib/cuisines'
import { hasSevereAllergyTopic } from '../../lib/format'
import { Button, CheckboxRow, CheckIcon, Dialog, InfoIcon, PinIcon, TopicIcon } from '../../ui'
import { useMyLocation } from './useMyLocation'

export interface FindChoices {
  location: LocationSelection
  cuisine: Cuisine | null
  /** Empty unless the diner typed a restaurant's name. */
  name: string
  topics: Topic[]
}

/** null means: not touched, so keep what is there (saved needs, or the device's own location). */
export type FindResult = Omit<FindChoices, 'topics' | 'location'> & {
  topics: Topic[] | null
  location: LocationSelection | null
}

interface FindWizardProps {
  initial: FindChoices
  /** Called once, at the end. Closing the wizard earlier changes nothing. */
  /** True while waiting for the device's location. */
  locating?: boolean
  onFinish: (result: FindResult) => void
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
  busy = false,
  children,
}: {
  selected: boolean
  onClick: () => void
  wide?: boolean
  /** Still focusable, unlike `disabled`, so that the keyboard does not lose its place. */
  busy?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-disabled={busy || undefined}
      onClick={onClick}
      className={`flex min-h-14 cursor-pointer items-center justify-center gap-2 rounded-[14px] border-2 px-3 py-2 text-base font-bold aria-disabled:cursor-not-allowed aria-disabled:opacity-55 ${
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

function TextField({
  id,
  inputRef,
  label,
  hint,
  value,
  maxLength,
  autoComplete = 'off',
  onChange,
  error,
}: {
  id: string
  inputRef: RefObject<HTMLInputElement | null>
  label: string
  hint?: string
  value: string
  maxLength: number
  autoComplete?: string
  onChange: (value: string) => void
  error: string | null
}) {
  return (
    <div>
      <label htmlFor={id} className="block text-base font-bold text-ink">
        {label}
      </label>
      {hint ? (
        <p id={`${id}-hint`} className="m-0 text-sm text-ink-secondary">
          {hint}
        </p>
      ) : null}
      <input
        ref={inputRef}
        id={id}
        type="text"
        maxLength={maxLength}
        autoComplete={autoComplete}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        className="mt-1.5 min-h-12 w-full scroll-mt-24 rounded-xl border border-border-control bg-surface px-4 text-base text-ink"
      />
      {error ? (
        <p id={`${id}-error`} role="alert" className="m-0 mt-1.5 text-sm font-semibold text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

/** "Find a restaurant": four short questions, answered by tapping, or a name for who knows it. */
export function FindWizard({ initial, locating = false, onFinish, onClose }: FindWizardProps) {
  const { t } = useTranslation()
  const [step, setStep] = useState(0)
  // Until the diner picks a place, follow the device's location, which can arrive while this is open.
  const [chosenLocation, setChosenLocation] = useState<LocationSelection | null>(null)
  // null: still waiting for the device, so no place is shown as chosen yet.
  const location = chosenLocation ?? (locating ? null : initial.location)
  const [cuisine, setCuisine] = useState(initial.cuisine)
  // Until the diner ticks something, follow the saved needs, which can arrive while this is open.
  const [editedTopics, setEditedTopics] = useState<Topic[] | null>(null)
  const topics = editedTopics ?? initial.topics
  const [nameOpen, setNameOpen] = useState(false)
  const [name, setName] = useState(initial.name)
  const [nameError, setNameError] = useState(false)
  const [otherCityOpen, setOtherCityOpen] = useState(false)
  const [cityInput, setCityInput] = useState('')
  const [cityError, setCityError] = useState(false)
  const [moreOpened, setMoreOpened] = useState(false)
  // Also open when one of these is already ticked, so that no choice is hidden.
  const moreOpen = moreOpened || initial.topics.some((topic) => MORE_ALLERGIES.includes(topic))
  const myLocation = useMyLocation(chooseLocation)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const cityInputRef = useRef<HTMLInputElement>(null)
  const nameInputRef = useRef<HTMLInputElement>(null)
  const view = nameOpen ? 'name' : step
  const shownViewRef = useRef<typeof view>(0)

  // Each new step starts at its question, for screen readers and for the scroll position.
  useEffect(() => {
    if (shownViewRef.current === view) return
    shownViewRef.current = view
    if (view === 'name') nameInputRef.current?.focus()
    else headingRef.current?.focus()
  }, [view])

  useEffect(() => {
    if (otherCityOpen) cityInputRef.current?.focus()
  }, [otherCityOpen])

  const stepName = STEPS[step] ?? 'where'
  const isLast = step === STEPS.length - 1
  const currentCity = location?.mode === 'city' ? location.city : null
  // Keep a city that was typed earlier in the list, so that the current choice is always visible.
  const cities = currentCity && !CITIES.includes(currentCity) ? [currentCity, ...CITIES] : CITIES

  function goTo(next: number) {
    myLocation.cancel()
    setStep(next)
  }

  function chooseLocation(next: LocationSelection) {
    setChosenLocation(next)
    closeOtherCity()
    goTo(1)
  }

  function closeOtherCity() {
    setOtherCityOpen(false)
    setCityInput('')
    setCityError(false)
  }

  function openOtherCity() {
    // A late location answer must not interrupt the typing.
    myLocation.cancel()
    setOtherCityOpen(true)
  }

  function handleNext() {
    const typedCity = cityInput.trim()
    if (isLast) onFinish({ location: chosenLocation, cuisine, name: '', topics: editedTopics })
    // A typed city counts, also when the diner taps Next instead of "Use this city".
    else if (otherCityOpen && typedCity) chooseLocation({ mode: 'city', city: typedCity })
    else {
      // Next confirms the place that is shown. A late answer from the device must not replace it.
      if (step === 0) setChosenLocation(location)
      closeOtherCity()
      goTo(step + 1)
    }
  }

  function openName() {
    myLocation.cancel()
    setOtherCityOpen(false)
    setCityInput(currentCity ?? '')
    setCityError(false)
    setNameError(false)
    setNameOpen(true)
  }

  function handleNameSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const wanted = name.trim()
    const city = cityInput.trim()
    // "Near me" needs no city.
    const cityMissing = !city && location?.mode !== 'coordinates'
    setNameError(!wanted)
    setCityError(cityMissing)
    if (!wanted || cityMissing) {
      ;(wanted ? cityInputRef : nameInputRef).current?.focus()
      return
    }
    // No other filters: they could hide the very restaurant the diner asked for.
    onFinish({
      location: city ? { mode: 'city', city } : location,
      cuisine: null,
      name: wanted,
      topics: [],
    })
  }

  function handleCitySubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const city = cityInput.trim()
    if (!city) {
      setCityError(true)
      cityInputRef.current?.focus()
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
          setEditedTopics(checked ? [...topics, topic] : topics.filter((item) => item !== topic))
        }
      />
    ))
  }

  return (
    <Dialog
      open
      title={t('explore.find.title')}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap items-center gap-3">
          {step > 0 || nameOpen ? (
            <Button
              variant="secondary"
              className="min-h-14"
              onClick={() => {
                if (nameOpen) {
                  setNameOpen(false)
                  setCityInput('')
                  setCityError(false)
                } else goTo(step - 1)
              }}
            >
              {t('explore.find.back')}
            </Button>
          ) : null}
          {nameOpen ? (
            <Button key="find-name" className="flex-1" type="submit" form="find-name-form">
              {t('explore.find.findIt')}
            </Button>
          ) : (
            <Button
              key="next"
              className="flex-1"
              onClick={handleNext}
            >
              {isLast ? t('explore.find.show') : t('explore.find.next')}
            </Button>
          )}
        </div>
      }
    >
      {nameOpen ? (
        <form id="find-name-form" onSubmit={handleNameSubmit} noValidate className="space-y-4">
          <h3 className="m-0 text-lg font-bold text-ink">{t('explore.find.nameQuestion')}</h3>
          <TextField
            id="find-name"
            inputRef={nameInputRef}
            label={t('explore.find.nameLabel')}
            value={name}
            maxLength={200}
            onChange={(value) => {
              setName(value)
              setNameError(false)
            }}
            error={nameError ? t('explore.find.nameRequired') : null}
          />
          <TextField
            id="find-name-city"
            inputRef={cityInputRef}
            label={t('explore.cityLabel')}
            hint={location?.mode === 'coordinates' ? t('explore.find.cityOptional') : undefined}
            value={cityInput}
            maxLength={120}
            autoComplete="address-level2"
            onChange={(value) => {
              setCityInput(value)
              setCityError(false)
            }}
            error={cityError ? t('explore.cityRequired') : null}
          />
        </form>
      ) : (
      <div className="space-y-4">
        <div className="space-y-1">
          <div aria-hidden="true" className="mb-3 flex gap-1.5">
            {STEPS.map((name, index) => (
              <span
                key={name}
                className={`h-1.5 flex-1 rounded-full border border-transparent ${index <= step ? 'ca-selected bg-action' : 'bg-border-subtle'}`}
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
                selected={location?.mode === 'coordinates'}
                busy={myLocation.status === 'locating'}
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
              <Button variant="ghost" fullWidth onClick={openOtherCity}>
                {t('explore.find.otherCity')}
              </Button>
            )}
            <Button variant="ghost" fullWidth className="!mt-0 underline" onClick={openName}>
              {t('explore.find.knowName')}
            </Button>
          </>
        ) : null}

        {stepName === 'food' ? (
          <div className={GRID}>
            <Choice wide selected={cuisine === null} onClick={() => chooseCuisine(null)}>
              {t('explore.find.anyFood')}
            </Choice>
            {CUISINE_IDS.map((id) => (
              <Choice
                key={id}
                wide={id === 'informal'}
                selected={cuisine === id}
                onClick={() => chooseCuisine(id)}
              >
                {id === 'informal' ? (
                  <span>
                    {t('cuisines.informal')}
                    <span className="block text-sm font-normal">{t('explore.find.informalHint')}</span>
                  </span>
                ) : (
                  t(`cuisines.${id}`)
                )}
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
                  setMoreOpened(true)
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
      )}
    </Dialog>
  )
}
