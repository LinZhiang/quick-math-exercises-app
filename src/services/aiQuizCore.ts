/**
 * AI 对话与出题共用底层。
 * 页面请继续从 `@/services/deepseek` 引入；不要直接依赖本文件里的未导出细节。
 */
import { normalizeQuizAvoidText } from '@/utils/quiz/handoutJsQuizRuntime'
import { quizNearKey, splitHandoutQuizAvoid } from '@/utils/quiz/handoutQuizDiversity'
import {
  CHINESE_MCQ_CORRECTNESS_RULES,
  handoutCorrectLengthRank,
  handoutLengthRankHint,
  handoutLengthRankSaturated,
} from '@/utils/chinese/chineseMcqAiFields'
import { hasStoredDeepSeekApiKey } from '@/utils/app/deepseekApiKeyStore'
import {
  isWenguApiReadyForCurrentUser,
  isWenguLoggedIn,
  WENGU_LOGIN_REQUIRED_HINT,
  wenguAuthTick,
} from '@/utils/computer/wenguAuthStore'
import { WENGU_MEMBER_CUSTOM_API_HINT } from '@/utils/computer/wenguApiOrigin'
import { aiChatCompletion, type AiMessage } from '@/services/ai'
import { getAiProvider, type AiProvider } from '@/utils/app/aiProviderStore'
import { parseAiJsonArrayLenient, parseAiJsonObjectLenient, stripAiJsonFence } from '@/utils/app/aiJsonParse'
import { parsePlainHandoutQuiz } from '@/utils/quiz/plainHandoutQuiz'

/** 是否可使用 AI（已登录走服务端代理；成员须自备 API；开发环境可回退本机 Key） */
export function isAiChatConfigured(): boolean {
  void wenguAuthTick.value
  if (isWenguLoggedIn()) return isWenguApiReadyForCurrentUser()
  if (import.meta.env.DEV) {
    if (hasStoredDeepSeekApiKey()) return true
    if (Boolean(import.meta.env.VITE_DEEPSEEK_API_KEY?.trim())) return true
  }
  return false
}

export const DEEPSEEK_NOT_CONFIGURED_HINT = WENGU_LOGIN_REQUIRED_HINT

/** 成员未配置自定义 API 时的提示（供 UI 区分） */
export { WENGU_MEMBER_CUSTOM_API_HINT }

export type DeepSeekChatTurn = {
  role: 'user' | 'assistant'
  content: string
}

type HandoutQuizKindCounts = { choice: number; judge: number; calc: number; short: number }

function totalHandoutQuizCounts(c: HandoutQuizKindCounts) {
  return c.choice + c.judge + c.calc + c.short
}

function takeUpToCounts<T extends { kind: string }>(
  items: T[],
  counts: HandoutQuizKindCounts,
): T[] {
  const got = { choice: 0, judge: 0, calc: 0, short: 0 }
  const out: T[] = []
  for (const q of items) {
    if (q.kind !== 'choice' && q.kind !== 'judge' && q.kind !== 'calc' && q.kind !== 'short') continue
    if (got[q.kind] >= counts[q.kind]) continue
    got[q.kind] += 1
    out.push(q)
  }
  return out
}

function choiceLengthRankAllowed(
  have: { kind: string; options: string[]; correctIndex: number }[],
  q: { kind: string; options: string[]; correctIndex: number },
  choiceTarget: number,
): boolean {
  if (q.kind !== 'choice' || q.options.length !== 4) return true
  const ranks = have
    .filter((item) => item.kind === 'choice' && item.options.length === 4)
    .map((item) => handoutCorrectLengthRank(item.options, item.correctIndex))
  return !handoutLengthRankSaturated(ranks, handoutCorrectLengthRank(q.options, q.correctIndex), choiceTarget)
}

const HANDOUT_QUIZ_TIMEOUT_MS = 360_000

/** 讲义出题只留正文。整段 HTML、样式和内嵌图会把请求撑爆，代理还没转到模型连接就断了。 */
function compactHandoutForQuiz(raw: string): string {
  return String(raw || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s]+/gi, '')
    .replace(/!\[[^\]]*]\([^)]*\)/g, '')
    .replace(/<img\b[^>]*>/gi, '')
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_all, level: string, inner: string) => {
      const text = inner.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
      return text ? `\n${'#'.repeat(Number(level))} ${text}\n` : '\n'
    })
    .replace(/<\/(p|div|li|tr|section|pre|blockquote|h[1-6])>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function handoutQuizMaxTokens(need: number) {
  return Math.min(8192, 1800 + need * 420)
}

function handoutQuizDraftsFromReply(raw: string): unknown[] {
  const plain = parsePlainHandoutQuiz(raw)
  const json = parseAiJsonArrayLenient(stripAiJsonFence(raw))
  const jsonLooksLikeQuiz = json.some(
    (item) => item && typeof item === 'object' && ('stem' in item || 'question' in item || 'options' in item),
  )
  if (plain.length) return plain
  if (jsonLooksLikeQuiz) return json
  return json
}

function handoutQuizCountLine(total: number, counts: HandoutQuizKindCounts) {
  return `请出 ${total} 道题，数量：选择题 ${counts.choice}，判断题 ${counts.judge}（二选一：正确/错误），计算题 ${counts.calc}，简答题 ${counts.short}。`
}

function localHandoutOutline(material: string): string[] {
  const s = String(material || '')
  const points: string[] = []
  const push = (raw: string) => {
    const x = raw.replace(/<[^>]+>/g, ' ').replace(/[#*`]/g, '').replace(/\s+/g, ' ').trim()
    if (x.length < 2 || x.length > 48) return
    if (/^(概述|简介|引言|小结|总结|目录|前言|说明|注意|备注|示例|例子|练习|导读)$/.test(x)) return
    if (points.some((p) => p === x || p.includes(x) || x.includes(p))) return
    points.push(x)
  }
  for (const m of s.matchAll(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/gi)) push(m[1] || '')
  for (const m of s.matchAll(/^#{1,4}\s+(.+)$/gm)) push(m[1] || '')
  return points.slice(0, 40)
}

/** 先在本地把专节列成出题方向，再一次出题。不再单独请求模型划范围，也不再按范围把题丢掉。 */
function handoutQuizDirectionBlock(material: string, usedPoints: string[]): string {
  const outline = localHandoutOutline(material)
  const lines = [
    outline.length
      ? `【出题方向】先按这些专节分工，每题换一个知识点，后半部分也要覆盖：\n${outline.map((point, index) => `${index + 1}. ${point}`).join('\n')}`
      : '【出题方向】按正文顺序，把讲义里讲过的知识点分开考，每题一个点。',
    usedPoints.length ? `上一轮已经考过这些点，本轮请换别的：${usedPoints.join('、')}。` : '',
  ]
  return lines.filter(Boolean).join('\n')
}

const HANDOUT_QUIZ_ASK_STYLE =
  '做题的人看不到讲义。题干、选项、解析都要像普通考试题，直接考查知识点本身，把概念、对象和要问的事写全。例如「CPU 的主要功能是什么」「下列关于数据总线的说法，正确的是」。禁止出现：根据讲义、依据讲义、按照讲义、结合讲义、讲义内容、讲义中、讲义里、本讲义、材料中、上文、下文、文中、本文、根据上述、根据所学。不要写「根据讲义内容，下列说法正确的是」。解析直接说明这个知识点为什么对，不要写「讲义指出」「根据讲义可知」。'
const HANDOUT_QUIZ_SPEED_HINT =
  '每题解析要写得详细、好懂：先用一句白话说出结论，再说明正确项为什么对，并点出其余选项分别错在哪里；必要时加一个很小的例子。不要只写「因为定义如此」。整份试卷一次写完，按普通试卷排：1. 题干，然后 A. B. C. D. 各占一行，每行只写选项本身。接着单独一行【答案】，再单独一行「解析：」。解析不要写进 A/B/C/D，也不要接在最后一个选项后面。'
const HANDOUT_QUIZ_CONSISTENCY_HINT =
  '标答和解析必须同一结论：解析写「正确答案是X」则 correct 必须是 X，禁止解析否定标答。判断题不要把「继承后直接拥有全部属性/方法」这类过绝对句子标成正确。代码块必须完整可运行：调用要写出括号和参数，禁止只写 history.pushState、location.href 这种残缺 API 名。题干说「执行下列代码」却没有完整语句的，这题作废重出。JS 按教程体例：一条语句一行，写完再换行；禁止把赋值拆成 href 一行、= 一行，也禁止把多条语句挤成一行。'
const HANDOUT_QUIZ_DISTRACTOR_HINT = [
  '【干扰项·系统会拒收】选择题必须正好 4 个选项。四个选项可以长短不一，但整套题里正确项是最短、偏短、偏长、最长的次数要接近，不要集中在最长，也不要集中在最短。',
  '单题里正确项不要比另外三项都长出或短出大约 8 个字以上。错项要半对：只改一个关键条件，或前半句对、后半句偷换对象。代码题的错项用同等信息量的误算（少算一步、类型转换走错、下标取错）。',
  '禁止正确项标点更多，禁止只有正确项带逗号、顿号或例子。禁止用「全部/绝对/一定不」堆一眼假的短项。不要写 HTML 标签，不要用 # 标题、- 列表、--- 分隔线。解析要点出每个错项错在哪一个条件。',
].join('')

function countsByKind<T extends { kind: string }>(items: T[]): HandoutQuizKindCounts {
  const got: HandoutQuizKindCounts = { choice: 0, judge: 0, calc: 0, short: 0 }
  for (const item of items) {
    if (item.kind === 'choice' || item.kind === 'judge' || item.kind === 'calc' || item.kind === 'short') {
      got[item.kind] += 1
    }
  }
  return got
}

function remainingHandoutCounts(target: HandoutQuizKindCounts, have: HandoutQuizKindCounts): HandoutQuizKindCounts {
  return {
    choice: Math.max(0, target.choice - have.choice),
    judge: Math.max(0, target.judge - have.judge),
    calc: Math.max(0, target.calc - have.calc),
    short: Math.max(0, target.short - have.short),
  }
}

/** 讲义已经在本地读完。不合格的选择题会丢掉，缺了再补一轮。 */
async function collectHandoutQuizRounds<T extends { kind: string }>(input: {
  total: number
  counts: HandoutQuizKindCounts
  onProgress?: (message: string) => void
  ask: (batch: HandoutQuizKindCounts, splitHint: string, have: T[]) => Promise<T[]>
  absorb: (have: T[], extra: T[]) => T[]
}): Promise<T[]> {
  input.onProgress?.(`讲义已读完，正在出 ${input.total} 道题…`)
  let have: T[] = []
  let hint = '每题换一个专节或易混点，禁止同一问法只改几个字。'
  for (let round = 0; round < 2; round += 1) {
    const need = round === 0 ? input.counts : remainingHandoutCounts(input.counts, countsByKind(have))
    if (totalHandoutQuizCounts(need) <= 0) break
    if (round > 0) {
      input.onProgress?.('有题目和代码的真实结果不一致，或选项不合格，正在补出…')
      hint = '补出被丢掉的题。代码题先按真实运行核对：const 再赋值会抛 TypeError，不能把这种代码标成「赋值成功」。import { 名称 } from "模块" 写在一行。正确项落在最短、偏短、偏长、最长的次数要接近，不要再集中写成同一档。不要再出已经出现过的题干。'
    }
    const items = await input.ask(need, hint, have)
    have = takeUpToCounts(input.absorb(have, items), input.counts)
  }
  if (!have.length) throw new Error('这次没有整理出可用的题目，请再生成一次')
  return have
}

async function mapPool<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length)
  let cursor = 0
  const workers = Math.min(Math.max(1, limit), items.length)
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (cursor < items.length) {
        const i = cursor
        cursor += 1
        out[i] = await fn(items[i], i)
      }
    }),
  )
  return out
}

type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string }

/** 内部转发至 aiChatCompletion；可单次覆盖 provider（如一般增长强制豆包） */
export async function deepseekChatCompletion(
  messages: ChatMessage[],
  options?: {
    temperature?: number
    maxTokens?: number
    provider?: AiProvider
    timeoutMs?: number
    disableThinking?: boolean
    awaitFullReply?: boolean
  },
): Promise<string> {
  return aiChatCompletion(messages as AiMessage[], {
    provider: options?.provider ?? getAiProvider(),
    capability: 'text',
    temperature: options?.temperature,
    maxTokens: options?.maxTokens,
    timeoutMs: options?.timeoutMs,
    disableThinking: options?.disableThinking,
    awaitFullReply: options?.awaitFullReply,
  })
}

export async function deepseekChatRaw(
  user: string,
  options?: {
    system?: string
    temperature?: number
    maxTokens?: number
    provider?: AiProvider
    timeoutMs?: number
    disableThinking?: boolean
    awaitFullReply?: boolean
  },
): Promise<string> {
  return deepseekChatCompletion(
    [
      {
        role: 'system',
        content:
          options?.system ??
          '你是专业、严谨的学习助手，只输出用户要求的格式，使用简体中文。',
      },
      { role: 'user', content: user },
    ],
    options,
  )
}

const CONVERSATION_FOLLOWUP_NOTE =
  '学员可能继续追问。请结合上文题目与讲解作答，使用简体中文，可直接输出 Markdown。'

/** 单轮问答 */
export async function requestAssistantMarkdown(input: {
  system: string
  userMessage: string
  temperature?: number
}): Promise<string> {
  const userMessage = input.userMessage.trim()
  if (!userMessage) throw new Error('请输入提问内容')
  return deepseekChatRaw(userMessage, {
    system: input.system,
    temperature: input.temperature ?? 0.4,
    maxTokens: 2048,
  })
}

export async function requestComputerHandoutQuiz(input: {
  title: string
  material: string
  itemId: string
  counts: { choice: number; judge: number; calc: number; short: number }
  learningPath?: string[]
  avoidStems?: string[]
  provider?: AiProvider
  onProgress?: (message: string) => void
}): Promise<import('@/utils/computer/computerHandoutQuiz').ComputerQuizQuestion[]> {
  const { parseComputerQuizAiItem, totalComputerQuizCount, extractComputerQuizSources, materialForComputerQuiz, computerQuizTooSimilar } = await import('@/utils/computer/computerHandoutQuiz')
  const total = totalComputerQuizCount(input.counts)
  if (total <= 0) throw new Error('请至少设置 1 道题')
  const avoidAll = (input.avoidStems ?? []).filter(Boolean)
  const { points: usedPoints, stems: avoidStems } = splitHandoutQuizAvoid(avoidAll)
  const handoutText = compactHandoutForQuiz(materialForComputerQuiz(input.material))
  const direction = handoutQuizDirectionBlock(handoutText, usedPoints)
  const roundPoints = [...usedPoints]
  const avoidHint = avoidStems.length
    ? `下面这些题干也不要改写后再出：\n- ${avoidStems.join('\n- ')}`
    : '本轮每题必须覆盖不同考点，禁止连续出几乎同一题。'
  const allowedSources = extractComputerQuizSources(input.material)
  const allowedSourceIds = allowedSources.map((x) => x.id)
  const system = [
    '你是计算机基础知识命题老师。先把讲义读完，再按里面的知识点出普通考试题，用简体中文。',
    '整篇回复结束后再交卷。可以输出 JSON 数组，也可以按普通试卷写：每题以「1. 」开头，选择题写 A. B. C. D.，接着单独一行【答案】和解析。',
    HANDOUT_QUIZ_ASK_STYLE,
    HANDOUT_QUIZ_SPEED_HINT,
    HANDOUT_QUIZ_CONSISTENCY_HINT,
    '按给出的专节方向出题，每题换一个知识点。内容以讲义为准。',
    '解析必须与 correct 一致。英文缩写在题干和选项里只写缩写；全称放 explanation。',
    '数值范围写成 1-12 或 1～12。题干和选项里不要夹带解析。',
  ].join('\n')
  const user = [
    `讲义标题：${input.title}`,
    direction,
    '讲义正文：',
    handoutText,
    '',
    handoutQuizCountLine(total, input.counts),
    '字段：kind(choice|judge|calc|short), term(考点短名), stem, options(选择题必须 4 项), distractors(可选，3 个干扰项), correct, explanation。',
    allowedSourceIds.length
      ? '范围测验时每题必须带 sourceId，等于该题所考那篇【讲义ID:xxx｜标题】里的 xxx。每题只考这一篇自己的允许考查点。'
      : '',
    '【计算题 calc】correct 只写最终结果短串。【简答题 short】correct 写参考要点。',
    HANDOUT_QUIZ_DISTRACTOR_HINT,
    '选择题 correct 必须是 options 里某一项的原文；判断题 correct 写「正确」或「错误」。',
    '【选题】每题对应一个还没考过的知识点，并覆盖不同专节。已考考点一个都不要再碰。同一 term、同一问法在本轮只能出现一次。',
    '【答案】写 A/B/C/D，或直接写正确选项的原文。判断题写「正确」或「错误」。',
    avoidHint,
    '把全部题目一次写完。JSON 数组或普通试卷都可以。',
  ].filter(Boolean).join('\n')
  const collect = (parsed: unknown[]) => {
    const out: import('@/utils/computer/computerHandoutQuiz').ComputerQuizQuestion[] = []
    const seen = new Set<string>()
    for (const item of parsed) {
      const q = parseComputerQuizAiItem(item, {
        itemId: input.itemId,
        itemTitle: input.title,
        learningPath: input.learningPath,
        allowedSources,
        allowedSourceIds,
      })
      if (!q || seen.has(q.fingerprint) || seen.has(normalizeQuizAvoidText(q.stem))) continue
      const termKey = `term:${q.kind}:${String(q.term || '').replace(/\s+/g, '')}`
      const askKey = `ask:${q.kind}:${String(q.stem || '').replace(/```[\s\S]*?```/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, '').slice(0, 36)}`
      const stemKey = `stem:${q.kind}:${String(q.stem || '').replace(/```[\s\S]*?```/g, '').replace(/\s+/g, '').slice(0, 48)}`
      if (computerQuizTooSimilar(q, seen)) continue
      if (q.term && seen.has(termKey)) continue
      seen.add(q.fingerprint)
      const stemNorm = normalizeQuizAvoidText(q.stem)
      if (stemNorm) seen.add(stemNorm)
      if (q.term) {
        seen.add(termKey)
        roundPoints.push(q.term)
      }
      if (askKey) seen.add(askKey)
      if (stemKey) seen.add(stemKey)
      seen.add(quizNearKey(q.stem))
      out.push(q)
    }
    return out
  }
  return collectHandoutQuizRounds({
    total,
    counts: input.counts,
    onProgress: input.onProgress,
    ask: async (batch, splitHint, have) => {
      const need = totalHandoutQuizCounts(batch)
      const raw = await deepseekChatRaw(
        `${user.replace(handoutQuizCountLine(total, input.counts), handoutQuizCountLine(need, batch))}${
          roundPoints.length ? `\n本轮这些考点已经占用，不要再出：${roundPoints.join('、')}` : ''
        }${splitHint ? `\n${splitHint}` : ''}${
          handoutLengthRankHint(have, input.counts.choice)
            ? `\n${handoutLengthRankHint(have, input.counts.choice)}`
            : ''
        }`,
        {
          system,
          temperature: have.length ? 0.62 : 0.52,
          maxTokens: handoutQuizMaxTokens(need),
          provider: input.provider,
          timeoutMs: HANDOUT_QUIZ_TIMEOUT_MS,
          disableThinking: true,
          awaitFullReply: true,
        },
      )
      input.onProgress?.('正在整理题目…')
      return collect(handoutQuizDraftsFromReply(raw))
    },
    absorb: (have, extra) => {
      const seen = new Set<string>()
      for (const q of have) {
        seen.add(q.fingerprint)
        seen.add(normalizeQuizAvoidText(q.stem))
        seen.add(quizNearKey(q.stem))
        if (q.term) seen.add(`term:${q.kind}:${String(q.term || '').replace(/\s+/g, '')}`)
      }
      const next = [...have]
      for (const q of extra) {
        if (seen.has(q.fingerprint) || seen.has(normalizeQuizAvoidText(q.stem))) continue
        if (!choiceLengthRankAllowed(next, q, input.counts.choice)) continue
        seen.add(q.fingerprint)
        seen.add(quizNearKey(q.stem))
        if (q.term) seen.add(`term:${q.kind}:${String(q.term || '').replace(/\s+/g, '')}`)
        next.push(q)
      }
      return next
    },
  })
}

export async function requestFrontendHandoutQuiz(input: {
  title: string
  material: string
  itemId: string
  counts: { choice: number; judge: number; calc: number; short: number }
  learningPath?: string[]
  avoidStems?: string[]
  provider?: AiProvider
  onProgress?: (message: string) => void
}): Promise<import('@/utils/frontend/frontendHandoutQuiz').FrontendQuizQuestion[]> {
  const {
    parseFrontendQuizAiItem,
    totalFrontendQuizCount,
    extractFrontendQuizSources,
    frontendHandoutLooksLikeProgramming,
    materialForFrontendQuiz,
    frontendQuizDedupeKey,
    frontendQuizTooSimilar,
    frontendQuizAvoidTokens,
  } = await import('@/utils/frontend/frontendHandoutQuiz')
  const total = totalFrontendQuizCount(input.counts)
  if (total <= 0) throw new Error('请至少设置 1 道题')
  const material = compactHandoutForQuiz(materialForFrontendQuiz(input.material))
  const avoidAll = (input.avoidStems ?? []).filter(Boolean)
  const { points: usedPoints, stems: avoidStems } = splitHandoutQuizAvoid(avoidAll)
  const direction = handoutQuizDirectionBlock(material, usedPoints)
  const roundPoints = [...usedPoints]
  const avoidHint = avoidStems.length
    ? ['下面这些题干和代码骨架不要改写后再出：', ...avoidStems.map((s) => `- ${s}`)].join('\n')
    : '本轮每题必须换一个还没考过的知识点。'
  const allowedSources = extractFrontendQuizSources(input.material)
  const allowedSourceIds = allowedSources.map((x) => x.id)
  const codingHeavy = frontendHandoutLooksLikeProgramming(input.material)
  const system = [
    '你是前端命题老师。先把讲义读完，再按里面的知识点出普通考试题，用简体中文。',
    '整篇回复结束后再交卷。可以输出 JSON 数组，也可以按普通试卷写：每题以「1. 」开头，选择题写 A. B. C. D.，接着单独一行【答案】和解析。',
    HANDOUT_QUIZ_ASK_STYLE,
    HANDOUT_QUIZ_SPEED_HINT,
    HANDOUT_QUIZ_CONSISTENCY_HINT,
    '按给出的专节方向出题，每题换一个知识点。内容以讲义为准。',
    '禁止 falsy/truthy，写成假值/真值或具体值。完整代码用 ```js 代码块；短关键字用行内反引号。',
    '问运行结果或「下列说法正确」时，先在心里把代码跑一遍再标答案。const/let 声明的变量不能再整体赋值，会抛 TypeError；不能把这种代码标成赋值成功。stem 里的 ```js 必须带上函数定义和要执行的语句。',
    '代码要好读：一条语句一行，import { 名称 } from "模块" 保持在完整的一行或「} from」同一行，对象花括号里不要空行。解析用中文，不要把整段解析放进代码块。',
  ].join('\n')
  const user = [
    `讲义标题：${input.title}`,
    direction,
    '讲义正文：',
    material,
    '',
    handoutQuizCountLine(total, input.counts),
    '字段：kind(choice|judge|calc|short), term(考点短名), stem, options(选择题必须 4 项), distractors(可选，3 个干扰项), correct, explanation。',
    allowedSourceIds.length
      ? '范围测验时每题必须带 sourceId，等于该题所考那篇【讲义ID:xxx｜标题】里的 xxx。每题只考这一篇自己的允许考查点。'
      : '',
    '选择题 correct 必须是 options 里某一项的原文；判断题 correct 写「正确」或「错误」。计算题 correct 只写结果短串。',
    HANDOUT_QUIZ_DISTRACTOR_HINT,
    '【选题】每题对应一个还没考过的知识点，并覆盖不同专节。已考考点一个都不要再碰。每个考点只出一题。',
    codingHeavy
      ? [
          '【编程题】大约三分之一到一半即可，先保证定义/易混题。',
          '完整程序用换行的 ```js 代码块。history.pushState / replaceState 必须写成 history.pushState(state, title, url) 这种完整调用，禁止只写方法名。',
          'exec/match 失败返回 null；对 null 取 [0] 是 TypeError。new Error() 无参时 message 是空字符串。',
        ].join('\n')
      : '本讲义若几乎没有代码、主要是概念定义，则以概念题为主，不要硬凑程序题。',
    '【答案】写 A/B/C/D，或直接写正确选项的原文。判断题写「正确」或「错误」。',
    avoidHint,
    '把全部题目一次写完。JSON 数组或普通试卷都可以。',
  ].filter(Boolean).join('\n')
  const collect = (
    parsed: unknown[],
    seen: Set<string>,
  ): import('@/utils/frontend/frontendHandoutQuiz').FrontendQuizQuestion[] => {
    const rawOut: import('@/utils/frontend/frontendHandoutQuiz').FrontendQuizQuestion[] = []
    for (const item of parsed) {
      const q = parseFrontendQuizAiItem(item, {
        itemId: input.itemId,
        itemTitle: input.title,
        learningPath: input.learningPath,
        allowedSources,
        allowedSourceIds,
      })
      if (!q) continue
      const key = frontendQuizDedupeKey(q)
      const termKey = `term:${q.kind}:${String(q.term || '').replace(/\s+/g, '')}`
      if (seen.has(key) || seen.has(q.fingerprint) || seen.has(termKey) || frontendQuizTooSimilar(q, seen)) continue
      seen.add(key)
      seen.add(q.fingerprint)
      if (q.term) {
        seen.add(termKey)
        roundPoints.push(q.term)
      }
      for (const t of frontendQuizAvoidTokens(q)) seen.add(t)
      seen.add(quizNearKey(q.stem))
      rawOut.push(q)
    }
    return rawOut
  }
  return collectHandoutQuizRounds({
    total,
    counts: input.counts,
    onProgress: input.onProgress,
    ask: async (batch, splitHint, have) => {
      const need = totalHandoutQuizCounts(batch)
      const extraAvoid = have.flatMap((q) => frontendQuizAvoidTokens(q)).slice(-12)
      const roundHint = [
        avoidHint,
        roundPoints.length ? `本轮这些考点已经占用，不要再出：${roundPoints.join('、')}` : '',
        extraAvoid.length ? `已出过的题干不要改写后再出：\n- ${extraAvoid.join('\n- ')}` : '',
        handoutLengthRankHint(have, input.counts.choice),
      ]
        .filter(Boolean)
        .join('\n')
      const roundUser = `${user
        .replace(handoutQuizCountLine(total, input.counts), handoutQuizCountLine(need, batch))
        .replace(avoidHint, roundHint)}${splitHint ? `\n${splitHint}` : ''}`
      const raw = await deepseekChatRaw(roundUser, {
        system,
        temperature: extraAvoid.length ? 0.62 : 0.52,
        maxTokens: handoutQuizMaxTokens(need),
        provider: input.provider,
        timeoutMs: HANDOUT_QUIZ_TIMEOUT_MS,
        disableThinking: true,
        awaitFullReply: true,
      })
      const seenRound = new Set<string>()
      input.onProgress?.('正在整理题目…')
      return collect(handoutQuizDraftsFromReply(raw), seenRound)
    },
    absorb: (have, extra) => {
      const seen = new Set<string>()
      for (const q of have) {
        seen.add(frontendQuizDedupeKey(q))
        seen.add(q.fingerprint)
        if (q.term) seen.add(`term:${q.kind}:${String(q.term || '').replace(/\s+/g, '')}`)
        for (const t of frontendQuizAvoidTokens(q)) seen.add(t)
        seen.add(quizNearKey(q.stem))
      }
      const next = [...have]
      for (const q of extra) {
        const key = frontendQuizDedupeKey(q)
        const termKey = `term:${q.kind}:${String(q.term || '').replace(/\s+/g, '')}`
        if (seen.has(key) || seen.has(q.fingerprint)) continue
        if (!choiceLengthRankAllowed(next, q, input.counts.choice)) continue
        seen.add(key)
        seen.add(q.fingerprint)
        if (q.term) seen.add(termKey)
        for (const t of frontendQuizAvoidTokens(q)) seen.add(t)
        seen.add(quizNearKey(q.stem))
        next.push(q)
      }
      return next
    },
  })
}

export async function requestComputerQuizVariant(input: {
  original: import('@/utils/computer/computerHandoutQuiz').ComputerQuizQuestion
  provider?: AiProvider
}): Promise<import('@/utils/computer/computerHandoutQuiz').ComputerQuizQuestion | null> {
  const { parseComputerQuizAiItem } = await import('@/utils/computer/computerHandoutQuiz')
  const original = input.original
  const system = [
    '你是计算机基础知识命题老师，专门根据原题生成变式题。',
    '只输出合法 JSON 对象，不要 markdown 围栏，不要其它说明。',
    HANDOUT_QUIZ_ASK_STYLE,
    '考查同一知识点，换提问角度或选项表述，不要几乎照抄原题。',
    HANDOUT_QUIZ_DISTRACTOR_HINT,
    '选择题 correct 必须是 options 里某一项的原文；判断题 correct 写「正确」或「错误」。',
    '计算题 correct 只写最终结果短串；简答题 correct 写参考要点。',
  ].join('\n')
  const user = [
    '请根据下列原题生成 1 道变式题。',
    '字段：kind(choice|judge|calc|short), term, stem, options, correct, explanation。',
    `题型必须仍是 ${original.kind}。`,
    `【原题】\n${JSON.stringify({
      kind: original.kind,
      term: original.term,
      stem: original.stem,
      options: original.options,
      correct: original.correctText,
      explanation: original.explanation,
    })}`,
    '仅返回一个 JSON 对象。',
  ].join('\n')
  const raw = await deepseekChatRaw(user, {
    system,
    temperature: 0.55,
    maxTokens: 1200,
    provider: input.provider,
  })
  let parsed: unknown = parseAiJsonObjectLenient(raw)
  if (Array.isArray(parsed)) parsed = parsed[0]
  const q = parseComputerQuizAiItem(parsed, {
    itemId: original.itemId,
    itemTitle: original.itemTitle,
    learningPath: original.learningPath,
  })
  if (!q || q.kind !== original.kind) return null
  return {
    ...q,
    fingerprint: original.fingerprint,
    itemId: original.itemId,
    itemTitle: original.itemTitle,
    learningPath: original.learningPath,
  }
}

export async function requestFrontendQuizVariant(input: {
  original: import('@/utils/frontend/frontendHandoutQuiz').FrontendQuizQuestion
  provider?: AiProvider
}): Promise<import('@/utils/frontend/frontendHandoutQuiz').FrontendQuizQuestion | null> {
  const { parseFrontendQuizAiItem } = await import('@/utils/frontend/frontendHandoutQuiz')
  const original = input.original
  const system = [
    '你是前端（JavaScript / ES6）命题老师，专门根据原题生成变式题。',
    '只输出合法 JSON 对象，不要 markdown 围栏，不要其它说明。',
    HANDOUT_QUIZ_ASK_STYLE,
    '考查同一知识点，换提问角度或选项表述，不要几乎照抄原题，也不要写出与原题结论矛盾的新说法。',
    '若原题是代码题，变式必须改写代码（换数/换变量/换运算符），并自行算对结果。禁止只改字符串却仍问同一 exec 下标。',
    '代码必须完整可运行：用到的变量都要在片段里出现；问输出时 correct 必须是真实运行结果。',
    'exec/match 失败返回 null；对 null 取 [0] 是 TypeError，不能答成去掉分隔符后的假匹配。',
    'new Error() 无参时 message 是空字符串，不要把 Error / undefined 当答案。',
    '禁止使用 falsy、truthy，改写为假值/真值或具体值。',
    '数值范围不要用 ~~1-12~~；对象字面量属性逗号后换行；计算题 correct 只写核心结果、不要加引号。',
    '选择题 correct 必须是 options 里某一项的原文；判断题 correct 写「正确」或「错误」。',
    HANDOUT_QUIZ_DISTRACTOR_HINT,
    '有代码时用 Markdown ```js 代码块；代码必须写在 stem 里，禁止只写「阅读下面代码」不给片段。解析用中文，不要把整段解析放进代码块；短答案不要用代码块包整项。',
    '计算题 correct 只写最终结果短串；简答题 correct 写参考要点。',
  ].join('\n')
  const user = [
    '请根据下列原题生成 1 道变式题。',
    '字段：kind(choice|judge|calc|short), term, stem, options, correct, explanation。',
    `题型必须仍是 ${original.kind}。`,
    `【原题】\n${JSON.stringify({
      kind: original.kind,
      term: original.term,
      stem: original.stem,
      options: original.options,
      correct: original.correctText,
      explanation: original.explanation,
    })}`,
    '仅返回一个 JSON 对象。',
  ].join('\n')
  const raw = await deepseekChatRaw(user, {
    system,
    temperature: 0.55,
    maxTokens: 1200,
    provider: input.provider,
  })
  let parsed: unknown = parseAiJsonObjectLenient(raw)
  if (Array.isArray(parsed)) parsed = parsed[0]
  const q = parseFrontendQuizAiItem(parsed, {
    itemId: original.itemId,
    itemTitle: original.itemTitle,
    learningPath: original.learningPath,
  })
  if (!q || q.kind !== original.kind) return null
  return {
    ...q,
    fingerprint: original.fingerprint,
    itemId: original.itemId,
    itemTitle: original.itemTitle,
    learningPath: original.learningPath,
  }
}

export async function requestComputerQuizVariants(input: {
  originals: import('@/utils/computer/computerHandoutQuiz').ComputerQuizQuestion[]
  provider?: AiProvider
  onProgress?: (done: number, total: number) => void
}): Promise<import('@/utils/computer/computerHandoutQuiz').ComputerQuizQuestion[]> {
  let done = 0
  const total = input.originals.length
  return mapPool(input.originals, 4, async (original) => {
    try {
      const variant = await requestComputerQuizVariant({ original, provider: input.provider })
      return variant ?? original
    } catch {
      return original
    } finally {
      done += 1
      input.onProgress?.(done, total)
    }
  })
}

export async function requestFrontendQuizVariants(input: {
  originals: import('@/utils/frontend/frontendHandoutQuiz').FrontendQuizQuestion[]
  provider?: AiProvider
  onProgress?: (done: number, total: number) => void
}): Promise<import('@/utils/frontend/frontendHandoutQuiz').FrontendQuizQuestion[]> {
  let done = 0
  const total = input.originals.length
  return mapPool(input.originals, 4, async (original) => {
    try {
      const variant = await requestFrontendQuizVariant({ original, provider: input.provider })
      return variant ?? original
    } catch {
      return original
    } finally {
      done += 1
      input.onProgress?.(done, total)
    }
  })
}

/** 关键题变式：根据原题 JSON 生成一道新四选一（仅返回 JSON 对象） */
export async function requestChinesePracticeVariantJson(input: {
  sourceTitle: string
  schemaHint: string
  originalQuestionJson: string
}): Promise<unknown> {
  const system = [
    `你是公考/事业编「${input.sourceTitle}」命题专家，专门根据错题本原题生成**变式题**。`,
    '只输出合法 JSON 对象，不要 markdown 代码围栏，不要其它说明。',
    '',
    CHINESE_MCQ_CORRECTNESS_RULES,
  ].join('\n')
  const user = [
    '请依据下列【原题】生成 1 道四选一变式题。',
    '变式要求：',
    '1. 可换提问方式（换题干/换角度），但仍考查同一知识要点或材料理解能力；',
    '2. 可继续以原正确选项为答案，也可在保证科学性的前提下，改为考查原干扰项中某一知识点（此时新 correct 必须对应该新问法的真正正确答案）；',
    '3. 选项可改写，干扰仍要有迷惑性；不要几乎原样照抄；',
    '4. 阅读类须保留或微调 passage，不得丢掉材料胡编；选项字数/标点必须齐整，禁止正确项独最长或独含逗号顿号。',
    '',
    '【硬性质量·违反则整题作废】',
    '5. questionType 必须与题干/选项形态一致：',
    '   - word-to-meaning（选释义）：展示目标词，选项必须是四条释义（不是词语本身）；禁止填空题干 + 词语选项却标成选释义；',
    '   - meaning-to-word（选词语）：题干不得出现正确答案/term；选项为词语；correct 必须等于 term；',
    '6. 错别字题（typo）四个选项必须是四个不同词语，严禁同一成语的规范写法与错写同列（如禁止「变本加利」与「变本加厉」同时出现）；',
    '   「没有错别字的是」：correct=term；三个干扰项分别为另外三个不同词语的形近/音近错写（不得是 term 的错写）；',
    '   「有错别字的是」：correct=term 的错写且 ≠ term；三个干扰项为另外三个正确词语；选项中不得出现 term；解析可写规范写法，但规范写法不得进选项；',
    '   严禁把规范写法标成「有错别字」的答案；',
    '7. 题干只允许唯一最优答案；禁止两个近义项都合理（如步履维艰/举步维艰同列且题干无法区分）；解析不得写「也是…之意/两者均可」。',
    '8. 任何字段不得提前泄露答案（题干、term 展示字段与选项形态错配即泄题）。',
    '',
    `【输出字段】\n${input.schemaHint}`,
    '',
    `【原题】\n${input.originalQuestionJson}`,
    '',
    '仅返回一个 JSON 对象。',
    '',
    CHINESE_MCQ_CORRECTNESS_RULES,
  ].join('\n')
  const raw = await deepseekChatRaw(user, {
    system,
    temperature: 0.55,
    maxTokens: 2000,
  })
  return parseAiJsonObjectLenient(raw)
}

/** 多轮追问 */
export async function deepseekChatConversation(input: {
  system: string
  history: DeepSeekChatTurn[]
  userMessage: string
  temperature?: number
}): Promise<string> {
  const userMessage = input.userMessage.trim()
  if (!userMessage) throw new Error('请输入追问内容')
  if (!input.history.length) throw new Error('对话尚未开始')
  const messages: ChatMessage[] = [
    { role: 'system', content: `${input.system.trim()}\n\n${CONVERSATION_FOLLOWUP_NOTE}` },
    ...input.history.map((t) => ({ role: t.role, content: t.content })),
    { role: 'user', content: userMessage },
  ]
  return deepseekChatCompletion(messages, {
    temperature: input.temperature ?? 0.4,
    maxTokens: 2048,
  })
}


/** 近期已练词语，生成新题时避开 */
export function normalizeAvoidTerm(term: string): string {
  return term.trim().replace(/\s+/g, '')
}

export function buildAvoidTermsHint(label: string, terms: string[]): string {
  const unique = [...new Set(terms.map(normalizeAvoidTerm).filter(Boolean))]
  if (!unique.length) return ''
  return `\n【禁止重复】以下${label}近期已练过，本批**一律不得**再出（含近义换题干）：${unique.join('、')}`
}

