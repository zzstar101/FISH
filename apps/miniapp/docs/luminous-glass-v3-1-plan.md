# FISH 全链路「晴光水韵 · 专属琉璃」1:1 结构级重构落地方案（V2.0 FINAL × V3.1）

> **文档状态**：已完成全链路 6 大模块 1:1 结构级重构实施（分支 `feat/miniapp-campus-pass-ui`，待微信开发者工具端上逐页演示验收后合入）。
> **代码基线**：`origin/main = e201eaee` · 当前工作分支 `feat/miniapp-campus-pass-ui`（后端 Phase 2 / 3 / 4 成长、装扮、原生广告、热门求购 API、小程序 01–05 屏与 `pkg-growth`、PC 端工作台及 `/admin/ads` 均已在当前分支工作区落地）。
> **关联真源**：
> - 小程序视觉与工程约定：[DESIGN.md](../DESIGN.md)
> - 小程序 V3.1 通行证规范：[campus-pass-ui-spec.md](./campus-pass-ui-spec.md)
> - 校园通行证与成长信用后端方案：[campus-pass-backend-spec.md](../../../docs/campus-pass-backend-spec.md)
> - 小程序端上开发验证工作流：[miniapp-dev-workflow.md](../../../docs/miniapp-dev-workflow.md)
> - 晴光水韵视觉规范：[output/design-c-plus/DESIGN.md](../../../output/design-c-plus/DESIGN.md)（未入库归档）
> - 定稿视觉全家福：[final_poster_family.png](../../../output/design-c-plus/final_poster_family.png)（未入库归档）
> - V3.1 校园通行证视觉资产包：[output/miniapp-campus-pass-ui/DESIGN.md](../../../output/miniapp-campus-pass-ui/DESIGN.md)（未入库归档；含六阶卡面全景 `v3-1-pass-card-6tiers.png`、基础阶实机 `v3-1-profile-base-tiers.png`、高阶实机 `v3-1-profile-high-tiers.png`、方案 B 3:1 母版 `badge-plan-b-master-3x1.png`、纯校徽母版 `gzast-crest-original.png`、我的交易五图标对比 `trade-icons-5-upgrade.png`）
> - 双端令牌源文件：[tokens.miniapp.scss](../../../output/design-c-plus/tokens.miniapp.scss) / [tokens.web-pc.css](../../../output/design-c-plus/tokens.web-pc.css)

---

## 一、为什么必须从「换皮」升级为「1:1 结构级重构」

当前分支已落地的工作属于「在旧版布局骨架上换色、换描边与接线」，与定稿全家福图存在 6 处结构级断层：

1. **01 · 发现首页**：当前仍保留「顶栏长搜索框 → 2:1 扁插画轮播 → 6 项彩色 3D 金刚区 → 旧瀑布流」，缺少顶栏实时态胶囊、金边「许愿回响」微玻璃条、Today 沉浸大图 Hero（含底部柔雾信息条 + 深黑价格胶囊）及极简黑白纯文字分类胶囊。
2. **02 · 许愿回响**：当前仍为「双行顶栏 Tab → 热门求购压顶 → 二级筛选横条 → 旧卡片」，与定稿图的「大标题 + `+ 写心愿` → 金边/蓝边双向匹配大卡（内嵌商品托盘 + `去看看` CTA）→ 底部热门求购气泡云」信息层级相反。
3. **03 · 校园数码租赁**：当前头图仍是卡片框，日历仍藏在底部弹窗 `availability-sheet` 中，与定稿图的「全出血溶底头图 → 主票券卡内直出蓝胶囊连选日历 + 实时算价 → 独立香槟金提示条」差距明显。
4. **04 · 实时聊天**：当前仅在会话顶条 `.conv__pbar` 加了 7 行 CSS 描边，消息流内部缺少定稿图 C 位的大号金边「待面交 · 商品已原子锁定」票券卡。
5. **05 · 我的页面**：沿用顶栏主页与扫码入口，采用套系 A 六阶通行证、原版 3D 魔方认证徽章与暖金虚线待认证入口。卡内保留四项数据与单层外框，交易五项复用白瓷鎏金 3D 图标。详见 [campus-pass-ui-spec.md](./campus-pass-ui-spec.md)。
6. **PC 端工作台**：`apps/web-pc` 仅改了 6 行审计枚举，琉璃双栏工作台、`pc_sidebar` 广告、PC 通行证与 `/admin/ads` 运营后台均未落地。

**重构策略**：不再为了迁就旧版布局而妥协视觉与信息层级，**同步更新 `apps/miniapp/DESIGN.md` 与绑定旧结构的守门测试**，按定稿图 1:1 重构页面结构。

---

## 二、不可妥协的 4 条红线与合规替换映射（只换数据/文案，不削弱版式）

1. **隐私红线（`#86` · [campus-pass-backend-spec.md §1](../../../docs/campus-pass-backend-spec.md#L15)）**
   - 严禁出现「计算机学院」「东区宿舍 · 5分钟面交」「东/西区宿舍楼下取件」等采集或占位文案。
   - **合规替换**：对应胶囊/副标题位改用合法真值——通行证写 `广应科认证` + `creditLevel` 信用档，首页 Hero 写商品成色/分类标签（如 `校内精选 · 九九新`），广告位用后台配置的合法短副标题；公开视图绝不暴露 `totalExp` 与违约明细。
2. **租赁资金红线（`#704 M0`）**
   - 严禁出现「校园认证免押」或平台担保垫付承诺。
   - **合规替换**：03 屏日历下方独立香槟金提示条（`--gold-soft` + `--gold-border`）保留完全相同的视觉位与材质，正文严守 `RENTAL_DEPOSIT_NOTICE.full` + 出租人真实 `ownerCredit.level` / `fulfillmentRate`。
3. **UID 格式红线（`#703` · [uid-display-wiring.test.ts](../tests/uid-display-wiring.test.ts)）**
   - **合规替换**：05 屏通行证压印行保留 `CAMPUS ID` 前缀标签与香槟金 `#F3CA82` 等宽字体压印风格，但数字严格保持连续 10 位 `UID {user.uid}`（不插空格分组），保留整行点击复制。
4. **Android 玻璃性能红线（`#758` · [glass-surfaces.test.ts](../tests/glass-surfaces.test.ts)）与工程铁律**
   - 长列表与内容卡片继续禁用实时 `backdrop-filter`，靠**增强版静态光学琉璃配方**（底层环境水波折光丝带与同心环 + `72%–88%` 高光渐层底 + 顶部双层 `inset` 亮白内高光 + 冷蓝/暖金扩散柔影）逼近 iOS 磨砂通透感。
   - 真 `backdrop-filter` 严格限定于悬浮底栏 `custom-tab-bar`、吸顶分类条 `.home__catnav`、悬浮主钮、底部操作栏与顶部圆钮（`ALLOWED_BACKDROP_RULES` 白名单 + `_mixins.scss` 的 `glass` / `glass-bar` / `float-btn`）。
   - WXSS 禁 `color-mix()` / `oklch()`；`font-size` 严守 `--fs-*` 偶数令牌（归位旧字面量须同步更新 `font-size-scale.test.ts` 与 `DESIGN.md`）；按钮严守四档（`L 96 / M 80 / S 68 / label 44` + `var(--r-pill)`）；主包体积严格 `< 1984KB`（`#695`）。

---

## 三、3 项关键设计拍板（统一 V2.0 FINAL 海报与 V3.1 成长体系）

### 拍板 1 · 套系 A 全系清透晴空琉璃六阶通行证（已按 Owner 实机评审更新，权威细则见 [campus-pass-ui-spec.md](./campus-pass-ui-spec.md)）

- **未登录态**：高通透冰蓝琉璃引导卡（「点击登录鱼小应 · 领取广应科校园通行证」），不伪造 UID 与等级。
- **全 6 阶清透晴空同色系演进（`LV.1`–`LV.6` + 纪念卡面，移除深黑金/紫粉与 `useObsidianDefault` 强覆盖）**：
  - `LV.1` 晨雾白瓷卡（`#ffffff → #e6f0ff`）→ `LV.2` 清泉薄荷卡（`#f2fcff → #d8fbf2`）→ `LV.3` 晴空冰蓝卡（`#eff6ff → #bfd9ff`）→ `LV.4` 碧海极光琉璃卡（`#e0f7ff → #c7f9f1`）→ `LV.5` 晴川鎏金冰蓝卡（`#f4f8ff → #dcebff → #fff6e5` + 细金描边 `#e2b86b`）→ `LV.6` 极光珠母白金卡（`#f2fbff → #dbeeff → #dafaf3 → #fff8e8` + 珠母斜光）；全 6 阶均为浅色高可读深字排版（`dark: false`），**单层利落外框（无双层嵌套内框）**，并统一保留右下层 `CAMPUS_ASSETS.crest` 魔方校徽轻透暗纹（`opacity: 0.095`）。
- **认证徽章与精简构图**：
  - **认证徽章还原指定原图**：右上角不再手绘 CSS 深黑金/分阶胶囊，已认证态直接渲染还原自 `09f84c2a`（`#548`）的**透明底蓝底 3D 魔方「认证」原图**（`BADGE.verified`），未认证态显示暖金虚线 `待校园认证 ›`；
  - **删除右侧圆形勋章**：彻底移除 `.profile__crest-medal`，保持干净四段式构图（① 顶行品牌标 + `BADGE.verified`；② 身份行头像 + 昵称 + 等级胶囊 + 签名；③ 压印 `UID {user.uid}` 与履约状态 + `4rpx` EXP 进度轨；④ 顶部细线分隔的四格统计托盘，零 `backdrop-filter`）。

### 拍板 2 ·「我的交易」5 格图标（定案：方案 1 · 白瓷鎏金 3D）

- 明确保留 V3.1 资产包（`trade-icons-5-upgrade.png`）定稿 **方案 1**：继续复用原仓 `PROFILE_PAGE_ICONS` 五枚**白瓷鎏金 3D PNG**（`72×72px`，显示 `48×48rpx`）+ **浅冰蓝凹槽方底**（`linear-gradient(145deg, #dcebff 0%, #eff5ff 100%)` + `2px solid #d4e4fc`），零新增图标资源，保留 `#431` 规范数字红点角标（`≤ 9` 正圆、`≥ 10` 胶囊）；对比图中的双色线性方案仅作历史归档，不替换成品图。

### 拍板 3 · 首页结构重构（已按 Owner 实机评审更新，详见 [home-ui-spec.md](./home-ui-spec.md)）

- 保留**原版顶栏搜索与拍照胶囊**（左 `BRAND.lockup` + 中 64rpx 白色搜索胶囊含左相机独立热区与右放大镜），移除 `● 广应科`、独立圆钮、顶栏下独立「闲置/租赁」频道行与首页许愿回响条；
- 将 **`• 租赁`** 融入横向分类栏第 2 位原地切换（不单开页）；Today Hero 采用**方案 B · 全出血宽屏电影画报**，定高 **`416rpx`（严格 ≤ 40%）**、去厚重白托盘改用底部通透暗幕 + 右下白瓷/香槟金价格胶囊，全页收紧至**利落 `24rpx` 圆角档**，首屏直接露出双列瀑布流。

---

## 四、全链路 6 大模块 1:1 结构级改造规格

### 模块 01 · 发现首页（`apps/miniapp/src/pages/home/index.{tsx,scss}` + `banners.ts` + `rental-channel.tsx`，权威细则见 [home-ui-spec.md](./home-ui-spec.md)）

| 区域                     | 结构级改造内容                                                                                                                                                                                                                                                                                                           | 数据绑定与守门说明                                                                                                                                                                               |
| :----------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **环境背景层**           | 整页切至 `--grad-page` 晨光画布；底层叠低透明水波折光丝带与同心水纹细环（`pointer-events: none`），页头底弧收紧至 `36rpx`，不压正文小字。                                                                                                                                                                                | `.home__head` 保持普通流内容器（[home-hero-band-geometry.test.ts](../tests/home-hero-band-geometry.test.ts)）。                                                                                  |
| **原版搜索与拍照顶栏**   | 左侧 `BRAND.lockup`（`202×48rpx`）；中间恢复原版 `64rpx` 白色圆角搜索胶囊（左独立相机识图热区 + 占位文案 + 右放大镜）；移除 `● 广应科`、独立圆钮与首页许愿回响条。                                                                                                                                                       | 点击相机热区阻断冒泡直达识图扫描页；闲置态点胶囊进搜索页，租赁态展开页内检索并切换提示文案。                                                                                                     |
| **方案 B 宽屏电影 Hero** | `home__banner-swiper` 与 `home__rental-hero` 统一定高 **`416rpx`（`208pt`，全机型内容区占比 ≤ 40%）**、外圆角 `24rpx`；全出血实拍主图 + 左上/右上 `12rpx` 轻量角标 + 底部通透暗幕渐层（去厚重白托盘）+ 白字标题/副信息 + 右下 `16rpx` 圆角白瓷（闲置）/ 香槟金（租赁）价格胶囊。                                         | 第 1 帧永远绑定本校真实精选商品（或租赁精选）；第 2–3 帧无缝承接 `NativeGlassAdSlot variant="hero"`（同步 `416rpx`/`24rpx`/暗幕）；同步更新 `home-banner.test.ts` 与 `home-v31-visual.test.ts`。 |
| **融合租赁的利落分类栏** | 删除顶栏下独立「闲置/租赁」分段行；横向单行利落圆角标签（`18rpx` 圆角），将带香槟金点的 **`• 租赁`** 置于第 2 位（`精选 / • 租赁 / 教材书籍 / …`），点击在首页**原地切换**租赁视图与紧凑二级筛选行（含 `我的租赁 ›`），不单开页；滚出可视区后由 `.home__catnav`（白名单真 `backdrop-filter` + 香槟金选中底线）吸顶接管。 | 复用现有 `category` 与 `useHomeRental` 状态，不跳转 `rental-square`。                                                                                                                            |
| **双列琉璃商品卡**       | `components/product-card` 切高留白静态琉璃白卡（首页圆角收紧至 `20rpx`）：大图主导 + 精简标题 + 蓝/香槟金价格 + 紧凑卖家行（`LV.x` 标 + `BADGE.verified`）；第 8 张自然卡后插 `NativeGlassAdSlot variant="feed"`。                                                                                                       | 互斥角标优先级：`已售/下架 > 0元送/急出 > LV.5+ 名仕严选`。                                                                                                                                      |

### 模块 02 · 许愿回响（`apps/miniapp/src/pages/wish/index.{tsx,scss}`）

1. **极简大标题顶栏**：去掉厚重双行顶栏 Tab，改为大号页面标题「许愿回响」（`--fs-h2` / `--fs-h1`）+ 右侧高对比 `+ 写心愿` 胶囊按钮；下方紧跟轻量化单行分段胶囊「我的愿望 / 愿望池」。
2. **双向匹配大卡（`.mw`）**：
   - 有命中商品时渲染静态金边琉璃大卡（`@include surface-glass-gold` 规范静态版），无命中渲染静态蓝边琉璃卡；
   - 顶行：左侧愿望标题 + 预算区间（等宽字体），右侧香槟金命中徽章（如 `已命中 N 件`）或浅蓝 `寻物中` 胶囊；
   - 中段内嵌圆角「命中商品托盘」：左圆角商品缩略图 + 中商品名 / 成色 / 蓝金价格 + 右高亮钴蓝 `去看看` 胶囊 CTA（支持多件横滑或展开）；
   - **守门不变**：严格保留 `.mw.mw--dim` 终态卡片的 `rgba(255, 255, 255, 0.8)` + `--fg` 10% 灰罩（[wish-dim-card-values.test.ts](../tests/wish-dim-card-values.test.ts)）。
3. **底部「广应科热门求购池」**：
   - 位置从页面顶部**下移到列表底部**作为收尾探索区（1:1 匹配海报 02 屏），标题行右侧配 `发布愿望 ›` 入口；
   - 气泡云消费 `GET /wishes/trending`，按 `wisherCount` 分层渲染词条与等宽人数角标，Top 3 带香槟金高光。

### 模块 03 · 校园数码租赁（`apps/miniapp/src/pkg-rental/pages/rental-detail/{index.tsx,index.scss,gallery.tsx,calendar.tsx,availability-sheet.scss}` + `_rental-theme.scss`）

1. **全出血溶底头图（`gallery.tsx` & `index.scss`）**：
   - 顶部取消卡片外边距，画廊铺满屏幕顶部全宽；右上/左上悬浮 `navfloat--glass` 返回/分享圆钮（深色头图时顶部状态栏文字自动切 `#ffffff`）；
   - 画廊底部叠放平滑竖向渐变遮罩，自然溶入 `--bg`（`#f4f7fc`）画布。
2. **主票券卡内直出连选日历（`index.tsx` & `calendar.tsx`）**：
   - 票券卡片顶部呈现商品名称/描述 + 右侧香槟金 `--gold` 等宽日租价 `¥35/天`；
   - 虚线票券分隔线（`@include seam`）下方**直接在页面内嵌展开 `RentalCalendar`**（不再隐藏在底部弹层内才能看日期）：
     - 租客可直接在当前页点选起租日与归还日，连续区间高亮为 `#2563eb → #0ea5e9` 连贯圆角蓝胶囊，不可租/已占日灰化标出；
     - 日历底部左显已选区间与天数，右显香槟金实时预算总价；
     - 出租人管理端仍保留「管理可租档期」底部抽屉。
3. **独立香槟金说明条 + 出租人行 + 吸底浮条**：
   - 日历卡正下方独立放置 `--gold-soft` + `--gold-border` 提示条，完整展示 `RENTAL_DEPOSIT_NOTICE.full`（线下协商说明）与出租人真实 `ownerCredit` 信用档/履约率；
   - 出租人琉璃名片行展示带头像框的 `UserAvatar`、昵称、信用总结与 `联系TA`；
   - 底部 `@include glass-bar` 浮条：左 `聊一聊` 白琉璃钮 + 右 `--grad-brand` `预约租用` 主 CTA（点击把页内已选起止日期直接带入 `rental-booking`）。

### 模块 04 · 实时聊天与流内原子锁定面交票券卡（`apps/miniapp/src/pkg-social/pages/conversation/{index.tsx,index.scss,meetup-ticket-card.tsx}` + `pages/chat/index.scss` + `pkg-trade/pages/transaction-meetup/index.scss`）

1. **会话页顶栏与消息气泡**：
   - 顶部保留精简返回钮 + 对方昵称（可点进主页）+ `PresenceBadge` 在线态小绿点；保留顶部紧凑商品引用卡 `.conv__pbar`（作为常驻入口与 `conversation-tx-bar-wiring.test.ts` 兼容）。
   - 我方聊天气泡继续保持纯色 `--bubble-mine: var(--brand)`，对方气泡切静态光学白琉璃。
2. **流内原子锁定面交票券卡（核心新增 `meetup-ticket-card.tsx`）**：
   - 当会话中存在活跃交易（买家已提议待确认 / `PENDING_MEETUP` 待面交）时，直接在消息流末端（或对应交易状态锚点）渲染定稿图 04 屏同款**大号静态金边琉璃票券卡**（`@include surface-glass-gold`）：
     - **顶行**：香槟金圆点 + 状态标题（`待面交 · 商品已原子锁定` / `买家已申请面交`）+ 右侧等宽大号成交价 `¥xxx`；
     - **虚线明细区**：仅渲染真实存在的数据字段（交易单号、双方确认进度 / 下一步提示；**严禁**编造未采集的「东区/校门口 18:30」文本）；
     - **底行双按钮**：左白底描边次按钮（`查看交易` / 取消或拒绝），右**深黑 `#0f172a` 高对比主 CTA**（卖家显 `打开交易码` / `确认接受`，买家显 `开启扫码` / `查看交易码`，复用既有 `openMeetup` / 扫码 / 接受交易回调）。
3. **消息列表 & 面交核销页**：
   - `pages/chat/index.scss` 会话行与通知卡切换静态琉璃与新令牌，`.chat__readall` 保留白名单玻璃；
   - `pkg-trade/pages/transaction-meetup/index.scss` 延续深海蓝曜交易码卡 + 香槟金数字压印与 `--neon` 核销动效，`.meetup__deal` 保留 `background: var(--glass-bg)`。

### 模块 05 · 「我的」页（套系 A 全系清透晴空琉璃）+ `pkg-growth` 成长分包

1. **「我的」页（`apps/miniapp/src/pages/profile/index.{tsx,scss}` + `components/campus-pass-card`）**：
   - 顶栏保留轻量化「扫码 + 广应科校园名片」动作区（同步维护 `profile-links-wiring.test.ts`）；
   - 通行证卡片按 [campus-pass-ui-spec.md](./campus-pass-ui-spec.md) 落地 **套系 A · 全系清透晴空琉璃**（LV.1–LV.6 全员明亮浅色系、取消 `useObsidianDefault` 强覆盖黑金、单层 `32rpx` 外框无双层嵌套、删除右侧 `.profile__crest-medal` 圆形勋章、全阶保留右下 `CAMPUS_ASSETS.crest` 魔方暗纹、右上角还原 `09f84c2a` 透明底蓝底 3D 魔方「认证」原图 `BADGE.verified`）；
   - **「我的交易」白卡**：`5` 格入口保留 **方案 1 · 白瓷鎏金 3D 图标 + 浅冰蓝凹槽方底**，外层白卡使用 `@include surface-glass`；
   - **2 列精修图标 Bento 卡**：左卡「我的租赁档期」；右卡「成长与装扮特权」；
   - **无边框紧凑设置列表**：整合校园身份认证（右侧状态）、设置、意见反馈、关于鱼小应。
2. **成长分包 `pkg-growth`（零主包增量）**：
   - `center/index.tsx`（7 天连签轨道 + 迷你通行证头卡 + 信用档 + 六阶图鉴）与 `cosmetics/index.tsx`（顶部实时预览舞台 + 六阶/纪念皮肤切装）已落地，统一视觉细节对齐主站；
   - **补齐 `ledger/index.tsx`**：升级为按日分组的琉璃时间线明细卡，每条带来源语义微胶囊（校园认证/买卖成交/租赁归还/交易评价/每日签到/连签加成）、等宽 `+N EXP` 高亮与变动后余额。

### 模块 06 · 原生琉璃广告位（4 落点精修）+ PC 端工作台（`apps/web-pc`）

1. **`NativeGlassAdSlot` 精修（`apps/miniapp/src/components/native-glass-ad-slot/index.{tsx,scss}`）**：
   - 对齐海报右下角示例：大圆角实拍纯图（严禁促销牛皮癣大图）+ 精致香槟金 `sponsorLabel` 胶囊 + 高留白标题与利益点 + 右上轻巧 `×` 关闭钮；
   - 完整覆盖 4 处落点：`feed_card`（小程序/PC 首页网格第 8–12 位）、`hero_slide`（首页 Hero 第 2–3 帧）、`intent_strip`（搜索顶/详情卖家下）、`pc_sidebar`（PC 左侧导航栏底部）。
2. **PC 端工作台（`apps/web-pc`）**：
   - **令牌合并**：将 [tokens.web-pc.css](../../../output/design-c-plus/tokens.web-pc.css) 合入 [apps/web-pc/src/styles.css](../../web-pc/src/styles.css)，并校核 `--color-ink-3` 与全部背景的对比度满足 `apps/web-pc/src/styles.test.ts` WCAG AA（≥ 4.5:1）守门；
   - **框架与导航（`routes/__root.tsx`）**：`68px` 吸顶琉璃顶栏（`.pc-glass-l`）+ `244px` 左侧磨砂导航栏，左栏底部留白区挂载 `pc_sidebar` 原生琉璃广告卡（不挤压右侧网格高度）；
   - **PC 首页双栏工作台（`routes/index.tsx`）**：首屏 `64% / 36%` 双栏带（左「今日上新」分类胶囊与精选 + 右「许愿回响雷达」金边琉璃卡）+ 下方 4 列琉璃商品网格（第 8–12 位插入 `feed_card`）；
   - **PC 通行证与信用（`routes/profile.tsx`, `routes/users.$userId.tsx`）**：接入与小程序共用的六阶成长等级与公开信用数据，PC 卡面沿用 PC 端方案；
   - **运营管理后台（新增 `routes/admin.ads.tsx`）**：对接已上线的 `GET /admin/ads`、`POST /admin/ads`、`PATCH /admin/ads/:id`、`POST /admin/ads/:id/status`，支持原生广告创建、预览、排期与启停。

---

## 五、需同步修订的规范文档与守门测试清单

结构级改造必须同步刷新下列契约与守门测试，禁止绕过测试或留死规则：

| 类型           | 文件                                                                                                                    | 需同步的断言 / 口径                                                                                                                                           |
| :------------- | :---------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **规范真源**   | [apps/miniapp/DESIGN.md](../DESIGN.md)                                                                                  | 更新首页去 3D 金刚区与 Today Hero 约定、新色彩/静态琉璃规范、我的页顶栏「主页/扫码」位置、`FROZEN_LITERALS` 字号债务表（交易 5 格继续保留方案 1 白瓷鎏金 3D） |
| **规范真源**   | [apps/miniapp/docs/campus-pass-ui-spec.md](./campus-pass-ui-spec.md)                                                    | 记录套系 A 的六阶卡面、四段式布局及 09f84c2a 认证原图                                                                                                         |
| **小程序守门** | [home-hero-band-geometry.test.ts](../tests/home-hero-band-geometry.test.ts)                                             | 同步更新首页页头流内结构（Today Hero + 极简文字分类胶囊）的容器边界断言                                                                                       |
| **小程序守门** | [home-banner.test.ts](../tests/home-banner.test.ts) & [home-v31-visual.test.ts](../tests/home-v31-visual.test.ts)       | 同步 Today Hero 大图与文字胶囊新选择器断言，继续锁死「第 1 帧永远为本校内容」                                                                                 |
| **小程序守门** | [profile-links-wiring.test.ts](../tests/profile-links-wiring.test.ts)                                                   | 保留「主页进公开主页、缺 uid 拦截」逻辑断言，选择器从 `.profile__actions` 同步到顶栏新动作按钮                                                                |
| **小程序守门** | [verified-badge-consistency.test.ts](../tests/verified-badge-consistency.test.ts)                                       | 校验 `BADGE.verified` 原图字节与各处显示比例、待认证暖金虚线标签及顶栏入口                                                                                    |
| **小程序守门** | [icon-display-size.test.ts](../tests/icon-display-size.test.ts)                                                         | 交易 5 格保留方案 1 `PROFILE_PAGE_ICONS`（`48rpx`），本守门保持零回归                                                                                         |
| **小程序守门** | [glass-surfaces.test.ts](../tests/glass-surfaces.test.ts) & [font-size-scale.test.ts](../tests/font-size-scale.test.ts) | 验证所有新增静态琉璃卡零 `backdrop-filter`，字号只使用 `--fs-*` 令牌且债务只减不增                                                                            |
| **PC 端守门**  | `apps/web-pc/src/styles.test.ts` & `routes.structure.test.ts`                                                           | 校验新令牌对比度 ≥ 4.5:1，以及新增 `/admin/ads` 路由后 `routeTree.gen.ts` 与路由结构一致                                                                      |

---

## 六、分期交付路线（Phase 0 → D）与全量验收门禁

按 [campus-pass-backend-spec.md §1](../../../docs/campus-pass-backend-spec.md#L23) 与 [miniapp-dev-workflow.md §4.5](../../../docs/miniapp-dev-workflow.md#L54-L60)「**必须先部署 API、再发端上**」的顺序推进：

1. **Phase 0（后端先行独立合入与部署）**：将当前工作区已完成的 DB 迁移、`packages/contracts`、`apps/api`、`apps/worker` 与回填脚本拆出独立分支，跑通全部后端测试后合入部署。
2. **Phase A（小程序核心发现与匹配 · PR 1）**：完成 **01 发现首页**（顶栏重排 + 许愿回响条 + Today Hero + 极简文字分类胶囊 + 水波背景）与 **02 许愿回响**（大标题 + 命中商品托盘大卡 + 底部热门气泡云）。
3. **Phase B（小程序租赁与交易闭环 · PR 2）**：完成 **03 校园数码租赁**（全出血溶底头图 + 页内直出 `RentalCalendar` + 香槟金提示条）与 **04 实时聊天**（流内原子锁定金边面交票券卡 `meetup-ticket-card.tsx`）。
4. **Phase C（小程序 V3.1 × 05 我的页收口 + `pkg-growth` · PR 3）**：完成 **05 我的页面**（顶栏「主页/扫码」+ 套系 A 六阶通行证 + 原版 3D 魔方认证徽章 + 待认证暖金虚线标签 + 方案 1 白瓷鎏金 3D 交易五格 + 精修双列 Bento）+ `ledger` 时间线精修 + `NativeGlassAdSlot` 细节打磨。
5. **Phase D（PC 端工作台 + `/admin/ads` 运营后台 · PR 4）**：完成 `apps/web-pc` 琉璃令牌、68px 吸顶顶栏 + 244px 左栏（含 `pc_sidebar` 广告）、`64% / 36%` 双栏首屏、PC 通行证与 `/admin/ads` 管理后台。

> 注：按 [miniapp-dev-workflow.md](../../../docs/miniapp-dev-workflow.md)，Phase A / B / C 也可合并为单一小程序结构重构分支统一逐页演示验收；PC 端 Phase D 不受微信开发者工具门禁约束，按根 `AGENTS.md` 纪律独立合入。

### 合并前必过门禁

1. **自动化检查**：

   ```bash
   bun run typecheck
   bun run lint              # 确保所有新增文件已 git add 进索引
   bun test --isolate
   bun run --filter '@fish/miniapp' build:weapp   # 含 check:es5 与 check:size（主包 < 1984KB）
   bun run --filter '@fish/web-pc' build          # Phase D 必跑
   ```
2. **独立对抗性审查**：每个 PR 全绿后派全新子代理核查（遵循 [AGENTS.md §7](../../../AGENTS.md)）。
3. **微信开发者工具逐页演示 + Owner 认可**：对照 [final_poster_family.png](../../../output/design-c-plus/final_poster_family.png) 与 `output/miniapp-campus-pass-ui/` 图鉴在微信开发者工具里逐屏比对验收（01 发现首页 → 02 许愿回响 → 03 校园租赁详情与日历 → 04 实时聊天面交票券卡 → 05 我的页未登录 / 套系 A 的 LV.1–LV.6 与纪念卡面 + 成长分包），同时验证 Android 降级渲染与帧率，经 Owner 认可后方可合并。
