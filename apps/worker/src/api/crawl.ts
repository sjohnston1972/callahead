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

async function download(response: Response, fixedLimit?: number) {
  const type = response.headers.get('content-type') ?? ''
  const declared = Number(response.headers.get('content-length'))
  const pdf = /^application\/pdf\s*(?:;|$)/i.test(type)
  // Some sites serve PDFs as generic binary downloads. Sniff across chunk boundaries.
  let maximum = fixedLimit ?? (pdf ? 10_000_000 : 2_000_000)
  let sniff = !fixedLimit && !pdf && !/^text\/html\b/i.test(type)
  const oversized = !fixedLimit && declared > (sniff ? 10_000_000 : maximum)
  if (oversized || /^(?:image|video|audio|font)\//i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel()
    throw new CheckError(oversized ? 'too_large' : 'not_text')
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error()
  const chunks = []
  let prefix = ''
  let truncated = false
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (sniff) {
      for (const byte of value.subarray(0, 5 - prefix.length)) prefix += String.fromCharCode(byte)
      if (prefix === '%PDF-') maximum = 10_000_000
      sniff = prefix.length < 5 && '%PDF-'.startsWith(prefix)
    }
    if (fixedLimit && size > maximum) {
      chunks.push(value.subarray(0, value.length - (size - maximum)))
      truncated = true
      size = maximum
      await reader.cancel()
      break
    }
    if (size > maximum || (!fixedLimit && !sniff && declared > maximum)) {
      await reader.cancel()
      throw new CheckError('too_large')
    }
    chunks.push(value)
  }
  if (!fixedLimit && declared > maximum) throw new CheckError('too_large')
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  if (truncated) {
    return bytes.subarray(0, Math.max(bytes.lastIndexOf(10), bytes.lastIndexOf(13)) + 1)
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
  const attribute = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/y
  attribute.lastIndex = /^<[\w:-]+/.exec(token)?.[0].length ?? 0
  let m
  while ((m = attribute.exec(token))) {
    const key = (m[1] ?? '').toLowerCase()
    if (!attrs.has(key)) attrs.set(key, entities(m[2] ?? m[3] ?? m[4] ?? ''))
  }
  return attrs
}

function invisible(attrs: Map<string,string>) {
  const style = (attrs.get('style') ?? '').replace(/\/\*[\s\S]*?(?:\*\/|$)|\s+/g,'').toLowerCase()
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
  let offset = 0
  let emptyRoot = false
  let externalScript = false
  while (offset < source.length) {
    const start = offset
    if (source.startsWith('<!--', start)) {
      const end = source.indexOf('-->', start + 4)
      if (end < 0) { truncated = true; break }
      offset = end + 3
      continue
    }
    if (source[start] !== '<') {
      const next = source.indexOf('<', start)
      offset = next < 0 ? source.length : next
    } else if (/[a-z!/?]/i.test(source[start + 1] ?? '')) {
      let quote = ''
      while (++offset < source.length) {
        const char = source[offset]
        if (char === '<') break
        if (quote) {
          if (char === quote) quote = ''
        } else if (char === '"' || char === "'") quote = char
        else if (char === '>') break
      }
      if (source[offset] !== '>') continue
      offset++
      if (offset - start > 8192) continue
    } else { offset++; continue }
    const token = source.slice(start, offset)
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
    if (!depth && /^(?:h[1-6]|li|ul|ol|p|div|section|article|main|header|footer|br|hr|tr|td|th|dt|dd|pre|table)$/.test(name)) parts.push('\n')
    if (tag[1]) {
      if (name === hidden && depth) depth--
      if (name === 'a') anchor = undefined
      continue
    }
    if (token.endsWith('/>') && name !== 'img') continue
    if (name === 'script' || name === 'style') {
      if (name === 'script' && attributes(token).has('src')) externalScript = true
      const close = name === 'script' ? /<\/script\s*>/ig : /<\/style\s*>/ig
      close.lastIndex = offset
      // Some templates embed an unescaped closing tag as a quoted literal.
      let end = close.exec(source)
      while (end && /["'\x60]/.test(source[end.index-1] ?? '') &&
        source[end.index-1] === source[close.lastIndex]) end = close.exec(source)
      if (!end) { truncated = true; break }
      offset = close.lastIndex
      continue
    }
    if (name === 'body' && hidden === 'head') depth = 0
    if (depth) {
      if (name === hidden) depth++
      continue
    }
    const attrs = attributes(token)
    if (/^(?:div|main|app-root)$/.test(name) && /^(?:root|app|__next|__nuxt)$/i.test(attrs.get('id') ?? '')) {
      const closing = /\s*<\//y
      closing.lastIndex = offset
      if (closing.test(source)) emptyRoot = true
    }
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
  return { text: parts.join(' ').replace(/\s+/g, gap => /[\r\n]/.test(gap) ? '\n' : ' ').trim(), links, emptyRoot, externalScript, truncated: truncated || depth > 0 || links.length >= 2000 }
}

function rank(value: string) {
  const words = value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  if (/all?erg|gluten|co?eliac/.test(words)) return 0
  if (/privacy|privacidade|privacidad|confidentialite|terms|termos|terminos|conditions|cookies?|careers?|carreiras|emplois|recrutement/.test(words)) return
  if (/menu|cart[ae]|ementa/.test(words)) return 1
  if (/\.pdf\b/.test(words)) return 2
}

// Replace the whole image dictionary and payload before pdf.js sees them. Even
// a second reference via Contents, FontFile or a compressed object can only
// read one blank byte. Space padding keeps cross-reference offsets intact.
const blankImage = encoder.encode('<< /Subtype /Image /Length 1 >>\nstream\n \nendstream')

// Measure decoded stream bytes before extracting text.
export async function checkStreams(bytes: Uint8Array, signal: AbortSignal) {
  const source = new TextDecoder('windows-1252').decode(bytes)
  let remaining = 4_000_000
  let offset = 0
  let streams = 0
  const drawings = new Map<string, Drawing[]>()
  function remember(id: string, item: Drawing) {
    const versions = drawings.get(id) ?? []
    versions.push(item)
    drawings.set(id, versions)
  }
  const resources = new Map<string, Set<string>>()
  const marker = /\/[^\s\0()[\]{}<>/%]*|stream\b/g
  while (true) {
    const match = marker.exec(source)
    if (!match) break
    if (match[0] !== 'stream') continue
    if (++streams > 256 || signal.aborted) throw new CheckError('budget')
    const window = source.slice(Math.max(offset, match.index - 1024), match.index)
    let close = -1
    for (const token of window.matchAll(/>{2,}|%[^\r\n]*|[^\s\0]/g)) {
      if (token[0].startsWith('>>')) close = token.index + token[0].length
      else if (!token[0].startsWith('%') || token.index + token[0].length === window.length) close = -1
    }
    if (close < 0) throw new CheckError('not_text')
    const before = source.slice(offset, match.index - window.length + close)
    const header = before.lastIndexOf('obj')
    const dictionary = header + 3
    const hasHeader = header >= 0 &&
      /\b\d+\s+\d+\s+obj$/.test(before.slice(Math.max(0, header - 40), dictionary)) &&
      /^\s*<</.test(before.slice(dictionary))
    const metadata = before.replace(/#([\da-f]{2})/gi,
      (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    // Keep the full filter scan for non-images, including ambiguous headers.
    const image = /\/Subtype\s*\/Image\b/.test(metadata.slice(metadata.lastIndexOf('obj') + 3))
    const eol = /^[ \t\f]*(?:\r\n?|\n)/.exec(source.slice(marker.lastIndex))
    if (!eol) throw new CheckError('not_text')
    const start = marker.lastIndex + eol[0].length
    const length = /\/Length\s+(\d+)\b(?!\s+\d+\s+R\b)/.exec(metadata)
    let end = start + Number(length?.[1])
    if (!length || !/^\s*endstream\b/.test(source.slice(end, end + 24))) {
      end = source.indexOf('endstream', start)
      if (end < 0) throw new CheckError('not_text')
      if (source[end - 1] === '\n') end--
      if (source[end - 1] === '\r') end--
    }
    const next = source.indexOf('endstream', end) + 9
    // Use raw byte offsets for replacement, even with escaped PDF names.
    collectReferences(metadata, resources)
    const object = /(\d+)\s+\d+\s+obj$/.exec(before.slice(Math.max(0, header - 40), dictionary))?.[1]
    const id = object ? String(Number(object)) : 'stream-' + streams
    if (image) {
      remember(id, { steps: 0, uses: [] })
      const from = offset + dictionary
      if (!hasHeader || next - from <= blankImage.length ||
        !/^\s*endobj\b/.test(source.slice(next, next + 64))) throw new CheckError('not_text')
      bytes.fill(32, from, next)
      bytes.set(blankImage, from + 1)
      offset = marker.lastIndex = next
      continue
    }
    offset = next
    marker.lastIndex = offset
    const filters = metadata.match(/\/Filter\b/g) ?? []
    if (filters.length > 1) throw new CheckError('not_text')
    if (!filters.length) {
      remaining -= end - start
      if (remaining < 0) throw new CheckError('too_large')
      remember(id, drawing(source.slice(start, end)))
      continue
    }
    if (!/\/Filter\s*(?:\/Fl(?:ateDecode)?\b|\[\s*\/Fl(?:ateDecode)?\s*\])/.test(metadata)) throw new CheckError('not_text')
    const input = new Response(bytes.slice(start, end)).body
    if (!input) throw new CheckError('not_text')
    const chunks: string[] = []
    const decoder = new TextDecoder('windows-1252')
    const reader = input.pipeThrough(new DecompressionStream('deflate')).getReader()
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      remaining -= chunk.value.byteLength
      if (remaining < 0 || signal.aborted) {
        await reader.cancel()
        throw new CheckError('too_large')
      }
      chunks.push(decoder.decode(chunk.value))
    }
    const content = chunks.join('')
    if (/\/Type\s*\/ObjStm\b/.test(metadata)) collectReferences(content, resources)
    remember(id, drawing(content))
  }
  if (!streams) throw new CheckError('not_text')
  collectReferences(source.slice(offset), resources)
  checkDrawings(drawings, resources)
}

type Drawing = { steps: number; uses: string[] }

function collectReferences(text: string, resources: Map<string, Set<string>>) {
  for (const match of text.matchAll(/\/([^\s\0()[\]{}<>/%]+)[\s\0]+(\d+)[\s\0]+\d+[\s\0]+R\b/g)) {
    const [, name, id] = match
    if (!name || !id) continue
    const targets = resources.get(name) ?? new Set<string>()
    targets.add(String(Number(id)))
    resources.set(name, targets)
  }
}

function drawing(text: string): Drawing {
  const uses: string[] = []
  let steps = 0
  let name: string | undefined
  let trailingName = false
  let inline = false
  const tokens = /[\s\0]+|%[^\r\n]*|\/[^\s\0()[\]{}<>/%]*|<<|>>|[+-]?(?:\d+\.?\d*|\.\d+)|[^\s\0()[\]{}<>/%]+|./gy
  while (tokens.lastIndex < text.length) {
    const value = tokens.exec(text)?.[0]
    if (!value) throw new CheckError('not_text')
    if (/^[\s\0%]/.test(value)) continue
    trailingName = value.startsWith('/')
    if (trailingName) {
      name = value.slice(1).replace(/#([\da-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      steps++
    } else if (value === '(') {
      let level = 1
      let i = tokens.lastIndex
      while (level && i < text.length) {
        const c = text[i++]
        if (c === '\\') i++
        else if (c === '(') level++
        else if (c === ')') level--
      }
      if (level) throw new CheckError('not_text')
      tokens.lastIndex = i
    } else if (value === '<') {
      const end = text.indexOf('>', tokens.lastIndex)
      if (end < 0) throw new CheckError('not_text')
      tokens.lastIndex = end + 1
    } else if (value === 'ID' && inline) {
      const end = /[\s\0]EI(?=[\s\0]|$)/g
      end.lastIndex = tokens.lastIndex
      if (!end.test(text)) throw new CheckError('not_text')
      tokens.lastIndex = end.lastIndex
      inline = false
    } else if (/^[a-zA-Z'"]/.test(value)) {
      steps++
      if (value === 'BI') inline = true
      if (value === 'Do') {
        if (name === undefined) throw new CheckError('not_text')
        uses.push(name)
      }
    }
  }
  if (trailingName || inline) throw new CheckError('not_text')
  return { steps, uses }
}

type Cost = { steps: number; depth: number }

// A page pays only for its references. Each use pays for the largest possible local target.
function checkDrawings(drawings: Map<string, Drawing[]>, resources: Map<string, Set<string>>) {
  let remaining = 200_000
  const objects = new Map<string, Cost>()
  const names = new Map<string, Cost>()
  function target(name: string, depth: number): Cost {
    const cached = names.get(name)
    if (cached) return cached
    const ids = resources.get(name)
    if (!ids) throw new CheckError('not_text')
    const cost = { steps: 0, depth: 0 }
    for (const id of ids) {
      const child = visit(id, depth)
      cost.steps = Math.max(cost.steps, child.steps)
      cost.depth = Math.max(cost.depth, child.depth)
    }
    names.set(name, cost)
    return cost
  }
  function visit(id: string, depth: number): Cost {
    if (depth > 12) throw new CheckError('budget')
    const cached = objects.get(id)
    if (cached) return cached
    const versions = drawings.get(id)
    if (!versions) throw new CheckError('not_text')
    const cost = { steps: 0, depth: 0 }
    let repeated = 0
    for (const item of versions) {
      let work = 0
      for (const name of item.uses) {
        const child = target(name, depth + 1)
        work += child.steps
        cost.depth = Math.max(cost.depth, child.depth + 1)
        if (work > remaining || cost.depth + depth > 12) throw new CheckError('budget')
      }
      repeated = Math.max(repeated, work)
      cost.steps = Math.max(cost.steps, item.steps + 1 + work)
    }
    remaining -= repeated
    if (remaining < 0) throw new CheckError('budget')
    objects.set(id, cost)
    return cost
  }
  for (const id of drawings.keys()) visit(id, 0)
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
      if (r.ok) return new TextDecoder().decode(await download(r, 64_000))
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
      await checkStreams(bytes, signal)
      const pdf = await getDocumentProxy(bytes, { verbosity: 0 })
      const pages = []
      try {
        for (let page = 1; page <= pdf.numPages; page++) {
          if (page > 100) { incomplete ??= 'budget'; break }
          if (signal.aborted) throw new Error()
          const content = await (await pdf.getPage(page)).getTextContent()
          const text = content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : '') : '').join(' ').trim()
          const cost = encoder.encode(text).length + 32
          if (cost > remaining) { incomplete ??= 'budget'; break }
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
      const { text, links, truncated, emptyRoot, externalScript } = html(source)
      if (truncated) incomplete ??= 'budget'
      if (text.length < 40 || (text.match(/\p{L}/gu)?.length ?? 0) < 20 ||
        (text.length < 1000 && text.length * 100 < source.length) ||
        (text.length < 500 && externalScript) ||
        (/<script\b/i.test(source) && (emptyRoot ||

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
