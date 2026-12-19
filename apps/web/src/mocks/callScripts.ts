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
  /** Verified findings applied during summarising (including when the user ends a call early). */
  summarisingFindings?: Finding[]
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

function formatCustomFindingText(question: string, answer: string): string {
  return `You asked: "${question}" ${answer}`
}

function buildFailedPartialFirstQuestion(
  topic: Topic,
  nowIso: string,
): {
  assistantPt: string
  assistantEn: string
  staffPt: string
  staffEn: string
  finding: Finding
} {
  const info = TOPICS[topic]

  if (info.summaryGroup === 'access') {
    if (topic === 'step_free_route') {
      return {
        assistantPt:
          'Olá, sou um assistente automático a ligar por um cliente. Existe um percurso sem degraus desde a rua até uma mesa?',
        assistantEn:
          'Hello, I am an automated assistant calling for a customer. Is there a step-free route from the street to a dining table?',
        staffPt: 'Sim, a entrada da rua para a sala principal não tem degraus.',
        staffEn: 'Yes, the entrance from the street into the main dining room has no steps.',
        finding: makeFinding(
          `finding-${topic}`,
          topic,
          'answered',
          'yes',
          'Staff said the entrance from the street into the main dining room is step-free.',
          ['Confirm table space when arriving at busy times.'],
          nowIso,
          true,
        ),
      }
    }
    if (topic === 'accessible_toilet') {
      return {
        assistantPt:
          'Olá, sou um assistente automático a ligar por um cliente. Têm casa de banho acessível para cadeira de rodas sem degraus?',
        assistantEn:
          'Hello, I am an automated assistant calling for a customer. Is there a wheelchair-accessible toilet on a step-free route?',
        staffPt: 'Não, as casas de banho ficam no piso inferior com escadas.',
        staffEn: 'No, the toilets are downstairs via stairs.',
        finding: makeFinding(
          `finding-${topic}`,
          topic,
          'answered',
          'no',
          'Staff said there is no wheelchair-accessible toilet on site because the toilets are downstairs.',
          [],
          nowIso,
          true,
        ),
      }
    }
    return {
      assistantPt:
        'Olá, sou um assistente automático a ligar por um cliente. Existem portas estreitas ou degraus no interior?',
      assistantEn:
        'Hello, I am an automated assistant calling for a customer. Are there narrow doors or steps inside?',
      staffPt: 'A sala principal não tem degraus, mas a porta para o pátio é estreita.',
      staffEn: 'The main room has no steps, though the doorway to the patio is narrow.',
      finding: makeFinding(
        `finding-${topic}`,
        topic,
        'answered',
        'partial',
        'Staff said the main room has no internal steps, while the patio doorway is narrow.',
        ['Ask for a table in the main dining room.'],
        nowIso,
        true,
      ),
    }
  }

  if (topic === 'allergen_menu') {
    return {
      assistantPt:
        'Olá, sou um assistente automático a ligar por um cliente. Têm ementa de alergénios disponível?',
      assistantEn:
        'Hello, I am an automated assistant calling for a customer. Is there an allergen menu available?',
      staffPt: 'Sim, temos uma ementa impressa de alergénios disponível na mesa.',
      staffEn: 'Yes, we have a printed allergen menu available at the table.',
      finding: makeFinding(
        `finding-${topic}`,
        topic,
        'answered',
        'yes',
        'Staff said a printed allergen menu is available at the table on request.',
        [],
        nowIso,
        true,
      ),
    }
  }

  if (topic === 'cross_contact') {
    return {
      assistantPt:
        'Olá, sou um assistente automático a ligar por um cliente. Os utensílios, superfícies ou óleo de fritura são partilhados?',
      assistantEn:
        'Hello, I am an automated assistant calling for a customer. Are utensils, preparation surfaces or frying oil shared?',
      staffPt: 'A fritadeira é partilhada, mas usamos utensílios lavados na grelha.',
      staffEn: 'The fryer is shared, though we use freshly washed utensils on the grill.',
      finding: makeFinding(
        `finding-${topic}`,
        topic,
        'answered',
        'partial',
        'Staff said the fryer is shared, while freshly washed utensils can be used on the grill.',
        ['Confirm kitchen cross-contact steps before ordering.'],
        nowIso,
        true,
      ),
    }
  }

  const topicLower = info.label.toLowerCase()
  return {
    assistantPt: `Olá, sou um assistente automático a ligar por um cliente. ${info.question}`,
    assistantEn: `Hello, I am an automated assistant calling for a customer. ${info.question}`,
    staffPt: `Alguns pratos principais podem ser preparados sem ${topicLower}, mas confirme sempre com a cozinha.`,
    staffEn: `Some main dishes can be prepared without ${topicLower}, though you should confirm with the kitchen.`,
    finding: makeFinding(
      `finding-${topic}`,
      topic,
      'answered',
      'partial',
      `Staff said some main dishes can be prepared without ${topicLower}.`,
      ['Confirm ingredients with the kitchen before ordering.'],
      nowIso,
      true,
    ),
  }
}

/**
 * Generates deterministic, contract-compliant scripted call steps for each branch scenario.
 * Every caption, finding, and summary strictly reflects the confirmed questions only.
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
  const trimmedCustom = customQuestion?.trim() || undefined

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
              'Olá, sou um assistente automático a ligar por um cliente. Posso fazer algumas perguntas breves?',
            translated:
              'Hello, I am an automated assistant calling for a customer. May I ask a few quick questions?',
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
    const selected = [...questionIds]
    const firstTopic = selected[0]
    const secondTopic = selected[1]
    const remainingTopics = selected.slice(2)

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
    ]

    const partialFindings: Finding[] = []

    if (firstTopic) {
      const firstScript = buildFailedPartialFirstQuestion(firstTopic, nowIso)
      partialFindings.push(firstScript.finding)

      steps.push(
        {
          delayMs: 2000,
          fastDelayMs: 60,
          event: captionEvent({
            utteranceId: 'utt-fail-2',
            final: true,
            speaker: 'assistant',
            original: firstScript.assistantPt,
            translated: firstScript.assistantEn,
          }),
        },
        {
          delayMs: 2500,
          fastDelayMs: 80,
          event: captionEvent({
            utteranceId: 'utt-fail-3',
            final: true,
            speaker: 'staff',
            original: firstScript.staffPt,
            translated: firstScript.staffEn,
          }),
        },
        {
          delayMs: 700,
          fastDelayMs: 50,
          event: { type: 'finding', finding: firstScript.finding },
        },
      )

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

      if (trimmedCustom) {
        partialFindings.push(
          makeFinding(
            'finding-failed-custom',
            'custom',
            'not_asked',
            'unknown',
            formatCustomFindingText(
              trimmedCustom,
              'This question was not reached before the call ended.',
            ),
            [],
            nowIso,
            false,
          ),
        )
      }
    } else if (trimmedCustom) {
      const customFinding = makeFinding(
        'finding-failed-custom',
        'custom',
        'no_answer',
        'unknown',
        formatCustomFindingText(
          trimmedCustom,
          'The call disconnected before staff finished answering this question.',
        ),
        [],
        nowIso,
        false,
      )
      partialFindings.push(customFinding)
      steps.push({
        delayMs: 2000,
        fastDelayMs: 60,
        event: captionEvent({
          utteranceId: 'utt-fail-2',
          final: true,
          speaker: 'assistant',
          original: `Olá, sou um assistente automático. O cliente perguntou: ${trimmedCustom}`,
          translated: `Hello, I am an automated assistant. The customer asked: ${trimmedCustom}`,
        }),
      })
    }

    steps.push(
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
      ...partialFindings.slice(firstTopic ? 1 : 0).map((finding) => ({
        delayMs: 500,
        fastDelayMs: 40,
        event: { type: 'finding' as const, finding },
      })),
      {
        delayMs: 1200,
        fastDelayMs: 80,
        event: { type: 'state', state: 'failed', statusDetail: 'Connection to phone line dropped' },
      },
    )

    return {
      scenario,
      initialStatusDetail: 'Dialling',
      summaryText: firstTopic
        ? `The call was interrupted part way through. An answer was recorded for ${TOPICS[firstTopic].label.toLowerCase()} before the line dropped; remaining questions were not completed.`
        : 'The call was interrupted part way through before staff finished answering your question.',
      steps,
    }
  }

  if (scenario === 'drop_and_resume') {
    const selectedSet = new Set<Topic>(questionIds)
    const steps: ScriptStep[] = [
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
    ]

    const firstPrompt = selectedSet.has('step_free_route')
      ? {
          pt: 'Olá, sou um assistente automático. Existe um percurso sem degraus desde a rua até uma mesa?',
          en: 'Hello, I am an automated assistant. Is there a step-free route from the street to a dining table?',
        }
      : {
          pt: `Olá, sou um assistente automático. Posso fazer a pergunta do cliente?`,
          en: 'Hello, I am an automated assistant. May I ask the customer question?',
        }

    steps.push({
      delayMs: 1600,
      fastDelayMs: 70,
      event: captionEvent({
        utteranceId: 'utt-drop-2',
        final: true,
        speaker: 'assistant',
        original: firstPrompt.pt,
        translated: firstPrompt.en,
      }),
      // Simulate a dropped SSE stream right after this event!
      dropStreamAfter: true,
    })

    const summaryParts: string[] = []

    if (selectedSet.has('step_free_route')) {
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
      steps.push(
        {
          delayMs: 2200,
          fastDelayMs: 260,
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
      )
      summaryParts.push('Staff confirmed a step-free route from the street to ground-floor tables.')
    } else {
      steps.push(
        {
          delayMs: 2200,
          fastDelayMs: 260,
          event: captionEvent({
            utteranceId: 'utt-drop-3',
            final: false,
            speaker: 'staff',
            original: 'Sim, claro...',
            translated: 'Yes, of course...',
          }),
        },
        {
          delayMs: 1200,
          fastDelayMs: 180,
          event: captionEvent({
            utteranceId: 'utt-drop-3',
            final: true,
            speaker: 'staff',
            original: 'Sim, claro, posso verificar isso com a cozinha.',
            translated: 'Yes, of course, I can check that with the kitchen.',
          }),
        },
      )
    }

    if (selectedSet.has('accessible_toilet')) {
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
      steps.push(
        {
          delayMs: 2200,
          fastDelayMs: 650,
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
          fastDelayMs: 450,
          event: { type: 'finding', finding: findingToilet },
        },
      )
      summaryParts.push('Staff noted there is no wheelchair-accessible toilet on site.')
    }

    for (const topic of questionIds) {
      if (topic === 'step_free_route' || topic === 'accessible_toilet') continue
      steps.push({
        delayMs: 800,
        fastDelayMs: 80,
        event: {
          type: 'finding',
          finding: makeFinding(
            `finding-mouraria-${topic}`,
            topic,
            'unsure',
            'unknown',
            `Staff were unsure about ${TOPICS[topic].label.toLowerCase()} and suggested checking on arrival.`,
            ['Confirm with staff before ordering.'],
            nowIso,
            true,
          ),
        },
      })
      summaryParts.push(`Staff were unsure about ${TOPICS[topic].label.toLowerCase()}.`)
    }

    if (trimmedCustom) {
      steps.push({
        delayMs: 800,
        fastDelayMs: 80,
        event: {
          type: 'finding',
          finding: makeFinding(
            'finding-mouraria-custom',
            'custom',
            'unsure',
            'unknown',
            formatCustomFindingText(
              trimmedCustom,
              'Staff said they would need to confirm this with the kitchen.',
            ),
            [],
            nowIso,
            false,
          ),
        },
      })
      summaryParts.push('Staff said they would confirm your custom question with the kitchen.')
    }

    steps.push(
      {
        delayMs: 1500,
        fastDelayMs: 350,
        event: { type: 'state', state: 'summarising' },
      },
      {
        delayMs: 1400,
        fastDelayMs: 250,
        event: { type: 'state', state: 'complete' },
      },
    )

    return {
      scenario,
      initialStatusDetail: 'Dialling',
      summaryText:
        summaryParts.join(' ') || 'Staff answered your selected questions at Tasca Mouraria.',
      steps,
    }
  }

  // Default: Casa Lima (Scenario A, ~60s in normal mode for the full 5 topics, fast version for tests).
  // Strictly generates captions, findings, and summary ONLY for confirmed questions.
  const selectedSet = new Set<Topic>(questionIds)
  const summaryParts: string[] = []
  const summarisingDowngrades: Finding[] = []

  const hasFoodTopic = questionIds.some((t) => TOPICS[t].summaryGroup === 'food')
  const hasAccessTopic = questionIds.some((t) => TOPICS[t].summaryGroup === 'access')
  const disclosureSubjectPt =
    hasFoodTopic && hasAccessTopic
      ? 'sobre alergias e acesso'
      : hasAccessTopic
        ? 'sobre acesso'
        : hasFoodTopic
          ? 'sobre alergias'
          : 'rápidas'
  const disclosureSubjectEn =
    hasFoodTopic && hasAccessTopic
      ? 'about allergies and access'
      : hasAccessTopic
        ? 'about access'
        : hasFoodTopic
          ? 'about allergies'
          : ''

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
        original: `Olá, sou um assistente automático a ligar por um cliente. Esta chamada está a ser transcrita. Posso fazer algumas perguntas ${disclosureSubjectPt}?`,
        translated: `Hello, I am an automated assistant calling for a customer. This call is being turned into text for them. May I ask a few quick questions${disclosureSubjectEn ? ` ${disclosureSubjectEn}` : ''}?`,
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
  ]

  if (selectedSet.has('peanuts')) {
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
    steps.push(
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
      {
        delayMs: 1000,
        fastDelayMs: 80,
        event: { type: 'finding', finding: findingPeanuts },
      },
    )
    summaryParts.push(
      'Staff confirmed peanuts are used in desserts while grilled mains can be prepared without peanuts.',
    )
  }

  if (selectedSet.has('cross_contact')) {
    // Provisional finding emitted during the call as 'answered', then downgraded to 'unsure' during summarising!
    const findingCrossProvisional = makeFinding(
      'finding-casa-lima-cross-contact',
      'cross_contact',
      'answered',
      'partial',
      'Staff thought grilled items may use separate utensils, though they were not certain about the fryer.',
      ['Confirm kitchen cross-contact practices with the chef.'],
      nowIso,
      true,
    )
    const findingCrossVerified = makeFinding(
      'finding-casa-lima-cross-contact',
      'cross_contact',
      'unsure',
      'unknown',
      'Staff were unsure whether utensils, surfaces or frying oil are kept separate.',
      ['Ask to speak to the chef before ordering.'],
      nowIso,
      true,
    )
    summarisingDowngrades.push(findingCrossVerified)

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
      {
        delayMs: 1500,
        fastDelayMs: 80,
        event: { type: 'finding', finding: findingCrossProvisional },
      },
    )
    summaryParts.push('Staff were unsure about shared kitchen equipment.')
  }

  if (selectedSet.has('allergen_menu')) {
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
      {
        delayMs: 1000,
        fastDelayMs: 80,
        event: { type: 'finding', finding: findingMenu },
      },
    )
    summaryParts.push('A printed allergen menu is available on request.')
  }

  if (selectedSet.has('step_free_route') || selectedSet.has('accessible_toilet')) {
    const asksRoute = selectedSet.has('step_free_route')
    const asksToilet = selectedSet.has('accessible_toilet')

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

    if (asksRoute) {
      // Interruption correcting an already-final assistant caption (same utteranceId!)
      steps.push(
        {
          delayMs: 3500,
          fastDelayMs: 160,
          event: captionEvent({
            utteranceId: 'utt-cl-10',
            final: true,
            speaker: 'assistant',
            original: asksToilet
              ? 'Existe um percurso sem degraus desde a rua até uma mesa, e têm casa de banho acessível?'
              : 'Existe um percurso sem degraus desde a rua até uma mesa, incluindo mesas no interior?',
            translated: asksToilet
              ? 'Is there a step-free route from the street to a dining table, and do you have an accessible toilet?'
              : 'Is there a step-free route from the street to a dining table, including indoor tables?',
          }),
        },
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
      )
    } else {
      steps.push({
        delayMs: 3000,
        fastDelayMs: 160,
        event: captionEvent({
          utteranceId: 'utt-cl-10-toilet',
          final: true,
          speaker: 'assistant',
          original: 'Têm casa de banho acessível para cadeira de rodas sem degraus?',
          translated: 'Is there a wheelchair-accessible toilet on a step-free route?',
        }),
      })
    }

    steps.push({
      delayMs: 3000,
      fastDelayMs: 160,
      event: captionEvent({
        utteranceId: 'utt-cl-11',
        final: true,
        speaker: 'staff',
        original:
          asksRoute && asksToilet
            ? 'A entrada da rua para a sala é toda sem degraus. Mas as casas de banho ficam dois degraus abaixo, não temos casa de banho adaptada.'
            : asksRoute
              ? 'A entrada da rua para a sala principal é toda sem degraus.'
              : 'As casas de banho ficam dois degraus abaixo, não temos casa de banho adaptada.',
        translated:
          asksRoute && asksToilet
            ? 'The entrance from the street into the dining room is completely step-free. However the toilets are down two steps, we do not have an accessible toilet.'
            : asksRoute
              ? 'The entrance from the street into the main dining room is completely step-free.'
              : 'The toilets are down two steps, we do not have an accessible toilet.',
      }),
    })

    if (asksRoute) {
      steps.push({
        delayMs: 1000,
        fastDelayMs: 80,
        event: { type: 'finding', finding: findingRoute },
      })
      summaryParts.push('The entrance from the street to ground-floor tables is step-free.')
    }
    if (asksToilet) {
      steps.push({
        delayMs: 1000,
        fastDelayMs: 80,
        event: { type: 'finding', finding: findingToilet },
      })
      summaryParts.push('There is no wheelchair-accessible toilet on site.')
    }
  }

  // Generate topic-specific Q&A captions and findings for any other confirmed standard topics
  const handledTopics = new Set<Topic>([
    'peanuts',
    'cross_contact',
    'allergen_menu',
    'step_free_route',
    'accessible_toilet',
  ])
  for (const topic of questionIds) {
    if (handledTopics.has(topic)) continue
    const topicLabelLower = TOPICS[topic].label.toLowerCase()
    steps.push(
      {
        delayMs: 2500,
        fastDelayMs: 100,
        event: captionEvent({
          utteranceId: `utt-cl-topic-q-${topic}`,
          final: true,
          speaker: 'assistant',
          original: `O cliente perguntou sobre ${topicLabelLower}: ${TOPICS[topic].question}`,
          translated: TOPICS[topic].question,
        }),
      },
      {
        delayMs: 2500,
        fastDelayMs: 100,
        event: captionEvent({
          utteranceId: `utt-cl-topic-a-${topic}`,
          final: true,
          speaker: 'staff',
          original: `Não tenho a certeza sobre ${topicLabelLower}, teria de confirmar com a cozinha.`,
          translated: `I am not sure about ${topicLabelLower}, I would need to confirm with the kitchen.`,
        }),
      },
      {
        delayMs: 1000,
        fastDelayMs: 80,
        event: {
          type: 'finding',
          finding: makeFinding(
            `finding-casa-lima-${topic}`,
            topic,
            'unsure',
            'unknown',
            `Staff were unsure about ${topicLabelLower} and suggested confirming with the kitchen on arrival.`,
            ['Confirm directly with kitchen staff before ordering.'],
            nowIso,
            true,
          ),
        },
      },
    )
    summaryParts.push(`Staff were unsure about ${topicLabelLower}.`)
  }

  // If the user included an initial custom question on Ask the restaurant, answer it with question text embedded
  if (trimmedCustom) {
    steps.push(
      {
        delayMs: 2500,
        fastDelayMs: 120,
        event: captionEvent({
          utteranceId: 'utt-cl-custom-q',
          final: true,
          speaker: 'assistant',
          original: `O cliente também perguntou: ${trimmedCustom}`,
          translated: `The customer also asked: ${trimmedCustom}`,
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
            formatCustomFindingText(
              trimmedCustom,
              'Staff said they can confirm this detail with the kitchen on arrival.',
            ),
            [],
            nowIso,
            false,
          ),
        },
      },
    )
    summaryParts.push('Staff said they can confirm your custom question with the kitchen on arrival.')
  }

  // Closing readback & completion (~60s total in normal mode for the full 5 topics)
  steps.push(
    {
      delayMs: 3000,
      fastDelayMs: 350,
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
      fastDelayMs: 450,
      event: { type: 'state', state: 'summarising' },
    },
    // During summarising, server checks provisional findings and may downgrade answered -> unsure
    ...summarisingDowngrades.map((finding) => ({
      delayMs: 1000,
      fastDelayMs: 80,
      event: { type: 'finding' as const, finding },
    })),
    {
      delayMs: 2000,
      fastDelayMs: 140,
      event: { type: 'state', state: 'complete' },
    },
  )

  return {
    scenario,
    initialStatusDetail: 'Dialling',
    summaryText: summaryParts.join(' '),
    summarisingFindings: summarisingDowngrades,
    steps,
  }
}
