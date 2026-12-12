# 文档索引

| 文档                                                       | 内容                                                                                                                                   |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| [architecture.md](architecture.md)                         | 系统形态、技术基线、运行时拓扑、HTTP / WebSocket / 异步链路、端口与环境变量、所有权与 Contract 流程                                    |
| [ai-module-guide.md](ai-module-guide.md)                   | AI 能力（助手/点评/润色/识别估价）配置位置、生产环境变量模板、迁移与清理清单                                                           |
| [agent-text-audit.md](agent-text-audit.md)                 | 智能体文本盘点、机制化清单、A/B/C 盲法消融结果与删除决定                                                                               |
| [../apps/web-pc/README.md](../apps/web-pc/README.md)       | PC 浏览器 Web 站的开发、构建与 `/pc/` 生产部署约定                                                                                     |
| [deployment.md](deployment.md)                             | 生产部署手册（Ubuntu + Bun 直跑，不用 Docker）：依赖安装、环境变量、systemd、反代与 HTTPS、发布/回滚、备份与硬约束                     |
| [dev-db-isolation.md](dev-db-isolation.md)                 | 并行 worktree 独立开发数据库：`scripts/dev-db.ts`（`db:dev up/url/drop/list`）的库命名规则、建库/迁移/清理三步、独立容器指向与三条禁令 |
| [rental-availability.md](rental-availability.md)           | 小程序出租方可租日期管理、租客档期规则、交互原型与验收场景                                                                             |
| [campus-pass-backend-spec.md](campus-pass-backend-spec.md) | 广应科校园通行证、成长 EXP / 信用履约、装扮馆及后期原生琉璃广告位与热门求购池的后端 AI 工程技术方案                                    |
| [../CONTRIBUTING.md](../CONTRIBUTING.md)                   | 协作说明与常用开发命令                                                                                                                 |
| [../AGENTS.md](../AGENTS.md)                               | 给 AI agent 的简要项目说明与常用命令                                                                                                   |
| [../README.md](../README.md)                               | 最小启动路径与常用命令                                                                                                                 |

## 关于文档职责

- **README.md**：给人看的快速上手。
- **AGENTS.md**：给 agent 看的操作规程。
- **CONTRIBUTING.md**：协作与所有权规则（放在根目录，GitHub 会在开 PR 时自动提示）。
- **docs/**：需要展开的系统性说明。

新增文档请放在本目录并在上表登记。
