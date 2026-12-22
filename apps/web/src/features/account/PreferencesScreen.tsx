import {
  TOPICS,
  type Language,
  type Preferences,
  type SessionResponse,
  type Topic,
} from '@callahead/contract'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import {
  ApiError,
  buildSignInPath,
  DEFAULT_PREFERENCES,
  deleteAccount,
  getAuthEpoch,
  getSession,
  getSessionScope,
  queryKeys,
  savePreferences,
  setCsrfToken,
  useSessionQuery,
} from '../../api'
import { useCallSessionMemory } from '../../app/CallSessionMemoryContext'
import { useExploreState } from '../../app/ExploreStateContext'
import { usePreferences } from '../../app/PreferencesContext'
import {
  clearPrivateClientState,
  DELETE_ACCOUNT_MUTATION_KEY,
} from '../../app/privateStateCleanup'
import { formatLanguageName, hasSevereAllergyTopic, topicsByGroup } from '../../lib/format'
import {
  Button,
  CheckboxRow,
  Dialog,
  ErrorNotice,
  getLoadErrorMessage,
  InfoIcon,
  LinkButton,
} from '../../ui'

import { AccountLine } from '../../app/AppShell'
import { TopicIcon, SectionBand } from '../../ui'

class AccountChangedError extends Error {
  constructor() {
    super('Signed-in account changed before deletion')
    this.name = 'AccountChangedError'
  }
}
export function PreferencesScreen() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { clearAll } = useCallSessionMemory()
  const { resetPrivateExploreState } = useExploreState()
  const sessionQuery = useSessionQuery()
  const session = sessionQuery.data
  const sessionScope = getSessionScope(session)
  const user = session?.user ?? null
  const canDeleteAccount = Boolean(user && !user.isDemo)
  const deleteAccountCancelRef = useRef<HTMLButtonElement>(null)

  const {
    displayPrefs,
    setDisplayPrefs,
    resetDisplayPrefs,
    preferences: serverPrefs,
    isLoadingPreferences,
    preferencesError,
    refetchPreferences,
    setServerPreferencesCache,
  } = usePreferences()

  const [needs, setNeeds] = useState<Topic[]>([])
  const [spokenLang, setSpokenLang] = useState<Language | null>(null)
  const [readingLang, setReadingLang] = useState<Language>('en-GB')
  const [hydratedScope, setHydratedScope] = useState<string | null>(null)
  const [clearDialogOpen, setClearDialogOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<{
    userId: string
    email: string | null
  } | null>(null)
  const deleteAccountDialogOpen = Boolean(
    deleteTarget && canDeleteAccount && user?.id === deleteTarget.userId,
  )
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<{
    message: string
    requiresSignIn: boolean
  } | null>(null)
  const [deleteAccountError, setDeleteAccountError] = useState<{
    message: string
    requiresSignIn: boolean
  } | null>(null)

  // Close the delete-account dialog immediately if the signed-in account changes (including from another tab, #40).
  useEffect(() => {
    if (deleteTarget && (!canDeleteAccount || user?.id !== deleteTarget.userId)) {
      setDeleteTarget(null)
      setDeleteAccountError({
        message: user
          ? t('preferences.deleteAccountChangedError')
          : t('preferences.deleteAccountSignedOutError'),
        requiresSignIn: false,
      })
    }
  }, [canDeleteAccount, deleteTarget, t, user])

  // Hydrate account form state when server preferences load for the active session scope.
  useEffect(() => {
    if (!user) {
      setNeeds([])
      setSpokenLang(null)
      setReadingLang('en-GB')
      setHydratedScope(null)
      return
    }
    if (!serverPrefs) return
    if (hydratedScope === sessionScope) return
    setNeeds([...serverPrefs.needs])
    setSpokenLang(serverPrefs.spokenLang)
    setReadingLang(serverPrefs.readingLang)
    setHydratedScope(sessionScope)
  }, [hydratedScope, serverPrefs, sessionScope, user])

  const saveMutation = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async (vars: { nextPrefs: Preferences; startedEpoch: number }) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('offline')
      }
      return savePreferences(vars.nextPrefs)
    },
    onMutate: () => {
      setSaveError(null)
      setStatusMessage(null)
    },
    onSuccess: (saved, vars) => {
      if (getAuthEpoch() !== vars.startedEpoch) return
      setServerPreferencesCache(saved)
      setNeeds([...saved.needs])
      setSpokenLang(saved.spokenLang)
      setReadingLang(saved.readingLang)
      setStatusMessage(t('preferences.savedSuccess'))
    },
    onError: (error, vars) => {
      if (getAuthEpoch() !== vars.startedEpoch) return
      if (error instanceof Error && error.message === 'offline') {
        setSaveError({ message: t('preferences.offlineError'), requiresSignIn: false })
        return
      }
      if (error instanceof ApiError) {
        if (error.status === 401 || error.code === 'sign_in_required') {
          setSaveError({ message: t('errors.signInRequired'), requiresSignIn: true })
          return
        }
        if (error.status === 403 && error.sessionRefreshed) {
          setSaveError({ message: t('errors.sessionRefreshedRetry'), requiresSignIn: false })
          return
        }
      }
      setSaveError({ message: t('preferences.saveError'), requiresSignIn: false })
    },
  })

  const clearMutation = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async (startedEpoch: number) => {
      if (!user) {
        resetDisplayPrefs()
        return { cleared: null as Preferences | null, startedEpoch }
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('offline')
      }
      const cleared = await savePreferences(DEFAULT_PREFERENCES)
      return { cleared, startedEpoch }
    },
    onMutate: () => {
      setSaveError(null)
      setStatusMessage(null)
    },
    onSuccess: ({ cleared, startedEpoch }) => {
      if (getAuthEpoch() !== startedEpoch) return
      setClearDialogOpen(false)
      if (cleared) {
        setServerPreferencesCache(cleared)
        setNeeds([])
        setSpokenLang(null)
        setReadingLang('en-GB')
        setStatusMessage(t('preferences.clearedSuccess'))
      } else {
        setStatusMessage(t('preferences.guestClearedSuccess'))
      }
    },
    onError: (error, startedEpoch) => {
      if (getAuthEpoch() !== startedEpoch) return
      setClearDialogOpen(false)
      if (error instanceof Error && error.message === 'offline') {
        setSaveError({ message: t('preferences.offlineError'), requiresSignIn: false })
        return
      }
      if (
        error instanceof ApiError &&
        (error.status === 401 || error.code === 'sign_in_required')
      ) {
        setSaveError({ message: t('errors.signInRequired'), requiresSignIn: true })
        return
      }
      setSaveError({ message: t('preferences.saveError'), requiresSignIn: false })
    },
  })

  const deleteAccountMutation = useMutation({
    mutationKey: DELETE_ACCOUNT_MUTATION_KEY,
    networkMode: 'always',
    retry: false,
    mutationFn: async (vars: { expectedUserId: string; startedEpoch: number }) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('offline')
      }
      // Ask the server for the current session right before deleting and stop if it is another account (#40).
      const freshSession = await getSession()
      if (
        !freshSession.user ||
        freshSession.user.isDemo ||
        freshSession.user.id !== vars.expectedUserId
      ) {
        throw new AccountChangedError()
      }
      await deleteAccount()
      return vars.startedEpoch
    },
    onMutate: () => {
      setDeleteAccountError(null)
      setStatusMessage(null)
    },
    onSuccess: async (startedEpoch) => {
      if (getAuthEpoch() !== startedEpoch) return
      setDeleteTarget(null)
      setCsrfToken(null)
      clearPrivateClientState(queryClient, {
        clearCallMemory: clearAll,
        resetExplore: resetPrivateExploreState,
      })
      const epochAfterDelete = getAuthEpoch()

      queryClient.setQueryData<SessionResponse>(queryKeys.session(), (current) => {
        if (!current) return current
        return {
          ...current,
          user: null,
          activeCallId: null,
          calling: {
            allowed: false,
            reason: 'sign_in_required',
            quota: null,
          },
        }
      })

      try {
        const guestSession = await getSession()
        if (getAuthEpoch() === epochAfterDelete) {
          queryClient.setQueryData(queryKeys.session(), guestSession)
        }
      } catch {
        void queryClient.invalidateQueries({ queryKey: queryKeys.session() })
      }

      void navigate('/', { replace: true, state: { flashNotice: 'account_deleted' } })
    },
    onError: (error, vars) => {
      setDeleteTarget(null)
      if (error instanceof AccountChangedError) {
        setDeleteAccountError({
          message: t('preferences.deleteAccountChangedError'),
          requiresSignIn: false,
        })
        return
      }
      if (getAuthEpoch() !== vars.startedEpoch) return
      if (
        (error instanceof Error && error.message === 'offline') ||
        (typeof navigator !== 'undefined' && navigator.onLine === false)
      ) {
        setDeleteAccountError({ message: t('errors.offlineBody'), requiresSignIn: false })
        return
      }
      if (error instanceof ApiError) {
        if (error.status === 401 || error.code === 'sign_in_required') {
          setDeleteAccountError({ message: t('errors.signInRequired'), requiresSignIn: true })
          return
        }
        if (error.status === 403 || error.code === 'not_allowed') {
          setDeleteAccountError({
            message: error.sessionRefreshed
              ? t('errors.sessionRefreshedRetry')
              : t('errors.forbidden'),
            requiresSignIn: false,
          })
          return
        }
        if (error.status === 409 || error.code === 'conflict') {
          setDeleteAccountError({
            message: t('preferences.deleteAccountConflictError'),
            requiresSignIn: false,
          })
          return
        }
        setDeleteAccountError({
          message: t('preferences.deleteAccountError'),
          requiresSignIn: false,
        })
        return
      }
      if (error instanceof TypeError) {
        setDeleteAccountError({
          message: t('errors.connectionFailedBody'),
          requiresSignIn: false,
        })
        return
      }
      setDeleteAccountError({
        message: t('preferences.deleteAccountError'),
        requiresSignIn: false,
      })
    },
    onSettled: (_data, error) => {
      if (!error) {
        queueMicrotask(() => {
          const cache = queryClient.getMutationCache()
          for (const m of cache.getAll()) {
            if (
              m.options.mutationKey?.[0] === DELETE_ACCOUNT_MUTATION_KEY[0] &&
              m.options.mutationKey?.[1] === DELETE_ACCOUNT_MUTATION_KEY[1]
            ) {
              cache.remove(m)
            }
          }
        })
      }
    },
  })

  function handleSaveAccountPreferences(event: React.FormEvent) {
    event.preventDefault()
    if (!user || saveMutation.isPending) return
    saveMutation.mutate({
      nextPrefs: {
        needs,
        spokenLang,
        readingLang,
        textSize: displayPrefs.textSize,
        contrast: displayPrefs.contrast,
      },
      startedEpoch: getAuthEpoch(),
    })
  }

  function handleTextSizeChange(textSize: Preferences['textSize']) {
    setDisplayPrefs({ textSize })
    setStatusMessage(t('preferences.displayAppliedNotice'))
  }

  function handleContrastChange(contrast: Preferences['contrast']) {
    setDisplayPrefs({ contrast })
    setStatusMessage(t('preferences.displayAppliedNotice'))
  }

  const groupedTopics = topicsByGroup()
  const severeAllergySelected = hasSevereAllergyTopic(needs)
  const spokenLanguages: readonly Language[] = session?.languages.spoken ?? [
    'pt-PT',
    'es-ES',
    'fr-FR',
    'en-GB',
  ]
  const readingLanguages: readonly Language[] = session?.languages.reading ?? [
    'en-GB',
    'pt-PT',
    'es-ES',
    'fr-FR',
  ]

  return (
    <div className="mx-auto max-w-[680px] px-5 pt-5 pb-10">
      <h1 tabIndex={-1} className="m-0">
        {t('preferences.heading')}
      </h1>
      <section className="mt-3 md:hidden">
        <SectionBand>{t('layout.account')}</SectionBand>
        <AccountLine mobile />
      </section>

      {/* Plain explanation of what is told to restaurant staff */}
      <aside
        aria-label={t('preferences.staffSharingHeading')}
        className="ca-card mt-4 flex items-start gap-2.5 rounded-2xl border border-border-subtle bg-surface p-4 text-sm text-ink-secondary"
      >
        <InfoIcon size={18} className="mt-0.5 shrink-0 text-ink" />
        <div className="space-y-1">
          <p className="m-0 font-bold text-ink">{t('preferences.staffSharingHeading')}</p>
          <p className="m-0">{t('preferences.staffSharingBody')}</p>
        </div>
      </aside>

      {statusMessage ? (
        <div
          role="status"
          aria-live="polite"
          className="ca-card mt-4 rounded-2xl border border-action/40 bg-surface px-4 py-3 text-sm font-semibold text-ink"
        >
          {statusMessage}
        </div>
      ) : null}

      {saveError ? (
        <div className="mt-4">
          <ErrorNotice
            title={t('preferences.errorTitle')}
            message={saveError.message}
            action={
              saveError.requiresSignIn ? (
                <LinkButton to={buildSignInPath('/preferences')} variant="primary">
                  {t('common.signIn')}
                </LinkButton>
              ) : undefined
            }
          />
        </div>
      ) : null}

      {/* Display settings: available to BOTH guests and signed-in users, applied immediately everywhere */}
      <section aria-labelledby="display-settings-heading" className="mt-6 flex flex-col gap-2">
        <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
          <h2 id="display-settings-heading" className="m-0">
            {t('preferences.displayHeading')}
          </h2>
        </div>

        <p className="m-0 text-sm text-ink-secondary">
          {user ? t('preferences.displaySignedInHint') : t('preferences.displayGuestHint')}
        </p>

        {/* Text size */}
        <fieldset className="ca-card flex flex-col gap-2.5 rounded-2xl border border-border-subtle bg-surface p-4">
          <legend className="px-1 text-base font-bold text-ink">
            {t('preferences.textSizeHeading')}
          </legend>
          {(
            [
              { value: 'standard', label: t('preferences.textSizeStandard') },
              { value: 'large', label: t('preferences.textSizeLarge') },
              { value: 'extra_large', label: t('preferences.textSizeExtraLarge') },
            ] as const
          ).map((option) => {
            const checked = displayPrefs.textSize === option.value
            return (
              <label
                key={option.value}
                htmlFor={`pref-text-size-${option.value}`}
                className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2.5 transition-colors ${
                  checked
                    ? 'ca-selected border-selected-text/40 bg-selected text-selected-text'
                    : 'border-border-subtle bg-canvas text-ink hover:bg-surface-subtle'
                }`}
              >
                <input
                  id={`pref-text-size-${option.value}`}
                  type="radio"
                  name="textSize"
                  value={option.value}
                  checked={checked}
                  onChange={() => handleTextSizeChange(option.value)}
                  className="h-5 w-5 shrink-0 accent-action"
                />
                <span className="text-base font-semibold">{option.label}</span>
              </label>
            )
          })}
        </fieldset>

        {/* Contrast */}
        <fieldset className="ca-card flex flex-col gap-2.5 rounded-2xl border border-border-subtle bg-surface p-4">
          <legend className="px-1 text-base font-bold text-ink">
            {t('preferences.contrastHeading')}
          </legend>
          {(
            [
              {
                value: 'standard',
                label: t('preferences.contrastStandard'),
                description: t('preferences.contrastStandardHint'),
              },
              {
                value: 'high',
                label: t('preferences.contrastHigh'),
                description: t('preferences.contrastHighHint'),
              },
            ] as const
          ).map((option) => {
            const checked = displayPrefs.contrast === option.value
            return (
              <label
                key={option.value}
                htmlFor={`pref-contrast-${option.value}`}
                className={`flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-2.5 transition-colors ${
                  checked
                    ? 'ca-selected border-selected-text/40 bg-selected text-selected-text'
                    : 'border-border-subtle bg-canvas text-ink hover:bg-surface-subtle'
                }`}
              >
                <input
                  id={`pref-contrast-${option.value}`}
                  type="radio"
                  name="contrast"
                  value={option.value}
                  checked={checked}
                  onChange={() => handleContrastChange(option.value)}
                  className="mt-1 h-5 w-5 shrink-0 accent-action"
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-base font-semibold">{option.label}</span>
                  <span className="block text-sm opacity-90">{option.description}</span>
                </span>
              </label>
            )
          })}
        </fieldset>
      </section>

      {/* Account preferences (needs & languages) */}
      <section aria-labelledby="account-prefs-heading" className="mt-6 space-y-4">
        <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
          <h2 id="account-prefs-heading" className="m-0">
            {t('preferences.accountHeading')}
          </h2>
        </div>

        {sessionQuery.isPending || isLoadingPreferences ? (
          <p className="text-base text-ink-secondary">{t('common.loading')}</p>
        ) : !user ? (
          <div className="ca-card space-y-3 rounded-2xl border border-border-subtle bg-surface p-5">
            <p className="m-0 text-base font-semibold text-ink">
              {t('preferences.guestNeedsTitle')}
            </p>
            <p className="m-0 text-sm text-ink-secondary">{t('preferences.guestNeedsBody')}</p>
            <div>
              <LinkButton to={buildSignInPath('/preferences')} variant="primary">
                {t('common.signIn')}
              </LinkButton>
            </div>
          </div>
        ) : preferencesError ? (
          <ErrorNotice
            title={t('preferences.loadErrorTitle')}
            message={getLoadErrorMessage(preferencesError, t, t('preferences.loadErrorBody'))}
            onRetry={() => {
              void refetchPreferences()
            }}
          />
        ) : (
          <form onSubmit={handleSaveAccountPreferences} noValidate className="space-y-6">
            {/* Languages */}
            <div className="ca-card space-y-4 rounded-2xl border border-border-subtle bg-surface p-4">
              <h3 className="m-0 text-base font-bold text-ink">
                {t('preferences.languagesHeading')}
              </h3>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="min-w-0">
                  <label
                    htmlFor="pref-spoken-lang"
                    className="mb-1 block text-sm font-bold text-ink"
                  >
                    {t('preferences.spokenLangLabel')}
                  </label>
                  <select
                    id="pref-spoken-lang"
                    value={spokenLang ?? ''}
                    onChange={(event) => {
                      const val = event.target.value
                      setSpokenLang(val ? (val as Language) : null)
                    }}
                    className="min-h-12 w-full rounded-xl border border-border-control bg-canvas px-3 py-2 text-base font-semibold text-ink"
                  >
                    <option value="">{t('preferences.spokenLangAuto')}</option>
                    {spokenLanguages.map((lang) => (
                      <option key={lang} value={lang}>
                        {formatLanguageName(lang)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="min-w-0">
                  <label
                    htmlFor="pref-reading-lang"
                    className="mb-1 block text-sm font-bold text-ink"
                  >
                    {t('preferences.readingLangLabel')}
                  </label>
                  <select
                    id="pref-reading-lang"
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
            </div>

            {/* Saved needs */}
            <div className="space-y-4">
              <p className="m-0 text-sm text-ink-secondary">{t('preferences.needsHelper')}</p>

              {severeAllergySelected ? (
                <aside
                  aria-label={t('warnings.importantNotice')}
                  className="ca-card flex items-start gap-3 rounded-2xl border border-unknown-text/35 bg-unknown px-4 py-3 text-unknown-text"
                >
                  <InfoIcon size={20} className="mt-0.5 shrink-0" />
                  <p className="m-0 text-sm font-semibold">{t('warnings.emergencyMedication')}</p>
                </aside>
              ) : null}

              <div className="flex flex-col">
                {groupedTopics.map(({ group, topics }) => (
                  <details key={group}>
                    <summary>
                      {t(`topicGroups.${group}`)} (
                      {topics.filter((topic) => needs.includes(topic)).length})
                    </summary>
                    <fieldset className="ca-card flex flex-col gap-2 rounded-2xl border border-border-subtle bg-surface p-4">
                      <legend className="sr-only">{t(`topicGroups.${group}`)}</legend>
                      <div className="flex flex-col gap-2">
                        {topics.map((topic) => (
                          <CheckboxRow
                            key={topic}
                            icon={<TopicIcon topic={topic} />}
                            id={`pref-need-${topic}`}
                            label={TOPICS[topic].label}
                            checked={needs.includes(topic)}
                            onChange={() => {
                              setStatusMessage(null)
                              setNeeds((prev) =>
                                prev.includes(topic)
                                  ? prev.filter((item) => item !== topic)
                                  : [...prev, topic],
                              )
                            }}
                          />
                        ))}
                      </div>
                    </fieldset>
                  </details>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-3 sm:flex-row">
              <Button type="submit" variant="primary" fullWidth disabled={saveMutation.isPending}>
                {saveMutation.isPending
                  ? t('preferences.savingButton')
                  : t('preferences.saveButton')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                fullWidth
                disabled={saveMutation.isPending || clearMutation.isPending}
                onClick={() => setClearDialogOpen(true)}
              >
                {t('preferences.clearButton')}
              </Button>
            </div>
          </form>
        )}

        {/* Guests can still clear browser display preferences (asks first) */}
        {!user && !sessionQuery.isPending ? (
          <div className="pt-2">
            <Button
              variant="secondary"
              disabled={clearMutation.isPending}
              onClick={() => setClearDialogOpen(true)}
            >
              {t('preferences.clearButton')}
            </Button>
          </div>
        ) : null}
      </section>

      {/* Delete account: only for signed-in non-demo accounts (keep error visible if account just changed) */}
      {canDeleteAccount || deleteAccountError ? (
        <section aria-labelledby="delete-account-heading" className="mt-8 space-y-3">
          <div className="ca-band rounded-xl bg-section-band px-4 py-2.5">
            <h2 id="delete-account-heading" className="m-0">
              {t('preferences.deleteAccountHeading')}
            </h2>
          </div>

          {deleteAccountError ? (
            <ErrorNotice
              title={t('preferences.deleteAccountErrorTitle')}
              message={deleteAccountError.message}
              action={
                deleteAccountError.requiresSignIn ? (
                  <LinkButton to={buildSignInPath('/preferences')} variant="primary">
                    {t('common.signIn')}
                  </LinkButton>
                ) : undefined
              }
            />
          ) : null}

          {canDeleteAccount ? (
            <div className="ca-card space-y-3 rounded-2xl border border-border-subtle bg-surface p-4">
              <p className="m-0 text-sm text-ink-secondary">{t('preferences.deleteAccountHint')}</p>
              <div>
                <Button
                  variant="secondary"
                  aria-disabled={deleteAccountMutation.isPending || undefined}
                  onClick={() => {
                    if (deleteAccountMutation.isPending || !user || user.isDemo) return
                    setDeleteAccountError(null)
                    setDeleteTarget({ userId: user.id, email: user.email })
                  }}
                >
                  {t('preferences.deleteAccountButton')}
                </Button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      <Dialog
        open={clearDialogOpen}
        title={t('preferences.clearDialogTitle')}
        onClose={() => setClearDialogOpen(false)}
        footer={
          <div className="flex flex-col gap-2.5 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={() => setClearDialogOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={clearMutation.isPending}
              onClick={() => clearMutation.mutate(getAuthEpoch())}
            >
              {clearMutation.isPending
                ? t('preferences.clearingButton')
                : t('preferences.clearConfirmButton')}
            </Button>
          </div>
        }
      >
        <p className="m-0 text-base text-ink">
          {user ? t('preferences.clearDialogBodySignedIn') : t('preferences.clearDialogBodyGuest')}
        </p>
      </Dialog>

      <Dialog
        open={deleteAccountDialogOpen}
        title={t('preferences.deleteAccountDialogTitle')}
        dismissible={!deleteAccountMutation.isPending}
        initialFocusRef={deleteAccountCancelRef}
        onClose={() => {
          if (!deleteAccountMutation.isPending) {
            setDeleteTarget(null)
          }
        }}
        footer={
          <div className="flex flex-col gap-2.5 sm:flex-row sm:justify-end">
            <Button
              ref={deleteAccountCancelRef}
              variant="secondary"
              disabled={deleteAccountMutation.isPending}
              onClick={() => setDeleteTarget(null)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={deleteAccountMutation.isPending}
              onClick={() => {
                if (!deleteTarget) return
                deleteAccountMutation.mutate({
                  expectedUserId: deleteTarget.userId,
                  startedEpoch: getAuthEpoch(),
                })
              }}
            >
              {deleteAccountMutation.isPending
                ? t('preferences.deletingAccountButton')
                : t('preferences.deleteAccountConfirmButton')}
            </Button>
          </div>
        }
      >
        <div className="space-y-3 text-base text-ink">
          {deleteTarget?.email ? (
            <p className="m-0 font-bold text-ink">
              {t('preferences.deleteAccountDialogAccount', { email: deleteTarget.email })}
            </p>
          ) : null}
          <p className="m-0">{t('preferences.deleteAccountDialogBody')}</p>
          <p className="m-0 rounded-xl border border-unknown-text/35 bg-unknown px-3.5 py-2.5 text-sm font-semibold text-unknown-text">
            {t('preferences.deleteAccountBookingWarning')}
          </p>
        </div>
      </Dialog>
    </div>
  )
}

export default PreferencesScreen
