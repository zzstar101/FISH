import { ListingCategorySchema } from '@fish/contracts/listings/schema'
import type { VisualImageMime } from '@fish/contracts/visual/provider'
import {
  type VisualInterpretation,
  VisualInterpretationSchema,
  type VisualSubjectBox,
} from '@fish/contracts/visual/schema'
import type { VisualParseEnv } from '@fish/shared/env'

/**
 * 查询图的语义解析（#324 M5，OCR/VLM）。
 *
 * 走 OpenAI 兼容的 `chat/completions`（百炼为 `https://dashscope.aliyuncs.com/compatible-mode/v1`），
 * 要求模型只回一个严格 JSON 对象，再用 `VisualInterpretationSchema` 校验——**解析结果是不可信输入**，
 * 模型可能多回字段、回空串、回不在枚举里的分类。
 *
 * ## 失败一律 fail-open（返回空结论），绝不抛
 *
 * 解析是**可选增强**：它能给文本路召回提供关键词，但拍照识图的本体是图片向量。
 * 如果解析失败就让整次搜索 5xx，等于用"一个附加信号"否决了主链路——
 * 上游一抖动，整个拍照搜图功能全挂。这与向量化的失败处理**方向相反**（那个必须 fail-closed），
 * 因为向量是结果的前提，解析只是加分项。
 *
 * ## 日志里绝不出现模型输出
 *
 * 模型回的内容是从用户图片里读出来的（OCR 文本、型号），属于用户数据。
 * 失败时只记**校验错误的形状**，不记 content，也不记图片字节。
 */

/** 解析调用的超时。比向量化宽松：一次 VLM 生成比一次 embedding 慢。 */
export const VISUAL_PARSE_TIMEOUT_MS = 15_000

/** 思考型模型会从同一预算扣除 reasoning token；512 实测截断最终 JSON，2048 可完整返回。 */
export const VISUAL_PARSE_MAX_TOKENS = 2048

/** 文本路查询串的长度上限：超过这个长度的"关键词"对检索没有帮助，只会推高一次上游调用。 */
export const VISUAL_TEXT_QUERY_MAX_LENGTH = 400

export type VisualParseResult = {
  interpretation: VisualInterpretation | null
  /** 主体框（#584）；模型没给或给得不合法即 `null`，与 `interpretation` 各自 fail-open。 */
  subjectBox: VisualSubjectBox | null
}

/** 解析失败 / 未启用时的结果：两路都没有结论。 */
const NOTHING: VisualParseResult = { interpretation: null, subjectBox: null }

export type VisualParser = {
  /** off 模式跳过解析前的工作图转码，保留原始整图检索路径。 */
  readonly enabled: boolean
  /** 解析失败/未启用时两个字段都是 `null`（调用方据此退化为纯视觉排序、整图检索）。 */
  parse(image: Uint8Array, mime: VisualImageMime): Promise<VisualParseResult>
}

const CATEGORY_VALUES: readonly string[] = ListingCategorySchema.options

/**
 * Qwen-VL 系列的 grounding 坐标：按图片宽高归一化到 `0–1000` 的 `[x1, y1, x2, y2]`
 * （2026-11-06 用 `qwen3-vl-plus` 实测：1200×800 图里圆心 (800,400)、半径 100 的红圆，
 * 回 `[580, 370, 750, 625]`，真值 `[583, 375, 750, 625]`）。
 */
const GROUNDING_SCALE = 1000

const PROMPT = `你是二手交易平台的图像理解组件。看这张用户拍摄的照片，输出一个 JSON 对象，字段如下：
- "text": 图中清晰可读的文字（书名、型号、品牌标签等），没有则省略
- "category": 商品分类，只能是这些值之一：${CATEGORY_VALUES.join(', ')}；判断不了则省略
- "brand": 品牌名，没有则省略
- "model": 型号，没有则省略
- "keywords": 3 到 8 个用于检索的中文关键词数组
- "subject": 画面里最主要的那一件物品（通常最大、最居中、最清晰）的边框 [x1, y1, x2, y2]，坐标按图片宽高归一化到 0 到 ${GROUNDING_SCALE}；画面里有多件物品时也只框最主要的那一件；只有画面里完全没有物品时才省略
只输出 JSON，不要解释，不要 markdown 代码块。除 subject 外，无法识别的字段直接省略，不要编造。`

/**
 * 把解析结果压成一次文本查询。
 *
 * 顺序是刻意的：型号/品牌这类**判别性最强**的词放前面，OCR 全文放最后——
 * 多模态 embedding 的输入长度有限，被截断时应当丢掉最冗长的部分而不是最关键的标识。
 */
export function visualTextQueryOf(interpretation: VisualInterpretation | null): string | null {
  if (!interpretation) return null
  const parts = [
    interpretation.model,
    interpretation.brand,
    ...(interpretation.keywords ?? []),
    interpretation.text,
  ].filter((part): part is string => typeof part === 'string' && part.trim().length > 0)

  if (parts.length === 0) return null
  const query = parts.join(' ').trim().slice(0, VISUAL_TEXT_QUERY_MAX_LENGTH)
  return query.length > 0 ? query : null
}

function readMessageContent(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) return null
  const choices = (payload as { choices?: unknown }).choices
  if (!Array.isArray(choices) || choices.length === 0) return null
  const first = choices[0]
  if (typeof first !== 'object' || first === null) return null
  const message = (first as { message?: unknown }).message
  if (typeof message !== 'object' || message === null) return null
  const content = (message as { content?: unknown }).content
  return typeof content === 'string' ? content : null
}

/**
 * 上游已知的**包装差异**：百炼 `qwen3-vl-plus` 在 `response_format: json_object` 下会把
 * `text` 回成字符串**数组**（实测 `["EPSON","GD-420S","MADE IN TAIWAN"]`），
 * 而契约里 `text` 是「图中识别到的完整文字」这**一个**字符串。
 *
 * 在校验**之前**只归一这一个字段，而不是把契约放宽成 `string | string[]`：
 * 契约是所有调用方（客户端、M9 回放脚本、`visualTextQueryOf`）共用的形状，
 * 不该为了一个上游怪癖让每个消费者都去处理数组。同理也不放宽 `strictObject`——
 * 只认这一条有实测证据的差异，其余形状不符照样整段拒绝。
 *
 * 数组里的每一项 trim 后拼接（分隔符用单个空格：这些项本来就是被上游按行切开的同一段文字）；
 * 非字符串项（`null` / 数字）与空白项一并丢弃。若一项都不剩，则**删掉这个字段**而不是给空串：
 * 契约是 `min(1)`，「没识别出文字」的表示法就是"字段缺席"。
 */
function normalizeInterpretationPayload(payload: unknown): unknown {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return payload
  const source = payload as Record<string, unknown>
  if (!Array.isArray(source.text)) return payload

  const parts = source.text
  const kept = parts
    .filter((part): part is string => typeof part === 'string')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)

  // 丢弃时留一条**只说条数、不带内容**的日志：`text: [null, 42]` 这类上游怪癖必须与"图里本来
  // 就没有文字"在日志里可区分（否则就是 #406 第 1 项抱怨的静默降级换了个地方发生）。
  // 不带内容是因为这段文字来自用户上传的图，属于用户内容。
  if (kept.length < parts.length) {
    console.warn(
      `[visual-search] 语义解析 text 数组丢弃 ${parts.length - kept.length}/${parts.length} 项（非字符串或空白）`,
    )
  }

  const rest: Record<string, unknown> = { ...source }
  delete rest.text
  const text = kept.join(' ')

  // 一项不剩**且没有其它字段**时返回原 payload（即整段校验失败 → `null`），而不是返回 `{}`：
  // `{}` 能过 `strictObject`（字段全 optional），于是响应里的 `interpretation` 会从 `null`
  // 变成一个"什么都识别到了但都是空"的对象——那是本次归一化引入的、客户端可见的行为变化，
  // 且与"没识别出任何东西"的语义不符。有其它字段时照常返回（那时 `{}` 不是结果）。
  if (text.length === 0 && Object.keys(rest).length === 0) return payload
  return text.length > 0 ? { ...rest, text } : rest
}

/**
 * 主体框（#584）的校验与换算：`[x1, y1, x2, y2]`（0–1000）→ 比例坐标的 `{ x, y, width, height }`。
 *
 * 越界的角点夹回图内（模型偶尔会给 1001 / -3 这类擦边值，夹一下仍是同一个框）；
 * 形状不对（不是 4 个有限数字）或夹完之后面积为零（`x2 <= x1`）就是没有框，**不**去猜模型的意思。
 * 框过小不在这里判：能不能拿来裁剪取决于图的实际像素，由裁剪那一步决定（`./crop.ts`）。
 */
function subjectBoxOf(raw: unknown): VisualSubjectBox | null {
  // `null` 是"看不出主体"的另一种说法（提示词要求省略，模型偶尔回 null），不是形状错误。
  if (raw === null) return null
  if (
    !Array.isArray(raw) ||
    raw.length !== 4 ||
    !raw.every((value) => typeof value === 'number' && Number.isFinite(value))
  ) {
    console.warn('[visual-search] 语义解析 subject 不是 4 个数字，按无主体处理')
    return null
  }
  const [x1, y1, x2, y2] = raw.map((value: number) =>
    Math.min(Math.max(value / GROUNDING_SCALE, 0), 1),
  )
  if (
    x1 === undefined ||
    y1 === undefined ||
    x2 === undefined ||
    y2 === undefined ||
    x2 <= x1 ||
    y2 <= y1
  ) {
    console.warn('[visual-search] 语义解析 subject 面积为零，按无主体处理')
    return null
  }
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 }
}

/**
 * 从模型输出里取出解析结果。
 *
 * `response_format: json_object` 之下**不应该**有代码块围栏，但真实模型偶尔还是会加，
 * 所以剥一层 ```json 围栏再解析：这不是"宽容地接受坏数据"，而是接受一种已知的、
 * 内容仍然要过严格 schema 的包装差异（多出来的字段照样被 strictObject 拒掉）。
 *
 * `subject` 先摘出来**单独**校验（#584）：它不属于 `VisualInterpretation` 契约，
 * 且两路各自 fail-open —— 框给坏了不连累关键词，关键词给坏了也不连累框。
 */
function parseResult(content: string): VisualParseResult {
  const trimmed = content.trim()
  const unfenced = trimmed.startsWith('```')
    ? trimmed.replace(/^```(?:json)?\s*/i, '').replace(/```$/, '')
    : trimmed

  let payload: unknown
  try {
    payload = JSON.parse(unfenced)
  } catch {
    console.warn('[visual-search] 语义解析返回的不是合法 JSON')
    return NOTHING
  }

  let subjectBox: VisualSubjectBox | null = null
  if (
    typeof payload === 'object' &&
    payload !== null &&
    !Array.isArray(payload) &&
    'subject' in payload
  ) {
    const { subject, ...rest } = payload as Record<string, unknown>
    subjectBox = subjectBoxOf(subject)
    // 只有框、没有任何别的字段：解析结论是"没有"，而不是一个全空的 `{}`（理由同
    // `normalizeInterpretationPayload` 末尾的注释）。
    if (Object.keys(rest).length === 0) return { interpretation: null, subjectBox }
    payload = rest
  }

  // 上游 VLM 输出属于不可信输入，在入站侧用 `.strict()` 拦截模型编造的多余字段；
  // 下游 HTTP 响应契约 `VisualInterpretationSchema` 则保持普通 `z.object`（入严出宽）。
  const parsed = VisualInterpretationSchema.strict().safeParse(
    normalizeInterpretationPayload(payload),
  )
  if (!parsed.success) {
    // 只记校验错误的形状：模型输出含用户图片里的文字，不能进日志。
    console.warn('[visual-search] 语义解析结果不符合契约', parsed.error.message)
    return { interpretation: null, subjectBox }
  }
  return { interpretation: parsed.data, subjectBox }
}

export function createVisualParser(env: VisualParseEnv): VisualParser {
  if (env.transport === 'off') {
    // `off` 是 CI 与本机默认：不产生"看起来合理的假结果"，只是少做一步可选增强，
    // 所以返回空结论而不是造一个空壳解析结果（后者会让文本路以为自己有输入）。
    return { enabled: false, parse: async () => NOTHING }
  }

  const endpoint = `${env.baseUrl.replace(/\/+$/, '')}/chat/completions`

  return {
    enabled: true,
    async parse(image, mime) {
      const body = JSON.stringify({
        model: env.model,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: PROMPT },
              {
                type: 'image_url',
                image_url: {
                  // 查询图在私有对象存储里，上游拿不到我们的地址，只能传字节。
                  url: `data:${mime};base64,${Buffer.from(image).toString('base64')}`,
                },
              },
            ],
          },
        ],
        response_format: { type: 'json_object' },
        max_tokens: VISUAL_PARSE_MAX_TOKENS,
      })

      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${env.apiKey}`,
          },
          body,
          signal: AbortSignal.timeout(VISUAL_PARSE_TIMEOUT_MS),
        })

        if (!response.ok) {
          // 丢弃响应体：既不解析也不记日志（可能回显请求细节，含图片的 base64）。
          await response.body?.cancel()
          console.warn(`[visual-search] 语义解析上游返回 status=${response.status}`)
          return NOTHING
        }

        const content = readMessageContent(await response.json())
        if (content === null) {
          console.warn('[visual-search] 语义解析上游响应里没有 message.content')
          return NOTHING
        }
        return parseResult(content)
      } catch (error) {
        const detail = error instanceof Error ? error.name : 'unknown'
        console.warn(`[visual-search] 语义解析调用失败：${detail}`)
        return NOTHING
      }
    },
  }
}
