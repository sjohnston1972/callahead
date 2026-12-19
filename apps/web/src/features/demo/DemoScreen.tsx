import type {
  Language,
  SessionResponse,
  StartDemoCallRequest,
  Topic,
} from '@callahead/contract'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import {
  ApiError,
  DEMO_BRANCH_ID,
  queryKeys,
  refreshSession,
  startDemoCall,
  submitDemoCode,
  useSessionQuery,
} from '../../api'
import { isMocksEnabled } from '../../app/env'
import {
  buildE164PhoneNumber,
  DEMO_COUNTRIES,
  isValidDemoPhoneNumber,
} from '../../lib/demoPhone'
import { formatLanguageName, generateClientId } from '../../lib/format'
import { Button, CheckboxRow, ErrorNotice, InfoIcon, LinkButton, PhoneIcon } from '../../ui'
import { QuestionSelector } from '../ask/QuestionSelector'

export { buildE164PhoneNumber }

const DEMO_SUGGESTED_TOPICS: readonly Topic[] = [
  'peanuts',
  'cross_contact',
  'allergen_menu',
  'step_free_route',
  'accessible_toilet',
]

function isExactDemoPreset(topics: readonly Topic[]): boolean {
  if (topics.length !== DEMO_SUGGESTED_TOPICS.length) return false
  return DEMO_SUGGESTED_TOPICS.every((topic) => topics.includes(topic))
}

export function DemoScreen() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const sessionQuery = useSessionQuery()
  const session = sessionQuery.data

  // Step 1: access code
  const [accessCode, setAccessCode] = useState('')
  const [codeError, setCodeError] = useState<string | null>(null)

  // Step 2: demo call form (phoneNumber stays strictly in React state, never storage/URL/console)
  const [countryDialCode, setCountryDialCode] = useState<string>('+44')
  const [localPhone, setLocalPhone] = useState('')
  const [answerLang, setAnswerLang] = useState<'en-GB' | 'pt-PT'>('en-GB')
  const [readingLang, setReadingLang] = useState<Language>('en-GB')
  // Pre-tick the five Lisbon demo questions from the start so a judge can begin at once.
  const [selectedTopics, setSelectedTopics] = useState<Topic[]>(() => [...DEMO_SUGGESTED_TOPICS])
  const [customQuestion, setCustomQuestion] = useState('')
  const [consent, setConsent] = useState(false)
  const [formValidationError, setFormValidationError] = useState<string | null>(null)
  const [formValidationFocusCount, setFormValidationFocusCount] = useState(0)
  const [callError, setCallError] = useState<string | null>(null)

  const formHeadingRef = useRef<HTMLHeadingElement>(null)
  const validationRef = useRef<HTMLDivElement>(null)
  const codeInputRef = useRef<HTMLInputElement>(null)
  const isStartingRef = useRef(false)
  const idempotencyRef = useRef<{ fingerprint: string; key: string } | null>(null)
  const previousIsDemoRef = useRef(false)
  const previousDestinationRef = useRef('')

  const isDemoSignedIn = Boolean(session?.user?.isDemo)
  const normalizedPhone = buildE164PhoneNumber(countryDialCode, localPhone)
  const isPhoneValid = isValidDemoPhoneNumber(normalizedPhone)

  // Reset consent immediately whenever the effective destination phone number changes (Finding 6).
  useEffect(() => {
    if (previousDestinationRef.current !== normalizedPhone) {
      previousDestinationRef.current = normalizedPhone
      setConsent(false)
    }
  }, [normalizedPhone])

  useEffect(() => {
    if (isDemoSignedIn && !previousIsDemoRef.current) {
      formHeadingRef.current?.focus()
    }
    previousIsDemoRef.current = isDemoSignedIn
  }, [isDemoSignedIn])

  useEffect(() => {
    if (formValidationError && formValidationFocusCount > 0) {
      validationRef.current?.focus()
    }
  }, [formValidationError, formValidationFocusCount])

  const codeMutation = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async (code: string) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('offline')
      }
      await submitDemoCode({ code })
      const freshSession = await refreshSession()
      return freshSession
    },
    onMutate: () => {
      setCodeError(null)
    },
    onSuccess: (freshSession) => {
      setAccessCode('')
      // AccountTransitionMonitor clears all private queries, filters, drafts, and mutation records
      // as soon as the new demo session scope is stored.
      queryClient.setQueryData(queryKeys.session(), freshSession)
    },
    onError: (error) => {
      if (error instanceof Error && error.message === 'offline') {
        setCodeError(t('demo.offlineError'))
        return
      }
      if (error instanceof ApiError) {
        if (error.code === 'calls_disabled' || error.status === 503) {
          setCodeError(t('demo.callsDisabledError'))
          return
        }
        if (error.code === 'rate_limited') {
          setCodeError(
            error.retryAfterSeconds
              ? t('demo.rateLimitedSeconds', { seconds: error.retryAfterSeconds })
              : t('demo.rateLimitedGeneric'),
          )
          return
        }
        if (error.status === 403 || error.status === 401 || error.code === 'not_allowed') {
          setCodeError(
            error.sessionRefreshed ? t('errors.sessionRefreshedRetry') : t('demo.wrongCodeError'),
          )
          return
        }
      }
      setCodeError(t('demo.codeSubmitError'))
    },
  })

  const demoCallMutation = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async (vars: { payload: StartDemoCallRequest; key: string }) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('offline')
      }
      return startDemoCall(vars.payload, vars.key)
    },
    onMutate: () => {
      setCallError(null)
    },
    onSuccess: (response) => {
      // Clear sensitive phone number from state before navigating away.
      setLocalPhone('')
      setConsent(false)
      queryClient.setQueryData<SessionResponse>(queryKeys.session(), (current) => {
        if (!current) return current
        return { ...current, activeCallId: response.callId }
      })
      void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
      void navigate(`/calls/${response.callId}/live`)
    },
    onError: (error) => {
      if (error instanceof Error && error.message === 'offline') {
        setCallError(t('demo.offlineError'))
        return
      }
      if (error instanceof ApiError) {
        if (error.code === 'calls_disabled' || error.status === 503) {
          setCallError(t('demo.callsDisabledError'))
          return
        }
        if (error.code === 'quota_reached') {
          setCallError(t('demo.limitsReachedError'))
          return
        }
        if (error.code === 'conflict') {
          setCallError(t('ask.reasonActiveCall'))
          void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
          return
        }
        if (error.code === 'invalid_request') {
          setCallError(t('demo.invalidPhoneError'))
          return
        }
        if (error.code === 'rate_limited') {
          setCallError(
            error.retryAfterSeconds
              ? t('demo.rateLimitedSeconds', { seconds: error.retryAfterSeconds })
              : t('demo.rateLimitedGeneric'),
          )
          return
        }
        if (error.status === 401 || error.code === 'sign_in_required') {
          setCallError(t('demo.sessionExpiredError'))
          void refreshSession()
          return
        }
        if (error.status === 403) {
          setCallError(
            error.sessionRefreshed ? t('errors.sessionRefreshedRetry') : t('demo.notAllowedError'),
          )
          return
        }
      }
      setCallError(t('demo.startCallError'))
    },
    onSettled: () => {
      isStartingRef.current = false
    },
  })

  async function handleSubmitCode(event: React.FormEvent) {
    event.preventDefault()
    setCodeError(null)
    const trimmed = accessCode.trim()
    if (!trimmed) {
      setCodeError(t('demo.codeRequiredError'))
      codeInputRef.current?.focus()
      return
    }

    if (!sessionQuery.isSuccess) {
      const refreshed = await sessionQuery.refetch()
      if (!refreshed.isSuccess) {
        setCodeError(t('errors.sessionInitFailed'))
        return
      }
    }

    codeMutation.mutate(trimmed)
  }

  function handleStartDemoCall(event: React.FormEvent) {
    event.preventDefault()
    if (isStartingRef.current || demoCallMutation.isPending) return
    setFormValidationError(null)
    setCallError(null)

    if (!isPhoneValid) {
      setFormValidationError(t('demo.invalidPhoneError'))
      setFormValidationFocusCount((c) => c + 1)
      return
    }

    const trimmedCustom = customQuestion.trim()
    if (selectedTopics.length === 0 && trimmedCustom.length === 0) {
      setFormValidationError(t('ask.validationNoQuestion'))
      setFormValidationFocusCount((c) => c + 1)
      return
    }

    if (!consent) {
      setFormValidationError(t('demo.consentRequiredError'))
      setFormValidationFocusCount((c) => c + 1)
      return
    }

    const payload: StartDemoCallRequest = {
      branchId: DEMO_BRANCH_ID,
      phoneNumber: normalizedPhone,
      answerLang,
      readingLang,
      questionIds: [...selectedTopics],
      ...(trimmedCustom ? { customQuestion: trimmedCustom } : {}),
      consent: true,
    }

    const fingerprint = JSON.stringify({
      ...payload,
      questionIds: [...payload.questionIds].sort(),
    })
    if (!idempotencyRef.current || idempotencyRef.current.fingerprint !== fingerprint) {
      idempotencyRef.current = { fingerprint, key: generateClientId('demo') }
    }

    isStartingRef.current = true
    demoCallMutation.mutate({ payload, key: idempotencyRef.current.key })
  }

  const readingLanguages: readonly Language[] = session?.languages.reading ?? [
    'en-GB',
    'pt-PT',
    'es-ES',
    'fr-FR',
  ]
  const showResetPresetBox = !isExactDemoPreset(selectedTopics)

  return (
    <div className="mx-auto max-w-[680px] px-5 pt-5 pb-10">
      <h1 tabIndex={-1} className="m-0">
        {t('demo.heading')}
      </h1>
      <p className="mt-2 mb-0 text-base text-ink-secondary">{t('demo.subheading')}</p>

      {/* Plain-English explanation for a judge arriving cold */}
      <section
        aria-labelledby="demo-how-it-works-heading"
        className="ca-card mt-6 flex flex-col gap-3 rounded-2xl border border-border-subtle bg-surface p-5"
      >
        <h2 id="demo-how-it-works-heading" className="m-0 text-lg font-bold text-ink">
          {t('demo.howItWorksHeading')}
        </h2>
        <p className="m-0 text-base text-ink">{t('demo.howItWorksBody')}</p>

        <div className="mt-1 space-y-2">
          <p className="m-0 text-sm font-bold text-ink">{t('demo.ideasHeading')}</p>
          <ul className="m-0 list-disc space-y-2 pl-5 text-sm text-ink-secondary">
            <li>{t('demo.idea1')}</li>
            <li>{t('demo.idea2')}</li>
            <li>{t('demo.idea3')}</li>
          </ul>
        </div>

        <p className="m-0 border-t border-border-subtle pt-3 text-xs leading-relaxed text-ink-secondary">
          {t('demo.privacyAndLimitsNote')}
        </p>
      </section>

      {sessionQuery.isPending ? (
        <p className="mt-6 text-base text-ink-secondary">{t('common.loading')}</p>
      ) : !isDemoSignedIn ? (
        /* Step 1: Demo access code */
        <section
          aria-labelledby="demo-code-heading"
          className="ca-card mt-6 flex flex-col gap-4 rounded-2xl border border-border-subtle bg-surface p-5"
        >
          <h2 id="demo-code-heading" className="m-0 text-lg font-bold text-ink">
            {t('demo.step1Heading')}
          </h2>
          <p className="m-0 text-sm text-ink-secondary">{t('demo.step1Hint')}</p>

          {isMocksEnabled ? (
            <div className="flex items-start gap-2 rounded-xl border border-unknown-text/35 bg-unknown px-3.5 py-2.5 text-sm font-semibold text-unknown-text">
              <InfoIcon size={18} className="mt-0.5 shrink-0" />
              <p className="m-0">{t('demo.mockCodeHint')}</p>
            </div>
          ) : null}

          {codeError ? <ErrorNotice title={t('demo.codeErrorTitle')} message={codeError} /> : null}

          <form onSubmit={handleSubmitCode} noValidate className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <label htmlFor="demo-access-code" className="block text-sm font-bold text-ink">
                {t('demo.codeLabel')}
              </label>
              <input
                ref={codeInputRef}
                id="demo-access-code"
                type="text"
                autoComplete="off"
                value={accessCode}
                onChange={(event) => {
                  setAccessCode(event.target.value)
                  if (codeError) setCodeError(null)
                }}
                placeholder={t('demo.codePlaceholder')}
                className="min-h-12 w-full rounded-xl border border-border-control bg-canvas px-4 py-2.5 text-base text-ink placeholder:text-ink-secondary"
              />
            </div>

            <Button
              type="submit"
              variant="primary"
              fullWidth
              disabled={codeMutation.isPending}
            >
              {codeMutation.isPending ? t('demo.checkingCodeButton') : t('demo.continueButton')}
            </Button>
          </form>
        </section>
      ) : (
        /* Step 2: Demo call form */
        <form onSubmit={handleStartDemoCall} noValidate className="mt-6 flex flex-col gap-6">
          <div className="ca-band rounded-xl bg-section-band px-4 py-3">
            <h2 ref={formHeadingRef} tabIndex={-1} className="m-0">
              {t('demo.step2Heading')}
            </h2>
            <p className="mt-1 mb-0 text-sm font-semibold text-ink-secondary">
              {t('demo.branchLabel')}
            </p>
          </div>

          {session?.activeCallId ? (
            <section className="ca-card flex flex-col gap-3 rounded-2xl border-2 border-unknown-text/45 bg-unknown p-4 text-unknown-text">
              <p className="m-0 text-sm font-bold">{t('ask.reasonActiveCall')}</p>
              <div>
                <LinkButton to={`/calls/${session.activeCallId}/live`} variant="primary">
                  {t('ask.openActiveCall')}
                </LinkButton>
              </div>
            </section>
          ) : null}

          {callError ? <ErrorNotice title={t('demo.callErrorTitle')} message={callError} /> : null}

          {/* Phone number with country picker */}
          <fieldset className="ca-card flex flex-col gap-3 rounded-2xl border border-border-subtle bg-surface p-4">
            <legend className="px-1 text-base font-bold text-ink">
              {t('demo.phoneHeading')}
            </legend>
            <p className="m-0 text-sm text-ink-secondary">{t('demo.phoneHint')}</p>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="min-w-0">
                <label htmlFor="demo-country-code" className="mb-1.5 block text-sm font-bold text-ink">
                  {t('demo.countryLabel')}
                </label>
                <select
                  id="demo-country-code"
                  value={countryDialCode}
                  onChange={(event) => {
                    setCountryDialCode(event.target.value)
                    setConsent(false)
                    if (formValidationError) setFormValidationError(null)
                  }}
                  className="min-h-12 w-full rounded-xl border border-border-control bg-canvas px-3 py-2 text-base font-semibold text-ink"
                >
                  {DEMO_COUNTRIES.map((country) => (
                    <option key={country.key} value={country.dialCode}>
                      {country.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="min-w-0">
                <label htmlFor="demo-phone-number" className="mb-1.5 block text-sm font-bold text-ink">
                  {t('demo.phoneNumberLabel')}
                </label>
                <input
                  id="demo-phone-number"
                  type="tel"
                  inputMode="tel"
                  autoComplete="off"
                  value={localPhone}
                  onChange={(event) => {
                    setLocalPhone(event.target.value)
                    setConsent(false)
                    if (formValidationError) setFormValidationError(null)
                  }}
                  placeholder={t('demo.phonePlaceholder')}
                  className="min-h-12 w-full rounded-xl border border-border-control bg-canvas px-3.5 py-2 text-base text-ink placeholder:text-ink-secondary"
                />
              </div>
            </div>
          </fieldset>

          {/* Languages */}
          <section
            aria-labelledby="demo-languages-heading"
            className="ca-card flex flex-col gap-4 rounded-2xl border border-border-subtle bg-surface p-4"
          >
            <h2 id="demo-languages-heading" className="m-0 text-lg font-bold text-ink">
              {t('ask.languagesHeading')}
            </h2>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="min-w-0">
                <label htmlFor="demo-answer-lang" className="mb-1 block text-sm font-bold text-ink">
                  {t('demo.answerLangLabel')}
                </label>
                <p id="demo-answer-lang-hint" className="mt-0 mb-2 text-xs text-ink-secondary">
                  {t('demo.answerLangHint')}
                </p>
                <select
                  id="demo-answer-lang"
                  aria-describedby="demo-answer-lang-hint"
                  value={answerLang}
                  onChange={(event) => setAnswerLang(event.target.value as 'en-GB' | 'pt-PT')}
                  className="min-h-12 w-full rounded-xl border border-border-control bg-canvas px-3 py-2 text-base font-semibold text-ink"
                >
                  <option value="en-GB">{formatLanguageName('en-GB')}</option>
                  <option value="pt-PT">{formatLanguageName('pt-PT')}</option>
                </select>
              </div>

              <div className="min-w-0">
                <label htmlFor="demo-reading-lang" className="mb-1 block text-sm font-bold text-ink">
                  {t('ask.readingLangLabel')}
                </label>
                <p id="demo-reading-lang-hint" className="mt-0 mb-2 text-xs text-ink-secondary">
                  {t('ask.readingLangHint')}
                </p>
                <select
                  id="demo-reading-lang"
                  aria-describedby="demo-reading-lang-hint"
                  value={readingLang}
                  onChange={(event) => setReadingLang(event.target.value as Language)}
                  className="min-h-12 w-full rounded-xl border border-border-control bg-canvas px-3 py-2 text-base font-semibold text-ink"
                >
                  {readingLanguages.map((lang) => (
                    <option key={lang} value={lang}>
                      {formatLanguageName(lang)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </section>

          {/* Reset box shown ONLY after the judge changes away from the five default Lisbon questions */}
          {showResetPresetBox ? (
            <div className="ca-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border-subtle bg-surface p-4">
              <p className="m-0 text-sm text-ink-secondary">{t('demo.suggestedHint')}</p>
              <Button
                variant="secondary"
                onClick={() => {
                  setFormValidationError(null)
                  setSelectedTopics([...DEMO_SUGGESTED_TOPICS])
                }}
              >
                {t('demo.selectSuggestedButton')}
              </Button>
            </div>
          ) : null}

          <QuestionSelector
            idPrefix="demo"
            selectedTopics={selectedTopics}
            customQuestion={customQuestion}
            disabled={demoCallMutation.isPending}
            onToggleTopic={(topic) => {
              setFormValidationError(null)
              setSelectedTopics((prev) =>
                prev.includes(topic) ? prev.filter((item) => item !== topic) : [...prev, topic],
              )
            }}
            onCustomQuestionChange={(value) => {
              setFormValidationError(null)
              setCustomQuestion(value)
            }}
          />

          {/* Mandatory SPEC section 13 retention disclosure + consent with normalised destination */}
          <div className="ca-card flex flex-col gap-3 rounded-2xl border border-border-subtle bg-surface p-4">
            <div className="flex items-start gap-2.5 rounded-xl border border-unknown-text/35 bg-unknown px-3.5 py-3 text-sm font-semibold text-unknown-text">
              <InfoIcon size={18} className="mt-0.5 shrink-0" />
              <p className="m-0">{t('warnings.callRetention')}</p>
            </div>

            {normalizedPhone ? (
              <p
                data-testid="demo-normalised-phone"
                className="m-0 text-sm font-semibold text-ink"
              >
                {t('demo.destinationPreview', { phone: normalizedPhone })}
              </p>
            ) : null}

            <CheckboxRow
              id="demo-consent"
              label={t('demo.consentLabel')}
              checked={consent}
              disabled={demoCallMutation.isPending}
              onChange={(checked) => {
                setConsent(checked)
                if (checked) setFormValidationError(null)
              }}
            />
          </div>

          {formValidationError ? (
            <div
              ref={validationRef}
              tabIndex={-1}
              role="alert"
              className="rounded-2xl border-2 border-destructive bg-surface p-4 text-sm font-bold text-destructive"
            >
              {formValidationError}
            </div>
          ) : null}

          <div className="pt-1 pb-[env(safe-area-inset-bottom)]">
            <Button
              type="submit"
              variant="primary"
              fullWidth
              disabled={demoCallMutation.isPending || Boolean(session?.activeCallId)}
            >
              <PhoneIcon size={20} />
              <span>
                {demoCallMutation.isPending
                  ? t('demo.startingCallButton')
                  : t('demo.startCallButton')}
              </span>
            </Button>
          </div>
        </form>
      )}
    </div>
  )
}

export default DemoScreen
