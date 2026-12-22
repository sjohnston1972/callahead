import { getFollowUpFailedMessage, type useLiveConnection } from './useLiveConnection'
import { TopicIcon, TopicRow } from '../../ui'
import { TOPICS } from '@callahead/contract'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { formatLanguageName } from '../../lib/format'
import { AlertIcon, Button, ErrorNotice, InfoIcon, StatusBadge } from '../../ui'
import { type LiveFollowUpItem } from './liveCallReducer'

interface Props {
  model: ReturnType<typeof useLiveConnection>
  canSendFollowUp: boolean
  sending: boolean
  handleRetryUncertainOrNotSentFollowUp: (item: LiveFollowUpItem) => void
  handleResendConfirmedFailedFollowUp: (item: LiveFollowUpItem) => void
}
export function LiveTranscript({
  model,
  canSendFollowUp,
  sending,
  handleRetryUncertainOrNotSentFollowUp,
  handleResendConfirmedFailedFollowUp,
}: Props) {
  const {
    t,
    call,
    terminalRefreshStatus,
    announcementsPaused,
    setAnnouncementsPaused,
    userScrolledUp,
    hasUnreadCaptions,
    captionsScrollRef,
    composerOpen,
    followUpError,
    questionLimitReached,
    isTerminal,
    terminalSnapshotLoaded,
    fetchTerminalSnapshot,
    handleCaptionsScroll,
    handleJumpToLatest,
  } = model
  // Open beside the captions on a wide screen, closed under them on a phone. Open for everyone at the end.
  const [answersOpen, setAnswersOpen] = useState(
    () => window.matchMedia?.('(min-width: 1100px)').matches ?? false,
  )
  const answersColumnRef = useRef<HTMLDivElement>(null)
  const [answersScrollable, setAnswersScrollable] = useState(false)

  useEffect(() => {
    if (isTerminal) setAnswersOpen(true)
  }, [isTerminal])

  const findingsCount = call?.findings.length ?? 0
  const followUpsCount = call?.followUps.length ?? 0

  // Allow keyboard focus on the answers column ONLY when it actually scrolls (#18).
  useLayoutEffect(() => {
    const el = answersColumnRef.current
    if (!el) return

    const updateScrollable = () => {
      const style = window.getComputedStyle(el)
      const overflowY = style.overflowY
      const canScrollY = overflowY === 'auto' || overflowY === 'scroll'
      const overflows = el.scrollHeight > el.clientHeight + 1
      setAnswersScrollable(canScrollY && overflows)
    }

    updateScrollable()
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateScrollable)
    observer?.observe(el)
    window.addEventListener('resize', updateScrollable)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', updateScrollable)
    }
  }, [answersOpen, findingsCount, followUpsCount, isTerminal, terminalSnapshotLoaded, terminalRefreshStatus])

  if (!call) return null
  function getFollowUpStatusLabel(item: LiveFollowUpItem): string {
    switch (item.status) {
      case 'sending':
        return t('live.followUpStatusSending')
      case 'accepted':
        return t('live.followUpStatusAccepted')
      case 'spoken':
        return t('live.followUpStatusSpoken')
      case 'failed':
        return getFollowUpFailedMessage(item.failureReason, t)
      case 'uncertain':
        return t('live.followUpStatusUncertain')
      case 'not_sent':
        return t('live.followUpStatusNotSent')
    }
  }

  const hasAnswersToShow = isTerminal ? !terminalSnapshotLoaded || call.findings.length > 0 : true

  return (
    <div className="ca-live-columns">
      {/* Left column: Live captions */}
      <section className="min-w-0 space-y-1.5 sm:space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="live-captions-heading" className="m-0 text-base font-bold text-ink sm:text-lg">
            {t('live.captionsHeading')}
          </h2>
          <Button
            variant="secondary"
            className="!min-h-12 gap-1.5 border-transparent !bg-transparent !px-0 !text-sm !font-semibold"
            onClick={() => setAnnouncementsPaused((paused) => !paused)}
          >
            <TopicIcon topic={announcementsPaused ? 'play' : 'pause'} />
            <span>
              {announcementsPaused ? t('live.resumeAnnouncements') : t('live.pauseAnnouncements')}
            </span>
          </Button>
        </div>

        {announcementsPaused ? (
          <p className="m-0 rounded-xl bg-surface-subtle px-3 py-1.5 text-xs font-medium text-ink-secondary sm:text-sm">
            {t('live.announcementsPausedNotice')}
          </p>
        ) : null}

        <div className="relative">
          <div
            ref={captionsScrollRef}
            onScroll={handleCaptionsScroll}
            data-testid="captions-scroll-region"
            role="region"
            tabIndex={0}
            aria-labelledby="live-captions-heading"
            className="ca-card ca-live-captions-box relative space-y-2.5 overflow-y-auto rounded-2xl border border-border-subtle bg-surface p-3 sm:space-y-3 sm:p-4"
          >
            {call.captions.length === 0 ? (
              <p className="m-0 py-8 text-center text-base text-ink-secondary">
                {t('live.captionsEmpty')}
              </p>
            ) : (
              call.captions.map((caption) => {
                const isAssistant = caption.speaker === 'assistant'
                const showTranslated =
                  caption.translationStatus !== 'not_needed' &&
                  caption.translationStatus !== 'failed' &&
                  Boolean(caption.translated)

                return (
                  <article
                    key={caption.utteranceId}
                    data-utterance-id={caption.utteranceId}
                    data-final={String(caption.final)}
                    className="flex items-start gap-2"
                  >
                    <span
                      className={
                        'grid size-10 shrink-0 place-items-center rounded-full ' +
                        (isAssistant
                          ? 'bg-white text-ink ring-2 ring-action/10'
                          : 'bg-section-band text-selected-text')
                      }
                    >
                      <TopicIcon topic={isAssistant ? 'assistant' : 'person'} />
                    </span>
                    <div
                      className={
                        'min-w-0 flex-1 rounded-2xl px-3 py-2 ' +
                        (isAssistant
                          ? 'bg-[#EAF5F2] text-action'
                          : 'bg-section-band text-selected-text')
                      }
                    >
                      <div className="mb-1 flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold">
                          {isAssistant ? t('live.speakerAssistant') : t('live.speakerStaff')}
                        </span>
                        {!caption.final ? (
                          <StatusBadge label={t('live.interimBadge')} tone="checking" icon="none" />
                        ) : null}
                        {caption.translationStatus === 'pending' ? (
                          <StatusBadge
                            label={t('live.translationPending')}
                            tone="neutral"
                            icon="none"
                          />
                        ) : null}
                        {caption.translationStatus === 'uncertain' ? (
                          <StatusBadge
                            label={t('live.translationUncertain')}
                            tone="unknown"
                            icon="info"
                          />
                        ) : null}
                        {caption.translationStatus === 'failed' ? (
                          <StatusBadge
                            label={t('live.translationFailed')}
                            tone="warning"
                            icon="alert"
                          />
                        ) : null}
                      </div>

                      {/* Primary reading-language text when translated */}
                      {showTranslated ? (
                        <p lang={call.readingLang} className="m-0 text-base font-medium text-ink">
                          {caption.translated}
                        </p>
                      ) : null}

                      {/* Original words, always shown with originalLang */}
                      <p
                        lang={caption.original ? caption.originalLang : undefined}
                        className={
                          showTranslated
                            ? 'mt-1 mb-0 text-sm text-ink-secondary'
                            : 'm-0 text-base font-medium text-ink'
                        }
                      >
                        {showTranslated ? (
                          <span className="sr-only">
                            {t('live.originalLabel', {
                              lang: formatLanguageName(caption.originalLang),
                            })}
                            :{' '}
                          </span>
                        ) : null}
                        {caption.original || t('live.captionNotHeard')}
                      </p>
                    </div>
                  </article>
                )
              })
            )}
          </div>

          {userScrolledUp && hasUnreadCaptions ? (
            <div className="mt-2 flex justify-center">
              <Button variant="primary" onClick={handleJumpToLatest}>
                {t('live.newCaptionsButton')}
              </Button>
            </div>
          ) : null}
        </div>
      </section>

      {/* Right column (side-by-side on 1100px+): Answers so far / Checked answers + sent follow-up questions */}
      <div
        ref={answersColumnRef}
        data-testid="live-answers-column"
        role="region"
        aria-label={isTerminal ? t('live.findingsCheckedHeading') : t('live.findingsSoFarHeading')}
        tabIndex={answersScrollable ? 0 : undefined}
        className="ca-live-answers-column min-w-0 space-y-4 rounded-2xl"
      >
        {isTerminal && !terminalSnapshotLoaded ? (
          <div className="space-y-2.5">
            <div className="ca-band rounded-xl bg-section-band px-4 py-2">
              <h2
                id="findings-terminal-status-heading"
                className="m-0 text-base font-bold text-ink"
              >
                {t('live.findingsCheckedHeading')}
              </h2>
            </div>
            {terminalRefreshStatus === 'error' ? (
              <ErrorNotice
                title={t('live.finalAnswersLoadErrorTitle')}
                message={t('live.finalAnswersLoadErrorBody')}
                onRetry={() => {
                  void fetchTerminalSnapshot()
                }}
              />
            ) : (
              <div className="ca-card rounded-2xl border border-border-subtle bg-surface p-4">
                <p className="m-0 text-sm font-semibold text-ink-secondary">
                  {t('live.finalAnswersLoading')}
                </p>
              </div>
            )}
          </div>
        ) : hasAnswersToShow ? (
          <details
            open={answersOpen}
            onToggle={(event) => setAnswersOpen(event.currentTarget.open)}
            className="space-y-2.5"
          >
            <summary className="rounded-xl bg-section-band pl-3">
              <h2 id="findings-so-far-heading" className="m-0 text-base font-bold text-ink">
                {isTerminal ? t('live.findingsCheckedHeading') : t('live.findingsSoFarHeading')} (
                {call.findings.length})
              </h2>
            </summary>

            {!isTerminal ? (
              <p className="m-0 rounded-xl border border-unknown-text/35 bg-unknown px-3.5 py-2 text-sm font-semibold text-unknown-text">
                {t('live.findingsProvisionalNote')}
              </p>
            ) : null}

            {call.findings.length === 0 ? (
              <div className="ca-card rounded-2xl border border-border-subtle bg-surface p-4">
                <p className="m-0 text-sm text-ink-secondary">{t('live.findingsEmpty')}</p>
              </div>
            ) : (
              <div className="ca-card divide-y divide-border-subtle rounded-2xl border border-border-subtle bg-surface px-4 py-2">
                {call.findings.map((finding) => {
                  const topicLabel =
                    finding.questionId === 'custom'
                      ? t('summary.customQuestionTopic')
                      : TOPICS[finding.questionId].label
                  return (
                    <div key={finding.id} className="py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <TopicRow icon={<TopicIcon topic={finding.questionId} />}>
                          <strong>{topicLabel}</strong>
                        </TopicRow>
                        {finding.status === 'unsure' ? (
                          <StatusBadge
                            label={t('summary.statusUnsure')}
                            tone="unknown"
                            icon="info"
                          />
                        ) : null}
                        {finding.status === 'no_answer' ? (
                          <StatusBadge
                            label={t('summary.statusNoAnswer')}
                            tone="neutral"
                            icon="info"
                          />
                        ) : null}
                        {finding.status === 'not_asked' ? (
                          <StatusBadge
                            label={t('summary.statusNotAsked')}
                            tone="neutral"
                            icon="none"
                          />
                        ) : null}
                      </div>
                      <p className="mt-1 mb-0 text-sm text-ink">{finding.text}</p>
                      {finding.caveats.length > 0 ? (
                        <ul
                          aria-label={t('restaurant.caveatsLabel')}
                          className="mt-1.5 mb-0 list-disc space-y-1 pl-5 text-sm text-ink-secondary"
                        >
                          {finding.caveats.map((caveat, index) => (
                            <li key={`${index}-${caveat}`}>{caveat}</li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            )}
          </details>
        ) : null}

        {/* List of sent follow-ups with status in words */}
        {call.followUps.length > 0 ? (
          <section
            aria-labelledby="sent-follow-ups-heading"
            className="ca-card rounded-2xl border border-border-subtle bg-surface p-4"
          >
            <h3
              id="sent-follow-ups-heading"
              className="mt-0 mb-2 text-sm font-bold text-ink-secondary"
            >
              {t('live.followUpSentHeading')}
            </h3>
            <ul className="m-0 list-none space-y-2 p-0">
              {call.followUps.map((item) => (
                <li
                  key={item.clientMessageId}
                  className="rounded-xl border border-border-subtle bg-canvas p-3"
                >
                  <p className="m-0 text-sm font-semibold text-ink">
                    {item.text ?? t('summary.followUpDeletedText')}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold text-ink-secondary">
                      {item.status === 'failed' ||
                      item.status === 'uncertain' ||
                      item.status === 'not_sent' ? (
                        <AlertIcon size={14} className="text-destructive" />
                      ) : (
                        <InfoIcon size={14} className="text-action" />
                      )}
                      <span>
                        {item.status === 'not_sent' &&
                        item.reason &&
                        (!composerOpen || followUpError !== item.reason)
                          ? item.reason
                          : getFollowUpStatusLabel(item)}
                      </span>
                    </span>

                    {item.status === 'uncertain' &&
                    canSendFollowUp &&
                    !questionLimitReached &&
                    item.text ? (
                      <Button
                        variant="secondary"
                        disabled={sending}
                        onClick={() => handleRetryUncertainOrNotSentFollowUp(item)}
                      >
                        {t('live.followUpCheckAndRetryButton')}
                      </Button>
                    ) : null}

                    {item.status === 'not_sent' &&
                    canSendFollowUp &&
                    !questionLimitReached &&
                    item.text ? (
                      <Button
                        variant="secondary"
                        disabled={sending}
                        onClick={() => handleRetryUncertainOrNotSentFollowUp(item)}
                      >
                        {t('live.followUpRetryButton')}
                      </Button>
                    ) : null}

                    {item.status === 'failed' &&
                    item.failureReason === 'not_checked' &&
                    canSendFollowUp &&
                    !questionLimitReached &&
                    item.text ? (
                      <Button
                        variant="secondary"
                        disabled={sending}
                        onClick={() => handleResendConfirmedFailedFollowUp(item)}
                      >
                        {t('live.followUpResendButton')}
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  )
}
