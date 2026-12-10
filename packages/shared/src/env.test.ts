import { describe, expect, test } from 'bun:test'
import {
  DEFAULT_TENCENT_CLOUD_REGION,
  loadAiPolishEnv,
  loadCdnPurgeEnv,
  loadContentModerationEnv,
  loadEmbeddingEnv,
  loadMailTransportEnv,
  loadMinMiniappVersionEnv,
  loadRecommendationEmbeddingModel,
  loadRecommendationRateLimitEnv,
  loadServerEnv,
  loadSubscribeMessageTemplatesEnv,
  loadWechatEnv,
  STUB_EMBEDDING_MODEL,
} from './env'

describe('loadAiPolishEnv', () => {
  test('stub 只需 transport 与 base_url，没有 apiKey 字段', () => {
    expect(
      loadAiPolishEnv({ AI_POLISH_TRANSPORT: 'stub', AI_POLISH_BASE_URL: 'http://127.0.0.1:8787' }),
    ).toEqual({ transport: 'stub', baseUrl: 'http://127.0.0.1:8787' })
  })

  test('live 三项齐全时返回 base_url / apiKey / model', () => {
    expect(
      loadAiPolishEnv({
        AI_POLISH_TRANSPORT: 'live',
        AI_POLISH_BASE_URL: 'https://api.example.com',
        AI_POLISH_API_KEY: 'sk-not-a-real-key',
        AI_POLISH_MODEL: 'deepseek-flash',
      }),
    ).toEqual({
      transport: 'live',
      baseUrl: 'https://api.example.com',
      apiKey: 'sk-not-a-real-key',
      model: 'deepseek-flash',
    })
  })

  test('transport=stub 但缺 base_url 也抛错（stub 是真 HTTP 服务，没有进程内回退）', () => {
    expect(() => loadAiPolishEnv({ AI_POLISH_TRANSPORT: 'stub' })).toThrow(/AI_POLISH_BASE_URL/)
  })

  test('live 缺任一必填项都抛错（逐项验证）', () => {
    const complete = {
      AI_POLISH_TRANSPORT: 'live',
      AI_POLISH_BASE_URL: 'https://api.example.com',
      AI_POLISH_API_KEY: 'sk-not-a-real-key',
      AI_POLISH_MODEL: 'deepseek-flash',
    }
    expect(() => loadAiPolishEnv({ ...complete, AI_POLISH_BASE_URL: undefined })).toThrow(
      /AI_POLISH_BASE_URL/,
    )
    expect(() => loadAiPolishEnv({ ...complete, AI_POLISH_API_KEY: undefined })).toThrow(
      /AI_POLISH_API_KEY/,
    )
    expect(() => loadAiPolishEnv({ ...complete, AI_POLISH_MODEL: undefined })).toThrow(
      /AI_POLISH_MODEL/,
    )
  })

  test('失败信息只出现变量名，不回显密钥值', () => {
    let message = ''
    try {
      loadAiPolishEnv({
        AI_POLISH_TRANSPORT: 'live',
        AI_POLISH_BASE_URL: 'https://api.example.com',
        AI_POLISH_API_KEY: 'sk-not-a-real-key',
      })
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    expect(message).toContain('AI_POLISH_MODEL')
    expect(message).not.toContain('sk-not-a-real-key')
  })

  test('transport 缺失 / 空串 / 非法取值都抛错（无默认值）', () => {
    expect(() => loadAiPolishEnv({})).toThrow(/必须显式设置/)
    expect(() => loadAiPolishEnv({ AI_POLISH_TRANSPORT: '' })).toThrow(/必须显式设置/)
    expect(() => loadAiPolishEnv({ AI_POLISH_TRANSPORT: 'dev' })).toThrow(/必须显式设置/)
  })

  test('全空白的值等于没配：三个值都 trim 后判空', () => {
    // 只判真值会让 `AI_POLISH_BASE_URL='   '` 通过启动，然后每个请求都 503（设计决策 #8 要避免的
    // "配错和没配看起来一样"）。
    expect(() =>
      loadAiPolishEnv({
        AI_POLISH_TRANSPORT: 'live',
        AI_POLISH_BASE_URL: '   ',
        AI_POLISH_API_KEY: 'sk-not-a-real-key',
        AI_POLISH_MODEL: 'deepseek-flash',
      }),
    ).toThrow(/AI_POLISH_BASE_URL/)
    expect(() =>
      loadAiPolishEnv({
        AI_POLISH_TRANSPORT: 'live',
        AI_POLISH_BASE_URL: 'https://api.example.com',
        AI_POLISH_API_KEY: '  ',
        AI_POLISH_MODEL: 'deepseek-flash',
      }),
    ).toThrow(/AI_POLISH_API_KEY/)
    expect(() => loadAiPolishEnv({ AI_POLISH_TRANSPORT: 'stub', AI_POLISH_BASE_URL: ' ' })).toThrow(
      /AI_POLISH_BASE_URL/,
    )
  })

  test('值两侧的空白被 trim 后再返回（key 里带空格会让鉴权永远失败）', () => {
    expect(
      loadAiPolishEnv({
        AI_POLISH_TRANSPORT: 'live',
        AI_POLISH_BASE_URL: ' https://api.example.com/ ',
        AI_POLISH_API_KEY: ' sk-not-a-real-key ',
        AI_POLISH_MODEL: ' deepseek-flash ',
      }),
    ).toEqual({
      transport: 'live',
      baseUrl: 'https://api.example.com/',
      apiKey: 'sk-not-a-real-key',
      model: 'deepseek-flash',
    })
  })
})

describe('loadContentModerationEnv', () => {
  test('local 只在非生产环境可用，且不带任何密钥字段', () => {
    expect(
      loadContentModerationEnv({ CONTENT_MODERATION_TRANSPORT: 'local' }, 'development'),
    ).toEqual({ transport: 'local' })
    expect(loadContentModerationEnv({ CONTENT_MODERATION_TRANSPORT: 'local' }, 'test')).toEqual({
      transport: 'local',
    })
  })

  test('生产环境禁止 local：本地词表不是内容安全审核，不静默兜底', () => {
    expect(() =>
      loadContentModerationEnv({ CONTENT_MODERATION_TRANSPORT: 'local' }, 'production'),
    ).toThrow(/CONTENT_MODERATION_TRANSPORT/)
    // `NODE_ENV` 未显式传参时取 `source.NODE_ENV`。
    expect(() =>
      loadContentModerationEnv({ CONTENT_MODERATION_TRANSPORT: 'local', NODE_ENV: 'production' }),
    ).toThrow(/NODE_ENV=production/)
    // 大小写 / 两侧空白变体同样按生产处理：最后一道护栏不能因为拼写就失效。
    for (const nodeEnv of ['Production', 'PRODUCTION', ' production '] as const) {
      expect(() =>
        loadContentModerationEnv({ CONTENT_MODERATION_TRANSPORT: 'local' }, nodeEnv),
      ).toThrow(/NODE_ENV=production/)
    }
  })

  test('transport 无默认值：缺失或非法值都直接失败', () => {
    expect(() => loadContentModerationEnv({})).toThrow(/CONTENT_MODERATION_TRANSPORT/)
    expect(() => loadContentModerationEnv({ CONTENT_MODERATION_TRANSPORT: 'stub' })).toThrow(
      /CONTENT_MODERATION_TRANSPORT/,
    )
    expect(() => loadContentModerationEnv({ CONTENT_MODERATION_TRANSPORT: ' tencent' })).toThrow(
      /CONTENT_MODERATION_TRANSPORT/,
    )
  })

  test('tencent 八项必填，缺任一项都失败（错误信息只报变量名）', () => {
    const complete = {
      CONTENT_MODERATION_TRANSPORT: 'tencent',
      TENCENT_CLOUD_SECRET_ID: 'secret-id-value',
      TENCENT_CLOUD_SECRET_KEY: 'secret-key-value',
      TENCENT_TMS_BIZ_TYPE: 'tms-biz',
      TENCENT_IMS_BIZ_TYPE: 'ims-biz',
      TENCENT_TMS_CHAT_BIZ_TYPE: 'tms-chat-biz',
      TENCENT_IMS_CHAT_BIZ_TYPE: 'ims-chat-biz',
      TENCENT_TMS_UGC_BIZ_TYPE: 'tms-ugc-biz',
      TENCENT_IMS_UGC_BIZ_TYPE: 'ims-ugc-biz',
    }
    expect(loadContentModerationEnv(complete)).toEqual({
      transport: 'tencent',
      secretId: 'secret-id-value',
      secretKey: 'secret-key-value',
      tmsBizType: 'tms-biz',
      imsBizType: 'ims-biz',
      tmsChatBizType: 'tms-chat-biz',
      imsChatBizType: 'ims-chat-biz',
      tmsUgcBizType: 'tms-ugc-biz',
      imsUgcBizType: 'ims-ugc-biz',
      region: DEFAULT_TENCENT_CLOUD_REGION,
    })

    for (const key of [
      'TENCENT_CLOUD_SECRET_ID',
      'TENCENT_CLOUD_SECRET_KEY',
      'TENCENT_TMS_BIZ_TYPE',
      'TENCENT_IMS_BIZ_TYPE',
      'TENCENT_TMS_CHAT_BIZ_TYPE',
      'TENCENT_IMS_CHAT_BIZ_TYPE',
      'TENCENT_TMS_UGC_BIZ_TYPE',
      'TENCENT_IMS_UGC_BIZ_TYPE',
    ] as const) {
      const source: Record<string, string | undefined> = { ...complete, [key]: ' ' }
      let message = ''
      try {
        loadContentModerationEnv(source)
      } catch (error) {
        message = (error as Error).message
      }
      // 必须点名「缺的是哪一个」：只报一句「六个都要配」的话，删掉任一变量的校验这个断言仍会通过。
      expect(message).toContain(`缺少 ${key}。`)
      // 密钥值绝不进错误消息（错误信息可能进日志/告警）。
      expect(message).not.toContain('secret-key-value')
      expect(message).not.toContain('secret-id-value')
    }

    // 同时缺两项时两项都要点名。
    expect(() =>
      loadContentModerationEnv({
        ...complete,
        TENCENT_TMS_BIZ_TYPE: ' ',
        TENCENT_IMS_BIZ_TYPE: ' ',
      }),
    ).toThrow(/缺少 TENCENT_TMS_BIZ_TYPE \/ TENCENT_IMS_BIZ_TYPE。/)
  })

  test('chat BizType 必须与商品 BizType 不同（禁止复用商品策略号）', () => {
    const complete = {
      CONTENT_MODERATION_TRANSPORT: 'tencent',
      TENCENT_CLOUD_SECRET_ID: 'secret-id-value',
      TENCENT_CLOUD_SECRET_KEY: 'secret-key-value',
      TENCENT_TMS_BIZ_TYPE: 'tms-biz',
      TENCENT_IMS_BIZ_TYPE: 'ims-biz',
      TENCENT_TMS_CHAT_BIZ_TYPE: 'tms-biz',
      TENCENT_IMS_CHAT_BIZ_TYPE: 'ims-chat-biz',
      TENCENT_TMS_UGC_BIZ_TYPE: 'tms-ugc-biz',
      TENCENT_IMS_UGC_BIZ_TYPE: 'ims-ugc-biz',
    }
    expect(() => loadContentModerationEnv(complete)).toThrow(
      /TENCENT_TMS_CHAT_BIZ_TYPE 必须与 TENCENT_TMS_BIZ_TYPE 不同/,
    )

    // 图片同理：聊天图片不能复用商品 IMS 策略号（#694 M1 图片批次）。
    expect(() =>
      loadContentModerationEnv({
        ...complete,
        TENCENT_TMS_CHAT_BIZ_TYPE: 'tms-chat',
        TENCENT_IMS_CHAT_BIZ_TYPE: 'ims-biz',
      }),
    ).toThrow(/TENCENT_IMS_CHAT_BIZ_TYPE 必须与 TENCENT_IMS_BIZ_TYPE 不同/)

    // 评价图片（公开 UGC 图片）也不能复用商品或聊天图片策略号（#694 M5c）。
    expect(() =>
      loadContentModerationEnv({
        ...complete,
        TENCENT_TMS_CHAT_BIZ_TYPE: 'tms-chat',
        TENCENT_IMS_UGC_BIZ_TYPE: 'ims-biz',
      }),
    ).toThrow(/TENCENT_IMS_UGC_BIZ_TYPE 必须与商品、聊天图片策略号都不同/)
    expect(() =>
      loadContentModerationEnv({
        ...complete,
        TENCENT_TMS_CHAT_BIZ_TYPE: 'tms-chat',
        TENCENT_IMS_UGC_BIZ_TYPE: 'ims-chat-biz',
      }),
    ).toThrow(/TENCENT_IMS_UGC_BIZ_TYPE 必须与商品、聊天图片策略号都不同/)
  })

  test('值两侧空白被 trim，region 可覆盖且默认 ap-guangzhou', () => {
    const env = loadContentModerationEnv({
      CONTENT_MODERATION_TRANSPORT: 'tencent',
      TENCENT_CLOUD_SECRET_ID: ' id ',
      TENCENT_CLOUD_SECRET_KEY: ' key ',
      TENCENT_TMS_BIZ_TYPE: ' tms ',
      TENCENT_IMS_BIZ_TYPE: ' ims ',
      TENCENT_TMS_CHAT_BIZ_TYPE: ' chat ',
      TENCENT_IMS_CHAT_BIZ_TYPE: ' ims-chat ',
      TENCENT_TMS_UGC_BIZ_TYPE: ' ugc ',
      TENCENT_IMS_UGC_BIZ_TYPE: ' ims-ugc ',
      TENCENT_CLOUD_REGION: ' ap-shanghai ',
    })
    expect(env).toEqual({
      transport: 'tencent',
      secretId: 'id',
      secretKey: 'key',
      tmsBizType: 'tms',
      imsBizType: 'ims',
      tmsChatBizType: 'chat',
      imsChatBizType: 'ims-chat',
      tmsUgcBizType: 'ugc',
      imsUgcBizType: 'ims-ugc',
      region: 'ap-shanghai',
    })
  })
})

describe('loadEmbeddingEnv', () => {
  test('stub 不需要任何上游配置，也不带密钥字段', () => {
    expect(loadEmbeddingEnv({ EMBEDDING_TRANSPORT: 'stub' }, 'development')).toEqual({
      transport: 'stub',
    })
    expect(loadEmbeddingEnv({ EMBEDDING_TRANSPORT: 'stub' }, 'test')).toEqual({ transport: 'stub' })
  })

  test('生产环境禁止 stub：确定性假向量会产出看似合理的召回', () => {
    expect(() => loadEmbeddingEnv({ EMBEDDING_TRANSPORT: 'stub' }, 'production')).toThrow(
      /NODE_ENV=production/,
    )
    expect(() => loadEmbeddingEnv({ EMBEDDING_TRANSPORT: 'stub', NODE_ENV: 'production' })).toThrow(
      /NODE_ENV=production/,
    )
    for (const nodeEnv of ['Production', 'PRODUCTION', ' production '] as const) {
      expect(() => loadEmbeddingEnv({ EMBEDDING_TRANSPORT: 'stub' }, nodeEnv)).toThrow(
        /NODE_ENV=production/,
      )
    }
  })

  test('live 三项齐全时返回 baseUrl / apiKey / model（值两侧空白被 trim）', () => {
    expect(
      loadEmbeddingEnv({
        EMBEDDING_TRANSPORT: 'live',
        EMBEDDING_BASE_URL: ' https://api.example.com/v1 ',
        EMBEDDING_API_KEY: ' sk-not-a-real-key ',
        EMBEDDING_MODEL: ' text-embedding-3-small ',
      }),
    ).toEqual({
      transport: 'live',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-not-a-real-key',
      model: 'text-embedding-3-small',
    })
  })

  test('live 缺任一项都失败，错误信息点名缺的变量且不回显密钥', () => {
    const complete: Record<string, string | undefined> = {
      EMBEDDING_TRANSPORT: 'live',
      EMBEDDING_BASE_URL: 'https://api.example.com/v1',
      EMBEDDING_API_KEY: 'sk-not-a-real-key',
      EMBEDDING_MODEL: 'text-embedding-3-small',
    }

    for (const key of ['EMBEDDING_BASE_URL', 'EMBEDDING_API_KEY', 'EMBEDDING_MODEL'] as const) {
      let message = ''
      try {
        // 空白与缺失等价：`'   '` 这种"看着配了其实是空白"的配置必须在启动期就被拒绝。
        loadEmbeddingEnv({ ...complete, [key]: '   ' })
      } catch (error) {
        message = (error as Error).message
      }
      expect(message).toContain(`缺少 ${key}。`)
      expect(message).not.toContain('sk-not-a-real-key')
    }

    expect(() => loadEmbeddingEnv({ ...complete, EMBEDDING_MODEL: undefined })).toThrow(
      /EMBEDDING_MODEL/,
    )
  })

  test('transport 无默认值：缺失 / 空串 / 非法取值都失败', () => {
    expect(() => loadEmbeddingEnv({})).toThrow(/必须显式设置/)
    expect(() => loadEmbeddingEnv({ EMBEDDING_TRANSPORT: '' })).toThrow(/必须显式设置/)
    expect(() => loadEmbeddingEnv({ EMBEDDING_TRANSPORT: 'stub ' })).toThrow(/必须显式设置/)
    expect(() => loadEmbeddingEnv({ EMBEDDING_TRANSPORT: 'local' })).toThrow(/必须显式设置/)
  })
})

describe('loadRecommendationEmbeddingModel（#524：api 读侧模型）', () => {
  test('live 必须显式给 EMBEDDING_MODEL，缺失即启动失败；不需要上游密钥', () => {
    expect(() =>
      loadRecommendationEmbeddingModel(
        { EMBEDDING_TRANSPORT: 'live', VISUAL_EMBEDDING_MODEL: 'qwen-vl-embedding' },
        'production',
      ),
    ).toThrow('EMBEDDING_TRANSPORT=live 缺少 EMBEDDING_MODEL')
    expect(
      loadRecommendationEmbeddingModel(
        { EMBEDDING_TRANSPORT: 'live', EMBEDDING_MODEL: ' qwen3.7-text-embedding ' },
        'production',
      ),
    ).toEqual({ model: 'qwen3.7-text-embedding' })
  })

  test('stub 与 worker 的 stub 写入同名；未设置 transport 不静默回退', () => {
    expect(loadRecommendationEmbeddingModel({ EMBEDDING_TRANSPORT: 'stub' }, 'test')).toEqual({
      model: STUB_EMBEDDING_MODEL,
    })
    expect(() => loadRecommendationEmbeddingModel({}, 'test')).toThrow('EMBEDDING_TRANSPORT')
  })
})

describe('loadWechatEnv 的 WECHAT_QR_ENV_VERSION（#197）', () => {
  const live = (extra: Record<string, string>) =>
    loadWechatEnv({
      WECHAT_TRANSPORT: 'live',
      WECHAT_APPID: 'wx123',
      WECHAT_APP_SECRET: 's',
      ...extra,
    })

  test('缺省 release（官方默认，要求小程序已发布）', () => {
    expect(live({})).toEqual({
      transport: 'live',
      appid: 'wx123',
      appSecret: 's',
      qrEnvVersion: 'release',
    })
  })

  test('trial / develop 可显式指定；空白视为未设置', () => {
    expect(live({ WECHAT_QR_ENV_VERSION: 'trial' })).toMatchObject({ qrEnvVersion: 'trial' })
    expect(live({ WECHAT_QR_ENV_VERSION: 'develop' })).toMatchObject({ qrEnvVersion: 'develop' })
    expect(live({ WECHAT_QR_ENV_VERSION: '  ' })).toMatchObject({ qrEnvVersion: 'release' })
  })

  test('拼错的版本名在启动时就炸，而不是等第一次扫码', () => {
    expect(() => live({ WECHAT_QR_ENV_VERSION: 'dev' })).toThrow('WECHAT_QR_ENV_VERSION')
  })

  test('设置即校验：off / stub 下的非法取值同样启动失败', () => {
    expect(() => loadWechatEnv({ WECHAT_TRANSPORT: 'off', WECHAT_QR_ENV_VERSION: 'dev' })).toThrow(
      'WECHAT_QR_ENV_VERSION',
    )
    expect(() => loadWechatEnv({ WECHAT_TRANSPORT: 'stub', WECHAT_QR_ENV_VERSION: 'dev' })).toThrow(
      'WECHAT_QR_ENV_VERSION',
    )
  })
})

describe('loadServerEnv 的 S3_VIRTUAL_HOSTED_STYLE', () => {
  const base = {
    DATABASE_URL: 'postgres://fish:fish@localhost:5432/fish',
    WEB_ORIGIN: 'http://localhost:5174',
    S3_ENDPOINT: 'http://localhost:9000',
    S3_REGION: 'us-east-1',
    S3_ACCESS_KEY_ID: 'fish',
    S3_SECRET_ACCESS_KEY: 'fish-secret',
    S3_BUCKET: 'fish',
    S3_PUBLIC_URL: 'http://localhost:9000/fish',
  }

  test('未设置时为路径风格（false）', () => {
    expect(loadServerEnv(base).S3_VIRTUAL_HOSTED_STYLE).toBe(false)
  })

  const cos = {
    ...base,
    S3_ENDPOINT: 'https://fish-1250000000.cos.ap-guangzhou.myqcloud.com',
    S3_BUCKET: 'fish-1250000000',
  }

  test('true 开启虚拟主机风格', () => {
    expect(loadServerEnv({ ...cos, S3_VIRTUAL_HOSTED_STYLE: 'true' }).S3_VIRTUAL_HOSTED_STYLE).toBe(
      true,
    )
  })

  test('true 时 S3_ENDPOINT 不是桶域名则启动失败', () => {
    expect(() =>
      loadServerEnv({
        ...cos,
        S3_ENDPOINT: 'https://cos.ap-guangzhou.myqcloud.com',
        S3_VIRTUAL_HOSTED_STYLE: 'true',
      }),
    ).toThrow('S3_ENDPOINT')
  })

  test('非 true / false 的值启动失败', () => {
    expect(() => loadServerEnv({ ...base, S3_VIRTUAL_HOSTED_STYLE: 'yes' })).toThrow(
      'S3_VIRTUAL_HOSTED_STYLE',
    )
  })
})

describe('loadMailTransportEnv 的 smtp', () => {
  const complete = {
    MAIL_TRANSPORT: 'smtp',
    SMTP_HOST: 'smtp.example.com',
    SMTP_USER: 'noreply@example.com',
    SMTP_PASS: 'not-a-real-password',
    SMTP_FROM: '鱼小应 <noreply@example.com>',
  }

  test('必填项齐全时端口默认 465、默认隐式 TLS', () => {
    expect(loadMailTransportEnv(complete)).toEqual({
      transport: 'smtp',
      smtp: {
        host: 'smtp.example.com',
        port: 465,
        secure: true,
        user: 'noreply@example.com',
        pass: 'not-a-real-password',
        from: '鱼小应 <noreply@example.com>',
      },
    })
  })

  test('SMTP_PORT / SMTP_SECURE 可显式覆盖', () => {
    const env = loadMailTransportEnv({
      ...complete,
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: '2525',
      SMTP_SECURE: 'false',
    })
    expect(env).toMatchObject({ smtp: { host: '127.0.0.1', port: 2525, secure: false } })
  })

  test('缺任一必填项都启动失败，错误只报变量名、不回显口令', () => {
    for (const key of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'] as const) {
      let message = ''
      try {
        loadMailTransportEnv({ ...complete, [key]: key === 'SMTP_PASS' ? '' : '  ' })
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }
      expect(message).toContain(key)
      expect(message).not.toContain('not-a-real-password')
    }
  })

  test('端口 / SMTP_SECURE 取值非法时启动失败', () => {
    expect(() => loadMailTransportEnv({ ...complete, SMTP_PORT: '465abc' })).toThrow('SMTP_PORT')
    expect(() => loadMailTransportEnv({ ...complete, SMTP_PORT: '70000' })).toThrow('SMTP_PORT')
    expect(() => loadMailTransportEnv({ ...complete, SMTP_SECURE: 'ssl' })).toThrow('SMTP_SECURE')
  })

  test('SMTP_SECURE=false 只允许回环主机（不依赖 NODE_ENV，口令不明文出网）', () => {
    expect(() => loadMailTransportEnv({ ...complete, SMTP_SECURE: 'false' })).toThrow(
      'SMTP_SECURE=false',
    )
  })
})

describe('loadSubscribeMessageTemplatesEnv（#462）', () => {
  // addtemplate 返回的 priTmplId 形状：43 位 base64url
  const CHAT = 'dfuovKQoKXQJzo5t3ayKnQvW1ZunS8pwB7X0ZoZzzF8'
  const TX = '31NYOZH2qjoGUp93gRTy3RhOON5fW_RxoOgVHyUex4M'
  const REVIEW = 'mskwaeWwNkJnu9_qG_7sBrh50Qe2pvr5URzQa2vgfVo'

  test('三个都配齐时原样读出（键名是小写的 chat / tx / review）', () => {
    expect(
      loadSubscribeMessageTemplatesEnv({
        WECHAT_SUBSCRIBE_TMPL_CHAT: CHAT,
        WECHAT_SUBSCRIBE_TMPL_TX: TX,
        WECHAT_SUBSCRIBE_TMPL_REVIEW: REVIEW,
      }),
    ).toEqual({ chat: CHAT, tx: TX, review: REVIEW })
  })

  test('未设置 / 空串 / 纯空白都等于「未开通」（null），启动不失败', () => {
    expect(loadSubscribeMessageTemplatesEnv({})).toEqual({ chat: null, tx: null, review: null })
    expect(
      loadSubscribeMessageTemplatesEnv({
        WECHAT_SUBSCRIBE_TMPL_CHAT: '   ',
        WECHAT_SUBSCRIBE_TMPL_TX: '',
      }),
    ).toEqual({ chat: null, tx: null, review: null })
  })

  test('两侧空白被 trim（复制粘贴最常见的脏数据）', () => {
    expect(
      loadSubscribeMessageTemplatesEnv({ WECHAT_SUBSCRIBE_TMPL_CHAT: ` ${CHAT}\t` }).chat,
    ).toBe(CHAT)
  })

  test('形状不对时启动失败，错误只报变量名、不回显值', () => {
    // 短路（长度不足）、含中文（手抄占位符）、含空格、含 `!` 都不合法
    for (const bad of [
      'short',
      '模板ID含中文占位xxxxxxxxxx',
      'dfuovKQoKXQJ zo5t3ayKnQvW1ZunS8pwB7X0ZoZzzF8',
      'dfuovKQoKXQJzo5t3ayKnQvW1ZunS8pwB7X0ZoZzzF8!',
    ]) {
      let message = ''
      try {
        loadSubscribeMessageTemplatesEnv({ WECHAT_SUBSCRIBE_TMPL_TX: bad })
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }
      expect(message).toContain('WECHAT_SUBSCRIBE_TMPL_TX')
      // 非法值本身不进错误信息（与其它加载器同一口径）
      expect(message).not.toContain(bad.trim())
    }
  })
})

describe('loadRecommendationRateLimitEnv（#643 IP 档覆盖）', () => {
  test('未配置时全部为 null，由 API 侧回退契约默认值', () => {
    expect(loadRecommendationRateLimitEnv({})).toEqual({
      eventCapacity: null,
      eventRefillPerSecond: null,
      feedCapacity: null,
      feedRefillPerSecond: null,
      feedIpCapacity: null,
      feedIpRefillPerSecond: null,
    })
  })

  test('IP 档的容量与补充速率都从环境变量读取（覆盖契约默认 300 / 20）', () => {
    expect(
      loadRecommendationRateLimitEnv({
        RECOMMENDATION_FEED_IP_RATE_LIMIT_CAPACITY: '2',
        RECOMMENDATION_FEED_IP_RATE_LIMIT_REFILL_PER_SECOND: '0.001',
      }),
    ).toMatchObject({ feedIpCapacity: 2, feedIpRefillPerSecond: 0.001 })
  })

  test('非法值直接抛，错误只报变量名、不回显值', () => {
    let message = ''
    try {
      loadRecommendationRateLimitEnv({ RECOMMENDATION_FEED_IP_RATE_LIMIT_CAPACITY: '0' })
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    expect(message).toContain('RECOMMENDATION_FEED_IP_RATE_LIMIT_CAPACITY')
    expect(message).not.toContain('0')
  })
})

describe('loadCdnPurgeEnv（#509 CDN 缓存刷新）', () => {
  test('未配置 / 空串等价于 none：删除后不发外部请求', () => {
    expect(loadCdnPurgeEnv({})).toEqual({ transport: 'none' })
    expect(loadCdnPurgeEnv({ CDN_PURGE_TRANSPORT: '  ' })).toEqual({ transport: 'none' })
  })

  test('edgeone 三项齐全时返回 zoneId 与密钥（值两侧空白被 trim）', () => {
    expect(
      loadCdnPurgeEnv({
        CDN_PURGE_TRANSPORT: 'edgeone',
        EDGEONE_ZONE_ID: ' zone-3wwbkh30yyhh ',
        TENCENT_CLOUD_SECRET_ID: ' id ',
        TENCENT_CLOUD_SECRET_KEY: ' key ',
      }),
    ).toEqual({
      transport: 'edgeone',
      zoneId: 'zone-3wwbkh30yyhh',
      secretId: 'id',
      secretKey: 'key',
    })
  })

  test('edgeone 缺任一项都启动失败，错误只报变量名、不回显密钥', () => {
    const complete = {
      CDN_PURGE_TRANSPORT: 'edgeone',
      EDGEONE_ZONE_ID: 'zone-3wwbkh30yyhh',
      TENCENT_CLOUD_SECRET_ID: 'secret-id-value',
      TENCENT_CLOUD_SECRET_KEY: 'secret-key-value',
    }
    for (const key of [
      'EDGEONE_ZONE_ID',
      'TENCENT_CLOUD_SECRET_ID',
      'TENCENT_CLOUD_SECRET_KEY',
    ] as const) {
      expect(() => loadCdnPurgeEnv({ ...complete, [key]: undefined })).toThrow(new RegExp(key))
    }
    let message = ''
    try {
      loadCdnPurgeEnv({ CDN_PURGE_TRANSPORT: 'edgeone' })
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    expect(message).toContain('EDGEONE_ZONE_ID')
    expect(message).not.toContain(complete.TENCENT_CLOUD_SECRET_ID)
    expect(message).not.toContain(complete.TENCENT_CLOUD_SECRET_KEY)
  })

  test('写错取值显式失败，不静默退化为 none', () => {
    expect(() => loadCdnPurgeEnv({ CDN_PURGE_TRANSPORT: 'EdgeOne' })).toThrow(/CDN_PURGE_TRANSPORT/)
  })
})

describe('loadMinMiniappVersionEnv（小程序最低版本保险丝）', () => {
  test('未配置或空白时返回 null（默认不拦截）', () => {
    expect(loadMinMiniappVersionEnv({})).toBeNull()
    expect(loadMinMiniappVersionEnv({ MIN_MINIAPP_VERSION: '   ' })).toBeNull()
  })

  test('合法三段 SemVer 被 trim 后返回', () => {
    expect(loadMinMiniappVersionEnv({ MIN_MINIAPP_VERSION: ' 1.2.0 ' })).toBe('1.2.0')
  })

  test('非法格式启动即失败，且不回显配置值', () => {
    for (const invalid of ['v9.8.7', '9.8.7-rc.1', '9.8', '01.2.3', 'latest']) {
      let message = ''
      try {
        loadMinMiniappVersionEnv({ MIN_MINIAPP_VERSION: invalid })
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }
      expect(message).toContain('MIN_MINIAPP_VERSION')
      expect(message).not.toContain(invalid)
    }
  })
})
