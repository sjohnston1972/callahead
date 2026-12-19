import { getDocumentProxy } from 'unpdf'
import { z } from 'zod'
import { encoder } from './common'

export function address(raw: string, base?: URL, appHost?: string) {
  try {
    const value = raw.trim()
    if (!value || /[\\\p{Cc}]/u.test(value) || /^(?:https?:)?\/\/(?:\/|[^/?#]*[:@])/i.test(value)
      || (/^[\w+.-]+:/.test(value) && !/^https?:\/\//i.test(value))) return
    const url = new URL(value, base)
    if (!['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password ||
      !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/.test(url.hostname) ||
      /\.(localhost|local|internal|localdomain|arpa|lan|corp|intranet)$/.test(url.hostname) || url.hostname === appHost?.toLowerCase()) return
    url.protocol = 'https:'
    url.hash = ''
    return url
  } catch { return }
}

async function download(response: Response) {
  const oversized = Number(response.headers.get('content-length')) > 5_000_000
  if (oversized || /^(?:image|video|audio|font)\//i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel()
    throw new CheckError(oversized ? 'too_large' : 'not_text')
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error()
  const chunks = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > 5_000_000) {
      await reader.cancel()
      throw new CheckError('too_large')
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}

function decode(bytes: Uint8Array, type: string) {
  const head = new TextDecoder().decode(bytes.subarray(0, 2048))
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(type + ' ' + head)?.[1]
  try { return new TextDecoder(charset, { fatal: true }).decode(bytes) }
  catch { return new TextDecoder('windows-1252').decode(bytes) }
}

type Reason = 'robots' | 'http' | 'too_large' | 'not_text' | 'timeout' | 'claude' | 'budget' | 'address' | 'sparse' | 'citation'
export class CheckError extends Error {
  constructor(readonly reason: Reason) { super(reason) }
}

function octets(value: string) {
  return value.replace(/%[\da-f]{2}|\P{ASCII}/giu, token => {
    if (!token.startsWith('%')) return encodeURIComponent(token)
    const char = String.fromCharCode(parseInt(token.slice(1),16))
    return /[a-z0-9._~-]/i.test(char) ? char : token.toUpperCase()
  })
}

// Match literal runs, avoiding backtracking regexes built from untrusted rules.
function matches(pattern: string, path: string) {
  const anchored = pattern.endsWith('$')
  const pieces = (anchored ? pattern.slice(0,-1) : pattern).split('*')
  const start = pieces.shift() ?? ''
  if (!path.startsWith(start)) return false
  if (!pieces.length) return !anchored || path === start
  const end = anchored ? pieces.pop() ?? '' : ''
  let offset = start.length
  for (const piece of pieces) {
    const index = path.indexOf(piece, offset)
    if (index < 0) return false
    offset = index + piece.length
  }
  return offset + end.length <= path.length && path.endsWith(end)
}

function allowed(rules: string, path: string) {
  const fallback = { length: -1, allow: true }
  const own = { length: -1, allow: true }
  let specific = false
  let group = new Set<string>()
  let ended = false
  const target = octets(path)
  for (const line of rules.split(/[\r\n]+/)) {
    const clean = line.split('#')[0]?.trim() ?? ''
    const colon = clean.indexOf(':')
    if (colon < 0) continue
    const key = clean.slice(0,colon).trim().toLowerCase()
    const value = clean.slice(colon+1).trim()
    if (key === 'user-agent') {
      if (ended) group = new Set()
      ended = false
      group.add(value.toLowerCase())
      if (group.has('callaheadbot')) specific = true
    } else if (key === 'allow' || key === 'disallow') {
      ended = true
      if (!value || (!group.has('*') && !group.has('callaheadbot'))) continue
      const pattern = octets(value)
      if (!matches(pattern, target)) continue
      const length = pattern.replace(/%[\da-f]{2}/gi,'x').length
      const best = group.has('callaheadbot') ? own : fallback
      if (length > best.length || (length === best.length && key === 'allow')) {
        best.length = length
        best.allow = key === 'allow'
      }
    }
  }
  return (specific ? own : fallback).allow
}

const names = new Map(Object.entries({ amp:'&', nbsp:' ', lt:'<', gt:'>', quot:'"', apos:"'",
  colon:':', uacute:'ú', eacute:'é', egrave:'è' }))
function entities(text: string) {
  return text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, key: string) => {
    if (!key.startsWith('#')) return names.get(key.toLowerCase()) ?? whole
    const code = Number(key.slice(1).replace(/^x/i,'0x'))
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code) : whole
  })
}

function attributes(token: string) {
  const attrs = new Map<string,string>()
  for (const m of token.matchAll(/\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const key = (m[1] ?? '').toLowerCase()
    if (!attrs.has(key)) attrs.set(key, entities(m[2] ?? m[3] ?? m[4] ?? ''))
  }
  return attrs
}

function invisible(attrs: Map<string,string>) {
  const style = (attrs.get('style') ?? '').replace(/\/\*[\s\S]*?\*\/|\s+/g,'').toLowerCase()
  return attrs.has('hidden') || attrs.get('aria-hidden')?.trim().toLowerCase() === 'true' ||
    /(?:^|;)(?:display:none|visibility:hidden|(?:opacity|font-size):0(?:\.0+)?(?:px|em|rem|%)?(?:!|;|$)|clip:rect\(0|clip-path:inset\(50%|color:transparent|(?:left|top|text-indent):-\d{3,}px)/.test(style)
}

// The Node test runtime has no HTMLRewriter. Skip raw text before tokenizing markup.
function html(source: string) {
  const links: { href: string; label: string }[] = []
  const parts: string[] = []
  let anchor: typeof links[number] | undefined
  let hidden = ''
  let depth = 0
  let truncated = false
  const tokens = /<!--[\s\S]*?(?:-->|$)|<\/?[\w!:-]+(?:\s(?:[^"'<>]|"[^"]*"|'[^']*')*)?\/?>|[^<]+|</g
  let match
  while ((match = tokens.exec(source))) {
    const token = match[0]
    if (token.startsWith('<!--') || token.startsWith('<!')) continue
    const tag = /^<(\/?)([\w:-]+)/.exec(token)
    if (!tag) {
      if (!depth) {
        const text = entities(token)
        parts.push(text)
        if (anchor) anchor.label += ' ' + text
      }
      continue
    }
    const name = (tag[2] ?? '').toLowerCase()
    if (tag[1]) {
      if (name === hidden && depth) depth--
      if (name === 'a') anchor = undefined
      continue
    }
    if (token.endsWith('/>') && name !== 'img') continue
    if (name === 'script' || name === 'style') {
      const close = name === 'script' ? /<\/script\s*>/ig : /<\/style\s*>/ig
      close.lastIndex = tokens.lastIndex
      // Some templates embed an unescaped closing tag as a quoted literal.
      let end = close.exec(source)
      while (end && /["'\x60]/.test(source[end.index-1] ?? '') &&
        source[end.index-1] === source[close.lastIndex]) end = close.exec(source)
      if (!end) { truncated = true; break }
      tokens.lastIndex = close.lastIndex
      continue
    }
    if (name === 'body' && hidden === 'head') depth = 0
    if (depth) {
      if (name === hidden) depth++
      continue
    }
    const attrs = attributes(token)
    if (name === 'img' && anchor && !invisible(attrs)) anchor.label += ' ' + (attrs.get('alt') ?? '')
    if (/^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(name)) continue
    if (/^(template|noscript|head|iframe|svg)$/.test(name) || invisible(attrs)) {
      hidden = name
      depth++
    } else if (name === 'a' && links.length < 2000) {
      anchor = { href: attrs.get('href') ?? '', label: [attrs.get('aria-label'),attrs.get('title')].join(' ') }
      links.push(anchor)
    }
  }
  return { text: parts.join(' ').replace(/\s+/g, ' ').trim(), links, truncated: truncated || depth > 0 || links.length >= 2000 }
}

function rank(value: string) {
  const words = value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  if (/all?erg|gluten|co?eliac/.test(words)) return 0
  if (/privacy|privacidade|privacidad|confidentialite|terms|termos|terminos|conditions|cookies?|careers?|carreiras|emplois|recrutement/.test(words)) return
  if (/menu|cart[ae]|ementa/.test(words)) return 1
  if (/\.pdf\b/.test(words)) return 2
}

export type Document = { sourceUrl: string; pdf: boolean; pages: { page: number; text: string }[] }

export async function crawl(site: string, signal: AbortSignal, appHost: string) {
  const robots = new Map<string,Promise<string>>()
  let budget = 24
  let remaining = 120_000
  let incomplete: Reason | undefined
  const documents: Document[] = []
  const candidates = new Map<string,number>()

  async function request(url: URL) {
    if (signal.aborted) throw new CheckError('timeout')
    if (--budget < 0) throw new CheckError('budget')
    return fetch(url.href, { signal, redirect: 'manual',
      headers: { 'User-Agent': 'CallAheadBot/1.0 (+https://callahead.clydeford.net)' } })
  }

  async function robotsFor(origin: string) {
    let url: URL | undefined = new URL('/robots.txt', origin)
    for (let hop = 0; url && hop <= 5; hop++) {
      const r = await request(url)
      if (r.ok) return decode(await download(r), '')
      await r.body?.cancel()
      if ([404,410].includes(r.status)) return ''
      if (![301,302,303,307,308].includes(r.status)) break
      url = address(r.headers.get('location') ?? '', url, appHost)
    }
    throw new CheckError('robots')
  }

  async function read(raw: string, home?: URL, priority = 0) {
    let url = address(raw, undefined, appHost)
    for (let hop = 0; url && hop <= 5; hop++) {
      const external = home && url.hostname !== home.hostname
      const rules = robots.get(url.origin) ?? robotsFor(url.origin)
      robots.set(url.origin, rules)
      if (!allowed(await rules, url.pathname + url.search)) throw new CheckError('robots')
      const r = await request(url)
      if (!r.ok) {
        await r.body?.cancel()
        if (home && [404,410].includes(r.status)) return
        if (![301,302,303,307,308].includes(r.status)) throw new Error()
        url = address(r.headers.get('location') ?? '', url, appHost)
        continue
      }
      const type = r.headers.get('content-type') ?? ''
      const bytes = await download(r)
      const pdf = /^application\/pdf\s*(?:;|$)/i.test(type) ||
        new TextDecoder().decode(bytes.subarray(0,5)) === '%PDF-'
      if (external && !pdf) {
        if (priority === 0 || rank(url.href) === 0) throw new CheckError('not_text')
        return
      }
      return { url, bytes, type, pdf }
    }
    throw new CheckError(url ? 'budget' : 'address')
  }

  type File = NonNullable<Awaited<ReturnType<typeof read>>>
  async function collect(file: File, main = false) {
    const { url, bytes, type } = file
    const sourceUrl = url.href
    if (file.pdf) {
      const pdf = await getDocumentProxy(bytes, { verbosity: 0 })
      const pages = []
      try {
        for (let page = 1; page <= pdf.numPages; page++) {
          if (signal.aborted) throw new Error()
          const content = await (await pdf.getPage(page)).getTextContent()
          const text = content.items.map(item => 'str' in item ? item.str : '').join(' ').trim()
          const cost = encoder.encode(text).length + 32
          if (cost > remaining || page > 100) { incomplete ??= 'budget'; break }
          remaining -= cost
          pages.push({ page, text })
        }
      } finally { await pdf.cleanup() }
      if (!pages.some(p => p.text)) throw new CheckError('not_text')
      if (pages.some(p => !p.text)) incomplete ??= 'not_text'
      documents.push({ sourceUrl, pdf: true, pages })
    } else {
      const source = decode(bytes, type)
      if (!/<(?:html|body|div|p|main|a|section|article|h\d)\b/i.test(source) || source.includes('\0')) throw new CheckError('not_text')
      const { text, links, truncated } = html(source)
      if (truncated) incomplete ??= 'budget'
      if (text.length < 40 || (text.match(/\p{L}/gu)?.length ?? 0) < 20 ||
        (text.length < 1000 && text.length * 100 < source.length) ||
        (text.length < 500 && /<script\b[^>]*\bsrc\s*=/i.test(source)) ||
        (/<script\b/i.test(source) && (/<(?:div|main|app-root)\b[^>]*\bid=["']?(?:root|app|__next|__nuxt)\b[^>]*>\s*<\//i.test(source) ||
          /(?:enable|requires?) javascript|javascript (?:is )?(?:required|disabled)/i.test(source)))) incomplete ??= 'sparse'
      const encoded = encoder.encode(text.slice(0, 30000))
      const limit = Math.max(0, remaining - 32)
      const excerpt = new TextDecoder().decode(encoded.subarray(0, limit), { stream: true })
      remaining -= encoder.encode(excerpt).length + 32
      if (excerpt.length < text.length) incomplete ??= 'budget'
      if (excerpt) documents.push({ sourceUrl, pdf: false, pages: [{ page: 1, text: excerpt }] })
      if (main) for (const { href, label } of links) {
        let decoded = href
        try { decoded = decodeURIComponent(href) } catch { /* keep literal link */ }
        const priority = rank(decoded + ' ' + label)
        if (priority === undefined) continue
        const target = address(href, url, appHost)
        if (!target) incomplete ??= 'address'
        else if (target.hostname !== url.hostname && !/\.pdf$/i.test(target.pathname)) {
          if (priority === 0) incomplete ??= 'not_text'
        } else if (target.href !== sourceUrl) candidates.set(target.href, Math.min(priority, candidates.get(target.href) ?? 2))
      }
    }
  }

  const home = await read(z.string().min(1).parse(site))
  if (!home) throw new CheckError('http')
  await collect(home, true)
  const ranked = [...candidates].sort((a,b) => a[1]-b[1])
  // Start all downloads together, then spend the shared text budget in rank order.
  const files = await Promise.allSettled(ranked.slice(0,5).map(([link,priority]) => read(link, home.url, priority)))
  for (const file of files) {
    try {
      if (file.status === 'rejected') throw file.reason
      if (file.value) await collect(file.value)
    } catch (error) { incomplete ??= error instanceof CheckError ? error.reason : 'http' }
  }
  if (ranked.slice(5).some(([,priority]) => priority < 2)) incomplete ??= 'budget'
  return { documents, incomplete }
}
