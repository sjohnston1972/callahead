import {
  PhoneNumberSchema,
  type Language,
  type SessionResponse,
  type StartDemoCallRequest,
  type Topic,
} from '@callahead/contract'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import {
  ApiError,
  queryKeys,
  refreshSession,
  startDemoCall,
  submitDemoCode,
  useSessionQuery,
} from '../../api'
import { isMocksEnabled } from '../../app/env'
import { formatLanguageName, generateClientId } from '../../lib/format'
import { DEMO_BRANCH_ID, MOCK_DEMO_ACCESS_CODE } from '../../mocks/fixtures/lisbon'
import { Button, CheckboxRow, ErrorNotice, InfoIcon, LinkButton, PhoneIcon } from '../../ui'
import { QuestionSelector } from '../ask/QuestionSelector'

const DEMO_SUGGESTED_TOPICS: readonly Topic[] = [
  'peanuts',
  'cross_contact',
  'allergen_menu',
  'step_free_route',
  'accessible_toilet',
]

const COUNTRY_CODES = [
  { dialCode: '+44', label: 'United Kingdom (+44)' },
  { dialCode: '+1', label: 'United States / Canada (+1)' },
  { dialCode: '+351', label: 'Portugal (+351)' },
  { dialCode: '+34', label: 'Spain (+34)' },
  { dialCode: '+33', label: 'France (+33)' },
  { dialCode: '+49', label: 'Germany (+49)' },
  { dialCode: '+353', label: 'Ireland (+353)' },
  { dialCode: '+39', label: 'Italy (+39)' },
  { dialCode: '+31', label: 'Netherlands (+31)' },
  { dialCode: '+61', label: 'Australia (+61)' },
  { dialCode: '+55', label: 'Brazil (+55)' },
] as const

export function buildE164PhoneNumber(countryDialCode: string, localInput: string): string {
  const cleaned = localInput.trim().replace(/[\s().-]+/g, '')
  if (!cleaned) return ''
  if (cleaned.startsWith('+')) {
    return cleaned
  }
  const withoutLeadingZero = cleaned.startsWith('0') ? cleaned.slice(1) : cleaned
  return `${countryDialCode}${withoutLeadingZero}`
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
  const [selectedTopics, setSelectedTopics] = useState<Topic[]>([])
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

  const isDemoSignedIn = Boolean(session?.user?.isDemo)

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
      queryClient.setQueryData(queryKeys.session(), freshSession)
      queryClient.removeQueries({ queryKey: ['calls'] })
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

    const e164 = buildE164PhoneNumber(countryDialCode, localPhone)
    const parsedPhone = PhoneNumberSchema.safeParse(e164)
    if (!parsedPhone.success) {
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
      phoneNumber: parsedPhone.data,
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
  const allDemoSuggestedSelected = DEMO_SUGGESTED_TOPICS.every((topic) =>
    selectedTopics.includes(topic),
  )

  return (
    <div className="mx-auto max-w-[680px] px-5 pt-5 pb-10">
      <h1 tabIndex={-1} className="m-0">
        {t('demo.heading')}
      </h1>
      <p className="mt-2 mb-0 text-base text-ink-secondary">{t('demo.subheading')}</p>

      {/* Plain-English explanation for a judge arriving cold */}
      <section
        aria-labelledby="demo-how-it-works-heading"
        className="ca-card mt-5 space-y-3 rounded-2xl border border-border-subtle bg-surface p-5"
      >
        <h2 id="demo-how-it-works-heading" className="m-0 text-lg font-bold text-ink">
          {t('demo.howItWorksHeading')}
        </h2>
        <p className="m-0 text-base text-ink">{t('demo.howItWorksBody')}</p>
        <p className="m-0 text-sm font-bold text-ink">{t('demo.ideasHeading')}</p>
        <ul className="m-0 list-disc space-y-1.5 pl-5 text-sm text-ink-secondary">
          <li>{t('demo.idea1')}</li>
          <li>{t('demo.idea2')}</li>
          <li>{t('demo.idea3')}</li>
        </ul>
        <p className="m-0 text-xs text-ink-secondary">{t('demo.privacyAndLimitsNote')}</p>
      </section>

      {sessionQuery.isPending ? (
        <p className="mt-5 text-base text-ink-secondary">{t('common.loading')}</p>
      ) : !isDemoSignedIn ? (
        /* Step 1: Demo access code */
        <section
          aria-labelledby="demo-code-heading"
          className="ca-card mt-5 space-y-4 rounded-2xl border border-border-subtle bg-surface p-5"
        >
          <h2 id="demo-code-heading" className="m-0 text-lg font-bold text-ink">
            {t('demo.step1Heading')}
          </h2>
          <p className="m-0 text-sm text-ink-secondary">{t('demo.step1Hint')}</p>

          {isMocksEnabled ? (
            <div className="flex items-start gap-2 rounded-xl border border-unknown-text/35 bg-unknown px-3.5 py-2.5 text-sm font-semibold text-unknown-text">
              <InfoIcon size={18} className="mt-0.5 shrink-0" />
              <p className="m-0">
                {t('demo.mockCodeHint', { code: MOCK_DEMO_ACCESS_CODE })}
              </p>
            </div>
          ) : null}

          {codeError ? <ErrorNotice title={t('demo.codeErrorTitle')} message={codeError} /> : null}

          <form onSubmit={handleSubmitCode} noValidate className="space-y-4">
            <div>
              <label htmlFor="demo-access-code" className="mb-1.5 block text-sm font-bold text-ink">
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
        <form onSubmit={handleStartDemoCall} noValidate className="mt-5 space-y-6">
          <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
            <h2
              ref={formHeadingRef}
              tabIndex={-1}
              className="m-0"
            >
              {t('demo.step2Heading')}
            </h2>
            <p className="mt-1 mb-0 text-sm font-semibold text-ink-secondary">
              {t('demo.branchLabel')}
            </p>
          </div>

          {session?.activeCallId ? (
            <section className="ca-card space-y-3 rounded-2xl border-2 border-unknown-text/45 bg-unknown p-4 text-unknown-text">
              <p className="m-0 text-sm font-bold">{t('ask.reasonActiveCall')}</p>
              <LinkButton to={`/calls/${session.activeCallId}/live`} variant="primary">
                {t('ask.openActiveCall')}
              </LinkButton>
            </section>
          ) : null}

          {callError ? <ErrorNotice title={t('demo.callErrorTitle')} message={callError} /> : null}

          {/* Phone number with country picker */}
          <fieldset className="ca-card m-0 space-y-3 rounded-2xl border border-border-subtle bg-surface p-4">
            <legend className="px-1 text-base font-bold text-ink">
              {t('demo.phoneHeading')}
            </legend>
            <p className="mt-0 mb-1 text-sm text-ink-secondary">{t('demo.phoneHint')}</p>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <label htmlFor="demo-country-code" className="mb-1 block text-sm font-bold text-ink">
                  {t('demo.countryLabel')}
                </label>
                <select
                  id="demo-country-code"
                  value={countryDialCode}
                  onChange={(event) => setCountryDialCode(event.target.value)}
                  className="min-h-12 w-full rounded-xl border border-border-control bg-canvas px-3 py-2 text-base font-semibold text-ink"
                >
                  {COUNTRY_CODES.map((country) => (
                    <option key={country.dialCode} value={country.dialCode}>
                      {country.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="min-w-0">
                <label htmlFor="demo-phone-number" className="mb-1 block text-sm font-bold text-ink">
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
            className="ca-card space-y-4 rounded-2xl border border-border-subtle bg-surface p-4"
          >
            <h2 id="demo-languages-heading" className="m-0 text-lg font-bold text-ink">
              {t('ask.languagesHeading')}
            </h2>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="min-w-0">
                <label htmlFor="demo-answer-lang" className="mb-1 block text-sm font-bold text-ink">
                  {t('demo.answerLangLabel')}
                </label>
                <p id="demo-answer-lang-hint" className="mt-0 mb-1.5 text-xs text-ink-secondary">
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
                <p id="demo-reading-lang-hint" className="mt-0 mb-1.5 text-xs text-ink-secondary">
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

          {/* Quick preset for judges + full shared QuestionSelector */}
          <div className="ca-card flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border-subtle bg-surface p-4">
            <p className="m-0 text-sm text-ink-secondary">{t('demo.suggestedHint')}</p>
            {!allDemoSuggestedSelected ? (
              <Button
                variant="secondary"
                onClick={() => {
                  setFormValidationError(null)
                  setSelectedTopics((prev) => Array.from(new Set([...prev, ...DEMO_SUGGESTED_TOPICS])))
                }}
              >
                {t('demo.selectSuggestedButton')}
              </Button>
            ) : null}
          </div>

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

          {/* Required consent tick box */}
          <div className="ca-card rounded-2xl border border-border-subtle bg-surface p-4">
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
