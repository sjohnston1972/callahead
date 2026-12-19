import type { Photo } from '@callahead/contract'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { photoUrl } from '../api/restaurants'
import { NeutralCuisineIllustration } from './Icons'

export interface RestaurantPhotoProps {
  name: string
  photo: Photo | null
  eager?: boolean
  roundedTop?: boolean
}

/**
 * Always reserves 16:9 space to prevent layout shift.
 * Displays visible author attribution when a photo is present,
 * or a neutral cuisine illustration when there is no photo.
 */
export function RestaurantPhoto({
  name,
  photo,
  eager = false,
  roundedTop = true,
}: RestaurantPhotoProps) {
  const { t } = useTranslation()
  const [failed, setFailed] = useState(false)

  const showPhoto = photo !== null && !failed
  const attributionNames = photo?.attributions.map((a) => a.name).join(', ') ?? ''

  return (
    <figure
      className={`m-0 overflow-hidden ${
        roundedTop ? 'rounded-t-2xl' : 'rounded-2xl border border-border-subtle'
      }`}
    >
      <div className="relative aspect-video w-full overflow-hidden bg-surface-subtle">
        {showPhoto ? (
          <img
            src={photoUrl(photo.ref)}
            alt={name}
            loading={eager ? 'eager' : 'lazy'}
            decoding="async"
            onError={() => setFailed(true)}
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="h-full w-full" role="img" aria-label={t('common.noPhotoAlt', { name })}>
            <NeutralCuisineIllustration />
          </div>
        )}
      </div>

      {showPhoto && attributionNames ? (
        <figcaption className="bg-surface-subtle/90 px-3.5 py-1.5 text-xs text-ink-secondary">
          {t('common.photoCredit', { names: attributionNames })}
        </figcaption>
      ) : null}
    </figure>
  )
}
