import { TopicSchema } from '@callahead/contract'
import { describe, it, expect } from 'vitest'
import { outcome } from '../src/features/summary/outcome'
describe('need met labels', () => {
  for (const questionId of [...TopicSchema.options, 'custom'] as const) {
    it(questionId, () => {
      const expected: Record<string, (string | null)[]> = {
        cross_contact: ['separate', 'shared'],
        step_free_route: ['step', 'steps'],
        accessible_toilet: ['yes', 'no'],
        allergen_menu: ['available', 'unavailable'],
        doors_and_steps: ['clear', 'obstruction'],
        gluten_coeliac: [null, null],
        custom: [null, null],
      }
      const values = ['yes', 'no', 'partial', 'unknown'] as const
      expect(values.map((value) => outcome({ questionId, status: 'answered', value, caveats: [] }))).toEqual([
        ...(expected[questionId] ?? ['avoid', 'cannot']),
        questionId === 'custom' || questionId === 'gluten_coeliac' ? null : 'details',
        null,
      ])
      // With a warning, a good answer never gets a plain good word.
      expect([null, 'details']).toContain(
        outcome({ questionId, status: 'answered', value: 'yes', caveats: ['Ask the chef.'] }),
      )
      for (const status of ['unsure', 'not_asked', 'no_answer'] as const)
        for (const value of values) expect(outcome({ questionId, status, value, caveats: [] })).toBeNull()
    })
  }
})
