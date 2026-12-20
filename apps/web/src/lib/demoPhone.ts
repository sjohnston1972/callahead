import { PhoneNumberSchema } from '@callahead/contract'

/**
 * Inbound Twilio numbers for the phone-in demo (SPEC section 12.1a).
 * Judges can ring either number directly and play the restaurant without a demo code.
 */
export const DEMO_PHONE_IN_NUMBERS = [
  { label: '+44 141 673 6572 (UK)', href: 'tel:+441416736572' },
  { label: '+1 656 219 4594 (US)', href: 'tel:+16562194594' },
] as const

export type DemoCountryKey =
  | 'GB'
  | 'US_CA'
  | 'PT'
  | 'ES'
  | 'IE'
  | 'FR'
  | 'DE'
  | 'NL'
  | 'IT'
  | 'AU'
  | 'IN'

export interface DemoCountryOption {
  key: DemoCountryKey
  dialCode: string
  label: string
  /**
   * True when the country uses a national trunk prefix '0' that must be dropped in E.164.
   * False for Italy (where geographic area codes start with a significant '0', e.g. 06 -> +3906...),
   * Portugal, Spain, and US/Canada.
   */
  stripLeadingZero: boolean
}

export const DEMO_COUNTRIES: readonly DemoCountryOption[] = [
  { key: 'GB', dialCode: '+44', label: 'United Kingdom (+44)', stripLeadingZero: true },
  { key: 'US_CA', dialCode: '+1', label: 'United States / Canada (+1)', stripLeadingZero: false },
  { key: 'PT', dialCode: '+351', label: 'Portugal (+351)', stripLeadingZero: false },
  { key: 'ES', dialCode: '+34', label: 'Spain (+34)', stripLeadingZero: false },
  { key: 'IE', dialCode: '+353', label: 'Ireland (+353)', stripLeadingZero: true },
  { key: 'FR', dialCode: '+33', label: 'France (+33)', stripLeadingZero: true },
  { key: 'DE', dialCode: '+49', label: 'Germany (+49)', stripLeadingZero: true },
  { key: 'NL', dialCode: '+31', label: 'Netherlands (+31)', stripLeadingZero: true },
  { key: 'IT', dialCode: '+39', label: 'Italy (+39)', stripLeadingZero: false },
  { key: 'AU', dialCode: '+61', label: 'Australia (+61)', stripLeadingZero: true },
  { key: 'IN', dialCode: '+91', label: 'India (+91)', stripLeadingZero: true },
] as const

/**
 * Exact destination patterns matching apps/worker/src/api/numbers.ts.
 * Restricts demo calls to ordinary geographic and mobile ranges.
 */
export const DEMO_DESTINATION_PATTERNS: Record<DemoCountryKey, RegExp> = {
  US_CA:
    /^\+1(?!(?:242|246|264|268|284|340|345|441|473|649|658|664|670|671|684|721|758|767|784|787|809|829|849|868|869|876|939|800|833|844|855|866|877|888|900|600|622|633|644|655|677|688|699|700|710|[2-9]11|500|52[1-9]|53[2356789]|54[24]|55[0-9]|566|577|588))[2-9]\d{2}(?!976|[2-9]11)[2-9]\d{6}$/,
  GB: /^\+44(?:[12]\d{8,9}|7[1-57-9]\d{8})$/,
  PT: /^\+351(?:2\d|9[1236])\d{7}$/,
  ES: /^\+34(?:6\d|7[1-4]|[89][1-8])\d{7}$/,
  IE: /^\+353(?!700)(?:1\d{7}|[245679]\d{7,8}|8[35679]\d{7})$/,
  FR: /^\+33[1-7]\d{8}$/,
  DE: /^\+49(?!800|900|700)(?:1[567]\d{8,9}|[2-9]\d{5,10})$/,
  NL: /^\+31[1-7]\d{8}$/,
  IT: /^\+39(?:0\d{6,10}|3\d{8,9})$/,
  AU: /^\+61[23478]\d{8}$/,
  IN: /^\+91[6-9]\d{9}$/,
}

export function isValidDemoPhoneNumber(e164: string): boolean {
  if (!PhoneNumberSchema.safeParse(e164).success) return false
  return Object.values(DEMO_DESTINATION_PATTERNS).some((pattern) => pattern.test(e164))
}

/**
 * Formats a country dial code + local phone input into E.164, respecting
 * country-specific leading zero rules (for example keeping Italy's significant '0').
 */
export function buildE164PhoneNumber(countryDialCode: string, localInput: string): string {
  const cleaned = localInput.trim().replace(/[\s().-]+/g, '')
  if (!cleaned) return ''
  if (cleaned.startsWith('+')) {
    return cleaned
  }
  const country = DEMO_COUNTRIES.find((c) => c.dialCode === countryDialCode)
  const shouldStripZero = country ? country.stripLeadingZero : true
  const national = shouldStripZero && cleaned.startsWith('0') ? cleaned.slice(1) : cleaned
  return `${countryDialCode}${national}`
}
