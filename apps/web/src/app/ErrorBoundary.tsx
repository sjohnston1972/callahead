import { Component, type ErrorInfo, type ReactNode } from 'react'
import i18next from '../i18n'
import { Button, LinkButton } from '../ui'
import { resetFailedLazyRoutes } from './router'

interface Props {
  children: ReactNode
}

interface State {
  hasError: boolean
  isNetworkError: boolean
}

function isLikelyNetworkOrChunkError(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true
  }
  if (error instanceof TypeError) {
    return true
  }
  if (error instanceof Error) {
    return /Failed to fetch|Loading chunk|Importing a module script failed|dynamically imported module|Load failed|ChunkLoadError/i.test(
      error.message,
    )
  }
  return false
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { hasError: false, isNetworkError: false }

  static getDerivedStateFromError(error: unknown): State {
    return {
      hasError: true,
      isNetworkError: isLikelyNetworkOrChunkError(error),
    }
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Deliberately avoid logging user input, locations or needs.
  }

  override componentWillUnmount(): void {
    if (this.state.hasError) {
      resetFailedLazyRoutes()
    }
  }

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children
    }

    const offline = typeof navigator !== 'undefined' && navigator.onLine === false
    const showOfflineNotice = offline || this.state.isNetworkError
    const bodyText = offline
      ? i18next.t('errors.offlineBody')
      : this.state.isNetworkError
        ? i18next.t('errors.connectionFailedBody')
        : i18next.t('errors.unexpectedBody')

    return (
      <div className="mx-auto max-w-[680px] px-5 py-10">
        <div role="alert" className="ca-card rounded-2xl border-2 border-destructive bg-surface p-6">
          <h1 tabIndex={-1} className="m-0">
            {i18next.t('errors.unexpectedTitle')}
          </h1>
          <p className="mt-3 text-base text-ink-secondary">{bodyText}</p>
          <div className="mt-6 flex flex-wrap gap-3">
            {showOfflineNotice ? (
              <Button
                variant="primary"
                onClick={() => {
                  resetFailedLazyRoutes()
                  this.setState({ hasError: false, isNetworkError: false })
                }}
              >
                {i18next.t('common.retry')}
              </Button>
            ) : (
              <Button
                variant="primary"
                onClick={() => {
                  this.setState({ hasError: false, isNetworkError: false })
                  window.location.reload()
                }}
              >
                {i18next.t('errors.reload')}
              </Button>
            )}
            <LinkButton
              variant="secondary"
              to="/"
              onClick={() => this.setState({ hasError: false, isNetworkError: false })}
            >
              {i18next.t('placeholders.backToExplore')}
            </LinkButton>
          </div>
        </div>
      </div>
    )
  }
}
