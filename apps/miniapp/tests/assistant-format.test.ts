import { describe, expect, test } from 'bun:test'
import { markdownToRichText } from '../src/features/assistant/format'

describe('markdownToRichText：Markdown → rich-text HTML', () => {
  test('**加粗** → <strong>', () => {
    expect(markdownToRichText('这是**重点**内容')).toBe('<div>这是<strong>重点</strong>内容</div>')
  })

  test('半截/落单 ** 不露符号（流式场景）', () => {
    expect(markdownToRichText('这是**重')).toBe('<div>这是重</div>')
    expect(markdownToRichText('**')).toBe('<div></div>')
  })

  test('# 标题 → 加粗行；列表 → 圆点项', () => {
    expect(markdownToRichText('# 标题\n- 第一\n- 第二')).toBe(
      '<div><strong>标题</strong></div><div>• 第一</div><div>• 第二</div>',
    )
  })

  test('行内代码；HTML 特殊字符被转义（防注入）', () => {
    expect(markdownToRichText('用`npm i`安装')).toBe('<div>用<code>npm i</code>安装</div>')
    expect(markdownToRichText('<script>alert(1)</script>')).toBe(
      '<div>&lt;script&gt;alert(1)&lt;/script&gt;</div>',
    )
  })

  test('空行折叠为一个换行；空串安全', () => {
    expect(markdownToRichText('a\n\n\n\nb')).toBe('<div>a</div><div><br/></div><div>b</div>')
    expect(markdownToRichText('')).toBe('')
  })
})
