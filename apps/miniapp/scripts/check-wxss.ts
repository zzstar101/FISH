import { resolve } from 'node:path'
import postcss from 'postcss'

export interface WxssSelectorIssue {
  selector: string
  reason: string
}

/**
 * 校验单个编译后的 WXSS 文本是否包含微信 wcsc 编译器会直接拒收的选择器语法。
 *
 * 背景：Taro / Sass / PostCSS 在本地与 CI 均允许 `> :nth-child(...)`、`*`、`:is(...)` 等标准 CSS 选择器，
 * 但微信服务端 `miniprogram-ci` 上传时的 WXSS 编译器（`wcsc`）会直接以 `errcode: -80056` 拒收。
 */
export function findUnsupportedWxssSelectors(css: string): WxssSelectorIssue[] {
  const root = postcss.parse(css)
  const issues: WxssSelectorIssue[] = []

  root.walkRules((rule) => {
    if (rule.parent?.type === 'atrule' && rule.parent.name.endsWith('keyframes')) return

    for (const selector of rule.selectors) {
      if (/(^|[\s>+~]):/.test(selector)) {
        issues.push({
          selector,
          reason: '缺少前缀标签或类名的裸伪类选择器（微信 WXSS 编译器会报 error at token `:`）',
        })
        continue
      }
      if (/\*/.test(selector)) {
        issues.push({
          selector,
          reason: '通配选择器 `*` 不被微信 WXSS 支持',
        })
        continue
      }
      if (/:(is|where|has)\(/.test(selector)) {
        issues.push({
          selector,
          reason: '`:is()` / `:where()` / `:has()` 不被微信 WXSS 支持',
        })
      }
    }
  })

  return issues
}

if (import.meta.main) {
  const dist = resolve(import.meta.dir, '../dist')
  const files = Array.from(new Bun.Glob('**/*.wxss').scanSync(dist)).sort()
  if (files.length === 0) throw new Error('No miniapp WXSS output; build first.')

  let failures = 0
  for (const file of files) {
    const css = await Bun.file(resolve(dist, file)).text()
    const issues = findUnsupportedWxssSelectors(css)
    for (const issue of issues) {
      failures++
      console.error(`${file}: 不兼容的 WXSS 选择器 \`${issue.selector}\` — ${issue.reason}`)
    }
  }

  if (failures > 0) {
    throw new Error(`${failures} unsupported WXSS selector(s) found`)
  }
  console.log(`WXSS selectors verified: ${files.length} WXSS files`)
}
