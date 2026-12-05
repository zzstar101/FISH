# FISH 小程序「发现首页」UI 优化与结构收敛方案（方案 B · 利落宽屏电影画报版）

> **文档状态**：设计方案已由 Owner 确认并落档（基于 `feat/miniapp-campus-pass-ui` 分支与原版 `HEAD = e201eaee` 对比；先落档视觉契约，再实施代码与守门测试同步）。
> **改造范围**：`apps/miniapp/src/pages/home/index.{tsx,scss}`、`apps/miniapp/src/pages/home/rental-channel.tsx`、`apps/miniapp/src/components/native-glass-ad-slot/index.scss`（Hero 广告帧同步适配）；**零后端接口与 `@fish/contracts` 变更**。
> **关联真源**：
> - 小程序视觉与工程约定：[DESIGN.md](../DESIGN.md)
> - 全链路重构参考：[luminous-glass-v3-1-plan.md](./luminous-glass-v3-1-plan.md)
> - 小程序端上开发验证工作流：[miniapp-dev-workflow.md](../../../docs/miniapp-dev-workflow.md)
> - 门禁测试：[glass-surfaces.test.ts](../tests/glass-surfaces.test.ts) / [home-v31-visual.test.ts](../tests/home-v31-visual.test.ts) / [home-vision-wiring.test.ts](../tests/home-vision-wiring.test.ts) / [home-banner.test.ts](../tests/home-banner.test.ts) / [home-hero-band-geometry.test.ts](../tests/home-hero-band-geometry.test.ts)

---

## 一、Owner 拍板结论（4 项核心定稿）

对照微信开发者工具实机截图与多轮交互渲染图评审，首页正式定案如下：

1. **搜索和拍照退回原版本（`HEAD = e201eaee`）**
   - 顶栏移除「● 广应科」实时微胶囊与右侧两个独立圆钮。
   - 恢复原版「左品牌 `BRAND.lockup` + 中完整白色搜索胶囊（`64rpx` 与微信胶囊等高）」结构：胶囊左侧为独立相机识图热区（`onCameraTap` 阻断冒泡直达识图页），中间为搜索提示文案，右侧为放大镜图标。
2. **租赁不单开一页，直接融入分类栏原地切换**
   - 删除顶栏下方整行「闲置 | • 租赁」双频道分段栏（`.home__channel-row`，直接释放 `102rpx` 垂直空间）。
   - 关闭首页顶栏下的独立「许愿回响」命中条（首页保持极简单列节奏；愿望命中统一在「许愿」Tab 与「我的」回响罗盘承接）。
   - 将带香槟金圆点与微金描边的 **`• 租赁`** 直接融入首页横向分类栏第 2 位（紧随 `精选` 之后）；点击后在首页**原地切换**租赁精选 Hero、二级品类/筛选条（含右侧 `我的租赁 ›`）与双列租赁画廊卡，**不跳转** `rental-square` 新页。
3. **Hero 组件采用「方案 B · 全出血宽屏电影画报」，定高 `416rpx`（严格 ≤ 40%）**
   - 高度由 `710 × 0.8125 = 577rpx`（iPhone SE 内容区占 55%、压死首屏商品流）收紧至 **`416rpx`（`208pt`）**：
     - iPhone 15（390×844pt）：整屏占比约 **24.6%**，内容区占比约 **31.3%**；
     - iPhone SE（375×667pt）：整屏占比约 **31.2%**，内容区占比约 **39.6%**；
     - 全机型严格满足 **≤ 40%**，同时保留旗舰画报份量，首屏下方清晰露出第一排双列瀑布流。
   - **去厚重白托盘**：移除遮挡下部 1/3 画面的白色圆角大底盒（`.home__hero-tray`），改用底部通透深色渐层暗幕直接承托高对比白字标题/副信息，右下角配高光白瓷等宽价格胶囊（闲置态）或香槟金日租胶囊（租赁态）。
   - 闲置 Hero 与租赁 Hero **严格同高 `416rpx`**，切到 `• 租赁` 时页面顶部几何零跳动。
4. **全页圆角收紧至「利落 `24rpx` 档」**
   - 告别过圆的胶囊/大弧感：Hero 外框 `24rpx`、价签与按钮 `16rpx`、分类栏标签 `18rpx`、角标 `12rpx`、首页商品卡 `20rpx`、页头底弧 `36rpx`（仅顶栏搜索胶囊保持全胶囊圆角，与微信原生胶囊协调对齐）。

---

## 二、页面信息架构与空间骨架

### 2.1 首页「精选 / 闲置分类」态

```text
┌─────────────────────────────────────────────────────┐ ← TopBar（fixed + 自带 .topbar__spacer）
│ [🐟 鱼小应]   ( 📷 搜「键盘」「考研教材」       🔍 )  (•••|◎) │ ← 退回原版 64rpx 白色搜索胶囊
├─────────────────────────────────────────────────────┤
│  ┌───────────────────────────────────────────────┐  │ ← .home__banner-swiper（高 416rpx，圆角 24rpx）
│  │ [● 校内精选 · 全新]                  [同校认证] │  │   方案 B · 全出血宽屏电影画报（无白托盘）
│  │                                               │  │   底部通透暗幕渐层（transparent → rgba(15,23,42,.88)）
│  │  全新欧芹大蒜盐                                │  │   白字主标题（--fs-lead 加粗）+ 副信息
│  │  全新 · 其他闲置 · 3人想要             [ ¥1 › ] │  │   右下白瓷价签（16rpx 圆角，等宽数字）
│  └───────────────────────────────────────────────┘  │
│                       ▬  •  •                       │ ← 紧凑轮播指示点（多帧时展示）
│  [ 精选 ] [ • 租赁 ] [ 教材书籍 ] [ 数码电子 ] [ 代步… ] │ ← 利落 18rpx 圆角分类条（含「• 租赁」）
├─────────────────────────────────────────────────────┤ ← .home__head 底部圆角 36rpx（流内容器，不写死高）
│  ┌─────────────────────┐  ┌─────────────────────┐   │
│  │ [九成新]            │  │ [急出]              │   │ ← 首屏直接露出第一排双列商品瀑布流
│  │    商品实拍图       │  │    商品实拍图       │   │   卡片圆角 20rpx
│  │ 京造 K2 无线机械键盘 │  │ 考研数学一全套真题  │   │
│  │ ¥168       5人想要  │  │ ¥25       12人想要  │   │
│  └─────────────────────┘  └─────────────────────┘   │
└─────────────────────────────────────────────────────┘ ← padding-bottom: 148rpx（让出悬浮 TabBar）
```

### 2.2 点击分类栏「• 租赁」原地切换态（不单开页）

```text
┌─────────────────────────────────────────────────────┐
│ [🐟 鱼小应]   ( 📷 搜相机、Switch、iPad…       🔍 )  (•••|◎) │ ← 搜索占位同步切为租赁提示；点击展开租赁检索
├─────────────────────────────────────────────────────┤
│  ┌───────────────────────────────────────────────┐  │ ← 同高 416rpx 深海全出血电影画报（零跳动）
│  │ [● 今日可取]                   [✦ 校园数码租赁] │  │   1px 香槟金微描边 + 底部通透暗幕
│  │                                               │  │
│  │  富士 X-S20 微单相机套机                       │  │
│  │  九成新 · 免押 · 可租 1–7 天       [ ¥35/天 ]  │  │   右下香槟金渐层日租标签（16rpx 圆角）
│  └───────────────────────────────────────────────┘  │
│  [ 精选 ] [ • 租赁(曜黑金) ] [ 教材书籍 ] [ 数码电子 ]… │ ← 同一条分类栏，原地高亮「• 租赁」
│  [全部] [相机] [游戏机] [平板] [筛选 ▾]   [我的租赁 ›] │ ← 仅租赁态展开的紧凑二级筛选行 + 订单入口
├─────────────────────────────────────────────────────┤
│  ┌─────────────────────┐  ┌─────────────────────┐   │
│  │ [● 今日可取]        │  │ [● 明日可取]        │   │ ← 双列租赁画廊票券卡（圆角 20rpx）
│  │ Switch OLED         │  │ iPad Air 5 + 电容笔 │   │
│  │ ¥18/天      押 ¥300 │  │ ¥22/天         免押 │   │
│  └─────────────────────┘  └─────────────────────┘   │
└─────────────────────────────────────────────────────┘
```

---

## 三、精确尺寸、圆角与配色规格（SCSS `px = rpx = 设计稿 pt × 2`）

> 所有 SCSS 尺寸按 `DESIGN.md §1` 换算（`1pt = 2px = 2rpx`），颜色严守 `src/styles/_token-vars.scss` 令牌，禁止 `color-mix()` / `oklch()`。

### 3.1 尺寸与圆角总表（利落 `24rpx` 档）

| 组件 / 区域                           | SCSS 尺寸（`px` = `rpx`）                | 圆角（`px` = `rpx`） | 说明                                                                                                                          |
| :------------------------------------ | :--------------------------------------- | :------------------- | :---------------------------------------------------------------------------------------------------------------------------- |
| 页头流内容器 `.home__head`            | 高度由内容决定（禁写死）                 | `0 0 36px 36px`      | 保留浅蓝水波折光底，收紧底部大弧                                                                                              |
| 品牌 Logo `.home__logo-wrap`          | `202px × 48px`                           | —                    | 恢复 `HEAD` 原版比例（移除 `● 广应科` 胶囊）                                                                                  |
| 顶栏搜索胶囊 `.home__search`          | `height: 64px`、`padding: 0 22px`        | `var(--r-pill)`      | 恢复 `HEAD` 原版；相机独立热区 `.home__search-cam-hit` 宽 `56px` 高 `64px`（负 `margin` 零位移）                              |
| 首页许愿回响条                        | **不渲染**                               | —                    | 关闭首页独立回响条，释放垂直空间                                                                                              |
| 频道分段栏 `.home__channel-row`       | **移除**                                 | —                    | 租赁并入分类栏，释放 `102rpx`                                                                                                 |
| 闲置 Hero `.home__banner-swiper`      | `height: 416px`、`margin: 16px 20px 0`   | `24px`               | 全出血实拍图 + 底部暗幕；严格 ≤ 40%                                                                                           |
| 租赁 Hero `.home__rental-hero`        | `height: 416px`、`margin: 16px 20px 0`   | `24px`               | 与闲置 Hero 严格同高，切换零跳动                                                                                              |
| Hero 左上/右上角标                    | `padding: 8px 16px`                      | `12px`               | 闲置：`● 校内精选 · {成色}` + `同校认证`；租赁：`● {可取态}` + `✦ 校园数码租赁`                                               |
| Hero 底部暗幕 `.home__hero-scrim`     | `position: absolute; inset: 0`           | 继承 `24px`          | `linear-gradient(180deg, rgba(15,23,42,0.14) 0%, rgba(15,23,42,0.04) 38%, rgba(15,23,42,0.62) 76%, rgba(15,23,42,0.88) 100%)` |
| Hero 右下价签 `.home__hero-price`     | `height: 68px`、`padding: 0 28px`        | `16px`               | 闲置：白瓷底 `#ffffff` + `--fg` 等宽价；租赁：香槟金渐层 `linear-gradient(135deg, #fde68a, #f3ca82)` + `#0f172a`              |
| 轮播指示点 `.home__banner-dot`        | 未选中 `10px × 10px`、当前 `32px × 10px` | `6px`                | 置于 Hero 下方居中（`margin-top: 12px`），保留无障碍点击热区                                                                  |
| 分类横滑项 `.home__cat`               | `min-height: 68px`、`padding: 0 26px`    | `18px`               | 选中态 `#0f172a` 底白字；`• 租赁` 未选中带金点与 `var(--gold-border)`，选中态深海黑 `#0f172a → #1c2e52` + `#f3ca82` 字与金点  |
| 租赁二级筛选芯片 `.home__rental-chip` | `min-height: 48px`、`padding: 0 18px`    | `12px`               | 仅在当前分类为 `RENTAL` 时展示在分类栏正下方；行尾配 `我的租赁 ›`（`12px` 圆角、浅金底 `var(--gold-soft)`）                   |
| 首页双列商品卡 / 租赁卡               | 两列瀑布流 / 双列画廊                    | `20px`               | 收紧卡片外圆角与封面角标（`12px`）                                                                                            |

### 3.2 关键交互与状态流转

1. **搜索与识图交互**：
   - 闲置分类下：点击 `.home__search` 跳 `/pkg-browse/pages/search/index`；点击左侧 `.home__search-cam-hit` 阻断冒泡（`event.stopPropagation()`）并执行 `visionSearch()`（保留 `visionBusy` 防重入守卫）。
   - `RENTAL` 分类下：`.home__search-ph` 动态显示 `搜相机、Switch、iPad…`（已应用关键词时展示当前词）；点击胶囊切换页内折叠检索条（`rental.toggleSearch()`）并滚顶；点击左侧相机图标仍可正常进入拍照识图。
2. **分类栏与吸顶导航（`.home__catnav`）联动**：
   - 统一分类列表顺序（当 `RENTAL_ENTRY_ENABLED === true` 时）：`ALL(精选)` → `RENTAL(租赁)` → `BOOKS` → `DIGITAL` → `TRANSPORT` → `DAILY` → `SPORTS` → `APPAREL` → `BEAUTY` → `OTHER`。
   - 点选 `RENTAL` 时在首页原地切入租赁视图（`channel = 'RENTAL'`），不再调用 `Taro.navigateTo({ url: '/pkg-rental/pages/rental-square/index' })`。
   - 点选其它任意闲置分类时原地切回闲置视图（`channel = 'IDLE'` 并加载对应 `category`），关闭租赁检索/筛选浮层。
   - 页面滚过 `.home__cats-wrap` 后，吸顶白名单玻璃导航 `.home__catnav` 同样展示完整的一级分类（含 `• 租赁`），让用户在深滚动浏览租赁或闲置时均可一键切回任意分类，不丢失导航上下文。
3. **Hero 轮播第 2–3 帧原生广告（`NativeGlassAdSlot variant="hero"`）**：
   - 同步适配 `height: 100%`（承接 `416rpx`）、`border-radius: 24px`；移除原 `.native-ad--hero .native-ad__copy` 的白色圆角大托盘盒子，改用与方案 B 一致的底部深色渐层暗幕 + 白字标题/副标题 + 右下浅金利益胶囊，确保轮播切换风格与高度完全统一。

---

## 四、不可妥协的工程红线

1. **隐私红线（`#86`）**：Hero 副信息仅展示真实字段（成色、分类、想要数），严禁出现学院/宿舍楼栋/分钟面交等占位或未采集文案。
2. **租赁资金红线（`#704 M0`）**：租赁 Hero 与卡片仅按真实 `depositCents === 0` 显示「免押」或 `押 ¥xx`，不虚构平台垫付或认证免押承诺。
3. **Android 玻璃性能红线（`#758` · `glass-surfaces.test.ts`）**：`pages/home/index.scss` 内**仅 `.home__catnav` 允许使用 `backdrop-filter`**；Hero、角标、分类标签、搜索胶囊、租赁筛选条一律使用静态不透明/半透明底色与渐变，严禁新增实时模糊。
4. **字号与构建红线**：严守 `--fs-*` 偶数令牌（不新增裸字号字面量）；主包体积维持 `< 1984KB`。

---

## 五、代码落地清单与验收门禁

### 5.1 涉及改动文件

| 文件                                                                                                             | 改动要点                                                                                                                                                                                                                                                                                             |
| :--------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [apps/miniapp/src/pages/home/index.tsx](../src/pages/home/index.tsx)                                             | 恢复原版 `TopBar` 搜索胶囊 + `onCameraTap`；移除 `.home__channel-row` 与首页 `wishEcho` 请求/渲染；把 `RENTAL` 融入分类栏与 `.home__catnav` 实现原地切换；Hero 改方案 B（移除 `.home__hero-tray`，增加 `.home__hero-scrim` 与底栏排版）。                                                            |
| [apps/miniapp/src/pages/home/index.scss](../src/pages/home/index.scss)                                           | 恢复 `.home__logo-wrap`（202×48）与 `.home__search`（64 高 + 相机热区）；删除 `.home__channel-*` / `.home__wish-echo*` / `.home__quick-action*`；Hero 闲置与租赁统一 `416px` 高 + 方案 B 暗幕样式；收紧圆角至利落 `24px` 档（外框 `24px`、价签 `16px`、分类 `18px`、角标 `12px`、页头底弧 `36px`）。 |
| [apps/miniapp/src/pages/home/rental-channel.tsx](../src/pages/home/rental-channel.tsx)                           | 租赁 Hero 同步切为方案 B 全出血暗幕结构；原先的品类条收口为分类栏下方的紧凑二级筛选条 + 行尾 `我的租赁 ›` 入口。                                                                                                                                                                                     |
| [apps/miniapp/src/components/native-glass-ad-slot/index.scss](../src/components/native-glass-ad-slot/index.scss) | `.native-ad--hero` 同步收紧为 `24px` 圆角并切换底部通透暗幕，与 `416rpx` Hero 轮播帧无缝对齐。                                                                                                                                                                                                       |
| [apps/miniapp/src/components/product-card/index.scss](../src/components/product-card/index.scss)（或首页覆写）   | 首页卡片圆角按 `20px`（角标 `12px`）统一收紧（若其它页需保留 `20pt`，仅在首页作用域或按 `DESIGN.md` 统一）。                                                                                                                                                                                         |

### 5.2 守门测试同步清单

- [apps/miniapp/tests/home-vision-wiring.test.ts](../tests/home-vision-wiring.test.ts)：从检查 `.home__quick-action` 切回检查原版 `.home__search`、`.home__search-cam-hit`、`onCameraTap` 阻断冒泡及 `visionBusy` 守卫。
- [apps/miniapp/tests/home-v31-visual.test.ts](../tests/home-v31-visual.test.ts)：更新断言为原版 `.home__search`、Hero `416px` 方案 B（`.home__hero-scrim`、无 `.home__hero-tray`、无 `.home__channel-seg` / `.home__wish-echo`）、利落 `24px` 圆角及 `.home__catnav` 白名单玻璃规范。
- [apps/miniapp/tests/home-banner.test.ts](../tests/home-banner.test.ts) / [apps/miniapp/tests/home-hero-band-geometry.test.ts](../tests/home-hero-band-geometry.test.ts) / [apps/miniapp/tests/glass-surfaces.test.ts](../tests/glass-surfaces.test.ts)：复跑并确认全部通过。

### 5.3 验证顺序与端上门禁

1. `bun test --isolate apps/miniapp/tests/home-*.test.ts apps/miniapp/tests/glass-surfaces.test.ts`
2. `bun run --filter '@fish/miniapp' typecheck`
3. `bun run lint`
4. `bun test --isolate`
5. 按 [docs/miniapp-dev-workflow.md](../../../docs/miniapp-dev-workflow.md) 在微信开发者工具里逐态验证（闲置精选、分类切换、点选「• 租赁」原地切换、租赁二级筛选/我的租赁、搜索与拍照识图、上滑吸顶导航），演示结果经 Owner 认可后方可合入。
