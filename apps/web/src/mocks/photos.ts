// Locally generated SVG illustrations served by MSW at /api/v1/photos/:ref.
// No external images are downloaded.

interface PhotoArtwork {
  sky: string
  accent: string
  wall: string
  awning: string
  title: string
}

const ARTWORKS: Record<string, PhotoArtwork> = {
  'lisbon-casa-lima': {
    sky: '#D8ECF2',
    accent: '#D98B2B',
    wall: '#F6E8D2',
    awning: '#E8A838',
    title: 'Casa Lima terrace',
  },
  'lisbon-oliveira': {
    sky: '#E6EFE6',
    accent: '#2D6A56',
    wall: '#EFE6D8',
    awning: '#1D5C4B',
    title: 'Taberna Oliveira entrance',
  },
  'lisbon-chiado': {
    sky: '#EAE5F0',
    accent: '#7D5446',
    wall: '#F4EAE0',
    awning: '#8A4F3D',
    title: 'Bistro Chiado frontage',
  },
  'lisbon-principe': {
    sky: '#DFECE5',
    accent: '#3E6B5C',
    wall: '#F7EFE3',
    awning: '#2B6E60',
    title: 'Cantina Principe courtyard',
  },
  'lisbon-mouraria': {
    sky: '#F3E5D8',
    accent: '#A15133',
    wall: '#F5E7D6',
    awning: '#B45B3A',
    title: 'Tasca Mouraria street',
  },
}

export function renderMockPhotoSvg(ref: string): string | null {
  const art = ARTWORKS[ref]
  if (!art) return null

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" role="img" aria-label="${art.title}">
  <rect width="640" height="360" fill="${art.sky}" />
  <!-- Sunlit Lisbon hillside silhouettes -->
  <path d="M0 220 Q160 175 340 210 T640 195 L640 360 L0 360 Z" fill="#E4D4BE" />
  <!-- Facade -->
  <rect x="64" y="68" width="320" height="240" rx="8" fill="${art.wall}" stroke="#CBB79D" stroke-width="3" />
  <!-- Azulejo tile strip -->
  <rect x="64" y="68" width="44" height="240" fill="#2E6489" opacity="0.22" />
  <path d="M64 108 H108 M64 148 H108 M64 188 H108 M64 228 H108 M64 268 H108 M86 68 V308" stroke="#2E6489" stroke-width="2" opacity="0.35" />
  <!-- Awning -->
  <path d="M126 112 H360 L376 146 H112 Z" fill="${art.awning}" />
  <path d="M156 112 L148 146 M198 112 L194 146 M240 112 L240 146 M282 112 L286 146 M324 112 L332 146" stroke="#FFF9F1" stroke-width="3" opacity="0.5" />
  <!-- Arched doorway and window -->
  <path d="M152 308 V200 A36 36 0 0 1 224 200 V308 Z" fill="#102A25" opacity="0.82" />
  <rect x="256" y="176" width="84" height="72" rx="6" fill="#FFFFFF" stroke="#102A25" stroke-width="3" />
  <path d="M298 176 V248 M256 212 H340" stroke="#102A25" stroke-width="2.5" />
  <!-- Terrace table and chairs -->
  <rect x="0" y="294" width="640" height="66" fill="#D5C1A8" />
  <ellipse cx="476" cy="272" rx="68" ry="18" fill="#FFFFFF" stroke="#B7A48C" stroke-width="3" />
  <rect x="470" y="290" width="12" height="46" fill="#435953" />
  <rect x="444" y="332" width="64" height="8" rx="4" fill="#435953" />
  <!-- Accent plant -->
  <rect x="394" y="262" width="32" height="36" rx="4" fill="${art.accent}" />
  <circle cx="410" cy="242" r="24" fill="#2F7659" />
  <circle cx="394" cy="252" r="16" fill="#3D8A6B" />
  <circle cx="426" cy="252" r="16" fill="#3D8A6B" />
</svg>`
}
