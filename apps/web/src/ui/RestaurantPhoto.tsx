import type { Photo } from '@callahead/contract'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { photoUrl } from '../api/restaurants'
import noPhoto from '../assets/no-photo.webp'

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
      className={'photo relative overflow-hidden rounded-2xl ' + (roundedTop ? '' : 'banner')}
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
          <img
            src={noPhoto}
            alt={t('common.noPhotoAlt', { name })}
            loading={eager ? 'eager' : 'lazy'}
            decoding="async"
            className="h-full w-full object-cover"
          />
        )}
      </div>

      {showPhoto && attributionNames ? (
        <figcaption className="absolute bottom-1 left-1 rounded-full bg-black/65 px-[8px] py-[2px] text-xs text-white">
          {t('common.photoCredit', { names: attributionNames })}
        </figcaption>
      ) : null}
    </figure>
  )
}
