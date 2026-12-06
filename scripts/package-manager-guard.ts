/**
 * 包管理器守卫（preinstall）：仓库只允许 Bun。
 *
 * 原先这条规则写在 `AGENTS.md` 的“不要用 npm / pnpm / yarn”里；文字无法阻止
 * `npm install` / `pnpm install` 改写 lockfile 或安装出不同依赖树，所以放到生命周期脚本里。
 * `bun install` 会带 `npm_config_user_agent=bun/...`；npm / pnpm / yarn 各自带自己的前缀。
 */
export function packageManagerError(
  userAgent: string | undefined,
  runsUnderBun: boolean,
): string | null {
  const agent = userAgent?.trim() ?? ''
  if (!runsUnderBun) {
    return agent
      ? `本项目只允许 Bun（packageManager: bun@1.4.4），检测到 ${agent.split(' ')[0]}。请用 bun install。`
      : '本项目只允许 Bun（packageManager: bun@1.4.4）。请用 bun install。'
  }
  if (agent && !agent.startsWith('bun/')) {
    return `本项目只允许 Bun（packageManager: bun@1.4.4），检测到 ${agent.split(' ')[0]}。请用 bun install。`
  }
  return null
}

if (import.meta.main) {
  const error = packageManagerError(
    process.env.npm_config_user_agent,
    Boolean(process.versions.bun),
  )
  if (error) {
    console.error(error)
    process.exit(1)
  }
}
