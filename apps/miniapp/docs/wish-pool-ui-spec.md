# FISH 小程序「许愿回响」整页 UI 改版方案（纯 WXSS 锦鲤许愿池版）

> **文档状态**：设计方案已定稿落档（待 Owner 拍板后，按 [DESIGN.md §0–§6](../DESIGN.md)「先更新视觉契约与守门基线，再实施代码」流程落地，本轮未改动业务源码）。
> **改造范围**：`apps/miniapp/src/pages/wish/index.{tsx,scss}` 整页 UI 与交互重构 + 最小路由预填联动（`pkg-social/pages/wish-publish/index.tsx`、`pages/sell/index.tsx`）；**零后端接口与 `@fish/contracts` 变更**。
> **关联真源**：
> - 小程序视觉与工程约定：[DESIGN.md](../DESIGN.md)
> - 全链路重构参考：[luminous-glass-v3-1-plan.md](./luminous-glass-v3-1-plan.md)
> - 小程序端上开发验证工作流：[miniapp-dev-workflow.md](../../../docs/miniapp-dev-workflow.md)
> - 静态资产生成器：[tools/artwork/build.ts](../tools/artwork/build.ts)
> - 门禁测试：[glass-surfaces.test.ts](../tests/glass-surfaces.test.ts) / [wish-dim-card-values.test.ts](../tests/wish-dim-card-values.test.ts) / [wish-v31-structure.test.ts](../tests/wish-v31-structure.test.ts)

---

## 一、现状痛点与整页改版目标

对照现网 [pages/wish/index.tsx](../src/pages/wish/index.tsx) 与实机截图，当前「许愿回响」页面存在 5 个核心体验断层：

1. **缺乏「池」的空间容器感**：整页仅平铺 `--grad-page-glass` 背景，顶栏之下直接接白板列表；尤其在加载失败或空态时，大面积留白让页面看起来像传统表单后台。
2. **「最像池子」的热门求购被压到最底且语义割裂**：`.hot`（广应科热门求购池）虽然消费了 `GET /wishes/trending`，但排在 `wish__list` 最下方（[index.tsx:525-566](../src/pages/wish/index.tsx#L525-L566)）；切到「愿望池」时先看到两行 k-匿名说明文与扁平卡片，没有「水池」的俯瞰感与灵动感。
3. **空态与异常态直接露白板**：`state === 'loading'` / `state === 'failed'` 或空列表时（[index.tsx:326-332](../src/pages/wish/index.tsx#L326-L332)），页面失去视觉锚点。
4. **愿望池卡片缺少双边交易闭环**：`.pool` 卡目前是纯静态展示（[index.tsx:489-520](../src/pages/wish/index.tsx#L489-L520)），既不能一键跟投「我也想要」，也不能让卖家顺手点「我有闲置」转化为供给。
5. **终态卡片情感区分缺失**：`FULFILLED`（愿望达成）与 `CLOSED`（已关闭）共用 `.mw--dim` 灰卡（[index.tsx:409-410](../src/pages/wish/index.tsx#L409-L410)），用户圆梦后没有正向成就反馈。

### 核心设计模型：岸上 → 池面 → 池底清单

将整页重构为**「岸上极简顶栏 → 纯 WXSS 立体锦鲤许愿池 → 池底高效率清单」**三层空间，扣合 **FISH** 品牌意象与 V3.1「晴光水韵」：

- **主推视觉风格**：**方案 A · 晴光锦鲤池**（与首页发现、自定义悬浮底栏 100% 同脉，清澈浅水渐变 + 香槟金许愿币 + 鎏金/冰蓝双锦鲤）。
- **可选氛围变体**：**方案 B · 星夜锦鲤池**（仅替换池台与水池局部色板，呼应 `DESIGN.md` 租赁频道深海黑金质感；池下列表仍保持白琉璃高可读性）。

---

## 二、整页信息架构、安全区与 4 态视图全览

### 2.1 整页空间骨架

```text
┌─────────────────────────────────────────────────────┐ ← paddingTop: nav.totalHeight + 12px
│ 许愿回响                         [ 我的 N | 愿望池 M ] │ ← 层 1 · 岸上极简顶栏（胶囊避让微信原生按钮）
│ 投币入池，同校有货自动推给你                           │
├─────────────────────────────────────────────────────┤
│  ╭───────────────────────────────────────────────╮  │ ← 层 2 · .wish-basin__rim（微凸白瓷/曜石池台）
│  │ ╭───────────────────────────────────────────╮ │  │   └─ .wish-basin__water（纯 WXSS 6 层渲染）
│  │ │ [● 广应科锦鲤池 · N 枚热愿]             [?] │ │  │      · 池底鹅卵石 & 琉璃荷叶（透明 PNG）
│  │ │                                           │ │  │      · 沉底许愿金币（随投币递增）
│  │ │     (✦ iPad电容笔 18)    (校园山地车 12)   │ │  │      · 流动焦散波光 + 纯 CSS 巡游双锦鲤
│  │ │   (机械键盘 7)   [🐟 鎏金]   (民谣吉他 6)  │ │  │      · 错落许愿币/水泡 + 点水扩散涟漪
│  │ ╰─────────────────────┬─────────────────────╯ │  │
│  ╰─────────────── [ ✦ 投一枚心愿 ] ──────────────╯  │ ← 骑缝主 CTA（--btn-h-md 80px，替代右上旧按钮）
├─────────────────────────────────────────────────────┤
│ 全部 6   数码 2   代步 1   书籍 1   乐器 1   日用 1   │ ← 层 3 · 池底清单区
│ ┌─────────────────────────────────────────────────┐ │
│ │ ▎iPad 电容笔                         已命中 2 件 › │ │   - 「我的」：已命中金条卡 / 寻物蓝点卡 /
│ │  预算 ¥60–120 · 数码                             │ │     已圆梦薄荷卡 / 已关闭灰卡
│ │  ── 愿望成真 · 水底传来 2 道回响 ──               │ │   - 「愿望池」：共鸣热度标 + 常见预算 +
│ │  ┌───────────────────────────────────────────┐  │ │     「+ 我也想要」&「我有闲置 ›」双向闭环
│ │  │ [图] Apple Pencil 二代   ¥118   [ 去看看 ] │  │ │
│ │  └───────────────────────────────────────────┘  │ │
│ └─────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────┘ ← padding-bottom: 148px（让出悬浮 TabBar）
```

> **布局铁律**：根节点 `.wish` **严禁**设置 `overflow-x: hidden`，否则会导致页面退化为局部滚动容器并破坏悬浮 `custom-tab-bar` 定位（见 [pages/wish/index.scss:19-22](../src/pages/wish/index.scss#L19-L22)）；横向溢出裁切由 `.wish-basin__water`、`.mw` 等子容器各自处理。

### 2.2 四套页面状态全览

| 页面状态                 | 触发条件                                                 | 层 2 · 许愿池视窗表现                                                                                                                                        | 层 3 · 池底清单表现                                                                                                                |
| :----------------------- | :------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| **愿望池态**（`pool`）   | `state === 'ready' && tab === 'pool'`                    | 展示实时热门求购池（`trending` 错落漂浮热愿珠 + Top 3 香槟金许愿币）；双锦鲤常速巡游；支持点空白水面激起涟漪                                                 | 顶部横向纯文字分类 Tab（`.wish__subs`）；下方展示双边互动 `.pool` 卡片；若池内点选了某热愿珠，则聚焦筛选对应词条并显示「显示全部」 |
| **我的愿望态**（`mine`） | `state === 'ready' && tab === 'mine'`                    | 池心浮现香槟金回响罗盘双环（汇总活跃命中数 `totalHits`）；有命中时左右漂浮最多 2 颗命中摘要微泡（点击滚至卡片）；无命中时呈静水蓝波；双锦鲤巡游              | 按 `ACTIVE → 终态` 排序渲染 `.mw` 四态卡片（已命中 / 寻物中 / 已圆梦 / 已关闭）                                                    |
| **空态**（`empty`）      | `mineList.length === 0` 或筛选后 `poolList.length === 0` | **水池保留**：池心出现慢旋虚线投币落点（「池面还很安静，投下你的第一枚心愿币」），点击直达写心愿页；双锦鲤巡游                                               | 池下仅渲染 1 张紧凑白琉璃引导提示卡（解释「不必一直刷，有货自动推」或 k-匿名准入规则 `POOL_MIN_COUNT = 3`）                        |
| **加载中 / 失败态**      | `state === 'loading' \| 'failed'`                        | **水池保留、绝不露白板**：`loading` 为微光轻波；`failed` 为水波与锦鲤降速 + 池内半透明柔雾层（零 `backdrop-filter`）+「水面信号有点波动」+「重新感应」胶囊钮 | 保留轻量状态提示条与备用「重试」按钮，不再渲染孤立无锚点的全屏大白板                                                               |

---

## 三、逐模块详细视觉与交互规格

### 3.1 层 1 · 岸上极简顶栏

1. **左标题区**：
   - 主标题「许愿回响」：`font-size: var(--fs-h1)`（54px），`font-weight: 700`，`color: var(--fg)`；
   - 副标题「投币入池，同校有货自动推给你」：`font-size: var(--fs-xs)`（22px），`color: var(--muted)`。
2. **右分段胶囊（`.wish__tabs`）**：
   - 严格遵循 [DESIGN.md §3.1 规则 5](../DESIGN.md#L131)：外高 `88px`、`padding: 8px`、`box-sizing: border-box`、`border-radius: var(--r-pill)`；内件 `.wish__tab` 高度 `72px`、圆角 `var(--r-pill)`、字号 `var(--fs-xs)`；
   - 计数 `.wish__tab-n` 使用 `ui-monospace, Menlo, Consolas, monospace`，`font-size: var(--fs-2xs)`；
   - **空间腾挪**：将原右上角的 `+ 写心愿` 移至层 2 池底骑缝主 CTA，使顶栏与微信原生胶囊之间留出呼吸空间，彻底避免两排重胶囊压顶。

---

### 3.2 层 2 · 纯 WXSS 立体锦鲤许愿池（`.wish-basin`）

#### A. 池台与水深容器

- **外层池台（`.wish-basin__rim`）**：`padding: 14px`、`border-radius: 68px 68px 96px 96px`（下缘略圆润形成池碗视觉重心）；
  - 晴光池：`linear-gradient(165deg, #ffffff 0%, #e4efff 55%, #d3e5ff 100%)` + `2px solid rgba(255, 255, 255, 0.98)` + 双层冷蓝柔影；
  - 星夜池（可选）：`linear-gradient(165deg, #273c61 0%, #12213d 55%, #0c172c 100%)` + `2px solid rgba(212, 152, 66, 0.42)`。
- **内层水域（`.wish-basin__water`）**：固定高度 `560px–592px`（折合 280–296pt），`border-radius: 56px 56px 84px 84px`，`overflow: hidden`，`position: relative`；
  - 三层水深（晴光池）：顶部浅滩透亮光斑 + 中层澄澈蓝水渐变（`#b8dcff → #8ac7fa → #63aef3`）+ 内壁立体 `inset` 深蓝阴影，形成真实「向下凹陷 15cm 浅泉」的错觉。

#### B. 6 层纯 WXSS 渲染架构（`z-index: 1..6`）

| 层级    | 模块               | 小程序纯 WXSS/WXML 实现方式                                                                                                                                          | 性能与合规说明                                                                                                                                                                        |
| :------ | :----------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `z = 1` | **池底静物层**     | `<Image className="wish-basin__floor" src={WISH_POOL_FLOOR} mode="aspectFill" />`                                                                                    | 1 张透明 PNG 承载池底鹅卵石 + 左上/右下琉璃荷叶水珠，不写死多段 DOM 碎图                                                                                                              |
| `z = 2` | **沉底许愿金币**   | `.wish-basin__coins` 内渲染 6 枚基础 CSS 椭圆金币 + 随活跃愿望数动态叠加（封顶 12 枚，避免叠满）                                                                     | 纯 CSS 渐变椭圆 + 1 像素高光描边 + `@keyframes coin-glint` 错峰呼吸                                                                                                                   |
| `z = 3` | **流动焦散光网**   | 两层错位 `.wish-basin__caustic` 伪元素/空 `<View>`，用 `repeating-radial-gradient` + 柔光渐变绘制水纹光斑                                                            | 仅动画 `transform: translate3d + scale + rotate` 与 `opacity`，走 GPU 合成层                                                                                                          |
| `z = 4` | **巡游双锦鲤**     | 2 个 `.wish-basin__koi` 容器包裹静态 `<Image>`（鎏金锦鲤 + 冰蓝锦鲤），自带下方偏移一层柔影图或 CSS `drop-shadow` 替代底影                                           | **纯 CSS `@keyframes` 曲线巡游**（两条不同周期与相位，如 16s / 21s，配合 `translate3d + rotate`），**零 `requestAnimationFrame`、零 JS `setData`**；`failed` 态加 `.is-slow` 放缓节奏 |
| `z = 5` | **水面交互内容层** | 顶角状态微标（`● 广应科锦鲤池`）+ 右上 `?` 规则按钮 + 错落漂浮热愿珠 / 我的回响罗盘 / 空态虚线投币落点                                                               | 见下方 C 节细节；所有气泡均**禁用 `backdrop-filter`**，改为高光白边 + 半透明实底渐变                                                                                                  |
| `z = 6` | **瞬时点水涟漪层** | 点击 `.wish-basin__water` 空白水面时，通过 `Taro.createSelectorQuery()` 获取容器矩形与触点 `e.detail.{x,y}` 换算百分比，推入一条涟漪记录，750ms 后 `setTimeout` 移除 | 上限同时保留 **3 组**（避免高频连点生成过多 DOM）；每组含 2 圈 CSS `@keyframes splash-ring` 扩散环 + 2 颗上浮小水泡                                                                   |

#### C. 水面内容排布与交互口径

- **愿望池态热愿珠（`trending`）**：
  - 最多展示 **6–8 枚**（优先取 `trending.slice(0, 6)`，通过预置 6 个避开角落荷叶与底边骑缝钮的百分比坐标槽位错落漂浮，搭配 3 组不同步的 `float-slow` `translateY(±8px)` 呼吸）；
  - **Top 3 高热词**：做成双环香槟金「许愿金币气泡」（左侧内嵌金标 `✦` + `--gold-soft` 暖金渐变 + `--gold-border` 双圈光晕 + 等宽人数）；
  - **其余热词**：做成清透冰蓝水泡（白底 86% + 左上角 1 颗纯白弧形高光点）；
  - **点击行为**：在气泡位置触发一圈水波涟漪，同时将下方列表切换为该关键词聚焦筛选（再次点击或点「显示全部」恢复）；若用户在 `trending` 展开更多中点击池外词条，仍保留 `goSearch(keyword)` 跳转搜索页的能力。
- **我的愿望态回响罗盘**：
  - 池心展示双环脉动的香槟金/钴蓝回响圆盘，中心等宽大字显示活跃愿望的**真实总命中数**（复用 `hitList?.total ?? wish.matchCount` 口径）；
  - 存在命中时，池内左右错落漂浮最多 2 颗命中商品摘要微泡，点击滚动/高亮对应 `.mw` 卡；
  - 若 `trending` 数据超过 6 个，在池底或列表尾部仍可保留轻量「查看更多热门词 ›」入口，不丢原功能。

#### D. 池底骑缝主 CTA 与投币回流闭环

- **骑缝主按钮（`.wish-basin__toss`）**：
  - 文案：`✦ 投一枚心愿`；
  - 位置：`position: absolute; left: 50%; bottom: -40px; transform: translateX(-50%); z-index: 12`（跨坐于池台下缘）；
  - 尺寸：严守 `DESIGN.md §3.1` M 档（`min-height: var(--btn-h-md)` 80px、`padding: 0 var(--btn-px-md)` 32px、`border-radius: var(--r-pill)`、`background: var(--grad-brand)`、`border: 4px solid rgba(255, 255, 255, 0.96)`）。
- **投币回流动画（零额外交互弹窗，沿用独立写心愿页）**：
  - 点击 `✦ 投一枚心愿` 仍跳转到 `/pkg-social/pages/wish-publish/index`（遵守原有页面栈与手机号绑定守卫 `#514`）；
  - 当发布成功返回时，`pages/wish/index.tsx` 已有的 `consumeWishReturnToMine()` + `consumeWishesDirty()` 触发静默重拉后，顺势在池心播放一次 **650ms「金币坠入池心 + 3 圈金蓝水波涟漪」CSS 动画**，并为列表首条新愿望卡片附加 1.5s 淡金高亮框，完成心理闭环。

---

### 3.3 层 3 · 池底「我的愿望」全生命周期卡片（`.mw`）

按状态明确拉开情感与层级，同时守住所有既有门禁：

| 愿望状态               | 类名与材质                                                                                                                                                                   | 状态胶囊与细节                                                                                                                                                                          | 守门与交互约束                                                                                                                                                  |
| :--------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **许愿中 · 已命中**    | `.mw.mw--hit`：左侧增设 `6px` 香槟金光带（`::before`）+ `linear-gradient(145deg, rgba(255, 250, 240, 0.94), rgba(255, 255, 255, 0.78))` + `border-color: var(--gold-border)` | `--gold-soft` 胶囊「已命中 N 件 ›」；内嵌 `.mw__truth`（`愿望成真 · 同校命中 N 件`）与 `.wishhit` 白色托盘（`88px` 圆角缩略图 + 标题 + `--price` 等宽价 + `--btn-h-sm` 钴蓝「去看看」） | **必须保留** `wishHitLink(wish, hitList)` 判定（[list-state.ts](../src/pages/wish/list-state.ts)）：仅 `linked` 可跳 `/pkg-browse/pages/match/index?wishId=...` |
| **许愿中 · 寻物中**    | `.mw` 默认静蓝琉璃白卡（`border-color: rgba(37, 99, 235, 0.24)`）                                                                                                            | `--accent-weak` 胶囊，左侧加 `12px` 呼吸蓝点（`@keyframes live-dot`）+ 文案「寻物中」                                                                                                   | 若存在审核状态（`PENDING_REVIEW` / `REJECTED` / `pendingReview`），保留 `.mw__mod` 提示条                                                                       |
| **已圆梦**（新增拆分） | `.mw.mw--fulfilled`：`linear-gradient(145deg, rgba(224, 253, 247, 0.72), rgba(255, 255, 255, 0.86))` + `border-color: var(--ok-line)`                                        | `--ok-weak` 底 + `--ok-line` 描边 + `--ok-ink` 文字：「`✦ 已圆梦`」正向印章胶囊                                                                                                         | 点击右上 `···` 仍走 `openWishActions`（「按关键词搜索」）                                                                                                       |
| **已关闭**（归档）     | `.mw.mw--dim`：**逐字保留** `background-color: rgba(255, 255, 255, 0.8)` + `background-image: linear-gradient(rgba(23, 35, 61, 0.1), rgba(23, 35, 61, 0.1))`                 | 默认 `.is-cancel` 灰胶囊「已关闭」，标题文字调弱，沉底排序                                                                                                                              | **严格满足** [wish-dim-card-values.test.ts](../tests/wish-dim-card-values.test.ts) 源码断言                                                                     |

---

### 3.4 层 3 · 池底「愿望池」筛选与双向供给卡片（`.pool`）

1. **轻量规则提示与横向分类筛选**：
   - 将原占用 2 行的 `.wish__pool-tip` 常驻说明文收进池右上角 `?` 轻气泡（点击展开「满 3 位同学求购同一关键词才会汇入愿望池，保护个人隐私」），空态时仍在池下卡展示该说明；
   - 保留 `.wish__subs` 纯文字分类 Tab（全部 + 8 大类 `WISH_CATEGORIES` + `--grad-brand` 下划线 + 等宽计数）；
   - 当用户点击水池上方某枚热愿珠进入关键词聚焦时，在分类条右侧显示「显示全部」复位按钮。
2. **`.pool` 卡片升级（打通「想买 + 想卖」双边闭环）**：
   - **共鸣热度标**：右上角按 `wantCount` 分层——高热（如 `wantCount >= 10`）用香槟金徽章（`--gold-soft` + `--gold-border` + `--gold-ink`），常规用冰蓝徽章（`--accent-weak` + `--brand`）；文案仍严格写 `{item.wantCount} 条同求`（对齐后端 `count(*)` 口径，不写成「人」）；
   - **底部操作栏**：左侧「常见预算 `¥{median}`」（等宽字体 `--fg` 加粗），右侧放置两个 S 档轻胶囊按钮（`min-height: var(--btn-h-sm)` 或严格遵守 `DESIGN.md §3.1` 规格）：
     - **`+ 我也想要`**：跳转 `/pkg-social/pages/wish-publish/index?keyword=...&category=...`，自动预填关键词与分类，降低跟投门槛；
     - **`我有闲置 ›`**：跳转 `/pages/sell/index?title=...&category=...`，让卖家一眼把需求变成供给上架。

---

### 3.5 外围组件兼容

- **回到顶部**：继续使用 `<BackTop show={showTop} onTop={backToTop} bottom="147rpx" />`；
- **底栏发布浮层**：保留 `<PublishSheet route="pages/wish/index" />`；
- **登录守卫**：未登录时保持 `<AuthRequired restoring={authStatus === 'unknown'} />`。

---

## 四、设计规范红线、静态资产预算与安卓性能约束

| 约束维度                         | 必须遵守的硬规则                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| :------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **实时背景模糊禁令（`#758`）**   | 全页任何新增选择器（水池本体、气泡、卡片、池内雾光层）**严禁声明 `backdrop-filter`**；静态白玻璃统一使用 `var(--glass-bg)` + 白描边 + 双层 `inset` 高光，确保通过 [glass-surfaces.test.ts](../tests/glass-surfaces.test.ts)。                                                                                                                                                                                                                                 |
| **颜色与语法禁令**               | 严禁 `color-mix()` 与 `oklch()`；所有新颜色必须来自 [\_token-vars.scss](../src/styles/_token-vars.scss) 预计算 hex 令牌。                                                                                                                                                                                                                                                                                                                                     |
| **字号与按钮规格**               | `font-size` 必须全部写 `var(--fs-*)`，禁止引入任何字面量 `px`（[font-size-scale.test.ts](../tests/font-size-scale.test.ts)）；所有可点击胶囊按钮高度必须落入 `L 96 / M 80 / S 68 / label 44` 四档 + `border-radius: var(--r-pill)`；所有 `ICONS.*` 显示尺寸严格为 `24 / 32 / 40 / 48`。                                                                                                                                                                       |
| **资产管线与包体预算（`#695`）** | 新增水池静态装饰图 **必须纳入 [tools/artwork/build.ts](../tools/artwork/build.ts)**（母版放 `tools/artwork/`，按 `显示 rpx × 1.5` 输出确定性 PNG 至 `src/assets/page-illustrations/`）：<br>1. `wish-pool-floor.png`（池底鹅卵石 + 琉璃荷叶，输出宽 `~540px` PNG-8/WebP 压缩，预算 `≤ 35KB`）<br>2. `wish-koi-gold.png` & `wish-koi-ice.png`（显示 `132×66rpx` → 输出 `198×99px`，每张预算 `≤ 8KB`）<br>总增量控制在 **`≤ 55KB`**，严守主包 `< 1984KB` 红线。 |
| **动画性能红线**                 | 1. 锦鲤巡游、焦散呼吸、气泡漂浮、点水涟漪**全部只动画 `transform` 与 `opacity`**（不触发 layout/paint）；<br>2. **绝不在逻辑层跑 `requestAnimationFrame` + `setState`**；<br>3. 点击水面生成的涟漪数组设置 FIFO 上限 3 条，750ms 后自动清理。                                                                                                                                                                                                                 |

---

## 五、改动文件清单与路由预填规格

> 实施阶段按以下清单推进（本方案文档仅规划，当前尚未改码）：

| 序号 | 目标文件                                                                       | 改动内容说明                                                                                                                                                                |
| :--- | :----------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | `apps/miniapp/DESIGN.md`                                                       | 更新「许愿回响」设计约定与图片资产清单（遵守「改设计先改真源」）。                                                                                                          |
| 2    | `apps/miniapp/tools/artwork/` & `src/assets/page-illustrations/`               | 放入母版并扩展 `build.ts` 生成 `wish-pool-floor.png`、`wish-koi-gold.png`、`wish-koi-ice.png` 及导出索引。                                                                  |
| 3    | `apps/miniapp/src/pages/wish/index.tsx`                                        | 重构为「岸上顶栏 → 6 层纯 WXSS 锦鲤池 + 骑缝投币 CTA → 池底分类与 `.mw`/`.pool` 卡片」；接入点水涟漪坐标计算、投币回流高亮、`FULFILLED` 拆分及「我也想要 / 我有闲置」跳转。 |
| 4    | `apps/miniapp/src/pages/wish/index.scss`                                       | 实现池台/三层水深/焦散/巡游锦鲤/涟漪/错落气泡/金边光带/已圆梦卡样式；保留 `.mw.mw--dim` 精确规则。                                                                          |
| 5    | `apps/miniapp/src/pkg-social/pages/wish-publish/index.tsx`                     | 新增 `useRouter()` 读取可选 `params.keyword` 与 `params.category`（校验是否在 `WISH_CATEGORIES` 内）作为初始值；无参进入行为完全不变。                                      |
| 6    | `apps/miniapp/src/pages/sell/index.tsx`                                        | 仅当 `editId === null`（新建态）时，读取可选 `router.params.title` 与 `router.params.category`（经枚举校验）预填标题与分类，绝不覆盖编辑态草稿。                            |
| 7    | `apps/miniapp/tests/wish-v31-structure.test.ts`（及 `glass-surfaces.test.ts`） | 同步结构断言到新版许愿池结构；若移除 `.hot` 选择器，需同步更新 `glass-surfaces.test.ts` 的 `FORBIDDEN_CONTENT_CARDS` 列表。                                                 |

---

## 六、守门测试与端上验收清单

### 6.1 守门测试检查项

- `bun test --isolate` 重点关注：
  - `apps/miniapp/tests/wish-dim-card-values.test.ts`（`.mw.mw--dim` 保持 80% 白垫 + `--fg` 10% 灰罩，原封不动通过）；
  - `apps/miniapp/tests/glass-surfaces.test.ts`（确保 `pages/wish/index.scss` 零 `backdrop-filter`，`.mw` / `.pool` 保留不透明兜底）；
  - `apps/miniapp/tests/font-size-scale.test.ts`（`pages/wish/index.scss` 保持 **0 处**字面量 px）；
  - `apps/miniapp/tests/icon-display-size.test.ts` & `apps/miniapp/tests/wish-list-state.test.ts`；
  - `apps/miniapp/tests/wish-v31-structure.test.ts`（按新版设计同步更新断言）。
- 全仓检查：`bun run typecheck`、`bun run lint`、`bun run build:miniapp`（核查主包体积预算）。

### 6.2 分阶段实施路线

- **Phase 1（资产与静态结构）**：准备池底/锦鲤母版并跑通 `artwork` 出图；先完成 `DESIGN.md` 更新与 `pages/wish/index.{tsx,scss}` 静态三层结构与 4 态视图。
- **Phase 2（纯 WXSS 动效与路由联动）**：补齐锦鲤 CSS 巡游、点击水面涟漪、投币回流池心闪光、以及 `wish-publish` / `sell` 参数预填。
- **Phase 3（端上实机演示验收）**：严格按 [docs/miniapp-dev-workflow.md](../../../docs/miniapp-dev-workflow.md) 在微信开发者工具与真机逐态演示（iOS + Android 滚动帧率、安全区、空态/断网态、双锦鲤裁剪与主包体积），经 Owner 认可后合入。
