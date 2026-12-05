/**
 * 手机号绑定「未同意隐私指引」分支的接线回归（#783）。
 *
 * 仓库没有 Taro 组件渲染基建，hook（`use-phone-bind`）里的事件顺序只能读源码钉住；
 * 判据层（`shouldRequestPrivacyAuthorize` 等）由 `tests/phone-bind.test.ts` 覆盖。
 *
 * 这里锁住两件容易在后续重构中悄悄退化、退回去就又变成「只弹一句、无路可走」的事：
 * 1. 识别到 `privacy-denied` 时必须主动拉起官方隐私授权弹窗，并在普通 toast 之前 `return`；
 * 2. 该分支的提示要走可见性 / 存活守卫（`toastIfVisible` + `pageAliveRef`），不能裸 `toast`
 *    盖到用户已经跳走的无关页面上。
 */
import { describe, expect, test } from 'bun:test'

async function source(): Promise<string> {
  return Bun.file(new URL('../src/features/auth/use-phone-bind.ts', import.meta.url)).text()
}

function sliceFrom(code: string, start: string, end: string): string {
  const from = code.indexOf(start)
  expect(from, `hook 里应出现 ${start}`).toBeGreaterThanOrEqual(0)
  const to = code.indexOf(end, from)
  expect(to, `${end} 应出现在 ${start} 之后`).toBeGreaterThanOrEqual(0)
  return code.slice(from, to + end.length)
}

describe('#783 手机号绑定 · 隐私分支接线', () => {
  const handler = async () =>
    sliceFrom(
      await source(),
      'const onGetPhoneNumber = (event: PhoneNumberEvent) => {',
      'toast(phoneAuthHint(auth))',
    )

  test('privacy-denied 时拉起官方隐私授权弹窗，并在分支末尾 return（不落到普通 toast）', async () => {
    const block = await handler()
    expect(block).toContain('shouldRequestPrivacyAuthorize(auth)')
    expect(block).toContain('requestPrivacyAuthorize()')
    // 分支级 return 必须紧跟在关闭 if 块之前、且位于普通 toast 分支之前。
    // 用「return → } → if (auth.kind !== 'code')」整段锚定，避免被 .then 回调里那句
    // `if (!pageAliveRef.current) return` 冒充成「已提前返回」。
    expect(block).toMatch(/return\s*\}\s*if \(auth\.kind !== 'code'\)/)
  })

  test('隐私分支：防连点会复位、提示走可见性/存活守卫、结果走纯判据', async () => {
    const block = await handler()
    // 防连点：拉起前置位
    expect(block).toContain('privacyPromptRef.current = true')
    // 结果回来后必须复位，否则按钮会永久锁死、之后不再弹窗
    expect(block).toContain('privacyPromptRef.current = false')
    // 提示走可见性 / 存活守卫，不裸 toast
    expect(block).toContain('toastIfVisible(')
    expect(block).toContain('pageAliveRef.current')
    // 授权结果经纯判据映射（写反由 phone-bind.test 覆盖）
    expect(block).toContain('privacyAuthorizeHint(authorized)')
  })
})
