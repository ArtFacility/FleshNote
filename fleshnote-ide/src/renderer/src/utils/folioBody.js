const MARK_ORDER = ['b', 'i', 'u', 's']

const BLOCK_TAGS = new Set([
  'p', 'div', 'blockquote', 'ul', 'ol', 'li', 'pre',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr',
])

const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
const PARA_TAGS = new Set(['p', 'div', 'li', 'pre'])
const VOID_TAGS = new Set([
  'br', 'hr', 'img', 'input', 'meta', 'link', 'wbr', 'source', 'track', 'col', 'embed', 'param',
])
const SKIP_CONTENT_TAGS = new Set(['script', 'style'])

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
}

const SCENE_BREAK_RE = /^(?:\*(?:\s*\*){2,}|-(?:\s*-){2,}|—(?:\s*—){2,}|#(?:\s*#){2,}|·(?:\s*·){2,})$/

function decodeEntities(str) {
  if (!str || !str.includes('&')) return str
  return str.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity) => {
    if (entity[0] === '#') {
      const isHex = entity[1] === 'x' || entity[1] === 'X'
      const cp = parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10)
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
        return String.fromCodePoint(cp)
      }
      return full
    }
    const lower = entity.toLowerCase()
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower) ? NAMED_ENTITIES[lower] : full
  })
}

function stripFleshNoteMarkers(html) {
  let out = html.replace(/\{(secret|knows|believes):[^}]*\}/gi, '')
  for (let i = 0; i < 5; i++) {
    const next = out.replace(/\{\{[a-z_]+:[^|}]+\|([^}]*)\}\}/gi, '$1')
    if (next === out) break
    out = next
  }
  return out
}

function parseAttributes(attrStr) {
  const attrs = {}
  if (!attrStr) return attrs
  const re = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  let m
  while ((m = re.exec(attrStr)) !== null) {
    const name = m[1].toLowerCase()
    const val = m[2] ?? m[3] ?? m[4] ?? ''
    attrs[name] = decodeEntities(val)
  }
  return attrs
}

function parseHtmlTree(html) {
  const root = { type: 'root', children: [] }
  const stack = [root]
  let i = 0
  const len = html.length

  const current = () => stack[stack.length - 1]

  while (i < len) {
    const lt = html.indexOf('<', i)
    if (lt === -1) {
      if (i < len) {
        current().children.push({ type: 'text', text: decodeEntities(html.slice(i)) })
      }
      break
    }

    if (lt > i) {
      current().children.push({ type: 'text', text: decodeEntities(html.slice(i, lt)) })
    }

    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4)
      i = endComment === -1 ? len : endComment + 3
      continue
    }

    // Find tag end '>' respecting quoted attribute values
    let quote = null
    let gt = -1
    for (let j = lt + 1; j < len; j++) {
      const ch = html[j]
      if (quote) {
        if (ch === quote) quote = null
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        gt = j
        break
      }
    }

    if (gt === -1) {
      current().children.push({ type: 'text', text: decodeEntities(html.slice(lt)) })
      break
    }

    const rawTag = html.slice(lt + 1, gt).trim()
    i = gt + 1

    if (!rawTag || rawTag.startsWith('!') || rawTag.startsWith('?')) {
      continue
    }

    const closeMatch = /^\/\s*([a-zA-Z][a-zA-Z0-9:-]*)/.exec(rawTag)
    if (closeMatch) {
      const closeName = closeMatch[1].toLowerCase()
      for (let k = stack.length - 1; k >= 1; k--) {
        if (stack[k].name === closeName) {
          stack.length = k
          break
        }
      }
      continue
    }

    const openMatch = /^([a-zA-Z][a-zA-Z0-9:-]*)([\s\S]*?)(\/?)$/.exec(rawTag)
    if (!openMatch) {
      continue
    }

    const name = openMatch[1].toLowerCase()
    const attrPart = openMatch[2]
    const selfClosing = openMatch[3] === '/' || VOID_TAGS.has(name)

    if (SKIP_CONTENT_TAGS.has(name) && !selfClosing) {
      const endTagRe = new RegExp(`</${name}\\s*>`, 'i')
      const endMatch = endTagRe.exec(html.slice(i))
      i = endMatch ? i + endMatch.index + endMatch[0].length : len
      continue
    }

    // Auto-close an unclosed <p> if another block element opens inside it
    if (BLOCK_TAGS.has(name) && current().name === 'p') {
      stack.pop()
    }

    const node = {
      type: 'element',
      name,
      attrs: parseAttributes(attrPart),
      children: [],
    }
    current().children.push(node)

    if (!selfClosing) {
      stack.push(node)
    }
  }

  return root
}

function getAlignment(attrs) {
  if (!attrs) return undefined
  if (attrs.align && attrs.align.toLowerCase().trim() === 'center') {
    return 'center'
  }
  if (attrs.style && /(?:^|;)\s*text-align\s*:\s*center\b/i.test(attrs.style)) {
    return 'center'
  }
  return undefined
}

function getElementMarks(node) {
  const marks = []
  switch (node.name) {
    case 'b':
    case 'strong':
      marks.push('b')
      break
    case 'i':
    case 'em':
      marks.push('i')
      break
    case 'u':
    case 'ins':
      marks.push('u')
      break
    case 's':
    case 'strike':
    case 'del':
      marks.push('s')
      break
    default:
      break
  }

  const style = node.attrs?.style || ''
  if (style) {
    if (/font-weight\s*:\s*(?:bold|[7-9]00)\b/i.test(style)) marks.push('b')
    if (/font-style\s*:\s*italic\b/i.test(style)) marks.push('i')
    if (/text-decoration(?:-line)?\s*:[^;]*underline/i.test(style)) marks.push('u')
    if (/text-decoration(?:-line)?\s*:[^;]*line-through/i.test(style)) marks.push('s')
  }

  return marks
}

function mergeMarks(parentMarks, addedMarks) {
  if (!addedMarks.length) return parentMarks
  const set = new Set([...parentMarks, ...addedMarks])
  return MARK_ORDER.filter((m) => set.has(m))
}

function sameMarks(a, b) {
  const al = a ? a.length : 0
  const bl = b ? b.length : 0
  if (al !== bl) return false
  for (let i = 0; i < al; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function sanitizeControlChars(str) {
  let out = ''
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i)
    if (code === 0x200b) continue
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += ' '
      continue
    }
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      continue
    }
    out += str[i]
  }
  return out
}

function collectInlineTokens(nodes, activeMarks, state, out) {
  for (const node of nodes) {
    if (node.type === 'text') {
      let text = node.text.replace(/\r\n?/g, '\n')
      let kept = ''

      while (text.length > 0) {
        if (state.inTodo) {
          const nlIdx = text.indexOf('\n')
          const zwIdx = text.indexOf('\u200b')
          let resumeIdx = -1
          if (nlIdx !== -1 && (zwIdx === -1 || nlIdx <= zwIdx)) {
            resumeIdx = nlIdx + 1
          } else if (zwIdx !== -1) {
            resumeIdx = zwIdx + 1
          }
          if (resumeIdx === -1) {
            text = ''
            break
          }
          state.inTodo = false
          text = text.slice(resumeIdx)
          continue
        }

        const todoMatch = /#todo/i.exec(text)
        if (!todoMatch) {
          kept += text
          break
        }
        kept += text.slice(0, todoMatch.index)
        text = text.slice(todoMatch.index + 5)
        state.inTodo = true
      }

      const cleaned = sanitizeControlChars(kept)
      if (cleaned) {
        out.push({ kind: 'text', text: cleaned, marks: activeMarks })
      }
      continue
    }

    if (node.type !== 'element') continue

    if (node.name === 'br') {
      state.inTodo = false
      out.push({ kind: 'br', marks: activeMarks })
      continue
    }

    if (node.name === 'hr') {
      state.inTodo = false
      out.push({ kind: 'hr' })
      continue
    }

    const nextMarks = mergeMarks(activeMarks, getElementMarks(node))
    collectInlineTokens(node.children, nextMarks, state, out)
  }
}

function tokensToRuns(tokens) {
  const runs = []
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    let text = ''
    let marks = tok.marks || []

    if (tok.kind === 'br') {
      const prev = runs[runs.length - 1]
      const next = tokens[i + 1]
      const prevEndsSpace = !prev || /\s$/.test(prev.text)
      const nextStartsSpace = next && next.kind === 'text' && /^\s/.test(next.text)
      if (prevEndsSpace || nextStartsSpace) continue
      text = ' '
      marks = prev?.m || []
    } else if (tok.kind === 'text') {
      text = tok.text
    }

    if (!text) continue

    const last = runs[runs.length - 1]
    if (last && sameMarks(last.m, marks)) {
      last.text += text
    } else {
      const run = { text }
      if (marks.length > 0) run.m = marks
      runs.push(run)
    }
  }

  // Trim leading whitespace from first run and trailing whitespace from last run
  while (runs.length > 0) {
    runs[0].text = runs[0].text.replace(/^\s+/, '')
    if (runs[0].text === '') runs.shift()
    else break
  }
  while (runs.length > 0) {
    const lastIdx = runs.length - 1
    runs[lastIdx].text = runs[lastIdx].text.replace(/\s+$/, '')
    if (runs[lastIdx].text === '') runs.pop()
    else break
  }

  // Re-coalesce if trimming removed an intermediate run
  const merged = []
  for (const run of runs) {
    const last = merged[merged.length - 1]
    if (last && sameMarks(last.m, run.m)) {
      last.text += run.text
    } else {
      merged.push(run)
    }
  }
  return merged
}

function emitInlineTokensAsBlocks(tokens, blockType, align, outBlocks) {
  // Split on <hr> or 2+ <br> (separated only by whitespace)
  const segments = []
  let current = []

  const flushSegment = () => {
    if (current.length > 0) {
      segments.push({ kind: 'runs', tokens: current })
      current = []
    }
  }

  let i = 0
  while (i < tokens.length) {
    const tok = tokens[i]
    if (tok.kind === 'hr') {
      flushSegment()
      segments.push({ kind: 'break' })
      i++
      continue
    }
    if (tok.kind === 'br') {
      let j = i + 1
      let brCount = 1
      while (j < tokens.length) {
        if (tokens[j].kind === 'br') {
          brCount++
          j++
        } else if (tokens[j].kind === 'text' && /^\s*$/.test(tokens[j].text)) {
          j++
        } else {
          break
        }
      }
      if (brCount >= 2) {
        flushSegment()
        i = j
        continue
      }
    }
    current.push(tok)
    i++
  }
  flushSegment()

  for (const seg of segments) {
    if (seg.kind === 'break') {
      outBlocks.push({ t: 'break' })
      continue
    }
    const runs = tokensToRuns(seg.tokens)
    if (runs.length === 0) continue

    const fullText = runs.map((r) => r.text).join('').trim()
    if (!fullText) continue

    if (blockType === 'p' && SCENE_BREAK_RE.test(fullText)) {
      outBlocks.push({ t: 'break' })
      continue
    }

    const block = { t: blockType }
    if (align === 'center') block.align = 'center'
    block.runs = runs
    outBlocks.push(block)
  }
}

function hasChildBlockElement(nodes) {
  return nodes.some((n) => n.type === 'element' && BLOCK_TAGS.has(n.name))
}

function processBlockChildren(nodes, inheritAlign, outBlocks) {
  let inlineBuffer = []

  const flushInline = () => {
    if (inlineBuffer.length === 0) return
    const tokens = []
    collectInlineTokens(inlineBuffer, [], { inTodo: false }, tokens)
    emitInlineTokensAsBlocks(tokens, 'p', inheritAlign, outBlocks)
    inlineBuffer = []
  }

  for (const node of nodes) {
    if (node.type === 'element' && BLOCK_TAGS.has(node.name)) {
      flushInline()
      processBlockNode(node, inheritAlign, outBlocks)
    } else {
      inlineBuffer.push(node)
    }
  }
  flushInline()
}

function processBlockNode(node, inheritAlign, outBlocks) {
  if (node.name === 'hr') {
    outBlocks.push({ t: 'break' })
    return
  }

  const align = getAlignment(node.attrs) || inheritAlign

  if (node.name === 'ul' || node.name === 'ol') {
    processBlockChildren(node.children, align, outBlocks)
    return
  }

  if (node.name === 'blockquote') {
    const innerBlocks = []
    if (hasChildBlockElement(node.children)) {
      processBlockChildren(node.children, align, innerBlocks)
    } else {
      const tokens = []
      collectInlineTokens(node.children, [], { inTodo: false }, tokens)
      emitInlineTokensAsBlocks(tokens, 'quote', align, innerBlocks)
    }
    for (const blk of innerBlocks) {
      if (blk.t === 'break') {
        outBlocks.push(blk)
      } else {
        const quoted = { t: 'quote', runs: blk.runs }
        if (blk.align === 'center' || align === 'center') quoted.align = 'center'
        outBlocks.push(quoted)
      }
    }
    return
  }

  const targetType = HEADING_TAGS.has(node.name) ? 'h' : PARA_TAGS.has(node.name) ? 'p' : 'p'
  if (hasChildBlockElement(node.children)) {
    const innerBlocks = []
    processBlockChildren(node.children, align, innerBlocks)
    for (const blk of innerBlocks) {
      if (blk.t !== 'break' && targetType === 'h' && blk.t === 'p') {
        blk.t = 'h'
      }
      outBlocks.push(blk)
    }
    return
  }

  const tokens = []
  collectInlineTokens(node.children, [], { inTodo: false }, tokens)
  emitInlineTokensAsBlocks(tokens, targetType, align, outBlocks)
}

function cleanBreaks(blocks) {
  const out = []
  for (const b of blocks) {
    if (b.t === 'break') {
      if (out.length === 0 || out[out.length - 1].t === 'break') continue
    }
    out.push(b)
  }
  while (out.length > 0 && out[out.length - 1].t === 'break') {
    out.pop()
  }
  return out
}

/**
 * Convert FleshNote editor HTML into a Folio v1 block document:
 * `{ v: 1, blocks: [...] }`. Works identically in Browser and Node.
 */
export function editorHtmlToFolioBody(html) {
  if (!html || typeof html !== 'string') {
    return { v: 1, blocks: [] }
  }

  const normalized = stripFleshNoteMarkers(html)
  const tree = parseHtmlTree(normalized)
  const rawBlocks = []

  // For bare plain text without block tags, split on blank lines into paragraphs
  const hasAnyBlockTag = hasChildBlockElement(tree.children)
  if (!hasAnyBlockTag) {
    const tokens = []
    // Preserve \n\n in bare text by converting double newlines into double <br> tokens
    const expandedChildren = []
    for (const child of tree.children) {
      if (child.type === 'text') {
        const parts = child.text.replace(/\r\n?/g, '\n').split(/\n{2,}/)
        parts.forEach((part, idx) => {
          if (idx > 0) {
            expandedChildren.push({ type: 'element', name: 'br', attrs: {}, children: [] })
            expandedChildren.push({ type: 'element', name: 'br', attrs: {}, children: [] })
          }
          if (part) expandedChildren.push({ type: 'text', text: part })
        })
      } else {
        expandedChildren.push(child)
      }
    }
    collectInlineTokens(expandedChildren, [], { inTodo: false }, tokens)
    emitInlineTokensAsBlocks(tokens, 'p', undefined, rawBlocks)
  } else {
    processBlockChildren(tree.children, undefined, rawBlocks)
  }

  return {
    v: 1,
    blocks: cleanBreaks(rawBlocks),
  }
}

export default editorHtmlToFolioBody
