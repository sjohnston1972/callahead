import {
  HttpsUrlSchema, isOlderThan90Days, PhotoSchema, PublicFindingSchema, SearchRequestSchema,
  SearchResponseSchema, TimeZoneSchema, UtcTimeSchema, type Topic
} from '@callahead/contract'
import { z } from 'zod'
import type { Env } from '../env'
import { testId, testName } from '../test-restaurant'
import { dailyLimit, encoder, Failure, hash, iso, limit } from './common'

const CARD_FIELDS = [
  'places.id', 'places.displayName', 'places.addressComponents', 'places.location',
  'places.timeZone', 'places.types', 'places.primaryType', 'places.primaryTypeDisplayName', 'places.photos', 'nextPageToken',
].join(',')
// Google has no single type for "somewhere to eat or drink". A pub often has no 'food' type.
const FOOD_TYPES = new Set(['food', 'restaurant', 'cafe', 'coffee_shop', 'tea_house', 'bakery', 'bar', 'pub', 'wine_bar'])
// A supermarket with a bakery or a hotel with a bar has food types too, but is mainly something else.
const NOT_FOOD = /store$|supermarket|shopping_mall|gas_station|hotel|motel|hostel|lodging|resort|guest_house|bed_and_breakfast|^inn$/
const base = 'https://places.googleapis.com/v1/'
const coords = z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })
const resource = z.string().max(4096).regex(/^places\/[\w-]+\/photos\/[\w-]+$/)
const localized = z.object({ text: z.string().min(1) })
const placeSchema = z.object({
  id: z.string().min(1), displayName: localized, primaryTypeDisplayName: localized.optional(),
  types: z.array(z.string()).default([]), primaryType: z.string().optional(),
  location: coords.optional(), timeZone: z.object({ id: TimeZoneSchema }).optional(),
  addressComponents: z.array(z.object({
    // Google sometimes leaves this out.
    types: z.array(z.string()).default([]), shortText: z.string().optional(),
    longText: z.string().optional()
  })).default([]),
  photos: z.array(z.object({
    name: resource, authorAttributions: z.array(z.object({
      displayName: z.string(), uri: z.string().optional(),
    })).default([])
  })).default([]),
})
const pageToken = z.string().min(1).max(4096)
const page = z.object({ places: z.array(z.unknown()).max(20).default([]), nextPageToken: pageToken.optional() })
const photoPayload = z.object({ name: resource, expiresAt: z.int(), attributions: PhotoSchema.shape.attributions })

async function encryptionKey(secret: string) {
  if (!secret) throw new Failure('internal')
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode('places:' + secret))
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt'])
}
function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}
async function seal(key: CryptoKey, purpose: string, value: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(purpose) },
    key, encoder.encode(JSON.stringify(value)))
  return encode(new Uint8Array([...iv, ...new Uint8Array(encrypted)]))
}
async function open<T>(key: CryptoKey, purpose: string, ref: string, schema: z.ZodType<T>) {
  try {
    const bytes = Uint8Array.from(atob(ref.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
    if (encode(bytes) !== ref) throw new Failure('invalid_request')
    const data = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: bytes.slice(0, 12),
      additionalData: encoder.encode(purpose)
    }, key, bytes.slice(12))
    return schema.parse(JSON.parse(new TextDecoder().decode(data)))
  } catch {
    throw new Failure('invalid_request')
  }
}

export async function photo(env: Env, ref: string) {
  const payload = await open(await encryptionKey(env.SESSION_SECRET), 'photo', ref, photoPayload)
  if (payload.expiresAt <= Date.now()) throw new Failure('invalid_request')
  // Follow the media redirect without forwarding our API key.
  let response = await fetch(base + payload.name + '/media?maxWidthPx=800', {
    headers: { 'X-Goog-Api-Key': env.GOOGLE_PLACES_API_KEY }, redirect: 'manual',
  })
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel()
    const url = new URL(HttpsUrlSchema.parse(response.headers.get('Location')))
    if (!url.hostname.endsWith('.googleusercontent.com') || url.port) throw new Failure('internal')
    response = await fetch(url.href, { redirect: 'manual' })
  }
  const type = response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase()
  if (!response.ok || !type || !/^image\/(jpeg|png|webp|gif|avif)$/.test(type)) {
    if (!response.ok) console.error('Google', response.status)
    await response.body?.cancel()
    throw new Failure('internal')
  }
  // The browser cache must not extend the life of the photo link.
  const remaining = Math.floor((payload.expiresAt - Date.now()) / 1000)
  const maxAge = Math.max(0, Math.min(3600, remaining))
  return new Response(response.body, {
    headers: {
      'Content-Type': type, 'X-Content-Type-Options': 'nosniff',
      'Cache-Control': `private, max-age=${maxAge}`,
      'X-Photo-Attribution': encodeURIComponent(JSON.stringify(payload.attributions)),
    }
  })
}

type Point = z.infer<typeof coords>
function distance(a: Point, b: Point) {
  const rad = Math.PI / 180
  const h = Math.sin((a.latitude - b.latitude) * rad / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) *
    Math.sin((a.longitude - b.longitude) * rad / 2) ** 2
  return Math.round(12742000 * Math.asin(Math.sqrt(Math.min(1, h))))
}

const findings = z.array(PublicFindingSchema)
const publication = z.union([findings, z.object({ findings }).transform(r => r.findings)])
type SearchReport = { venue_id: string; published_json: string; observed_at: string | null }

function classify(topics: Topic[], rows: SearchReport[], now: number) {
  if (!topics.length) return 'not_filtered'
  const answers = rows.flatMap(r => {
    const date = UtcTimeSchema.safeParse(r.observed_at).data
    const recent = !!date && !isOlderThan90Days(date, now)
    try {
      return publication.parse(JSON.parse(r.published_json)).map(a => ({ ...a, recent }))
    } catch { return [] }
  })
  let match = true
  for (const topic of new Set(topics)) {
    const relevant = answers.filter(a => a.topic === topic)
    const recent = relevant.filter(a => a.recent)
    if (recent.length && recent.every(a => a.value === 'no')) return null
    if (!recent.length || relevant.some(a => a.value === 'no') ||
        recent.some(a => a.value !== 'yes' || a.caveats.length > 0)) match = false
  }
  return match ? 'match' : 'unknown'
}

const languages = new Map([['PT', 'pt-PT'], ['ES', 'es-ES'], ['FR', 'fr-FR'], ['GB', 'en-GB']])
export function spokenLanguage(env: Env, country: string) {
  const language = languages.get(country)
  return language && env.SUPPORTED_LANGUAGES.split(',').some(s => s.trim() === language) ? language : null
}
export async function search(env: Env, ip: string, data: z.output<typeof SearchRequestSchema>, tester = false) {
  await limit(env, 'search', ip, 30, 60)
  await dailyLimit(env, 'searches', ip)
  const key = await encryptionKey(env.SESSION_SECRET)
  const { coordinates, city, query, topics, cursor, places: scope } = data
  const body = {
    textQuery: [query || 'restaurants', city].filter(Boolean).join(' in '),
    ...(scope === 'all' ? {} : { includedType: 'restaurant', strictTypeFiltering: true }),
    locationBias: coordinates ? { circle: { center: coordinates, radius: 5000 } } : undefined,
    // Near the diner, ask for the nearest. Not with a kind of food or a name: Google then returns places
    // that hardly match. The app sorts those best matches by distance itself.
    rankPreference: coordinates && !query ? 'DISTANCE' : undefined,
  }
  const purpose = 'cursor:' + await hash(JSON.stringify(body))
  const token = cursor ? await open(key, purpose, cursor, pageToken) : undefined
  const response = await fetch(base + 'places:searchText', {
    method: 'POST', redirect: 'manual', headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': env.GOOGLE_PLACES_API_KEY, 'X-Goog-FieldMask': CARD_FIELDS
    },
    body: JSON.stringify({ ...body, pageToken: token }),
  })
  if (!response.ok) {
    console.error('Google', response.status)
    await response.body?.cancel()
    throw new Failure('internal')
  }
  const { places: found, nextPageToken } = page.parse(await response.json())
  // One restaurant with odd details must not break the whole search, so skip it.
  const readable = found.flatMap(place => placeSchema.safeParse(place).data ?? [])
  if (readable.length < found.length) console.error('Google places skipped', found.length - readable.length)
  // If every one was skipped, something is wrong. Never show that as "no restaurants".
  if (found.length && !readable.length) throw new Failure('internal')
  // A search for all places can also return shops and hotels with a similar name.
  const places = scope === 'all' ? readable.filter(p =>
    !NOT_FOOD.test(p.primaryType ?? '') && p.types.some(t => FOOD_TYPES.has(t))) : readable
  const results: unknown[] = [] // checked by SearchResponseSchema below
  if (tester && !cursor && testName.toLowerCase().includes(query?.trim().toLowerCase() ?? '')) {
    results.push({ id: testId, name: testName, neighbourhood: null, cuisine: null, photo: null, websiteStatus: 'no_website',
      filterResult: topics.length ? 'unknown' : 'not_filtered' })
  }
  if (places.length) {
    const branches = await env.DB.batch<{ id: string }>(places.map(p => {
      const country = p.addressComponents.find(c => c.types.includes('country'))?.shortText ?? null
      return env.DB.prepare(`INSERT INTO venues(id,google_place_id,country_code,timezone,default_spoken_lang,created_at)
        VALUES(?,?,?,?,?,?) ON CONFLICT(google_place_id) DO UPDATE SET
        country_code=coalesce(excluded.country_code,venues.country_code),
        timezone=coalesce(excluded.timezone,venues.timezone),
        default_spoken_lang=CASE WHEN excluded.country_code IS NULL THEN venues.default_spoken_lang
          ELSE excluded.default_spoken_lang END RETURNING id`)
        .bind(crypto.randomUUID(), p.id, country, p.timeZone?.id ?? null, spokenLanguage(env, country ?? ''), iso())
    }))
    const ids = branches.map(b => z.string().parse(b.results[0]?.id))
    const placeholders = ids.map(() => '?').join(',')
    const checks = await env.DB.prepare(`SELECT id,(SELECT effective FROM check_status WHERE venue_id=venues.id
      ORDER BY checked_at DESC,sequence DESC LIMIT 1) AS status FROM venues WHERE id IN (${placeholders})`)
      .bind(...ids).all<{ id: string; status: string | null }>()
    const reports = topics.length ? (await env.DB.prepare(`SELECT venue_id,published_json,observed_at FROM reports
      WHERE withdrawn_at IS NULL AND published_at IS NOT NULL AND venue_id IN (${placeholders})`)
      .bind(...ids).all<SearchReport>()).results : []
    const now = Date.now()
    for (const [index, p] of places.entries()) {
      const id = ids[index]
      const filterResult = classify(topics, reports.filter(r => r.venue_id === id), now)
      if (!filterResult) continue
      results.push({
        id, ...await presentation(p, key),
        websiteStatus: checks.results.find(c => c.id === id)?.status ?? 'not_checked', filterResult,
        distanceMetres: coordinates && p.location ? distance(coordinates, p.location) : undefined,
      })
    }
  }
  return Response.json(SearchResponseSchema.parse({
    results,
    nextCursor: nextPageToken ? await seal(key, purpose, nextPageToken) : null,
  }), { headers: { 'Cache-Control': 'no-store' } })
}

async function presentation(p: Omit<z.infer<typeof placeSchema>, 'id'>, key: CryptoKey) {
  const first = p.photos[0]
  const attributions = first?.authorAttributions.map(a => ({
    name: a.displayName, url: HttpsUrlSchema.safeParse(a.uri?.startsWith('//') ? 'https:' + a.uri : a.uri).data,
  })) ?? []
  return {
    name: p.displayName.text, cuisine: p.primaryTypeDisplayName?.text ?? null,
    neighbourhood: p.addressComponents.find(c =>
      c.types.some(t => ['neighborhood', 'sublocality'].includes(t))
    )?.longText ?? null,
    photo: first ? {
      ref: await seal(key, 'photo', { name: first.name, expiresAt: Date.now() + 86400000, attributions }),
      attributions,
    } : null,
  }
}

import { periodsSchema } from './hours'
const DETAIL_FIELDS = [
  'regularOpeningHours',
  'displayName', 'formattedAddress', 'addressComponents', 'primaryTypeDisplayName', 'photos',
  'timeZone', 'internationalPhoneNumber', 'websiteUri', 'accessibilityOptions',
].join(',')
const website = z.object({ websiteUri: z.string().optional() })
const detail = placeSchema.omit({ id: true, location: true }).extend({
  ...website.shape, formattedAddress: z.string(), internationalPhoneNumber: z.string().optional(),
  regularOpeningHours: z.object({ periods: periodsSchema.optional() }).optional(),
  accessibilityOptions: z.object({
    wheelchairAccessibleEntrance: z.boolean().optional(),
    wheelchairAccessibleRestroom: z.boolean().optional(),
    wheelchairAccessibleSeating: z.boolean().optional(),
  }).optional()
})

async function lookup(env: Env, id: string, fields: string, signal?: AbortSignal) {
  const response = await fetch(base + 'places/' + encodeURIComponent(id), {
    headers: { 'X-Goog-Api-Key': env.GOOGLE_PLACES_API_KEY, 'X-Goog-FieldMask': fields },
    signal, redirect: 'manual',
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Failure(response.status === 404 ? 'not_found' : 'internal')
  }
  return response.json()
}

export async function websiteFor(env: Env, id: string, signal: AbortSignal) {
  return website.parse(await lookup(env, id, 'websiteUri', signal)).websiteUri
}

// A page asks again every few seconds while a website check runs. Google charges for each look-up,
// so an answer is kept in memory for one minute. It is never stored.
type Details = Awaited<ReturnType<typeof lookUpDetails>>
const recent = new WeakMap<D1Database, Map<string, { until: number; value: Details }>>()

export function cachedDetails(env: Env, id: string) {
  const entry = recent.get(env.DB)?.get(id)
  return entry && entry.until > Date.now() ? entry.value : undefined
}

export const missingName = 'Restaurant (name not available)'
const nameFields = detail.pick({ displayName: true }).extend({ formattedAddress: z.string().default('') })
type PlaceName = Pick<Details, 'name' | 'address' | 'zone'>
const names = new WeakMap<D1Database, Map<string, { until: number; value: PlaceName }>>()

async function placeName(env: Env, id: string, visitor: string, signal: AbortSignal): Promise<PlaceName> {
  const full = cachedDetails(env, id)
  if (full) return full
  const known = names.get(env.DB) ?? new Map<string, { until: number; value: PlaceName }>()
  names.set(env.DB, known)
  const now = Date.now()
  for (const [key, entry] of known) if (entry.until <= now) known.delete(key)
  const cached = known.get(id)
  if (cached) return cached.value
  await dailyLimit(env, 'names', visitor)
  if (signal.aborted) throw new Failure('internal')
  const p = nameFields.parse(await lookup(env, id, 'displayName,formattedAddress', signal))
  const value = { name: p.displayName.text, address: p.formattedAddress, zone: undefined }
  known.set(id, { until: now + 60000, value })
  return value
}

// One deadline includes the limit checks and reading the response bodies.
export async function placeNames(env: Env, ids: string[], visitor: string, requirePlace = false) {
  const found = new Map<string, PlaceName>()
  const controller = new AbortController()
  const deadline = new Promise<void>(resolve => {
    controller.signal.addEventListener('abort', () => resolve(), { once: true })
  })
  const timer = setTimeout(() => controller.abort(), 3000)
  const work = [...new Set(ids)].map(async id => {
    const value = await placeName(env, id, visitor, controller.signal)
    found.set(id, value)
  })
  const results = await Promise.race([Promise.allSettled(work), deadline])
  clearTimeout(timer)
  if (requirePlace && results?.some(r => r.status === 'rejected' &&
    r.reason instanceof Failure && r.reason.code === 'not_found')) throw new Failure('not_found')
  return found
}

export async function details(env: Env, id: string, visitor: { ip: string } | { account: string; ip?: string }): Promise<Details> {
  const known = recent.get(env.DB) ?? new Map<string, { until: number; value: Details }>()
  recent.set(env.DB, known)
  const now = Date.now()
  for (const [key, { until }] of known) if (until <= now) known.delete(key)
  const found = known.get(id)
  if (found) return found.value
  // Confirmation runs without a browser. Charge the same account as the call.
  if ('account' in visitor) {
    if (visitor.ip) await limit(env, 'call-details-ip', visitor.ip, 8, 86400)
    await dailyLimit(env, visitor.ip ? 'callDetails' : 'bookingDetails', visitor.account)
  } else {
    await dailyLimit(env, 'details', visitor.ip)
  }
  const controller = new AbortController()
  const timeout = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new Failure('internal')), { once: true })
  })
  const timer = setTimeout(() => controller.abort(), 3000)
  const value = await Promise.race([lookUpDetails(env, id, controller.signal), timeout])
    .finally(() => clearTimeout(timer))
  known.set(id, { until: now + 60000, value })
  return value
}

async function lookUpDetails(env: Env, id: string, signal: AbortSignal) {
  const p = detail.parse(await lookup(env, id, DETAIL_FIELDS, signal))
  const flags = p.accessibilityOptions
  return {
    ...await presentation(p, await encryptionKey(env.SESSION_SECRET)),
    country: p.addressComponents.find(c => c.types.includes('country'))?.shortText,
    zone: p.timeZone?.id, address: p.formattedAddress, site: p.websiteUri,
    phone: p.internationalPhoneNumber?.trim(), periods: p.regularOpeningHours?.periods,
    googleListing: flags ? {
      wheelchairEntrance: flags.wheelchairAccessibleEntrance ?? null,
      wheelchairToilet: flags.wheelchairAccessibleRestroom ?? null,
      wheelchairSeating: flags.wheelchairAccessibleSeating ?? null,
    } : null,
  }
}
