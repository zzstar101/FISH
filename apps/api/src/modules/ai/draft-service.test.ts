import { describe, expect, test } from 'bun:test'
import { AI_LISTING_DRAFT_PRICE_MAX_CENTS } from '@fish/contracts/ai/schema'
import { MAX_IMAGE_BYTES } from '@fish/contracts/listings/schema'
import type { AiPolishEnv } from '@fish/shared/env'
import type { ModerationResult } from '../moderation/types'
import type { StoredListingMediaObject } from '../uploads/media-objects'
import type { MediaStorage } from '../uploads/storage'
import type { DraftProvider } from './draft-provider'
import { AiListingDraftServiceError, createAiListingDraftService } from './draft-service'
import { AiUpstreamError } from './provider'
import type { AiPolishStore } from './store'

const STUB_ENV: AiPolishEnv = { transport: 'stub', baseUrl: 'http://stub.local' }
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
const USER_ID = 'user-1'

type FinishCall = Parameters<AiPolishStore['finish']>[0]
type ReserveCall = Parameters<AiPolishStore['reserve']>[0]

function stored(overrides: Partial<StoredListingMediaObject> = {}): StoredListingMediaObject {
  return {
    userId: USER_ID,
    finalKey: 'listings/u1/a.jpg',
    moderationDecision: 'ALLOW',
    settledDecision: null,
    ...overrides,
  }
}

function createHarness(
  options: {
    content?: string
    providerError?: Error
    bytes?: Uint8Array
    row?: StoredListingMediaObject | null
    reserveDenied?: number
    moderation?: (input: { title: string; description: string }) => ModerationResult
  } = {},
) {
  const finishes: FinishCall[] = []
  const reserves: ReserveCall[] = []
  const prompts: Parameters<DraftProvider['complete']>[0][] = []

  const store: AiPolishStore = {
    async reserve(input) {
      reserves.push(input)
      if (options.reserveDenied !== undefined) {
        return { allowed: false, retryAfterSeconds: options.reserveDenied }
      }
      return { allowed: true, requestId: 'req-1' }
    },
    async finish(input) {
      finishes.push(input)
    },
  }

  const provider: DraftProvider = {
    name: 'stub',
    async complete(prompt) {
      prompts.push(prompt)
      if (options.providerError) throw options.providerError
      return { content: options.content ?? '{}', usage: {} }
    },
  }

  const service = createAiListingDraftService({
    store,
    provider,
    env: STUB_ENV,
    images: {
      async findConfirmedFinalKey() {
        return null
      },
      async findByFinalKey() {
        return options.row === undefined ? stored() : options.row
      },
    },
    storage: {
      readMediaBytes: async () => options.bytes ?? JPEG,
    } as unknown as MediaStorage,
    ...(options.moderation === undefined
      ? {}
      : {
          moderation: {
            moderate: options.moderation,
          },
        }),
  })

  return { service, finishes, reserves, prompts }
}

function blockOnWechat(input: { title: string; description: string }): ModerationResult {
  const text = `${input.title}\n${input.description}`
  const blocked = text.includes('微信')
  return {
    decision: blocked ? 'BLOCK' : 'ALLOW',
    matches: [],
    reasonCode: blocked ? 'EXTERNAL_CONTACT' : null,
    ruleVersion: 'test',
  }
}

async function captureError(run: () => Promise<unknown>): Promise<AiListingDraftServiceError> {
  try {
    await run()
  } catch (error) {
    if (error instanceof AiListingDraftServiceError) return error
    throw error
  }
  throw new Error('预期抛 AiListingDraftServiceError，但没有抛错')
}

describe('自动识别草稿（#735）', () => {
  test('成功路径：只读第一张、四字段回填、价格等多余键被丢弃、配额按 DRAFT 记账', async () => {
    const harness = createHarness({
      content: JSON.stringify({
        title: '罗技 K380 无线键盘 白色 九成新',
        description:
          '【物品】无线键盘\n【状态】外观如图\n【规格】白色\n【备注】瑕疵与配件以实拍为准',
        category: 'digital',
        condition: 'like_new',
        priceCents: 19900,
        free: true,
      }),
    })

    const response = await harness.service.draft({
      userId: USER_ID,
      objectKeys: ['listings/u1/a.jpg', 'listings/u1/ignored.jpg'],
    })

    expect(response).toEqual({
      provider: 'stub',
      fields: {
        title: '罗技 K380 无线键盘 白色 九成新',
        description:
          '【物品】无线键盘\n【状态】外观如图\n【规格】白色\n【备注】瑕疵与配件以实拍为准',
        category: 'DIGITAL',
        condition: 'LIKE_NEW',
      },
    })
    expect(harness.prompts[0]?.image.mime).toBe('image/jpeg')
    expect(harness.reserves[0]).toMatchObject({
      userId: USER_ID,
      kind: 'DRAFT',
      imageCount: 1,
      inputChars: 0,
      promptVersion: '2026-12-06-v4',
    })
    expect(harness.finishes[0]).toMatchObject({
      outcome: 'OK',
      candidateCount: 4,
      filteredCount: 0,
    })
  })

  test('模型估价：接受 suggestedPriceCents + 一句话理由', async () => {
    const harness = createHarness({
      content: JSON.stringify({
        title: '无线键盘',
        suggestedPriceCents: 12000,
        suggestedPriceReason: '九成新、配件齐全，参考同款二手行情',
      }),
    })
    const response = await harness.service.draft({
      userId: USER_ID,
      objectKeys: ['listings/u1/a.jpg'],
      originalPriceCents: 20000,
    })
    expect(response.fields).toEqual({
      title: '无线键盘',
      suggestedPriceCents: 12000,
      suggestedPriceReason: '九成新、配件齐全，参考同款二手行情',
    })
  })

  test('模型估价超过原价 → 夹到原价（不得高于用户原价）', async () => {
    const harness = createHarness({
      content: JSON.stringify({
        title: '无线键盘',
        suggestedPriceCents: 30000,
        suggestedPriceReason: '参考同款',
      }),
    })
    const response = await harness.service.draft({
      userId: USER_ID,
      objectKeys: ['listings/u1/a.jpg'],
      originalPriceCents: 20000,
    })
    expect(response.fields.suggestedPriceCents).toBe(20000)
  })

  test('没有价格时理由无意义 → 理由被丢弃', async () => {
    const harness = createHarness({
      content: JSON.stringify({ title: '无线键盘', suggestedPriceReason: '参考同款' }),
    })
    const response = await harness.service.draft({
      userId: USER_ID,
      objectKeys: ['listings/u1/a.jpg'],
    })
    expect(response.fields).toEqual({ title: '无线键盘' })
  })

  test('非法估价被丢弃：非整数 / ≤0 / 超上限', async () => {
    for (const bad of [12000.5, 0, -1, AI_LISTING_DRAFT_PRICE_MAX_CENTS + 1]) {
      const harness = createHarness({
        content: JSON.stringify({
          title: '无线键盘',
          suggestedPriceCents: bad,
          suggestedPriceReason: '参考同款',
        }),
      })
      const response = await harness.service.draft({
        userId: USER_ID,
        objectKeys: ['listings/u1/a.jpg'],
      })
      expect(response.fields).toEqual({ title: '无线键盘' })
    }
  })

  test('理由过长或含联系方式 → 丢理由、保留估价', async () => {
    for (const reason of ['长'.repeat(61), '加微信 abc12345']) {
      const harness = createHarness({
        content: JSON.stringify({
          title: '无线键盘',
          suggestedPriceCents: 12000,
          suggestedPriceReason: reason,
        }),
      })
      const response = await harness.service.draft({
        userId: USER_ID,
        objectKeys: ['listings/u1/a.jpg'],
      })
      expect(response.fields).toEqual({ title: '无线键盘', suggestedPriceCents: 12000 })
    }
  })

  test('有价无理由：接受价格、不带理由', async () => {
    const harness = createHarness({
      content: JSON.stringify({ title: '无线键盘', suggestedPriceCents: 12000 }),
    })
    const response = await harness.service.draft({
      userId: USER_ID,
      objectKeys: ['listings/u1/a.jpg'],
    })
    expect(response.fields).toEqual({ title: '无线键盘', suggestedPriceCents: 12000 })
  })

  test('他人的图 / 不存在的图 / 已判 BLOCK 的图：同一个 422，不泄漏存在性，也不扣额度', async () => {
    for (const row of [null, stored({ userId: 'user-2' }), stored({ settledDecision: 'BLOCK' })]) {
      const harness = createHarness({ row })
      const error = await captureError(() =>
        harness.service.draft({ userId: USER_ID, objectKeys: ['listings/u1/a.jpg'] }),
      )

      expect(error.status).toBe(422)
      expect(error.code).toBe('VALIDATION_FAILED')
      expect(error.field).toBe('objectKeys')
      expect(error.message).toBe('图片不存在或无权使用，请重新上传')
      expect(harness.reserves).toHaveLength(0)
    }
  })

  test('本地可判定的失败不扣额度：超 5MB / 非图片都在 reserve 之前返回 422', async () => {
    const tooLarge = new Uint8Array(MAX_IMAGE_BYTES + 1)
    tooLarge.set(JPEG)
    const over = createHarness({ bytes: tooLarge })
    const overError = await captureError(() =>
      over.service.draft({ userId: USER_ID, objectKeys: ['listings/u1/a.jpg'] }),
    )
    expect(overError.status).toBe(422)
    expect(over.reserves).toHaveLength(0)

    const notImage = createHarness({ bytes: new Uint8Array([1, 2, 3, 4]) })
    const notImageError = await captureError(() =>
      notImage.service.draft({ userId: USER_ID, objectKeys: ['listings/u1/a.jpg'] }),
    )
    expect(notImageError.status).toBe(422)
    expect(notImage.reserves).toHaveLength(0)
  })

  test('配额拒绝 → 429 + retryAfterSeconds（与润色共享三桶）', async () => {
    const harness = createHarness({ reserveDenied: 7 })
    const error = await captureError(() =>
      harness.service.draft({ userId: USER_ID, objectKeys: ['listings/u1/a.jpg'] }),
    )

    expect(error.status).toBe(429)
    expect(error.code).toBe('AI_POLISH_QUOTA')
    expect(error.retryAfterSeconds).toBe(7)
    expect(error.message).toBe('识别太频繁，请 7 秒后再试')
  })

  test('上游超时 → 504，并把 TIMEOUT 落库', async () => {
    const harness = createHarness({
      providerError: new AiUpstreamError('timeout'),
    })
    const error = await captureError(() =>
      harness.service.draft({ userId: USER_ID, objectKeys: ['listings/u1/a.jpg'] }),
    )

    expect(error.status).toBe(504)
    expect(error.code).toBe('AI_TIMEOUT')
    expect(harness.finishes[0]?.outcome).toBe('TIMEOUT')
  })

  test('上游返回非 JSON → 502，不把模型原文带进错误', async () => {
    const harness = createHarness({ content: '这不是 JSON' })
    const error = await captureError(() =>
      harness.service.draft({ userId: USER_ID, objectKeys: ['listings/u1/a.jpg'] }),
    )

    expect(error.status).toBe(502)
    expect(error.code).toBe('AI_UPSTREAM_ERROR')
    expect(error.message).not.toContain('这不是 JSON')
    expect(harness.finishes[0]?.outcome).toBe('UPSTREAM_ERROR')
  })

  test('逐字段过滤：字段名泄露 / 违规文本 / 非法枚举各自丢弃，其余照填', async () => {
    const harness = createHarness({
      content: JSON.stringify({
        title: '标题：罗技键盘',
        description: '九成新，加微信详聊',
        category: 'NOT_A_CATEGORY',
        condition: 'GOOD',
      }),
      moderation: blockOnWechat,
    })

    const response = await harness.service.draft({
      userId: USER_ID,
      objectKeys: ['listings/u1/a.jpg'],
    })

    expect(response.fields).toEqual({ condition: 'GOOD' })
    expect(harness.finishes[0]).toMatchObject({
      outcome: 'OK',
      candidateCount: 1,
      filteredCount: 3,
    })
  })

  test('草稿专用硬过滤：多行键名泄露、货币符号与 QQ 号都丢弃', async () => {
    const harness = createHarness({
      content: JSON.stringify({
        title: '全新 ¥500',
        description: '【物品】无线键盘\n成色：九成新\nQQ号：12345678',
        category: 'DIGITAL',
      }),
    })

    const response = await harness.service.draft({
      userId: USER_ID,
      objectKeys: ['listings/u1/a.jpg'],
    })

    expect(response.fields).toEqual({ category: 'DIGITAL' })
    expect(harness.finishes[0]).toMatchObject({
      outcome: 'OK',
      candidateCount: 1,
      filteredCount: 2,
    })
  })

  test('价格/包邮等交易承诺按字段丢弃，描述其余段落仍可保留', async () => {
    const harness = createHarness({
      content: JSON.stringify({
        title: '无线键盘',
        description: '【物品】无线键盘\n价格：500 元，包邮',
      }),
    })

    const response = await harness.service.draft({
      userId: USER_ID,
      objectKeys: ['listings/u1/a.jpg'],
    })

    expect(response.fields).toEqual({ title: '无线键盘' })
    expect(harness.finishes[0]).toMatchObject({
      outcome: 'OK',
      candidateCount: 1,
      filteredCount: 1,
    })
  })

  test('全部字段被过滤 → 502 AI_RESULT_EMPTY，落库 EMPTY', async () => {
    const harness = createHarness({
      content: JSON.stringify({ title: '标题：罗技键盘', category: 'NOPE' }),
      moderation: blockOnWechat,
    })
    const error = await captureError(() =>
      harness.service.draft({ userId: USER_ID, objectKeys: ['listings/u1/a.jpg'] }),
    )

    expect(error.status).toBe(502)
    expect(error.code).toBe('AI_RESULT_EMPTY')
    expect(harness.finishes[0]?.outcome).toBe('EMPTY')
  })
})
