/** 豆包常按普通试卷回题：1. 题干、A–D、【答案】、解析。JSON 失败时用这个把整段回复拆成题目。 */

export type PlainHandoutQuizDraft = {
  kind: 'choice' | 'judge'
  term: string
  stem: string
  options: string[]
  correct: string
  explanation: string
}

function clean(s: string): string {
  return String(s || '').replace(/\s+/g, ' ').trim()
}

function tidyBlock(s: string): string {
  return String(s || '')
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function isFenceLine(line: string): boolean {
  return /^```/.test(line.trim())
}

function appendKeptLine(base: string, line: string): string {
  if (!base) return line.replace(/\s+$/, '')
  return `${base}\n${line.replace(/\s+$/, '')}`
}

function sectionKind(line: string): 'choice' | 'judge' | null {
  if (/判断/.test(line)) return 'judge'
  if (/选择/.test(line)) return 'choice'
  return null
}

function isQuestionStart(line: string): boolean {
  return /^\s*\d+\s*[\.、．]\s*\S/.test(line)
}

function splitQuestionBlocks(text: string): { kind: 'choice' | 'judge'; body: string }[] {
  const lines = String(text || '').replace(/\r/g, '').split('\n')
  const out: { kind: 'choice' | 'judge'; body: string }[] = []
  let kind: 'choice' | 'judge' = 'choice'
  let buf: string[] = []
  const flush = () => {
    const body = buf.join('\n').trim()
    if (body) out.push({ kind, body })
    buf = []
  }
  let inFence = false
  for (const line of lines) {
    if (isFenceLine(line)) {
      inFence = !inFence
      if (buf.length) buf.push(line)
      continue
    }
    const heading = line.trim()
    if (!inFence && /^[一二三四五六七八九十]+、/.test(heading)) {
      flush()
      kind = sectionKind(heading) ?? kind
      continue
    }
    if (!inFence && isQuestionStart(line)) {
      flush()
      buf = [line]
      continue
    }
    if (buf.length) buf.push(line)
  }
  flush()
  return out
}

function takeAnswer(body: string): { answer: string; rest: string } {
  const m = body.match(/(?:^|\n)\s*(?:【\s*答案\s*】|答案)\s*[:：]?\s*([^\n]+)/)
  if (!m || m.index == null) return { answer: '', rest: body }
  const answer = clean(m[1] || '')
  const rest = `${body.slice(0, m.index)}\n${body.slice(m.index + m[0].length)}`
  return { answer, rest }
}

function explanationCut(body: string): { index: number; length: number } | null {
  const patterns = [
    /(?:^|\n)\s*【\s*解析\s*】\s*[:：]?\s*/,
    /(?:^|\n)\s*解析\s*[:：]\s*/,
    /(?:^|\n)\s*解析\s*(?=\n|$)/,
  ]
  let best: { index: number; length: number } | null = null
  for (const re of patterns) {
    const m = body.match(re)
    if (!m || m.index == null) continue
    if (!best || m.index < best.index) best = { index: m.index, length: m[0].length }
  }
  return best
}

function takeExplanation(body: string): { explanation: string; rest: string } {
  const cut = explanationCut(body)
  if (!cut) return { explanation: '', rest: body }
  return {
    explanation: tidyBlock(body.slice(cut.index + cut.length)),
    rest: body.slice(0, cut.index),
  }
}

function isExplanationLine(line: string): boolean {
  return /^\s*(?:【\s*解析\s*】|解析(?:\s*[:：]|(?=\s*$)))/.test(line)
}

/** 选项里如果粘了「解析：……」，把后半段拆回解析。 */
export function detachQuizExplanation(option: string): { option: string; explanation: string } {
  const raw = String(option || '').trim()
  if (!raw) return { option: '', explanation: '' }
  const inline = raw.match(/【\s*解析\s*】\s*[:：]?\s*|解析\s*[:：]\s*/)
  if (!inline || inline.index == null || inline.index <= 0) return { option: raw, explanation: '' }
  const head = raw.slice(0, inline.index).trim()
  const tail = raw.slice(inline.index + inline[0].length).trim()
  if (!head || !tail) return { option: raw, explanation: '' }
  return { option: head, explanation: tail }
}

export function peelExplanationFromOptions(
  options: string[],
  explanation: string,
): { options: string[]; explanation: string } {
  const kept: string[] = []
  const extra: string[] = []
  for (const item of options) {
    const parts = detachQuizExplanation(item)
    const text = parts.option.trim()
    if (/^(?:【\s*解析\s*】|解析)\s*[:：]?/.test(text) && text.length > 12) {
      extra.push(text.replace(/^(?:【\s*解析\s*】|解析)\s*[:：]?\s*/, '').trim())
      if (parts.explanation) extra.push(parts.explanation)
      continue
    }
    if (parts.explanation) extra.push(parts.explanation)
    if (text) kept.push(text)
  }
  let next = explanation.trim()
  for (const piece of extra) {
    if (!piece) continue
    if (next.includes(piece.slice(0, Math.min(20, piece.length)))) continue
    next = next ? `${next}\n${piece}` : piece
  }
  return { options: kept.slice(0, 4), explanation: next }
}

function takeOptions(body: string): { options: string[]; stem: string; explanation: string } {
  const lines = body.split('\n')
  const options: string[] = []
  const stemLines: string[] = []
  const explanationLines: string[] = []
  let inOption = false
  let inExplanation = false
  let inFence = false
  for (const line of lines) {
    if (isFenceLine(line)) {
      inFence = !inFence
      if (inExplanation) explanationLines.push(line)
      else if (inOption && options.length) options[options.length - 1] = appendKeptLine(options[options.length - 1] ?? '', line)
      else stemLines.push(line)
      continue
    }
    if (inFence) {
      if (inExplanation) explanationLines.push(line)
      else if (inOption && options.length) options[options.length - 1] = appendKeptLine(options[options.length - 1] ?? '', line)
      else stemLines.push(line)
      continue
    }
    if (isExplanationLine(line)) {
      inOption = false
      inExplanation = true
      const rest = line.replace(/^\s*(?:【\s*解析\s*】|解析)\s*[:：]?\s*/, '').trim()
      if (rest) explanationLines.push(rest)
      continue
    }
    if (inExplanation) {
      if (line.trim()) explanationLines.push(line.trim())
      continue
    }
    const hit = line.match(/^\s*([A-Da-d])[\.、．\)]\s*(.*)$/)
    if (hit && options.length < 4) {
      inOption = true
      options.push((hit[2] || '').trim())
      continue
    }
    if (hit && options.length >= 4) {
      inOption = false
      inExplanation = true
      explanationLines.push(clean(`${hit[1]}. ${hit[2] || ''}`))
      continue
    }
    const prose = line.trim()
    if (
      inOption &&
      options.length >= 4 &&
      /^(因为|所以|因此|综上|本题|正确项|正确选项|正确答案|[A-Da-d]项|[A-Da-d]选项)/.test(prose)
    ) {
      inOption = false
      inExplanation = true
      explanationLines.push(prose)
      continue
    }
    if (inOption && options.length && prose && !isQuestionStart(line)) {
      const prev = options[options.length - 1] ?? ''
      options[options.length - 1] = prev.includes('\n') || /^```/.test(prev) ? appendKeptLine(prev, line) : clean(`${prev} ${line}`)
      continue
    }
    if (!inOption) stemLines.push(line)
  }
  const peeled = peelExplanationFromOptions(options.filter(Boolean), explanationLines.join('\n'))
  return { options: peeled.options, stem: stemLines.join('\n').trim(), explanation: peeled.explanation }
}

function judgeAnswer(answer: string): '正确' | '错误' | null {
  const t = answer.replace(/\s+/g, '')
  if (/^(正确|对|是|√|true)$/i.test(t)) return '正确'
  if (/^(错误|错|否|×|false)$/i.test(t)) return '错误'
  return null
}

function choiceAnswer(answer: string, options: string[]): string {
  const letter = answer.replace(/\s+/g, '').match(/[A-Da-d]/)?.[0]?.toUpperCase()
  if (letter) {
    const index = letter.charCodeAt(0) - 65
    if (options[index]) return options[index]
  }
  const compact = answer.replace(/\s+/g, '')
  return options.find((opt) => opt.replace(/\s+/g, '') === compact) || ''
}

function termAndStem(rawStem: string): { term: string; stem: string } {
  const lines = rawStem.split('\n').map((line) => line.trim()).filter(Boolean)
  if (!lines.length) return { term: '', stem: '' }
  const first = lines[0].replace(/^\s*\d+\s*[\.、．]\s*/, '').trim()
  const term = first.replace(/（[^）]{0,12}）/g, '').replace(/\([^)]{0,12}\)/g, '').trim()
  const rest = lines.slice(1).join('\n').trim()
  const firstIsTitle = term.length >= 2 && term.length <= 24 && !/[？?]$/.test(first) && !/^下列/.test(first)
  if (firstIsTitle && rest) return { term, stem: rest }
  const stem = [first, rest].filter(Boolean).join('\n')
  return { term: term.slice(0, 24), stem }
}

function parseBlock(body: string, section: 'choice' | 'judge'): PlainHandoutQuizDraft | null {
  const answered = takeAnswer(body)
  const explained = takeExplanation(answered.rest)
  const picked = takeOptions(explained.rest)
  const options = picked.options
  const stemRaw = picked.stem
  const explanation = [explained.explanation, picked.explanation].filter(Boolean).join('\n')
  const { term, stem } = termAndStem(stemRaw)
  if (stem.length < 6 || !answered.answer) return null
  const judged = judgeAnswer(answered.answer)
  if ((section === 'judge' || judged) && options.length < 2 && judged) {
    return { kind: 'judge', term: term || stem.slice(0, 18), stem, options: [], correct: judged, explanation }
  }
  if (options.length < 2) return null
  const correct = choiceAnswer(answered.answer, options)
  if (!correct) return null
  return {
    kind: 'choice',
    term: term || stem.slice(0, 18),
    stem,
    options: options.slice(0, 4),
    correct,
    explanation,
  }
}

export function parsePlainHandoutQuiz(text: string): PlainHandoutQuizDraft[] {
  return splitQuestionBlocks(text)
    .map((block) => parseBlock(block.body, block.kind))
    .filter((item): item is PlainHandoutQuizDraft => Boolean(item))
}
