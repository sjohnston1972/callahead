import { Component, type ErrorInfo, type ReactNode } from 'react'
import i18next from '../i18n'
import { Button, LinkButton } from '../ui'

interface Props {
  children: ReactNode
}

interface State {
  hasError: boolean
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { hasError: false }

  static getDerivedStateFromError(): State {
    return { hasError: true }
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Deliberately avoid logging user input, locations or needs.
  }

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children
    }

    return (
      <div className="mx-auto max-w-[680px] px-5 py-10">
        <div className="ca-card rounded-2xl border-2 border-destructive bg-surface p-6">
          <h1 tabIndex={-1} className="m-0">
            {i18next.t('errors.unexpectedTitle')}
          </h1>
          <p className="mt-3 text-base text-ink-secondary">
            {i18next.t('errors.unexpectedBody')}
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Button
              variant="primary"
              onClick={() => {
                this.setState({ hasError: false })
                window.location.reload()
              }}
            >
              {i18next.t('errors.reload')}
            </Button>
            <LinkButton
              variant="secondary"
              to="/"
              onClick={() => this.setState({ hasError: false })}
            >
              {i18next.t('placeholders.backToExplore')}
            </LinkButton>
          </div>
        </div>
      </div>
    )
  }
}
