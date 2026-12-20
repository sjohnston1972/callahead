import type { BranchCard } from '@callahead/contract'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { useSavedBranches } from '../../app/SavedBranchesContext'
import { formatDistance } from '../../lib/format'
import { BookmarkIcon, ChevronRightIcon, RestaurantPhoto, DocumentIcon, InfoIcon } from '../../ui'

export interface RestaurantCardProps {
  card: BranchCard
  onBeforeNavigate?: () => void
}

export function RestaurantCard({ card, onBeforeNavigate }: RestaurantCardProps) {
  const { t } = useTranslation()
  const { isSaved, toggleSaved } = useSavedBranches()
  const saved = isSaved(card.id)

  const subtitleParts: string[] = []
  if (card.cuisine) subtitleParts.push(card.cuisine)
  if (card.neighbourhood) subtitleParts.push(card.neighbourhood)
  if (card.distanceMetres !== undefined) {
    subtitleParts.push(formatDistance(card.distanceMetres))
  }

  return (
    <article className="relative border-b border-border-subtle pb-3">
      <RestaurantPhoto name={card.name} photo={card.photo} />

      <div className="flex flex-1 flex-col justify-between gap-1 pt-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1 pr-12">
            <h3 className="m-0 text-[1.375rem] font-bold leading-snug text-ink">
              <Link
                to={`/restaurants/${card.id}`}
                onClick={onBeforeNavigate}
                className="inline-flex min-h-12 w-full items-center justify-between after:absolute after:inset-0 text-ink no-underline hover:text-action hover:underline underline-offset-4"
              >
                <span>{card.name}</span>
                <ChevronRightIcon
                  size={36}
                  className="absolute right-0 translate-y-2 shrink-0 rounded-full bg-selected p-2 text-selected-text"
                />
              </Link>
            </h3>

            {subtitleParts.length > 0 ? (
              <p className="-mt-2 mb-0 text-sm text-ink-secondary">{subtitleParts.join(' · ')}</p>
            ) : null}
          </div>

          {/* Save toggle stays outside the restaurant link for accessible independent interaction */}
          <button
            type="button"
            aria-pressed={saved}
            aria-label={
              saved
                ? t('common.removeSavedRestaurant', { name: card.name })
                : t('common.saveRestaurant', { name: card.name })
            }
            onClick={() => toggleSaved(card.id)}
            className={`absolute top-2 right-2 inline-flex min-h-12 min-w-12 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-colors ${
              saved
                ? 'ca-selected border-selected-text/40 bg-selected text-selected-text'
                : 'border-border-control bg-surface text-ink hover:bg-surface-subtle'
            }`}
          >
            <BookmarkIcon size={20} filled={saved} />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          {card.websiteStatus === 'guide_found' ? (
            <DocumentIcon size={22} />
          ) : (
            <InfoIcon size={22} />
          )}
          {t(`evidence.${card.websiteStatus}`)}
        </div>
      </div>
    </article>
  )
}
