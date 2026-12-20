import type { BranchDetail, CallSnapshot, SessionResponse, WebsiteStatus } from '@callahead/contract'
import { DEMO_BRANCH_ID } from '../../api/calls'

export { DEMO_BRANCH_ID }
export const DEFAULT_MOCK_USER_ID = 'user-mock-lisbon'
export const DEFAULT_MOCK_USER_EMAIL = 'diner@example.com'
export const OTHER_MOCK_USER_ID = 'user-mock-other'
export const DEMO_MOCK_USER_ID = 'user-mock-demo'
export const MOCK_DEMO_ACCESS_CODE = 'CALLAHEAD-DEMO'
export const MOCK_DEMO_DO_NOT_CALL_NUMBER = '+447700900999'
export const DETAILS_MISSING_BRANCH_ID = 'branch-details-missing'
export const TEST_RESTAURANT_BRANCH_ID = 'casa-lima-test'
export const SEEDED_SHAREABLE_CALL_ID = 'call-casa-lima-shareable'
export const SEEDED_WITHDRAWN_CALL_ID = 'call-tejo-withdrawn'
export const SEEDED_OTHER_USER_CALL_ID = 'call-other-user-private'

function isoDaysAgo(days: number): string {
  const ms = Date.now() - days * 24 * 60 * 60 * 1000
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
}

export interface MockBranchRecord {
  detail: BranchDetail
  coordinates: { latitude: number; longitude: number }
  /** Simulated state once a check completes after polling. */
  resolvedCheck?: {
    status: WebsiteStatus
    claims: BranchDetail['website']['claims']
    pdfTexts: BranchDetail['website']['pdfTexts']
  }
}

export function createInitialSession(): SessionResponse {
  return {
    user: {
      id: DEFAULT_MOCK_USER_ID,
      email: DEFAULT_MOCK_USER_EMAIL,
      isDemo: false,
    },
    csrfToken: 'mock-csrf-token-lisbon',
    activeCallId: null,
    languages: {
      spoken: ['pt-PT', 'es-ES', 'fr-FR', 'en-GB'],
      reading: ['en-GB', 'pt-PT', 'es-ES', 'fr-FR'],
    },
    calling: {
      allowed: true,
      bookings: true,
      quota: {
        usedToday: 0,
        dailyLimit: 3,
        usedThisMonth: 0,
        monthlyLimit: 10,
      },
    },
  }
}

export function createDemoBranch(): MockBranchRecord {
  const today = isoDaysAgo(0)
  return {
    coordinates: { latitude: 38.7117, longitude: -9.1303 },
    detail: {
      id: DEMO_BRANCH_ID,
      name: 'Casa Lima (demo)',
      address: 'Rua de São Miguel 18, 1100-544 Lisboa',
      neighbourhood: 'Alfama',
      cuisine: 'Portuguese',
      photo: {
        ref: 'lisbon-casa-lima',
        attributions: [{ name: 'AI-generated' }],
      },
      websiteUrl: 'https://casalima.example.com',
      timeZone: 'Europe/Lisbon',
      defaultSpokenLang: 'pt-PT',
      isDemo: true,
      calling: {
        available: true,
        lastPhoneCheckAt: null,
      },
      website: {
        status: 'guide_found',
        checkedAt: today,
        claims: [],
        pdfTexts: [],
      },
      googleListing: null,
      reports: [],
      corrections: [],
    },
  }
}

export function createTestRestaurantBranch(): MockBranchRecord {
  const today = isoDaysAgo(0)
  return {
    coordinates: { latitude: 38.7117, longitude: -9.1303 },
    detail: {
      id: TEST_RESTAURANT_BRANCH_ID,
      name: 'Casa Lima (test)',
      address: 'Rua de São Miguel 18, 1100-544 Lisboa',
      neighbourhood: 'Alfama',
      cuisine: 'Portuguese',
      photo: {
        ref: 'lisbon-casa-lima',
        attributions: [{ name: 'AI-generated' }],
      },
      websiteUrl: 'https://casalima.example.com',
      timeZone: 'Europe/Lisbon',
      defaultSpokenLang: 'pt-PT',
      isDemo: false,
      calling: {
        available: true,
        lastPhoneCheckAt: null,
      },
      website: {
        status: 'guide_found',
        checkedAt: today,
        claims: [
          {
            id: 'claim-casa-lima-test-peanuts',
            topic: 'peanuts',
            text: 'Peanuts are listed in desserts, including the house almond and peanut tart.',
            sourceUrl: 'https://casalima.example.com/allergens.pdf',
            pdfPage: 2,
            snippet: 'Tarte de amêndoa e amendoim (contém amendoim).',
            snippetLang: 'pt-PT',
          },
        ],
        pdfTexts: [],
      },
      googleListing: {
        wheelchairEntrance: true,
        wheelchairToilet: null,
        wheelchairSeating: true,
      },
      reports: [],
      corrections: [],
    },
  }
}

export function createDetailsMissingBranch(): MockBranchRecord {
  const twoDaysAgo = isoDaysAgo(2)
  return {
    coordinates: { latitude: 38.712, longitude: -9.139 },
    detail: {
      id: DETAILS_MISSING_BRANCH_ID,
      name: 'Restaurant (name not available)',
      address: '',
      neighbourhood: null,
      cuisine: null,
      photo: null,
      websiteUrl: null,
      timeZone: 'Europe/Lisbon',
      defaultSpokenLang: 'pt-PT',
      isDemo: false,
      detailsMissing: true,
      calling: {
        available: false,
        reason: 'details_unavailable',
        lastPhoneCheckAt: twoDaysAgo,
      },
      website: {
        status: 'guide_found',
        checkedAt: twoDaysAgo,
        claims: [
          {
            id: 'claim-missing-details-peanuts',
            topic: 'peanuts',
            text: 'Peanuts are used in the house tart.',
            sourceUrl: 'https://saved-venue.example.com/allergens.pdf',
            pdfPage: 1,
            snippet: 'Tarte contém amendoim.',
            snippetLang: 'pt-PT',
          },
        ],
        pdfTexts: [
          {
            sourceUrl: 'https://saved-venue.example.com/allergens.pdf',
            lang: 'pt-PT',
            pages: [{ page: 1, text: 'Tarte contém amendoim.' }],
          },
        ],
      },
      googleListing: null,
      reports: [
        {
          id: 'rep-missing-details-1',
          branchId: DETAILS_MISSING_BRANCH_ID,
          source: 'staff',
          observedAt: twoDaysAgo,
          publishedAt: twoDaysAgo,
          findings: [
            {
              topic: 'step_free_route',
              status: 'answered',
              value: 'yes',
              text: 'Step-free route from the street to the dining room.',
              caveats: [],
            },
          ],
        },
      ],
      corrections: [
        {
          id: 'corr-missing-details-1',
          targetType: 'report',
          targetId: 'rep-missing-details-1',
          topic: 'step_free_route',
          text: 'Side door is also level.',
          createdAt: twoDaysAgo,
        },
      ],
    },
  }
}

export function createInitialSeedCalls(): Array<{ ownerUserId: string; snapshot: CallSnapshot }> {
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const twoHoursAgoEnd = new Date(Date.now() - 118 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const captionsExpire = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
  const threeDaysAgo = isoDaysAgo(3)

  return [
    {
      ownerUserId: DEFAULT_MOCK_USER_ID,
      snapshot: {
        id: SEEDED_SHAREABLE_CALL_ID,
        kind: 'real',
        branch: {
          id: 'branch-casa-lima',
          name: 'Casa Lima',
          address: 'Rua de São Miguel 18, 1100-544 Lisboa',
          timeZone: 'Europe/Lisbon',
        },
        state: 'complete',
        createdAt: twoHoursAgo,
        startedAt: twoHoursAgo,
        endedAt: twoHoursAgoEnd,
        sharing: { status: 'private' },
        spokenLang: 'pt-PT',
        readingLang: 'en-GB',
        questionIds: [
          'peanuts',
          'cross_contact',
          'allergen_menu',
          'step_free_route',
          'accessible_toilet',
          'doors_and_steps',
        ],
        customQuestion: 'Do you use a separate fryer for chips?',
        lastSeq: 18,
        revision: 5,
        captionsExpireAt: captionsExpire,
        summaryText:
          'Staff said peanuts are used in desserts while grilled mains can be prepared without them, were unsure about shared equipment, confirmed an allergen menu is available on request, confirmed a step-free entrance, and said there is no accessible toilet.',
        captions: [
          {
            utteranceId: 'seed-utt-1',
            final: true,
            speaker: 'staff',
            original: 'Casa Lima, boa tarde.',
            originalLang: 'pt-PT',
            translated: 'Casa Lima, good afternoon.',
            translationStatus: 'ok',
          },
          {
            utteranceId: 'seed-utt-2',
            final: true,
            speaker: 'staff',
            original:
              'Os amendoins estão na tarte de sobremesa. A entrada não tem degraus, mas a casa de banho não é acessível.',
            originalLang: 'pt-PT',
            translated:
              'Peanuts are in the dessert tart. The entrance has no steps, though the toilet is not accessible.',
            translationStatus: 'ok',
          },
        ],
        findings: [
          {
            id: 'seed-f-peanuts',
            questionId: 'peanuts',
            topic: 'peanuts',
            status: 'answered',
            value: 'partial',
            text: 'Peanuts are in desserts; grilled dishes can be prepared without peanuts.',
            caveats: ['Confirm daily specials with kitchen staff before ordering.'],
            source: 'staff',
            observedAt: twoHoursAgoEnd,
            eligibleForSharing: true,
          },
          {
            id: 'seed-f-cross',
            questionId: 'cross_contact',
            topic: 'cross_contact',
            status: 'unsure',
            value: 'unknown',
            text: 'Staff were unsure whether utensils, surfaces or frying oil are shared.',
            caveats: ['Ask to speak to the chef on arrival.'],
            source: 'staff',
            observedAt: twoHoursAgoEnd,
            eligibleForSharing: true,
          },
          {
            id: 'seed-f-menu',
            questionId: 'allergen_menu',
            topic: 'allergen_menu',
            status: 'answered',
            value: 'yes',
            text: 'An allergen menu is available on request at the table.',
            caveats: [],
            source: 'staff',
            observedAt: twoHoursAgoEnd,
            eligibleForSharing: true,
          },
          {
            id: 'seed-f-route',
            questionId: 'step_free_route',
            topic: 'step_free_route',
            status: 'answered',
            value: 'yes',
            text: 'Step-free route from the street directly to ground-floor dining tables.',
            caveats: ['Narrow cobblestone pavement outside the front door.'],
            source: 'staff',
            observedAt: twoHoursAgoEnd,
            eligibleForSharing: true,
          },
          {
            id: 'seed-f-toilet',
            questionId: 'accessible_toilet',
            topic: 'accessible_toilet',
            status: 'answered',
            value: 'no',
            text: 'No wheelchair-accessible toilet on site.',
            caveats: [],
            source: 'staff',
            observedAt: twoHoursAgoEnd,
            eligibleForSharing: true,
          },
          {
            id: 'seed-f-doors',
            questionId: 'doors_and_steps',
            topic: 'doors_and_steps',
            status: 'not_asked',
            value: 'unknown',
            text: 'This question was not reached during the call.',
            caveats: [],
            source: 'staff',
            observedAt: twoHoursAgoEnd,
            eligibleForSharing: false,
          },
          {
            id: 'seed-f-custom',
            questionId: 'custom',
            topic: 'custom',
            status: 'answered',
            value: 'partial',
            text: 'You asked: "Do you use a separate fryer for chips?" Staff said chips share a fryer with starters.',
            caveats: ['Ask kitchen staff before ordering fried items.'],
            source: 'staff',
            observedAt: twoHoursAgoEnd,
            eligibleForSharing: false,
          },
        ],
        followUps: [
          {
            messageId: 'seed-fu-1',
            clientMessageId: 'seed-cm-1',
            text: 'Do you use a separate fryer for chips?',
            status: 'spoken',
          },
        ],
      },
    },
    {
      ownerUserId: DEFAULT_MOCK_USER_ID,
      snapshot: {
        id: SEEDED_WITHDRAWN_CALL_ID,
        kind: 'real',
        branch: {
          id: 'branch-tejo',
          name: 'Marisqueira Tejo',
          address: 'Cais do Sodré 42, 1200-109 Lisboa',
          timeZone: 'Europe/Lisbon',
        },
        state: 'complete',
        createdAt: threeDaysAgo,
        startedAt: threeDaysAgo,
        endedAt: threeDaysAgo,
        sharing: { status: 'withdrawn', reportId: 'report-tejo-withdrawn-1' },
        spokenLang: 'pt-PT',
        readingLang: 'en-GB',
        questionIds: ['step_free_route'],
        lastSeq: 6,
        revision: 2,
        captionsExpireAt: captionsExpire,
        summaryText: 'Staff confirmed level access from the street to ground-floor tables.',
        captions: [],
        findings: [
          {
            id: 'seed-tejo-route',
            questionId: 'step_free_route',
            topic: 'step_free_route',
            status: 'answered',
            value: 'yes',
            text: 'Step-free route from the street to ground-floor tables.',
            caveats: [],
            source: 'staff',
            observedAt: threeDaysAgo,
            eligibleForSharing: true,
          },
        ],
        followUps: [],
      },
    },
    {
      ownerUserId: OTHER_MOCK_USER_ID,
      snapshot: {
        id: SEEDED_OTHER_USER_CALL_ID,
        kind: 'real',
        branch: {
          id: 'branch-casa-lima',
          name: 'Casa Lima',
          address: 'Rua de São Miguel 18, 1100-544 Lisboa',
          timeZone: 'Europe/Lisbon',
        },
        state: 'complete',
        createdAt: threeDaysAgo,
        startedAt: threeDaysAgo,
        endedAt: threeDaysAgo,
        sharing: { status: 'private' },
        spokenLang: 'pt-PT',
        readingLang: 'en-GB',
        questionIds: ['peanuts'],
        lastSeq: 4,
        revision: 1,
        captions: [],
        findings: [
          {
            id: 'other-f-peanuts',
            questionId: 'peanuts',
            topic: 'peanuts',
            status: 'answered',
            value: 'partial',
            text: 'Private call belonging to another user.',
            caveats: [],
            source: 'staff',
            observedAt: threeDaysAgo,
            eligibleForSharing: true,
          },
        ],
        followUps: [],
      },
    },
  ]
}

export function createInitialLisbonBranches(): MockBranchRecord[] {
  const today = isoDaysAgo(0)
  const twoDaysAgo = isoDaysAgo(2)
  const fiveDaysAgo = isoDaysAgo(5)
  const twelveDaysAgo = isoDaysAgo(12)
  const twentyDaysAgo = isoDaysAgo(20)
  const thirtyFiveDaysAgo = isoDaysAgo(35)
  const oneHundredTwentyFiveDaysAgo = isoDaysAgo(125)

  return [
    // 1. Casa Lima: main scenario A fixture, guide_found with allergen PDF listing peanuts in desserts
    {
      coordinates: { latitude: 38.7117, longitude: -9.1303 },
      detail: {
        id: 'branch-casa-lima',
        name: 'Casa Lima',
        address: 'Rua de São Miguel 18, 1100-544 Lisboa',
        neighbourhood: 'Alfama',
        cuisine: 'Portuguese',
        photo: {
          ref: 'lisbon-casa-lima',
          attributions: [{ name: 'AI-generated' }],
        },
        websiteUrl: 'https://casalima.example.com',
        timeZone: 'Europe/Lisbon',
        defaultSpokenLang: 'pt-PT',
        isDemo: false,
        calling: {
          available: true,
          lastPhoneCheckAt: null,
        },
        website: {
          status: 'guide_found',
          checkedAt: today,
          claims: [
            {
              id: 'claim-casa-lima-peanuts',
              topic: 'peanuts',
              text: 'Peanuts are listed in desserts, including the house almond and peanut tart.',
              sourceUrl: 'https://casalima.example.com/allergens.pdf',
              pdfPage: 2,
              snippet:
                'Sobremesas: Tarte de amêndoa e amendoim (contém amendoim, frutos de casca rija, ovo, leite e trigo).',
              snippetLang: 'pt-PT',
            },
            {
              id: 'claim-casa-lima-menu',
              topic: 'allergen_menu',
              text: 'An allergen guide PDF lists the 14 main allergens for starters, mains and desserts.',
              sourceUrl: 'https://casalima.example.com/allergens.pdf',
              pdfPage: 1,
              snippet:
                'Guia de Alergénios: lista dos 14 alergénios principais disponível online e na mesa.',
              snippetLang: 'pt-PT',
            },
          ],
          pdfTexts: [
            {
              sourceUrl: 'https://casalima.example.com/allergens.pdf',
              lang: 'pt-PT',
              pages: [
                {
                  page: 1,
                  text: 'Casa Lima: Guia de Alergénios: lista dos 14 alergénios principais disponível online e na mesa. Inclui entradas, peixe grelhado, pratos de carne e sobremesas. Informe sempre a equipa sobre alergias graves antes de pedir.',
                },
                {
                  page: 2,
                  text: 'Sobremesas: Tarte de amêndoa e amendoim (contém amendoim, frutos de casca rija, ovo, leite e trigo). Arroz doce (contém leite). Prato de fruta (sem alergénios listados; preparado na mesma cozinha).',
                },
              ],
            },
          ],
        },
        googleListing: {
          wheelchairEntrance: true,
          wheelchairToilet: null,
          wheelchairSeating: true,
        },
        reports: [],
        corrections: [],
      },
    },

    // 2. Taberna Oliveira: partly_checked, conflicting staff reports on step_free_route + community correction
    {
      coordinates: { latitude: 38.7109, longitude: -9.1371 },
      detail: {
        id: 'branch-oliveira',
        name: 'Taberna Oliveira',
        address: 'Rua da Prata 94, 1100-420 Lisboa',
        neighbourhood: 'Baixa',
        cuisine: 'Portuguese',
        photo: {
          ref: 'lisbon-oliveira',
          attributions: [{ name: 'AI-generated' }],
        },
        websiteUrl: 'https://oliveira.example.com',
        timeZone: 'Europe/Lisbon',
        defaultSpokenLang: 'pt-PT',
        isDemo: false,
        calling: {
          available: true,
          lastPhoneCheckAt: fiveDaysAgo,
        },
        website: {
          status: 'partly_checked',
          checkedAt: twoDaysAgo,
          claims: [
            {
              id: 'claim-oliveira-ask',
              topic: 'allergen_menu',
              text: 'The website asks guests with an allergy to speak to staff before ordering.',
              sourceUrl: 'https://taberna-oliveira.example.com/menu',
              snippet: 'Se tiver alguma alergia, fale connosco antes de pedir.',
              snippetLang: 'pt-PT',
            },
          ],
          pdfTexts: [],
        },
        googleListing: {
          wheelchairEntrance: true,
          wheelchairToilet: false,
          wheelchairSeating: true,
        },
        reports: [
          {
            id: 'report-oliveira-1',
            branchId: 'branch-oliveira',
            source: 'staff',
            observedAt: fiveDaysAgo,
            publishedAt: fiveDaysAgo,
            findings: [
              {
                topic: 'step_free_route',
                status: 'answered',
                value: 'yes',
                text: 'Staff said there is a flat, step-free entrance from the street into the main dining room.',
                caveats: ['Outdoor tables have a small kerb from the pavement.'],
              },
              {
                topic: 'peanuts',
                status: 'answered',
                value: 'yes',
                text: 'Staff said grilled mains and salads can be prepared without peanuts; one starter dressing contains peanuts.',
                caveats: ['Confirm daily specials with kitchen staff before ordering.'],
              },
              {
                topic: 'allergen_menu',
                status: 'answered',
                value: 'yes',
                text: 'Printed allergen folder is available on request at the table.',
                caveats: [],
              },
            ],
          },
          {
            id: 'report-oliveira-2',
            branchId: 'branch-oliveira',
            source: 'staff',
            observedAt: twelveDaysAgo,
            publishedAt: twelveDaysAgo,
            findings: [
              {
                topic: 'step_free_route',
                status: 'answered',
                value: 'partial',
                text: 'Staff said the front doorway has a 4 cm lip, and a portable ramp is stored inside.',
                caveats: ['Ask a server at the entrance to place the portable ramp.'],
              },
            ],
          },
        ],
        corrections: [
          {
            id: 'corr-oliveira-1',
            targetType: 'report',
            targetId: 'report-oliveira-2',
            topic: 'step_free_route',
            text: 'The portable ramp was quickly placed when we visited last week, and the side door is completely level.',
            createdAt: twoDaysAgo,
          },
        ],
      },
    },

    // 3. Marisqueira Tejo: could_not_check, NO photo, old report (> 90 days)
    {
      coordinates: { latitude: 38.7064, longitude: -9.1446 },
      detail: {
        id: 'branch-tejo',
        name: 'Marisqueira Tejo',
        address: 'Cais do Sodré 42, 1200-109 Lisboa',
        neighbourhood: 'Cais do Sodré',
        cuisine: 'Seafood',
        photo: null,
        websiteUrl: 'https://tejo-seafood.example.com',
        timeZone: 'Europe/Lisbon',
        defaultSpokenLang: 'pt-PT',
        isDemo: false,
        calling: {
          available: true,
          lastPhoneCheckAt: oneHundredTwentyFiveDaysAgo,
        },
        website: {
          status: 'could_not_check',
          checkedAt: fiveDaysAgo,
          claims: [],
          pdfTexts: [],
        },
        googleListing: {
          wheelchairEntrance: true,
          wheelchairToilet: false,
          wheelchairSeating: true,
        },
        reports: [
          {
            id: 'report-tejo-old',
            branchId: 'branch-tejo',
            source: 'staff',
            observedAt: oneHundredTwentyFiveDaysAgo,
            publishedAt: oneHundredTwentyFiveDaysAgo,
            findings: [
              {
                topic: 'step_free_route',
                status: 'answered',
                value: 'yes',
                text: 'Level step-free access from the riverside promenade to ground-floor tables.',
                caveats: ['Upper mezzanine is stairs only.'],
              },
              {
                topic: 'accessible_toilet',
                status: 'answered',
                value: 'no',
                text: 'No wheelchair-accessible toilet on site; customer toilets are down a flight of stairs.',
                caveats: ['Nearest public accessible toilet is inside Cais do Sodré station.'],
              },
            ],
          },
        ],
        corrections: [],
      },
    },

    // 4. Bistro Chiado: no_website, staff unsure finding + accessible toilet yes + refusal+unknown on doors_and_steps
    {
      coordinates: { latitude: 38.7107, longitude: -9.1422 },
      detail: {
        id: 'branch-chiado',
        name: 'Bistro Chiado',
        address: 'Rua Garrett 55, 1200-204 Lisboa',
        neighbourhood: 'Chiado',
        cuisine: 'Modern European',
        photo: {
          ref: 'lisbon-chiado',
          attributions: [{ name: 'AI-generated' }],
        },
        websiteUrl: null,
        timeZone: 'Europe/Lisbon',
        defaultSpokenLang: 'pt-PT',
        isDemo: false,
        calling: {
          available: true,
          lastPhoneCheckAt: twentyDaysAgo,
        },
        website: {
          status: 'no_website',
          checkedAt: null,
          claims: [],
          pdfTexts: [],
        },
        googleListing: {
          wheelchairEntrance: true,
          wheelchairToilet: true,
          wheelchairSeating: null,
        },
        reports: [
          {
            id: 'report-chiado-1',
            branchId: 'branch-chiado',
            source: 'staff',
            observedAt: twentyDaysAgo,
            publishedAt: twentyDaysAgo,
            findings: [
              {
                topic: 'cross_contact',
                status: 'unsure',
                value: 'unknown',
                text: 'Front-of-house staff were unsure whether the chip fryer is shared with shellfish dishes.',
                caveats: ['Kitchen manager is available after 17:00 to confirm fryer use.'],
              },
              {
                topic: 'accessible_toilet',
                status: 'answered',
                value: 'yes',
                text: 'Ground-floor wheelchair-accessible toilet on a step-free route with grab rails.',
                caveats: [],
              },
              {
                topic: 'doors_and_steps',
                status: 'unsure',
                value: 'unknown',
                text: 'Staff on duty were unsure about the exact width of the inner doorway.',
                caveats: [],
              },
            ],
          },
          {
            id: 'report-chiado-2',
            branchId: 'branch-chiado',
            source: 'staff',
            observedAt: thirtyFiveDaysAgo,
            publishedAt: thirtyFiveDaysAgo,
            findings: [
              {
                topic: 'doors_and_steps',
                status: 'answered',
                value: 'no',
                text: 'Staff said there is a narrow inner doorway with an internal step to the back room.',
                caveats: ['Front tables near the entrance avoid the internal step.'],
              },
            ],
          },
        ],
        corrections: [],
      },
    },

    // 5. Cantina Príncipe: not_checked -> triggers 202 check and resolves to guide_found
    {
      coordinates: { latitude: 38.7161, longitude: -9.1489 },
      detail: {
        id: 'branch-principe',
        name: 'Cantina Príncipe',
        address: 'Rua Dom Pedro V 72, 1250-096 Lisboa',
        neighbourhood: 'Príncipe Real',
        cuisine: 'Mediterranean',
        photo: {
          ref: 'lisbon-principe',
          attributions: [{ name: 'AI-generated' }],
        },
        websiteUrl: 'https://cantinaprincipe.example.com',
        timeZone: 'Europe/Lisbon',
        defaultSpokenLang: 'pt-PT',
        isDemo: false,
        calling: {
          available: true,
          lastPhoneCheckAt: null,
        },
        website: {
          status: 'not_checked',
          checkedAt: null,
          claims: [],
          pdfTexts: [],
        },
        googleListing: {
          wheelchairEntrance: null,
          wheelchairToilet: null,
          wheelchairSeating: true,
        },
        reports: [],
        corrections: [],
      },
      resolvedCheck: {
        status: 'guide_found',
        claims: [
          {
            id: 'claim-principe-sesame',
            topic: 'sesame',
            text: 'Sesame tahini is used across hummus and roasted vegetable bowls.',
            sourceUrl: 'https://cantinaprincipe.example.com/menu-allergens',
            snippet: 'All mezze plates list sesame and tree nuts on our online allergen table.',
            snippetLang: 'en-GB',
          },
        ],
        pdfTexts: [],
      },
    },

    // 6. Tasca Mouraria: checking initially -> resolves after polling to no_guide_found
    {
      coordinates: { latitude: 38.7155, longitude: -9.1356 },
      detail: {
        id: 'branch-mouraria',
        name: 'Tasca Mouraria',
        address: 'Rua da Mouraria 29, 1100-363 Lisboa',
        neighbourhood: 'Mouraria',
        cuisine: 'Petiscos',
        photo: {
          ref: 'lisbon-mouraria',
          attributions: [{ name: 'AI-generated' }],
        },
        websiteUrl: 'https://tascamouraria.example.com',
        timeZone: 'Europe/Lisbon',
        defaultSpokenLang: 'pt-PT',
        isDemo: false,
        calling: {
          available: true,
          lastPhoneCheckAt: null,
        },
        website: {
          status: 'checking',
          checkedAt: null,
          claims: [],
          pdfTexts: [],
        },
        googleListing: null,
        reports: [],
        corrections: [],
      },
      resolvedCheck: {
        status: 'no_guide_found',
        claims: [],
        pdfTexts: [],
      },
    },
  ]
}
