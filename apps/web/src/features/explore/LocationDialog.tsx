import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { LocationSelection } from '../../app/ExploreStateContext'
import { Button, Dialog, PinIcon } from '../../ui'
import { useMyLocation } from './useMyLocation'

interface LocationDialogProps {
  open: boolean
  currentLocation: LocationSelection
  onSelect: (location: LocationSelection) => void
  onClose: () => void
}

export function LocationDialog({
  open,
  currentLocation,
  onSelect,
  onClose,
}: LocationDialogProps) {
  const { t } = useTranslation()
  const [cityInput, setCityInput] = useState(
    currentLocation.mode === 'city' ? currentLocation.city : 'Lisbon',
  )
  const [cityError, setCityError] = useState<string | null>(null)
  const {
    status: geoStatus,
    locate,
    cancel,
  } = useMyLocation((location) => {
    onSelect(location)
    onClose()
  })

  // Fill in the city only on opening: a late answer from the device must not wipe what is typed.
  const currentLocationRef = useRef(currentLocation)
  useEffect(() => {
    currentLocationRef.current = currentLocation
  }, [currentLocation])
  useEffect(() => {
    if (open) {
      const current = currentLocationRef.current
      setCityInput(current.mode === 'city' ? current.city : '')
      setCityError(null)
    }
    cancel()
  }, [open, cancel])

  function handleClose() {
    cancel()
    onClose()
  }

  function handleCitySubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmed = cityInput.trim()
    if (!trimmed) {
      setCityError(t('explore.cityRequired'))
      return
    }
    cancel()
    setCityError(null)
    onSelect({ mode: 'city', city: trimmed })
    onClose()
  }

  return (
    <Dialog open={open} title={t('explore.locationDialogTitle')} onClose={handleClose}>
      <div className="space-y-5">
        <form onSubmit={handleCitySubmit} className="space-y-3" noValidate>
          <div>
            <label htmlFor="explore-city-input" className="block text-base font-bold text-ink">
              {t('explore.cityLabel')}
            </label>
            <input
              id="explore-city-input"
              type="text"
              value={cityInput}
              onChange={(event) => {
                setCityInput(event.target.value)
                if (cityError) setCityError(null)
              }}
              placeholder={t('explore.cityPlaceholder')}
              autoComplete="address-level2"
              aria-invalid={cityError ? true : undefined}
              aria-describedby={cityError ? 'explore-city-error' : undefined}
              className="mt-1.5 min-h-12 w-full rounded-xl border border-border-control bg-surface px-4 py-2.5 text-base text-ink placeholder:text-ink-secondary"
            />
            {cityError ? (
              <p id="explore-city-error" role="alert" className="mt-1.5 text-sm font-semibold text-destructive">
                {cityError}
              </p>
            ) : null}
          </div>

          <Button type="submit" variant="primary" fullWidth>
            {t('explore.applyCity')}
          </Button>
        </form>

        <div className="border-t border-border-subtle pt-4">
          <Button
            variant="secondary"
            fullWidth
            onClick={locate}
            aria-disabled={geoStatus === 'locating' || undefined}
          >
            <PinIcon size={18} />
            <span>
              {geoStatus === 'locating' ? t('explore.locating') : t('explore.useMyLocation')}
            </span>
          </Button>

          {geoStatus === 'denied' ? (
            <p
              role="status"
              aria-live="polite"
              className="mt-3 rounded-xl border border-unknown-text/30 bg-unknown px-3.5 py-2.5 text-sm font-medium text-unknown-text"
            >
              {t('explore.locationDenied')}
            </p>
          ) : null}

          {geoStatus === 'unavailable' ? (
            <p
              role="status"
              aria-live="polite"
              className="mt-3 rounded-xl border border-unknown-text/30 bg-unknown px-3.5 py-2.5 text-sm font-medium text-unknown-text"
            >
              {t('explore.locationUnavailable')}
            </p>
          ) : null}
        </div>
      </div>
    </Dialog>
  )
}
