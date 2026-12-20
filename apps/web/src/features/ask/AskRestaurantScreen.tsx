import {
  TOPICS,
  type BranchDetail,
  type Language,
  type SessionResponse,
  type StartCallRequest,
  type Topic,
} from '@callahead/contract'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { useEffect, useReducer, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams } from 'react-router'
import {
  ApiError,
  buildSignInPath,
  getAuthEpoch,
  getRestaurant,
  getSession,
  getSessionScope,
  queryKeys,
  startCall,
  useSessionQuery,
} from '../../api'
import { useCallSessionMemory } from '../../app/CallSessionMemoryContext'
import { useExploreState } from '../../app/ExploreStateContext'
import { usePreferences } from '../../app/PreferencesContext'
import {
  formatLanguageName,
  formatLocalDate,
  formatLocalDateTime,
  hasSevereAllergyTopic,
  isOlderThan90Days,
  isWithin14Days,
} from '../../lib/format'
import {
  AlertIcon,
  Button,
  CheckboxRow,
  CheckIcon,
  EmptyState,
  ErrorNotice,
  InfoIcon,
  LinkButton,
  PhoneIcon,
  RestaurantPhoto,
  StatusBadge,
} from '../../ui'
import { getStillUnansweredTopics } from '../restaurant/evidenceHelpers'
import {
  BookingFields,
  type BookingFieldRefs,
} from '../booking/BookingFields'
import {
  createInitialBookingDraft,
  formatBookingDateInWords,
  formatVenueTimeZoneShort,
  generateDefaultBookingNote,
  getDefaultBookingDateTime,
  validateRealBookingDraft,
  type BookingFieldErrors,
  type BookingFieldKey,
  type BookingFormDraft,
  type BookingValidationMessages,
} from '../booking/bookingForm'
import {
  askDraftReducer,
  buildStartCallPayload,
  createInitialAskState,
  resolveIdempotencyKey,
  type IntroduceChoice,
} from './askReducer'
import { QuestionSelector } from './QuestionSelector'

class OfflineMutationError extends Error {
  constructor() {
    super('Browser is offline')
    this.name = 'OfflineMutationError'
  }
}

interface BlockingReason {
  id: string
  message: string
  requiresSignIn?: boolean
  isDemoAccount?: boolean
  activeCallId?: string
}

function isAmbiguousStartError(error: unknown): boolean {
  if (error instanceof OfflineMutationError) return false
  if (error instanceof ApiError) {
    // 4xx and explicit 503 calls_disabled confirm that no call was created.
    if (error.status >= 400 && error.status < 500) return false
    if (error.code === 'calls_disabled') return false
    return true
  }
  // Network drops, aborted responses, or unknown errors may have reached the server.
  return true
}

function getBlockingReasons(
  session: SessionResponse | undefined,
  branch: BranchDetail | undefined,
  t: TFunction,
): BlockingReason[] {
  const reasons: BlockingReason[] = []

  if (session) {
    if (!session.user || session.calling.reason === 'sign_in_required') {
      reasons.push({
        id: 'sign-in',
        message: t('ask.reasonSignIn'),
        requiresSignIn: true,
      })
    } else if (session.user.isDemo) {
      reasons.push({
        id: 'demo-account',
        message: t('ask.reasonDemoAccount'),
        isDemoAccount: true,
      })
    } else {
      if (session.activeCallId) {
        reasons.push({
          id: 'active-call',
          message: t('ask.reasonActiveCall'),
          activeCallId: session.activeCallId,
        })
      }

      if (!session.calling.allowed) {
        switch (session.calling.reason) {
          case 'quota_reached': {
            const quota = session.calling.quota
            if (quota && quota.usedToday >= quota.dailyLimit) {
              reasons.push({
                id: 'quota-daily',
                message: t('ask.reasonQuotaDaily', { dailyLimit: quota.dailyLimit }),
              })
            } else if (quota && quota.usedThisMonth >= quota.monthlyLimit) {
              reasons.push({
                id: 'quota-monthly',
                message: t('ask.reasonQuotaMonthly', { monthlyLimit: quota.monthlyLimit }),
              })
            } else {
              reasons.push({ id: 'quota', message: t('ask.reasonQuotaGeneric') })
            }
            break
          }
          case 'daily_cap_reached':
            reasons.push({ id: 'session-daily-cap', message: t('ask.reasonDailyCap') })
            break
          case 'calls_disabled':
            reasons.push({ id: 'session-disabled', message: t('ask.reasonCallsDisabled') })
            break
          default:
            reasons.push({ id: 'session-blocked', message: t('ask.reasonCallsDisabled') })
            break
        }
      }
    }
  }

  if (branch && !branch.calling.available) {
    switch (branch.calling.reason) {
      case 'no_phone_number':
        reasons.push({ id: 'branch-no-phone', message: t('ask.reasonNoPhone') })
        break
      case 'do_not_call':
        reasons.push({ id: 'branch-dnc', message: t('ask.reasonDoNotCall') })
        break
      case 'unsupported_country':
        reasons.push({ id: 'branch-country', message: t('ask.reasonUnsupportedCountry') })
        break
      case 'daily_cap_reached':
        if (!reasons.some((r) => r.id === 'session-daily-cap')) {
          reasons.push({ id: 'branch-daily-cap', message: t('ask.reasonDailyCap') })
        }
        break
      case 'calls_disabled':
      default:
        if (!reasons.some((r) => r.id === 'session-disabled')) {
          reasons.push({ id: 'branch-disabled', message: t('ask.reasonCallsDisabled') })
        }
        break
    }
  }

  return reasons
}

/**
 * Outer wrapper keyed by authenticated identity scope + branch ID so switching
 * accounts (guest, demo, or another user) resets the Ask form cleanly, while an
 * ordinary CSRF token refresh for the same user preserves half-filled form state.
 */
export function AskRestaurantScreen() {
  const { id = '' } = useParams()
  const { t } = useTranslation()
  const sessionQuery = useSessionQuery()

  // Always check /session on mount so navigating away/returning or reloading detects an active call.
  const { refetch: refetchSession } = sessionQuery
  useEffect(() => {
    void refetchSession()
  }, [id, refetchSession])

  if (sessionQuery.isPending) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        <h1 tabIndex={-1} data-route-loading="true" className="m-0">
          {t('ask.heading')}
        </h1>
        <p className="mt-4 text-base text-ink-secondary">{t('ask.loading')}</p>
      </div>
    )
  }

  const sessionScope = getSessionScope(sessionQuery.data)
  return (
    <AskRestaurantScreenContent
      key={`${sessionScope}:${id}`}
      id={id}
      sessionQuery={sessionQuery}
    />
  )
}

function AskRestaurantScreenContent({
  id,
  sessionQuery,
}: {
  id: string
  sessionQuery: ReturnType<typeof useSessionQuery>
}) {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { state: exploreState } = useExploreState()
  const { preferences: savedPreferences, savedNeeds } = usePreferences()
  const { askPreselect, setAskPreselect, unresolvedStart, setUnresolvedStart } =
    useCallSessionMemory()

  // Read preselected topics from in-memory context (Ask again / sign-in return),
  // then Explore filters, then saved preference needs (never persisted to storage/URL).
  const initialTopics: Topic[] =
    askPreselect && askPreselect.branchId === id && askPreselect.topics.length > 0
      ? askPreselect.topics
      : exploreState.topics.length > 0
        ? exploreState.topics
        : [...savedNeeds]

  const hadInitialTopicsRef = useRef(initialTopics.length > 0)
  const seededSavedNeedsRef = useRef(false)
  const topicsTouchedRef = useRef(false)
  const spokenLangTouchedRef = useRef(false)
  const readingLangTouchedRef = useRef(false)
  const syncedPrefLanguagesRef = useRef(false)

  // Clear consumed in-memory preselect after initialisation so revisiting later starts fresh.
  useEffect(() => {
    if (askPreselect && askPreselect.branchId === id) {
      setAskPreselect(null)
    }
  }, [askPreselect, id, setAskPreselect])

  const [draft, dispatch] = useReducer(askDraftReducer, initialTopics, createInitialAskState)

  // If saved preferences arrive asynchronously after mount, apply saved needs ONLY while
  // the user is still editing the form and has not touched their topic selection (Finding 3).
  useEffect(() => {
    if (
      seededSavedNeedsRef.current ||
      hadInitialTopicsRef.current ||
      topicsTouchedRef.current ||
      draft.step !== 'form'
    ) {
      return
    }
    if (savedNeeds.length === 0) return
    seededSavedNeedsRef.current = true
    dispatch({ type: 'add_topics', topics: savedNeeds })
  }, [draft.step, savedNeeds])
  const [validationError, setValidationError] = useState<string | null>(null)
  const [validationFocusCount, setValidationFocusCount] = useState(0)
  const [customQuestionError, setCustomQuestionError] = useState<string | null>(null)
  const [bookingDraft, setBookingDraft] = useState<BookingFormDraft>(() =>
    createInitialBookingDraft('Europe/Lisbon', initialTopics),
  )
  const [bookingErrors, setBookingErrors] = useState<BookingFieldErrors>({})
  const [bookingFocusField, setBookingFocusField] = useState<BookingFieldKey | null>(null)
  const [bookingFocusCount, setBookingFocusCount] = useState(0)
  const bookingTimezoneInitRef = useRef<string | null>(null)
  const [submitError, setSubmitError] = useState<{
    message: string
    requiresSignIn: boolean
  } | null>(null)
  const [serverRequiredRecentConfirm, setServerRequiredRecentConfirm] = useState(false)
  const [checkingActiveCall, setCheckingActiveCall] = useState(false)

  const reviewHeadingRef = useRef<HTMLHeadingElement>(null)
  const validationRef = useRef<HTMLDivElement>(null)
  const customQuestionInputRef = useRef<HTMLTextAreaElement>(null)
  const bookingDateRef = useRef<HTMLInputElement>(null)
  const bookingTimeRef = useRef<HTMLInputElement>(null)
  const bookingPartySizeRef = useRef<HTMLSelectElement>(null)
  const bookingFirstNameRef = useRef<HTMLInputElement>(null)
  const bookingLastNameRef = useRef<HTMLInputElement>(null)
  const bookingPhoneRef = useRef<HTMLInputElement>(null)
  const bookingNoteRef = useRef<HTMLTextAreaElement>(null)
  const bookingFieldRefs: BookingFieldRefs = {
    date: bookingDateRef,
    time: bookingTimeRef,
    partySize: bookingPartySizeRef,
    firstName: bookingFirstNameRef,
    lastName: bookingLastNameRef,
    phoneNumber: bookingPhoneRef,
    note: bookingNoteRef,
  }
  const idempotencyRef = useRef<{ fingerprint: string; key: string } | null>(null)
  // Synchronous guard against double-taps before React Query's isPending updates.
  const isStartingRef = useRef(false)

  const branchQuery = useQuery({
    queryKey: queryKeys.restaurantDetail(i18n.language, id),
    queryFn: ({ signal }) => getRestaurant(id, signal),
    enabled: Boolean(id),
  })

  const session = sessionQuery.data
  const branch = branchQuery.data

  // Align initial default booking date/time to the restaurant's actual IANA time zone once loaded.
  useEffect(() => {
    if (!branch) return
    if (bookingTimezoneInitRef.current === branch.timeZone) return
    bookingTimezoneInitRef.current = branch.timeZone
    setBookingDraft((prev) => {
      if (prev.enabled) return prev
      const defaults = getDefaultBookingDateTime(branch.timeZone)
      return { ...prev, date: defaults.date, time: defaults.time }
    })
  }, [branch])

  // Keep auto-generated neutral restaurant note synced with chosen topics until the diner edits it.
  useEffect(() => {
    setBookingDraft((prev) => {
      if (prev.noteEdited) return prev
      const nextNote = generateDefaultBookingNote(draft.selectedTopics)
      return prev.note === nextNote ? prev : { ...prev, note: nextNote }
    })
  }, [draft.selectedTopics])

  // Clear unresolvedStart once the session confirms an active call exists.
  useEffect(() => {
    if (session?.activeCallId && unresolvedStart) {
      setUnresolvedStart(null)
    }
  }, [session?.activeCallId, unresolvedStart, setUnresolvedStart])

  // Initialise spoken (saved preference or branch default) and reading (saved preference or UI language).
  useEffect(() => {
    if (!session || !branch || draft.languagesInitialised) return
    const supportedSpoken = session.languages.spoken
    const supportedReading = session.languages.reading

    const prefSpoken = savedPreferences?.spokenLang ?? null
    const defaultSpoken: Language =
      prefSpoken && supportedSpoken.includes(prefSpoken)
        ? prefSpoken
        : branch.defaultSpokenLang && supportedSpoken.includes(branch.defaultSpokenLang)
          ? branch.defaultSpokenLang
          : (supportedSpoken[0] ?? 'pt-PT')

    const prefReading = savedPreferences?.readingLang ?? null
    const uiLang = i18n.language as Language
    const defaultReading: Language =
      prefReading && supportedReading.includes(prefReading)
        ? prefReading
        : supportedReading.includes(uiLang)
          ? uiLang
          : supportedReading.includes('en-GB')
            ? 'en-GB'
            : (supportedReading[0] ?? 'en-GB')

    if (savedPreferences) {
      syncedPrefLanguagesRef.current = true
    }

    dispatch({
      type: 'init_languages',
      spokenLang: defaultSpoken,
      readingLang: defaultReading,
    })
  }, [branch, draft.languagesInitialised, i18n.language, savedPreferences, session])

  // If saved language preferences arrive after initial branch defaults, apply them ONLY to
  // untouched selectors while the user is still editing step 1 (Finding 3).
  useEffect(() => {
    if (
      !session ||
      !draft.languagesInitialised ||
      !savedPreferences ||
      syncedPrefLanguagesRef.current ||
      draft.step !== 'form'
    ) {
      return
    }
    syncedPrefLanguagesRef.current = true
    const nextSpoken =
      !spokenLangTouchedRef.current &&
      savedPreferences.spokenLang &&
      session.languages.spoken.includes(savedPreferences.spokenLang)
        ? savedPreferences.spokenLang
        : undefined
    const nextReading =
      !readingLangTouchedRef.current &&
      session.languages.reading.includes(savedPreferences.readingLang)
        ? savedPreferences.readingLang
        : undefined
    if (nextSpoken || nextReading) {
      dispatch({
        type: 'sync_preference_languages',
        spokenLang: nextSpoken,
        readingLang: nextReading,
      })
    }
  }, [draft.languagesInitialised, draft.step, savedPreferences, session])

  // Move focus cleanly to the review heading when advancing to step 2.
  useEffect(() => {
    if (draft.step === 'review') {
      window.scrollTo(0, 0)
      reviewHeadingRef.current?.focus()
    }
  }, [draft.step])

  // Move focus to the validation alert AFTER it has rendered in the DOM (Finding 15).
  useEffect(() => {
    if (validationError && validationFocusCount > 0) {
      validationRef.current?.focus()
    }
  }, [validationError, validationFocusCount])

  const recentCheckWithin14Days =
    isWithin14Days(branch?.calling.lastPhoneCheckAt) || serverRequiredRecentConfirm

  async function reconcileSessionAfterAmbiguity(intent: {
    branchId: string
    branchName: string
    key: string
    payload: StartCallRequest
  }) {
    const startedEpoch = getAuthEpoch()
    setCheckingActiveCall(true)
    try {
      const freshSession = await getSession()
      if (getAuthEpoch() !== startedEpoch) return
      queryClient.setQueryData(queryKeys.session(), freshSession)
      if (freshSession.activeCallId) {
        setUnresolvedStart(null)
        setSubmitError(null)
      } else {
        setUnresolvedStart({ ...intent, sessionCheckFailed: false })
      }
    } catch {
      if (getAuthEpoch() !== startedEpoch) return
      setUnresolvedStart({ ...intent, sessionCheckFailed: true })
    } finally {
      if (getAuthEpoch() === startedEpoch) {
        setCheckingActiveCall(false)
      }
    }
  }

  const startCallMutation = useMutation({
    // Never queue outbound call starts for automatic replay when connectivity returns (Finding 5).
    networkMode: 'always',
    retry: false,
    mutationFn: async (vars: {
      payload: StartCallRequest
      key: string
      branchName: string
      startedEpoch: number
    }) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new OfflineMutationError()
      }
      return startCall(vars.payload, vars.key)
    },
    onMutate: () => {
      setSubmitError(null)
      setCustomQuestionError(null)
    },
    onSuccess: (response, vars) => {
      if (getAuthEpoch() !== vars.startedEpoch) return
      setUnresolvedStart(null)
      queryClient.setQueryData<SessionResponse>(queryKeys.session(), (current) => {
        if (!current) return current
        return {
          ...current,
          activeCallId: response.callId,
        }
      })
      void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
      void navigate(`/calls/${response.callId}/live`)
    },
    onError: (error, vars) => {
      if (getAuthEpoch() !== vars.startedEpoch) return
      if (error instanceof OfflineMutationError) {
        setSubmitError({ message: t('ask.startOffline'), requiresSignIn: false })
        return
      }

      if (!isAmbiguousStartError(error)) {
        // Definite server rejection: clear any unresolved start so the user can fix and retry.
        setUnresolvedStart(null)

        if (error instanceof ApiError) {
          if (error.status === 401 || error.code === 'sign_in_required') {
            setSubmitError({ message: t('errors.signInRequired'), requiresSignIn: true })
            return
          }
          if (error.status === 403) {
            setSubmitError({
              message: error.sessionRefreshed
                ? t('errors.sessionRefreshedRetry')
                : t('errors.forbidden'),
              requiresSignIn: false,
            })
            return
          }
          if (error.code === 'recent_check_exists') {
            setServerRequiredRecentConfirm(true)
            dispatch({ type: 'back_to_form' })
            setSubmitError({ message: t('ask.startConflictRecent'), requiresSignIn: false })
            return
          }
          if (error.code === 'invalid_request') {
            const msg = error.message
            if (vars.payload.booking && /note/i.test(msg)) {
              dispatch({ type: 'back_to_form' })
              setBookingErrors({ note: msg })
              setBookingFocusField('note')
              setBookingFocusCount((c) => c + 1)
              return
            }
            if (vars.payload.booking && /first\s*name/i.test(msg)) {
              dispatch({ type: 'back_to_form' })
              setBookingErrors({ firstName: msg })
              setBookingFocusField('firstName')
              setBookingFocusCount((c) => c + 1)
              return
            }
            if (vars.payload.booking && /last\s*name/i.test(msg)) {
              dispatch({ type: 'back_to_form' })
              setBookingErrors({ lastName: msg })
              setBookingFocusField('lastName')
              setBookingFocusCount((c) => c + 1)
              return
            }
            if (
              vars.payload.customQuestion &&
              /question|contact|name/i.test(msg)
            ) {
              dispatch({ type: 'back_to_form' })
              setCustomQuestionError(msg)
              return
            }
            if (vars.payload.booking && /name/i.test(msg)) {
              dispatch({ type: 'back_to_form' })
              setBookingErrors({ firstName: msg })
              setBookingFocusField('firstName')
              setBookingFocusCount((c) => c + 1)
              return
            }
            if (vars.payload.booking && /phone|number/i.test(msg)) {
              dispatch({ type: 'back_to_form' })
              setBookingErrors({ phoneNumber: msg })
              setBookingFocusField('phoneNumber')
              setBookingFocusCount((c) => c + 1)
              return
            }
            if (vars.payload.booking && /date|time|past|90/i.test(msg)) {
              dispatch({ type: 'back_to_form' })
              const targetField: BookingFieldKey = /date|90/i.test(msg) ? 'date' : 'time'
              setBookingErrors({ [targetField]: msg })
              setBookingFocusField(targetField)
              setBookingFocusCount((c) => c + 1)
              return
            }
          }
          if (error.code === 'quota_reached') {
            setSubmitError({ message: t('ask.startQuotaReached'), requiresSignIn: false })
            void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
            return
          }
          if (error.code === 'rate_limited' && error.retryAfterSeconds) {
            setSubmitError({
              message: t('ask.startRateLimited', { seconds: error.retryAfterSeconds }),
              requiresSignIn: false,
            })
            return
          }
          if (error.code === 'calls_disabled') {
            setSubmitError({ message: t('ask.startCallsDisabled'), requiresSignIn: false })
            return
          }
        }

        setSubmitError({ message: t('ask.startFailedGeneric'), requiresSignIn: false })
        return
      }

      // Ambiguous failure: server MAY have created the call. Lock original key/payload in memory
      // scoped to this branch and immediately refresh /session to look for an active call (Finding 4).
      const intent = {
        branchId: vars.payload.branchId,
        branchName: vars.branchName,
        key: vars.key,
        payload: vars.payload,
      }
      setUnresolvedStart({ ...intent, sessionCheckFailed: false })
      void reconcileSessionAfterAmbiguity(intent)
    },
    onSettled: () => {
      isStartingRef.current = false
    },
  })

  useEffect(() => {
    if (customQuestionError && draft.step === 'form' && !startCallMutation.isPending) {
      customQuestionInputRef.current?.focus()
    }
  }, [customQuestionError, draft.step, startCallMutation.isPending])

  useEffect(() => {
    if (
      bookingFocusField &&
      bookingFocusCount > 0 &&
      draft.step === 'form' &&
      !startCallMutation.isPending
    ) {
      const target =
        bookingFocusField === 'date'
          ? bookingDateRef.current
          : bookingFocusField === 'time'
            ? bookingTimeRef.current
            : bookingFocusField === 'partySize'
              ? bookingPartySizeRef.current
              : bookingFocusField === 'firstName'
                ? bookingFirstNameRef.current
                : bookingFocusField === 'lastName'
                  ? bookingLastNameRef.current
                  : bookingFocusField === 'phoneNumber'
                    ? bookingPhoneRef.current
                    : bookingNoteRef.current
      target?.focus()
    }
  }, [bookingFocusField, bookingFocusCount, draft.step, startCallMutation.isPending])

  if (branchQuery.isPending || sessionQuery.isPending) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        <h1 tabIndex={-1} data-route-loading="true" className="m-0">
          {t('ask.heading')}
        </h1>
        <p className="mt-4 text-base text-ink-secondary">{t('ask.loading')}</p>
      </div>
    )
  }

  if (branchQuery.isError || !branch) {
    const isNotFound = branchQuery.error instanceof ApiError && branchQuery.error.status === 404
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        <h1 tabIndex={-1} className="m-0">
          {isNotFound ? t('restaurant.notFoundTitle') : t('ask.heading')}
        </h1>
        <div className="mt-5">
          {isNotFound ? (
            <EmptyState
              title={t('restaurant.notFoundTitle')}
              description={t('restaurant.notFoundDescription')}
              action={
                <LinkButton to="/" variant="primary">
                  {t('placeholders.backToExplore')}
                </LinkButton>
              }
            />
          ) : (
            <ErrorNotice
              title={t('ask.errorTitle')}
              message={t('restaurant.errorTitle')}
              onRetry={() => {
                void branchQuery.refetch()
              }}
            />
          )}
        </div>
      </div>
    )
  }

  if (sessionQuery.isError || !session) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        <h1 tabIndex={-1} className="m-0">
          {t('ask.heading')}
        </h1>
        <div className="mt-5">
          <ErrorNotice
            title={t('ask.errorTitle')}
            message={t('errors.sessionInitFailed')}
            onRetry={() => {
              void sessionQuery.refetch()
            }}
          />
        </div>
      </div>
    )
  }

  const blockingReasons = getBlockingReasons(session, branch, t)
  const hasUnresolvedStart = unresolvedStart !== null && !session.activeCallId
  const isUnresolvedStartForThisBranch =
    hasUnresolvedStart && unresolvedStart.branchId === branch.id
  const canCall = blockingReasons.length === 0 && !hasUnresolvedStart
  const unansweredSuggestions = getStillUnansweredTopics(branch, exploreState.topics)
  const trimmedCustom = draft.customQuestion.trim()
  const hasAnyQuestion = draft.selectedTopics.length > 0 || trimmedCustom.length > 0
  const allSuggestedSelected =
    unansweredSuggestions.length > 0 &&
    unansweredSuggestions.every((item) => draft.selectedTopics.includes(item.topic))

  const sortedRecentReports = [...branch.reports].sort(
    (a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt),
  )

  function getBookingValidationMessages(): BookingValidationMessages {
    return {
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
    }
  }

  function handleAdvanceToReview(event: React.FormEvent) {
    event.preventDefault()
    setValidationError(null)
    setBookingErrors({})
    setSubmitError(null)

    if (!branch || !canCall) return

    if (recentCheckWithin14Days && !draft.confirmRecentCheck) {
      setValidationError(t('ask.recentCheckRequiredError'))
      setValidationFocusCount((c) => c + 1)
      return
    }

    if (!hasAnyQuestion) {
      setValidationError(t('ask.validationNoQuestion'))
      setValidationFocusCount((c) => c + 1)
      return
    }

    let validatedBooking: ReturnType<typeof validateRealBookingDraft> extends infer R
      ? R extends { ok: true; booking: infer B }
        ? B | undefined
        : never
      : never

    if (session?.calling.bookings === true && bookingDraft.enabled) {
      const check = validateRealBookingDraft(
        bookingDraft,
        branch.timeZone,
        getBookingValidationMessages(),
      )
      if (!check.ok) {
        setBookingErrors(check.errors)
        const firstField = (Object.keys(check.errors)[0] ?? 'date') as BookingFieldKey
        setBookingFocusField(firstField)
        setBookingFocusCount((c) => c + 1)
        return
      }
      validatedBooking = check.booking
    }

    // Freeze the reviewed call payload so late async preferences can never mutate what the user confirmed.
    topicsTouchedRef.current = true
    const frozenPayload = buildStartCallPayload(
      draft,
      branch.id,
      recentCheckWithin14Days,
      validatedBooking,
    )
    dispatch({ type: 'go_to_review', payload: frozenPayload })
  }

  function handleStartCall() {
    if (!branch || !canCall || isStartingRef.current || startCallMutation.isPending) return
    const payload = draft.reviewedPayload
    if (!payload) return
    isStartingRef.current = true
    const resolved = resolveIdempotencyKey(idempotencyRef.current, payload)
    idempotencyRef.current = { fingerprint: resolved.fingerprint, key: resolved.key }
    dispatch({ type: 'set_idempotency', fingerprint: resolved.fingerprint, key: resolved.key })
    startCallMutation.mutate({
      payload,
      key: resolved.key,
      branchName: branch.name,
      startedEpoch: getAuthEpoch(),
    })
  }

  function handleRetryUnresolvedStart() {
    if (
      !unresolvedStart ||
      !branch ||
      unresolvedStart.branchId !== branch.id ||
      isStartingRef.current ||
      startCallMutation.isPending
    ) {
      return
    }
    isStartingRef.current = true
    startCallMutation.mutate({
      payload: unresolvedStart.payload,
      key: unresolvedStart.key,
      branchName: unresolvedStart.branchName,
      startedEpoch: getAuthEpoch(),
    })
  }

  function handleCheckForActiveCall() {
    if (!unresolvedStart || checkingActiveCall) return
    void reconcileSessionAfterAmbiguity({
      branchId: unresolvedStart.branchId,
      branchName: unresolvedStart.branchName,
      key: unresolvedStart.key,
      payload: unresolvedStart.payload,
    })
  }

  function getIntroduceLabel(choice: IntroduceChoice): string {
    switch (choice) {
      case 'cannot_phone':
        return t('ask.introduceCannotPhone')
      case 'language_barrier':
        return t('ask.introduceLanguageBarrier')
      case 'none':
      default:
        return t('ask.introduceJustCustomer')
    }
  }

  const dailyLimit = session.calling.quota?.dailyLimit ?? 3
  const usedToday = session.calling.quota?.usedToday ?? 0
  const usedThisMonth = session.calling.quota?.usedThisMonth ?? 0
  const monthlyLimit = session.calling.quota?.monthlyLimit ?? 10
  const activeCallBlocker = blockingReasons.find((r) => r.activeCallId)

  return (
    <div className="mx-auto max-w-[680px] px-5 pt-5 pb-6 md:pb-12">
      {/* Compact hero image with reserved 16:9 space */}
      <div className="mb-4">
        <RestaurantPhoto name={branch.name} photo={branch.photo} eager roundedTop={false} />
      </div>

      {/* Back link to branch website check */}
      <div className="mb-2">
        <Link
          to={`/restaurants/${branch.id}`}
          className="inline-flex min-h-12 items-center text-sm font-bold text-action underline underline-offset-4"
        >
          {t('summary.backToRestaurant')} ({branch.name})
        </Link>
      </div>

      <h1 tabIndex={-1} className="m-0">
        <span className="block text-xl font-bold text-ink-secondary">{branch.name}</span>
        <span className="mt-0.5 block">{t('ask.heading')}</span>
      </h1>
      <p className="mt-1 mb-0 text-sm text-ink-secondary">{branch.address}</p>

      {/* Explain every reason calling is unavailable BEFORE the user fills in the form */}
      {blockingReasons.length > 0 ? (
        <section
          aria-labelledby="cannot-call-heading"
          className="ca-card mt-5 rounded-2xl border-2 border-unknown-text/50 bg-unknown p-4 text-unknown-text"
        >
          <div className="flex items-start gap-3">
            <AlertIcon size={22} className="mt-0.5 shrink-0" />
            <div className="min-w-0 flex-1 space-y-2">
              <h2 id="cannot-call-heading" className="m-0 text-lg font-bold text-unknown-text">
                {t('ask.cannotCallTitle')}
              </h2>
              <ul className="m-0 list-disc space-y-1 pl-5 text-base font-medium">
                {blockingReasons.map((reason) => (
                  <li key={reason.id}>{reason.message}</li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2.5 pt-2">
                {activeCallBlocker?.activeCallId ? (
                  <LinkButton
                    to={`/calls/${activeCallBlocker.activeCallId}/live`}
                    variant="primary"
                  >
                    {t('ask.openActiveCall')}
                  </LinkButton>
                ) : null}
                {blockingReasons.some((r) => r.isDemoAccount) ? (
                  <LinkButton to="/demo" variant="primary">
                    {t('ask.goToDemoLink')}
                  </LinkButton>
                ) : null}
                {blockingReasons.some((r) => r.requiresSignIn) ? (
                  <div className="w-full space-y-2">
                    <p className="m-0 text-sm font-medium">{t('ask.signInLeaveNotice')}</p>
                    <LinkButton
                      to={buildSignInPath(`/restaurants/${branch.id}/ask`)}
                      onClick={() => {
                        if (draft.selectedTopics.length > 0) {
                          setAskPreselect({
                            branchId: branch.id,
                            topics: draft.selectedTopics,
                          })
                        }
                      }}
                      variant="primary"
                    >
                      {t('common.signIn')}
                    </LinkButton>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {/* Ambiguous / unresolved start reconciliation panel (scoped per restaurant) */}
      {hasUnresolvedStart ? (
        <section
          role="alert"
          aria-labelledby="unresolved-start-heading"
          className="ca-card mt-5 space-y-3 rounded-2xl border-2 border-unknown-text/50 bg-unknown p-4 text-unknown-text"
        >
          <div className="flex items-start gap-3">
            <AlertIcon size={22} className="mt-0.5 shrink-0" />
            <div className="min-w-0 flex-1 space-y-2">
              {isUnresolvedStartForThisBranch ? (
                <>
                  <h2
                    id="unresolved-start-heading"
                    className="m-0 text-lg font-bold text-unknown-text"
                  >
                    {t('ask.startUncertainTitle')}
                  </h2>
                  <p className="m-0 text-sm font-medium leading-relaxed">
                    {unresolvedStart.sessionCheckFailed
                      ? t('ask.startUncertainSessionFailed')
                      : t('ask.startUncertainNoActive')}
                  </p>
                  <div className="flex flex-wrap gap-2.5 pt-1">
                    <Button
                      variant="primary"
                      disabled={checkingActiveCall || startCallMutation.isPending}
                      onClick={handleCheckForActiveCall}
                    >
                      {checkingActiveCall
                        ? t('ask.checkingActiveCallButton')
                        : t('ask.checkActiveCallButton')}
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={checkingActiveCall || startCallMutation.isPending}
                      onClick={handleRetryUnresolvedStart}
                    >
                      {startCallMutation.isPending
                        ? t('ask.startingCallButton')
                        : t('ask.retrySameCallButton')}
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <h2
                    id="unresolved-start-heading"
                    className="m-0 text-lg font-bold text-unknown-text"
                  >
                    {t('ask.startUncertainOtherBranchTitle', {
                      name: unresolvedStart.branchName,
                    })}
                  </h2>
                  <p className="m-0 text-sm font-medium leading-relaxed">
                    {unresolvedStart.sessionCheckFailed
                      ? t('ask.startUncertainOtherBranchSessionFailed', {
                          name: unresolvedStart.branchName,
                        })
                      : t('ask.startUncertainOtherBranchBody', {
                          name: unresolvedStart.branchName,
                        })}
                  </p>
                  <div className="flex flex-wrap gap-2.5 pt-1">
                    <LinkButton
                      to={`/restaurants/${unresolvedStart.branchId}/ask`}
                      variant="primary"
                    >
                      {t('ask.goToUnresolvedBranch', { name: unresolvedStart.branchName })}
                    </LinkButton>
                    <Button
                      variant="secondary"
                      disabled={checkingActiveCall}
                      onClick={handleCheckForActiveCall}
                    >
                      {checkingActiveCall
                        ? t('ask.checkingActiveCallButton')
                        : t('ask.checkActiveCallButton')}
                    </Button>
                  </div>
                </>
              )}
            </div>
          </div>
        </section>
      ) : null}

      {/* Recent phone check within 14 days: show existing report first and require confirmation */}
      {recentCheckWithin14Days ? (
        <section
          aria-labelledby="recent-check-heading"
          className="ca-card mt-5 space-y-3 rounded-2xl border-2 border-unknown-text/45 bg-surface p-4"
        >
          <div className="flex items-start gap-2.5">
            <InfoIcon size={20} className="mt-0.5 shrink-0 text-unknown-text" />
            <div className="min-w-0 flex-1">
              <h2 id="recent-check-heading" className="m-0 text-lg font-bold text-ink">
                {t('ask.recentCheckTitle')}
              </h2>
              {branch.calling.lastPhoneCheckAt ? (
                <p className="mt-1 mb-0 text-sm text-ink-secondary">
                  {t('ask.recentCheckBody', {
                    date: formatLocalDateTime(branch.calling.lastPhoneCheckAt, branch.timeZone),
                  })}
                </p>
              ) : null}
            </div>
          </div>

          {sortedRecentReports.length > 0 ? (
            <div className="space-y-2.5">
              {sortedRecentReports.slice(0, 2).map((report) => (
                <article
                  key={report.id}
                  className="rounded-xl border border-border-subtle bg-canvas p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="m-0 text-xs font-bold text-ink-secondary">
                      {t('restaurant.reportDateLabel', {
                        date: formatLocalDate(report.observedAt, branch.timeZone),
                      })}
                    </p>
                    {isOlderThan90Days(report.observedAt) ? (
                      <StatusBadge label={t('warnings.outOfDate')} tone="unknown" icon="info" />
                    ) : null}
                  </div>
                  <ul className="mt-2 mb-0 space-y-2 pl-0 list-none">
                    {report.findings.map((finding) => (
                      <li key={`${report.id}-${finding.topic}`} className="text-sm text-ink">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold">{TOPICS[finding.topic].label}:</span>
                          {finding.status === 'unsure' ? (
                            <StatusBadge
                              label={t('restaurant.staffUnsure')}
                              tone="unknown"
                              icon="info"
                            />
                          ) : null}
                        </div>
                        <span className="block">{finding.text}</span>
                        {finding.caveats.length > 0 ? (
                          <span className="block text-xs text-ink-secondary">
                            {finding.caveats.join(' ')}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          ) : null}

          <div>
            <Link
              to={`/restaurants/${branch.id}`}
              className="inline-flex min-h-12 items-center text-sm font-bold text-action underline underline-offset-4"
            >
              {t('ask.viewBranchReportLink')}
            </Link>
          </div>

          <CheckboxRow
            id="confirm-recent-check"
            label={t('ask.recentCheckConfirm')}
            checked={
              draft.step === 'review'
                ? Boolean(draft.reviewedPayload?.confirmRecentCheck)
                : draft.confirmRecentCheck
            }
            onChange={(checked) => {
              if (draft.step === 'review') return
              setValidationError(null)
              dispatch({ type: 'set_confirm_recent_check', confirmed: checked })
            }}
            disabled={!canCall || draft.step === 'review'}
          />
        </section>
      ) : null}

      {/* Inline server submit error (definite rejections / offline) */}
      {submitError ? (
        <div className="mt-5">
          <ErrorNotice
            title={t('ask.startFailedTitle')}
            message={submitError.message}
            action={
              submitError.requiresSignIn ? (
                <div className="space-y-2">
                  <p className="m-0 text-sm font-medium text-ink">{t('ask.signInLeaveNotice')}</p>
                  <LinkButton
                    to={buildSignInPath(`/restaurants/${branch.id}/ask`)}
                    onClick={() => {
                      if (draft.selectedTopics.length > 0) {
                        setAskPreselect({
                          branchId: branch.id,
                          topics: draft.selectedTopics,
                        })
                      }
                    }}
                    variant="primary"
                  >
                    {t('common.signIn')}
                  </LinkButton>
                </div>
              ) : undefined
            }
          />
        </div>
      ) : null}

      {draft.step === 'form' ? (
        <form onSubmit={handleAdvanceToReview} noValidate className="mt-5 flex flex-col gap-6">
          {/* Languages bar + separate selectors (never flag-only) */}
          <section
            aria-labelledby="languages-heading"
            className="ca-card space-y-4 rounded-2xl border border-border-subtle bg-surface p-4"
          >
            <div className="ca-band rounded-xl bg-section-band px-3.5 py-2.5">
              <h2 id="languages-heading" className="m-0 text-base font-bold text-ink">
                {t('ask.languagesHeading')}
              </h2>
              <p className="mt-0.5 mb-0 text-sm font-semibold text-selected-text">
                {t('ask.languageSummary', {
                  spoken: formatLanguageName(draft.spokenLang),
                  reading: formatLanguageName(draft.readingLang),
                })}
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="min-w-0">
                <label
                  htmlFor="spoken-lang-select"
                  className="block text-sm font-bold text-ink"
                >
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
                <label
                  htmlFor="reading-lang-select"
                  className="block text-sm font-bold text-ink"
                >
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

          {/* Suggested unanswered topics for this branch */}
          {unansweredSuggestions.length > 0 ? (
            <section
              aria-labelledby="suggested-topics-heading"
              className="ca-card space-y-3 rounded-2xl border border-border-subtle bg-surface p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="suggested-topics-heading" className="m-0 text-lg font-bold text-ink">
                  {t('ask.suggestedHeading', { name: branch.name })}
                </h2>
                {!allSuggestedSelected ? (
                  <Button
                    variant="secondary"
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
                ) : null}
              </div>

              <p className="m-0 text-sm text-ink-secondary">{t('ask.suggestedDescription')}</p>

              <div className="flex flex-wrap gap-2">
                {unansweredSuggestions.map((item) => {
                  const selected = draft.selectedTopics.includes(item.topic)
                  return (
                    <button
                      key={item.topic}
                      type="button"
                      disabled={!canCall}
                      aria-pressed={selected}
                      onClick={() => {
                        topicsTouchedRef.current = true
                        setValidationError(null)
                        dispatch({ type: 'toggle_topic', topic: item.topic })
                      }}
                      className={`ca-chip inline-flex min-h-12 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 py-2 text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                        selected
                          ? 'ca-selected border-selected-text/40 bg-selected text-selected-text'
                          : 'border-border-control bg-canvas text-ink hover:bg-surface-subtle'
                      }`}
                    >
                      {selected ? <CheckIcon size={15} /> : null}
                      <span>{TOPICS[item.topic].label}</span>
                    </button>
                  )
                })}
              </div>
            </section>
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

          {/* How should we introduce you? */}
          <fieldset className="ca-card flex flex-col gap-2.5 rounded-2xl border border-border-subtle bg-surface p-4">
            <legend className="px-1 text-lg font-bold text-ink">
              {t('ask.introduceHeading')}
            </legend>
            <p className="mt-0 mb-1 text-sm text-ink-secondary">{t('ask.introduceHint')}</p>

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

          {/* Primary CTA in normal flow so 200% text on 320px is never obscured */}
          <div className="pt-2 pb-[env(safe-area-inset-bottom)]">
            <Button type="submit" variant="primary" fullWidth disabled={!canCall}>
              {t('ask.reviewButton')}
            </Button>
          </div>
        </form>
      ) : (
        /* Step 2: Review before calling (always reflects the frozen reviewed payload) */
        (() => {
          const reviewed = draft.reviewedPayload
          const reviewSpokenLang = reviewed?.spokenLang ?? draft.spokenLang
          const reviewReadingLang = reviewed?.readingLang ?? draft.readingLang
          const reviewIntroduceChoice = reviewed
            ? (reviewed.introduceAs ?? 'none')
            : draft.introduceChoice
          const reviewTopics = reviewed?.questionIds ?? draft.selectedTopics
          const reviewCustom = reviewed ? (reviewed.customQuestion ?? '') : trimmedCustom
          const reviewSevereAllergy = hasSevereAllergyTopic(reviewTopics)

          return (
            <section aria-labelledby="review-call-heading" className="mt-5 flex flex-col gap-5">
              <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
                <h2
                  id="review-call-heading"
                  ref={reviewHeadingRef}
                  tabIndex={-1}
                  className="m-0"
                >
                  {t('ask.reviewHeading')}
                </h2>
              </div>

              <div className="ca-card space-y-4 rounded-2xl border border-border-subtle bg-surface p-4">
                <dl className="m-0 space-y-3 text-base">
                  <div>
                    <dt className="text-sm font-bold text-ink-secondary">
                      {t('ask.reviewRestaurantLabel')}
                    </dt>
                    <dd className="m-0 mt-0.5 font-bold text-ink">{branch.name}</dd>
                    <dd className="m-0 text-sm text-ink-secondary">{branch.address}</dd>
                  </div>

                  <div className="border-t border-border-subtle pt-3">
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

                  <div className="border-t border-border-subtle pt-3">
                    <dt className="text-sm font-bold text-ink-secondary">
                      {t('ask.reviewIntroduceLabel')}
                    </dt>
                    <dd className="m-0 mt-0.5 text-ink">
                      {getIntroduceLabel(reviewIntroduceChoice)}
                    </dd>
                  </div>

                  <div className="border-t border-border-subtle pt-3">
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
                    <div
                      data-testid="ask-review-booking"
                      className="border-t border-border-subtle pt-3"
                    >
                      <dt className="text-sm font-bold text-ink-secondary">
                        {t('booking.reviewHeading')}
                      </dt>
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

                  <div className="border-t border-border-subtle pt-3">
                    <dt className="text-sm font-bold text-ink-secondary">
                      {t('ask.reviewQuotaLabel')}
                    </dt>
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
              <div className="ca-card space-y-2.5 rounded-2xl border border-border-subtle bg-surface p-4">
                <h3 className="m-0 text-base font-bold text-ink">
                  {t('ask.reviewBeforeCallHeading')}
                </h3>
                <ul className="m-0 list-disc space-y-2 pl-5 text-sm text-ink">
                  <li>{t('ask.reviewAutomatedDisclosure')}</li>
                  <li>{t('ask.reviewPrivateByDefault')}</li>
                  <li className="font-semibold">{t('warnings.callRetention')}</li>
                </ul>
              </div>

              {reviewSevereAllergy ? (
                <aside
                  aria-label={t('warnings.importantNotice')}
                  className="ca-card flex items-start gap-3 rounded-2xl border border-unknown-text/35 bg-unknown px-4 py-3 text-unknown-text"
                >
                  <InfoIcon size={20} className="mt-0.5 shrink-0" />
                  <p className="m-0 text-sm font-semibold">{t('warnings.emergencyMedication')}</p>
                </aside>
              ) : null}

              <div className="flex flex-col gap-3 pt-2 pb-[env(safe-area-inset-bottom)] sm:flex-row sm:items-center">
                <Button
                  variant="primary"
                  fullWidth
                  disabled={!canCall || startCallMutation.isPending}
                  onClick={handleStartCall}
                >
                  <PhoneIcon size={20} />
                  <span>
                    {startCallMutation.isPending
                      ? t('ask.startingCallButton')
                      : t('ask.startCallButton')}
                  </span>
                </Button>
                <Button
                  variant="secondary"
                  fullWidth
                  disabled={startCallMutation.isPending || hasUnresolvedStart}
                  onClick={() => {
                    setSubmitError(null)
                    dispatch({ type: 'back_to_form' })
                  }}
                >
                  {t('ask.editQuestionsButton')}
                </Button>
              </div>
            </section>
          )
        })()
      )}
    </div>
  )
}

export default AskRestaurantScreen
