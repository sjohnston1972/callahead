import {
  type Language,
  type SessionResponse,
  type StartCallRequest,
  type Topic,
} from '@callahead/contract'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useReducer, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import {
  ApiError,
  getAuthEpoch,
  getRestaurant,
  getSession,
  queryKeys,
  startCall,
  useSessionQuery,
} from '../../api'
import { useCallSessionMemory } from '../../app/CallSessionMemoryContext'
import { useExploreState } from '../../app/ExploreStateContext'
import { usePreferences } from '../../app/PreferencesContext'
import { formatWait, isWithin14Days } from '../../lib/format'
import { type BookingFieldRefs } from '../booking/BookingFields'
import {
  createInitialBookingDraft,
  generateDefaultBookingNote,
  getDefaultBookingDateTime,
  resolveBookingDateTimeErrorField,
  type BookingFieldErrors,
  type BookingFieldKey,
  type BookingFormDraft,
} from '../booking/bookingForm'
import { askDraftReducer, createInitialAskState } from './askReducer'

class OfflineMutationError extends Error {
  constructor() {
    super('Browser is offline')
    this.name = 'OfflineMutationError'
  }
}

export function useAskDraft({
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
    askPreselect && askPreselect.branchId === id
      ? askPreselect.topics
      : exploreState.topics.length > 0
        ? exploreState.topics
        : [...savedNeeds]

  const [featured] = useState(initialTopics)
  const hadInitialTopicsRef = useRef(initialTopics.length > 0 || askPreselect?.branchId === id)
  const seededSavedNeedsRef = useRef(false)
  const [changing, setChanging] = useState(false)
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
    callsDisabled?: boolean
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
          if (error.code === 'do_not_call') {
            setSubmitError({ message: t('ask.startDoNotCall'), requiresSignIn: false })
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
            if (vars.payload.customQuestion && /question|contact|name/i.test(msg)) {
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
            if (vars.payload.booking && /date|time|past|soon|later|90/i.test(msg)) {
              dispatch({ type: 'back_to_form' })
              const targetField: BookingFieldKey = resolveBookingDateTimeErrorField(
                vars.payload.booking,
                branch?.timeZone ?? 'Europe/Lisbon',
                msg,
              )
              setBookingErrors({ [targetField]: msg })
              setBookingFocusField(targetField)
              setBookingFocusCount((c) => c + 1)
              return
            }
          }
          if (error.code === 'conflict') {
            void getSession()
              .then((freshSession) => {
                if (getAuthEpoch() !== vars.startedEpoch) return
                queryClient.setQueryData(queryKeys.session(), freshSession)
                if (freshSession.activeCallId) {
                  setSubmitError(null)
                } else {
                  setSubmitError({
                    message: t('ask.startRestaurantBusy'),
                    requiresSignIn: false,
                  })
                }
              })
              .catch(() => {
                if (getAuthEpoch() !== vars.startedEpoch) return
                setSubmitError({ message: t('ask.startFailedGeneric'), requiresSignIn: false })
                void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
              })
            return
          }
          if (error.code === 'restaurant_limit') {
            setSubmitError({ message: t('ask.startRestaurantLimit'), requiresSignIn: false })
            return
          }
          if (error.code === 'daily_cap_reached') {
            setSubmitError({ message: t('ask.reasonDailyCap'), requiresSignIn: false })
            void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
            return
          }
          if (error.code === 'quota_reached') {
            setSubmitError({ message: t('ask.startQuotaReached'), requiresSignIn: false })
            void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
            return
          }
          if (error.code === 'rate_limited' && error.retryAfterSeconds) {
            setSubmitError({
              message: t('ask.startRateLimited', { wait: formatWait(error.retryAfterSeconds) }),
              requiresSignIn: false,
            })
            return
          }
          if (error.code === 'calls_disabled') {
            setSubmitError({
              message: t('ask.startCallsDisabled'),
              requiresSignIn: false,
              callsDisabled: true,
            })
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

  return {
    t,
    exploreState,
    savedNeeds,
    setAskPreselect,
    unresolvedStart,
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
    setValidationFocusCount,
    customQuestionError,
    setCustomQuestionError,
    bookingDraft,
    setBookingDraft,
    bookingErrors,
    setBookingErrors,
    setBookingFocusField,
    setBookingFocusCount,
    submitError,
    setSubmitError,
    checkingActiveCall,
    reviewHeadingRef,
    validationRef,
    customQuestionInputRef,
    bookingFieldRefs,
    idempotencyRef,
    isStartingRef,
    branchQuery,
    session,
    branch,
    recentCheckWithin14Days,
    reconcileSessionAfterAmbiguity,
    startCallMutation,
  }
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
