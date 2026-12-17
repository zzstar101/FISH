# @fish/miniapp

FISH（鱼小应）的微信小程序客户端（Taro 4 + React 18 + TypeScript）。

## 常用命令

```bash
bun run dev:miniapp      # 等价于 taro build --type weapp --watch
bun run build:miniapp    # Taro 构建后检查所有 JS 产物的 ES5 语法
bun run --filter '@fish/miniapp' typecheck
```

产物在 `dist/`（已 gitignore）。

小程序 Babel 使用独立的 iOS 9 / Android 5 目标；`mini.compile.include` 同时包含
contracts 源码、Zod 及 Taro 使用的 tslib，避免依赖中的现代语法直接进入 `vendors.js`。
生产构建会自动运行 Acorn ES5 解析检查，发现不兼容语法时退出失败。
开发 watch 编译完成后也可运行 `bun run --filter '@fish/miniapp' check:es5` 检查当前产物。
这只验证语法兼容；首次启动、登录、首页与自定义 TabBar 仍需真机冒烟验证。
微信开发者工具保持 `es6: false` 和 `enhance: false`，重新编译前清除旧缓存。

## 用微信开发者工具打开

打开**仓库里的 `apps/miniapp` 目录**即可：根 `project.config.json` 里的 `miniprogramRoot` 指向
`./dist`，Taro 在构建时会把 `dist/project.config.json` 的 `miniprogramRoot` 改写成 `"./"`。
也可以直接打开 `apps/miniapp/dist`，两者都成立。

仓库 `project.config.json` 里的 `appid` 就是正式小程序「鱼小应」的 `wx61b67a115826647e`：不注入
`TARO_APP_ID` 时，构建产物、开发者工具打开与 `cli upload` 都落在它上面。（#172 曾随开发者工具回写
提交过一个与本项目无关的 `wx4e8a1988208bcd17`，按它构建的上传会进到别的小程序、版本管理里看不到，
已移除，不要再写回来。）AppID 本身不是密钥，可以进仓库；**不要**往仓库里写
AppSecret / Access Token / 私钥。AppSecret 只放服务器 API 的 env（`WECHAT_APP_SECRET`，见
`docs/deployment.md`）。AppSecret 只放服务器 API 的 env（`WECHAT_APP_SECRET`，见
`docs/deployment.md`）。

### 切换 AppID

AppID 在构建时注入，只会写进被 gitignore 的 `dist/project.config.json`，不动源码文件（Taro 的实现：
`@tarojs/cli/dist/presets/files/generateProjectConfig.js` 里
`origProjectConfig.appid = process.env.TARO_APP_ID || origProjectConfig.appid`）：

```bash
TARO_APP_ID=wx你的appid bun run build:miniapp
```

开发者工具登录的微信号必须是该 AppID 的开发者，否则 `cli open` / GUI 打开会报
`不存在此 AppID (code 10)` 或无权限。

### 构建并上传体验版

> **推荐（自动化发版）**：生产体验版统一走 `.github/workflows/release.yml`（详见 [.agents/skills/fish-release/SKILL.md](../../.agents/skills/fish-release/SKILL.md)）。工作流会先将同一提交部署到生产 API 并通过公网验收，再在固定 IP 生产机上调用 `miniprogram-ci` 上传体验版（微信 `-v` 自动使用目标正式号 `X.Y.Z`，`desc` 标明 `vX.Y.Z-rc.N (<sha>)`）。下方本地 CLI 命令仅用于应急手工上传。

正式小程序 AppID 为 `wx61b67a115826647e`（与仓库 `project.config.json` 一致；命令里仍显式注入，防止本地
`.env` 里的 `TARO_APP_ID` 把它覆盖），后端为 `https://yuxiaoyingai.com/api`。在**干净的 `origin/main`
worktree** 里构建，不要用带未提交改动的工作区：

```bash
set -e   # 构建或 ES5 检查失败就停下，绝不上传半成品
VERSION=0.0.6  # 本次上传版本：构建与 upload 必须共用此值
TARO_APP_VERSION="$VERSION" TARO_APP_ID=wx61b67a115826647e TARO_APP_API_BASE=https://yuxiaoyingai.com/api bun run build:miniapp

CLI=/Applications/wechatwebdevtools.app/Contents/MacOS/cli   # macOS 默认安装位置
$CLI islogin                                                 # 未登录：$CLI login 扫码
$CLI open --project "$PWD/apps/miniapp/dist"                 # 先打开一次，否则 upload 可能报「需要重新登录」
$CLI upload --project "$PWD/apps/miniapp/dist" -v "$VERSION" -d "内部测试 $VERSION（origin/main <sha>）"
```

关于页与设置页优先显示微信 `getAccountInfoSync().miniProgram.version`；开发版/体验版旁边另有环境胶囊。
微信未返回版本时，显示构建时注入的 `TARO_APP_VERSION`，因此必须与上传 `-v` 使用同一值；
两者均未提供时显示「版本未知」，不会把某个旧版本写死为兜底。本地开发也可显式设置该变量。
发版流程另行注入 `TARO_APP_RELEASE_VERSION`（如 `1.2.3-rc.2`）。仅体验版在基础版本匹配时显示完整 RC 版本，
同一包转正后自动隐藏 RC 后缀。微信上传版本和请求头仍使用 `X.Y.Z`。

构建到上传之间不要在同一个 worktree 里再跑别的构建（包括 `dev:miniapp` 的 watch）：它们共用 `dist/`，
上传的产物可能混进另一份 AppID / API 配置。

上传后是「开发版本」：到 mp.weixin.qq.com → 管理 → 版本管理 里「选为体验版」，再在 成员管理 → 体验成员
里加人。体验版同样校验服务器域名（开发管理 → 开发设置 → 服务器域名），需要配好：

| 类型         | 域名                                                                                                             |
| ------------ | ---------------------------------------------------------------------------------------------------------------- |
| request      | `https://yuxiaoyingai.com`、`https://s3.yuxiaoyingai.com`、对象存储桶域名（预签名直传，见 `docs/deployment.md`） |
| socket       | `wss://yuxiaoyingai.com`（`/api/ws/chat` 由 API 地址推导）                                                       |
| downloadFile | `https://yuxiaoyingai.com`、`https://s3.yuxiaoyingai.com`                                                        |

## 接后端：API 地址怎么给

小程序**没有** PC Web 那样的同源代理（`apps/web-pc/vite.config.ts` 的 `/api` 代理转发），
请求必须写绝对地址。地址在构建期由环境变量注入：

```bash
TARO_APP_API_BASE=https://api.example.com bun run build:miniapp
```

不设置时回落到 `http://localhost:3000`（本机 API），方便在开发者工具里直接跑。
注入点是 `config/index.ts` 的 `defineConstants.__API_BASE__`，读取处是 `src/lib/api-base.ts`。

页面取数一律走 `src/features/fetchers.ts`：**先请求后端；只有显式演示构建才允许退回本地 mock**。
生产口径下后端挂掉、域名配错或契约漂移时，页面显示错误态（`components/load-error`）而不是
fixture 数据 —— 假商品比错误态更糟，这一点在 #91 的评审里被明确要求过。

是否允许回退由构建期常量 `__ALLOW_MOCK_FALLBACK__` 决定（注入点 `config/index.ts`，**未注入即关闭**）：

```bash
TARO_APP_MOCK=1 bun run build:weapp   # 本地演示：没有后端也看得到 mock 页面（评审 / 截图用）
bun run build:weapp                   # 默认：不退 mock，失败即错误态
bun run dev:weapp                     # 联调：同样不退 mock（#304 起 development 不再自动打开）
```

**`NODE_ENV=development` 不再打开回退**（#304 / #182）：`dev:weapp` 是「接着真实后端联调」的构建，
静默回退会把演示订单（`t-*` / `l-*` 假 id）摆进订单页，点「打开二维码」进真实面交页只会拿
404「找不到这笔交易」。要看演示数据就显式 `TARO_APP_MOCK=1`。演示构建里退回的订单卡带
「演示数据」角标，且「打开二维码」「查看会话」「取消交易」「评价」四条路径只提示、不请求。

H5 预览产物（`preview/build.mjs`）**显式打开**回退（`__ALLOW_MOCK_FALLBACK__` / `__DEMO_AUTH__` /
`__DEMO_AI_POLISH__` 三个常量各自注入 `true`）—— 那份 bundle 只用于本地评审与像素测量，
不是生产。已接接口的页面见 `DESIGN.md` §0。

## 三个容易踩回去的坑

这两处都不是「可选的优化」，改动前请先读完。

### 1. `config/index.ts` 的 `mini.compile.include` 必须放在 `mini` 这一层

`@fish/contracts` 的 `exports` 直接指向 `src/*.ts`（源码即产物）。一旦有代码**值导入**契约，
webpack 会因为「默认不编译 `node_modules` 下的文件」直接报错：

```
ModuleParseError: Module parse failed: Unexpected token
> export type HealthResponse = z.infer<typeof HealthResponseSchema>
```

所以需要把 `packages/contracts/src` 加进 babel-loader 的 `include`。

关键点：写**顶层** `compile` 是无效的。`@tarojs/service@4.2.1` 的 `Config.js#getConfigWithNamed`
只把「白名单字段 + `mini` 块 + 平台块（`weapp`）」合并成 runner 配置，顶层 `compile` 会被静默丢弃，
runner 拿到的 `config.compile` 是空对象 —— 不报错，只是不生效。放在 `mini.compile` 才落到
`MiniWebpackModule.getScriptRule()` 读取的位置。

### 2. 根 `package.json` 的 `@types/react` 固定为 `^19.3.0`

Taro 4.2.1 的 `@tarojs/react` peer 是 `react: ^18`，而 `packages/ui` / `apps/web-pc` 用 React 19，
两个大版本必然并存。小程序引入 React 18 后，bun 会把 lock 里的**默认提升条目**从
`@types/react@19.3.0` 改写成 `18.3.31`，于是 `node_modules/.bun/**` 下第三方包（`cmdk` / `vaul` /
`lucide-react`）的 `.d.ts` 全部解析到 React 18 类型，`@fish/ui` 与 `@fish/web-pc` 立刻报错：

```
error TS2322: Type 'React.ReactNode' is not assignable to type
  '.../node_modules/.bun/@types+react@18.3.31/.../ReactNode'.
  Type 'bigint' is not assignable to type 'ReactNode'.
```

在根 devDependencies 显式声明 `@types/react: ^19.3.0` 可以把默认提升条目钉回 19。
删掉这一行就会复现上面的报错（`packages/ui` 与 `apps/web-pc` 仍各自嵌套 19，但 `.bun/**` 内部的解析已经坏了）。

### 3. 副作用：lock 里「提升默认条目」的 react 变成了 18

引入 React 18 后，`bun.lock` 中 `react` / `react-dom` / `scheduler` 的**提升默认条目**从 19.3.0 变成 18.3.1
（`node_modules/.bun/node_modules/react -> react@18.3.1`）。这是新增一个「受约束更强」的消费者后的正常结果，
且**当前无实际影响**：

- `packages/ui` / `apps/web-pc` 各自嵌套 `react@19.3.0`（`apps/web-pc/dist` 里只有一个 React 实例）
- `@tarojs/react` 与 `@tarojs/plugin-framework-react` 各自嵌套 `react@18.3.1`
- 实测 `node_modules` 下名为 `react` 的 symlink：75 个指向 `react@19.3.0`，6 个指向 `react@18.3.1`
  （`@tarojs/*` 及其拉起的 `react-dom@18.3.1` / `react-reconciler@0.29.0`），且 18 的那几个都不在 web-pc 的浏览器模块图里

需要注意的只有一件事：**将来在 `apps/web-pc` 侧新增依赖时，不要依赖「提升兜底」拿到 React**，
要在 package.json 里显式声明；否则可能静默拿到 18。
