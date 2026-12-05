import { describe, expect, test } from 'bun:test'

/**
 * 出租表单控制器的接线回归（#739 审查）。
 *
 * 仓库没有 Taro 组件渲染基建，`useRentalPublishForm` 是 React hook，不能在 bun test 里
 * 真跑（没有 renderer），所以这里读源码钉住两条最容易回退的语义：
 *
 * 1. **存活判据只看挂载**：`useDidHide` 在页面被盖住（切微信聊天）时就会触发，
 *    拿它当成功 / 失败判据会把在后台完成的提交结果直接丢掉；
 * 2. **成功判据看「是不是这次提交」**：`submitSeq` + `mountedRef`，旧的迟到回调不许
 *    再 toast / 跳转 / 解锁别人的 loading。
 */

async function source(): Promise<string> {
  return Bun.file(new URL('../src/features/rental/publish/use-form.ts', import.meta.url)).text()
}

/** 只留代码：注释里出现 `useDidHide` 不该被当成为接线 */
function codeOnly(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

function sliceFrom(code: string, start: string, end: string): string {
  const from = code.indexOf(start)
  expect(from, `应出现 ${start}`).toBeGreaterThanOrEqual(0)
  const to = code.indexOf(end, from)
  expect(to, `${end} 应出现在 ${start} 之后`).toBeGreaterThanOrEqual(0)
  return code.slice(from, to)
}

describe('出租表单：提交结果的存活判据（#739 审查）', () => {
  test('存活判据不跟页面显隐走：不用 useDidHide / useDidShow 关掉 aliveRef', async () => {
    const code = codeOnly(await source())
    // 页面被盖住不等于组件卸载：显隐钩子一进来就会在切聊天时把结果吞掉
    expect(code).not.toContain('useDidHide')
    expect(code).not.toContain('useDidShow')
    // 只认挂载：effect 的清理函数把 mountedRef 置 false
    const effect = sliceFrom(code, 'useEffect(() => {', '}, [])')
    expect(effect).toContain('mountedRef.current = true')
    expect(effect).toContain('mountedRef.current = false')
  })

  test('提交用序号认「这一次」：旧回调不再 toast / 跳转 / 解锁', async () => {
    const code = codeOnly(await source())
    const submit = sliceFrom(code, 'const submit = useCallback(async () => {', '\n  return {')

    // 序号在发请求之前自增，`isCurrent` 同时校验挂载与序号
    expect(submit).toContain('const seq = submitSeq.current + 1')
    expect(submit).toContain('submitSeq.current = seq')
    expect(submit).toContain(
      'const isCurrent = () => mountedRef.current && submitSeq.current === seq',
    )

    // createRental 之后、成功提示 / 跳转之前必须先过 isCurrent —— 否则后台完成的结果
    // 会作用在一个已经换了账号或已离开的页面上
    const afterCreate = submit.slice(submit.indexOf('await createRental('))
    expect(afterCreate.indexOf('if (!isCurrent()) return')).toBeGreaterThanOrEqual(0)
    expect(afterCreate.indexOf('if (!isCurrent()) return')).toBeLessThan(
      afterCreate.indexOf('Taro.showToast'),
    )
    // catch 也要先判，避免旧请求的错误弹在当前页面上
    expect(afterCreate).toContain('if (!isCurrent()) return')
    // finally 只在仍是本次提交时解锁：旧链不许放开新提交的 loading
    const finallyBlock = submit.slice(submit.indexOf('} finally {'))
    expect(finallyBlock).toContain('if (isCurrent()) setSubmitting(false)')
  })

  test('图片上传同样只认挂载，不认显隐（#761 口径不能回退）', async () => {
    const code = codeOnly(await source())
    const upload = sliceFrom(
      code,
      'const pickAndUpload = useCallback(async () => {',
      'const removeImage',
    )
    expect(upload).not.toContain('aliveRef')
    // 归属判据 = 仍挂载 + 上传代次没被换号推进
    expect(upload).toContain(
      'const active = () => mountedRef.current && uploadEpoch.current === epoch',
    )
    expect(upload).toContain('uploadListingImage(photo, active)')
    expect(upload.match(/if \(!active\(\)\) return/g)?.length ?? 0).toBeGreaterThanOrEqual(5)
  })

  test('选图前铸好上传代次：选图期间换号，A 的图不写进 B 的表单（#739 审查第四轮）', async () => {
    const code = codeOnly(await source())
    const upload = sliceFrom(
      code,
      'const pickAndUpload = useCallback(async () => {',
      'const removeImage',
    )
    // `pickPhotos` 会 await 原生选图 UI，页面在这期间被压住；`epoch` 必须在调用它之前固定，
    // 返回后再读 `uploadEpoch.current` 会读到 `reset()` 推进过的新代次。
    const epochAt = upload.indexOf('const epoch = uploadEpoch.current')
    const pickAt = upload.indexOf('await pickPhotos(remaining)')
    expect(epochAt).toBeGreaterThanOrEqual(0)
    expect(pickAt).toBeGreaterThanOrEqual(0)
    expect(epochAt).toBeLessThan(pickAt)

    // 选图回来先判归属，再决定是否 toast / 上传：正常返回与异常两条路都要先过守卫。
    const rejectedAt = upload.indexOf('if (picked.rejected)')
    expect(rejectedAt).toBeGreaterThan(pickAt)
    // 只看 `pickPhotos` 返回之后的片段：异常路径（catch）与正常返回路径各有一道守卫，
    // 单纯把守卫挪到选图之前不能让它通过。
    const guardsAfterPick =
      upload.slice(pickAt, rejectedAt).match(/if \(!active\(\)\) return/g) ?? []
    expect(guardsAfterPick.length).toBeGreaterThanOrEqual(2)
  })

  test('换号时作废在途提交与上传（#739 审查第三轮）', async () => {
    const code = codeOnly(await source())
    const reset = sliceFrom(code, 'const reset = useCallback(() => {', '\n  }, [])')
    // 只清可见状态挡不住迟到回调：必须同时推进两个代次
    expect(reset).toContain('submitSeq.current += 1')
    expect(reset).toContain('uploadEpoch.current += 1')
    // 旧上传链的计数收尾也不许落到新一代上
    expect(code).toContain('if (active()) setUploading((count) => Math.max(0, count - 1))')
  })
})
