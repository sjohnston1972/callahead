import { API_BASE, MagicLinkRequestSchema } from '@callahead/contract'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useSearchParams } from 'react-router'
import {
  ApiError,
  getCsrfToken,
  getSession,
  parseReturnTo,
  queryKeys,
  refreshSession,
  requestMagicLink,
  useSessionQuery,
} from '../../api'
import { isMocksEnabled } from '../../app/env'
import { useSignOut } from '../../app/useSignOut'
import { Button, ErrorNotice, InfoIcon, LinkButton } from '../../ui'
import { formatWait } from '../../lib/format'

function getResendWaitSeconds(): number {
  const g = globalThis as { __CALLAHEAD_FAST_MOCKS__?: boolean }
  if (import.meta.env.MODE === 'test' || g.__CALLAHEAD_FAST_MOCKS__ === true) {
    return 1
  }
  return 30
}

export function SignInScreen() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [searchParams] = useSearchParams()
  const returnTo = parseReturnTo(searchParams.get('returnTo'))

  const sessionQuery = useSessionQuery()
  const signOutMutation = useSignOut()

  const [step, setStep] = useState<'form' | 'sent'>('form')
  const [email, setEmail] = useState('')
  const [sentEmail, setSentEmail] = useState('')
  const [validationError, setValidationError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [resendCooldown, setResendCooldown] = useState(0)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [checkingSession, setCheckingSession] = useState(false)
  const [mockVerifying, setMockVerifying] = useState(false)

  const emailInputRef = useRef<HTMLInputElement>(null)
  const sentHeadingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (step === 'sent') {
      sentHeadingRef.current?.focus()
    }
  }, [step])

  // Cooldown timer for "Send link again"
  useEffect(() => {
    if (resendCooldown <= 0) return
    const timer = window.setTimeout(() => {
      setResendCooldown((prev) => Math.max(0, prev - 1))
    }, 1000)
    return () => window.clearTimeout(timer)
  }, [resendCooldown])

  const checkSignedInStatus = useCallback(
    async (silent = false) => {
      if (!silent) {
        setCheckingSession(true)
        setStatusMessage(null)
      }
      try {
        const fresh = await getSession()
        queryClient.setQueryData(queryKeys.session(), fresh)
        if (fresh.user && !fresh.user.isDemo) {
          // Never auto-start any action on returnTo: simply navigate to the safe local path.
          void navigate(returnTo, { replace: true })
          return
        }
        if (!silent) {
          setStatusMessage(t('signIn.notSignedInYet'))
        }
      } catch {
        if (!silent) {
          setStatusMessage(t('signIn.checkStatusError'))
        }
      } finally {
        if (!silent) {
          setCheckingSession(false)
        }
      }
    },
    [navigate, queryClient, returnTo, t],
  )

  // Check session when returning to the tab after opening the magic link email.
  useEffect(() => {
    if (step !== 'sent') return
    const handleFocus = () => {
      void checkSignedInStatus(true)
    }
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkSignedInStatus(true)
      }
    }
    window.addEventListener('focus', handleFocus)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      window.removeEventListener('focus', handleFocus)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [checkSignedInStatus, step])

  const magicLinkMutation = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async (targetEmail: string) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error('offline')
      }
      await requestMagicLink({ email: targetEmail, returnTo })
    },
    onMutate: () => {
      setSubmitError(null)
      setStatusMessage(null)
    },
    onSuccess: (_data, targetEmail) => {
      setSentEmail(targetEmail)
      setStep('sent')
      setResendCooldown(getResendWaitSeconds())
    },
    onError: (error) => {
      if (error instanceof Error && error.message === 'offline') {
        setSubmitError(t('signIn.offlineError'))
        return
      }
      if (error instanceof ApiError) {
        if (error.code === 'rate_limited' && error.retryAfterSeconds) {
          setSubmitError(t('signIn.rateLimited', { wait: formatWait(error.retryAfterSeconds) }))
          return
        }
        if (error.status === 403 && error.sessionRefreshed) {
          setSubmitError(t('errors.sessionRefreshedRetry'))
          return
        }
        if (error.code === 'invalid_request') {
          setSubmitError(t('signIn.invalidEmail'))
          return
        }
      }
      setSubmitError(t('signIn.sendError'))
    },
  })

  async function handleSubmitEmail(event: React.FormEvent) {
    event.preventDefault()
    setValidationError(null)
    setSubmitError(null)

    const trimmed = email.trim()
    const parsed = MagicLinkRequestSchema.safeParse({ email: trimmed, returnTo })
    if (!parsed.success) {
      setValidationError(t('signIn.invalidEmail'))
      emailInputRef.current?.focus()
      return
    }

    if (!sessionQuery.isSuccess || !getCsrfToken()) {
      try {
        const fresh = await refreshSession()
        queryClient.setQueryData(queryKeys.session(), fresh)
      } catch {
        setSubmitError(t('errors.sessionInitFailed'))
        return
      }
    }

    magicLinkMutation.mutate(trimmed)
  }

  function handleResend() {
    if (resendCooldown > 0 || magicLinkMutation.isPending || !sentEmail) return
    magicLinkMutation.mutate(sentEmail)
  }

  async function handleCompleteMockSignIn() {
    if (!isMocksEnabled || mockVerifying) return
    setMockVerifying(true)
    setSubmitError(null)
    try {
      // Match the real server flow: GET renders the confirmation page without consuming the token,
      // then POST consumes the single-use token and redirects to returnTo.
      const pageResponse = await fetch(`${API_BASE}/auth/verify?mockLatest=1`, {
        method: 'GET',
        headers: { Accept: 'text/html' },
        credentials: 'same-origin',
      })
      if (!pageResponse.ok) {
        setSubmitError(t('signIn.mockLinkExpired'))
        return
      }
      const verifyResponse = await fetch(`${API_BASE}/auth/verify?mockLatest=1`, {
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'manual',
      })
      if (verifyResponse.status >= 400) {
        setSubmitError(t('signIn.mockLinkExpired'))
        return
      }
      const fresh = await getSession()
      queryClient.setQueryData(queryKeys.session(), fresh)
      queryClient.removeQueries({ queryKey: ['calls'] })
      queryClient.removeQueries({ queryKey: ['preferences'] })
      void navigate(returnTo, { replace: true })
    } catch {
      setSubmitError(t('signIn.checkStatusError'))
    } finally {
      setMockVerifying(false)
    }
  }

  const user = sessionQuery.data?.user ?? null

  if (sessionQuery.isPending) {
    return (
      <div className="mx-auto max-w-[680px] px-5 pt-5">
        <h1 tabIndex={-1} data-route-loading="true" className="m-0">
          {t('signIn.heading')}
        </h1>
        <p className="mt-4 text-base text-ink-secondary">{t('common.loading')}</p>
      </div>
    )
  }

  if (user && step === 'form') {
    const accountLabel = user.isDemo
      ? t('auth.demoSessionLabel')
      : user.email
        ? t('auth.signedInAs', { email: user.email })
        : t('auth.signedInGeneric')

    return (
      <div className="mx-auto max-w-[680px] px-5 pb-10">
        <h1 tabIndex={-1} className="m-0">
          {t('signIn.heading')}
        </h1>

        <section className="ca-card mt-5 space-y-4 rounded-2xl border border-border-subtle bg-surface p-5">
          <p className="m-0 text-base font-bold text-ink">{accountLabel}</p>
          <p className="m-0 text-sm text-ink-secondary">{t('signIn.alreadySignedInBody')}</p>

          <div className="flex flex-wrap gap-3 pt-1">
            {user.isDemo && returnTo === '/' ? (
              <LinkButton to="/demo" variant="primary">
                {t('ask.goToDemoLink')}
              </LinkButton>
            ) : (
              <LinkButton to={returnTo} variant="primary">
                {returnTo === '/' ? t('placeholders.backToExplore') : t('signIn.continueToPage')}
              </LinkButton>
            )}
            <Button
              variant="secondary"
              disabled={signOutMutation.isPending}
              onClick={() => signOutMutation.mutate()}
            >
              {signOutMutation.isPending ? t('auth.signingOut') : t('auth.signOut')}
            </Button>
          </div>
        </section>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-[680px] px-5 pb-10">
      <h1 tabIndex={-1} className="m-0">
        {t('signIn.heading')}
      </h1>

      {step === 'form' ? (
        <section className="ca-card mt-5 flex flex-col gap-5 rounded-2xl border border-border-subtle bg-surface p-5">
          <p className="m-0 text-base leading-relaxed text-ink">{t('signIn.intro')}</p>

          {returnTo !== '/' ? (
            <div className="flex items-start gap-2.5 rounded-xl bg-surface-subtle px-3.5 py-2.5 text-sm text-ink-secondary">
              <InfoIcon size={18} className="mt-0.5 shrink-0" />
              <p className="m-0">{t('signIn.returnNotice')}</p>
            </div>
          ) : null}

          {submitError ? (
            <ErrorNotice title={t('signIn.errorTitle')} message={submitError} />
          ) : null}

          <form onSubmit={handleSubmitEmail} noValidate className="flex flex-col gap-5">
            <div className="pt-1">
              <label htmlFor="sign-in-email" className="mb-2 block text-sm font-bold text-ink">
                {t('signIn.emailLabel')}
              </label>
              <input
                ref={emailInputRef}
                id="sign-in-email"
                type="email"
                inputMode="email"
                autoComplete="email"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value)
                  if (validationError) setValidationError(null)
                }}
                placeholder={t('signIn.emailPlaceholder')}
                aria-invalid={validationError ? 'true' : undefined}
                aria-describedby={validationError ? 'sign-in-email-error' : 'sign-in-email-hint'}
                className="min-h-12 w-full rounded-xl border border-border-control bg-canvas px-4 py-2.5 text-base text-ink placeholder:text-ink-secondary"
              />
              <p id="sign-in-email-hint" className="mt-1.5 mb-0 text-sm text-ink-secondary">
                {t('signIn.emailHint')}
              </p>
              {validationError ? (
                <p
                  id="sign-in-email-error"
                  role="alert"
                  className="mt-1.5 mb-0 text-sm font-bold text-destructive"
                >
                  {validationError}
                </p>
              ) : null}
            </div>

            <div className="flex flex-wrap gap-3">
              <Button
                type="submit"
                variant="primary"
                fullWidth
                disabled={magicLinkMutation.isPending}
              >
                {magicLinkMutation.isPending ? t('signIn.sendingLink') : t('signIn.sendLinkButton')}
              </Button>
            </div>
          </form>
        </section>
      ) : (
        <section
          aria-labelledby="check-email-heading"
          className="ca-card mt-5 space-y-4 rounded-2xl border border-border-subtle bg-surface p-5"
        >
          <h2 id="check-email-heading" ref={sentHeadingRef} tabIndex={-1} className="m-0">
            {t('signIn.checkEmailHeading')}
          </h2>

          <p className="m-0 text-base text-ink">
            {t('signIn.checkEmailBody', { email: sentEmail })}
          </p>

          <p className="m-0 text-sm text-ink-secondary">{t('signIn.linkRules')}</p>
          <p className="m-0 text-sm text-ink-secondary">{t('signIn.returnNotice')}</p>

          {submitError ? (
            <ErrorNotice title={t('signIn.errorTitle')} message={submitError} />
          ) : null}

          {statusMessage ? (
            <p
              role="status"
              aria-live="polite"
              className="m-0 rounded-xl bg-surface-subtle px-3.5 py-2.5 text-sm font-semibold text-ink"
            >
              {statusMessage}
            </p>
          ) : null}

          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <Button
              variant="primary"
              disabled={checkingSession}
              onClick={() => void checkSignedInStatus(false)}
            >
              {checkingSession ? t('signIn.checkingStatus') : t('signIn.checkStatusButton')}
            </Button>

            <Button
              variant="secondary"
              disabled={resendCooldown > 0 || magicLinkMutation.isPending}
              onClick={handleResend}
            >
              {magicLinkMutation.isPending
                ? t('signIn.sendingLink')
                : resendCooldown > 0
                  ? t('signIn.resendWait', { seconds: resendCooldown })
                  : t('signIn.resendButton')}
            </Button>

            <Button
              variant="ghost"
              onClick={() => {
                setStep('form')
                setSubmitError(null)
                setStatusMessage(null)
              }}
            >
              {t('signIn.differentEmailButton')}
            </Button>
          </div>

          {isMocksEnabled ? (
            <div className="mt-4 space-y-2 rounded-xl border-2 border-dashed border-unknown-text/45 bg-unknown p-4 text-unknown-text">
              <p className="m-0 text-sm font-bold">{t('signIn.mockPreviewHeading')}</p>
              <p className="m-0 text-sm">{t('signIn.mockPreviewBody')}</p>
              <Button
                variant="primary"
                disabled={mockVerifying}
                onClick={() => void handleCompleteMockSignIn()}
              >
                {mockVerifying ? t('common.loading') : t('signIn.mockCompleteButton')}
              </Button>
            </div>
          ) : null}
        </section>
      )}
    </div>
  )
}

export default SignInScreen
