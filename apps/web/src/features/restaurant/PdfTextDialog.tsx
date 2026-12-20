import type { WebsiteEvidence } from '@callahead/contract'
import { useTranslation } from 'react-i18next'
import { Dialog, SourceLink } from '../../ui'

interface PdfTextDialogProps {
  open: boolean
  pdfTexts: WebsiteEvidence['pdfTexts']
  onClose: () => void
}

export function PdfTextDialog({ open, pdfTexts, onClose }: PdfTextDialogProps) {
  const { t } = useTranslation()

  return (
    <Dialog open={open} title={t('restaurant.pdfDialogTitle')} onClose={onClose}>
      <div className="space-y-6">
        {pdfTexts.map((pdf) => (
          <section key={pdf.sourceUrl} className="space-y-3">
            <div className="border-b border-border-subtle pb-2">
              <SourceLink href={pdf.sourceUrl} label={t('restaurant.pdfSourceLabel')} />
            </div>

            {pdf.pages.map((page) => (
              <div
                key={`${pdf.sourceUrl}-${page.page}`}
                className="rounded-xl border border-border-subtle bg-surface p-4"
              >
                <h3 className="m-0 text-base font-bold text-ink">
                  {t('restaurant.pdfPageHeading', { page: page.page })}
                </h3>
                {page.text.trim() ? (
                  <p
                    lang={pdf.lang}
                    className="mt-2 mb-0 whitespace-pre-line text-base text-ink"
                  >
                    {page.text}
                  </p>
                ) : (
                  <p className="mt-2 mb-0 text-base font-semibold text-ink">
                    {t('restaurant.pdfPageUnread')}
                  </p>
                )}
              </div>
            ))}
          </section>
        ))}
      </div>
    </Dialog>
  )
}
