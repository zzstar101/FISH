/**
 * AI 假模型服务（#141 润色 / #735 图片识别草稿）。真 HTTP 服务，不是进程内桩——所以
 * `stub` 与 `live` 走的是同一段 provider 代码，只有 base_url 不同。
 *
 * **润色必须故意返回脏数据**：三条候选里只有第一条干净，第二条超 500 字、第三条带原文没有的新数字。
 * 理想格式的 stub 会让脱敏回填 / 长度 / 数字三层过滤在 CI 里从未被执行过——"全绿骗人"。
 *
 * **识别草稿返回内容字段 + 模型估价 `suggestedPriceCents` 与理由**：用于演示发布页
 * 「AI 识别 → 回填 + 估价」，也验证价格只作为建议、仍需用户核对。
 *
 * 本地联调（#142）：
 *   bun apps/api/scripts/ai-polish-stub.ts
 * `.env` 里配 `AI_POLISH_TRANSPORT=stub` + `AI_POLISH_BASE_URL=http://127.0.0.1:8787`。
 */
const STUB_PORT = 8787

/**
 * 超 500 字：长度过滤（不截断）必须丢掉它。
 *
 * 501 个「长」而不是重复一句中文：早先那条句子里的「五百」会被 `facts.ts` 归一化成事实令牌
 * `500`，且整句重复 20 次正好 500 字（`max(500)` 放行）——于是它实际是被**数字层**丢的，长度层
 * 在端到端里从未被执行，删掉长度过滤测试照样全绿（#141 二次审查发现）。现在这条候选不含任何
 * 数字 / 单位 / moderation 命中，唯一的丢弃理由就是长度。
 */
const LONG_CANDIDATE = '长'.repeat(501)

/** 原文没有的数字：事实校验必须丢掉它。 */
const INVENTED_NUMBER = '88888'

/**
 * 第三条候选是**定长**的脏串，不拼描述：早先是 `${description}，原价 88888 元`，描述 ≥490 字时
 * 它会先被长度层丢掉，事实层在长描述下根本不执行——声称的"三层过滤都在 CI 里跑"就缺了
 * 一层（#141 三次审查发现）。定长后任何描述长度都必然走到事实层。
 */
const INVENTED_NUMBER_CANDIDATE = `全新未拆，原价 ${INVENTED_NUMBER} 元，校内自提`

/** 第一条候选是唯一"干净"的那条，加个后缀让客户端看得出这是模型改写过的文本。 */
const CLEAN_SUFFIX = '，校内自提优先'

/**
 * 第一条候选拼后缀后必须仍 ≤500，否则描述 494~500 字时三条候选全被丢（另两条分别命中长度层与
 * 事实层），stub 下合法长描述恒返回 `AI_RESULT_EMPTY`，看起来像线上 bug（#141 三次审查发现）。
 * 拼不下就退回原文——stub 的第一条只要"干净"即可，不必非要与原文不同。
 */
function cleanCandidate(description: string): string {
  return description.length + CLEAN_SUFFIX.length <= 500
    ? `${description}${CLEAN_SUFFIX}`
    : description
}

export type StubChatContentPart =
  | { type: 'text'; text?: string }
  | { type: 'image_url'; image_url?: { url?: string } }

export type StubChatMessage = { role: string; content: string | StubChatContentPart[] }

export type StubChatRequest = {
  messages?: StubChatMessage[]
  /** 助手流式请求会带 stream:true；stub 也必须回 SSE，否则小程序流式对话 502。 */
  stream?: boolean
}

export type AiPolishStub = {
  fetch(request: Request): Promise<Response>
  /** 收到的请求体，测试用来断言"送上游的文本已经脱敏"与"草稿带上了图片 data URL"。 */
  received: StubChatRequest[]
}

/** 多模态消息里的文本段；测试与 stub 自身共用，避免各自解析一套形状。 */
export function stubTextOf(message: StubChatMessage | undefined): string {
  if (!message) return ''
  if (typeof message.content === 'string') return message.content
  return message.content
    .filter((part): part is { type: 'text'; text?: string } => part.type === 'text')
    .map((part) => part.text ?? '')
    .join('\n')
}

/** 识别草稿的固定返回：内容与图片无关，只用于演示链路与断言"价格不写回"。 */
const DRAFT_STUB_FIELDS = {
  title: '无线键盘 白色 九成新',
  description:
    '【物品】无线键盘，白色，九成新\n【状态】外观如图，按键完整\n【规格】白色 / 含键盘本体\n【备注】瑕疵与配件以实拍为准',
  category: 'DIGITAL',
  condition: 'LIKE_NEW',
  suggestedPriceCents: 12000,
  suggestedPriceReason: '九成新、配件齐全，参考同款二手行情',
}

/** 助手对话的固定演示回复（与润色/草稿请求区分开，避免演示时出现 === 脏文案）。 */
const ASSISTANT_STUB_REPLY =
  '你好呀，我是鱼小应的小助手小应～可以在「出物」发布闲置，也可以告诉我想找什么，我帮你看看在售商品。'

function isAssistantRequest(body: StubChatRequest | null): boolean {
  const system = body?.messages?.find((message) => message.role === 'system')
  const systemText = stubTextOf(system)
  return (
    body?.stream === true ||
    systemText.includes('鱼小应') ||
    systemText.includes('AI 小助手') ||
    systemText.includes('AI 助手')
  )
}

/** 把固定回复切成小段，按 OpenAI SSE 帧返回；`stream:true` 的 assistant 请求会走这里。 */
function assistantSseResponse(reply: string): Response {
  const encoder = new TextEncoder()
  const pieces = reply.match(/.{1,8}/gu) ?? [reply]
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`,
          ),
        )
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  })
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    },
  })
}

export function createAiPolishStub(): AiPolishStub {
  const received: StubChatRequest[] = []

  return {
    received,

    async fetch(request) {
      const body = (await request.json().catch(() => null)) as StubChatRequest | null
      if (body) received.push(body)

      const userMessage = body?.messages?.find((message) => message.role === 'user')
      const isDraft =
        Array.isArray(userMessage?.content) &&
        userMessage.content.some((part) => part.type === 'image_url')

      if (isDraft) {
        return Response.json({
          choices: [
            {
              message: { content: JSON.stringify(DRAFT_STUB_FIELDS) },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 320, completion_tokens: 180 },
        })
      }

      // 助手对话（含流式）：回一段自然的演示回复，不要走润色的 === 拼装。
      if (isAssistantRequest(body)) {
        if (body?.stream) return assistantSseResponse(ASSISTANT_STUB_REPLY)
        return Response.json({
          choices: [{ message: { content: ASSISTANT_STUB_REPLY }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 120, completion_tokens: 40 },
        })
      }

      const user = stubTextOf(userMessage)
      const description = user.split('原始描述：').at(-1)?.trim() ?? user

      const content = [cleanCandidate(description), LONG_CANDIDATE, INVENTED_NUMBER_CANDIDATE].join(
        '\n===\n',
      )

      return Response.json({
        choices: [{ message: { content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 120, completion_tokens: 260 },
      })
    },
  }
}

if (import.meta.main) {
  const stub = createAiPolishStub()
  Bun.serve({ port: STUB_PORT, fetch: stub.fetch })
  console.log(
    `[ai-polish-stub] listening on http://127.0.0.1:${STUB_PORT}/chat/completions（返回演示文案，不是真实模型）`,
  )
}
