import { Component, type ErrorInfo, type ReactNode } from 'react'
import i18next from '../i18n'
import { Button, LinkButton } from '../ui'
import { CHUNK_RELOAD_STORAGE_KEY } from './chunkReload'
import { resetFailedLazyRoutes } from './router'

const CHUNK_LOAD_ERROR_RE =
  /Loading chunk|Loading CSS chunk|ChunkLoadError|Importing a module script failed|dynamically imported module|Failed to load module script|Unable to preload CSS/i

const FETCH_ERROR_RE = /Failed to fetch|NetworkError|Load failed/i

interface Props {
  children: ReactNode
  /** Optional hook for reloading the page (defaults to window.location.reload). */
  onReload?: () => void
}

interface State {
  hasError: boolean
  isConnectionError: boolean
  isChunkError: boolean
  offline: boolean
  wasOffline: boolean
  reloading: boolean
}

function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

/** True only when the error message/name indicates a failed lazy page-file (chunk) load. */
export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return error.name === 'ChunkLoadError' || CHUNK_LOAD_ERROR_RE.test(error.message)
}

/** True only when the error is about loading a page file or fetching over the network. */
export function isConnectionLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return isChunkLoadError(error) || FETCH_ERROR_RE.test(error.message)
}

function hasAttemptedChunkReload(): boolean {
  try {
    return (
      typeof sessionStorage !== 'undefined' &&
      sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY) === '1'
    )
  } catch {
    return false
  }
}

function markChunkReloadAttempted(): boolean {
  try {
    if (typeof sessionStorage === 'undefined') return false
    sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, '1')
    return true
  } catch {
    // Do not auto-reload if storage is unavailable, as we could not stop a loop.
    return false
  }
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = {
    hasError: false,
    isConnectionError: false,
    isChunkError: false,
    offline: isBrowserOffline(),
    wasOffline: false,
    reloading: false,
  }

  private triggeredReload = false
  private retried = false
  private heading: HTMLHeadingElement | null = null
  private focusObserver: MutationObserver | null = null
  private focusCleanup: (() => void) | null = null

  static getDerivedStateFromError(error: unknown): State {
    const isChunkError = isChunkLoadError(error)
    const isConnectionError = isConnectionLoadError(error)
    const offline = isBrowserOffline()
    const reloading = isChunkError && !offline && !hasAttemptedChunkReload()

    return {
      hasError: true,
      isConnectionError,
      isChunkError,
      offline,
      wasOffline: offline,
      reloading,
    }
  }

  override componentDidMount(): void {
    window.addEventListener('online', this.handleOnlineStatusChange)
    window.addEventListener('offline', this.handleOnlineStatusChange)
  }

  override componentDidCatch(error: Error, _info: ErrorInfo): void {
    // Deliberately avoid logging user input, locations or needs.
    this.stopFocusObserver()
    if (this.triggeredReload) return

    if (isChunkLoadError(error) && !isBrowserOffline() && !hasAttemptedChunkReload()) {
      if (markChunkReloadAttempted()) {
        this.triggeredReload = true
        this.reloadPage()
        return
      }
    }

    if (this.state.reloading) {
      this.setState({ reloading: false })
    }
  }

  override componentDidUpdate(_props: Props, previous: State): void {
    // "Try again" failed again, and its button is a new one. Do not leave the keyboard at the start of the page.
    const shown = this.state.hasError && !this.state.reloading
    if (this.retried && shown && !(previous.hasError && !previous.reloading)) {
      this.heading?.focus({ preventScroll: true })
    }
  }

  override componentWillUnmount(): void {
    window.removeEventListener('online', this.handleOnlineStatusChange)
    window.removeEventListener('offline', this.handleOnlineStatusChange)
    this.stopFocusObserver()
    if (this.state.hasError) {
      resetFailedLazyRoutes()
    }
  }

  private reloadPage(): void {
    if (this.props.onReload) {
      this.props.onReload()
      return
    }
    window.location.reload()
  }

  private handleOnlineStatusChange = (): void => {
    const offline = isBrowserOffline()
    this.setState((prev) => {
      if (!prev.hasError || prev.offline === offline) return null
      return {
        ...prev,
        offline,
        wasOffline: prev.wasOffline || offline,
      }
    })
  }

  private stopFocusObserver(): void {
    this.focusObserver?.disconnect()
    this.focusObserver = null
    this.focusCleanup?.()
    this.focusCleanup = null
  }

  /**
   * Moves keyboard focus to the recovered page's <h1> once "Try again" reloads it,
   * waiting past any loading heading (`data-route-loading="true"`) just like RouteFocusManager.
   */
  private focusHeadingAfterRetry(): void {
    this.stopFocusObserver()
    const container = document.getElementById('main-content') ?? document.body
    if (!container) return

    let focusedHeading: HTMLHeadingElement | null = null
    let userMovedFocus = false

    const stop = () => {
      this.stopFocusObserver()
    }

    const handleUserInteraction = () => {
      userMovedFocus = true
      stop()
    }

    const handleFocusIn = (event: FocusEvent) => {
      const target = event.target
      if (
        focusedHeading !== null &&
        target instanceof HTMLElement &&
        target !== focusedHeading &&
        target !== document.body &&
        target !== document.documentElement
      ) {
        userMovedFocus = true
        stop()
      }
    }

    const focusHeading = () => {
      if (userMovedFocus || document.querySelector('[role="dialog"]')) return
      const heading = container.querySelector<HTMLHeadingElement>('h1')
      if (!heading) return

      const isLoadingHeading = heading.getAttribute('data-route-loading') === 'true'
      if (heading === focusedHeading && document.activeElement === heading) {
        if (!isLoadingHeading) {
          stop()
        }
        return
      }

      if (!heading.hasAttribute('tabindex')) {
        heading.setAttribute('tabindex', '-1')
      }
      heading.focus({ preventScroll: true })
      focusedHeading = heading

      if (!isLoadingHeading) {
        stop()
      }
    }

    document.addEventListener('pointerdown', handleUserInteraction, true)
    document.addEventListener('focusin', handleFocusIn, true)
    this.focusCleanup = () => {
      document.removeEventListener('pointerdown', handleUserInteraction, true)
      document.removeEventListener('focusin', handleFocusIn, true)
    }

    this.focusObserver = new MutationObserver(() => {
      focusHeading()
    })
    this.focusObserver.observe(container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-route-loading'],
    })

    focusHeading()
  }

  private handleRetry = (): void => {
    this.triggeredReload = false
    this.retried = true
    resetFailedLazyRoutes()
    this.setState(
      {
        hasError: false,
        isConnectionError: false,
        isChunkError: false,
        offline: isBrowserOffline(),
        wasOffline: false,
        reloading: false,
      },
      () => {
        this.focusHeadingAfterRetry()
      },
    )
  }

  private handleResetAndLeave = (): void => {
    this.triggeredReload = false
    this.stopFocusObserver()
    resetFailedLazyRoutes()
    this.setState({
      hasError: false,
      isConnectionError: false,
      isChunkError: false,
      offline: isBrowserOffline(),
      wasOffline: false,
      reloading: false,
    })
  }

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children
    }

    if (this.state.reloading) {
      return (
        <div className="mx-auto max-w-[680px] px-5 py-10" role="status" aria-live="polite">
          <p className="text-base text-ink-secondary">{i18next.t('common.loading')}</p>
        </div>
      )
    }

    const { isConnectionError, isChunkError, offline, wasOffline } = this.state
    const bodyText = !isConnectionError
      ? i18next.t('errors.unexpectedBody')
      : offline
        ? i18next.t('errors.offlineBody')
        : wasOffline
          ? i18next.t('errors.backOnlineBody')
          : isChunkError
            ? i18next.t('errors.pageFileMissingBody')
            : i18next.t('errors.connectionFailedBody')

    const showReloadAlongsideRetry = isConnectionError && !offline && (isChunkError || !wasOffline)
    // Asking for the same missing file again rarely helps, so then the main button reloads.
    const reloadFirst = showReloadAlongsideRetry && isChunkError && !wasOffline
    const reloadButton = (variant: 'primary' | 'secondary') => (
      <Button variant={variant} onClick={() => this.reloadPage()}>
        {i18next.t('errors.reload')}
      </Button>
    )

    return (
      <div className="mx-auto max-w-[680px] px-5 py-10">
        <div className="ca-card rounded-2xl border-2 border-destructive bg-surface p-6">
          <h1
            ref={(element) => {
              this.heading = element
            }}
            tabIndex={-1}
            className="m-0"
          >
            {i18next.t('errors.unexpectedTitle')}
          </h1>
          <p role="alert" className="mt-3 text-base text-ink-secondary">
            {bodyText}
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            {isConnectionError ? (
              <>
                {reloadFirst ? reloadButton('primary') : null}
                <Button variant={reloadFirst ? 'secondary' : 'primary'} onClick={this.handleRetry}>
                  {i18next.t('common.retry')}
                </Button>
                {showReloadAlongsideRetry && !reloadFirst ? reloadButton('secondary') : null}
              </>
            ) : (
              reloadButton('primary')
            )}
            <LinkButton variant="secondary" to="/" onClick={this.handleResetAndLeave}>
              {i18next.t('placeholders.backToExplore')}
            </LinkButton>
          </div>
        </div>
      </div>
    )
  }
}
