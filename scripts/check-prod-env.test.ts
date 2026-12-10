import { describe, expect, test } from 'bun:test'
import { type EnvRecord, parseEnvContent, validateProdEnv } from './check-prod-env'

function validSharedEnv(): EnvRecord {
  return {
    DATABASE_URL: 'postgres://fish:secret@127.0.0.1:5432/fish',
    API_PORT: '3000',
    WEB_ORIGIN: 'https://fish.example.com',
    LISTING_LOOKUP_TRUSTED_PROXY_IP: '127.0.0.1',
    S3_ENDPOINT: 'https://example-bucket.cos.ap-guangzhou.myqcloud.com',
    S3_REGION: 'ap-guangzhou',
    S3_ACCESS_KEY_ID: 'cos-key-id',
    S3_SECRET_ACCESS_KEY: 'cos-secret-key',
    S3_BUCKET: 'example-bucket',
    S3_PUBLIC_URL: 'https://s3.fish.example.com',
    S3_VIRTUAL_HOSTED_STYLE: 'true',
    EMBEDDING_TRANSPORT: 'live',
    EMBEDDING_BASE_URL: 'https://api.example.com/v1',
    EMBEDDING_API_KEY: 'sk-embed-real',
    EMBEDDING_MODEL: 'text-embedding-v4',
    VISUAL_EMBEDDING_TRANSPORT: 'live',
    VISUAL_EMBEDDING_BASE_URL: 'https://dashscope.aliyuncs.com/api/v1',
    VISUAL_EMBEDDING_API_KEY: 'sk-visual-real',
    VISUAL_EMBEDDING_MODEL: 'qwen3-vl-embedding',
    CDN_PURGE_TRANSPORT: 'edgeone',
    EDGEONE_ZONE_ID: 'zone-example',
  }
}

function validApiOnlyEnv(): EnvRecord {
  return {
    MAIL_TRANSPORT: 'smtp',
    SMTP_HOST: 'smtp.feishu.cn',
    SMTP_PORT: '465',
    SMTP_SECURE: 'true',
    SMTP_USER: 'noreply@yuxiaoyingai.com',
    SMTP_PASS: 'feishu-app-password-real',
    SMTP_FROM: '鱼小应 <noreply@yuxiaoyingai.com>',
    MEETUP_TOKEN_SECRET: 'a'.repeat(64),
    AI_POLISH_TRANSPORT: 'live',
    AI_POLISH_BASE_URL: 'https://api.deepseek.com',
    AI_POLISH_API_KEY: 'sk-ai-real',
    AI_POLISH_MODEL: 'DeepSeek-V4.1-Flash',
    WECHAT_TRANSPORT: 'live',
    WECHAT_APPID: 'wx61b67a115826647e',
    WECHAT_APP_SECRET: 'wx-secret-real',
  }
}

function validTencentEnv(): EnvRecord {
  return {
    CONTENT_MODERATION_TRANSPORT: 'tencent',
    TENCENT_CLOUD_SECRET_ID: 'AKID-real',
    TENCENT_CLOUD_SECRET_KEY: 'secret-real',
    TENCENT_TMS_BIZ_TYPE: 'tms-listing',
    TENCENT_IMS_BIZ_TYPE: 'ims-listing',
    TENCENT_TMS_CHAT_BIZ_TYPE: 'tms-chat',
    TENCENT_IMS_CHAT_BIZ_TYPE: 'ims-chat',
    TENCENT_TMS_UGC_BIZ_TYPE: 'tms-ugc',
    TENCENT_IMS_UGC_BIZ_TYPE: 'ims-ugc',
  }
}

describe('parseEnvContent', () => {
  test('parses comments, quotes, escaped quotes, export prefix, and CRLF', () => {
    const parsed = parseEnvContent(
      [
        '# comment',
        'export FOO=bar',
        'SMTP_FROM="鱼小应 <noreply@example.com>"\r',
        "SINGLE='keep $literal'",
        'ESCAPED="a\\"b\\\\c"',
      ].join('\n'),
    )
    expect(parsed).toEqual({
      FOO: 'bar',
      SMTP_FROM: '鱼小应 <noreply@example.com>',
      SINGLE: 'keep $literal',
      ESCAPED: 'a"b\\c',
    })
  })
})

describe('validateProdEnv', () => {
  test('passes when API, Worker, and Tencent production configs are complete', () => {
    const result = validateProdEnv({
      shared: validSharedEnv(),
      apiOnly: validApiOnlyEnv(),
      tencent: validTencentEnv(),
    })
    expect(result.ok).toBe(true)
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
  })

  test('warns instead of blocking when VISUAL_EMBEDDING_TRANSPORT=stub without NODE_ENV=production', () => {
    const result = validateProdEnv({
      shared: {
        ...validSharedEnv(),
        VISUAL_EMBEDDING_TRANSPORT: 'stub',
        VISUAL_EMBEDDING_BASE_URL: undefined,
        VISUAL_EMBEDDING_API_KEY: undefined,
        VISUAL_EMBEDDING_MODEL: undefined,
      },
      apiOnly: validApiOnlyEnv(),
      tencent: validTencentEnv(),
    })
    expect(result.ok).toBe(true)
    expect(result.warnings.some((w) => w.includes('VISUAL_EMBEDDING_TRANSPORT=stub'))).toBe(true)
  })

  test('catches placeholder secrets, non-production transports, and missing Tencent BizTypes', () => {
    const result = validateProdEnv({
      shared: {
        ...validSharedEnv(),
        WEB_ORIGIN: 'http://yuxiaoyingai.com/',
        EMBEDDING_TRANSPORT: 'stub',
      },
      apiOnly: {
        ...validApiOnlyEnv(),
        MAIL_TRANSPORT: 'outbox',
        MEETUP_TOKEN_SECRET: 'dev-only-meetup-secret-0123456789abcdef',
        AI_POLISH_TRANSPORT: 'stub',
        WECHAT_TRANSPORT: 'stub',
      },
      tencent: {
        ...validTencentEnv(),
        TENCENT_IMS_UGC_BIZ_TYPE: '',
      },
    })

    expect(result.ok).toBe(false)
    const joined = result.errors.join('\n')
    expect(joined).toContain('WEB_ORIGIN')
    expect(joined).toContain('MAIL_TRANSPORT=outbox')
    expect(joined).toContain('MEETUP_TOKEN_SECRET')
    expect(joined).toContain('AI_POLISH_TRANSPORT=stub')
    expect(joined).toContain('WECHAT_TRANSPORT=stub')
    expect(joined).toContain('TENCENT_IMS_UGC_BIZ_TYPE')
    expect(joined).toContain('EMBEDDING_TRANSPORT=stub')
  })

  test('detects API/Worker EMBEDDING_MODEL mismatch', () => {
    const result = validateProdEnv({
      shared: validSharedEnv(),
      apiOnly: {
        ...validApiOnlyEnv(),
        EMBEDDING_MODEL: 'other-model',
      },
      tencent: validTencentEnv(),
    })

    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.includes('EMBEDDING_MODEL 不一致'))).toBe(true)
  })

  test('catches malformed MIN_MINIAPP_VERSION before deployment', () => {
    const result = validateProdEnv({
      shared: {
        ...validSharedEnv(),
        MIN_MINIAPP_VERSION: 'v1.2.0-rc.1',
      },
      apiOnly: validApiOnlyEnv(),
      tencent: validTencentEnv(),
    })

    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.includes('MIN_MINIAPP_VERSION'))).toBe(true)
  })
})
