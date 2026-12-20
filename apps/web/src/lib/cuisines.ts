/** The kinds of food in the "Find a restaurant" steps, with the words sent to the restaurant search. */
export const CUISINES = {
  portuguese: 'Portuguese restaurants',
  spanish: 'Spanish restaurants',
  french: 'French restaurants',
  italian: 'Italian restaurants',
  seafood: 'Seafood restaurants',
  indian: 'Indian restaurants',
  japanese: 'Japanese restaurants',
  vegetarian: 'Vegetarian restaurants',
  informal: 'Cafes, bars, pubs and bakeries',
} as const

export type Cuisine = keyof typeof CUISINES
export const CUISINE_IDS = Object.keys(CUISINES) as Cuisine[]
