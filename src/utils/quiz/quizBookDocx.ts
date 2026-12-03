import { Document, Packer, Paragraph, type FileChild } from 'docx'
import { saveExportedFile } from '@/utils/markdown/handoutExport'
import { textRun } from '@/utils/personal-bank/personalBankDocxHtml'

const FONT = 'Microsoft YaHei'
const LETTERS = 'ABCDEFGH'

export type QuizBookDocxRecord = {
  fingerprint?: string
  kind: string
  stem: string
  options: string[]
  explanation: string
}

export type QuizBookDocxNode = {
  name: string
  ownRecords: QuizBookDocxRecord[]
  children: QuizBookDocxNode[]
}

function safeFileName(title: string): string {
  const name = String(title || '题目整理').replace(/[\\/:*?"<>|]+/g, '_').trim() || '题目整理'
  return name.slice(0, 80)
}

function plainLines(raw: string): string[] {
  let text = String(raw ?? '').replace(/\r\n/g, '\n')
  text = text.replace(/<br\s*\/?>/gi, '\n')
  text = text.replace(/<\/(p|div|li|h[1-6]|pre|tr|blockquote)>/gi, '\n')
  text = text.replace(/<[^>]+>/g, '')
  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
  text = text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1')
  const out: string[] = []
  for (const line of text.split('\n')) {
    const cleaned = line.replace(/[ \t]+$/g, '').replace(/^[ \t]*#{1,6}\s+/, '')
    if (!cleaned.trim()) continue
    if (cleaned.trim() === '```' || /^```[\w-]*$/.test(cleaned.trim())) continue
    out.push(cleaned)
  }
  return out
}

function stripLeadingLetter(text: string): string {
  return text.replace(/^\s*[A-Ha-h][.、．:：)\]]\s*/, '')
}

function collectRecords(node: QuizBookDocxNode): QuizBookDocxRecord[] {
  const seen = new Set<string>()
  const out: QuizBookDocxRecord[] = []
  const walk = (current: QuizBookDocxNode) => {
    for (const row of current.ownRecords) {
      const key = row.fingerprint || `${row.stem}\n${row.explanation}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(row)
    }
    for (const child of current.children) walk(child)
  }
  walk(node)
  return out
}

function pushLines(
  children: FileChild[],
  lines: string[],
  options: { before?: number; indent?: number; prefix?: string; boldPrefix?: boolean },
) {
  const body = lines.length ? lines : ['']
  body.forEach((line, index) => {
    const runs = []
    if (index === 0 && options.prefix) {
      runs.push(textRun(options.prefix, { bold: options.boldPrefix !== false, font: FONT, size: 22 }))
    }
    runs.push(textRun(line, { font: FONT, size: 22 }))
    children.push(
      new Paragraph({
        spacing: { before: index === 0 ? (options.before ?? 0) : 0, after: 40, line: 360 },
        indent: options.indent ? { left: options.indent } : undefined,
        children: runs,
      }),
    )
  })
}

function pushQuestion(children: FileChild[], index: number, record: QuizBookDocxRecord) {
  const stem = plainLines(record.stem)
  const head = stem[0] || '（无题干）'
  children.push(
    new Paragraph({
      spacing: { before: 220, after: 60, line: 360 },
      children: [textRun(`${index}. ${head}`, { bold: true, font: FONT, size: 22 })],
    }),
  )
  if (stem.length > 1) {
    pushLines(children, stem.slice(1), { indent: 280, before: 0 })
  }
  const options = (record.options || []).map((item) => String(item ?? '').trim()).filter(Boolean)
  if (options.length) {
    options.forEach((option, optionIndex) => {
      const letter = LETTERS[optionIndex] ?? String(optionIndex + 1)
      const lines = plainLines(stripLeadingLetter(option))
      pushLines(children, lines.length ? lines : [option], {
        before: 20,
        indent: 360,
        prefix: `${letter}. `,
      })
    })
  }
  const explanation = plainLines(record.explanation)
  pushLines(children, explanation.length ? explanation : ['（暂无）'], {
    before: 80,
    indent: 280,
    prefix: '解析：',
  })
}

function buildChildren(roots: QuizBookDocxNode[]): FileChild[] {
  const children: FileChild[] = []
  let started = false
  for (const root of roots) {
    const direct = collectRecords({ name: root.name, ownRecords: root.ownRecords, children: [] })
    const groups = root.children
      .map((child) => ({ name: child.name, records: collectRecords(child) }))
      .filter((group) => group.records.length)
    if (!direct.length && !groups.length) continue
    children.push(
      new Paragraph({
        pageBreakBefore: started,
        spacing: { before: 0, after: 200, line: 360 },
        children: [textRun(root.name || '未命名', { bold: true, font: FONT, size: 40, color: '0F172A' })],
      }),
    )
    started = true
    if (direct.length) {
      direct.forEach((record, index) => pushQuestion(children, index + 1, record))
    }
    for (const group of groups) {
      children.push(
        new Paragraph({
          spacing: { before: 280, after: 80, line: 360 },
          children: [textRun(group.name || '未命名', { bold: true, font: FONT, size: 30, color: '1E3A8A' })],
        }),
      )
      group.records.forEach((record, index) => pushQuestion(children, index + 1, record))
    }
  }
  return children
}

export async function quizBookDocxBlob(title: string, roots: QuizBookDocxNode[]): Promise<Blob> {
  const children = buildChildren(roots)
  if (!children.length) throw new Error('没有可下载的题目')
  const doc = new Document({
    title: title || '题目整理',
    creator: '学习App',
    styles: {
      default: {
        document: {
          run: { font: FONT, size: 22, color: '334155' },
          paragraph: { spacing: { after: 0, before: 0, line: 360, lineRule: 'auto' } },
        },
      },
    },
    sections: [
      {
        properties: {
          page: {
            size: { width: '210mm', height: '297mm' },
            margin: { top: '16mm', right: '16mm', bottom: '16mm', left: '16mm' },
          },
        },
        children,
      },
    ],
  })
  return Packer.toBlob(doc)
}

export async function exportQuizBookDocx(title: string, roots: QuizBookDocxNode[]): Promise<void> {
  const blob = await quizBookDocxBlob(title, roots)
  await saveExportedFile(blob, `${safeFileName(title)}.docx`)
}
