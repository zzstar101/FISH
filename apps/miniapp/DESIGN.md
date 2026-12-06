# apps/miniapp 视觉与工程约定（Design Contract）

> 适用对象：`apps/miniapp` 的所有页面与组件实现（人 + AI agent）。
> 本文件是**视觉唯一真源**。改设计先改这里，再改代码。

## 首页与「我的」页面：晴空蓝版

- 首页顶栏恢复原版结构（左置 `BRAND.lockup` `202×48rpx`，中置 `64rpx` 与微信胶囊等高的白色圆角搜索胶囊，内含左侧独立相机识图热区、占位提示与右侧放大镜，不再在顶栏放置 `● 广应科` 与独立圆钮），配合水波折光雾蓝页头背景（底弧 `36rpx`）；首页顶栏下不额外插入独立「闲置/租赁」频道行或「许愿回响」条（愿望命中由「许愿」Tab 与「我的」回响罗盘承接）。Today Hero 采用**方案 B · 全出血宽屏电影画报**，定高 `416rpx`（`208pt`，全机型内容区占比严格 ≤ 40%，首屏直接露出双列商品流），外圆角 `24rpx`，去掉厚重白色底部托盘，改用底部通透深色渐层暗幕直接承托白字标题/副信息与右下白瓷等宽价格胶囊（`16rpx` 圆角）；首帧绑定首页真实在售商品，后台广告最多承接后两帧；页面可见、轮播在视野内且用户未手动切换时每五秒自动换页。详见 [docs/home-ui-spec.md](./docs/home-ui-spec.md)。
- 首页分类使用单行利落圆角标签（`18rpx` 圆角，非全胶囊），并将带香槟金圆点点缀的 **`• 租赁`** 直接融入分类栏第 2 位（`精选 / • 租赁 / 教材书籍 / …`），点击在首页**原地切换**而不单开新页；滚出视野后由白名单吸顶玻璃导航 `.home__catnav` 接管（同步包含 `• 租赁`）。推荐区标题「附近好物」不显示无目标的「更多」。瀑布流保持真实商品、成色/标题、价格/想要数及卖家信息，第八张自然商品卡之后可插入原生广告；认证仍是原 3D 徽章，标题不强留两行。
- 点击首页分类栏「• 租赁」原地切换后，展示同高 `416rpx`（零高度跳动、`24rpx` 圆角）深海全出血电影画报「租赁精选 Hero」（底部通透暗幕 + 右下香槟金渐层日租标签 `16rpx` 圆角）、分类栏正下方展开紧凑二级品类筛选条（`12rpx` 圆角，含排序/至少可租天数按需浮层与行尾 `我的租赁 ›`）及双列租赁画廊票券卡（封面左上 `12rpx` 单签 `今日可取`、香槟金日租价与纯文字免押/押金）；底栏居中「+」按钮在可见 Tab 页拉起「晴光白琉璃 × 03 深海黑金」双材质发布分流浮层，收口「发布闲置 / 发布出租 / 管理我发布的出租」。
- 「我的」保留真实登录状态和所有入口。登录态首卡按后端成长等级演进为**套系 A · 全系清透晴空琉璃六阶通行证**（`LV.1` 晨雾白瓷 → `LV.2` 清泉薄荷 → `LV.3` 晴空冰蓝 → `LV.4` 碧海极光琉璃 → `LV.5` 晴川鎏金冰蓝 → `LV.6` 极光珠母白金；全 6 阶均为清透浅色系，不再强覆深黑金卡，单层外框无双层嵌套、删除右侧圆形校徽勋章、全阶保留卡面右下 `CAMPUS_ASSETS.crest` 魔方暗纹），主页/扫码动作置于顶栏，卡内保持干净四段式凭证、右上角原版透明底 `BADGE.verified` 徽章和带竖分隔的四项统计托盘；「在售 / 卖出 / 买入 / 评价 / 举报」五图标始终同排，下方接双列竖向 Bento（「我的租赁档期」「成长与装扮特权」）与无边框设置列表（含校园身份认证、装扮馆与 EXP 账本）。成长、账本与装扮页放入独立分包。详见 [docs/campus-pass-ui-spec.md](./docs/campus-pass-ui-spec.md)。
- 首页使用雾蓝页头、琥珀金分类选中线；「我的」页头保留冰蓝→薄荷的六层 mesh 渐变，并在其上叠放套系 A 清透晴空六阶校园通行证、白卡交易卡和无边框设置列表；「我的交易」五项复用原仓白瓷鎏金 3D PNG 图标并配套浅冰蓝凹槽方底；「认证」徽章指定还原使用仓库提交 `09f84c2a`（`#548`）的**透明底蓝底 3D 魔方「认证」原图**（`BADGE.verified`），纯魔方校徽 `CAMPUS_ASSETS.crest` 仅作通行证底层暗纹与认证成功印章。新增页面图标不覆盖共用图标库，也不手工修改生成产物。

## 许愿回响：晴光锦鲤池

- 自绘顶栏在微信胶囊安全区下方同行放置标题和「我的 / 愿望池」分段。主按钮「投一枚心愿」跨坐池台下缘，池下接分类与白琉璃清单。页面维持整页滚动，为悬浮 TabBar 预留 148rpx。
- 白瓷池台承托浅蓝水面。池底静物、沉底金币、焦散、双锦鲤、水面内容和涟漪分层。水池在加载、失败和空态均保留。持续动效只改变 `transform` 和 `opacity`，静态玻璃用不透明兜底与内高光。
- 「我的」用回响罗盘汇总活跃愿望命中，命中、寻物、已圆梦、已关闭分别用金边、静蓝、薄荷和灰卡。发布成功后池心播放一次投币动画，并高亮对应的愿望卡。
- 「愿望池」的热愿珠聚焦同词条，右上角规则说明公开聚合门槛。池下需求按分类筛选，卡片用「条同求」计数，并可带关键词与分类进入许愿或闲置发布表单。
- 池底鹅卵石、琉璃荷叶和双锦鲤由 `tools/artwork/build.ts` 从 `wish-*-master.svg` 生成透明 PNG，经 `WISH_POOL_ASSETS` 引用。三张图总增量不超过 55 KiB。

## 成长分包：装扮馆

- 顶部沿用「我的」页的本地通行证组件、校徽和卡面材质，以当前资料组合预览所选装扮。未指定通行证卡面时随当前成长等级展示套系 A。
- 页面使用冰蓝到薄荷的页头；「通行证卡面 / 头像框 / 称号」分别呈现六阶双列目录，活动限定款另起一栏。头像框用当前头像陈列，称号贴在当前昵称旁预览。
- 切换标签保留各自试选。未解锁款显示「未解锁 · 可预览」；试选已解锁款后显示「穿戴」，保存成功后显示「穿戴中」。卡面可恢复默认款，头像框与称号可恢复跟随等级。

## 租赁分包：校园数码租赁

- 广场像一个校园租赁柜台。雾蓝页头配白瓷金钥匙，搜索与数码商品分类紧接页头，商品图片用双列展示。日租价、押金、可租天数正面可见，「我的租赁」和「发布出租」有独立入口。
- 详情首屏使用全出血溶底头图 + 悬浮玻璃返回钮，主票券卡内顶部展示商品名与香槟金日租价、虚线撕口分隔线下直出连续蓝胶囊连选日历与实时预算总价；选好日期后由吸底玻璃栏直接进入预约。独立香槟金卡常驻展示线下押金说明与出租人信用。预约和订单用票面分隔租金、押金、取物与归还日期。浅金底用于线下押金说明和需要留意的状态。出租表单按照片、物品信息、费用与租期、出租规则排列。
- 交接以取物和归还为节点，分别标明双方确认进度。争议页沿用票面的关联订单信息，证据和处理结论分区展示。上述页面沿用系统字体、等宽金额和现有品牌按钮档位。

## 0. 这一版在做什么

把 5 张「冰蓝荧光」设计稿（首页 / 商品详情 / 搜索 / 许愿墙 / 消息）实现成 Taro 小程序页面，
移植到 Taro 4 + React 18 + SCSS。设计稿是原生小程序风格（HTML 盒模型 + CSS 变量）。

数据来源分两类：

- **已接真实 API**：首页（含分类筛选）/ 搜索 / 商品详情 / 我的（只读），消息页的**通知列表 +
  逐条已读回写**（`GET /notifications`、`POST /notifications/:id/read`），
  **我买到的 / 我卖出的**（订单页按视角拆成 `pages/orders-buy` 与 `pages/orders-sell`，
  数据来自 `GET /transactions`）。
  统一走 `src/features/fetchers.ts`（先请求后端，失败或未登录退回 mock），
  由 `src/features/listing/adapt.ts`（商品域）与 `src/features/transaction/adapt.ts`（订单）
  把契约类型投影成页面在用的视图类型。
- **仍是本地 mock**：其余页面（许愿墙、消息页的**会话列表**、会话详情、发布、面交、
  认证、设置等）。它们的写操作与状态机尚未接入，见 `fetchers.ts` 的边界说明。
  （面交页 `/pages/transaction-meetup` 走真实接口，但它是**读写**页面，不在上面的只读清单里。）

## 1. px → rpx：本目录唯一需要记住的换算

Taro 配置 `designWidth: 750` 且 `deviceRatio[750] = 1`，因此 **SCSS 里的 px 就是 rpx**
（Taro 的 pxtransform 会把 `Npx` 写成 `Nrpx`）。

设计稿画在 **390pt 宽**的画布上（iPhone 14/15 逻辑像素）。所以：

```text
设计稿 12px  →  SCSS 写 24px  →  编译成 24rpx
设计稿 23px  →  SCSS 写 46px  →  编译成 46rpx
设计稿 1px   →  SCSS 写 2px   →  编译成 2rpx
```

**换算公式：SCSS 数值 = 设计稿数值 × 2。**

- 例外一：真·物理 1px 描边（需求上极少数）要写 `1PX`（大写），Taro 不会转换。
- 例外二：**宽窗口下的绝对上限**（如出物结果卡 `max-width: 600PX`，#632）。`600px` 会被编译成
  `600rpx`（= 窗口宽的 80%），在 PC 微信 / iPad 上继续放大，起不到上限作用；需要写大写 `PX`。
  注意两点：**不能用 CSS 变量承载**（`--x: 600px` 同样会被转成 `600rpx`），也**不能靠 `vw` 百分比兜**；
  且 Biome 的格式化会把单位改回小写，该行必须带 `/* biome-ignore format: … */`，并由
  `tests/sell-result-width-cap.test.ts` 守着。副作用：容器被钉成物理宽而内部仍是 rpx，
  窗口极宽时内部文字会顶出容器，需在该容器里允许换行。
- 不要用 `rem` / `vw` / `%` 做主体尺寸，保持 rpx 一致的比例缩放。

## 2. 颜色令牌：只能用这些（不要写 `color-mix()`）

小程序 WXSS 不支持 `color-mix()`。设计稿里所有派生色已在 `src/styles/_tokens.scss`
里**预计算成 hex**。请只引用令牌，不要自己调色或内联新色值。

令牌值允许写成**间接引用**：`--bubble-mine: var(--brand)` 这类别名是既有写法，它复用别的
令牌、并不引入新色值（表中「值」列会写成 `var(--brand)` = `#4285FF` 以方便对照）。

| 令牌                               | 值                                                            | 用途                                                                                                                              |
| ---------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `--brand`                          | `#2563EB`                                                     | V3.1 钴蓝主色（强调、选中态、链接）                                                                                               |
| `--electric` / `--cyan` / `--mint` | `#19A7FF` / `#19E6FF` / `#54F5D0`                             | 品牌渐变的三段                                                                                                                    |
| `--bg`                             | `#F4F7FC`                                                     | 页面底色                                                                                                                          |
| `--surface`                        | `#FFFFFF`                                                     | 卡片                                                                                                                              |
| `--fg`                             | `#0F172A`                                                     | 主文字                                                                                                                            |
| `--muted`                          | `#64748B`                                                     | 次要文字                                                                                                                          |
| `--muted-2`                        | `#475569`                                                     | 小字（12pt 以下）需要更高对比时用                                                                                                 |
| `--border`                         | `#DCE7F5`                                                     | 描边/分割线                                                                                                                       |
| `--line`                           | `#A8C5FA`                                                     | hover/强调描边、认证勾                                                                                                            |
| `--accent-weak`                    | `#EFF5FF`                                                     | 浅色底（图标圆盘、标签底）                                                                                                        |
| `--accent-mid`                     | `#C6DCFF`                                                     | 渐变中段；会话页气泡内摘引块（「双重气泡」内层）的浅色宿主底色                                                                    |
| `--bubble-mine`                    | `var(--brand)` = `#4285FF`                                    | 会话页我方气泡平色底（2026-11-10 起**复用主题色**，与首页/主按钮同一支蓝；无渐变；配白字 3.48:1，正文 AA 仍不到，Owner 观感优先） |
| `--quote-bg-mine`                  | `rgba(255,255,255,.32)`                                       | 会话页我方气泡内摘引块底（白色叠加合成 #7EACFF；配白字 2.27:1，块 vs 气泡 1.53:1 + 1px 白描边）                                   |
| `--lav` / `--lav-weak`             | `#6B4EE6` / `#EBEBFE`                                         | 许愿页愿望池卡的「求购」徽章（设计稿 `.badge-lav` 的独立紫，与品牌蓝区分）                                                        |
| `--danger`                         | `#EF4444`                                                     | 价格、警示                                                                                                                        |
| `--warn`                           | `#FFB84D`                                                     | 提醒                                                                                                                              |
| `--price`                          | `#2563EB`                                                     | 带品牌感的蓝价（首页卡片）                                                                                                        |
| `--ink`                            | `#0F172A`                                                     | 深色块底（选中胶囊、深卡）                                                                                                        |
| `--grad-brand`                     | `linear-gradient(135deg,#2F72FF 0%,#1D56D8 100%)`             | V3.1 钴蓝品牌渐变                                                                                                                 |
| `--grad-icon`                      | 145° 三色冰蓝渐变                                             | 分类图标圆盘                                                                                                                      |
| `--grad-page`                      | `linear-gradient(165deg,#DCEBFF 0%,#EAF4FF 46%,#F4F7FC 100%)` | 页头背景（下方圆角 32）                                                                                                           |
| `--gold` / `--gold-bright`         | `#B4721E` / `#C98B3B`                                         | 香槟金与高亮金                                                                                                                    |
| `--gold-ink` / `--gold-soft`       | `#9A5B13` / `#FFF5E2`                                         | 金色文字与浅金底                                                                                                                  |
| `--shadow-glass` / `--shadow-dock` | 见 `_token-vars.scss`                                         | 静态琉璃卡与允许模糊的浮动栏                                                                                                      |

## 3. 圆角与阴影

| 用途                      | 圆角（设计稿值，SCSS 写 ×2） |
| ------------------------- | ---------------------------- |
| 胶囊 / 按钮 / 搜索条      | `999`                        |
| 首页 Hero 画报外框        | `12`（`24rpx`）              |
| 首页 Hero 价签 / 内嵌动作 | `8`（`16rpx`）               |
| 首页分类标签              | `9`（`18rpx`）               |
| 首页小角标 / 租赁二级芯片 | `6`（`12rpx`）               |
| 商品卡（首页，利落档）    | `10`（`20rpx`）              |
| 商品卡（搜索/详情相似）   | `20`                         |
| 大卡（bento / 许愿吊牌）  | `20 ~ 24`                    |
| 页头背景（首页 / 其它页） | 底部 `18`（`36rpx`）/ `32`   |

### 3.1 按钮规格：高度与左右内边距只取四档

按钮的**圆角一律 `999`**（见上表），**高度与左右内边距只取下表四档**，并且要用 `--btn-h-*` / `--btn-px-*` 令牌或 `_mixins.scss` 里的档位组合（L 档 `btn-brand` / `btn-ghost`，S 档 `btn-sm`，label 档 `status-pill`；搜索胶囊内嵌档没有 mixin，直接写 `height: var(--btn-h-cap)` / `padding: 0 var(--btn-px-cap)`；M 档写 `@include btn-layout(var(--btn-h-md), var(--btn-px-md))`），**不要逐页写裸数值**。

| 档    | 高度（rpx / pt） | 左右内边距 | 推荐字号     | 用途                                                  |
| ----- | ---------------- | ---------- | ------------ | ----------------------------------------------------- |
| L     | `96` / 48        | `40`       | `--fs-title` | 整行主/次按钮、弹层双钮、底部操作栏                   |
| M     | `80` / 40        | `32`       | `--fs-body`  | 区块内主行动（发送/关注/进TA主页/重发）、输入条内按钮 |
| S     | `68` / 34        | `26`       | `--fs-sm`    | 卡片内小按钮、次级文字按钮、可点选 chip / tab         |
| label | `44` / 22        | `20`       | `--fs-2xs`   | 纯状态标签、不可点 tag                                |

六条硬规则：

1. 文字按钮左右内边距 **≥ 24**（label 档 ≥ 20），不允许把字贴到框边。**例外**：整行按钮、弹层左右双钮、以及靠 `flex: 1` 撑满容器的按钮不设内边距下限（宽度由父级给、文字居中即可），这类按钮**不要在本地补 `padding`**，也不要把 mixin 给的档位内边距覆盖掉。
2. **同一行里的输入框与按钮同高**（用同一档）。唯一例外是规则 6 的搜索胶囊（字段 `64` + 内嵌按钮 `56`）。
3. 字号不得超过框高的一半：按钮 `字号 ≤ 高度 × 0.45`、标签 `字号 ≤ 高度 × 0.55`。超了就**升档**，不要硬压字号。本条只约束规则 4 的按钮框体与规则 5 的形态；纯计数字标、来源角标这类装饰件不受此限（用量级固定的 `num-badge` 一类，别按本条升档）。
4. **按钮框体**只允许上表四档，圆角一律胶囊。其它高度（64 / 72 / 76 / 84 / 88 / 92 …）与固定圆角（24 / 28 / 36 / 40 / 44 / 46 / 48 …）都是缺陷。验收边界是**可核查的**：一次改动的 diff 触及到的页面/组件里，凡是按钮框体必须当次归位；碰不到它的页面按「随改动归位」在各自后续改动中处理，不留新值。第 5 条的五种形态不属于「按钮框体」，不适用本档位表。
5. 五种非按钮框体形态（各有定值，同样不许随手造新数值）：
   - **分段控件（tab 轨道）**：外高 `88`（稿 44pt）、`padding: 8`、`box-sizing: border-box`、圆角胶囊，内件高度因此正好 `72`（36pt），内件字号 ≤ 32。例 `.cmt__seg` / `.fav__seg` / `.ml__seg` / `.orders__filters-inner`。
   - **圆形图标钮**（无文字、`border-radius: 50%`）：边长自定但必须是正圆。例 `.backtop` 88、`.search__vision` 56、`.conv__replybar-cancel` 48；带底色底框但**不是**正圆的图标钮仍按第 4 条归到四档之一。
   - **整格热区**（整块列表格 / 统计格可点）：用 `min-height` 表达触控高度（如 `88` = 44pt），不画框、不套胶囊。例 `.uhome__stat--link`。
   - **行内状态签 / 角标**（不可点的 tag、badge、来源角标、计数字标）：高度 `34–44`、左右内边距 `12–20`，**同一页面内同类必须取同一组值**（不允许同一页出现 18 与 20 并存）；一旦可点（`onClick`）就按规则 4 归到四档，不得留在这一形态里。例 `.ld__tag` 38 / `.pcard__badge` 42 / `.detail__tag` 与 `.detail__ctag` 44 + 20。（通行证右上角已认证态使用 `09f84c2a` 的透明底 3D 魔方原图，`.profile__auth-badge` 按 `127×50rpx` 等比显示。待认证入口使用 S 档。通行证昵称旁的等级胶囊采用 label 档外观（高 `44rpx`、左右内边距各 `20rpx`），外层透明点击热区保留 S 档的 `68rpx` 高度。）
   - **浮动动作钮（FAB）**：带图标与文字时高度取 L 档 `96`、左右内边距 `40`、胶囊圆角（`.ml__fab`）；纯图标正圆仍走上面的「圆形图标钮」。
   - **底部浮动操作条**（`.detail__bar` 这类：正圆图标钮 + 两枚胶囊 CTA 的组合）：容器本身也取 `999` 全圆角。里面全是胶囊和正圆，外框留 `48`（卡片圆角）会明显不协调。内边距按内容定（`20px 24px`），不套档位表。
   - **无边框触控区**（透明、无底色无描边、只有 `:active` 闪一下的图标热区）：几何由所在行决定，圆角只影响按压反馈，不套档位表、也不受第 4 条约束；但**热区本身不得小于 `88`×`88`（44pt 见方）**，达不到就把热区外扩（伪元素或 padding），视觉位置不动。例 `pages/profile` 的 `.profile__scanbtn` / `.profile__homebtn`（80×120，`border-radius: 24` 仅作用于按压底）；纯文字小开关同理，例 `.detail__tag-report` 用 `::after` 把热区外扩到 88rpx，`.orders__sort` 所在文件有守卫禁止任何伪元素，改用 `min-height: 88` + 等量负 margin 撑热区（视觉位置与行高都不变）。
6. **输入框与搜索字段**高度跟随所在行，不套档位表：搜索字段 `64`（= 微信原生胶囊高，顶栏行高按它反推）；嵌在 64 高搜索胶囊里的按钮取 `56`（容器高 − 8）、左右内边距 `24`，令牌为 `--btn-h-cap` / `--btn-px-cap`。除这个例外，同一行里的输入框与按钮必须同高（第 2 条）。

> 表里的「推荐字号」只是建议值，硬约束是规则 3 的上限；字号令牌仍以 `--fs-*` 为准，令牌阶梯的修订见 #628，本节不重复定义。
>
> **列向 flex 容器里的按钮不要写 `flex: 1`**：`flex: 1` 的 `flex-basis: 0` 会在主轴上盖掉 `height`，
> 档位高度直接失效、按钮细成一条文字高（`apps/miniapp/src/pages/sell/index.scss` 的 `.sell__result .sell__btn-line`
> 就是这个坑）。要固定档位高度写 `flex: none`，要它填满宽度写 `width: 100%`。

> 档位数值表达的是**下限**：写成 `height` 还是 `min-height` 不影响档位含义，但文案可能换行的地方要用 `min-height`（配 `min-height` + 上下内边距，`height` + `white-space: nowrap` 会在两行时裁字）。同一行里的输入框与按钮必须取同一档（规则 2）。

## 4. 玻璃材质（谨慎用）

### V3.1 晴光水韵令牌与内容卡材质

`src/styles/_token-vars.scss` 是当前值的唯一来源。品牌主色为 `#2563EB`，浅页底为 `#F4F7FC`，香槟金为 `#B4721E`。全局玻璃内容卡通过 `@include surface-glass` 或 `@include surface-glass-gold` 实现，均不使用 `backdrop-filter`，因此安卓降级渲染仍保有实底、描边与内高光。

`@include glass` 与 `@include glass-bar` 只用于 `tests/glass-surfaces.test.ts` 白名单中的导航、吸顶栏、TabBar、悬浮主按钮与底部操作栏。`.hot`、`.mw`、`.pool`、`.pcard`、`.native-ad`、`.uhome__stats`、`.uhome__selfnote` 与 `.meetup__deal` 必须保留明确的不透明背景声明，避免将内容卡误纳入实时背景模糊层。

重要色值与影调令牌包括 `--brand-hi`、`--brand-deep`、`--gold`、`--gold-bright`、`--gold-ink`、`--gold-soft`、`--gold-border`、`--glass-bg-fallback`、`--glass-border`、`--glass-gold-bg`、`--grad-drop`、`--shadow-glass` 与 `--shadow-dock`。WXSS 内仍禁止 `color-mix()` 与 `oklch()`。

`backdrop-filter` 在 iOS 微信可用、部分 Android 会退化。**规则：**

- 玻璃层必须**同时**给一个不透明兜底背景（如 `rgba(255,255,255,.72)`），
  不要在玻璃上直接压正文小字。
- 只用于：底部悬浮 TabBar、吸顶筛选条、悬浮主按钮、底部操作栏、导航栏圆钮。**AI 助手模块为 Owner 明确要求的例外**：聊天窗（`.assistant-panel` / `.assistant-panel__bar`）、伴随点评气泡（`.assistant-companion__bubble`）、微信提醒余额不足气泡（`.assistant-subscribe-reminder__bubble`）同样使用毛玻璃，并已登记进 `tests/glass-surfaces.test.ts` 白名单。
- 两套配方，别混用：
  - `@include glass` —— 常规玻璃（`--glass-bg` 72% 白、`blur(30px) saturate(180%)`、`--shadow-float`）。
  - `@include glass-bar` —— **底部浮条**（TabBar 与页面底部操作栏共用）：`--glass-bg`（72% 白）作不透明兜底、`blur(30px) saturate(190%)`、带一圈 `inset` 内高光。同屏两条浮条必须是同一种「冰蓝」，所以两处都走这一个 mixin。

## 5. 字体

- 正文：系统字体（不引外部字体，小程序加载字体成本高）。
- 数字/价格：`font-family: ui-monospace, Menlo, Consolas, monospace`（设计稿的 `--font-mono`），
  并配 `font-variant-numeric: tabular-nums` 不生效时靠等宽字体本身对齐。
- 标题字重 `600`，正文 `400`，价格 `700`。

### 5.1 字号阶梯（唯一允许的档位）

**`font-size` 只写 `var(--fs-*)`，不写字面量 px。** 档位值只在
`src/styles/_token-vars.scss` 改，本表与令牌必须一致（`tests/font-size-scale.test.ts` 校验）。

| 档位         | SCSS px | 折合 | 用途                                   |
| ------------ | ------- | ---- | -------------------------------------- |
| `--fs-h1`    | 54      | 27pt | 页面主标题、巨型数字                   |
| `--fs-h2`    | 48      | 24pt | 金额、统计大数字                       |
| `--fs-h3`    | 40      | 20pt | 卡片大标题、大号数字                   |
| `--fs-lg`    | 34      | 17pt | 价格大号、页面级居中标题、自绘导航标题 |
| `--fs-title` | 32      | 16pt | 区块标题、按钮主文案                   |
| `--fs-lead`  | 28      | 14pt | 强调正文、列表主标题                   |
| `--fs-body`  | 26      | 13pt | 正文（`page` 基准字号）                |
| `--fs-sm`    | 24      | 12pt | 次要正文、表单标签                     |
| `--fs-xs`    | 22      | 11pt | 元信息、时间戳、辅助说明               |
| `--fs-2xs`   | 20      | 10pt | 角标、极小辅助                         |

档位取值约定：**全部为偶数 px，也就是整 pt**（17pt 的 `--fs-lg` 对齐系统导航栏档，34 = 17 × 2）。
要加档先改本表与令牌，不要在页面里现写 px；`calc()` / SCSS 变量算出来的字号属于例外，必须登记在守门测试的
`CALCULATED_EXCEPTIONS` 里并写理由（纯 px 字面量不许走这条通道）。

### 5.2 归位现状（#628）

历史上有 313 处 `font-size` 写字面量 px（25 种取值，主峰 26px×60、24px×48、20px×46、22px×45），
与令牌并行成了双轨。守门测试用「字面量债务基线」冻结现状 —— 粒度是**文件 → 取值 → 处数**的多重集，
与实际情况严格相等才算通过：改值（如把 26px 改成 33px）、跨文件挪动、新增都会报红，
归位一处就同步下调一处。归位按页面分批推进，基线清零后测试转为硬约束。当前 **242 处 / 44 个文件**。

比 #628 提交时的 297 处少 6 处，**不是本分支顺带归位了新条目**，而是合并最新 `main` 后 #618 统一默认头像：
`pkg-auth/pages/settings`、`pkg-auth/pages/verify`、`pkg-browse/pages/user`、`pkg-browse/pages/watchers`、
`pkg-browse/pages/listing-detail` 里旧头像结构的首字字号（`*-av-tx`、`detail__cav-text`）随整块删除
（38px×2、62px、40px、24px、22px 共 6 处，`297 处 / 48 个文件` → `291 处 / 48 个文件`）。
债务只下不增，基线按本树实际统计同步下调。

`291 处 / 48 个文件` → `265 处 / 46 个文件` 是本轮三个改动删掉了旧样式，同样不是顺带归位：
**#637** 把 `pkg-vision/pages/scan-pr`、`scan-vision` 两页并进 `pkg-vision/pages/scan`（两个文件整条删掉，
合并页自身 7 → 3）；**#657** 重做认证页（`pkg-auth/pages/verify` 9 → 1，只剩 `1px`）；
**#634** 删 `@mixin chip`，带走 `styles/_mixins.scss` 的 26px×1。

并页不新增字面量债务：`scan` 页从原 `scan-vision` 搬来的 `.scanpage__act-label`
使用等值的 `var(--fs-xs)`（22px），保持视觉尺寸不变；跨文件挪动的声明也照样遵守令牌规则。

`265 处 / 46 个文件` → `264 处 / 46 个文件` 是**#677** 留言输入条改用 `UserAvatar` 后删掉了旧的首字容器
`.detail__cmt-me-text`（带走 `pkg-browse/pages/listing-detail/index.scss` 的 24px×1），不新增字面量：
新增的大图预览页码用的是 `var(--fs-sm)`。

通知列表重做将 `pages/chat/index.scss` 的时间 19px 与正文 24px 改用字号令牌，
与首页 / 「我的」改版合并后为 `259 处 / 46 个文件`。热门求购改用标签后，移除了
`pages/wish/index.scss` 的 20px 和 24px 各一处。V3.1 首页与许愿结构调整继续以字号令牌替代
3 处旧字面量后，`pages/wish/index.scss` 剩余 12 处字面量也全部归位为令牌，当前债务为 **242 处 / 44 个文件**。

债务里还留着 17/18/19/25/27/29px 这些**奇数 px**（不是整 pt，例如 `pages/sell/index.scss` 的 27px、
`components/review-dialog/index.scss` 的 17px、`pkg-auth/pages/account-deletion/index.scss` 的 25px×3）。
阶梯全是偶数 px，所以这些处归位时**必然要动像素（允许 ±1px 的视觉微调）**，不算改字号决策；
归位时顺手选最近的档即可，不需要为它们保留奇数档。

另有一处**阶梯外尺寸**：`pkg-social/pages/conversation/index.scss` 会话页「在线态文案」的 16px（8pt），
比阶梯最小的 10pt 还小一档（#602 引入）。它已进基线冻结；要不要专门补一档 8pt 待 Owner 定，
在此之前新代码不要再写 16px 这类阶梯外的值。

会话页「时间 / 读位」那行（`.conv__time`）是第二处阶梯外尺寸：2026-11-10 Owner 觉得 10pt 仍偏大，
定为 **18px（9pt）**，同样不在阶梯上、也不为一处调用给 `--fs-*` 加档，按上面的规矩登记进字面量债务基线。
这里的「第二处」指第几种阶梯外**档位**，不是全仓出现次数（同一个 18px 字面量还有几处其它页面的调用点）。

阶梯外尺寸到此收口：除已登记的 8pt（16px）与 9pt（18px）外不再受理新值，新增一档必须由 Owner 明确要求，
不接受「顺手写个阶梯外的数、再登记进基线」这条路。

档位值重排（`--fs-h2` 42→48、`--fs-h3` 36→40、`--fs-title` 30→32、`--fs-body` 28→26、
`--fs-sm` 25→24、`--fs-xs` 23→22、`--fs-2xs` 21→20，`--fs-h1` 54 不变；新增 `--fs-lg`(34)
与 `--fs-lead`(28)）是 #628 里由 Owner 选定的方案（A = 只修 3 个非整 pt 档 / B = 收敛成偶数档，
选 B），代价是既有 `var(--fs-*)` 调用点的渲染字号随之变化（调用数量随页面迭代变化，不作为冻结基线）——
**合并前必须按 `docs/miniapp-dev-workflow.md` 在微信开发者工具里逐页演示**。
新档不是空档：`--fs-lg` / `--fs-lead` 服务的 15 处既有字面量（13 处 34px + 2 处 28px）同批归位，
`@include num-badge` 的 3 处字号参数也一并改成令牌（20px→`--fs-2xs`、24px→`--fs-sm`，像素值不变）。
另有一处**可见的 1px 变化**要一起演示：`components/top-bar/index.scss` 的一级标题原写 `35px`（17.5pt），
与同组件居中标题的 `--fs-lg`(34px) 差 1px，本批统一到 `--fs-lg` —— 同页两个标题从差 1px 变成同值。

## 6. 组件与文件组织

```text
src/
  styles/_tokens.scss        # 颜色/阴影/圆角令牌（唯一真源）
  styles/_mixins.scss        # 常用组合（卡片、胶囊、玻璃、截断）
  assets/lib-icons.ts              # 图标唯一出口（ICONS.xxx），由 tools/icons 从 SVG 生成
  assets/brand/                    # 品牌成品图出口（BRAND.*），由 tools/brand 从母版生成
  assets/badge/index.ts            # 认证徽章成品图出口（BADGE.*），由 tools/artwork 从 badge-master.png 生成
  assets/page-illustrations/campus.ts # 纯校徽资产出口（CAMPUS_ASSETS.crest），由 tools/artwork 从 campus-crest-master.png 生成
  assets/page-illustrations/wish.ts   # 许愿池静物与双锦鲤（WISH_POOL_ASSETS），由 tools/artwork 从 SVG 母版生成
  custom-tab-bar/            # 自定义 TabBar（固定目录名，见第 9 节）
  mock/types.ts              # 与 packages/contracts 对齐的 Mock 类型
  mock/*.ts                  # fixtures：listings / users / wishes / conversations / notifications
  mock/api.ts                # mock 数据访问入口（返回 Promise，模拟延迟）
  lib/request.ts             # 真实请求入口（统一错误信封 / 会话 cookie）
  lib/session.ts             # 登录态存储（小程序无 cookie jar，手动携带）
  lib/api-base.ts            # API 绝对地址（构建期可注入，默认本机 3000）
  features/listing/adapt.ts  # 契约 → 页面视图的投影（不编契约没有的字段）
  features/*/api.ts          # 各域的契约请求函数
  features/fetchers.ts       # 页面取数统一入口：先真接口、失败退 mock
  components/
    product-card/            # 首页/搜索/相似推荐共用的商品卡（单一版式，变体已收）
    empty-state/             # 空态
    nav-bar/                 # 自绘导航栏（设计稿是吸顶漂浮按钮）
  pages/<name>/index.tsx + index.scss + index.config.ts
```

**约定**

- 页面级样式写在各自 `index.scss`，只允许用令牌色与 `_mixins` 里的组合。
- 组件用目录 + `index.tsx` + `index.scss`。`user-avatar` 是样式接线的明确例外：样式仍在组件目录，
  由 `app.scss` 全局 `@use` 一次，避免跨分包共享时 `mini-css-extract-plugin` 的 CSS 顺序冲突。
- 不新增运行时依赖（出图用的 `@resvg/resvg-wasm` 只是 devDependency）；图标统一从 `@/assets/lib-icons` 的 `ICONS` 取。真源与生成器在仓库内 `tools/icons/`
- **非图标类成品图**不走 `ICONS`：品牌图走 `@/assets/brand` 的 `BRAND.*`（`tools/brand/` 从母版生成），认证徽章与页面成品图（`BADGE.verified`、`PROFILE_PAGE_ICONS.*`、`CAMPUS_ASSETS.crest`）统一由 `tools/artwork/build.ts` 从对应母版生成；标准线性图标走 `@/assets/lib-icons`（`glyphs/*.svg` × `manifest.ts`，`bun run --filter @fish/miniapp icons` 重出图）；命名 = 字形 + 语义色
  （`Brand` / `Fg` / `Muted` / `White` / `Danger`），显示尺寸只用 24 / 32 / 40 / 48 四档。
- 页面数据**不许内联假数据**。取数只有两个合法入口：
  1. 已接接口的页面走 `@/features/fetchers`（内含「真接口失败 → 退 mock」的统一回退），
  2. 未接接口的页面走 `@/mock/api`。
- 契约里没有的字段（`views` / `wants` / `comments` / `spec` / 原价 / 图片比例 …）一律
  **留 `null` 或空**，页面据此不渲染 —— 不允许为了「看起来对称」编一个数字。
  真接口数据的投影规则见 `src/features/listing/adapt.ts`。
- 类型对齐 `packages/contracts`：`ListingCard` / `WishDto` / `ConversationDto` / `MessageDto` 等，
  Mock 层只做「投影」，不改语义（金额一律整数分 `*Cents`）。

### 图标显示尺寸四档的场景口径（草案，待 Owner 拍板）

**四档的取值**已收敛（#513）：显示尺寸只写 24 / 32 / 40 / 48（SCSS px = rpx），守门测试
`apps/miniapp/tests/icon-display-size.test.ts` 拦越档与菱形。**缺的是「哪种场景用哪一档」**。

#### 现状实测（口径写清，别人要能复现）

**怎么数的**（基线 `origin/main = 7cfa1d4f`，与守门测试同一扫描口径）：

1. **点位**：`apps/miniapp/src/**/*.tsx` 里 `<Image>` 的 `src` 取自图标表的两类都算 ——
   字面量 `src={ICONS.x}`（**175 处**），加上守门测试 `INDIRECT_ICON_IMAGES` 登记的 8 类间接点
   （`custom-tab-bar/index.tsx` 的 `tabbar__img` / `tabbar__plus`、`components/empty-state/index.tsx`
   的 `empty__icon-img`、`pkg-social/pages/conversation/index.tsx` 的 `conv__ptile-ic`、
   `pkg-auth/pages/settings/index.tsx` 的 `st__ric-ic`、`pages/chat/index.tsx` 的 `notif__ic-img`、
   `pages/profile/index.tsx` 的 `profile__row-ic` / `profile__cell-ic`）和
   `ICONS[...]` / `HOME_CATEGORY_ICONS[...]` 变量取值点（10 处）—— 合计 **193 处**。
   `src` 为三元表达式、一图多键的 7 处不计入这组统计。
2. **档位**：取该 `<Image>` **自身** className 在 scss 里的 `width`（px 即 rpx）；一个
   `<Image>` 只计一次，不按出现次数或渲染次数累加。尺寸写在 inline style 里的点（自绘导航
   2 处）单列，不进分布，也不进跨档统计。
3. **跨档键**：同一个 `ICONS` 键出现在 **≥2 个不同档位**的点位上就计 1 个；只在多个页面用
   同一档不算跨档，与点位数无关。

**结果**（193 处）：四档 **24 → 32、32 → 88、40 → 25、48 → 46**（合计 191），另有 2 处 inline
自适应例外（见下），**越档 0 处**、解析不出尺寸 0 处。跨档键 **22 个**，其中四档全占 3 个：
`warnFg`、`infoFg`、`plusWhite`（`plusWhite` 的 48 只来自 TabBar 凸起钮这一处间接点；只看
字面量点是 24/32/40）。视觉上「同一种语义在不同页面权重不同」，要不要归位见下文约束 2。

#### ⚠️ 三个图标的跨档描述：Issue 正文不准，以实测为准

Issue #591 正文对这三个键的描述与 `origin/main` 现状不符（逐点核过，可按下面的锚点复核）：

| 键                  | Issue 写的   | 实测                                                           |
| ------------------- | ------------ | -------------------------------------------------------------- |
| `chevronRightMuted` | 24 / 32 / 40 | **24 / 32**（17 处，**没有 40**）                              |
| `cameraMuted`       | 24 / 32 / 48 | **32 / 48**（6 处，**没有 24**）                               |
| `plusWhite`         | 四档全占     | **24 / 32 / 40**（字面量 3 处）+ **48**（TabBar 凸起钮）＝四档 |

- `chevronRightMuted` —— 24：`components/legal-doc/index.tsx:324`、`components/order-list/index.tsx:333`、
  `pages/profile/index.tsx:670` / `:691`、`pkg-browse/pages/listing-detail/index.tsx:1709`；
  32：`components/empty-state/index.tsx:34`、`pages/profile/index.tsx:527` / `:541`、
  `pkg-legal/pages/about/index.tsx:72` / `:76` / `:83` / `:90` / `:97`、
  `pkg-legal/pages/feedback/index.tsx:476`、`pkg-social/pages/conversation/index.tsx:3425`、
  `pkg-trade/pages/my-disputes/index.tsx:225`、`pkg-trade/pages/my-reports/index.tsx:261`
- `cameraMuted` —— 32：`pages/home/index.tsx:469`、`pkg-auth/pages/profile-edit/index.tsx:257`、
  `pkg-browse/pages/search/index.tsx:316`、`pkg-vision/pages/vision-result/index.tsx:490` / `:606`；
  48：`pages/sell/index.tsx:1356`（出物徽章缩略图占位）。会话「+」面板的拍照格是变量点
  （`conv__ptile-ic`，48），仍落 32/48，不引入 24。
- `plusWhite` —— 24：`pages/wish/index.tsx:360`；32：`pkg-browse/pages/user/index.tsx:931`；
  40：`pages/sell/index.tsx:1390`；48：`custom-tab-bar/index.tsx:76`（渲染处 `tabbar__plus`，
  见 `custom-tab-bar/index.scss:170`）。结论「四档全占」成立，但支撑 48 的只有 TabBar 这一处，
  容易被读成「这个键到处乱用」。

下面这张表是**草案**，Owner 拍板后才成为规范：

| 档位 | 折合 | 适用场景（草案）                                     | 现在的主用场（实测）                         |
| ---- | ---- | ---------------------------------------------------- | -------------------------------------------- |
| 24   | 12pt | 列表行内辅助图标、气泡内动作、密排元信息、输入框内嵌 | 许愿 / 出物 / 搜索 / 我的 / 空态内联         |
| 32   | 16pt | **主力档**：列表左侧、设置行、按钮内、正文区块头     | 设置页、法务长文、出物、反馈、订单列表、会话 |
| 40   | 20pt | 区块标题、强调入口、卡片动作、报告/申诉类页头        | 商品详情、举报/申诉、账号注销、关注者        |
| 48   | 24pt | 空状态、上传占位、结果页主图、交易状态大图           | 交易见面、我的宫格、登录确认、关注者空态     |

两条配套约束：

1. **「图标看不清」先改 `GLYPH_ZOOM`（`tools/icons/build.ts`），不要抬显示尺寸。** 字形在 72px
   画布里占 83%–93%（`GLYPH_ZOOM = 1.2`），四档显示框本身不动；抬档位会连带改布局留白。
2. **逐处归位上面那批跨档图标是视觉决策，不在 #591 范围**：口径定稿后再按表归位，归位时改的是
   `.scss` 的 `width/height`，一次一批，不夹带其它改动。

**放大的代价：描边同比变粗（待 Owner 拍板）。** `tools/icons/glyphs/*.svg` 统一是
`stroke-width="1.75"`（24 单位网格）。`GLYPH_ZOOM` 把 viewBox 裁成 20 单位后整幅等比放大，
**线宽也跟着放大 1.2 倍**：等效 2.1 网格单位，72px 画布上从 5.25px 变成 **6.3px**
（在 `plus-white@3x.png` 上量实测线厚：5px → 6px，alpha 加权 5.25 → 6.5px）。
这与「字形大 20%」是同一笔账（放大的是整幅图，不是只放字形轮廓），视觉上线会明显更「重」。

若 Owner 认为线宽应保持原视觉重量，改法是在 `zoomViewBox` 里同时把 `stroke-width` 除以
`GLYPH_ZOOM`（`1.75 → 1.46`），让「字形放大、线宽不变」；这属视觉决策，**本轮不做**——
#591 只做字形放大，线宽保持同比。注意 `tests/lib-icons.test.ts` 目前没有守 `stroke-width`
的断言；将来若补，期望值要跟 `build.ts` 的实际换算一起改。

**不走四档的两处例外**（自绘导航，随微信胶囊高度等比缩放，scss 里没有固定尺寸）：
`pkg-auth/pages/profile-edit/index.tsx` 的返回钮与 `pkg-browse/pages/user/index.tsx` 的举报钮，
尺寸写的是 `Math.round(backGeo.size * (40 / 72))`，已在守门测试的 `INLINE_SIZED_ICONS` 里登记。

## 7. 导航结构

**自定义 TabBar**（`app.config.ts` 里 `tabBar.custom: true`）：4 个 Tab + 中间那颗「发布」动作钮
（动作钮不是 Tab，不参与选中态）：
`首页 pages/home/index` → `许愿 pages/wish/index` → **`发布`（动作钮，`navigateTo` 打开 `pages/sell/index`）** → `消息 pages/chat/index` → `我的 pages/profile/index`

`pages/sell/index`（出物页）**是二级页（#629）**：留在主包 `pages` 里但不在 `tabBar.list` 里，
由动作钮 / 我的发布 / 商品详情 `navigateTo` 压栈进来，左上返回钮与系统左滑都回上一页
（栈深 1 时兜底回首页）。

非 Tab 页面（`navigateTo`）：`pages/search/index`、`pages/listing-detail/index`、`pages/conversation/index`、`pages/orders-buy/index`（我买到的）、`pages/orders-sell/index`（我卖出的）。

**两个订单页是唯一的例外：它们用微信原生导航栏**（各自的 `index.config.ts` 写
`navigationStyle: 'default'`，覆盖 app 级的 `custom`），标题就是视角本身，页内因此没有
自绘顶栏、也没有视角切换控件 —— 两个视角是两个页面，入口在「我的」页的图标栏。
其余 `navigateTo` 进入的二级页一律走 `components/nav-bar` 的自绘漂浮导航栏
（`pages/search` 与一级页走 `components/top-bar`）。

## 9. 自定义 TabBar 的三个硬约束（改之前先读）

1. **目录名必须是 `src/custom-tab-bar/`**。这是小程序的固定约定，Taro 4 会按它编译
   （`@tarojs/webpack5-runner` 的 `MiniPlugin.js`「自定义 tabBar」）。产物是
   `dist/custom-tab-bar/{index.js,json,wxml,wxss}`，且必须用 `Component()` 注册
   （Taro 会自动这么做）——写成页面会编译通过但运行时白屏。
2. **不要在任何页面里再手写 TabBar**。自定义 TabBar 由框架渲染成真正的固定浮层，
   页面里再挂一个就是两套底栏叠加。仍显示底栏的 4 个 Tab 页底部留白是
   `padding-bottom: 157px`（= 底栏顶边距屏底 53 + 101 = 154rpx，取整）。底栏自身**不含**安全区：
   距底按瑞幸稿悬浮位 26.7pt（80px@3x）计，是从屏幕物理底边量起的（稿内自绘了 home indicator），
   再叠 `env()` 等于算两遍（见 `custom-tab-bar/index.scss` 文件头）。
   底栏的高度比 1改 稿收紧过（稿：图标行 42pt / 凸起钮 34pt；现值：28 / 28pt，
   整条栏 101rpx ≈ 50pt，与原生栏一致）；**位置（左右 30rpx / 距底 53rpx）2026-09-26 起
   Owner 拍板改用瑞幸稿悬浮位，栏体形态不变**，
   **改这几个值必须同步改这 4 处 `padding-bottom`**。
   **出物页（`pages/sell/index`）不渲染底栏**：它 #629 起是二级页、不在 `tabBar.list` 里，
   框架本来就不会给它渲染自定义底栏，页面留白只让出安全区即可（原先那套
   「Tab 页隐藏底栏」的机制已随之删除）。
3. **令牌要在组件内自己声明**。令牌靠 CSS 自定义属性继承下发，而自定义 TabBar 由框架
   挂在 `<page>` 之外，`page` 上的变量继承不到它 —— 组件根节点必须 `@include vars`
   （`@use '@/styles/token-vars'`）。不这么做的话 `var(--r-pill)`（圆角）、
   `var(--grad-brand)`（凸起钮渐变）、`var(--brand)` / `var(--muted)`（文字色）会**静默失效**。

> 历史坑：早期方案是「保留原生栏 + 页面里 `Taro.hideTabBar()` + 页面内 `position: sticky` 的胶囊」。
> 那个方案有两个问题：`hideTabBar()` 对首个 Tab 页不稳定；sticky 会被页面根节点的
> `overflow` 破坏（`.wish` 曾被 `overflow-x: hidden` 搞到 TabBar 跑到文档末尾）。
> 现在这套彻底绕开了两者。

## 8. 验收口径

1. 每个页面与设计稿逐区块对照（区块顺序、文案、层级、留白、圆角、颜色）。
2. `bun run --filter '@fish/miniapp' build:weapp` 必须成功。
3. 真机/模拟器可点：Tab 切换、卡片进详情、搜索出结果、许愿「我要许愿」、消息进会话。
4. 图片一律用 `mode="aspectFill"`，裂图不能出现（`src/assets/mock/**` 已就位）。
