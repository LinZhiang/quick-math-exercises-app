import { markdownToDisplaySafeHtml } from '@/utils/markdown/markdownToHtml'
import { highlightHandoutCodeHtml, isJsOnlySnippet, jsSourceLooksLikeProse, shouldPromoteJsToBlock } from '@/utils/markdown/highlightHandoutCode'
import { neutralizeMarkdownRangeMarks } from '@/utils/markdown/markdownNormalize'
import { repairSameLineFenceOpeners, normalizeJsMarkdownFences, tidyJsFencesInMarkdown, repairAndPrettyQuizJs, quizJsLooksIncomplete } from '@/utils/markdown/tidyJsCode'
import { explanationContradictsCorrect } from '@/utils/quiz/handoutQuizConsistency'
import { rewriteHandoutQuizWording } from '@/utils/quiz/handoutQuizWording'
import { peelExplanationFromOptions } from '@/utils/quiz/plainHandoutQuiz'
import { quizStemTooCloseToSeen } from '@/utils/quiz/handoutQuizDiversity'
import { stripLeadingAnswerEcho } from '@/utils/quiz/stripAnswerEcho'
import { handoutChoiceLengthBiasFailure } from '@/utils/chinese/chineseMcqAiFields'
import {
  detectHandoutJsProbe,
  frontendQuizAskPattern,
  handoutJsAnswerMatches,
  quizMarkedAnswerContradictsCode,
  runHandoutQuizJs,
  skeletonizeHandoutJs,
} from '@/utils/quiz/handoutJsQuizRuntime'

export type FrontendQuizKind = 'choice' | 'judge' | 'calc' | 'short'

export type FrontendQuizQuestion = {
  fingerprint: string
  kind: FrontendQuizKind
  term: string
  stem: string
  options: string[]
  correctIndex: number
  correctText: string
  explanation: string
  itemId: string
  itemTitle: string
  learningPath?: string[]
}

export type FrontendQuizCounts = {
  choice: number
  judge: number
  calc: number
  short: number
}

export const DEFAULT_FRONTEND_QUIZ_COUNTS: FrontendQuizCounts = {
  choice: 12,
  judge: 2,
  calc: 0,
  short: 0,
}

/** 判断/计算/简答单类上限 */
export const FRONTEND_QUIZ_KIND_MAX = 15
/** 选择题上限 */
export const FRONTEND_QUIZ_CHOICE_MAX = 25

const QUIZ_COUNT_MAX: FrontendQuizCounts = {
  choice: FRONTEND_QUIZ_CHOICE_MAX,
  judge: FRONTEND_QUIZ_KIND_MAX,
  calc: FRONTEND_QUIZ_KIND_MAX,
  short: FRONTEND_QUIZ_KIND_MAX,
}

export function frontendQuizKindLabel(kind: FrontendQuizKind): string {
  if (kind === 'judge') return '判断'
  if (kind === 'calc') return '计算'
  if (kind === 'short') return '简答'
  return '选择'
}

export function totalFrontendQuizCount(c: FrontendQuizCounts): number {
  return Math.max(0, c.choice) + Math.max(0, c.judge) + Math.max(0, c.calc) + Math.max(0, c.short)
}

export function clampFrontendQuizCounts(raw: Partial<FrontendQuizCounts>): FrontendQuizCounts {
  const n = (v: unknown, fallback: number, max: number) => {
    const x = Math.round(Number(v))
    if (!Number.isFinite(x)) return fallback
    return Math.min(max, Math.max(0, x))
  }
  const choice = n(raw.choice, DEFAULT_FRONTEND_QUIZ_COUNTS.choice, QUIZ_COUNT_MAX.choice)
  const judge = n(raw.judge, DEFAULT_FRONTEND_QUIZ_COUNTS.judge, QUIZ_COUNT_MAX.judge)
  const calc = n(raw.calc, DEFAULT_FRONTEND_QUIZ_COUNTS.calc, QUIZ_COUNT_MAX.calc)
  const short = n(raw.short, DEFAULT_FRONTEND_QUIZ_COUNTS.short, QUIZ_COUNT_MAX.short)
  if (choice + judge + calc + short <= 0) return { ...DEFAULT_FRONTEND_QUIZ_COUNTS }
  return { choice, judge, calc, short }
}

export function buildFrontendQuizFingerprint(input: {
  kind: FrontendQuizKind
  stem: string
  correctText: string
}): string {
  const js = extractJsFromQuizStem(input.stem)
  const skel = skeletonizeHandoutJs(js)
  const ask = frontendQuizAskPattern(input.stem)
  if (skel) return `fl-quiz:${input.kind}:${ask}:${skel}`
  const stem = input.stem.replace(/\s+/g, '').slice(0, 80)
  const ans = input.correctText.replace(/\s+/g, '').slice(0, 40)
  return `fl-quiz:${input.kind}:${stem}:${ans}`
}

export function frontendQuizDedupeKey(input: {
  kind: FrontendQuizKind
  stem: string
  term?: string
}): string {
  const js = extractJsFromQuizStem(input.stem)
  const skel = skeletonizeHandoutJs(js)
  const ask = frontendQuizAskPattern(input.stem)
  if (skel) return `fl:${input.kind}:${ask}:${skel}`
  const term = String(input.term || '').replace(/\s+/g, '').slice(0, 24)
  const stem = input.stem.replace(/```[\s\S]*?```/g, '').replace(/\s+/g, '').slice(0, 48)
  return `fl:${input.kind}:${term}:${stem}`
}

export function frontendQuizAvoidTokens(q: {
  kind: FrontendQuizKind
  stem: string
  term: string
}): string[] {
  const key = frontendQuizDedupeKey(q)
  const ask = frontendQuizAskPattern(q.stem)
  const stem = q.stem.replace(/```[\s\S]*?```/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
  return [key, `${q.term}｜${ask}`, stem].filter(Boolean)
}

export function frontendQuizTooSimilar(
  q: { kind: FrontendQuizKind; stem: string; term?: string },
  seen: Iterable<string>,
): boolean {
  const bag = new Set(
    [...seen].map((s) =>
      String(s || '')
        .replace(/\s+/g, '')
        .slice(0, 80),
    ),
  )
  for (const t of frontendQuizAvoidTokens({
    kind: q.kind,
    stem: q.stem,
    term: q.term || '',
  })) {
    const compact = t.replace(/\s+/g, '').slice(0, 80)
    if (compact && bag.has(compact)) return true
  }
  const term = String(q.term || '').replace(/\s+/g, '')
  if (term && bag.has(`term:${q.kind}:${term}`)) return true
  return quizStemTooCloseToSeen(q.stem, seen)
}

function asText(v: unknown): string {
  return String(v ?? '').trim()
}

const ABBREV_GLOSS_PAREN_RE =
  /\b([A-Za-z][A-Za-z0-9\-\/]{1,16})\s*[（(]([^）)]*[一-龥][^）)]{0,24})[）)]/g
const ABBREV_GLOSS_SLASH_RE = /\b([A-Za-z][A-Za-z0-9\-]{1,16})\s*[／/]\s*([\u4e00-\u9fff]{2,18})/g

function harvestAbbrevGlosses(s: string): string[] {
  const out: string[] = []
  const text = String(s || '')
  const pushAll = (re: RegExp, compactGloss: boolean) => {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(text))) {
      const abbr = (m[1] ?? '').trim()
      const gloss = compactGloss ? (m[2] ?? '').replace(/\s+/g, '').trim() : (m[2] ?? '').trim()
      if (abbr && gloss) out.push(`${abbr}：${gloss}`)
    }
  }
  pushAll(ABBREV_GLOSS_PAREN_RE, true)
  pushAll(ABBREV_GLOSS_SLASH_RE, false)
  return out
}

/** 去掉题干/选项里夹带的缩写中文提示，这类信息只应出现在解析。 */
export function stripFrontendQuizHintGloss(s: string): string {
  ABBREV_GLOSS_PAREN_RE.lastIndex = 0
  ABBREV_GLOSS_SLASH_RE.lastIndex = 0
  return String(s || '')
    .replace(ABBREV_GLOSS_PAREN_RE, '$1')
    .replace(ABBREV_GLOSS_SLASH_RE, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([，。；、])/g, '$1')
    .trim()
}

function collectAndStripGlosses(parts: string[]): { texts: string[]; glosses: string[] } {
  const glosses: string[] = []
  const seen = new Set<string>()
  const texts = parts.map((raw) => {
    for (const g of harvestAbbrevGlosses(raw)) {
      if (seen.has(g)) continue
      seen.add(g)
      glosses.push(g)
    }
    return stripFrontendQuizHintGloss(raw)
  })
  return { texts, glosses }
}

/** 讲义是否以编程操作为主（相对纯名词定义），用于决定要不要出看代码题。 */
export function frontendHandoutLooksLikeProgramming(material: string): boolean {
  const s = String(material || '')
  if (/```(?:js|javascript|ts|typescript|jsx|tsx)?\b/i.test(s)) return true
  if (/<pre[^>]*\b(hl-code|language-js|language-javascript|language-ts)/i.test(s)) return true
  const codeLines = (s.match(/^\s{0,3}(?:const|let|var|function|class|console)\b/gm) || []).length
  const tokens =
    /(?:function\s+\w+|const\s+\w+\s*=|=>\s*\{|console\.(?:log|dir)|if\s*\(|for\s*\(|\.prototype\.|class\s+\w+)/.test(s)
  return tokens && codeLines >= 3
}

function lineLooksLikeBareJs(ln: string): boolean {
  const t = ln.trim()
  if (!t) return false
  if (/^[\u4e00-\u9fff]/.test(t) && !/[{};=]|function\b|const\b|let\b|var\b|yield\b|=>/.test(t)) return false
  if (/[\u4e00-\u9fff]/.test(t) && !/[{};=]|function\b|const\b|let\b|var\b|yield\b|=>/.test(t)) return false
  return (
    /^(?:const|let|var|function\*?|class|console|import|export|yield|return|throw)\b/.test(t) ||
    /^(?:if|for|while|switch)\s*\(/.test(t) ||
    (/^(?:return|else|try|catch|case)\b/.test(t) && /[;{}()=]/.test(t)) ||
    /[{};]$/.test(t) ||
    /=>/.test(t) ||
    shouldPromoteJsToBlock(t) ||
    /^\s*[})\];]/.test(ln)
  )
}

function flushBareJsLines(buf: string[]): string[] {
  if (buf.length >= 2 || (buf.length === 1 && shouldPromoteJsToBlock(buf[0] ?? ''))) {
    return ['```js', ...buf, '```']
  }
  return [...buf]
}

function promoteBareJsFences(text: string): string {
  const s = String(text ?? '')
  if (!s.trim() || /```/.test(s)) return s
  const lines = s.split('\n')
  const out: string[] = []
  let buf: string[] = []
  const flush = () => {
    out.push(...flushBareJsLines(buf))
    buf = []
  }
  for (const ln of lines) {
    if (lineContinuesJsBlock(ln, buf)) buf.push(ln)
    else {
      flush()
      out.push(ln)
    }
  }
  flush()
  return out.join('\n')
}

function jsBufferStillOpen(buf: string[]): boolean {
  let braces = 0
  const text = buf.join('\n')
  let str: string | null = null
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!
    if (str) {
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === str) str = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      str = ch
      continue
    }
    if (ch === '{') braces += 1
    else if (ch === '}') braces -= 1
  }
  return braces > 0
}

function lineContinuesJsBlock(ln: string, buf: string[]): boolean {
  if (lineLooksLikeBareJs(ln)) return true
  if (!buf.length) return false
  if (!ln.trim()) return true
  if (!jsBufferStillOpen(buf)) return false
  const t = ln.trim()
  if (/^[\u4e00-\u9fff]/.test(t) && !/[{};=]|function\b|yield\b|=>/.test(t)) return false
  return true
}

function extractUnfencedJsLines(text: string): string {
  const lines = decodeQuizHtmlText(String(text ?? '')).split('\n')
  const chunks: string[] = []
  let buf: string[] = []
  const flush = () => {
    const kept = buf.filter((ln) => ln.trim())
    if (kept.length >= 2 || (kept.length === 1 && shouldPromoteJsToBlock(kept[0] ?? ''))) {
      chunks.push(buf.join('\n'))
    }
    buf = []
  }
  for (const ln of lines) {
    if (lineContinuesJsBlock(ln, buf)) buf.push(ln)
    else flush()
  }
  flush()
  return chunks.join('\n').trim()
}

function splitProseAndJsLines(body: string): string {
  const lines = String(body ?? '').split('\n')
  const out: string[] = []
  let buf: string[] = []
  const flush = () => {
    if (!buf.length) return
    const chunk = buf.join('\n')
    if (shouldPromoteJsToBlock(chunk) && !jsSourceLooksLikeProse(chunk)) {
      out.push('```js', ...buf, '```')
    } else {
      out.push(...buf)
    }
    buf = []
  }
  for (const ln of lines) {
    if (lineContinuesJsBlock(ln, buf)) buf.push(ln)
    else {
      flush()
      out.push(ln)
    }
  }
  flush()
  return out.join('\n')
}

/** 把误包进 ```js 的中文解析拆回正文，里面真正的程序行仍保留代码块。 */
function unwrapProseJsFences(text: string): string {
  return String(text ?? '').replace(
    /```[ \t]*(?:javascript|js|typescript|ts|jsx|tsx)?[ \t]*\r?\n([\s\S]*?)```/gi,
    (all, body: string) => {
      const src = String(body ?? '')
      if (!jsSourceLooksLikeProse(src)) return all
      return splitProseAndJsLines(src)
    },
  )
}

function repairUnmatchedInlineTicks(text: string): string {
  return String(text ?? '')
    .split(/(```[\s\S]*?```)/)
    .map((part) => {
      if (part.startsWith('```')) return part
      const ticks = part.match(/`/g)?.length ?? 0
      if (ticks % 2 === 0) return part
      return part.replace(/`([^`]*)$/, '$1')
    })
    .join('')
}

function unwrapTrivialOptionFence(text: string): string {
  const t = String(text ?? '').trim()
  const m = /^```[^\n]*\r?\n([\s\S]*?)\r?\n```$/.exec(t)
  if (!m) return t
  const inner = (m[1] ?? '').trim()
  if (!inner.includes('\n') && !shouldPromoteJsToBlock(inner)) return inner
  return t
}

export function frontendQuizPlainText(s: string): string {
  return String(s ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[`*_#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const WEAK_HANDOUT_HEADING = /^(概述|简介|引言|小结|总结|目录|前言|说明|注意|备注|示例|例子|练习|导读)$/

function pushUniqueTitle(points: string[], raw: string, maxLen = 48): void {
  const x = frontendQuizPlainText(raw).replace(/^#+\s*/, '').trim()
  if (x.length < 2 || x.length > maxLen) return
  if (WEAK_HANDOUT_HEADING.test(x)) return
  if (points.some((p) => p === x || p.includes(x) || x.includes(p))) return
  points.push(x)
}

function extractHandoutHeadings(material: string): string[] {
  const s = String(material || '')
  const points: string[] = []
  for (const m of s.matchAll(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/gi)) pushUniqueTitle(points, m[1] ?? '')
  for (const m of s.matchAll(/^#{1,4}\s+(.+)$/gm)) pushUniqueTitle(points, m[1] ?? '')
  return points
}

/** 从整篇讲义抽标题/加粗，供出题时先覆盖重点。 */
export function extractFrontendHandoutKeyPoints(material: string, limit = 40): string[] {
  const s = String(material || '')
  const points: string[] = extractHandoutHeadings(s)
  for (const m of s.matchAll(/<(?:strong|b)>([\s\S]*?)<\/(?:strong|b)>/gi)) pushUniqueTitle(points, m[1] ?? '', 36)
  for (const m of s.matchAll(/\*\*([^*]{2,36})\*\*/g)) pushUniqueTitle(points, m[1] ?? '', 36)
  return points.slice(0, limit)
}

/** 只按讲义自己的标题列范围。顺带出现的词不算考点。 */
export function extractFrontendHandoutQuizFocus(
  material: string,
  total: number,
): { cores: string[]; others: string[]; minPerCore: number; promptBlock: string } {
  void total
  const headings = extractHandoutHeadings(material)
  const lines = headings.slice(0, 24).map((p, i) => `${i + 1}. ${p}`)
  return {
    cores: [],
    others: headings,
    minPerCore: 0,
    promptBlock: lines.length
      ? `【讲义专节】只考这些标题下展开过的内容：\n${lines.join('\n')}`
      : '只考正文展开讲过的内容。',
  }
}

/** 出题只读讲义，必须送全文；禁止抽样/截断后半专节。 */
export function materialForFrontendQuiz(material: string): string {
  return String(material || '')
}

export function polishFrontendQuizJargon(s: string): string {
  return neutralizeMarkdownRangeMarks(
    String(s ?? '')
      .replace(/\bfalsy\b/gi, '假值')
      .replace(/\btruthy\b/gi, '真值'),
  )
}

function wrapPlainJsSnippet(raw: string, asHtml: boolean): string {
  if (asHtml) {
    return `<code>${raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code>`
  }
  return `\`${raw}\``
}

/** 正文里漏标的 JS：错误名、if (v) {} 等做成行内代码；已有围栏/反引号不动。 */
function decoratePlainJsSnippets(text: string): string {
  const asHtml = /<(?:p|div|span|br|li|strong|em)\b/i.test(text)
  const chunks = String(text ?? '').split(/(```[\s\S]*?```|<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>)/gi)
  return chunks
    .map((chunk) => {
      if (/^(```|<pre\b|<code\b)/i.test(chunk)) return chunk
      const bits = chunk.split(/(`[^`]*`)/g)
      return bits
        .map((bit) => {
          if (bit.startsWith('`')) return bit
          return bit
            .replace(
              /\b(ReferenceError|TypeError|SyntaxError|RangeError|URIError|EvalError)\b/g,
              (m) => wrapPlainJsSnippet(m, asHtml),
            )
            .replace(
              /\b((?:else\s+if|if|for|while)\s*\([^)]{0,80}\)\s*(?:\{\s*\})?)/g,
              (m) => wrapPlainJsSnippet(m, asHtml),
            )
            .replace(/\b(typeof\s+[A-Za-z_$][\w$]*)\b/g, (m) => wrapPlainJsSnippet(m, asHtml))
            .replace(/\b(console\.\w+\s*\([^)]{0,100}\))/g, (m) => wrapPlainJsSnippet(m, asHtml))
        })
        .join('')
    })
    .join('')
}

function unwrapQuizOptionToJs(raw: string): string {
  return String(raw ?? '')
    .replace(/```[^\n]*\n?/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim()
}

type QuizHtmlRole = 'stem' | 'option' | 'answer' | 'explanation'

function formatQuizAnswerHtml(text: string): string {
  const unwrapped = unwrapTrivialOptionFence(text)
  const src = unwrapQuizOptionToJs(unwrapped)
  if (src && src.includes('\n') && isJsOnlySnippet(unwrapped) && shouldPromoteJsToBlock(src)) {
    return highlightHandoutCodeHtml(`\`\`\`js\n${repairAndPrettyQuizJs(src)}\n\`\`\``)
  }
  const body = tidyJsFencesInMarkdown(repairSameLineFenceOpeners(normalizeJsMarkdownFences(unwrapped)), {
    prettyQuiz: true,
  })
  return highlightHandoutCodeHtml(markdownToDisplaySafeHtml(body))
}

/** 选项和题干里的标题、列表、比较号不要把题面撑变形。 */
function tameQuizMarkdown(text: string, role: QuizHtmlRole): string {
  const parts = String(text ?? '').split(/(```[\s\S]*?```)/g)
  return parts
    .map((part, index) => {
      if (index % 2 === 1) return part
      let s = part.replace(/</g, '%%LT%%').replace(/>/g, '%%GT%%')
      s = s.replace(/^#{1,6}[ \t]+/gm, '')
      s = s.replace(/^\s*([-*_])\1{2,}\s*$/gm, '')
      if (role === 'option' || role === 'answer') {
        s = s.replace(/^\s*[-*+]\s+/gm, '')
        s = s.replace(/^\s*\d+\s*[.、．]\s+/gm, '')
        s = s.replace(/^\s*>\s?/gm, '')
      }
      return s
    })
    .join('')
}

function restoreQuizHtml(html: string): string {
  return String(html ?? '')
    .replace(/%%LT%%/g, '&lt;')
    .replace(/%%GT%%/g, '&gt;')
    .replace(/\sstyle\s*=\s*(["'])[\s\S]*?\1/gi, '')
}

function collectFenceBodies(text: string): string[] {
  const out: string[] = []
  const re = /```[^\n]*\r?\n([\s\S]*?)```/g
  let m: RegExpExecArray | null
  while ((m = re.exec(String(text ?? '')))) {
    const body = String(m[1] ?? '').trim()
    if (body) out.push(body)
  }
  return out
}

/** 渲染把代码块弄丢时，按原文围栏补回黑底代码。 */
function ensureStemCodeVisible(source: string, html: string): string {
  if (/<pre\b/i.test(html)) return html
  const bodies = collectFenceBodies(source)
  if (!bodies.length) return html
  const blocks = bodies
    .map((body) => highlightHandoutCodeHtml(`\`\`\`js\n${body}\n\`\`\``))
    .filter((block) => /<pre\b/i.test(block))
    .join('')
  return blocks ? `${html}${blocks}` : html
}

/** 测验题干/选项/解析：Markdown + 讲义同款 JS 代码块。 */
export function formatFrontendQuizRichHtml(text: string, role: QuizHtmlRole = 'stem'): string {
  const t = polishFrontendQuizJargon(String(text ?? '').trim())
  if (!t) return ''
  const prepared = tameQuizMarkdown(repairUnmatchedInlineTicks(unwrapProseJsFences(t)), role)
  const finish = (html: string) => {
    const restored = restoreQuizHtml(html)
    if (role === 'option' || role === 'answer') return restored
    return ensureStemCodeVisible(t, restored)
  }
  if (role === 'option' || role === 'answer') return finish(formatQuizAnswerHtml(prepared))
  if (isJsOnlySnippet(prepared) && !jsSourceLooksLikeProse(prepared)) {
    const src = unwrapQuizOptionToJs(prepared)
    if (src) return finish(highlightHandoutCodeHtml(`\`\`\`js\n${repairAndPrettyQuizJs(src)}\n\`\`\``))
  }
  const hasFence = /```/.test(prepared)
  if (!hasFence && (/^</.test(prepared) || /<(p|pre|code|div|br|span)\b/i.test(prepared))) {
    return finish(highlightHandoutCodeHtml(decoratePlainJsSnippets(prepared)))
  }
  let body = tidyJsFencesInMarkdown(repairSameLineFenceOpeners(normalizeJsMarkdownFences(prepared)), {
    prettyQuiz: true,
  })
  if (!/```/.test(body) && !/[\u4e00-\u9fff]/.test(body) && shouldPromoteJsToBlock(body)) {
    body = `\`\`\`js\n${body}\n\`\`\``
  }
  const withCode = decoratePlainJsSnippets(promoteBareJsFences(body))
    .replace(/(?<![`\w])(Number\.(?:MIN|MAX)_(?:SAFE_)?VALUE)(?![`\w])/g, '`$1`')
    .replace(/(?<![`\w])0[xX]\s*[\/／]\s*0[xX](?![`\w])/g, '`0x`/`0X`')
  return finish(highlightHandoutCodeHtml(markdownToDisplaySafeHtml(withCode)))
}

function mergeGlossIntoExplanation(explanation: string, glosses: string[]): string {
  if (!glosses.length) return explanation
  const missing = glosses.filter((g) => {
    const abbr = g.split('：')[0] ?? ''
    return abbr && !explanation.includes(abbr)
  })
  if (!missing.length) return explanation
  const block = `缩写：${missing.join('；')}`
  return explanation ? `${explanation}\n${block}` : block
}

/** 作答过程中只展示缩写；中文全称并入解析。旧题入库后仍按此清洗。 */
export function sanitizeFrontendQuizForDisplay(q: {
  stem: string
  term?: string
  options: string[]
  correctText: string
  explanation: string
}): {
  stem: string
  term: string
  options: string[]
  correctText: string
  explanation: string
} {
  const harvested = collectAndStripGlosses([
    q.stem,
    q.term ?? '',
    q.correctText,
    ...(q.options ?? []),
  ])
  const stemRaw = attachMissingStemCode(harvested.texts[0] ?? '', q.explanation)
  return {
    stem: formatFrontendQuizRichHtml(stemRaw, 'stem'),
    term: harvested.texts[1] ?? '',
    options: (q.options ?? []).map((opt) => formatFrontendQuizRichHtml(stripFrontendQuizHintGloss(opt), 'option')),
    correctText: formatFrontendQuizRichHtml(harvested.texts[2] ?? '', 'answer'),
    explanation: formatFrontendQuizRichHtml(
      stripLeadingAnswerEcho(mergeGlossIntoExplanation(q.explanation, harvested.glosses), harvested.texts[2] ?? ''),
      'explanation',
    ),
  }
}

export function extractFrontendQuizSources(material: string): { id: string; label: string }[] {
  const out: { id: string; label: string }[] = []
  const re = /【讲义ID:([^｜|]+)[｜|]([^】]+)】/g
  let m: RegExpExecArray | null
  while ((m = re.exec(String(material || '')))) {
    const id = (m[1] ?? '').trim()
    const label = (m[2] ?? '').trim()
    if (id && !out.some((x) => x.id === id)) out.push({ id, label })
  }
  return out
}

export function extractFrontendQuizSourceIds(material: string): string[] {
  return extractFrontendQuizSources(material).map((x) => x.id)
}

function parseKind(v: unknown): FrontendQuizKind | null {
  const t = asText(v).toLowerCase()
  if (t === 'choice' || t === '选择' || t === 'mcq') return 'choice'
  if (t === 'judge' || t === '判断' || t === 'tf' || t === 'truefalse') return 'judge'
  if (t === 'short' || t === '简答' || t === '简答题' || t === 'essay') return 'short'
  if (t === 'calc' || t === '计算' || t === '计算题') return 'calc'
  return null
}

function inferQuizKind(o: Record<string, unknown>): FrontendQuizKind | null {
  const ans = asText(o.correct ?? o.answer ?? o.correctText).replace(/\s+/g, '')
  const opts = Array.isArray(o.options) ? o.options : Array.isArray(o.choices) ? o.choices : []
  if (/^(正确|错误|对|错|true|false)$/i.test(ans) && opts.length < 3) return 'judge'
  if (opts.length >= 2) return 'choice'
  if (ans) return 'short'
  return null
}

function compactText(s: string): string {
  return s.replace(/\s+/g, '')
}

const JS_KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'class', 'if', 'else', 'for', 'while', 'do', 'switch', 'case',
  'break', 'continue', 'return', 'try', 'catch', 'finally', 'throw', 'new', 'typeof', 'instanceof',
  'in', 'of', 'void', 'delete', 'async', 'await', 'yield', 'import', 'export', 'default', 'extends',
  'static', 'get', 'set', 'this', 'super', 'with', 'debugger', 'true', 'false', 'null', 'undefined',
])

const JS_BUILTINS = new Set([
  'console', 'Error', 'TypeError', 'ReferenceError', 'SyntaxError', 'RangeError', 'URIError',
  'JSON', 'Math', 'Number', 'String', 'Boolean', 'Array', 'Object', 'Date', 'Promise', 'Symbol',
  'BigInt', 'Map', 'Set', 'WeakMap', 'WeakSet', 'RegExp', 'Proxy', 'Reflect', 'Intl', 'Atomics',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'NaN', 'Infinity', 'eval', 'Function',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'window', 'document', 'globalThis',
  'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'arguments',
])

function decodeQuizHtmlText(raw: string): string {
  return String(raw ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|pre|code|li)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

function extractJsFromQuizStem(stem: string): string {
  const s = normalizeJsMarkdownFences(String(stem ?? ''))
  const chunks: string[] = []
  const takeJsBody = (raw: string) => {
    const body = String(raw ?? '')
    if (jsSourceLooksLikeProse(body)) {
      const onlyJs = extractUnfencedJsLines(body)
      if (onlyJs) chunks.push(onlyJs)
      return
    }
    if (body.trim()) chunks.push(body)
  }
  for (const m of s.matchAll(/```(?:javascript|js|typescript|ts|jsx|tsx)?[ \t]*\r?\n([\s\S]*?)```/gi)) {
    takeJsBody(m[1] ?? '')
  }
  for (const m of s.matchAll(/<pre[^>]*>[\s\S]*?<code[^>]*>([\s\S]*?)<\/code>[\s\S]*?<\/pre>/gi)) {
    takeJsBody(decodeQuizHtmlText(m[1] ?? ''))
  }
  if (!chunks.length) {
    const unfenced = extractUnfencedJsLines(s)
    if (unfenced) chunks.push(unfenced)
  }
  return chunks.join('\n')
}

function stemAsksForCodeSample(stem: string): boolean {
  const t = String(stem ?? '')
  return (
    /阅读.{0,16}代码/.test(t) ||
    /执行.{0,12}代码/.test(t) ||
    /下列代码|下面这段代码|下面的代码|以下代码/.test(t) ||
    /运行.{0,12}代码/.test(t) ||
    /代码.{0,20}(输出|运行结果|打印|返回|的结果)/.test(t) ||
    /最后一行.{0,16}(输出|结果)/.test(t) ||
    /看代码/.test(t)
  )
}

/** 题干里要有能看的程序，不能只留 `[...g()]` 这种调用。 */
function quizStemHasVisibleProgram(stem: string): boolean {
  const js = extractJsFromQuizStem(stem).trim()
  if (!js) return false
  if (/\b(?:function|class|const|let|var|import|export)\b/.test(js)) return true
  if (/console\.\w+\s*\(/.test(js)) return true
  return js.split('\n').filter((line) => line.trim()).length >= 3
}

function attachMissingStemCode(stem: string, explanation: string): string {
  if (!stemAsksForCodeSample(stem)) return stem
  if (quizStemHasVisibleProgram(stem)) return stem
  const fromExp = extractJsFromQuizStem(explanation).trim()
  if (!fromExp || jsSourceLooksLikeProse(fromExp)) return stem
  if (!/\b(?:function|class|const|let|var|yield|console)\b/.test(fromExp) && !fromExp.includes('\n')) return stem
  return `${String(stem).trim()}\n\n\`\`\`js\n${fromExp}\n\`\`\``
}

function stripJsStringsAndComments(js: string): string {
  return js
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*$/gm, ' ')
    .replace(/`(?:\\.|[^`\\])*`/g, ' ')
    .replace(/'(?:\\.|[^'\\])*'/g, ' ')
    .replace(/"(?:\\.|[^"\\])*"/g, ' ')
}

function declaredJsNames(js: string): Set<string> {
  const names = new Set<string>()
  const add = (raw: string) => {
    const n = raw.trim()
    if (n) names.add(n)
  }
  for (const m of js.matchAll(/\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)) add(m[1] ?? '')
  for (const m of js.matchAll(/\bcatch\s*\(\s*([A-Za-z_$][\w$]*)/g)) add(m[1] ?? '')
  for (const m of js.matchAll(/\bfunction(?:\s+[A-Za-z_$][\w$]*)?\s*\(([^)]*)\)/g)) {
    for (const p of String(m[1] ?? '').split(',')) add(p.replace(/=[\s\S]*/, '').trim())
  }
  for (const m of js.matchAll(/\(([^)]*)\)\s*=>/g)) {
    for (const p of String(m[1] ?? '').split(',')) add(p.replace(/=[\s\S]*/, '').trim())
  }
  for (const m of js.matchAll(/(?:^|[^\w$])([A-Za-z_$][\w$]*)\s*=>/g)) add(m[1] ?? '')
  return names
}

function undeclaredJsIdentifiers(js: string): string[] {
  const declared = declaredJsNames(js)
  const body = stripJsStringsAndComments(js)
  const used: string[] = []
  const re = /(^|[^.\w$])([A-Za-z_$][\w$]*)\b/g
  let m: RegExpExecArray | null
  while ((m = re.exec(body))) {
    const name = m[2] ?? ''
    if (!name || JS_KEYWORDS.has(name) || JS_BUILTINS.has(name) || declared.has(name)) continue
    if (!used.includes(name)) used.push(name)
  }
  return used
}

function isRuntimeOutputQuestion(stem: string, js: string): boolean {
  const t = String(stem ?? '')
  if (detectHandoutJsProbe(t, js)) return true
  if (/(运行后|运行结果|控制台输出|输出的是|会输出|打印出|输出什么|最后一行|的值是|等于多少)/.test(t)) {
    return true
  }
  return /console\.log/.test(js) && /输出/.test(t)
}

function looksTruncatedJs(js: string): boolean {
  const t = js.trim()
  if (!t) return false
  if (quizJsLooksIncomplete(t)) return true
  if (/^[sS]\s+(?:var|let|const|function|try|console)\b/.test(t)) return true
  if (/\b(?:co|con|cons|consol|console\.[a-z]{0,2})$/.test(t)) return true
  return false
}

function emptyErrorMessageInJs(js: string): boolean {
  if (!/\.message\b/.test(js)) return false
  const hasText = /new\s+Error\s*\(\s*['"`][^'"`]+['"`]/.test(js)
  if (hasText) return false
  return /new\s+Error\s*(?:\(|;)/.test(js)
}

function isEmptyStringAnswer(ans: string): boolean {
  const t = compactText(ans).replace(/[“”‘’]/g, '"')
  return /^(空字符串|空串|""|''|``)$/.test(t) || t === '""'
}

/** 代码题缺上下文、结果算错、解析承认不严谨 → 整题作废。 */
export function frontendQuizItemUnrigorous(input: {
  stem: string
  correctText: string
  explanation?: string
  options?: string[]
}): boolean {
  const stem = String(input.stem ?? '')
  const correct = String(input.correctText ?? '')
  const explanation = String(input.explanation ?? '')
  if (explanationContradictsCorrect(correct, explanation)) return true
  const js = extractJsFromQuizStem(stem)
  if (/严格来说.{0,24}(错|不对)|选项里没有|如果选项不包含|都是错的|都不对/.test(explanation)) return true
  if (stemAsksForCodeSample(stem) && !quizStemHasVisibleProgram(stem)) return true
  if (!js.trim()) return false
  if (looksTruncatedJs(js)) return true
  if (quizMarkedAnswerContradictsCode({ js, correctText: correct, options: input.options })) return true
  const runtime = isRuntimeOutputQuestion(stem, js)
  if (runtime && emptyErrorMessageInJs(js) && !isEmptyStringAnswer(correct)) return true
  if (runtime) {
    const probe = detectHandoutJsProbe(stem, js)
    if (!probe && !/console\.log/.test(js)) return false
    const run = runHandoutQuizJs(js, probe ?? 'logs')
    if (run.status === 'skip') return false
    if (!handoutJsAnswerMatches(correct, run, input.options)) return true
  }
  return false
}

function negatedSnippets(exp: string): string[] {
  const out: string[] = []
  const re = /(并非|并不是|而不是|并不能理解为)([\u4e00-\u9fffA-Za-z0-9]{2,16})/g
  let m: RegExpExecArray | null
  while ((m = re.exec(exp))) out.push(m[2] ?? '')
  return out.filter(Boolean)
}

function mentionScore(opt: string, exp: string): number {
  const o = compactText(opt)
  if (!o) return 0
  if (negatedSnippets(exp).some((n) => n && (o.includes(n) || n.includes(o)))) return -8
  let score = 0
  if (exp.includes(o)) score += 4
  const chunks = o.match(/[\u4e00-\u9fff]{4,}/g) || []
  for (const c of chunks) {
    if (exp.includes(c)) score += 2
  }
  if (score === 0) {
    const mid = o.match(/[\u4e00-\u9fff]{3,8}/g) || []
    if (mid.some((c) => c.length >= 4 && exp.includes(c))) score += 2
  }
  if (score > 0 && (exp.includes(`是${o}`) || exp.includes(`为${o}`) || exp.includes(`应选${o}`))) {
    score += 3
  }
  return score
}

function parseQuantities(s: string): { num: string; unit: string }[] {
  const out: { num: string; unit: string }[] = []
  const re = /(\d+(?:\.\d+)?)\s*([A-Za-z]{1,5}|[兆亿万千]|位|字节|瓦)/g
  const text = String(s || '')
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    out.push({ num: m[1] ?? '', unit: (m[2] ?? '').trim() })
  }
  return out.filter((x) => x.num && x.unit)
}

function normUnit(u: string): string {
  const x = u.toLowerCase()
  if (x === 'w' || x === '瓦') return 'W'
  if (x === 'kw') return 'kW'
  if (x === 'gb' || x === 'gib') return 'GB'
  if (x === 'mb' || x === 'mib') return 'MB'
  if (x === 'kb' || x === 'kib') return 'KB'
  if (x === 'bit' || x === '位') return 'bit'
  if (x === '字节') return 'B'
  return x
}

function stemAnswerQuantityClash(stem: string, answer: string): boolean {
  const a = parseQuantities(stem)
  const b = parseQuantities(answer)
  for (const x of a) {
    for (const y of b) {
      const ux = normUnit(x.unit)
      const uy = normUnit(y.unit)
      if (x.num === y.num && ux && uy && ux !== uy) return true
    }
  }
  return false
}

function optionIndexByText(options: string[], hint: string): number {
  const raw = String(hint || '').trim()
  const letter = raw.match(/^(?:答案是|答案为|答案|选项|选)?\s*[:：]?\s*([A-Da-d])(?:[\.、．\)]\s*\S.{0,200}|\s*选项)?$/)
  if (letter) {
    const index = letter[1]!.toUpperCase().charCodeAt(0) - 65
    if (index >= 0 && index < options.length) return index
  }
  const stripped = raw.replace(/^[A-Da-d][\.、．\)]\s*/, '')
  const h = compactText(stripped)
  if (!h) return -1
  const exact = options.findIndex((x) => compactText(x.replace(/^[A-Da-d][\.、．\)]\s*/, '')) === h)
  if (exact >= 0) return exact
  if (h.length < 2) return -1
  const contains = options.findIndex((x) => {
    const o = compactText(x.replace(/^[A-Da-d][\.、．\)]\s*/, ''))
    return o.length >= 2 && (o.includes(h) || h.includes(o))
  })
  return contains
}

/** 解析里写「正确答案是 3」时，以这句话为准，避免标答和解析各说各的。 */
function explicitAnswerFromExplanation(explanation: string): string {
  const t = String(explanation || '')
  const quoted = t.match(/正确答案[是为：:\s]*[「『"'“‘]([^」』"'”’]{2,120})/)
  if (quoted?.[1]) return quoted[1].trim()
  const labeled = t.match(/正确答案[是为：:\s]+([^\n。．]{2,80})/)
  if (labeled?.[1]) {
    return labeled[1].replace(/^[「『"'“‘]+|[」』"'”’。．.]+$/g, '').trim()
  }
  const m = t.match(/应选[「『"“'`]*([^」』"”'`\n。．]{1,80})/)
  return (m?.[1] ?? '').replace(/^[：:\s]+/, '').trim()
}

/** 解析与标答打架时，以解析支持的选项为准；对不上则丢掉。 */
function reconcileByExplanation(options: string[], claimed: number, explanation: string): number {
  const exp = compactText(explanation)
  if (!exp) return claimed
  const scores = options.map((opt) => mentionScore(opt, exp))
  const claimedScore = claimed >= 0 && claimed < scores.length ? scores[claimed]! : -99
  let best = 0
  for (let i = 1; i < scores.length; i++) {
    if (scores[i]! > scores[best]!) best = i
  }
  const bestScore = scores[best] ?? 0
  const uniqueBest = bestScore > 0 && scores.filter((s) => s === bestScore).length === 1
  if (claimed >= 0 && claimed < options.length) return claimed
  if (uniqueBest) return best
  return claimed
}

function resolveQuizSourceMeta(
  o: Record<string, unknown>,
  meta: {
    itemId: string
    itemTitle: string
    learningPath?: string[]
    allowedSources?: { id: string; label: string }[]
    allowedSourceIds?: string[]
  },
): { itemId: string; itemTitle: string; learningPath?: string[] } {
  const claimed = asText(o.sourceId ?? o.handoutId)
  const sources = meta.allowedSources?.length
    ? meta.allowedSources
    : (meta.allowedSourceIds ?? []).map((id) => ({ id, label: '' }))
  const hit = sources.find((s) => s.id === claimed)
  if (!hit) {
    return { itemId: meta.itemId, itemTitle: meta.itemTitle, learningPath: meta.learningPath }
  }
  const parts = hit.label.split('/').map((s) => s.trim()).filter(Boolean)
  const title = asText(o.sourceTitle) || parts.pop() || meta.itemTitle
  return {
    itemId: hit.id,
    itemTitle: title,
    learningPath: parts.length ? parts : meta.learningPath,
  }
}

function acceptFrontendQuizQuestion(q: FrontendQuizQuestion): FrontendQuizQuestion | null {
  const stem = attachMissingStemCode(q.stem, q.explanation)
  const next: FrontendQuizQuestion = {
    ...q,
    stem,
    fingerprint: buildFrontendQuizFingerprint({ kind: q.kind, stem, correctText: q.correctText }),
  }
  if (
    frontendQuizItemUnrigorous({
      stem: next.stem,
      correctText: next.correctText,
      explanation: next.explanation,
      options: next.options,
    })
  ) {
    return null
  }
  return next
}

export function parseFrontendQuizAiItem(
  raw: unknown,
  meta: {
    itemId: string
    itemTitle: string
    learningPath?: string[]
    allowedSources?: { id: string; label: string }[]
    allowedSourceIds?: string[]
  },
): FrontendQuizQuestion | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const kind =
    parseKind(o.kind ?? o.type ?? o.questionType) ??
    inferQuizKind(o)
  if (!kind) return null
  const harvested = collectAndStripGlosses([
    polishFrontendQuizJargon(asText(o.stem ?? o.question ?? o.title)),
    polishFrontendQuizJargon(asText(o.term ?? o.point ?? o.考点)),
    polishFrontendQuizJargon(asText(o.correct ?? o.answer ?? o.correctText)),
    ...(Array.isArray(o.options) ? o.options.map((x) => polishFrontendQuizJargon(asText(x))) : []),
    ...(Array.isArray(o.choices) ? o.choices.map((x) => polishFrontendQuizJargon(asText(x))) : []),
    ...(Array.isArray(o.distractors) ? o.distractors.map((x) => polishFrontendQuizJargon(asText(x))) : []),
  ])
  const stem = tidyJsFencesInMarkdown(rewriteHandoutQuizWording(harvested.texts[0] ?? ''), { prettyQuiz: true })
  const termIn = harvested.texts[1] ?? ''
  const correctHintIn = rewriteHandoutQuizWording(harvested.texts[2] ?? '')
  let explanation = rewriteHandoutQuizWording(
    polishFrontendQuizJargon(
      mergeGlossIntoExplanation(asText(o.explanation ?? o.explain ?? o.parse), harvested.glosses),
    ),
  )
  const term = termIn || stem.slice(0, 24)
  if (stem.length < 6) return null
  const source = resolveQuizSourceMeta(o, meta)
  const learningPath = (source.learningPath ?? []).map((s) => String(s).trim()).filter(Boolean)

  if (kind === 'calc' || kind === 'short') {
    let nextKind = kind
    const correctText = correctHintIn
    if (!correctText) return null
    if (
      nextKind === 'calc' &&
      compactText(correctText).length > 48 &&
      /[\u4e00-\u9fff]{12,}/.test(correctText)
    ) {
      nextKind = 'short'
    }
    return acceptFrontendQuizQuestion({
      fingerprint: buildFrontendQuizFingerprint({ kind: nextKind, stem, correctText }),
      kind: nextKind,
      term,
      stem,
      options: [],
      correctIndex: 0,
      correctText,
      explanation,
      itemId: source.itemId,
      itemTitle: source.itemTitle,
      learningPath,
    })
  }

  const distractorsRaw = Array.isArray(o.distractors)
    ? o.distractors
        .map((x) => rewriteHandoutQuizWording(stripFrontendQuizHintGloss(asText(x))))
        .filter(Boolean)
    : []
  const optsRaw = o.options ?? o.choices
  let options = Array.isArray(optsRaw)
    ? optsRaw
        .map((x) => rewriteHandoutQuizWording(stripFrontendQuizHintGloss(asText(x))))
        .filter(Boolean)
    : []
  const correctHint = correctHintIn

  if (kind === 'judge') {
    if (options.length < 2) options = ['正确', '错误']
    options = options.slice(0, 2)
  } else {
    if (correctHint && distractorsRaw.length >= 3 && options.length < 4) {
      options = [correctHint, ...distractorsRaw].filter(Boolean)
    }
    const uniq: string[] = []
    for (const x of options) {
      if (!uniq.some((u) => compactText(u) === compactText(x))) uniq.push(x)
    }
    const peeled = peelExplanationFromOptions(
      uniq.slice(0, 4).map((opt) => opt.replace(/^[A-Da-d][\.、．\)]\s*/, '').trim() || opt),
      explanation,
    )
    options = peeled.options
    explanation = peeled.explanation
    if (options.length < 2) return null
  }

  let correctIndex = optionIndexByText(options, correctHint)
  if (correctIndex < 0 && kind === 'judge') {
    if (/^(正确|对|true|t|√|是)$/i.test(correctHint)) correctIndex = options.findIndex((x) => /正确|对/.test(x))
    if (/^(错误|错|false|f|×|否)$/i.test(correctHint)) correctIndex = options.findIndex((x) => /错误|错/.test(x))
  }
  const explHint = explicitAnswerFromExplanation(explanation)
  if (explHint && correctIndex < 0) {
    const explIdx = optionIndexByText(options, explHint)
    if (explIdx >= 0) correctIndex = explIdx
  }
  if (correctIndex < 0) correctIndex = reconcileByExplanation(options, correctIndex, explanation)
  if (correctIndex < 0 || correctIndex >= options.length) return null
  if (kind === 'choice' && (options.length !== 4 || handoutChoiceLengthBiasFailure(options, correctIndex))) {
    return null
  }

  const correctText = options[correctIndex] ?? ''
  if (!correctText) return null

  return acceptFrontendQuizQuestion({
    fingerprint: buildFrontendQuizFingerprint({ kind, stem, correctText }),
    kind,
    term,
    stem,
    options,
    correctIndex,
    correctText,
    explanation,
    itemId: source.itemId,
    itemTitle: source.itemTitle,
    learningPath,
  })
}

export function normalizeCalcAnswer(s: string): string {
  return String(s ?? '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, '')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, '')
    .replace(/[。．.、,，;；:：]/g, '')
    .replace(/[（）()【】\[\]]/g, '')
    .replace(/[`'"“”‘’]/g, '')
    .toLowerCase()
}

function extractCalcCores(correct: string): string[] {
  const raw = String(correct ?? '').trim()
  const compact = normalizeCalcAnswer(raw)
  const out = new Set<string>()
  if (compact) out.add(compact)
  const labeled = compact.replace(/^(正确答案是|答案是|结果是|结果为|等于)/, '')
  if (labeled && labeled !== compact) out.add(labeled)
  for (const m of raw.match(/[`'"“”]([^`'"“”]+)[`'"“”]/g) ?? []) {
    const n = normalizeCalcAnswer(m)
    if (n.length >= 2) out.add(n)
  }
  for (const m of raw.match(/[A-Za-z0-9_]+(?:--[A-Za-z0-9_]+)+/g) ?? []) {
    out.add(m.toLowerCase())
  }
  for (const m of raw.match(/[+-]?\d+(?:\.\d+)?/g) ?? []) {
    const n = normalizeCalcAnswer(m)
    if (n.length >= 1) out.add(n)
  }
  for (const m of raw.match(/[01]{4,}/g) ?? []) out.add(m)
  for (const m of raw.match(/[0-9a-fA-F]+[hH]/g) ?? []) out.add(m.toLowerCase())
  return [...out]
}

/** 计算题：用户输入里包含标准结果即可，允许前后多写说明。 */
export function calcAnswerMatches(user: string, correct: string): boolean {
  const u = normalizeCalcAnswer(user)
  const c = normalizeCalcAnswer(correct)
  if (!u || !c) return false
  if (u === c) return true
  if (u.includes(c)) return true
  return extractCalcCores(correct).some((core) => {
    if (!core) return false
    if (core.length >= 2) return u.includes(core)
    return u === core
  })
}
