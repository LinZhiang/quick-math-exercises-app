/**
 * 通用 AI Chat Completions（OpenAI 兼容）
 * 手动选择 provider：doubao | deepseek（默认 deepseek）
 * capability：text | vision（vision 仅 doubao）
 */
import {
  getAiProvider,
  providerSupportsVision,
  type AiCapability,
  type AiProvider,
  AI_VISION_UNSUPPORTED_HINT,
} from '@/utils/app/aiProviderStore'
import {
  getWenguAuthToken,
  hydrateWenguAuthStore,
  isWenguApiReadyForCurrentUser,
  WENGU_ACCOUNT_DISABLED_HINT,
  WENGU_LOGIN_REQUIRED_HINT,
} from '@/utils/computer/wenguAuthStore'
import { WENGU_MEMBER_CUSTOM_API_HINT } from '@/utils/computer/wenguApiOrigin'
import { wenguApiFetch } from '@/utils/computer/wenguApiFetch'
import { resolveDeepSeekApiKey } from '@/utils/app/deepseekApiKeyStore'

export type { AiCapability, AiProvider }
export {
  getAiProvider,
  setAiProvider,
  getAiProviderLabel,
  getAiProviderShortName,
  aiRequestProgressText,
  providerSupportsVision,
  assertVisionAllowed,
  AI_VISION_UNSUPPORTED_HINT,
  aiProviderTick,
} from '@/utils/app/aiProviderStore'

const WENGU_AI_SOURCE = 'quick-math-exercises-app'
const DEEPSEEK_DIRECT_API = 'https://api.deepseek.com/chat/completions'
const DEEPSEEK_DEFAULT_MODEL = 'deepseek-v4-flash'

export type AiTextPart = { type: 'text'; text: string }
export type AiImageUrlPart = {
  type: 'image_url'
  image_url: { url: string; detail?: 'auto' | 'low' | 'high' }
}
export type AiContentPart = AiTextPart | AiImageUrlPart

export type AiMessage = {
  role: 'system' | 'user' | 'assistant'
  content: string | AiContentPart[]
}

export type AiChatCompletionOptions = {
  /** 默认取本地手动选择；也可单次覆盖 */
  provider?: AiProvider
  /** 默认 text；vision 仅 doubao */
  capability?: AiCapability
  temperature?: number
  maxTokens?: number
  /** 覆盖本次等待时间。讲义出题回复较长，需要比普通对话更久。 */
  timeoutMs?: number
  /** 豆包出题关掉深度思考，避免想太久把这条连接拖断。 */
  disableThinking?: boolean
  /**
   * 等服务端把模型回复收齐再一次性返回。
   * 出题用这个：不跟目录刷新、页面隐藏共用中断，也不在浏览器里挂一条容易被掐断的长流。
   */
  awaitFullReply?: boolean
  /** 透传上游；true 时请用 aiChatCompletionStream */
  stream?: boolean
  /** 可选覆盖模型（deepseek 有效；doubao 由服务端 DOUBAO_MODEL_ID 决定） */
  model?: string
  signal?: AbortSignal
}

export class AiUpstreamError extends Error {
  readonly status: number
  readonly code: string
  readonly provider: AiProvider
  readonly type: string

  constructor(input: {
    message: string
    status: number
    code: string
    provider: AiProvider
    type?: string
  }) {
    super(input.message)
    this.name = 'AiUpstreamError'
    this.status = input.status
    this.code = input.code
    this.provider = input.provider
    this.type = input.type ?? 'upstream_error'
  }
}

/** 去掉 image_url，仅保留文本（DeepSeek 上游不接受多模态） */
export function stripVisionFromMessages(messages: AiMessage[]): AiMessage[] {
  return messages.map((m) => {
    if (typeof m.content === 'string') return m
    const texts = m.content
      .filter((p): p is AiTextPart => p.type === 'text')
      .map((p) => p.text)
      .filter(Boolean)
    const joined = texts.join('\n').trim()
    return { ...m, content: joined || '（已移除图片内容）' }
  })
}

function resolveModel(provider: AiProvider, override?: string): string {
  if (override?.trim()) return override.trim()
  if (provider === 'deepseek') {
    return import.meta.env.VITE_DEEPSEEK_MODEL?.trim() || DEEPSEEK_DEFAULT_MODEL
  }
  // doubao：占位即可，服务端强制使用 DOUBAO_MODEL_ID
  return 'doubao-seed-2-1-pro-260628'
}

function buildRequestBody(
  messages: AiMessage[],
  provider: AiProvider,
  options?: AiChatCompletionOptions,
) {
  const capability = options?.capability ?? 'text'
  let outbound = messages
  if (provider === 'deepseek') {
    outbound = stripVisionFromMessages(messages)
  }
  return {
    provider,
    capability,
    model: resolveModel(provider, options?.model),
    messages: outbound,
    temperature: options?.temperature ?? 0.35,
    max_tokens: options?.maxTokens ?? 8192,
    stream: Boolean(options?.stream),
    ...(options?.disableThinking && provider === 'doubao' ? { thinking: { type: 'disabled' as const } } : {}),
  }
}

function looksLikeLocalProxyDown(text: string, status: number): boolean {
  const t = text.toLowerCase()
  return (
    t.includes('econnrefused') ||
    t.includes('127.0.0.1:8790') ||
    t.includes('localhost:8790') ||
    ((status === 502 || status === 503 || status === 504) &&
      (t.includes('proxy') || t.includes('connect')))
  )
}

function looksLikeHtml(text: string): boolean {
  const head = text.trimStart().slice(0, 96).toLowerCase()
  return head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('<head')
}

function isGatewayTimeoutStatus(status: number): boolean {
  return status === 408 || status === 504 || status === 522 || status === 523 || status === 524
}

async function parseErrorResponse(
  res: Response,
  provider: AiProvider,
): Promise<never> {
  const status = res.status
  const errText = await res.text().catch(() => '')
  if (looksLikeLocalProxyDown(errText, status)) {
    throw new AiUpstreamError({
      message:
        '本地 AI 代理（8790）未启动或已断开，不是豆包方舟拒绝访问。请确认 npm run dev:full 已运行且终端出现 [quick-math-ai]。',
      status,
      code: 'LOCAL_PROXY_DOWN',
      provider,
    })
  }
  if (isGatewayTimeoutStatus(status) || looksLikeHtml(errText)) {
    throw new AiUpstreamError({
      message:
        status === 524 || looksLikeHtml(errText)
          ? '云端等待模型过久被中断（524）。请稍后重试，或把题量调小、换一个模型。'
          : `${provider} 上游超时（${status}），请稍后重试或手动切换其他模型。`,
      status: status || 524,
      code: 'UPSTREAM_524',
      provider,
      type: 'upstream_timeout',
    })
  }
  let payload: {
    error?: { message?: string; type?: string; code?: string; provider?: string }
  } = {}
  try {
    payload = JSON.parse(errText) as typeof payload
  } catch {
    throw new AiUpstreamError({
      message: `AI 请求失败 (${status})：${errText.slice(0, 200)}`,
      status,
      code: status === 429 ? 'UPSTREAM_429' : isGatewayTimeoutStatus(status) ? 'UPSTREAM_524' : `HTTP_${status}`,
      provider,
    })
  }
  const err = payload.error
  const code =
    err?.code ||
    (status === 429 ? 'UPSTREAM_429' : isGatewayTimeoutStatus(status) ? 'UPSTREAM_524' : `HTTP_${status}`)
  const message =
    err?.message ||
    (status === 429
      ? `${provider} 上游限流（429），请稍后重试或手动切换其他模型`
      : isGatewayTimeoutStatus(status)
        ? `${provider} 上游超时（${status}），请稍后重试或手动切换其他模型`
        : `AI 请求失败 (${status})`)
  throw new AiUpstreamError({
    message,
    status,
    code,
    provider,
    type: err?.type,
  })
}

async function extractAssistantText(res: Response): Promise<string> {
  const data = (await res.json()) as {
    error?: { message?: string }
    choices?: Array<{ message?: { content?: string | AiContentPart[]; reasoning_content?: string } }>
  }
  const msg = data.choices?.[0]?.message
  const raw = msg?.content ?? msg?.reasoning_content ?? ''
  const text =
    typeof raw === 'string'
      ? raw.trim()
      : Array.isArray(raw)
        ? raw
            .filter((p): p is AiTextPart => p?.type === 'text')
            .map((p) => p.text)
            .join('')
            .trim()
        : ''
  if (!text) throw new Error(data.error?.message || 'AI 未返回有效内容')
  return text
}

function deltaText(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (!Array.isArray(raw)) return ''
  return raw
    .filter((p): p is AiTextPart => Boolean(p) && typeof p === 'object' && (p as AiTextPart).type === 'text')
    .map((p) => p.text)
    .join('')
}

async function extractAssistantTextFromSse(res: Response): Promise<string> {
  const reader = res.body?.getReader()
  if (!reader) return extractAssistantText(res)
  const decoder = new TextDecoder()
  let buf = ''
  let content = ''
  let reasoning = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      const lines = buf.split(/\r?\n/)
      buf = lines.pop() ?? ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) continue
        const data = trimmed.slice(5).trim()
        if (!data || data === '[DONE]') continue
        try {
          const json = JSON.parse(data) as {
            choices?: Array<{
              delta?: { content?: string | AiContentPart[]; reasoning_content?: string }
              message?: { content?: string | AiContentPart[]; reasoning_content?: string }
            }>
          }
          const choice = json.choices?.[0]
          const delta = choice?.delta ?? choice?.message
          if (!delta) continue
          content += deltaText(delta.content)
          if (typeof delta.reasoning_content === 'string') reasoning += delta.reasoning_content
        } catch {
          /* 半包 JSON 忽略 */
        }
      }
    }
  } catch (e) {
    const partial = content.trim() || reasoning.trim()
    if (partial.length > 80) return partial
    throw e
  }
  const text = content.trim() || reasoning.trim()
  if (!text) throw new Error('AI 未返回有效内容')
  return text
}

async function readAssistantText(res: Response): Promise<string> {
  const ct = (res.headers.get('content-type') || '').toLowerCase()
  if (ct.includes('text/event-stream')) return extractAssistantTextFromSse(res)
  return extractAssistantText(res)
}

/**
 * 通用非流式对话。返回 choices[0].message.content 文本。
 * 业务出题 / JSON 解析逻辑无需改动，继续消费本函数返回的字符串即可。
 */
export async function aiChatCompletion(
  messages: AiMessage[],
  options?: AiChatCompletionOptions,
): Promise<string> {
  if (options?.stream) {
    throw new Error('流式请求请使用 aiChatCompletionStream')
  }
  const provider = options?.provider ?? getAiProvider()
  const capability = options?.capability ?? 'text'

  if (capability === 'vision' && !providerSupportsVision(provider)) {
    throw new Error(AI_VISION_UNSUPPORTED_HINT)
  }

  await hydrateWenguAuthStore()
  const sessionToken = getWenguAuthToken()
  if (sessionToken && !isWenguApiReadyForCurrentUser()) {
    throw new Error(WENGU_MEMBER_CUSTOM_API_HINT)
  }
  const body = JSON.stringify(
    buildRequestBody(messages, provider, { ...options, stream: !options?.awaitFullReply }),
  )

  if (sessionToken) {
    const res = await wenguApiFetch('/api/ai/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sessionToken}`,
        'X-Wengu-Ai-Source': WENGU_AI_SOURCE,
        'X-Wengu-Ai-Provider': provider,
      },
      body,
      signal: options?.signal,
      timeoutMs: options?.timeoutMs,
      solo: Boolean(options?.awaitFullReply),
    })
    if (res.status === 401) {
      const errText = await res.text().catch(() => '')
      let serverMsg = ''
      try {
        serverMsg = String((JSON.parse(errText) as { error?: { message?: string } })?.error?.message || '')
      } catch {
        /* ignore */
      }
      throw new Error(serverMsg || WENGU_LOGIN_REQUIRED_HINT)
    }
    if (res.status === 403) throw new Error(WENGU_ACCOUNT_DISABLED_HINT)
    if (!res.ok) await parseErrorResponse(res, provider)
    return readAssistantText(res)
  }

  // 无登录会话时：仅允许 DeepSeek 直连（开发/旧授权）；豆包必须走代理
  if (provider === 'doubao') {
    throw new Error(
      '豆包需通过已登录的服务端代理调用。请到右上角「登录」后再试。',
    )
  }

  const key = await resolveDeepSeekApiKey()
  if (!key) throw new Error(WENGU_LOGIN_REQUIRED_HINT)

  const directPayload = buildRequestBody(messages, 'deepseek', options)
  const { provider: _p, capability: _c, ...directBody } = directPayload

  const res = await fetch(DEEPSEEK_DIRECT_API, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
      'X-Wengu-Ai-Source': WENGU_AI_SOURCE,
    },
    body: JSON.stringify(directBody),
    signal: options?.signal,
  })
  if (!res.ok) await parseErrorResponse(res, 'deepseek')
  return extractAssistantText(res)
}

/**
 * 流式透传：返回上游 Response（SSE）。不自动降级到另一提供商。
 */
export async function aiChatCompletionStream(
  messages: AiMessage[],
  options?: Omit<AiChatCompletionOptions, 'stream'>,
): Promise<Response> {
  const provider = options?.provider ?? getAiProvider()
  const capability = options?.capability ?? 'text'
  if (capability === 'vision' && !providerSupportsVision(provider)) {
    throw new Error(AI_VISION_UNSUPPORTED_HINT)
  }

  await hydrateWenguAuthStore()
  const sessionToken = getWenguAuthToken()
  if (!sessionToken) {
    throw new Error(WENGU_LOGIN_REQUIRED_HINT)
  }
  if (!isWenguApiReadyForCurrentUser()) {
    throw new Error(WENGU_MEMBER_CUSTOM_API_HINT)
  }

  const body = JSON.stringify(
    buildRequestBody(messages, provider, { ...options, stream: true }),
  )
  const res = await wenguApiFetch('/api/ai/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sessionToken}`,
      'X-Wengu-Ai-Source': WENGU_AI_SOURCE,
      'X-Wengu-Ai-Provider': provider,
    },
    body,
  })
  if (res.status === 401) throw new Error(WENGU_LOGIN_REQUIRED_HINT)
  if (res.status === 403) throw new Error(WENGU_ACCOUNT_DISABLED_HINT)
  if (!res.ok) await parseErrorResponse(res, provider)
  return res
}
