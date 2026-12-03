import { Document, Packer, Paragraph, type FileChild, type ParagraphChild } from 'docx'
import { highlightHandoutCodeHtml } from '@/utils/markdown/highlightHandoutCode'
import { saveExportedFile } from '@/utils/markdown/handoutExport'
import { markdownToDisplaySafeHtml } from '@/utils/markdown/markdownToHtml'
import { htmlToDocxBlocks, textRun } from '@/utils/personal-bank/personalBankDocxHtml'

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

function quizRichHtml(raw: string): string {
  const text = String(raw ?? '').replace(/\r\n/g, '\n').trim()
  if (!text) return ''
  const looksHtml = /<(p|pre|div|ul|ol|table|h[1-6])\b/i.test(text) && /<\/(p|pre|div|ul|ol|table|h[1-6])>/i.test(text)
  if (looksHtml) return highlightHandoutCodeHtml(text)
  return highlightHandoutCodeHtml(markdownToDisplaySafeHtml(text))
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

function labelRun(text: string, color = '0F172A'): ParagraphChild {
  return textRun(text, { bold: true, font: FONT, size: 22, color })
}

async function pushRich(
  children: FileChild[],
  raw: string,
  options: { prefix?: ParagraphChild[]; indent?: number; fallback?: string; note?: boolean },
) {
  const html = quizRichHtml(raw) || (options.fallback ? `<p>${options.fallback}</p>` : '')
  if (!html) return
  const blocks = await htmlToDocxBlocks(html, {
    prefix: options.prefix,
    indent: options.indent,
    handout: true,
    note: options.note,
  })
  children.push(...blocks)
}

async function pushQuestion(children: FileChild[], index: number, record: QuizBookDocxRecord) {
  children.push(
    new Paragraph({
      spacing: { before: 200, after: 0, line: 40, lineRule: 'exact' },
      children: [textRun('', { size: 2 })],
    }),
  )
  await pushRich(children, record.stem, {
    prefix: [labelRun(`${index}. `)],
    fallback: '（无题干）',
  })
  const options = (record.options || []).map((item) => String(item ?? '').trim()).filter(Boolean)
  for (let optionIndex = 0; optionIndex < options.length; optionIndex += 1) {
    const letter = LETTERS[optionIndex] ?? String(optionIndex + 1)
    await pushRich(children, stripLeadingLetter(options[optionIndex] ?? ''), {
      prefix: [labelRun(`${letter}. `, '1D4ED8')],
      indent: 360,
      fallback: ' ',
    })
  }
  children.push(
    new Paragraph({
      spacing: { before: 80, after: 0, line: 40, lineRule: 'exact' },
      children: [textRun('', { size: 2 })],
    }),
  )
  await pushRich(children, record.explanation, {
    prefix: [labelRun('解析：', '9A3412')],
    indent: 120,
    note: true,
    fallback: '（暂无）',
  })
}

async function buildChildren(roots: QuizBookDocxNode[]): Promise<FileChild[]> {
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
      for (let index = 0; index < direct.length; index += 1) {
        await pushQuestion(children, index + 1, direct[index]!)
      }
    }
    for (const group of groups) {
      children.push(
        new Paragraph({
          spacing: { before: 280, after: 80, line: 360 },
          children: [textRun(group.name || '未命名', { bold: true, font: FONT, size: 30, color: '1E3A8A' })],
        }),
      )
      for (let index = 0; index < group.records.length; index += 1) {
        await pushQuestion(children, index + 1, group.records[index]!)
      }
    }
  }
  return children
}

export async function quizBookDocxBlob(title: string, roots: QuizBookDocxNode[]): Promise<Blob> {
  const children = await buildChildren(roots)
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
