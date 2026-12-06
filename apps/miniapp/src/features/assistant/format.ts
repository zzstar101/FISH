/**
 * 把模型回复里的 Markdown 子集转成 `rich-text` 能渲染的 HTML 字符串。
 *
 * 只处理最常见的几种：`**加粗**` / `__加粗__` / `` `行内代码` `` / `# 标题` / `- 列表` / 换行。
 * 文本先做 HTML 转义，避免模型输出被当成标签注入；流式半截的 `**` 会被清掉，避免露出符号。
 *
 * 注意：这里**不写内联 font-size**（字号由容器 `.assistant-panel__rich` 的 `var(--fs-*)` 统一给，
 * 也符合字号守门测试“ts/tsx 不出现内联字号”的约束）。
 */
const HTML_ESCAPE: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }

function escapeHtml(input: string): string {
  return input.replace(/[&<>]/g, (ch) => HTML_ESCAPE[ch] as string)
}

/** 单行内联转换：代码 → 加粗 → 清残留星号/下划线。 */
function inlineToHtml(text: string): string {
  let s = escapeHtml(text)
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>')
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>')
  // 落单 / 流式半截的强调符号直接清掉，任何时刻都不露出 **
  s = s.replace(/\*\*/g, '').replace(/__/g, '')
  return s
}

export function markdownToRichText(markdown: string): string {
  if (!markdown) return ''
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const parts: string[] = []
  let lastBlank = false
  for (const raw of lines) {
    const line = raw.replace(/[ \t]+$/, '')
    if (line.trim() === '') {
      if (!lastBlank) parts.push('<div><br/></div>')
      lastBlank = true
      continue
    }
    lastBlank = false
    const heading = /^[ \t]*#{1,6}[ \t]+(.*)$/.exec(line)
    if (heading) {
      parts.push(`<div><strong>${inlineToHtml(heading[1] as string)}</strong></div>`)
      continue
    }
    const bullet = /^[ \t]*[-*•][ \t]+(.*)$/.exec(line)
    if (bullet) {
      parts.push(`<div>• ${inlineToHtml(bullet[1] as string)}</div>`)
      continue
    }
    parts.push(`<div>${inlineToHtml(line)}</div>`)
  }
  return parts.join('')
}
