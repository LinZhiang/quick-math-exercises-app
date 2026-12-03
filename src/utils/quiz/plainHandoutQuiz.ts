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
  for (const line of lines) {
    const heading = line.trim()
    if (/^[一二三四五六七八九十]+、/.test(heading)) {
      flush()
      kind = sectionKind(heading) ?? kind
      continue
    }
    if (isQuestionStart(line)) {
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
  const m = body.match(/(?:【\s*答案\s*】|答案)\s*[:：]?\s*([^\n]+)/)
  if (!m || m.index == null) return { answer: '', rest: body }
  const answer = clean(m[1] || '')
  const rest = `${body.slice(0, m.index)}\n${body.slice(m.index + m[0].length)}`
  return { answer, rest }
}

function takeExplanation(body: string): { explanation: string; rest: string } {
  const m = body.match(/(?:【\s*解析\s*】|解析)\s*[:：]\s*([\s\S]*)$/)
  if (!m || m.index == null) return { explanation: '', rest: body }
  return { explanation: clean(m[1] || ''), rest: body.slice(0, m.index) }
}

function takeOptions(body: string): { options: string[]; stem: string } {
  const lines = body.split('\n')
  const options: string[] = []
  const stemLines: string[] = []
  let inOption = false
  for (const line of lines) {
    const hit = line.match(/^\s*([A-Da-d])[\.、．\)]\s*(.*)$/)
    if (hit) {
      inOption = true
      options.push(clean(hit[2] || ''))
      continue
    }
    if (inOption && options.length && line.trim() && !isQuestionStart(line)) {
      options[options.length - 1] = clean(`${options[options.length - 1]} ${line}`)
      continue
    }
    if (!inOption) stemLines.push(line)
  }
  return { options: options.filter(Boolean), stem: stemLines.join('\n').trim() }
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
  const { options, stem: stemRaw } = takeOptions(explained.rest)
  const { term, stem } = termAndStem(stemRaw)
  if (stem.length < 6 || !answered.answer) return null
  const judged = judgeAnswer(answered.answer)
  if ((section === 'judge' || judged) && options.length < 2 && judged) {
    return { kind: 'judge', term: term || stem.slice(0, 18), stem, options: [], correct: judged, explanation: explained.explanation }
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
    explanation: explained.explanation,
  }
}

export function parsePlainHandoutQuiz(text: string): PlainHandoutQuizDraft[] {
  return splitQuestionBlocks(text)
    .map((block) => parseBlock(block.body, block.kind))
    .filter((item): item is PlainHandoutQuizDraft => Boolean(item))
}
