#!/usr/bin/env bun
/**
 * 仓库唯一的“完成前验证”入口：顺序固定为 lint → typecheck → test。
 *
 * 原先 `AGENTS.md` §6 让人按“最窄 → 最宽”手跑四条命令；顺序和是否跑全靠人记。
 * 现在 CI 与本地都用同一组命令，`bun run verify` 是唯一口径。
 */
export const VERIFY_STEPS = [
  { name: 'lint', command: ['bun', 'run', 'lint'] },
  { name: 'typecheck', command: ['bun', 'run', 'typecheck'] },
  { name: 'test', command: ['bun', 'test', '--isolate'] },
] as const

if (import.meta.main) {
  if (!process.env.DATABASE_URL) {
    console.error('[verify] 需要 DATABASE_URL：先 bun run db:up && bun run db:migrate')
    process.exit(1)
  }
  for (const step of VERIFY_STEPS) {
    console.log(`\n[verify] ${step.name}: ${step.command.join(' ')}`)
    const result = Bun.spawnSync({
      cmd: [...step.command],
      stdio: ['inherit', 'inherit', 'inherit'],
    })
    if (result.exitCode !== 0) {
      console.error(`[verify] ${step.name} 失败（exit ${result.exitCode}）`)
      process.exit(result.exitCode ?? 1)
    }
  }
  console.log('\n[verify] 全部通过')
}
