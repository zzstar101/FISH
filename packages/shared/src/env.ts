import { z } from 'zod'

const ServerEnvSchema = z
  .object({
    DATABASE_URL: z.string().min(1),
    API_PORT: z.coerce.number().int().positive().default(3000),
    WEB_ORIGIN: z.string().min(1),
    S3_ENDPOINT: z.string().min(1),
    S3_REGION: z.string().min(1),
    S3_ACCESS_KEY_ID: z.string().min(1),
    S3_SECRET_ACCESS_KEY: z.string().min(1),
    S3_BUCKET: z.string().min(1),
    S3_PUBLIC_URL: z.string().min(1),
    // 腾讯云 COS（含轻量对象存储）只接受虚拟主机风格（桶名在域名里），路径风格请求直接被拒。
    // 为 `true` 时 `S3_ENDPOINT` 必须是桶域名本身（如 `https://<bucket>.cos.<region>.myqcloud.com`）：
    // Bun 在该模式下不再把桶名拼进 URL。只认 `true` / `false`，拼错直接启动失败。
    S3_VIRTUAL_HOSTED_STYLE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
  })
  .superRefine((env, ctx) => {
    // 开了虚拟主机风格却把 S3_ENDPOINT 写成地域域名，Bun 会把请求签到没有桶的域名上——启动期拦下。
    if (!env.S3_VIRTUAL_HOSTED_STYLE) return
    let hostname = ''
    try {
      hostname = new URL(env.S3_ENDPOINT).hostname
    } catch {
      // 留空：下面统一报错。
    }
    if (!hostname.startsWith(`${env.S3_BUCKET}.`)) {
      ctx.addIssue({
        code: 'custom',
        path: ['S3_ENDPOINT'],
        message: 'S3_VIRTUAL_HOSTED_STYLE=true 时必须是桶域名本身（<S3_BUCKET>.<存储域名>）',
      })
    }
  })

export type ServerEnv = z.infer<typeof ServerEnvSchema>

/**
 * 服务端（api / worker）启动时统一校验环境变量，缺项直接失败而不是带病运行。
 */
export function loadServerEnv(source: Record<string, string | undefined> = process.env): ServerEnv {
  const result = ServerEnvSchema.safeParse(source)
  if (!result.success) {
    const detail = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n')
    throw new Error(`环境变量校验失败（参考 .env.example）：\n${detail}`)
  }
  return result.data
}

/**
 * API 专属邮件投递配置（#68 评审二轮 P1-2）。
 *
 * `MAIL_TRANSPORT` **无默认值**：部署层必须显式声明 `outbox` / `resend` / `smtp`，
 * 忘记注入不会静默降级成 dev 投递。选 `resend` 时 Resend 两项必须齐全；选 `smtp` 时
 * `SMTP_HOST` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` 必须齐全。
 * 只在 API 进程校验（worker 不发邮件），避免邮件密钥扩散到 worker。
 */
export type MailTransportEnv =
  | { transport: 'outbox' }
  | { transport: 'resend'; resendApiKey: string; resendFrom: string }
  | { transport: 'smtp'; smtp: SmtpEnv }

/**
 * SMTP 投递配置。`secure=true` 是隐式 TLS（如 465，连接即握手），不支持 STARTTLS。
 * `secure=false` 走明文 TCP（口令也明文），只允许连回环地址（本机测试用）：护栏不依赖 `NODE_ENV`
 * ——生产部署路径不设置它（见 docs/deployment.md §4），按主机判定才拦得住明文口令出网。
 */
export type SmtpEnv = {
  host: string
  port: number
  secure: boolean
  user: string
  pass: string
  /** 发件人，如 `鱼小应 <noreply@example.com>`；格式由 transport 装配时校验。 */
  from: string
}

function loadSmtpEnv(source: Record<string, string | undefined>): SmtpEnv {
  // 与 AI_POLISH 同口径：trim 后判空，全空白等于没配。口令不 trim（可能合法地含空格），只判空。
  const host = source.SMTP_HOST?.trim()
  const user = source.SMTP_USER?.trim()
  const pass = source.SMTP_PASS
  const from = source.SMTP_FROM?.trim()
  if (!host || !user || !pass || !from) {
    throw new Error(
      '环境变量校验失败：MAIL_TRANSPORT=smtp 必须同时配置 SMTP_HOST / SMTP_USER / SMTP_PASS / SMTP_FROM',
    )
  }
  const rawPort = source.SMTP_PORT?.trim() || '465'
  const port = Number(rawPort)
  if (!/^\d+$/.test(rawPort) || port < 1 || port > 65535) {
    throw new Error('环境变量校验失败：SMTP_PORT 必须是 1-65535 的整数（默认 465）')
  }
  const rawSecure = source.SMTP_SECURE?.trim() || 'true'
  if (rawSecure !== 'true' && rawSecure !== 'false') {
    throw new Error('环境变量校验失败：SMTP_SECURE 只能是 true 或 false（默认 true，隐式 TLS）')
  }
  const secure = rawSecure === 'true'
  if (!secure && !['127.0.0.1', '::1', 'localhost'].includes(host.toLowerCase())) {
    throw new Error(
      '环境变量校验失败：SMTP_SECURE=false 只允许 SMTP_HOST 为回环地址（口令会明文传输）',
    )
  }
  return { host, port, secure, user, pass, from }
}

export function loadMailTransportEnv(
  source: Record<string, string | undefined> = process.env,
): MailTransportEnv {
  const mode = source.MAIL_TRANSPORT
  if (mode === 'outbox') return { transport: 'outbox' }
  if (mode === 'smtp') return { transport: 'smtp', smtp: loadSmtpEnv(source) }
  if (mode === 'resend') {
    const apiKey = source.RESEND_API_KEY
    const from = source.RESEND_FROM
    if (!apiKey || !from) {
      throw new Error(
        '环境变量校验失败：MAIL_TRANSPORT=resend 必须同时配置 RESEND_API_KEY 与 RESEND_FROM',
      )
    }
    return { transport: 'resend', resendApiKey: apiKey, resendFrom: from }
  }
  throw new Error(
    '环境变量校验失败：MAIL_TRANSPORT 必须显式设置为 outbox / resend / smtp（不允许静默降级投递）',
  )
}

/**
 * API 专属面交码签名密钥（#70）。
 *
 * 6 位码与 QR token 在 DB 里只存带此密钥的 HMAC，明文不落库。参照 `MAIL_TRANSPORT`
 * 的同一拆分原则**不进共享 ServerEnv**：worker 不做 HMAC，高敏感密钥不扩散到
 * 不需要它的进程。强度下限 32 字符——泄漏等同可离线伪造任意面交码，与数据库同等敏感。
 */
export type MeetupTokenEnv = { MEETUP_TOKEN_SECRET: string }

export function loadMeetupTokenEnv(
  source: Record<string, string | undefined> = process.env,
): MeetupTokenEnv {
  const secret = source.MEETUP_TOKEN_SECRET
  if (!secret || secret.length < 32) {
    throw new Error(
      '环境变量校验失败：MEETUP_TOKEN_SECRET 必须配置且不少于 32 字符（泄漏等同可离线伪造任意面交码）',
    )
  }
  return { MEETUP_TOKEN_SECRET: secret }
}

/**
 * API 专属 AI 润色上游配置（#141）。
 *
 * `AI_POLISH_TRANSPORT` **无默认值**：必须显式声明 `stub` 或 `live`。默认 stub 会让生产静默
 * 返回假文案，默认 live 会让"没配"看起来像"配错了"，所以缺失即启动失败。参照
 * `MAIL_TRANSPORT` / `MEETUP_TOKEN_SECRET` 的同一拆分原则**不进共享 ServerEnv**：
 * worker 不调上游，上游密钥不扩散到不需要它的进程。
 *
 * `AI_POLISH_BASE_URL` 两种 transport 都必填：stub 也是真 HTTP 服务
 * （`apps/api/scripts/ai-polish-stub.ts`），没有"进程内假实现"这种回退路径。
 */
export type AiPolishEnv =
  | { transport: 'stub'; baseUrl: string }
  | { transport: 'live'; baseUrl: string; apiKey: string; model: string }

export function loadAiPolishEnv(
  source: Record<string, string | undefined> = process.env,
): AiPolishEnv {
  const transport = source.AI_POLISH_TRANSPORT
  // 三个值都 trim 后判空并原样返回：只判真值会让 `AI_POLISH_BASE_URL='   '` 这种"看着配了、
  // 其实是空白"的配置通过启动，然后每个请求都 503——正是本加载器要避免的"配错和没配一样"。
  // transport 刻意不 trim：多一个空格仍应显式失败。
  const baseUrl = source.AI_POLISH_BASE_URL?.trim()
  if (transport === 'stub') {
    if (!baseUrl) {
      throw new Error(
        '环境变量校验失败：AI_POLISH_TRANSPORT=stub 必须配置 AI_POLISH_BASE_URL（指向 apps/api/scripts/ai-polish-stub.ts）',
      )
    }
    return { transport: 'stub', baseUrl }
  }
  if (transport === 'live') {
    const apiKey = source.AI_POLISH_API_KEY?.trim()
    const model = source.AI_POLISH_MODEL?.trim()
    if (!baseUrl || !apiKey || !model) {
      throw new Error(
        '环境变量校验失败：AI_POLISH_TRANSPORT=live 必须同时配置 AI_POLISH_BASE_URL / AI_POLISH_API_KEY / AI_POLISH_MODEL',
      )
    }
    return { transport: 'live', baseUrl, apiKey, model }
  }
  throw new Error(
    '环境变量校验失败：AI_POLISH_TRANSPORT 必须显式设置为 stub 或 live（无默认值，不允许静默回退）',
  )
}

/** 小程序码要打开的小程序版本（微信官方取值）。 */
export const WechatQrEnvVersionSchema = z.enum(['release', 'trial', 'develop'])

export type WechatQrEnvVersion = z.infer<typeof WechatQrEnvVersionSchema>

/**
 * API 专属微信身份配置（#86 评审 P1：stub 必须与生产隔离）。
 *
 * `WECHAT_TRANSPORT` **无默认值**：必须显式声明 `off` / `stub` / `live`。
 * - `off`：微信登录与手机号绑定入口关闭（`POST /auth/wechat/session` 返回 503
 *   `WECHAT_DISABLED`）——生产在拿到 AppSecret 前的安全态，不静默降级 stub。
 * - `stub`：只允许显式开发/测试（非 production）使用；`NODE_ENV=production` 下直接启动失败。
 * - `live`：真实 jscode2session / phonenumber.getPhoneNumber，AppSecret 必填。
 *
 * 手机号解析与微信登录共用同一 transport（真实接入两者都依赖同一 AppSecret 凭据）。
 */
export type WechatEnv =
  | { transport: 'off' }
  | { transport: 'stub' }
  | {
      transport: 'live'
      appid: string
      appSecret: string
      /**
       * #197 扫码登录出码的版本：`release`（默认）要求小程序**已发布**——官方明确
       * 「接口只能生成已发布的小程序的二维码」；`trial` / `develop` 用于发版前联调。
       */
      qrEnvVersion: WechatQrEnvVersion
    }

/**
 * AI 助手上游配置：与 `AiPolishEnv` 同拆分原则（API-only，不进共享 ServerEnv）。
 * 校验口径与 `loadAiPolishEnv` 完全一致：transport 无默认值、显式失败，不静默回退；
 * 区别只在变量前缀 `AI_ASSISTANT_*` 与 stub 可复用润色的 stub 服务端点。
 */
export type AiAssistantEnv =
  | { transport: 'stub'; baseUrl: string }
  | { transport: 'live'; baseUrl: string; apiKey: string; model: string }

export function loadAiAssistantEnv(
  source: Record<string, string | undefined> = process.env,
): AiAssistantEnv {
  const transport = source.AI_ASSISTANT_TRANSPORT
  const baseUrl = source.AI_ASSISTANT_BASE_URL?.trim()
  if (transport === 'stub') {
    if (source.NODE_ENV?.trim().toLowerCase() === 'production') {
      throw new Error(
        '环境变量校验失败：生产环境（NODE_ENV=production）禁止 AI_ASSISTANT_TRANSPORT=stub（会返回演示文案，不是真实模型输出）',
      )
    }
    if (!baseUrl) {
      throw new Error(
        '环境变量校验失败：AI_ASSISTANT_TRANSPORT=stub 必须配置 AI_ASSISTANT_BASE_URL（指向兼容 stub 服务，如 apps/api/scripts/ai-polish-stub.ts）',
      )
    }
    return { transport: 'stub', baseUrl }
  }
  if (transport === 'live') {
    const apiKey = source.AI_ASSISTANT_API_KEY?.trim()
    const model = source.AI_ASSISTANT_MODEL?.trim()
    if (!baseUrl || !apiKey || !model) {
      throw new Error(
        '环境变量校验失败：AI_ASSISTANT_TRANSPORT=live 必须同时配置 AI_ASSISTANT_BASE_URL / AI_ASSISTANT_API_KEY / AI_ASSISTANT_MODEL',
      )
    }
    return { transport: 'live', baseUrl, apiKey, model }
  }
  throw new Error(
    '环境变量校验失败：AI_ASSISTANT_TRANSPORT 必须显式设置为 stub 或 live（无默认值，不允许静默回退）',
  )
}

export function loadWechatEnv(
  source: Record<string, string | undefined> = process.env,
  nodeEnv: string | undefined = source.NODE_ENV,
): WechatEnv {
  // 先校验出码版本：**只要设置了就必须合法**，不因为当前 transport 是 off/stub 就放行。
  // 否则一个拼错的值会一直潜伏到切 live 的那一刻才炸。
  const qrEnvVersionRaw = source.WECHAT_QR_ENV_VERSION?.trim()
  const parsedQrEnvVersion = WechatQrEnvVersionSchema.safeParse(
    qrEnvVersionRaw === undefined || qrEnvVersionRaw === '' ? 'release' : qrEnvVersionRaw,
  )
  if (!parsedQrEnvVersion.success) {
    throw new Error(
      '环境变量校验失败：WECHAT_QR_ENV_VERSION 必须是 release / trial / develop（缺省为 release）',
    )
  }

  const transport = source.WECHAT_TRANSPORT
  if (transport === 'off') return { transport: 'off' }
  if (transport === 'stub') {
    if (nodeEnv === 'production') {
      throw new Error(
        '环境变量校验失败：生产环境（NODE_ENV=production）禁止 WECHAT_TRANSPORT=stub（stub 不验证微信签发的凭证）',
      )
    }
    return { transport: 'stub' }
  }
  if (transport === 'live') {
    const appid = source.WECHAT_APPID?.trim()
    const appSecret = source.WECHAT_APP_SECRET?.trim()
    if (!appid || !appSecret) {
      throw new Error(
        '环境变量校验失败：WECHAT_TRANSPORT=live 必须同时配置 WECHAT_APPID / WECHAT_APP_SECRET',
      )
    }
    return { transport: 'live', appid, appSecret, qrEnvVersion: parsedQrEnvVersion.data }
  }
  throw new Error(
    '环境变量校验失败：WECHAT_TRANSPORT 必须显式设置为 off / stub / live（无默认值，不允许静默回退 stub）',
  )
}

/** 腾讯云内容安全的默认地域（`TENCENT_CLOUD_REGION` 未配置时使用）。 */
export const DEFAULT_TENCENT_CLOUD_REGION = 'ap-guangzhou'

/**
 * 内容安全审核配置（#228）——API 专属，不进共享 `ServerEnv`：worker 不调审核上游。
 *
 * `CONTENT_MODERATION_TRANSPORT` **无默认值**：必须显式声明 `local` / `tencent`。
 * - `local`：只允许显式开发/测试使用。文本走本地词表（`apps/api/src/modules/moderation/rules.ts`），
 *   图片不做内容审核（一律 REVIEW，不公开）；`NODE_ENV=production` 下直接启动失败——本地词表是
 *   演示规则，不是内容安全审核，生产禁止本地兜底。
 * - `tencent`：腾讯云 TMS（文本）/ IMS（图片），八项配置缺一即失败。
 *
 * Secret 只在部署环境变量/密钥文件；本加载器只在错误里报变量名，**不回显任何值**。
 */
export type ContentModerationEnv =
  | { transport: 'local' }
  | {
      transport: 'tencent'
      secretId: string
      secretKey: string
      region: string
      tmsBizType: string
      imsBizType: string
      /** #694 M1：聊天文本必须使用独立 BizType，禁止复用商品策略。 */
      tmsChatBizType: string
      /** #694 M1：聊天图片必须使用独立 BizType，禁止复用商品图片策略。 */
      imsChatBizType: string
      /** #694 M5：公开 UGC（许愿墙等）必须使用独立 BizType，禁止复用商品/聊天策略。 */
      tmsUgcBizType: string
      /** #694 M5c：交易评价图片必须使用独立 BizType，禁止复用商品/聊天图片策略。 */
      imsUgcBizType: string
    }

export function loadContentModerationEnv(
  source: Record<string, string | undefined> = process.env,
  nodeEnv: string | undefined = source.NODE_ENV,
): ContentModerationEnv {
  const transport = source.CONTENT_MODERATION_TRANSPORT
  if (transport === 'local') {
    // `NODE_ENV` 按 trim + 小写比较：这道生产护栏是最后一道防线，不能因为 `Production`
    // 这种拼写就失效。
    if (nodeEnv?.trim().toLowerCase() === 'production') {
      throw new Error(
        '环境变量校验失败：生产环境（NODE_ENV=production）禁止 CONTENT_MODERATION_TRANSPORT=local（本地词表不是内容安全审核，禁止生产兜底）',
      )
    }
    return { transport: 'local' }
  }
  if (transport === 'tencent') {
    const secretId = source.TENCENT_CLOUD_SECRET_ID?.trim()
    const secretKey = source.TENCENT_CLOUD_SECRET_KEY?.trim()
    const tmsBizType = source.TENCENT_TMS_BIZ_TYPE?.trim()
    const imsBizType = source.TENCENT_IMS_BIZ_TYPE?.trim()
    const tmsChatBizType = source.TENCENT_TMS_CHAT_BIZ_TYPE?.trim()
    const imsChatBizType = source.TENCENT_IMS_CHAT_BIZ_TYPE?.trim()
    const tmsUgcBizType = source.TENCENT_TMS_UGC_BIZ_TYPE?.trim()
    const imsUgcBizType = source.TENCENT_IMS_UGC_BIZ_TYPE?.trim()
    if (
      !secretId ||
      !secretKey ||
      !tmsBizType ||
      !imsBizType ||
      !tmsChatBizType ||
      !imsChatBizType ||
      !tmsUgcBizType ||
      !imsUgcBizType
    ) {
      // 点名「缺了哪一个」：只报一句「六个都要配」的话，运维无法判断到底漏了哪一项。
      const missing = [
        !secretId ? 'TENCENT_CLOUD_SECRET_ID' : null,
        !secretKey ? 'TENCENT_CLOUD_SECRET_KEY' : null,
        !tmsBizType ? 'TENCENT_TMS_BIZ_TYPE' : null,
        !imsBizType ? 'TENCENT_IMS_BIZ_TYPE' : null,
        !tmsChatBizType ? 'TENCENT_TMS_CHAT_BIZ_TYPE' : null,
        !imsChatBizType ? 'TENCENT_IMS_CHAT_BIZ_TYPE' : null,
        !tmsUgcBizType ? 'TENCENT_TMS_UGC_BIZ_TYPE' : null,
        !imsUgcBizType ? 'TENCENT_IMS_UGC_BIZ_TYPE' : null,
      ].filter((name): name is string => name !== null)
      throw new Error(
        `环境变量校验失败：CONTENT_MODERATION_TRANSPORT=tencent 缺少 ${missing.join(' / ')}。八项配置都必须提供：TENCENT_CLOUD_SECRET_ID / TENCENT_CLOUD_SECRET_KEY / TENCENT_TMS_BIZ_TYPE / TENCENT_IMS_BIZ_TYPE / TENCENT_TMS_CHAT_BIZ_TYPE / TENCENT_IMS_CHAT_BIZ_TYPE / TENCENT_TMS_UGC_BIZ_TYPE / TENCENT_IMS_UGC_BIZ_TYPE`,
      )
    }
    // #694 M1：聊天必须有自己的策略号。只校验非空不够——把商品策略号复制一份同样能通过，
    // 结果聊天静默套用 EXTERNAL_CONTACT 等商品规则，事后也无法从 policyVersion 区分。
    if (tmsChatBizType === tmsBizType) {
      throw new Error(
        '环境变量校验失败：TENCENT_TMS_CHAT_BIZ_TYPE 必须与 TENCENT_TMS_BIZ_TYPE 不同（聊天不能复用商品策略号）',
      )
    }
    // #694 M5：公开 UGC 需要独立策略号，否则许愿墙会静默套用聊天/商品词表与阈值。
    if (tmsUgcBizType === tmsBizType || tmsUgcBizType === tmsChatBizType) {
      throw new Error(
        '环境变量校验失败：TENCENT_TMS_UGC_BIZ_TYPE 必须与商品、聊天策略号都不同（公开 UGC 不能复用现有策略号）',
      )
    }
    if (imsChatBizType === imsBizType) {
      throw new Error(
        '环境变量校验失败：TENCENT_IMS_CHAT_BIZ_TYPE 必须与 TENCENT_IMS_BIZ_TYPE 不同（聊天图片不能复用商品策略号）',
      )
    }
    // #694 M5c：交易评价图片是公开 UGC，必须使用独立策略号。商品/聊天策略号各有不同阈值
    // 与规则集，复用会让评价图片静默套用错误策略，事后也无法从 policyVersion 区分。
    if (imsUgcBizType === imsBizType || imsUgcBizType === imsChatBizType) {
      throw new Error(
        '环境变量校验失败：TENCENT_IMS_UGC_BIZ_TYPE 必须与商品、聊天图片策略号都不同（交易评价图片不能复用现有策略号）',
      )
    }
    return {
      transport: 'tencent',
      secretId,
      secretKey,
      tmsBizType,
      imsBizType,
      tmsChatBizType,
      imsChatBizType,
      tmsUgcBizType,
      imsUgcBizType,
      region: source.TENCENT_CLOUD_REGION?.trim() || DEFAULT_TENCENT_CLOUD_REGION,
    }
  }
  throw new Error(
    '环境变量校验失败：CONTENT_MODERATION_TRANSPORT 必须显式设置为 local 或 tencent（无默认值，不允许静默回退）',
  )
}

/**
 * 公开图 CDN 缓存刷新（#509）——**worker 专属**：只有 worker 删对象。
 *
 * `CDN_PURGE_TRANSPORT` **默认 `none`**：本地 / CI / 未接 EdgeOne 的部署行为不变，删除对象后
 * 不发任何外部请求。`edgeone` 时缺 `EDGEONE_ZONE_ID` 或腾讯云密钥即启动失败（与内容审核同一
 * "点名缺哪个变量"的口径）；写成别的值也显式报错，不静默退化为 none。
 */
export type CdnPurgeEnv =
  | { transport: 'none' }
  | { transport: 'edgeone'; zoneId: string; secretId: string; secretKey: string }

export function loadCdnPurgeEnv(
  source: Record<string, string | undefined> = process.env,
): CdnPurgeEnv {
  const transport = source.CDN_PURGE_TRANSPORT?.trim() || 'none'
  if (transport === 'none') return { transport: 'none' }
  if (transport === 'edgeone') {
    const zoneId = source.EDGEONE_ZONE_ID?.trim()
    const secretId = source.TENCENT_CLOUD_SECRET_ID?.trim()
    const secretKey = source.TENCENT_CLOUD_SECRET_KEY?.trim()
    if (!zoneId || !secretId || !secretKey) {
      const missing = [
        !zoneId ? 'EDGEONE_ZONE_ID' : null,
        !secretId ? 'TENCENT_CLOUD_SECRET_ID' : null,
        !secretKey ? 'TENCENT_CLOUD_SECRET_KEY' : null,
      ].filter((name): name is string => name !== null)
      throw new Error(
        `环境变量校验失败：CDN_PURGE_TRANSPORT=edgeone 缺少 ${missing.join(' / ')}。三项都必须提供：EDGEONE_ZONE_ID / TENCENT_CLOUD_SECRET_ID / TENCENT_CLOUD_SECRET_KEY`,
      )
    }
    return { transport: 'edgeone', zoneId, secretId, secretKey }
  }
  throw new Error(
    '环境变量校验失败：CDN_PURGE_TRANSPORT 只能是 none 或 edgeone（不设置等价于 none）',
  )
}

/**
 * 模型复核——**worker 专属**：API 只投递 `LISTING_MODERATION` job，不调模型。
 *
 * 与 `AI_POLISH_*` 的差别是**允许缺省**：这是给存量链路加的一层可选改进，不是一个已有功能
 * 的开关。若强制必填，没配的部署会在升级瞬间起不来；而"没配"在这里有明确、安全的语义
 * ——`off`（不做模型复核，REVIEW 全部照旧进人工队列）。
 *
 * 三种取值：`off` / `shadow`（只记结论、不生效，看一周准确率）/ `enforce`（PASS 自动上架、
 * BLOCK 自动拒绝）。**显式写成别的值一律报错**：`shdow` 这种拼写错误不能静默退化为 `off`，
 * 否则以为开了影子期、实际一行记录都没有。
 */
export type ModerationReviewEnv =
  | { mode: 'off' }
  | { mode: 'shadow' | 'enforce'; baseUrl: string; apiKey: string; model: string }

export function loadModerationReviewEnv(
  source: Record<string, string | undefined> = process.env,
): ModerationReviewEnv {
  // 未定义与空串（`MODERATION_MODEL_REVIEW_MODE=`）都是 off：空串是 .env 里最常见的"没填"，
  // 不能让它把 worker 启动打挂，文案也一直写的是"留空视为 off"。
  const mode = source.MODERATION_MODEL_REVIEW_MODE?.trim() || 'off'
  if (mode === 'off') return { mode: 'off' }
  if (mode !== 'shadow' && mode !== 'enforce') {
    throw new Error(
      '环境变量校验失败：MODERATION_MODEL_REVIEW_MODE 只能是 off / shadow / enforce（留空视为 off，其他取值不静默降级）',
    )
  }
  const baseUrl = source.MODERATION_MODEL_BASE_URL?.trim()
  const apiKey = source.MODERATION_MODEL_API_KEY?.trim()
  const model = source.MODERATION_MODEL_MODEL?.trim()
  if (!baseUrl || !apiKey || !model) {
    const missing = [
      !baseUrl ? 'MODERATION_MODEL_BASE_URL' : null,
      !apiKey ? 'MODERATION_MODEL_API_KEY' : null,
      !model ? 'MODERATION_MODEL_MODEL' : null,
    ].filter((name): name is string => name !== null)
    throw new Error(
      `环境变量校验失败：MODERATION_MODEL_REVIEW_MODE=${mode} 缺少 ${missing.join(' / ')}。三项配置都必须提供：MODERATION_MODEL_BASE_URL / MODERATION_MODEL_API_KEY / MODERATION_MODEL_MODEL`,
    )
  }
  return { mode, baseUrl, apiKey, model }
}

/**
 * 飞书审核台（fish-ops 的 AstrBot 插件）——**API 专属**，允许整体缺省。
 *
 * 两个变量必须同时给：只给 token 的话决策会写进一个不存在的 actor（外键直接报错），
 * 只给 actor 的话等于开了一个没有认证的后台入口。都不给 = 不挂载 `/internal/moderation`
 * （404），与「没配就没有这个功能」一致。
 *
 * `MODERATION_BOT_ACTOR_USER_ID` 是审计主体：机器人没有会话身份，`actor_user_id` 只能落到一个
 * 管理员账号上；实际点击人的飞书昵称另存 `admin_audit_logs.after.actorLabel`，两者不混为一谈。
 * token 至少 32 字符：它是绕过登录态的唯一凭证，不该是随手敲的短串。
 */
export type ModerationBotEnv = { token: string; actorUserId: string }

export function loadModerationBotEnv(
  source: Record<string, string | undefined> = process.env,
): ModerationBotEnv | null {
  const token = source.MODERATION_BOT_TOKEN?.trim()
  const actorUserId = source.MODERATION_BOT_ACTOR_USER_ID?.trim()
  if (!token && !actorUserId) return null
  if (!token || !actorUserId) {
    throw new Error(
      '环境变量校验失败：MODERATION_BOT_TOKEN 与 MODERATION_BOT_ACTOR_USER_ID 必须同时提供（要么都不配，要么都配）',
    )
  }
  if (token.length < 32) {
    throw new Error('环境变量校验失败：MODERATION_BOT_TOKEN 至少 32 个字符')
  }
  return { token, actorUserId }
}

/**
 * embedding 生成配置（#322 M1）——**worker 专属**，不进共享 `ServerEnv`：API 进程只投递
 * `EMBED_*` job、不调 embedding 上游，上游密钥不扩散到不需要它的进程（与
 * `AI_POLISH_*` / `TENCENT_CLOUD_*` 同一拆分原则）。
 *
 * `EMBEDDING_TRANSPORT` **无默认值**：必须显式声明 `stub` 或 `live`。
 * - `stub`：进程内确定性向量（`apps/worker/src/jobs/embedding/providers/stub.ts`），
 *   只允许显式开发/测试使用；`NODE_ENV=production` 下直接启动失败——确定性假向量在
 *   生产会变成"看似有语义、实则无关"的召回，比缺配置更难发现。
 * - `live`：真实上游，三项配置缺一即失败。`EMBEDDING_MODEL` 会原样写入
 *   `embeddings.model`：换模型必须显式改配置，读侧按 model 过滤，不静默混用不同模型向量。
 *
 * 本加载器只在错误里报变量名，**不回显任何值**。
 */
export type EmbeddingEnv =
  | { transport: 'stub' }
  | { transport: 'live'; baseUrl: string; apiKey: string; model: string }

/**
 * `EMBEDDING_TRANSPORT=stub` 时 `embeddings.model` 里写的模型名（#322 M1）。
 *
 * 定义在**共享包**而不是 worker 的 stub provider 里，是因为 R3 起有两个进程要认同一个名字：
 * worker 写向量、api 按 `model` 过滤向量（`loadRecommendationEmbeddingModel`）。名字一旦两边
 * 各写一份，本地开发会出现"worker 写 `stub-deterministic-v1`、api 查 `stub`"这种什么都召回
 * 不到、却又不报错的组合。worker 侧 `providers/stub.ts` 仍 re-export 这个名字，调用方不用改。
 */
export const STUB_EMBEDDING_MODEL = 'stub-deterministic-v1'

/**
 * `EMBEDDING_TRANSPORT` 的取用与护栏，两个加载器共用一份判定。
 *
 * 单独抽出来是为了让"生产禁止 stub"这条护栏只有一个实现：`loadEmbeddingEnv`（worker）与
 * `loadRecommendationEmbeddingModel`（api）如果各写一遍，早晚会有一边漏掉。
 */
function resolveEmbeddingTransport(
  source: Record<string, string | undefined>,
  nodeEnv: string | undefined,
): 'stub' | 'live' {
  const transport = source.EMBEDDING_TRANSPORT
  if (transport === 'stub') {
    // 与 `WECHAT_TRANSPORT=stub` / `CONTENT_MODERATION_TRANSPORT=local` 同一护栏，
    // `NODE_ENV` 按 trim + 小写比较，避免 `Production` 这种拼写让护栏失效。
    if (nodeEnv?.trim().toLowerCase() === 'production') {
      throw new Error(
        '环境变量校验失败：生产环境（NODE_ENV=production）禁止 EMBEDDING_TRANSPORT=stub（确定性假向量会产生看似合理的语义召回）',
      )
    }
    return 'stub'
  }
  if (transport === 'live') {
    return 'live'
  }
  throw new Error(
    '环境变量校验失败：EMBEDDING_TRANSPORT 必须显式设置为 stub 或 live（无默认值，不允许静默回退）',
  )
}

export function loadEmbeddingEnv(
  source: Record<string, string | undefined> = process.env,
  nodeEnv: string | undefined = source.NODE_ENV,
): EmbeddingEnv {
  const transport = resolveEmbeddingTransport(source, nodeEnv)
  if (transport === 'stub') {
    return { transport: 'stub' }
  }
  const baseUrl = source.EMBEDDING_BASE_URL?.trim()
  const apiKey = source.EMBEDDING_API_KEY?.trim()
  const model = source.EMBEDDING_MODEL?.trim()
  if (!baseUrl || !apiKey || !model) {
    // 点名「缺了哪一个」，而不是只说「三个都要配」。
    const missing = [
      !baseUrl ? 'EMBEDDING_BASE_URL' : null,
      !apiKey ? 'EMBEDDING_API_KEY' : null,
      !model ? 'EMBEDDING_MODEL' : null,
    ].filter((name): name is string => name !== null)
    throw new Error(
      `环境变量校验失败：EMBEDDING_TRANSPORT=live 缺少 ${missing.join(' / ')}。三项配置都必须提供：EMBEDDING_BASE_URL / EMBEDDING_API_KEY / EMBEDDING_MODEL`,
    )
  }
  return { transport: 'live', baseUrl, apiKey, model }
}

/**
 * 读侧（api）需要的 embedding 配置（#323 R3）：**只要模型名**，不碰上游密钥。
 *
 * 为什么 api 需要它：R3 的语义召回要拿"当前写入向量用的模型"去过滤 `embeddings`，否则
 * 换过模型之后库里的老向量会被当成有效候选。判断这件事只需要 `EMBEDDING_MODEL`。
 *
 * 为什么单独开一个加载器而不是复用 `loadEmbeddingEnv`：后者对 `live` 强制要求
 * `EMBEDDING_BASE_URL` / `EMBEDDING_API_KEY`，api 进程根本不用这两个值。复用会把上游密钥
 * 变成 api 的启动依赖——为了读一个模型名而让密钥扩散到不需要它的进程，是与
 * `AI_POLISH_*` / `TENCENT_CLOUD_*` 拆分原则相反的做法。
 *
 * 与 worker 一致：`EMBEDDING_TRANSPORT` 无默认值，生产禁止 `stub`；错误信息只报变量名、不回显值。
 */
export type RecommendationEmbeddingModelEnv = { model: string }

export function loadRecommendationEmbeddingModel(
  source: Record<string, string | undefined> = process.env,
  nodeEnv: string | undefined = source.NODE_ENV,
): RecommendationEmbeddingModelEnv {
  const transport = resolveEmbeddingTransport(source, nodeEnv)
  if (transport === 'stub') {
    return { model: STUB_EMBEDDING_MODEL }
  }
  const model = source.EMBEDDING_MODEL?.trim()
  if (!model) {
    throw new Error(
      '环境变量校验失败：EMBEDDING_TRANSPORT=live 缺少 EMBEDDING_MODEL（api 只用它按 model 过滤向量，不需要 EMBEDDING_BASE_URL / EMBEDDING_API_KEY）',
    )
  }
  return { model }
}

/**
 * 埋点 / Feed 限流阈值的**可选覆盖**（#323 R6）。
 *
 * 默认值不在这里：它属于契约（`RECOMMENDATION_EVENT_RATE_LIMIT` / `RECOMMENDATION_FEED_RATE_LIMIT` /
 * `RECOMMENDATION_FEED_IP_RATE_LIMIT`，
 * `packages/contracts/src/recommendation/observability.ts`），因为 worker、CLI 与文档都要读同一份数字。
 * 而 `packages/shared` **不能** import `@fish/contracts`（方向是 shared ← contracts，反过来成环），
 * 所以这里只回答"有没有覆盖值"：未配置 → `null`，由 API 侧 `?? 默认值` 合并。
 *
 * 非法值（0、负数、非数字）**直接抛**而不是回退默认：配错限流阈值属于"以为限住了其实没限"，
 * 静默回退会让这种误配一直活着。错误信息只报变量名，不回显值。
 */
export type RecommendationRateLimitEnv = {
  eventCapacity: number | null
  eventRefillPerSecond: number | null
  feedCapacity: number | null
  feedRefillPerSecond: number | null
  /** 匿名 Feed 的出口 IP 桶（#643）；与身份桶不同档，单独覆盖。 */
  feedIpCapacity: number | null
  feedIpRefillPerSecond: number | null
}

function readPositiveNumber(
  source: Record<string, string | undefined>,
  name: string,
): number | null {
  const raw = source[name]?.trim()
  if (!raw) return null
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`环境变量校验失败：${name} 必须是正数（当前值不合法）`)
  }
  return value
}

export function loadRecommendationRateLimitEnv(
  source: Record<string, string | undefined> = process.env,
): RecommendationRateLimitEnv {
  return {
    eventCapacity: readPositiveNumber(source, 'RECOMMENDATION_EVENT_RATE_LIMIT_CAPACITY'),
    eventRefillPerSecond: readPositiveNumber(
      source,
      'RECOMMENDATION_EVENT_RATE_LIMIT_REFILL_PER_SECOND',
    ),
    feedCapacity: readPositiveNumber(source, 'RECOMMENDATION_FEED_RATE_LIMIT_CAPACITY'),
    feedRefillPerSecond: readPositiveNumber(
      source,
      'RECOMMENDATION_FEED_RATE_LIMIT_REFILL_PER_SECOND',
    ),
    feedIpCapacity: readPositiveNumber(source, 'RECOMMENDATION_FEED_IP_RATE_LIMIT_CAPACITY'),
    feedIpRefillPerSecond: readPositiveNumber(
      source,
      'RECOMMENDATION_FEED_IP_RATE_LIMIT_REFILL_PER_SECOND',
    ),
  }
}

/**
 * 视觉向量配置（#324 M1/M8）——**API 与 worker 都要**。
 *
 * 与上面 `EMBEDDING_*`「worker 专属」的取舍刻意不同，理由是调用时机：
 * 商品的封面向量可以在后台慢慢回填（worker），但**查询图的向量必须在搜索请求里当场算出来**
 * （查询图只活 15 分钟，为它投一条 job 再等 worker 轮询会让首屏延迟不可控）。所以
 * 上游密钥必须同时存在于 API 进程。这扩大了密钥的可见范围，是 #324 明确的取舍：
 * 换来的是"拍照 → 结果"这条主链路不依赖队列延迟。`.env.example` 与 PR 描述里都写明了。
 *
 * `VISUAL_EMBEDDING_TRANSPORT` **无默认值**（与 EMBEDDING_TRANSPORT 同一护栏）：
 * - `stub`：进程内确定性向量，只允许显式开发/测试使用，`NODE_ENV=production` 下启动失败；
 * - `live`：真实上游，三项配置缺一即失败。
 *
 * 维度不在这里配置：迁移里的列是 `vector(1024)`，维度是**编译期常量**
 * （`VISUAL_EMBEDDING_DIMENSIONS`）。所以 `VISUAL_EMBEDDING_MODEL` 必须支持 1024 维
 * （`qwen3-vl-embedding` / `tongyi-embedding-vision-plus-2026-03-06` 等），
 * 不支持的模型会在第一次调用时以"维度不符"失败，而不是悄悄写进一个对不上的列。
 */
export type VisualEmbeddingEnv =
  | { transport: 'stub' }
  | { transport: 'live'; baseUrl: string; apiKey: string; model: string }

export function loadVisualEmbeddingEnv(
  source: Record<string, string | undefined> = process.env,
  nodeEnv: string | undefined = source.NODE_ENV,
): VisualEmbeddingEnv {
  const transport = source.VISUAL_EMBEDDING_TRANSPORT
  if (transport === 'stub') {
    if (nodeEnv?.trim().toLowerCase() === 'production') {
      throw new Error(
        '环境变量校验失败：生产环境（NODE_ENV=production）禁止 VISUAL_EMBEDDING_TRANSPORT=stub（确定性假向量会产生看似合理的图片召回）',
      )
    }
    return { transport: 'stub' }
  }
  if (transport === 'live') {
    const baseUrl = source.VISUAL_EMBEDDING_BASE_URL?.trim()
    const apiKey = source.VISUAL_EMBEDDING_API_KEY?.trim()
    const model = source.VISUAL_EMBEDDING_MODEL?.trim()
    if (!baseUrl || !apiKey || !model) {
      const missing = [
        !baseUrl ? 'VISUAL_EMBEDDING_BASE_URL' : null,
        !apiKey ? 'VISUAL_EMBEDDING_API_KEY' : null,
        !model ? 'VISUAL_EMBEDDING_MODEL' : null,
      ].filter((name): name is string => name !== null)
      throw new Error(
        `环境变量校验失败：VISUAL_EMBEDDING_TRANSPORT=live 缺少 ${missing.join(' / ')}。三项配置都必须提供：VISUAL_EMBEDDING_BASE_URL / VISUAL_EMBEDDING_API_KEY / VISUAL_EMBEDDING_MODEL`,
      )
    }
    return { transport: 'live', baseUrl, apiKey, model }
  }
  throw new Error(
    '环境变量校验失败：VISUAL_EMBEDDING_TRANSPORT 必须显式设置为 stub 或 live（无默认值，不允许静默回退）',
  )
}

/**
 * 查询图的语义解析（#324 M5，OCR/VLM）配置。
 *
 * - `off`：**不做**语义解析。搜索退化为"纯视觉召回 + 结构化信号"（freshness / popularity），
 *   没有文本路加权。这是 CI 与本机默认：整条链路不出网、不需要多模态理解模型的额度。
 *   注意这里的 `off` 与 `EMBEDDING_TRANSPORT=stub` 性质不同——它不产生"看似合理的假结果"，
 *   只是少做一步可选增强，所以**有默认值**（未设置即 off），不需要每个部署显式声明。
 * - `live`：调用 OpenAI 兼容的 `chat/completions`（百炼为
 *   `https://dashscope.aliyuncs.com/compatible-mode/v1`），模型返回严格 JSON。
 *   缺任何一项配置就在启动期失败，而不是等第一次搜索才发现解析永远为空。
 */
export type VisualParseEnv =
  | { transport: 'off' }
  | { transport: 'live'; baseUrl: string; apiKey: string; model: string }

export function loadVisualParseEnv(
  source: Record<string, string | undefined> = process.env,
): VisualParseEnv {
  const transport = source.VISUAL_PARSE_TRANSPORT?.trim() || 'off'
  if (transport === 'off') return { transport: 'off' }
  if (transport === 'live') {
    const baseUrl = source.VISUAL_PARSE_BASE_URL?.trim()
    const apiKey = source.VISUAL_PARSE_API_KEY?.trim()
    const model = source.VISUAL_PARSE_MODEL?.trim()
    if (!baseUrl || !apiKey || !model) {
      const missing = [
        !baseUrl ? 'VISUAL_PARSE_BASE_URL' : null,
        !apiKey ? 'VISUAL_PARSE_API_KEY' : null,
        !model ? 'VISUAL_PARSE_MODEL' : null,
      ].filter((name): name is string => name !== null)
      throw new Error(
        `环境变量校验失败：VISUAL_PARSE_TRANSPORT=live 缺少 ${missing.join(' / ')}。三项配置都必须提供：VISUAL_PARSE_BASE_URL / VISUAL_PARSE_API_KEY / VISUAL_PARSE_MODEL`,
      )
    }
    return { transport: 'live', baseUrl, apiKey, model }
  }
  throw new Error('环境变量校验失败：VISUAL_PARSE_TRANSPORT 只能是 off 或 live（未设置视为 off）')
}

/**
 * 微信订阅消息模板配置（#462）——API 专属，不进共享 `ServerEnv`：worker 不调
 * `subscribe/send`，模板 ID 不扩散到不需要它的进程（与 `AI_POLISH_*` / `TENCENT_CLOUD_*`
 * 同一拆分原则）。
 *
 * 三个模板 ID **都是可选的**，缺项即 `null`：模板要在微信后台用正式 AppID 手工添加，
 * 加好之前整个能力关闭（`GET /subscribe-messages/config` 返回 null，端上就不弹授权），
 * 而不是启动失败——缺模板是「还没开通」，不是「配错了」。
 *
 * 但**填了就必须合法**：模板 ID 会原样进 `subscribe/send` 的请求体，拼错只会在投递时
 * 拿到 40037 之类的参数错误，那时代码里已经分不清「模板写错」与「平台故障」。所以这里
 * 按微信模板 ID 的字符集与长度先拦一道（`addtemplate` 返回的 43 位 base64url 形状）。
 *
 * 与 `WECHAT_TRANSPORT` 的关系：模板 ID 配好也不等于能用——只有 `WECHAT_TRANSPORT=live`
 * 才有 access_token（见 `apps/api/src/app.ts` 的装配），`off` / `stub` 下整个能力关闭。
 */
export type SubscribeMessageTemplatesEnv = {
  /** 消息未读提醒（CHAT） */
  chat: string | null
  /** 订单状态更新提醒（TX） */
  tx: string | null
  /** 审核结果通知（REVIEW） */
  review: string | null
}

/**
 * 微信模板 ID 的形状：`addtemplate` 返回 43 位 `[A-Za-z0-9_-]`。
 * 放宽到 20–64 位，既挡住明显的手抄错误（空格、引号、中文），又不把长度写死成 43。
 */
const WECHAT_SUBSCRIBE_TEMPLATE_ID_PATTERN = /^[A-Za-z0-9_-]{20,64}$/

function readSubscribeTemplateId(
  source: Record<string, string | undefined>,
  name: 'WECHAT_SUBSCRIBE_TMPL_CHAT' | 'WECHAT_SUBSCRIBE_TMPL_TX' | 'WECHAT_SUBSCRIBE_TMPL_REVIEW',
): string | null {
  const raw = source[name]?.trim()
  // 空串与未设置同义：`.env.example` 里留空是最常见的"还没开通"写法。
  if (!raw) return null
  if (!WECHAT_SUBSCRIBE_TEMPLATE_ID_PATTERN.test(raw)) {
    // 只报变量名与形状要求，**不回显值**（与上面所有加载器同一口径）。
    throw new Error(
      `环境变量校验失败：${name} 不是合法的微信模板 ID（应为 20–64 位 [A-Za-z0-9_-]，取自 addtemplate 返回的 priTmplId）`,
    )
  }
  return raw
}

export function loadSubscribeMessageTemplatesEnv(
  source: Record<string, string | undefined> = process.env,
): SubscribeMessageTemplatesEnv {
  return {
    chat: readSubscribeTemplateId(source, 'WECHAT_SUBSCRIBE_TMPL_CHAT'),
    tx: readSubscribeTemplateId(source, 'WECHAT_SUBSCRIBE_TMPL_TX'),
    review: readSubscribeTemplateId(source, 'WECHAT_SUBSCRIBE_TMPL_REVIEW'),
  }
}

const MIN_MINIAPP_VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

/**
 * 可选的小程序最低兼容版本号（`MIN_MINIAPP_VERSION`，如 `1.2.0`）。
 *
 * - 未配置或留空时返回 `null`（默认关闭，不拦任何版本）；
 * - 配置了就必须是严格的 `X.Y.Z`（不带 `v` 前缀、不带 `-rc.N`），格式非法启动即失败，
 *   避免误配导致线上正式版全部被 426 拦下。
 */
export function loadMinMiniappVersionEnv(
  source: Record<string, string | undefined> = process.env,
): string | null {
  const raw = source.MIN_MINIAPP_VERSION?.trim()
  if (!raw) return null
  if (!MIN_MINIAPP_VERSION_PATTERN.test(raw)) {
    throw new Error(
      '环境变量校验失败：MIN_MINIAPP_VERSION 必须是规范的三段版本号 X.Y.Z（如 1.2.0，不带 v 前缀或 -rc 后缀）',
    )
  }
  return raw
}
