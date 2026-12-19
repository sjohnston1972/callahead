import {
  TOPICS,
  type CallEvent,
  type Finding,
  type Language,
  type Topic,
} from '@callahead/contract'

export type MockCallScenario =
  | 'casa_lima'
  | 'busy'
  | 'no_answer'
  | 'declined'
  | 'failed_partial'
  | 'drop_and_resume'
  | 'scheduled'

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

export type CallEventPayload = DistributiveOmit<CallEvent, 'callId' | 'seq' | 'at'>

export interface ScriptStep {
  /** Delay in milliseconds in normal (~60s Casa Lima) mode before this step fires. */
  delayMs: number
  /** Delay in milliseconds in fast (test) mode before this step fires. */
  fastDelayMs: number
  /** Event payload without callId, seq, and at (assigned at emission time). */
  event: CallEventPayload
  /** If true, simulates an unexpected SSE disconnect right after this event is sent once. */
  dropStreamAfter?: boolean
}

export interface CallScriptPlan {
  scenario: MockCallScenario
  steps: ScriptStep[]
  summaryText?: string
  /** Optional scheduledFor timestamp used on initial queued state. */
  scheduledFor?: string
  /** Initial statusDetail on the queued call before events run. */
  initialStatusDetail?: string
}

export function scenarioForBranch(branchId: string): MockCallScenario {
  switch (branchId) {
    case 'branch-casa-lima':
      return 'casa_lima'
    case 'branch-oliveira':
      return 'busy'
    case 'branch-tejo':
      return 'no_answer'
    case 'branch-chiado':
      return 'declined'
    case 'branch-principe':
      return 'failed_partial'
    case 'branch-mouraria':
      return 'drop_and_resume'
    default:
      return 'casa_lima'
  }
}

function makeFinding(
  id: string,
  topic: Topic | 'custom',
  status: Finding['status'],
  value: Finding['value'],
  text: string,
  caveats: string[],
  observedAt: string,
  eligibleForSharing: boolean,
): Finding {
  return {
    id,
    questionId: topic,
    topic,
    status,
    value,
    text,
    caveats,
    source: 'staff',
    observedAt,
    eligibleForSharing,
  }
}

/**
 * Generates deterministic, contract-compliant scripted call steps for each branch scenario.
 * Every step's event (once stamped with callId, seq, at) passes CallEventSchema.
 */
export function buildCallScript(options: {
  scenario: MockCallScenario
  questionIds: readonly Topic[]
  customQuestion?: string
  spokenLang: Language
  readingLang: Language
  nowIso: string
}): CallScriptPlan {
  const { scenario, questionIds, customQuestion, spokenLang, readingLang, nowIso } = options
  const sameLang = spokenLang === readingLang

  const captionEvent = (params: {
    utteranceId: string
    final: boolean
    speaker: 'staff' | 'assistant'
    original: string
    originalLang?: Language
    translated?: string
    translationStatus?: 'not_needed' | 'pending' | 'ok' | 'uncertain' | 'failed'
  }): CallEventPayload => {
    const lang = params.originalLang ?? spokenLang
    if (params.translationStatus) {
      return {
        type: 'caption',
        utteranceId: params.utteranceId,
        final: params.final,
        speaker: params.speaker,
        original: params.original,
        originalLang: lang,
        ...(params.translated !== undefined ? { translated: params.translated } : {}),
        translationStatus: params.translationStatus,
      }
    }
    if (sameLang || lang === readingLang) {
      return {
        type: 'caption',
        utteranceId: params.utteranceId,
        final: params.final,
        speaker: params.speaker,
        original: params.original,
        originalLang: lang,
        translationStatus: 'not_needed',
      }
    }
    return {
      type: 'caption',
      utteranceId: params.utteranceId,
      final: params.final,
      speaker: params.speaker,
      original: params.original,
      originalLang: lang,
      ...(params.translated !== undefined ? { translated: params.translated } : {}),
      translationStatus: params.translated !== undefined ? 'ok' : 'pending',
    }
  }

  if (scenario === 'busy') {
    return {
      scenario,
      initialStatusDetail: 'Dialling',
      steps: [
        { delayMs: 1200, fastDelayMs: 60, event: { type: 'state', state: 'ringing' } },
        {
          delayMs: 3500,
          fastDelayMs: 100,
          event: { type: 'state', state: 'busy', statusDetail: 'Line busy after retries' },
        },
      ],
    }
  }

  if (scenario === 'no_answer') {
    return {
      scenario,
      initialStatusDetail: 'Dialling',
      steps: [
        { delayMs: 1200, fastDelayMs: 60, event: { type: 'state', state: 'ringing' } },
        {
          delayMs: 4000,
          fastDelayMs: 100,
          event: { type: 'state', state: 'no_answer', statusDetail: 'No reply from restaurant' },
        },
      ],
    }
  }

  if (scenario === 'scheduled') {
    const scheduledIso = new Date(Date.parse(nowIso) + 2 * 60 * 60 * 1000)
      .toISOString()
      .replace(/\.\d{3}Z$/, 'Z')
    return {
      scenario,
      scheduledFor: scheduledIso,
      initialStatusDetail: 'Scheduled outside busy service hours',
      steps: [
        {
          delayMs: 60_000,
          fastDelayMs: 60_000,
          event: {
            type: 'state',
            state: 'queued',
            scheduledFor: scheduledIso,
            statusDetail: 'Scheduled outside busy service hours',
          },
        },
      ],
    }
  }

  if (scenario === 'declined') {
    return {
      scenario,
      initialStatusDetail: 'Dialling',
      steps: [
        { delayMs: 1000, fastDelayMs: 50, event: { type: 'state', state: 'ringing' } },
        {
          delayMs: 1800,
          fastDelayMs: 60,
          event: { type: 'state', state: 'connected', statusDetail: 'Greeting staff' },
        },
        {
          delayMs: 1500,
          fastDelayMs: 60,
          event: captionEvent({
            utteranceId: 'utt-dec-1',
            final: true,
            speaker: 'staff',
            original: 'Bistro Chiado, boa tarde.',
            translated: 'Bistro Chiado, good afternoon.',
          }),
        },
        {
          delayMs: 2000,
          fastDelayMs: 60,
          event: captionEvent({
            utteranceId: 'utt-dec-2',
            final: true,
            speaker: 'assistant',
            original:
              'Olá, sou um assistente automático a ligar por um cliente. Posso fazer algumas perguntas breves sobre alergias e acesso?',
            translated:
              'Hello, I am an automated assistant calling for a customer. May I ask a few quick questions about allergies and access?',
          }),
        },
        {
          delayMs: 2200,
          fastDelayMs: 80,
          event: captionEvent({
            utteranceId: 'utt-dec-3',
            final: true,
            speaker: 'staff',
            original: 'Desculpe, não atendemos chamadas automáticas. Obrigado.',
            translated: 'Sorry, we do not take automated calls. Thank you.',
          }),
        },
        {
          delayMs: 1400,
          fastDelayMs: 80,
          event: { type: 'state', state: 'declined', statusDetail: 'Staff declined automated call' },
        },
      ],
    }
  }

  if (scenario === 'failed_partial') {
    const selected = questionIds.length > 0 ? [...questionIds] : (['peanuts', 'cross_contact', 'step_free_route'] as Topic[])
    const firstTopic = selected[0] ?? 'peanuts'
    const secondTopic = selected[1]
    const remainingTopics = selected.slice(2)

    const firstFinding = makeFinding(
      `finding-${firstTopic}`,
      firstTopic,
      'answered',
      'partial',
      'Staff said some dishes can be prepared without the allergen, though desserts may contain traces.',
      ['Confirm ingredients with the kitchen before ordering.'],
      nowIso,
      true,
    )
    const partialFindings: Finding[] = [firstFinding]

    if (secondTopic) {
      partialFindings.push(
        makeFinding(
          `finding-${secondTopic}`,
          secondTopic,
          'no_answer',
          'unknown',
          'The call disconnected before staff finished answering this question.',
          [],
          nowIso,
          false,
        ),
      )
    }

    for (const topic of remainingTopics) {
      partialFindings.push(
        makeFinding(
          `finding-${topic}`,
          topic,
          'not_asked',
          'unknown',
          'This question was not reached before the call ended.',
          [],
          nowIso,
          false,
        ),
      )
    }

    const steps: ScriptStep[] = [
      { delayMs: 1000, fastDelayMs: 50, event: { type: 'state', state: 'ringing' } },
      {
        delayMs: 1800,
        fastDelayMs: 60,
        event: { type: 'state', state: 'connected', statusDetail: 'Asking questions' },
      },
      {
        delayMs: 1800,
        fastDelayMs: 60,
        event: captionEvent({
          utteranceId: 'utt-fail-1',
          final: true,
          speaker: 'staff',
          original: 'Cantina Príncipe, boa tarde.',
          translated: 'Cantina Príncipe, good afternoon.',
        }),
      },
      {
        delayMs: 2000,
        fastDelayMs: 60,
        event: captionEvent({
          utteranceId: 'utt-fail-2',
          final: true,
          speaker: 'assistant',
          original:
            'Olá, sou um assistente automático a ligar por um cliente. Quais os pratos que contêm este alergénio?',
          translated:
            'Hello, I am an automated assistant calling for a customer. Which dishes contain this allergen?',
        }),
      },
      {
        delayMs: 2500,
        fastDelayMs: 80,
        event: captionEvent({
          utteranceId: 'utt-fail-3',
          final: true,
          speaker: 'staff',
          original: 'Os pratos principais podem ser preparados sem, mas as sobremesas podem ter vestígios.',
          translated: 'Main dishes can be prepared without it, though desserts may contain traces.',
        }),
      },
      {
        delayMs: 700,
        fastDelayMs: 50,
        event: { type: 'finding', finding: firstFinding },
      },
      {
        delayMs: 2200,
        fastDelayMs: 80,
        event: captionEvent({
          utteranceId: 'utt-fail-4',
          final: true,
          speaker: 'staff',
          original: 'Espere um segundo que a linha está a falhar...',
          translationStatus: 'failed',
        }),
      },
      ...partialFindings.slice(1).map((finding) => ({
        delayMs: 500,
        fastDelayMs: 40,
        event: { type: 'finding' as const, finding },
      })),
      {
        delayMs: 1200,
        fastDelayMs: 80,
        event: { type: 'state', state: 'failed', statusDetail: 'Connection to phone line dropped' },
      },
    ]

    return {
      scenario,
      initialStatusDetail: 'Dialling',
      summaryText:
        'The call was interrupted part way through. One answer was recorded before the line dropped; remaining questions were not completed.',
      steps,
    }
  }

  if (scenario === 'drop_and_resume') {
    const findingRoute = makeFinding(
      'finding-mouraria-route',
      'step_free_route',
      'answered',
      'yes',
      'Step-free entrance directly from Rua da Mouraria to ground-floor tables.',
      [],
      nowIso,
      true,
    )
    const findingToilet = makeFinding(
      'finding-mouraria-toilet',
      'accessible_toilet',
      'answered',
      'no',
      'No wheelchair-accessible toilet on site; the customer toilet has a narrow doorway.',
      [],
      nowIso,
      true,
    )

    return {
      scenario,
      initialStatusDetail: 'Dialling',
      summaryText:
        'Staff confirmed a step-free route from the street to ground-floor tables, and noted there is no wheelchair-accessible toilet on site.',
      steps: [
        { delayMs: 800, fastDelayMs: 50, event: { type: 'state', state: 'ringing' } },
        {
          delayMs: 1400,
          fastDelayMs: 60,
          event: { type: 'state', state: 'connected', statusDetail: 'Asking questions' },
        },
        {
          delayMs: 1400,
          fastDelayMs: 70,
          event: captionEvent({
            utteranceId: 'utt-drop-1',
            final: true,
            speaker: 'staff',
            original: 'Tasca Mouraria, boa tarde.',
            translated: 'Tasca Mouraria, good afternoon.',
          }),
        },
        {
          delayMs: 1600,
          fastDelayMs: 70,
          event: captionEvent({
            utteranceId: 'utt-drop-2',
            final: true,
            speaker: 'assistant',
            original:
              'Olá, sou um assistente automático. Existe um percurso sem degraus desde a rua até uma mesa?',
            translated:
              'Hello, I am an automated assistant. Is there a step-free route from the street to a dining table?',
          }),
          // Simulate a dropped SSE stream right after this event!
          dropStreamAfter: true,
        },
        {
          delayMs: 2200,
          fastDelayMs: 250,
          event: captionEvent({
            utteranceId: 'utt-drop-3',
            final: false,
            speaker: 'staff',
            original: 'Sim, a entrada...',
            translated: 'Yes, the entrance...',
          }),
        },
        {
          delayMs: 1200,
          fastDelayMs: 180,
          event: captionEvent({
            utteranceId: 'utt-drop-3',
            final: true,
            speaker: 'staff',
            original: 'Sim, a entrada é toda ao nível da rua até às mesas.',
            translated: 'Yes, the entrance is completely level from the street to the tables.',
          }),
        },
        {
          delayMs: 800,
          fastDelayMs: 100,
          event: { type: 'finding', finding: findingRoute },
        },
        {
          delayMs: 2200,
          fastDelayMs: 200,
          event: captionEvent({
            utteranceId: 'utt-drop-4',
            final: true,
            speaker: 'staff',
            original: 'Infelizmente a casa de banho tem uma porta estreita.',
            translated: 'Unfortunately the toilet has a narrow doorway.',
          }),
        },
        {
          delayMs: 800,
          fastDelayMs: 100,
          event: { type: 'finding', finding: findingToilet },
        },
        {
          delayMs: 1500,
          fastDelayMs: 120,
          event: { type: 'state', state: 'summarising' },
        },
        {
          delayMs: 1400,
          fastDelayMs: 120,
          event: { type: 'state', state: 'complete' },
        },
      ],
    }
  }

  // Default: Casa Lima (Scenario A, ~60s in normal mode, fast version for tests)
  // Includes:
  // - interim caption -> final caption (same utteranceId)
  // - pending -> ok translation (same utteranceId)
  // - uncertain translation
  // - final caption corrected after staff interruption (same utteranceId)
  // - finding updated in place (same finding id)
  // - full Scenario A findings: peanuts, cross_contact (unsure), allergen_menu, step_free_route, accessible_toilet
  const selectedSet = new Set<Topic>(questionIds)
  const includeAllDefault = selectedSet.size === 0

  const findingPeanuts = makeFinding(
    'finding-casa-lima-peanuts',
    'peanuts',
    'answered',
    'partial',
    'Peanuts are used in the house almond and peanut tart; grilled fish and meat mains can be prepared without peanuts.',
    ['Confirm daily specials with kitchen staff before ordering.'],
    nowIso,
    true,
  )

  // Initial cross-contact finding that gets updated in place once staff clarify
  const findingCrossInitial = makeFinding(
    'finding-casa-lima-cross-contact',
    'cross_contact',
    'unsure',
    'unknown',
    'Staff needed to check whether kitchen equipment is shared.',
    [],
    nowIso,
    true,
  )
  const findingCrossUpdated = makeFinding(
    'finding-casa-lima-cross-contact',
    'cross_contact',
    'unsure',
    'unknown',
    'Staff were unsure whether utensils, surfaces or frying oil are kept separate from peanut dishes.',
    ['Ask to speak to the chef before ordering.'],
    nowIso,
    true,
  )

  const findingMenu = makeFinding(
    'finding-casa-lima-allergen-menu',
    'allergen_menu',
    'answered',
    'yes',
    'A printed allergen menu is available at the table on request.',
    [],
    nowIso,
    true,
  )

  const findingRoute = makeFinding(
    'finding-casa-lima-step-free',
    'step_free_route',
    'answered',
    'yes',
    'There is a step-free route from the street directly to the ground-floor dining tables.',
    ['Outdoor terrace tables have a small kerb.'],
    nowIso,
    true,
  )

  const findingToilet = makeFinding(
    'finding-casa-lima-toilet',
    'accessible_toilet',
    'answered',
    'no',
    'There is no wheelchair-accessible toilet on site; the customer toilets are down two steps.',
    [],
    nowIso,
    true,
  )

  const steps: ScriptStep[] = [
    { delayMs: 2500, fastDelayMs: 60, event: { type: 'state', state: 'ringing' } },
    {
      delayMs: 3500,
      fastDelayMs: 80,
      event: { type: 'state', state: 'connected', statusDetail: 'Asking questions' },
    },
    // Staff greeting
    {
      delayMs: 2500,
      fastDelayMs: 120,
      event: captionEvent({
        utteranceId: 'utt-cl-1',
        final: true,
        speaker: 'staff',
        original: 'Casa Lima, boa tarde.',
        translated: 'Casa Lima, good afternoon.',
      }),
    },
    // Assistant disclosure
    {
      delayMs: 3500,
      fastDelayMs: 120,
      event: captionEvent({
        utteranceId: 'utt-cl-2',
        final: true,
        speaker: 'assistant',
        original:
          'Olá, sou um assistente automático a ligar por um cliente. Esta chamada está a ser transcrita. Posso fazer algumas perguntas breves sobre alergias e acesso?',
        translated:
          'Hello, I am an automated assistant calling for a customer. This call is being turned into text for them. May I ask a few quick questions about allergies and access?',
      }),
    },
    // Interim caption followed by final caption (same utteranceId -> creates a seq gap in persisted log)
    {
      delayMs: 2500,
      fastDelayMs: 120,
      event: captionEvent({
        utteranceId: 'utt-cl-3',
        final: false,
        speaker: 'staff',
        original: 'Sim, claro, diga...',
        translated: 'Yes, of course, go ahead...',
      }),
    },
    {
      delayMs: 2000,
      fastDelayMs: 120,
      event: captionEvent({
        utteranceId: 'utt-cl-3',
        final: true,
        speaker: 'staff',
        original: 'Sim, claro, pode perguntar à vontade.',
        translated: 'Yes, of course, please go ahead and ask.',
      }),
    },
    // Peanuts question
    {
      delayMs: 3500,
      fastDelayMs: 140,
      event: captionEvent({
        utteranceId: 'utt-cl-4',
        final: true,
        speaker: 'assistant',
        original:
          'Quais os pratos que contêm amendoim e quais podem ser preparados sem amendoim?',
        translated: 'Which dishes contain peanuts and can any be prepared without peanuts?',
      }),
    },
    // Pending translation -> finished translation (same utteranceId)
    {
      delayMs: 3500,
      fastDelayMs: 140,
      event: captionEvent({
        utteranceId: 'utt-cl-5',
        final: true,
        speaker: 'staff',
        original:
          'Usamos amendoim na tarte de amêndoa e amendoim nas sobremesas. Os peixes e carnes grelhados podem ser feitos sem amendoim.',
        translationStatus: 'pending',
      }),
    },
    {
      delayMs: 2500,
      fastDelayMs: 140,
      event: captionEvent({
        utteranceId: 'utt-cl-5',
        final: true,
        speaker: 'staff',
        original:
          'Usamos amendoim na tarte de amêndoa e amendoim nas sobremesas. Os peixes e carnes grelhados podem ser feitos sem amendoim.',
        translated:
          'We use peanuts in the almond and peanut tart in desserts. Grilled fish and meat dishes can be prepared without peanuts.',
        translationStatus: sameLang ? 'not_needed' : 'ok',
      }),
    },
  ]

  if (includeAllDefault || selectedSet.has('peanuts')) {
    steps.push({
      delayMs: 1000,
      fastDelayMs: 80,
      event: { type: 'finding', finding: findingPeanuts },
    })
  }

  // Cross-contact question + uncertain translation + finding updated in place
  steps.push(
    {
      delayMs: 3500,
      fastDelayMs: 160,
      event: captionEvent({
        utteranceId: 'utt-cl-6',
        final: true,
        speaker: 'assistant',
        original:
          'Os utensílios, as superfícies de preparação ou o óleo de fritura são partilhados?',
        translated: 'Are utensils, preparation surfaces or frying oil shared?',
      }),
    },
    {
      delayMs: 3500,
      fastDelayMs: 160,
      event: captionEvent({
        utteranceId: 'utt-cl-7',
        final: true,
        speaker: 'staff',
        original:
          'Não tenho a certeza absoluta sobre a bancada e a fritadeira, teria de confirmar com o chefe.',
        translated:
          'I am not completely sure about the counter and fryer, I would need to check with the chef.',
        translationStatus: 'uncertain',
      }),
    },
  )

  if (includeAllDefault || selectedSet.has('cross_contact')) {
    steps.push(
      {
        delayMs: 1000,
        fastDelayMs: 80,
        event: { type: 'finding', finding: findingCrossInitial },
      },
      {
        delayMs: 1500,
        fastDelayMs: 100,
        event: { type: 'finding', finding: findingCrossUpdated },
      },
    )
  }

  // Allergen menu question
  steps.push(
    {
      delayMs: 3500,
      fastDelayMs: 160,
      event: captionEvent({
        utteranceId: 'utt-cl-8',
        final: true,
        speaker: 'assistant',
        original: 'Têm ementa de alergénios e como pode o cliente pedi-la?',
        translated: 'Is there an allergen menu and how can a diner get it?',
      }),
    },
    {
      delayMs: 3000,
      fastDelayMs: 160,
      event: captionEvent({
        utteranceId: 'utt-cl-9',
        final: true,
        speaker: 'staff',
        original: 'Sim, temos uma lista impressa de alergénios disponível na mesa a pedido.',
        translated: 'Yes, we have a printed allergen list available at the table on request.',
      }),
    },
  )

  if (includeAllDefault || selectedSet.has('allergen_menu')) {
    steps.push({
      delayMs: 1000,
      fastDelayMs: 80,
      event: { type: 'finding', finding: findingMenu },
    })
  }

  // Step-free route + interruption correcting an already-final assistant caption
  steps.push(
    {
      delayMs: 3500,
      fastDelayMs: 160,
      event: captionEvent({
        utteranceId: 'utt-cl-10',
        final: true,
        speaker: 'assistant',
        original:
          'Existe um percurso sem degraus desde a rua até uma mesa, e têm casa de banho acessível?',
        translated:
          'Is there a step-free route from the street to a dining table, and do you have an accessible toilet?',
      }),
    },
    // Staff interrupts mid-question -> assistant's already-final caption (utt-cl-10) is replaced with trimmed speech!
    {
      delayMs: 2500,
      fastDelayMs: 160,
      event: captionEvent({
        utteranceId: 'utt-cl-10',
        final: true,
        speaker: 'assistant',
        original: 'Existe um percurso sem degraus desde a rua até uma mesa?',
        translated: 'Is there a step-free route from the street to a dining table?',
      }),
    },
    {
      delayMs: 3000,
      fastDelayMs: 160,
      event: captionEvent({
        utteranceId: 'utt-cl-11',
        final: true,
        speaker: 'staff',
        original:
          'A entrada da rua para a sala é toda sem degraus. Mas as casas de banho ficam dois degraus abaixo, não temos casa de banho adaptada.',
        translated:
          'The entrance from the street into the dining room is completely step-free. However the toilets are down two steps, we do not have an accessible toilet.',
      }),
    },
  )

  if (includeAllDefault || selectedSet.has('step_free_route')) {
    steps.push({
      delayMs: 1000,
      fastDelayMs: 80,
      event: { type: 'finding', finding: findingRoute },
    })
  }
  if (includeAllDefault || selectedSet.has('accessible_toilet')) {
    steps.push({
      delayMs: 1000,
      fastDelayMs: 80,
      event: { type: 'finding', finding: findingToilet },
    })
  }

  // Record findings for any extra standard topics the user also selected
  const handledTopics = new Set<Topic>([
    'peanuts',
    'cross_contact',
    'allergen_menu',
    'step_free_route',
    'accessible_toilet',
  ])
  for (const topic of questionIds) {
    if (handledTopics.has(topic)) continue
    steps.push({
      delayMs: 1200,
      fastDelayMs: 80,
      event: {
        type: 'finding',
        finding: makeFinding(
          `finding-casa-lima-${topic}`,
          topic,
          'unsure',
          'unknown',
          `Staff were unsure about ${TOPICS[topic].label.toLowerCase()} and suggested confirming with the kitchen on arrival.`,
          ['Confirm directly with kitchen staff before ordering.'],
          nowIso,
          true,
        ),
      },
    })
  }

  // If the user included an initial custom question on Ask the restaurant, answer it too
  if (customQuestion) {
    steps.push(
      {
        delayMs: 2500,
        fastDelayMs: 120,
        event: captionEvent({
          utteranceId: 'utt-cl-custom-q',
          final: true,
          speaker: 'assistant',
          original: `O cliente também perguntou: ${customQuestion}`,
          translated: `The customer also asked: ${customQuestion}`,
        }),
      },
      {
        delayMs: 2500,
        fastDelayMs: 120,
        event: captionEvent({
          utteranceId: 'utt-cl-custom-a',
          final: true,
          speaker: 'staff',
          original: 'Podemos confirmar esse detalhe com a cozinha quando chegar.',
          translated: 'We can confirm that detail with the kitchen when you arrive.',
        }),
      },
      {
        delayMs: 800,
        fastDelayMs: 80,
        event: {
          type: 'finding',
          finding: makeFinding(
            'finding-casa-lima-custom-initial',
            'custom',
            'unsure',
            'unknown',
            'Staff said they can confirm this detail with the kitchen on arrival.',
            [],
            nowIso,
            false,
          ),
        },
      },
    )
  }

  // Closing readback & completion (~60s total in normal mode)
  steps.push(
    {
      delayMs: 3000,
      fastDelayMs: 250,
      event: captionEvent({
        utteranceId: 'utt-cl-12',
        final: true,
        speaker: 'assistant',
        original: 'Muito obrigado pela sua ajuda. Boa tarde.',
        translated: 'Thank you very much for your help. Good afternoon.',
      }),
    },
    {
      delayMs: 2000,
      fastDelayMs: 140,
      event: { type: 'state', state: 'summarising' },
    },
    {
      delayMs: 2000,
      fastDelayMs: 140,
      event: { type: 'state', state: 'complete' },
    },
  )

  return {
    scenario,
    initialStatusDetail: 'Dialling',
    summaryText:
      'Staff at Casa Lima confirmed peanuts are used in desserts while grilled mains can be prepared without peanuts, an allergen menu is available on request, and the entrance is step-free. Staff were unsure about shared kitchen equipment and confirmed there is no wheelchair-accessible toilet.',
    steps,
  }
}
