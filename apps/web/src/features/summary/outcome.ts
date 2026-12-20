import type { Finding, Topic } from '@callahead/contract'

const ingredients = ['avoid', 'cannot'] as const
// Pairs index need met / not met. Coeliac suitability cannot be reduced to ingredient avoidance.
const words = {
  peanuts: ingredients,
  tree_nuts: ingredients,
  almond: ingredients,
  hazelnut: ingredients,
  walnut: ingredients,
  cashew: ingredients,
  pecan: ingredients,
  brazil_nut: ingredients,
  pistachio: ingredients,
  macadamia: ingredients,
  fish: ingredients,
  shellfish: ingredients,
  molluscs: ingredients,
  wheat: ingredients,
  gluten_coeliac: [null, null],
  milk: ingredients,
  egg: ingredients,
  sesame: ingredients,
  soya: ingredients,
  cross_contact: ['separate', 'shared'],
  allergen_menu: ['available', 'unavailable'],
  step_free_route: ['step', 'steps'],
  doors_and_steps: ['clear', 'obstruction'],
  accessible_toilet: ['yes', 'no'],
} as const satisfies Record<Topic, readonly [string | null, string | null]>

export function outcome({
  questionId,
  status,
  value,
  caveats,
}: Pick<Finding, 'questionId' | 'status' | 'value' | 'caveats'>) {
  if (status !== 'answered' || value === 'unknown' || questionId === 'custom') return null
  if (questionId === 'gluten_coeliac') return null
  // A good answer with a warning must never look like a plain yes in a quick scan.
  if (value === 'partial' || (value === 'yes' && caveats.length > 0)) return 'details'
  return words[questionId][value === 'yes' ? 0 : 1]
}
