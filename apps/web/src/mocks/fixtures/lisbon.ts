import type { BranchDetail, SessionResponse, WebsiteStatus } from '@callahead/contract'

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
    user: null,
    csrfToken: 'mock-csrf-token-lisbon',
    activeCallId: null,
    languages: {
      spoken: ['pt-PT', 'es-ES', 'fr-FR', 'en-GB'],
      reading: ['en-GB', 'pt-PT', 'es-ES', 'fr-FR'],
    },
    calling: {
      allowed: false,
      reason: 'sign_in_required',
      quota: null,
    },
  }
}

export function createInitialLisbonBranches(): MockBranchRecord[] {
  const today = isoDaysAgo(0)
  const twoDaysAgo = isoDaysAgo(2)
  const fiveDaysAgo = isoDaysAgo(5)
  const twelveDaysAgo = isoDaysAgo(12)
  const twentyDaysAgo = isoDaysAgo(20)
  const oneHundredTwentyFiveDaysAgo = isoDaysAgo(125)

  return [
    // 1. Casa Lima: main scenario A fixture, guide_found with allergen PDF listing peanuts in desserts
    {
      coordinates: { latitude: 38.7117, longitude: -9.1303 },
      detail: {
        id: 'branch-casa-lima',
        name: 'Casa Lima',
        address: 'Rua de Sao Miguel 18, 1100-544 Lisboa',
        neighbourhood: 'Alfama',
        cuisine: 'Portuguese',
        photo: {
          ref: 'lisbon-casa-lima',
          attributions: [{ name: 'CallAhead Studio', url: 'https://example.com/credits/casa-lima' }],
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
              snippet: 'Sobremesas: Tarte de amendoa e amendoim (contem amendoim / peanuts).',
            },
            {
              id: 'claim-casa-lima-menu',
              topic: 'allergen_menu',
              text: 'An allergen guide PDF lists the 14 main allergens for starters, mains and desserts.',
              sourceUrl: 'https://casalima.example.com/allergens.pdf',
              pdfPage: 1,
              snippet: 'Guia de Alergenios: 14 alergenios principais disponivel online e na mesa.',
            },
          ],
          pdfTexts: [
            {
              sourceUrl: 'https://casalima.example.com/allergens.pdf',
              pages: [
                {
                  page: 1,
                  text: 'Casa Lima: Allergen Guide (Guia de Alergenios). Covers the 14 main allergens across starters, grilled fish, meat dishes and desserts. Please tell your server about any severe allergy before ordering.',
                },
                {
                  page: 2,
                  text: 'Desserts (Sobremesas): Tarte de amendoa e amendoim (contains peanuts, tree nuts, egg, milk, wheat). Arroz doce (contains milk). Fruit plate (no listed allergens; prepared in the same kitchen).',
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

    // 2. Taberna Oliveira: no_guide_found, conflicting staff reports on step_free_route + community correction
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
          attributions: [{ name: 'CallAhead Studio', url: 'https://example.com/credits/oliveira' }],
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
          status: 'no_guide_found',
          checkedAt: twoDaysAgo,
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
        address: 'Cais do Sodre 42, 1200-109 Lisboa',
        neighbourhood: 'Cais do Sodre',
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
                caveats: ['Nearest public accessible toilet is inside Cais do Sodre station.'],
              },
            ],
          },
        ],
        corrections: [],
      },
    },

    // 4. Bistro Chiado: no_website, staff unsure finding + accessible toilet yes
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
          attributions: [{ name: 'CallAhead Studio' }],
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
            ],
          },
        ],
        corrections: [],
      },
    },

    // 5. Cantina Principe: not_checked -> triggers 202 check and resolves to guide_found
    {
      coordinates: { latitude: 38.7161, longitude: -9.1489 },
      detail: {
        id: 'branch-principe',
        name: 'Cantina Principe',
        address: 'Rua Dom Pedro V 72, 1250-096 Lisboa',
        neighbourhood: 'Principe Real',
        cuisine: 'Mediterranean',
        photo: {
          ref: 'lisbon-principe',
          attributions: [{ name: 'CallAhead Studio', url: 'https://example.com/credits/principe' }],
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
          attributions: [{ name: 'CallAhead Studio' }],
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
