# AGENTS.md（packages/db）

根 [AGENTS.md](../../AGENTS.md) 与 [CONTRIBUTING.md](../../CONTRIBUTING.md) 全部有效；本文件只写本包特有的判断。

## 迁移

- 新迁移只能由 `bun run --filter '@fish/db' generate` 追加，不要手写序号或 journal。历史 migration 的 `tag` / `when` / SQL / snapshot 已由 `src/migrations-history.test.ts` 逐字节冻结；改历史会红。
- rebase 到最新 `main` 后，把自己分支新增的 `.sql` + `meta/*_snapshot.json` + journal 条目删掉再 `generate`，不要手工合并 journal。只允许在**本分支新增条目**之间按 `when` 升序重排。
- 完整门禁：`bun run db:up` → `bun run --filter '@fish/db' migrate`。schema 变更按 `CONTRIBUTING.md` 第 6 节在 PR 里填「DB 变更说明」。

## 测试

- 需要真库的测试用独立 scratch 库，命名先例 `fish_seed_test_${process.pid}` / `fish_migration_test_${process.pid}`；不要拿 `fish` 主库当测试库。
- seed 的 TRUNCATE 清单由 `src/seed-tables.ts` 从最新 migration snapshot 派生；新增表会自动清理。只有 `SEED_KEPT_TABLES` 里的三张台账例外，新增例外必须在那里写理由。
