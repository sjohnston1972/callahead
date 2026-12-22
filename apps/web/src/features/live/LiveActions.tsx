import { getFollowUpFailedMessage, type useLiveConnection } from './useLiveConnection'
import { Button, StickyActions, TopicIcon } from '../../ui'
import { FOLLOW_UP_MAX_LENGTH } from '@callahead/contract'
interface Props {
  model: ReturnType<typeof useLiveConnection>
  canSendFollowUp: boolean
  canEndCall: boolean
  sending: boolean
  ending: boolean
  handleSubmitFollowUp: (event: React.FormEvent) => void
}
export function LiveActions({
  model,
  canSendFollowUp,
  canEndCall,
  sending,
  ending,
  handleSubmitFollowUp,
}: Props) {
  const {
    t,
    call,
    followUpText,
    setFollowUpText,
    followUpError,
    setFollowUpError,
    questionLimitReached,
    draftClientMessageIdRef,
    followUpTextareaRef,
    composerOpen,
    setComposerOpen,
    openButton,
    setEndDialogOpen,
  } = model
  if (!call) return null

  const alertMessage = questionLimitReached ? t('live.followUpQuestionLimit') : followUpError
  const boxEnabled = canSendFollowUp && !questionLimitReached

  const latestFollowUp = call.followUps.at(-1) ?? null
  const showInlineStatus =
    latestFollowUp !== null &&
    !alertMessage &&
    (latestFollowUp.status === 'sending' ||
      latestFollowUp.status === 'accepted' ||
      latestFollowUp.status === 'failed' ||
      (latestFollowUp.status === 'spoken' && followUpText.trim().length === 0))
  const inlineStatusText = showInlineStatus
    ? latestFollowUp.status === 'sending'
      ? t('live.followUpInlineSending')
      : latestFollowUp.status === 'accepted'
        ? t('live.followUpInlineAccepted')
        : latestFollowUp.status === 'spoken'
          ? t('live.followUpInlineSpoken')
          : getFollowUpFailedMessage(latestFollowUp.failureReason, t, true)
    : null

  return (
    <StickyActions
      live
      above={
        composerOpen ? (
          <section className="ca-live-shell px-5" aria-label={t('live.followUpHeading')}>
          <form onSubmit={handleSubmitFollowUp}>
            {alertMessage ? (
              <p
                role="alert"
                className="m-0 rounded-xl border border-destructive/40 bg-canvas px-3 py-1.5 text-sm font-semibold text-destructive"
              >
                {alertMessage}
              </p>
            ) : null}

            <label className="sr-only" htmlFor="follow-up-input">
              {t('live.followUpLabel')}
            </label>
            <div className="flex items-end gap-2">
              <textarea
                ref={followUpTextareaRef}
                id="follow-up-input"
                rows={1}
                maxLength={FOLLOW_UP_MAX_LENGTH}
                disabled={!boxEnabled}
                value={followUpText}
                placeholder={t('live.followUpPlaceholder')}
                aria-describedby="follow-up-hint follow-up-count"
                onChange={(e) => {
                  const nextValue = e.target.value.slice(0, FOLLOW_UP_MAX_LENGTH)
                  setFollowUpText(nextValue)
                  setFollowUpError(null)
                  // Keep clientMessageId only when retrying the exact same uncertain/not-sent message;
                  // changing the text creates a new clientMessageId on send.
                  if (draftClientMessageIdRef.current) {
                    const existing = call.followUps.find(
                      (f) => f.clientMessageId === draftClientMessageIdRef.current,
                    )
                    if (
                      !existing ||
                      existing.text !== nextValue.trim() ||
                      existing.status === 'failed'
                    ) {
                      draftClientMessageIdRef.current = null
                    }
                  }
                }}
                className="col-start-1 row-start-1 min-h-12 w-full min-w-0 flex-1 resize-none rounded-xl border border-border-control bg-canvas px-3 py-2.5 text-base leading-6 text-ink placeholder:text-ink-secondary disabled:opacity-60"
              />

              <Button
                type="submit"
                variant="primary"
                disabled={!boxEnabled || sending || followUpText.trim().length === 0}
                className="col-start-2 row-start-1 shrink-0 !min-h-12 !px-4 !py-2"
              >
                {sending ? t('live.followUpSending') : t('live.followUpSend')}
              </Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-[12px] text-xs leading-4">
              <div>
                <span id="follow-up-count" className="font-semibold tabular-nums">
                  {t('live.followUpCountShort', {
                    count: followUpText.length,
                    max: FOLLOW_UP_MAX_LENGTH,
                  })}
                </span>
                <span id="follow-up-hint" className={boxEnabled ? 'sr-only' : 'ml-2 text-ink'}>
                  {questionLimitReached
                    ? t('live.followUpQuestionLimit')
                    : canSendFollowUp
                      ? t('live.followUpHint', { max: FOLLOW_UP_MAX_LENGTH })
                      : t('live.followUpUnavailable')}
                </span>
              </div>
              {inlineStatusText ? (
                <span
                  data-testid="follow-up-inline-status"
                  className={`font-semibold ${
                    latestFollowUp?.status === 'failed' ? 'text-destructive' : 'text-action'
                  }`}
                >
                  {inlineStatusText}
                </span>
              ) : null}
            </div>
          </form>
          </section>
        ) : null
      }
    >
      <div
        className="ca-live-shell px-5"
        data-testid="live-bottom-bar"
      >
        <div className="live-actions flex gap-2">
          <Button
            ref={openButton}
            variant="secondary"
            aria-expanded={composerOpen}
            onClick={() => {
              if (composerOpen) openButton.current?.focus()
              setComposerOpen(!composerOpen)
            }}
          >
            <TopicIcon topic="custom" size={20} />
            {composerOpen ? t('common.close') : t('live.followUpHeading')}
          </Button>
          <Button
            variant="destructive"
            disabled={!canEndCall}
            onClick={() => setEndDialogOpen(true)}
          >
            <TopicIcon topic="hangup" />
            {call.state === 'ending' || ending
              ? t('live.endingCallButton')
              : t('live.endCallButton')}
          </Button>
        </div>
      </div>
    </StickyActions>
  )
}
