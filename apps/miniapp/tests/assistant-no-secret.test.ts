import { describe, expect, test } from 'bun:test'

/**
 * 安全守卫：AI 助手模块**不得在源码里硬编码真实密钥/固定上游地址**。
 *
 * 连接配置（baseUrl/apiKey/model）由服务端环境变量注入；前端只调自家后端。
 * 若有人把 `sk-...` 或固定上游域名写回源码，本测试变红。
 */
const FILES = [
  '../src/features/assistant/api.ts',
  '../src/features/assistant/format.ts',
  '../src/features/assistant/sse.ts',
  '../src/components/assistant-panel/index.tsx',
  '../src/components/assistant-companion/index.tsx',
]

describe('AI 助手源码不含真实密钥/固定上游地址', () => {
  for (const rel of FILES) {
    test(`${rel} 无明文 sk- 密钥、无固定 api.agnes 地址`, async () => {
      const src = await Bun.file(new URL(rel, import.meta.url)).text()
      expect(src).not.toMatch(/sk-[A-Za-z0-9]{16,}/)
      expect(src).not.toContain('api.agnes-ai.cn')
    })
  }
})
