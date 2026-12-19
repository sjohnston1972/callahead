// The topics a user can ask about (SPEC section 10) and the exact question for each.
import { z } from 'zod'

export const TopicSchema = z.enum([
  'peanuts',
  'tree_nuts',
  'almond',
  'hazelnut',
  'walnut',
  'cashew',
  'pecan',
  'brazil_nut',
  'pistachio',
  'macadamia',
  'fish',
  'shellfish',
  'molluscs',
  'wheat',
  'gluten_coeliac',
  'milk',
  'egg',
  'sesame',
  'soya',
  'cross_contact',
  'allergen_menu',
  'step_free_route',
  'doors_and_steps',
  'accessible_toilet',
])
export type Topic = z.infer<typeof TopicSchema>

/** One question per topic, so a question ID is its topic, or 'custom'. */
export const QuestionIdSchema = z.enum([...TopicSchema.options, 'custom'])
export type QuestionId = z.infer<typeof QuestionIdSchema>

export type TopicGroup = 'nuts' | 'seafood' | 'cereals' | 'other' | 'cross_contact' | 'menu' | 'access'

export type TopicInfo = {
  /** Group in the question selector. */
  group: TopicGroup
  /** Heading in the call summary. */
  summaryGroup: 'food' | 'access'
  /** English label. */
  label: string
  /** English wording of the question the agent should convey. */
  question: string
  /**
   * What `value: 'yes'` means. It always means "the diner's need is met",
   * NOT that staff said the word yes. Example: "yes, we share the fryer"
   * is recorded as 'no' for cross_contact.
   */
  yesMeans: string
}

// All ingredient topics follow the same pattern as peanuts.
function ingredient(group: TopicGroup, label: string, inSentence: string): TopicInfo {
  return {
    group,
    summaryGroup: 'food',
    label,
    question: `Which dishes contain ${inSentence}? Can any be prepared without ${inSentence}?`,
    yesMeans: `Staff say there are dishes without ${inSentence}, or that can be prepared without ${inSentence}.`,
  }
}

export const TOPICS: Record<Topic, TopicInfo> = {
  peanuts: ingredient('nuts', 'Peanuts', 'peanuts'),
  tree_nuts: ingredient('nuts', 'Tree nuts (any)', 'tree nuts'),
  almond: ingredient('nuts', 'Almond', 'almonds'),
  hazelnut: ingredient('nuts', 'Hazelnut', 'hazelnuts'),
  walnut: ingredient('nuts', 'Walnut', 'walnuts'),
  cashew: ingredient('nuts', 'Cashew', 'cashews'),
  pecan: ingredient('nuts', 'Pecan', 'pecans'),
  brazil_nut: ingredient('nuts', 'Brazil nut', 'Brazil nuts'),
  pistachio: ingredient('nuts', 'Pistachio', 'pistachios'),
  macadamia: ingredient('nuts', 'Macadamia', 'macadamia nuts'),
  fish: ingredient('seafood', 'Fish', 'fish'),
  shellfish: ingredient('seafood', 'Shellfish (crustaceans)', 'shellfish such as prawns or crab'),
  molluscs: ingredient('seafood', 'Molluscs', 'molluscs such as mussels or squid'),
  wheat: ingredient('cereals', 'Wheat', 'wheat'),
  gluten_coeliac: {
    group: 'cereals',
    summaryGroup: 'food',
    label: 'Gluten / coeliac',
    // Always includes cross-contact: a "gluten-free" label alone is not enough.
    question:
      'Which dishes are suitable for someone with coeliac disease? Are they prepared separately from food containing gluten, including utensils, surfaces and frying oil?',
    yesMeans:
      'Staff say there are dishes suitable for a coeliac AND that they are kept separate from gluten. A gluten-free label alone is never enough.',
  },
  milk: ingredient('other', 'Milk', 'milk'),
  egg: ingredient('other', 'Egg', 'egg'),
  sesame: ingredient('other', 'Sesame', 'sesame'),
  soya: ingredient('other', 'Soya', 'soya'),
  cross_contact: {
    group: 'cross_contact',
    summaryGroup: 'food',
    label: 'Shared equipment',
    question: 'Are utensils, preparation surfaces or frying oil shared?',
    yesMeans: 'Staff say utensils, surfaces and frying oil are kept separate. Shared equipment is no.',
  },
  allergen_menu: {
    group: 'menu',
    summaryGroup: 'food',
    label: 'Allergen menu',
    question: 'Is there an allergen menu and how can a diner get it?',
    yesMeans: 'Staff say there is an allergen menu.',
  },
  step_free_route: {
    group: 'access',
    summaryGroup: 'access',
    label: 'Step-free route to a table',
    question: 'Is there a step-free route from the street to a dining table?',
    yesMeans: 'Staff say the whole route from street to table is step-free.',
  },
  doors_and_steps: {
    group: 'access',
    summaryGroup: 'access',
    label: 'Narrow doors or steps inside',
    question: 'Are there narrow doors or steps inside?',
    yesMeans: 'Staff say there are NO narrow doors or internal steps. Narrow doors or steps are no.',
  },
  accessible_toilet: {
    group: 'access',
    summaryGroup: 'access',
    label: 'Accessible toilet',
    question: 'Is there a wheelchair-accessible toilet on a step-free route?',
    yesMeans: 'Staff say there is a wheelchair-accessible toilet and the route to it is step-free.',
  },
}
