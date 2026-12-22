// The diner's name and number never go into a prompt. The model writes [NAME], and our code puts the real
// words in just before they go to Twilio, and takes them out of whatever Twilio reports back.
import type { BookingRequest, Language } from '@callahead/contract'

export type Secrets = { NAME: string; NAME_SPELLED: string; PHONE: string; names: string[]; hidden: RegExp[] }
type Key = 'NAME' | 'NAME_SPELLED' | 'PHONE'
const PLACEHOLDER = /\[(NAME_SPELLED|NAME|PHONE)\]/g

const PLUS: Record<Language, string> = { 'en-GB': 'plus', 'pt-PT': 'mais', 'es-ES': 'más', 'fr-FR': 'plus' }

export function secretsOf({ firstName, lastName, phoneNumber }: BookingRequest, speaking: Language): Secrets {
  const spell = (name: string) => (name.toUpperCase().match(/\p{L}\p{M}*/gu) ?? []).join(', ')
  const digits = phoneNumber.slice(1).match(/\d{1,3}/g) ?? []
  return {
    NAME: `${firstName} ${lastName}`,
    NAME_SPELLED: `${spell(firstName)}. ${spell(lastName)}`,
    // Digit by digit, with short pauses. Otherwise the voice reads a number in the millions.
    PHONE: `${PLUS[speaking]} ${digits.map((group) => [...group].join(' ')).join(', ')}`,
    names: [firstName, lastName],
    hidden: [
      new RegExp([`${firstName} ${lastName}`, lastName, firstName].map((name) => `(?<!\\p{L})${escaped(withoutAccents(name))}(?!\\p{L})`).join('|'), 'giu'),
      // The last nine digits, whatever comes before them: "+44", "0044" or "0".
      new RegExp(`\\+?[\\d\\s.-]*${[...phoneNumber.slice(1).slice(-9)].join('[\\s.,-]*')}`, 'g'),
    ],
  }
}

/** Without secrets, before the diner's tap, the placeholders are left out. */
export function fill(text: string, secrets: Secrets | undefined): string {
  return text.replace(PLACEHOLDER, (_, key: Key) => secrets?.[key] ?? '')
}

/** Only letters and digits: Twilio writes the same words with other commas, spaces and capitals. */
const plain = (text: string) => [...text.toLowerCase()].filter((character) => /[\p{L}\p{N}]/u.test(character))

/**
 * `heard` is the start of what we said, in the real words. Returns the same part of our own text, never half a name.
 * Undefined if these words are not from this text.
 */
export function heardOf(text: string, heard: string, secrets: Secrets | undefined): string | undefined {
  const own = text.trimStart()
  if (!secrets) return own.startsWith(heard) ? heard : undefined
  const wanted = plain(heard)
  if (!plain(fill(own, secrets)).join('').startsWith(wanted.join(''))) return undefined
  let left = wanted.length
  let result = ''
  for (const part of own.split(/(\[(?:NAME_SPELLED|NAME|PHONE)\])/)) {
    if (left <= 0) break
    if (/^\[[A-Z_]+\]$/.test(part)) {
      left -= plain(fill(part, secrets)).length
      if (left < 0) break
      result += part
      continue
    }
    for (const character of part) {
      if (left <= 0) break
      left -= plain(character).length
      result += character
    }
  }
  return result.trim()
}

/** When Twilio's words match nothing that we said: about as much of our own text, up to a name. Never Twilio's words. */
export function beforeSecrets(text: string, heard: string, secrets: Secrets | undefined): string {
  if (!secrets) return heard
  const at = text.search(PLACEHOLDER)
  return text.slice(0, at < 0 ? heard.length : at).trim()
}

/** Letter by letter, so the length stays the same. Speech recognition often leaves accents out, or adds them. */
const withoutAccents = (text: string) =>
  text.normalize('NFC').replace(/’/g, "'").replace(/\p{L}/gu, (letter) => (letter.length === 1 ? letter.normalize('NFD').charAt(0) : letter))

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Staff are still speaking, and may be in the middle of the name or the number. `hide` does not know half of one,
 * so these words must not go to a model yet. Times such as "20:00" are no number.
 */
export function mayEndInSecret(text: string, { NAME, names }: Pick<Secrets, 'NAME' | 'names'>): boolean {
  if (/\d(?:[\s.,-]*\d){3}/.test(text.replace(/\b\d{1,2}[:.h]\d\d\b/g, ' '))) return true
  const said = withoutAccents(text).toLowerCase().replace(/[\s.,!?]+$/, '')
  return [NAME, ...names].some((name) => {
    const letters = withoutAccents(name).toLowerCase()
    for (let length = 2; length <= letters.length; length++) {
      const start = letters.slice(0, length)
      if (said.endsWith(start) && !/[\p{L}\p{N}]$/u.test(said.slice(0, -length))) return true
    }
    return false
  })
}

/** Hides exact repeats by staff. Speech recognition can garble a name, so this cannot be complete. */
export function hide(text: string, { hidden: [names = /$^/, number = /$^/] }: Secrets): string {
  const whole = text.normalize('NFC')
  let result = ''
  let from = 0
  for (const found of withoutAccents(whole).matchAll(names)) {
    result += `${whole.slice(from, found.index)}[NAME]`
    from = found.index + found[0].length
  }
  return (result + whole.slice(from)).replace(number, (found) => `${/^\s*/.exec(found)?.[0] ?? ''}[PHONE]`)
}
