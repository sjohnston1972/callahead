import { PhoneNumberSchema } from '@callahead/contract'

// Restrict to ordinary geographic and mobile ranges. Exclude NANP islands,
// service codes, toll-free, premium and non-geographic networks.
const destinations = {
  US_CA: /^\+1(?!(?:242|246|264|268|284|340|345|441|473|649|658|664|670|671|684|721|758|767|784|787|809|829|849|868|869|876|939|800|833|844|855|866|877|888|900|600|622|633|644|655|677|688|699|700|710|[2-9]11|500|52[1-9]|53[2356789]|54[24]|55[0-9]|566|577|588))[2-9]\d{2}(?!976|[2-9]11)[2-9]\d{6}$/,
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

export function demoNumber(number: string) {
  return PhoneNumberSchema.safeParse(number).success && Object.values(destinations).some(pattern => pattern.test(number))
}

export function branchNumber(country: string, phone?: string) {
  const number = phone?.replace(/[\s().-]/g, '')
  const pattern = new Map([['GB', destinations.GB], ['PT', destinations.PT], ['ES', destinations.ES], ['FR', destinations.FR]]).get(country)
  return number && pattern?.test(number) ? number : undefined
}
