import { useTranslation } from 'react-i18next'
import { AlertIcon, Button, Dialog, DocumentIcon, PhoneIcon, SearchIcon } from '../../ui'

// Only remembers that the introduction was closed on this device. Nothing about the diner.
const INTRO_SEEN_KEY = 'callahead.introSeen.v1'
// When the browser blocks storage: remember it at least until the page is closed.
let seenWithoutStorage = false

export function isIntroSeen(): boolean {
  try {
    return window.localStorage.getItem(INTRO_SEEN_KEY) !== null
  } catch {
    return seenWithoutStorage
  }
}

function markIntroSeen(): void {
  try {
    window.localStorage.setItem(INTRO_SEEN_KEY, '1')
  } catch {
    seenWithoutStorage = true
  }
}

const STEPS = [
  { key: 'find', Icon: SearchIcon },
  { key: 'call', Icon: PhoneIcon },
  { key: 'read', Icon: DocumentIcon },
] as const

/** Says in plain words what the app is for. Opens on the first visit, and from "How it works". */
export function IntroDialog({
  open,
  bookingsEnabled = false,
  onClose,
}: {
  open: boolean
  bookingsEnabled?: boolean
  onClose: () => void
}) {
  const { t } = useTranslation()
  const close = () => {
    markIntroSeen()
    onClose()
  }
  return (
    <Dialog
      open={open}
      title={t('intro.title')}
      onClose={close}
      textOnly
      footer={
        <Button fullWidth onClick={close}>
          {t('intro.start')}
        </Button>
      }
    >
      <p className="m-0 text-lg text-ink">{t('intro.purpose')}</p>
      <ol className="m-0 mt-4 list-none space-y-4 p-0">
        {STEPS.map(({ key, Icon }) => (
          <li key={key} className="flex items-start gap-3">
            <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-selected text-selected-text">
              <Icon size={22} />
            </span>
            <div className="min-w-0">
              <h3 className="m-0 text-base font-bold text-ink">{t(`intro.${key}Title`)}</h3>
              <p className="m-0 text-base text-ink">
                {key === 'call' && bookingsEnabled
                  ? t('intro.callBodyWithBooking')
                  : t(`intro.${key}Body`)}
              </p>
            </div>
          </li>
        ))}
      </ol>
      <p className="m-0 mt-4 flex items-start gap-2.5 rounded-xl border border-unknown-text/30 bg-unknown px-4 py-2.5 text-sm font-semibold text-unknown-text">
        <AlertIcon size={18} className="mt-0.5 shrink-0" />
        <span>{t('intro.safety')}</span>
      </p>
      <p className="m-0 mt-3 text-sm text-ink-secondary">{t('intro.location')}</p>
    </Dialog>
  )
}
