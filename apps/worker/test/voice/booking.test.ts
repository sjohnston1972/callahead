// The booking rules that need no phone call.
import type { Finding } from '@callahead/contract'
import { describe, expect, it } from 'vitest'
import { clockExists } from '../../src/voice/times'
import { asksForMoney, bookingResult, cannotOffer, concerns, gotWorse, newWarnings, namesDay, namesPeople, namesTime, otherTimes, tableInWords } from '../../src/voice/booking'
import { RESULT_WORDS } from '../../src/voice/phrases'
import { labelRemover } from '../../src/voice/agent'
import { beforeSecrets, fill, heardOf, hide, secretsOf } from '../../src/voice/placeholders'

const finding = (change: Partial<Finding> = {}): Finding => ({
  id: 'f', questionId: 'peanuts', topic: 'peanuts', status: 'answered', value: 'yes', text: 'Staff said yes.', caveats: [],
  source: 'staff', observedAt: '2026-12-19T12:00:00Z', eligibleForSharing: false, ...change,
})
const ask = (draft?: Finding) => ({ key: 'peanuts', questionId: 'peanuts' as const, question: 'Peanuts?', draft })

describe('popup or button', () => {
  it('has no concerns only when every answer is yes without warnings', () => {
    expect(concerns([ask(finding()), ask(finding())], 'en-GB')).toEqual([])
    const texts = [
      finding({ caveats: ['One fryer.'] }),
      finding({ value: 'partial', text: 'Only the satay.' }),
      finding({ value: 'no', text: 'All of them.', caveats: ['Also the cake.'] }),
      finding({ status: 'unsure', value: 'unknown', text: 'Not sure.' }),
      undefined,
    ].map((draft) => concerns([ask(finding()), ask(draft)], 'en-GB').map(({ text }) => text))
    expect(texts).toEqual([['One fryer.'], ['Only the satay.'], ['All of them. Also the cake.'], ['Not sure.'], [RESULT_WORDS['en-GB'].unconfirmed]])
  })

  it('never hides a warning because the answer says nearly the same', () => {
    for (const [text, caveat] of [
      ['Staff said there is no risk of cross contamination.', 'Risk of cross contamination.'],
      ['Staff denied that the kitchen uses nuts, and that peanuts are present.', 'Peanuts are present.'],
      ['Staff did not say the soup contains peanuts.', 'The soup contains peanuts.'],
      ['Staff said that nobody knows if the soup contains peanuts.', 'The soup contains peanuts.'],
    ] as const) {
      expect(concerns([ask(finding({ value: 'partial', text, caveats: [caveat] }))], 'en-GB')[0]?.text).toBe(`${text} ${caveat}`)
    }
  })

  it('says which typed question it is about', () => {
    expect(concerns([{ key: 'F1', questionId: 'custom', question: 'Parking?', draft: undefined }], 'en-GB')[0]?.text).toContain('Parking?')
  })
})

it('knows if a sentence names the agreed time', () => {
  for (const text of ['Friday at 8 pm for [NAME]', 'às 20 horas', 'às 20h00', 'at 20:00, for 2']) expect(namesTime(text, '20:00')).toBe(true)
  for (const text of ["It's [NAME].", 'at 9 pm, for 2', 'Two people, [NAME]', 'at 8 am', 'at 8:30 pm']) expect(namesTime(text, '20:00')).toBe(false)
})

it('knows if a sentence names the day', () => {
  for (const text of ['Friday the 8th of January at 8 pm', 'dia 8 de janeiro', 'le 08 janvier à 20h']) expect(namesDay(text, '2027-01-08')).toBe(true)
  for (const text of ['The 8 pm one under [NAME].', 'a table for 8 at 8 pm', '8 people, 20:00', 'the 18th']) expect(namesDay(text, '2027-01-08')).toBe(false)
  // Issue #31.
  for (const text of ['Booked for 8 January at 8 pm.', 'para 8 de janeiro', 'pour le 8 janvier']) expect(namesDay(text, '2027-01-08')).toBe(true)
  for (const text of ['a party of 2 at 8 pm', 'a table of 2', 'mesa de 2 às 20h', 'un groupe de 2']) expect(namesDay(text, '2027-01-02')).toBe(false)
  // Words that only begin like a month. "May" and "mar" are left out too: unsure means one more read-back, which is safe.
  for (const text of ['for 2 outside at 8 pm', 'para 2 mais tarde às 20h', 'para 2 martes a las 20:00', 'pour 2 mardi à 20h', 'for 2 may be fine at 8 pm', 'for 2 decided at 8 pm']) {
    expect(namesDay(text, '2027-01-02')).toBe(false)
  }
  for (const text of ['para 2 de enero', 'for 2 Jan.', 'pour 2 février', 'para 2 de março', 'for 2 December']) expect(namesDay(text, text.includes('ec') ? '2027-12-02' : text.includes('é') || text.includes('ç') ? '2027-02-02' : '2027-01-02')).toBe(true)
})

it('knows when the number of people was said (#31)', () => {
  for (const text of ['15 January at 20:00 for 2, under [NAME].', 'a table for two', 'para duas pessoas', 'mesa de 2 às 20h', 'deux personnes le 15', '2 people at 8 pm', 'pour 2.'])
    expect(namesPeople(text, 2), text).toBe(true)
  for (const text of ['15 January at 20:00 under [NAME].', 'for 2 January', 'at 20:00', 'for 2 pm', 'for 12 people', 'a table for 3', 'for 2:30'])
    expect(namesPeople(text, 2), text).toBe(false)
})

it('knows more ways to say the number of people (#31)', () => {
  for (const text of ['deux couverts', 'the two of us', 'dos personas', 'duas pessoas']) expect(namesPeople(text, 2), text).toBe(true)
  for (const text of ['Uma pessoa, dia 15', 'Reserva de una persona', 'une personne', 'for 1']) expect(namesPeople(text, 1), text).toBe(true)
  for (const text of ['para um jantar', 'pour un dîner', 'para una cena', 'for one moment']) expect(namesPeople(text, 1), text).toBe(false)
  expect(namesPeople('a table for 5 May at 8 pm', 5)).toBe(false)
  expect(namesPeople('for 9/1', 9)).toBe(false)
  for (const [text, n] of [['pour 2 février', 2], ['para 3 de março', 3], ['pour 8 décembre', 8]] as const) expect(namesPeople(text, n), text).toBe(false)
  expect(namesPeople('dois adultos', 2)).toBe(true)
})

it('knows when staff ask for money (#27)', () => {
  for (const text of ['We need a deposit.', 'We take deposits for groups.', 'Can I take a card number?', 'precisamos de um depósito', 'precisamos de um deposito',
    'o cartao de credito', 'necesitamos una tarjeta', 'cobramos 10 euros por persona', 'un acompte de 20 euros', 'une empreinte bancaire',
    'il faut régler 20 euros', 'a booking fee of £5', 'prepayment is required', 'pedimos un anticipo', 'there is a cancellation charge', 'you will need to pay when you book', 'es prepago', 'deixar sinal', 'des frais d’annulation'])
    expect(asksForMoney(text), text).toBe(true)
  for (const text of ['o sinal está mau', 'la señal es mala', 'le poisson est très frais', 'free of charge', 'you can pay at the end, no problem', 'Let me check the book.', 'with caution'])
    expect(asksForMoney(text), text).toBe(false)
})

it('tells morning from evening when the words do', () => {
  expect(otherTimes('Only at 8 am or 12 pm.', '20:00')).toEqual(['8 am', '12 pm'])
  expect(otherTimes('12 am', '00:00')).toEqual([])
  expect(otherTimes('12 pm', '00:00')).toEqual(['12 pm'])
  expect(otherTimes('At 8:00, then.', '20:00')).toEqual([])
})

describe('when we must not offer', () => {
  const terms = { date: '2027-07-01', time: '20:00', partySize: 2 }
  it('needs somebody watching and a time that is still to come at the restaurant', () => {
    const before = Date.parse('2027-07-01T18:59:00Z') // 19:59 in Lisbon
    expect(cannotOffer(terms, 'Europe/Lisbon', 1, before)).toBeUndefined()
    expect(cannotOffer(terms, 'Europe/Lisbon', 0, before)).toBe('not_watching')
    expect(cannotOffer(terms, 'Europe/Lisbon', 1, before + 60_000)).toBe('time_passed')
    expect(cannotOffer(terms, 'Europe/Madrid', 1, before)).toBe('time_passed')
  })
})

it('gives the model a date with its weekday, so that it never works one out', () => {
  expect(tableInWords({ date: '2027-01-15', time: '20:00', partySize: 1 })).toBe('Friday 15 January 2027, 20:00, 1 person')
  expect(tableInWords({ date: '2027-01-15', time: '20:00', partySize: 2, condition: 'only high tables' })).toBe('Friday 15 January 2027, 20:00, 2 people, condition: "only high tables"')
})

it.each([
  ['We have 20:30.', ['20:30']],
  ['Às 20h30, ou 21 horas.', ['20h30', '21 horas']],
  ['8:30 pm or 9pm.', ['8:30 pm', '9pm']],
  ['Yes, 8 pm, that is 20:00, 20h or 8:00.', []],
  ['Friday 25 December 2026, 2 people, in 3 hours and 10 minutes.', []],
])('finds other clock times: %s', (text, others) => expect(otherTimes(text, '20:00')).toEqual(others))

describe('an answer gets worse', () => {
  const worse = (before: Finding | undefined, after: Finding) => [
    gotWorse(before ? { peanuts: before } : {}, { peanuts: after }),
    newWarnings(before ? { peanuts: before } : {}, { peanuts: after }),
  ]
  it.each([
    ['yes to no', finding(), finding({ value: 'no' })],
    ['yes to partial', finding(), finding({ value: 'partial' })],
    ['answered to unsure', finding({ value: 'partial' }), finding({ status: 'unsure', value: 'unknown' })],
    ['yes to nothing known', finding(), finding({ value: 'unknown' })],
    ['not known to no', undefined, finding({ value: 'no' })],
  ])('%s', (_, before, after) => expect(worse(before, after)[0]).toBe(true))

  it.each([
    ['a warning on a yes', finding(), finding({ caveats: ['One fryer.'] }), ['One fryer.']],
    ['a second one', finding({ caveats: ['One fryer.'] }), finding({ caveats: ['One fryer!', 'Also the oil.'] }), ['Also the oil.']],
    ['another one instead', finding({ value: 'partial', caveats: ['Tell us.'] }), finding({ value: 'partial', caveats: ['One fryer.'] }), ['One fryer.']],
    ['the same', finding({ caveats: ['One fryer.'] }), finding({ caveats: ['One fryer!'] }), []],
    ['no to yes', finding({ value: 'no' }), finding(), []],
    ['not known to yes with a warning', undefined, finding({ caveats: ['One fryer.'] }), ['One fryer.']],
    ['one on an unsure answer', finding({ status: 'unsure', value: 'unknown' }), finding({ status: 'unsure', value: 'unknown', caveats: ['Shared oil.'] }), ['Shared oil.']],
    ['another limit', finding({ value: 'partial', text: 'Only the terrace.' }), finding({ value: 'partial', text: 'Only the bar.' }), ['Only the bar.']],
    ['not known to a limit', undefined, finding({ value: 'partial', text: 'Only the bar.' }), ['Only the bar.']],
    ['not known to unsure, with a reason', undefined, finding({ status: 'unsure', value: 'unknown', text: 'The lift may be broken.' }), ['The lift may be broken.']],
    ['no to a limit', finding({ value: 'no' }), finding({ value: 'partial', text: 'Only the bar.' }), []],
    ['one more on a no', finding({ value: 'no' }), finding({ value: 'no', caveats: ['Also the cake.'] }), ['Also the cake.']],
  ])('%s', (_, before, after, warnings) => expect(worse(before, after)).toEqual([false, warnings]))
})

describe('what became of the booking', () => {
  it.each([
    ['agreed', 'agreed', 'confirmed'],
    ['agreed', 'unclear', 'unconfirmed'],
    ['agreed', 'not_agreed', 'unconfirmed'],
    ['agreed', null, 'unconfirmed'],
    ['full', 'agreed', 'unconfirmed'],
    ['full', 'unclear', 'unconfirmed'],
    ['full', 'not_agreed', 'full'],
    ['deposit', null, 'deposit'],
    [undefined, 'not_agreed', 'call_ended'],
    [undefined, 'agreed', 'unconfirmed'],
    [undefined, null, 'unconfirmed'],
  ] as const)('agent: %s, check: %s => %s', (told, checked, result) => {
    const { status, reason } = bookingResult(told, checked)
    expect(reason ?? status).toBe(result)
    expect(status === 'not_booked').toBe(reason !== undefined)
  })
})

describe('the name and number', () => {
  const secrets = secretsOf({ date: '2027-01-15', time: '20:00', partySize: 2, firstName: 'Zoë', lastName: "O'Neill-Núñez", phoneNumber: '+447700900123' }, 'en-GB')

  it('are put in only on the way to the phone', () => {
    expect(fill('For [NAME], please.', secrets)).toBe("For Zoë O'Neill-Núñez, please.")
    expect(fill('[NAME_SPELLED]', secrets)).toBe('Z, O, Ë. O, N, E, I, L, L, N, Ú, Ñ, E, Z')
    expect(fill('[PHONE]', secrets)).toBe('plus 4 4 7, 7 0 0, 9 0 0, 1 2 3')
    expect(fill('[NAME] [PHONE]', undefined)).toBe(' ')
  })

  it('stay whole when the model sends them in pieces', () => {
    const remove = labelRemover()
    const words = ['For [NA', 'ME_SPEL', 'LED], and [', 'PHONE]. [F1] Ok?'].map((piece) => remove(piece).words)
    expect(words.join('')).toBe('For [NAME_SPELLED], and [PHONE]. Ok?')
    for (const word of words) expect(word).not.toMatch(/\[[^\]]*$/)
  })

  it('are taken out again of what Twilio says staff heard, also when they were cut off in the middle', () => {
    const text = 'A table for [NAME], please. Is it free?'
    expect(heardOf(text, 'A table', secrets)).toBe('A table')
    expect(heardOf(text, "A table for Zoë O'Ne", secrets)).toBe('A table for')
    expect(heardOf(text, "A table for Zoë O'Neill-Núñez", secrets)).toBe('A table for [NAME]')
    expect(heardOf(text, "A table for Zoë O'Neill-Núñez, please. Is", secrets)).toBe('A table for [NAME], please. Is')
    expect(heardOf(text, "a table for ZOË O NEILL NÚÑEZ. Please", secrets)).toBe('A table for [NAME], please')
    expect(heardOf(text, 'Something else', secrets)).toBeUndefined()
    expect(beforeSecrets(text, 'A desk for Zo', secrets)).toBe('A table for')
    expect(beforeSecrets('Something else.', 'four four', secrets)).toBe('Something')
    expect(heardOf(text, '', secrets)).toBe('')
  })

  it('are hidden when staff repeat them', () => {
    expect(hide("ZOË O'NEILL-NÚÑEZ, yes.", secrets)).toBe('[NAME], yes.')
    expect(hide('So, zoë, for two?', secrets)).toBe('So, [NAME], for two?')
    expect(hide('That is 07700 900 123?', secrets)).toBe('That is [PHONE]?')
    expect(hide('+44 7700 900123', secrets)).toBe('[PHONE]')
    expect(hide('At 20:00 for 2, table 12.', secrets)).toBe('At 20:00 for 2, table 12.')
  })
})

// Issue #7: on 28 March 2027 the clocks in London and Lisbon jump from 01:00 to 02:00.
it('knows which clock times do not exist on the day the clocks change', () => {
  for (const zone of ['Europe/London', 'Europe/Lisbon']) {
    expect(clockExists(zone, '2027-03-28', '01:30')).toBe(false)
    expect(clockExists(zone, '2027-03-28', '02:30')).toBe(true)
    expect(clockExists(zone, '2027-03-27', '01:30')).toBe(true)
  }
  expect(clockExists('Europe/Madrid', '2027-03-28', '02:30')).toBe(false)
  expect(clockExists('Europe/London', '2027-10-31', '01:30')).toBe(true) // twice, but it exists
  expect(clockExists('Europe/London', '2027-02-30', '20:00')).toBe(false)
})

it.each([
  ['Zoë', 'Quillfeather', '𝒜 Zoë is here', '𝒜 [NAME] is here'],
  ['Zoë', 'Quillfeather', '𠀀 Zoë 𠀀 Zoe, 07700 900456', '𠀀 [NAME] 𠀀 [NAME], [PHONE]'],
  ['Zoë', 'Quillfeather', 'Zoe\u0308 and QUILLFEATHER', '[NAME] and [NAME]'],
  ['Sean', "O'Brien", 'For O’Brien, yes', 'For [NAME], yes'],
  ['Ana', 'Silva', 'Não há mesas, Aná. Silvas?', 'Não há mesas, [NAME]. Silvas?'],
])('hides the name %s %s in "%s"', (firstName, lastName, text, hidden) => {
  const secrets = secretsOf({ date: '2027-01-15', time: '20:00', partySize: 2, firstName, lastName, phoneNumber: '+447700900456' }, 'en-GB')
  expect(hide(text, secrets)).toBe(hidden)
})
