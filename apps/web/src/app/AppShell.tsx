import { Suspense } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, NavLink, Outlet, useLocation } from 'react-router'
import { buildSignInPath, useSessionQuery } from '../api'
import {
  ArrowLeftIcon,
  BookmarkIcon,
  HandsetMark,
  InfoIcon,
  PhoneIcon,
  SearchIcon,
  SlidersIcon,
  StickyActions,
} from '../ui'
import { ActiveCallBanner } from './ActiveCallBanner'
import { isMocksEnabled } from './env'
import { ErrorBoundary } from './ErrorBoundary'
import { RouteFocusManager } from './RouteFocusManager'
import { useSignOut } from './useSignOut'

const TOP_LEVEL_PATHS = new Set(['/', '/saved', '/calls'])

export function AppShell() {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const sessionQuery = useSessionQuery()
  const isDemoUser = Boolean(sessionQuery.data?.user?.isDemo)
  const isTopLevel = TOP_LEVEL_PATHS.has(pathname)
  const isLiveCallRoute = /^\/calls\/[^/]+\/live$/.test(pathname)
  const showMobileBottomNav = isTopLevel

  const back =
    pathname.endsWith('/ask') || pathname.endsWith('/share')
      ? pathname.slice(0, pathname.lastIndexOf('/'))
      : pathname.startsWith('/calls/')
        ? '/calls'
        : '/'
  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    `inline-flex min-h-12 items-center gap-2 rounded-full px-4 py-2 text-base font-semibold no-underline transition-colors ${
      isActive ? 'ca-selected bg-selected text-selected-text' : 'text-ink hover:bg-surface-subtle'
    }`

  const mobileTabClass = ({ isActive }: { isActive: boolean }) =>
    `flex min-h-12 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-2xl px-2 py-1.5 text-center text-xs font-bold leading-tight no-underline transition-colors ${
      isActive ? 'ca-selected bg-selected text-selected-text' : 'text-ink hover:bg-surface-subtle'
    }`

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <a href="#main-content" className="skip-link">
        {t('nav.skipToMain')}
      </a>

      <RouteFocusManager />

      <header
        className={
          isLiveCallRoute
            ? 'z-30 md:border-b border-border-subtle bg-canvas'
            : 'z-30 md:border-b border-border-subtle bg-canvas/95 backdrop-blur-xs md:sticky md:top-0'
        }
      >
        {isMocksEnabled ? (
          <div className="border-b border-unknown-text/20 bg-unknown px-4 py-1 text-center text-xs font-bold text-unknown-text">
            <span className="inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5">
              <span className="inline-flex items-center gap-1.5">
                <InfoIcon size={14} />
                <span>{t('brand.demoData')}</span>
              </span>
            </span>
          </div>
        ) : null}

        <div
          data-testid="header-row"
          className="mx-auto flex min-h-16 max-w-[1200px] items-center gap-1 px-3 md:flex-wrap md:justify-between md:px-5"
        >
          <div
            className={
              isTopLevel ? 'flex min-w-0 items-center' : 'task-brand flex min-w-0 items-center'
            }
          >
            {!isTopLevel ? (
              <Link
                to={back}
                aria-label={back === '/' ? t('nav.backToExplore') : t('layout.back')}
                className="inline-flex min-h-12 min-w-12 shrink-0 items-center justify-center rounded-full text-ink hover:bg-surface-subtle"
              >
                <ArrowLeftIcon size={22} />
              </Link>
            ) : null}

            <Link
              to="/"
              className="inline-flex min-h-12 min-w-0 max-w-full items-center gap-2 rounded-xl px-1 text-2xl font-bold leading-tight tracking-tight text-ink no-underline"
            >
              <HandsetMark size={32} className="shrink-0 text-action" />
              <span className="min-w-0">{t('brand.name')}</span>
            </Link>
          </div>

          {/* Desktop navigation replaces bottom nav from 768px */}
          <nav
            aria-label={t('nav.primaryLabel')}
            className="hidden flex-wrap items-center gap-1 md:flex"
          >
            <NavLink to="/" end className={navLinkClass}>
              <SearchIcon size={18} />
              <span>{t('nav.explore')}</span>
            </NavLink>
            <NavLink to="/saved" className={navLinkClass}>
              <BookmarkIcon size={18} />
              <span>{t('nav.saved')}</span>
            </NavLink>
            <NavLink to="/calls" className={navLinkClass}>
              <PhoneIcon size={18} />
              <span>{t('nav.calls')}</span>
            </NavLink>
            {isDemoUser ? (
              <NavLink to="/demo" className={navLinkClass}>
                <PhoneIcon size={18} />
                <span>{t('nav.demo')}</span>
              </NavLink>
            ) : null}
            <NavLink to="/preferences" className={navLinkClass}>
              <SlidersIcon size={18} />
              <span>{t('nav.preferences')}</span>
            </NavLink>
          </nav>

          {/* Mobile preferences link in header (omitted on Live call to keep mobile header compact) */}
          <div className="ml-auto flex min-w-0 items-center gap-1 md:contents">
            <div id="location-slot" className="ml-auto min-w-0 empty:hidden md:ml-0" />
            {isTopLevel ? (
              <Link
                to="/preferences"
                aria-label={t('nav.preferences')}
                className="ml-auto inline-flex min-h-12 min-w-12 shrink-0 items-center justify-center rounded-full text-ink hover:bg-surface-subtle md:hidden"
              >
                <SlidersIcon size={21} />
              </Link>
            ) : null}
          </div>
          <div className="hidden md:block">
            <AccountLine />
          </div>
        </div>
      </header>

      <ActiveCallBanner />

      <main
        id="main-content"
        tabIndex={-1}
        className={
          isLiveCallRoute
            ? 'flex flex-1 flex-col pb-0 focus:outline-none'
            : 'flex-1 pb-8 focus:outline-none md:pb-12'
        }
      >
        <ErrorBoundary>
          <Suspense
            fallback={
              <div className="mx-auto max-w-[680px] px-5 py-10" role="status" aria-live="polite">
                <p className="text-base text-ink-secondary">{t('common.loading')}</p>
              </div>
            }
          >
            <Outlet />
          </Suspense>
        </ErrorBoundary>
      </main>

      {showMobileBottomNav ? (
        <StickyActions nav>
          <nav
            aria-label={t('nav.mobileLabel')}
            className="border-t border-border-subtle pt-2 px-3 md:hidden"
          >
            <div className="mx-auto flex max-w-md items-center gap-2">
              <NavLink to="/" end className={mobileTabClass}>
                <SearchIcon size={20} />
                <span>{t('nav.explore')}</span>
              </NavLink>
              <NavLink to="/saved" className={mobileTabClass}>
                <BookmarkIcon size={20} />
                <span>{t('nav.saved')}</span>
              </NavLink>
              <NavLink to="/calls" className={mobileTabClass}>
                <PhoneIcon size={20} />
                <span>{t('nav.calls')}</span>
              </NavLink>
              {isDemoUser ? (
                <NavLink to="/demo" className={mobileTabClass}>
                  <PhoneIcon size={20} />
                  <span>{t('nav.demo')}</span>
                </NavLink>
              ) : null}
            </div>
          </nav>
        </StickyActions>
      ) : null}
    </div>
  )
}

export function AccountLine({ mobile = false }: { mobile?: boolean }) {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const sessionQuery = useSessionQuery()
  const signOutMutation = useSignOut()
  const user = sessionQuery.data?.user ?? null
  const signInHref = buildSignInPath(pathname)

  const accountStatusText = user
    ? user.isDemo
      ? t('auth.demoSessionLabel')
      : user.email
        ? t('auth.signedInAs', { email: user.email })
        : t('auth.signedInGeneric')
    : t('auth.guestStatus')

  return (
    <>
      {sessionQuery.isSuccess ? (
        <div
          data-testid={mobile ? 'mobile-account' : 'header-account'}
          className={`flex flex-wrap items-center justify-between gap-2 ${mobile ? '' : 'ml-auto'}`}
        >
          <span className="text-sm font-semibold">{accountStatusText}</span>
          {user ? (
            <div className="flex flex-wrap items-center gap-2">
              {mobile && user.isDemo ? (
                <Link
                  to="/demo"
                  className="inline-flex min-h-12 shrink-0 items-center justify-center rounded-full border border-border-control bg-surface px-4 py-2 text-xs font-bold text-ink no-underline hover:bg-surface-subtle md:text-sm"
                >
                  {t('nav.demo')}
                </Link>
              ) : null}
              <button
                type="button"
                disabled={signOutMutation.isPending}
                onClick={() => signOutMutation.mutate()}
                className="inline-flex min-h-12 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border-control bg-surface px-4 py-2 text-xs font-bold text-ink hover:bg-surface-subtle disabled:cursor-not-allowed disabled:opacity-55 md:text-sm"
              >
                {signOutMutation.isPending ? t('auth.signingOut') : t('auth.signOut')}
              </button>
            </div>
          ) : (
            <Link
              to={signInHref}
              className="inline-flex min-h-12 shrink-0 items-center justify-center rounded-full border border-border-control bg-surface px-4 py-2 text-xs font-bold text-ink no-underline hover:bg-surface-subtle md:text-sm"
            >
              {t('common.signIn')}
            </Link>
          )}
        </div>
      ) : null}{' '}
      {signOutMutation.isError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-center gap-3 border-t border-destructive/30 bg-canvas px-4 py-2 text-sm font-semibold text-destructive"
        >
          <span>{t('auth.signOutError')}</span>
          <button
            type="button"
            disabled={signOutMutation.isPending}
            onClick={() => signOutMutation.mutate()}
            className="inline-flex min-h-12 cursor-pointer items-center justify-center rounded-full border border-destructive bg-surface px-4 py-1.5 text-sm font-bold text-destructive hover:bg-surface-subtle"
          >
            {t('common.retry')}
          </button>
        </div>
      ) : null}
    </>
  )
}
