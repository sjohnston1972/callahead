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
  bumpAuthEpoch,
  getAuthEpoch,
  getCsrfToken,
  getSession,
  getSessionScope,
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
  DEMO_PHONE_IN_NUMBERS,
  isValidDemoPhoneNumber,
} from '../../lib/demoPhone'
import { formatWait, formatLanguageName, generateClientId } from '../../lib/format'
import { Button, CheckboxRow, ErrorNotice, InfoIcon, LinkButton, PhoneIcon } from '../../ui'
import { QuestionSelector } from '../ask/QuestionSelector'
import { BookingFields, type BookingFieldRefs } from '../booking/BookingFields'
import {
  createInitialBookingDraft,
  generateDefaultBookingNote,
  resolveBookingDateTimeErrorField,
  validateDemoBookingDraft,
  type BookingFieldErrors,
  type BookingFieldKey,
  type BookingFormDraft,
} from '../booking/bookingForm'

export { buildE164PhoneNumber }

const DEMO_TIME_ZONE = 'Europe/Lisbon'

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

/**
 * Outer wrapper keyed by authenticated identity scope so switching accounts
 * (guest, a different demo session, or a normal user) resets phone number,
 * consent, custom question, and idempotency state from scratch, while an
 * ordinary CSRF refresh for the same identity preserves form state.
 */
export function DemoScreen() {
  const { t } = useTranslation()
  const sessionQuery = useSessionQuery()
  const { refetch: refetchSession } = sessionQuery

  // Re-check /session on opening /demo only when the cached session has an active call that may be over.
  const hadCachedActiveCallRef = useRef(Boolean(sessionQuery.data?.activeCallId))
  useEffect(() => {
    if (hadCachedActiveCallRef.current) {
      void refetchSession()
    }
  }, [refetchSession])

  const sessionScope = getSessionScope(sessionQuery.data)
  const previousScopeRef = useRef<string | null>(null)
  const focusStep2OnMount =
    previousScopeRef.current !== null &&
    previousScopeRef.current !== sessionScope &&
    Boolean(sessionQuery.data?.user?.isDemo)

  useEffect(() => {
    if (!sessionQuery.isPending) {
      previousScopeRef.current = sessionScope
    }
  }, [sessionQuery.isPending, sessionScope])

  if (sessionQuery.isPending) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pb-10">
        <h1 tabIndex={-1} data-route-loading="true" className="m-0">
          {t('demo.heading')}
        </h1>
        <p className="mt-2 mb-0 text-base text-ink-secondary">{t('demo.subheading')}</p>
        <p className="mt-6 text-base text-ink-secondary">{t('common.loading')}</p>
      </div>
    )
  }

  return (
    <DemoScreenContent
      key={sessionScope}
      session={sessionQuery.data}
      isSessionSuccess={sessionQuery.isSuccess}
      isSessionError={sessionQuery.isError}
      onRetrySession={refetchSession}
      focusStep2OnMount={focusStep2OnMount}
    />
  )
}

type DemoFocusTarget = 'phone' | 'customQuestion' | 'validation' | BookingFieldKey

function DemoScreenContent({
  session,
  isSessionSuccess,
  isSessionError,
  onRetrySession,
  focusStep2OnMount,
}: {
  session: SessionResponse | undefined
  isSessionSuccess: boolean
  isSessionError: boolean
  onRetrySession: () => Promise<unknown>
  focusStep2OnMount: boolean
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  // Step 1: access code
  const [accessCode, setAccessCode] = useState('')
  const [codeError, setCodeError] = useState<string | null>(null)

  // Step 2: demo call form (phoneNumber stays strictly in React state, never storage/URL/console)
  const [countryDialCode, setCountryDialCode] = useState<string>('+44')
  const [localPhone, setLocalPhone] = useState('')
  const [phoneError, setPhoneError] = useState<string | null>(null)
  const [phoneErrorLive, setPhoneErrorLive] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [answerLang, setAnswerLang] = useState<'en-GB' | 'pt-PT'>('en-GB')
  const [readingLang, setReadingLang] = useState<Language>('en-GB')
  // Pre-tick the five Lisbon demo questions from the start so a judge can begin at once.
  const [selectedTopics, setSelectedTopics] = useState<Topic[]>(() => [...DEMO_SUGGESTED_TOPICS])
  const [customQuestion, setCustomQuestion] = useState('')
  const [customQuestionError, setCustomQuestionError] = useState<string | null>(null)
  const [bookingDraft, setBookingDraft] = useState<BookingFormDraft>(() =>
    createInitialBookingDraft(DEMO_TIME_ZONE, DEMO_SUGGESTED_TOPICS),
  )
  const [bookingErrors, setBookingErrors] = useState<BookingFieldErrors>({})
  const [consent, setConsent] = useState(false)
  const [formValidationError, setFormValidationError] = useState<string | null>(null)
  const [pendingFocus, setPendingFocus] = useState<DemoFocusTarget | null>(null)
  const [callError, setCallError] = useState<string | null>(null)

  const formHeadingRef = useRef<HTMLHeadingElement>(null)
  const phoneInHeadingRef = useRef<HTMLHeadingElement>(null)
  const validationRef = useRef<HTMLDivElement>(null)
  const codeInputRef = useRef<HTMLInputElement>(null)
  const phoneInputRef = useRef<HTMLInputElement>(null)
  const customQuestionInputRef = useRef<HTMLTextAreaElement>(null)
  const bookingDateRef = useRef<HTMLInputElement>(null)
  const bookingTimeRef = useRef<HTMLInputElement>(null)
  const bookingPartySizeRef = useRef<HTMLSelectElement>(null)
  const bookingNoteRef = useRef<HTMLTextAreaElement>(null)
  const bookingFieldRefs: BookingFieldRefs = {
    date: bookingDateRef,
    time: bookingTimeRef,
    partySize: bookingPartySizeRef,
    note: bookingNoteRef,
  }
  const isStartingRef = useRef(false)
  const idempotencyRef = useRef<{ fingerprint: string; key: string } | null>(null)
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
    if (focusStep2OnMount && isDemoSignedIn) {
      formHeadingRef.current?.focus()
    }
  }, [focusStep2OnMount, isDemoSignedIn])

  // Keep auto-generated neutral restaurant note synced with chosen topics until the judge edits it.
  useEffect(() => {
    setBookingDraft((prev) => {
      if (prev.noteEdited) return prev
      const nextNote = generateDefaultBookingNote(selectedTopics)
      return prev.note === nextNote ? prev : { ...prev, note: nextNote }
    })
  }, [selectedTopics])

  const codeMutation = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async (vars: { code: string; startedEpoch: number }) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('offline')
      }
      await submitDemoCode({ code: vars.code })
      if (getAuthEpoch() !== vars.startedEpoch) return null
      // Like signing out: an older answer about the guest is thrown away and asked again.
      vars.startedEpoch = bumpAuthEpoch()
      const freshSession = await refreshSession()
      return freshSession
    },
    onMutate: () => {
      setCodeError(null)
    },
    onSuccess: (freshSession, vars) => {
      if (!freshSession || getAuthEpoch() !== vars.startedEpoch) return
      setAccessCode('')
      // AccountTransitionMonitor clears all private queries, filters, drafts, and mutation records
      // as soon as the new demo session scope is stored.
      queryClient.setQueryData(queryKeys.session(), freshSession)
    },
    onError: (error, vars) => {
      if (getAuthEpoch() !== vars.startedEpoch) return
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
              ? t('demo.rateLimitedSeconds', { wait: formatWait(error.retryAfterSeconds) })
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
    mutationFn: async (vars: {
      payload: StartDemoCallRequest
      key: string
      startedEpoch: number
    }) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('offline')
      }
      return startDemoCall(vars.payload, vars.key)
    },
    onMutate: () => {
      setCallError(null)
      setPhoneError(null)
      setPhoneErrorLive(false)
      setCustomQuestionError(null)
      setPendingFocus(null)
    },
    onSuccess: (response, vars) => {
      // Never mutate session, cache, or navigate if the user signed out or switched accounts in flight.
      if (getAuthEpoch() !== vars.startedEpoch) return
      // Clear sensitive phone number and booking details from state before navigating away.
      setLocalPhone('')
      setConsent(false)
      setBookingDraft(createInitialBookingDraft(DEMO_TIME_ZONE, DEMO_SUGGESTED_TOPICS))
      queryClient.setQueryData<SessionResponse>(queryKeys.session(), (current) => {
        if (!current) return current
        return { ...current, activeCallId: response.callId }
      })
      void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
      void navigate(`/calls/${response.callId}/live`)
    },
    onError: (error, vars) => {
      if (getAuthEpoch() !== vars.startedEpoch) return
      if (error instanceof Error && error.message === 'offline') {
        setCallError(t('demo.offlineError'))
        return
      }
      if (error instanceof ApiError) {
        if (error.code === 'calls_disabled' || error.status === 503) {
          setCallError(t('demo.callsDisabledError'))
          return
        }
        if (error.code === 'quota_reached' || error.code === 'daily_cap_reached') {
          setCallError(t('demo.limitsReachedError'))
          return
        }
        if (error.code === 'restaurant_limit') {
          setCallError(t('ask.startRestaurantLimit'))
          return
        }
        if (error.code === 'conflict') {
          void getSession()
            .then((freshSession) => {
              if (getAuthEpoch() !== vars.startedEpoch) return
              queryClient.setQueryData(queryKeys.session(), freshSession)
              if (freshSession.activeCallId) {
                setCallError(null)
              } else {
                setCallError(t('ask.startRestaurantBusy'))
              }
            })
            .catch(() => {
              if (getAuthEpoch() !== vars.startedEpoch) return
              setCallError(t('ask.reasonActiveCall'))
              void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
            })
          return
        }
        if (error.code === 'invalid_request') {
          if (vars.payload.booking && /note/i.test(error.message)) {
            setBookingErrors({ note: error.message })
            setPendingFocus('note')
            return
          }
          if (vars.payload.booking && /date|time|past|soon|later|90/i.test(error.message)) {
            const targetField: BookingFieldKey = resolveBookingDateTimeErrorField(
              vars.payload.booking,
              DEMO_TIME_ZONE,
              error.message,
            )
            setBookingErrors({ [targetField]: error.message })
            setPendingFocus(targetField)
            return
          }
          const isExplicitPhoneError =
            /\b(phone|number|country|e\.?164|dial)\b/i.test(error.message) &&
            !/question/i.test(error.message)
          if (isExplicitPhoneError) {
            setPhoneErrorLive(false)
            setPhoneError(t('demo.invalidPhoneError'))
            setPendingFocus('phone')
            return
          }
          const isQuestionRejection =
            Boolean(vars.payload.customQuestion) && /question|contact|name/i.test(error.message)
          if (isQuestionRejection) {
            setCustomQuestionError(error.message)
            setPendingFocus('customQuestion')
            return
          }
          setPhoneErrorLive(false)
          setPhoneError(t('demo.invalidPhoneError'))
          setPendingFocus('phone')
          return
        }
        if (error.code === 'do_not_call') {
          setPhoneErrorLive(false)
          setPhoneError(t('demo.doNotCallError'))
          setPendingFocus('phone')
          return
        }
        if (error.code === 'rate_limited') {
          setCallError(
            error.retryAfterSeconds
              ? t('demo.rateLimitedSeconds', { wait: formatWait(error.retryAfterSeconds) })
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

  // Consume any queued focus request once the mutation settles, so focus moves once
  // and a previously corrected field can never steal focus back.
  useEffect(() => {
    if (!pendingFocus || demoCallMutation.isPending) return
    const target =
      pendingFocus === 'phone'
        ? phoneInputRef.current
        : pendingFocus === 'customQuestion'
          ? customQuestionInputRef.current
          : pendingFocus === 'validation'
            ? validationRef.current
            : pendingFocus === 'date'
              ? bookingDateRef.current
              : pendingFocus === 'time'
                ? bookingTimeRef.current
                : pendingFocus === 'partySize'
                  ? bookingPartySizeRef.current
                  : bookingNoteRef.current
    setPendingFocus(null)
    if (pendingFocus === 'phone' && target && document.activeElement === target) {
      setPhoneErrorLive(true)
      return
    }
    target?.focus()
  }, [pendingFocus, demoCallMutation.isPending])

  async function handleSubmitCode(event: React.FormEvent) {
    event.preventDefault()
    setCodeError(null)
    const trimmed = accessCode.trim()
    if (!trimmed) {
      setCodeError(t('demo.codeRequiredError'))
      codeInputRef.current?.focus()
      return
    }

    if (!isSessionSuccess || !getCsrfToken()) {
      try {
        const fresh = await refreshSession()
        queryClient.setQueryData(queryKeys.session(), fresh)
      } catch {
        setCodeError(t('errors.sessionInitFailed'))
        return
      }
    }

    codeMutation.mutate({ code: trimmed, startedEpoch: getAuthEpoch() })
  }

  function handleStartDemoCall(event: React.FormEvent) {
    event.preventDefault()
    if (isStartingRef.current || demoCallMutation.isPending) return
    setAttempt((n) => n + 1)
    setFormValidationError(null)
    setPhoneError(null)
    setPhoneErrorLive(false)
    setCustomQuestionError(null)
    setBookingErrors({})
    setPendingFocus(null)
    setCallError(null)

    if (!isPhoneValid) {
      setPhoneError(t('demo.invalidPhoneError'))
      if (document.activeElement === phoneInputRef.current) {
        setPhoneErrorLive(true)
      } else {
        setPhoneErrorLive(false)
        setPendingFocus('phone')
      }
      return
    }

    const trimmedCustom = customQuestion.trim()
    if (selectedTopics.length === 0 && trimmedCustom.length === 0) {
      setFormValidationError(t('ask.validationNoQuestion'))
      setPendingFocus('validation')
      return
    }

    let validatedBooking: StartDemoCallRequest['booking']
    if (session?.calling.bookings === true && bookingDraft.enabled) {
      const check = validateDemoBookingDraft(bookingDraft, DEMO_TIME_ZONE, {
        invalidDate: t('booking.validation.invalidDate'),
        invalidTime: t('booking.validation.invalidTime'),
        nonExistentTime: t('booking.validation.nonExistentTime'),
        inPast: t('booking.validation.inPast'),
        tooFar: t('booking.validation.tooFar'),
        invalidPartySize: t('booking.validation.invalidPartySize'),
        invalidFirstName: t('booking.validation.invalidFirstName'),
        invalidLastName: t('booking.validation.invalidLastName'),
        invalidPhone: t('booking.validation.invalidPhone'),
        noteTooLong: t('booking.validation.noteTooLong'),
      })
      if (!check.ok) {
        setBookingErrors(check.errors)
        const firstField = (Object.keys(check.errors)[0] ?? 'date') as BookingFieldKey
        setPendingFocus(firstField)
        return
      }
      validatedBooking = check.booking
    }

    if (!consent) {
      setFormValidationError(t('demo.consentRequiredError'))
      setPendingFocus('validation')
      return
    }

    const payload: StartDemoCallRequest = {
      branchId: DEMO_BRANCH_ID,
      phoneNumber: normalizedPhone,
      answerLang,
      readingLang,
      questionIds: [...selectedTopics],
      ...(trimmedCustom ? { customQuestion: trimmedCustom } : {}),
      ...(validatedBooking ? { booking: validatedBooking } : {}),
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
    demoCallMutation.mutate({
      payload,
      key: idempotencyRef.current.key,
      startedEpoch: getAuthEpoch(),
    })
  }

  const readingLanguages: readonly Language[] = session?.languages.reading ?? [
    'en-GB',
    'pt-PT',
    'es-ES',
    'fr-FR',
  ]
  const showResetPresetBox = !isExactDemoPreset(selectedTopics)

  return (
    <div className="mx-auto max-w-[680px] px-5 pb-10">
      <h1 tabIndex={-1} className="m-0">
        {t('demo.heading')}
      </h1>
      <p className="mt-2 mb-0 text-base text-ink-secondary">{t('demo.subheading')}</p>

      {/* Plain-English explanation for a judge arriving cold */}
      <section
        aria-labelledby="demo-how-it-works-heading"
        className="ca-card mt-3 flex flex-col gap-2 rounded-2xl border border-border-subtle bg-surface p-5"
      >
        <h2 id="demo-how-it-works-heading" className="m-0 text-lg font-bold text-ink">
          {t('demo.howItWorksHeading')}
        </h2>
        <p className="m-0 text-base text-ink">{t('demo.howItWorksBody')}</p>

        <details>
          <summary>{t('demo.ideasHeading')}</summary>
          <ul className="m-0 list-disc space-y-1 pb-1 pl-5 text-sm text-ink-secondary">
            <li>{t('demo.idea1')}</li>
            <li>{t('demo.idea2')}</li>
            <li>{t('demo.idea3')}</li>
          </ul>
        </details>

        <p className="m-0 border-t border-border-subtle pt-2 text-xs leading-relaxed text-ink-secondary">
          {t('demo.privacyAndLimitsNote')}
        </p>
      </section>

      {/* Phone-in demo: judges can ring our UK or US number directly */}
      <section
        aria-labelledby="demo-phone-in-heading"
        className="ca-card mt-3 flex flex-col gap-2 rounded-2xl border border-border-subtle bg-surface p-5"
      >
        <h2
          id="demo-phone-in-heading"
          ref={phoneInHeadingRef}
          tabIndex={-1}
          className="m-0 text-lg font-bold text-ink"
        >
          {t('demo.phoneInHeading')}
        </h2>
        <ul className="m-0 flex list-none flex-wrap gap-x-5 gap-y-1 p-0">
          {DEMO_PHONE_IN_NUMBERS.map((item) => (
            <li key={item.href}>
              <a
                href={item.href}
                className="inline-flex min-h-12 items-center gap-2 text-base font-bold text-action underline underline-offset-4"
              >
                <PhoneIcon size={18} />
                <span>{item.label}</span>
              </a>
            </li>
          ))}
        </ul>
        <p className="m-0 text-sm text-ink-secondary">{t('demo.phoneInBody')}</p>
        <p className="m-0 text-sm text-ink-secondary">{t('demo.phoneInNoScreen')}</p>
        <p className="m-0 text-xs text-ink-secondary">{t('warnings.demoCallRetention')}</p>
      </section>

      {!isDemoSignedIn ? (
        /* Step 1: Demo access code */
        <section
          aria-labelledby="demo-code-heading"
          className="ca-card mt-3 flex flex-col gap-4 rounded-2xl border border-border-subtle bg-surface p-5"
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

          <div className="border-t border-border-subtle pt-3">
            <p className="m-0 text-sm text-ink-secondary">{t('demo.noCodeHint')}</p>
            <a
              href="#demo-phone-in-heading"
              onClick={() => phoneInHeadingRef.current?.focus()}
              className="inline-flex min-h-12 items-center text-sm font-bold text-action underline underline-offset-4"
            >
              {t('demo.noCodeJumpLink')}
            </a>
          </div>
        </section>
      ) : (
        /* Step 2: Demo call form */
        <form onSubmit={handleStartDemoCall} noValidate className="mt-4 flex flex-col gap-4">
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

          {isSessionError ? (
            <ErrorNotice
              title={t('demo.callErrorTitle')}
              message={
                session?.activeCallId ? t('demo.sessionRefreshError') : t('errors.sessionInitFailed')
              }
              onRetry={() => {
                void onRetrySession()
              }}
            />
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
                  disabled={demoCallMutation.isPending}
                  onChange={(event) => {
                    setCountryDialCode(event.target.value)
                    setConsent(false)
                    if (phoneError) setPhoneError(null)
                    if (phoneErrorLive) setPhoneErrorLive(false)
                    if (formValidationError) setFormValidationError(null)
                  }}
                  className="min-h-12 w-full rounded-xl border border-border-control bg-canvas px-3 py-2 text-base font-semibold text-ink disabled:cursor-not-allowed disabled:opacity-60"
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
                  ref={phoneInputRef}
                  id="demo-phone-number"
                  type="tel"
                  inputMode="tel"
                  autoComplete="off"
                  value={localPhone}
                  disabled={demoCallMutation.isPending}
                  aria-invalid={phoneError ? 'true' : undefined}
                  aria-describedby={phoneError ? 'demo-phone-error' : undefined}
                  onChange={(event) => {
                    setLocalPhone(event.target.value)
                    setConsent(false)
                    if (phoneError) setPhoneError(null)
                    if (phoneErrorLive) setPhoneErrorLive(false)
                    if (formValidationError) setFormValidationError(null)
                  }}
                  placeholder={t('demo.phonePlaceholder')}
                  className={`min-h-12 w-full rounded-xl border bg-canvas px-3.5 py-2 text-base text-ink placeholder:text-ink-secondary disabled:cursor-not-allowed disabled:opacity-60 ${
                    phoneError ? 'border-2 border-destructive' : 'border-border-control'
                  }`}
                />
                {phoneError ? (
                  <p
                    key={attempt} // a new message for each attempt, so it is read out again
                    id="demo-phone-error"
                    role={phoneErrorLive ? 'alert' : undefined}
                    className="mt-1.5 mb-0 text-sm font-bold text-destructive"
                  >
                    {phoneError}
                  </p>
                ) : null}
              </div>
            </div>
          </fieldset>

          {/* Languages */}
          <section
            aria-labelledby="demo-languages-heading"
            className="ca-card flex flex-col gap-3 rounded-2xl border border-border-subtle bg-surface p-4"
          >
            <div>
              <h2 id="demo-languages-heading" className="m-0 text-lg font-bold text-ink">
                {t('ask.languagesHeading')}
              </h2>
              <p className="mt-1 mb-0 text-sm text-ink-secondary">{t('demo.translationHint')}</p>
            </div>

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
            featured={[...DEMO_SUGGESTED_TOPICS]}
            showWording
            idPrefix="demo"
            selectedTopics={selectedTopics}
            customQuestion={customQuestion}
            customQuestionError={customQuestionError}
            customQuestionInputRef={customQuestionInputRef}
            disabled={demoCallMutation.isPending}
            onToggleTopic={(topic) => {
              setFormValidationError(null)
              setSelectedTopics((prev) =>
                prev.includes(topic) ? prev.filter((item) => item !== topic) : [...prev, topic],
              )
            }}
            onCustomQuestionChange={(value) => {
              setFormValidationError(null)
              setCustomQuestionError(null)
              setCustomQuestion(value)
            }}
          />

          {/* Optional table booking fields, only shown when BOOKINGS_ENABLED (session.calling.bookings) is true */}
          {session?.calling.bookings === true ? (
            <BookingFields
              idPrefix="demo"
              mode="demo"
              timeZone={DEMO_TIME_ZONE}
              draft={bookingDraft}
              errors={bookingErrors}
              disabled={demoCallMutation.isPending}
              fieldRefs={bookingFieldRefs}
              onChange={(patch) => {
                setFormValidationError(null)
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

          {/* Mandatory SPEC section 13 retention disclosure + consent with normalised destination */}
          <div className="ca-card flex flex-col gap-3 rounded-2xl border border-border-subtle bg-surface p-4">
            <div className="flex items-start gap-2.5 rounded-xl border border-unknown-text/35 bg-unknown px-3.5 py-3 text-sm font-semibold text-unknown-text">
              <InfoIcon size={18} className="mt-0.5 shrink-0" />
              <div><p>{t('ask.reviewAutomatedDisclosure')}</p><p>{t('warnings.demoCallRetention')}</p></div>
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

          <div className="pt-2">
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
