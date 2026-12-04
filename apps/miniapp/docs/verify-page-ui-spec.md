# FISH 小程序「教育邮箱验证」整页 UI 改版方案（深海曜蓝通行证工艺版）

> **文档状态**：设计方案已定稿落档（待 Owner 拍板后，按 [DESIGN.md](../DESIGN.md) 先更新视觉契约与守门登记，再实施代码；本轮未修改业务源码与测试）。
> **改造范围**：`apps/miniapp/src/pkg-auth/pages/verify/index.{tsx,scss}` 整页重构；**零后端接口变更、零 `@fish/contracts` 变更、零新增图片素材（主包体积增量 `0 KB`）**。
> **关联真源**：
> - 小程序视觉与工程约定：[DESIGN.md](../DESIGN.md)
> - 全链路重构参考：[luminous-glass-v3-1-plan.md](./luminous-glass-v3-1-plan.md)
> - 小程序端上开发验证工作流：[miniapp-dev-workflow.md](../../../docs/miniapp-dev-workflow.md)
> - 校园通行证深海黑金工艺参考：[campus-pass-card/index.scss](../src/components/campus-pass-card/index.scss)
> - 合规文案常量真源：[features/verify/messages.ts](../src/features/verify/messages.ts)
> - 守门测试：[verified-badge-consistency.test.ts](../tests/verified-badge-consistency.test.ts) / [verify-messages.test.ts](../tests/verify-messages.test.ts) / [verify-button-ladder.test.ts](../tests/verify-button-ladder.test.ts) / [verify-lifecycle.test.ts](../tests/verify-lifecycle.test.ts) / [campus-pass.test.ts](../tests/campus-pass.test.ts)

---

## 一、现状痛点与整页改版目标

对照现网 [pkg-auth/pages/verify/index.tsx](../src/pkg-auth/pages/verify/index.tsx) 与实机截图，当前「教育邮箱验证」页存在 4 处体验与视觉断层：

1. **中段大片空白断层**：[verify/index.scss:64-75](../src/pkg-auth/pages/verify/index.scss#L64-L75) 将 `.verify__content` 设为 `flex: 1 1 auto; justify-content: center;`，导致页头下方拉出近 160pt 的空洞，首屏结构松散。
2. **向学生暴露后端枚举**：[verify/index.tsx:444](../src/pkg-auth/pages/verify/index.tsx#L444) 副标题直接渲染 `当前 UNVERIFIED`，技术感与生硬感明显。
3. **未认证首屏缺乏校园通行证仪式感**：已认证态已经用上立体校徽印章与精工认证圆章，但未认证首屏却退回成 `ICONS.shieldBrand` + 淡黄警示条，与整套「晴光水韵 × 通行证」体系割裂。
4. **高频输入与指引细节偏生硬**：手机端输入需手敲 `@gzasc.edu.cn` 后缀；底部的「教育邮箱在哪儿看」仅以三行灰字游离在主按钮下方。

### 主推定案：深海曜蓝通行证激活台

将未认证与发码流程重塑为**「晴光水波页头 → 深海曜蓝校园凭证卡 → 统一白琉璃表单主卡 → 极简收件箱指引卡」**四段紧凑单屏流：

- **主推方向**：**深海曜蓝凭证卡**（沿用 [campus-pass-card/index.scss:635-664](../src/components/campus-pass-card/index.scss#L635-L664) 的 03 深海蓝曜黑金工艺，将「待点亮认证圆章」像一枚实体瓷釉胸针陈列在深海卡面上，一屏拉出高质感主体层次）；
- **备选参考**：晴光白瓷凭证卡仅作低对比备选变体记录，本方案锁定**深海曜蓝**为唯一实施口径。

---

## 二、整页信息架构与 5 态视图全览

### 2.1 整页空间骨架（未认证 / 已发码态）

```text
┌─────────────────────────────────────────────────────┐
│ [<]                                      [··· | ◉]  │ ← 自绘悬浮返回钮 NavBar（晴光水波页头覆顶）
│                                                     │
│ 教育邮箱验证                                        │ ← 纯净深墨黑大标题（var(--fs-h1)，去枚举）
│ 验证后解锁发布闲置、参与交易与专属徽章                │ ← 自然中文副标题
│                                                     │
│ ╭─────────────────────────────────────────────────╮ │
│ │ GZASC · CAMPUS MAIL PASS             ● 待核验   │ │ ← .verify__pass（深海曜蓝工艺凭证卡）
│ │                                                 │ │   · 124° 金属反光 + 水波 Guilloché 细环
│ │  [ 广应科认证 ]          完成后点亮专属徽章       │ │   · 主角：BADGE.verified（132×44rpx aspectFit）
│ │  ─────────────────────────────────────────────  │ │   · 水印：右下角 CAMPUS_ASSETS.crest（12%）
│ │  用学校邮箱验证教育邮箱归属，公开页面只展示徽章。  │ │   · 发码后原地切为脱敏邮箱回执 + 「改邮箱」
│ ╰─────────────────────────────────────────────────╯ │
│                                                     │
│ ╭─────────────────────────────────────────────────╮ │
│ │ (01) 填邮箱 ─────────────────────── (02) 输验证码│ │ ← .verify__formcard（白琉璃主表单卡）
│ │                                                 │ │
│ │ 教育邮箱                       [+ @gzasc.edu.cn] │ │   · 一键补全后缀微胶囊
│ │ ┌─────────────────────────────────────────────┐ │ │
│ │ │ ✉  yourname@gzasc.edu.cn               [✕]  │ │ │   · 96px 内凹输入槽 + 32px mailFg
│ │ └─────────────────────────────────────────────┘ │ │
│ │ 仅支持校园教育邮箱，验证码 5 分钟内有效。          │ │   · 错误提示同位替换，页面不跳动
│ │                                                 │ │
│ │ [               发送验证码                    ] │ │   · L 档通栏主 CTA（--btn-h-lg 96px）
│ ╰─────────────────────────────────────────────────╯ │
│                                                     │
│ ╭─────────────────────────────────────────────────╮ │
│ │ 教育邮箱在哪儿看                            收起 │ │ ← .verify__guide（淡冰蓝折叠指引卡）
│ │ 01  企业微信 › 设置 › 账号与安全                  │ │
│ │ 02  企业微信 › 邮件 › 收件箱                      │ │
│ ╰─────────────────────────────────────────────────╯ │
│    认证信息仅用于核验教育邮箱，不会公开展示邮箱、     │ ← 居中脚注 {VERIFY_FOOTNOTE}
│                    学号与班级。                      │
└─────────────────────────────────────────────────────┘ ← padding-bottom: env(safe-area-inset-bottom)
```

### 2.2 五套页面状态全览

| 状态                      | 触发条件                                         | 凭证卡（`.verify__pass`）                                                                                               | 表单卡（`.verify__formcard`）                                                                                                               | 底部区域                                                   |
| :------------------------ | :----------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------- |
| **1. 未认证（填邮箱）**   | `!verified && stage === 'email'`                 | 深海曜蓝底 + `● 待核验` + `BADGE.verified` 主角 + `{VERIFY_INTRO_DESC}`                                                 | Step `01` 激活；邮箱输入 + `+ @gzasc.edu.cn` + 辅助说明 + `发送验证码`                                                                      | 展示 `.verify__guide`（可展开/收起）+ `{VERIFY_FOOTNOTE}`  |
| **1b. 邮箱报错态**        | `!verified && stage === 'email' && !!emailError` | 保持不变                                                                                                                | 输入框切 `--danger` 描边与 `--danger-weak` 底；辅助说明同位替换为 `warnDanger` + `emailError`                                               | 保持不变                                                   |
| **2. 已发码（输验证码）** | `!verified && stage === 'code'`                  | 原地切为品牌回执态：`● 核验中` + `验证码已发至教育邮箱` + 等宽 `maskEmail(email)` + 右侧 S 档 `改邮箱` + `5 分钟内有效` | Step `02` 激活（Step `01` 变 `✓`）；6 格输入槽（焦点格带闪烁光标）+ 重发行（左倒计时、右 `.verify__resend-btn`）+ `确认认证`                | 隐藏收件箱指引卡（收拢焦点）；保留居中 `{VERIFY_FOOTNOTE}` |
| **2b. 验证码报错态**      | `!verified && stage === 'code' && !!codeError`   | 保持不变                                                                                                                | 6 格切 `--danger` 描边与 `--danger-weak` 底；紧贴下方按内容自然撑高展示 `.verify__err`（无常驻空白槽）；若触发 `verifyNeedsResend` 解锁重发 | 同上                                                       |
| **3. 已认证（盖章生效）** | `verified === true`                              | 切为薄荷水波成功头 + 真实 `CAMPUS_ASSETS.crest` 瓷釉印章盘（带轻弹入动效 + 右下翡翠绿勾）                               | 第一层带柔影白卡：真实 `BADGE.verified` 个人页（`102×34`）与卖家页（`72×24`）展示；第二层去投影淡蓝回执（脱敏邮箱 + 认证时间）              | 三段式隐私声明 + 通栏 `返回我的主页`                       |

---

## 三、逐模块详细视觉与交互规格

### 3.1 晴光水波页头与极简标题区

- **取消垂直居中空洞**：移除 [verify/index.scss:73](../src/pkg-auth/pages/verify/index.scss#L73) 的 `justify-content: center`，改为随自绘 `NavBar` 预留安全区后自上而下自然排布，整页一屏收紧。
- **水波渐变背景**：将 `.verify__bg` 从纯色区块升级为与首页 `.home__head` 同脉的 `repeating-radial-gradient` 同心水波渐层（未认证/发码态为晴空冰蓝 `#dbeafe → #eef5ff → #f4f7fc`；已认证态为晴光薄荷 `#dffdf6 → #edf6ff → #f4f7fc`），下缘圆角 `64px`。
- **标题区净化**：
  - 主标题：`教育邮箱验证`，统一使用 `var(--fg)`（`#0f172a`）与 `var(--fs-h1)`（54px），去掉双色切字与多余的状态气泡；
  - 副标题：`验证后解锁发布闲置、参与交易与专属徽章`（`var(--fs-xs)`，`var(--muted-2)`），**彻底删除 `当前 UNVERIFIED`**。

---

### 3.2 核心视觉锚点 · 深海曜蓝校园凭证卡（`.verify__pass`）

100% 复用 [campus-pass-card/index.scss:635-664](../src/components/campus-pass-card/index.scss#L635-L664) 的纯 WXSS 实体卡工艺，**零图片底图、零 `backdrop-filter`**：

- **卡面底材**：
  - 124° 极淡金属反光带 + `repeating-radial-gradient` 水波 Guilloché 同心细环 + 右上暖金微光斑 / 左上钴蓝微光斑 + 主底渐变 `linear-gradient(138deg, #0e1a33 0%, #162b54 55%, #1d3a72 100%)`；
  - 外边框 `2px solid rgba(255, 196, 92, 0.42)` + 内部 `inset 12px` 细烫金框（`&::before`）；
  - 右下角铺放真实 `CAMPUS_ASSETS.crest`（`148×148rpx`，`opacity: 0.12`，`pointer-events: none`）作为校徽建筑暗纹。
- **卡内三段式排版**：
  1. **顶行**：左等宽标签 `GZASC · CAMPUS MAIL PASS`（`var(--fs-2xs)`）；右极简状态指示（Step 1：香槟金 `#f3ca82` `● 待核验`；Step 2：冰青 `#7dd3fc` `● 核验中`）；
  2. **中段**：
     - **Step 1（未认证）**：左侧展示唯一主角 **`BADGE.verified`**（`.verify__pass-badge`，推荐 `width: 132px; height: 44px`，与 [tools/artwork/build.ts:17](../tools/artwork/build.ts#L17) 记录的 `pages/profile` 同档 3:1 规格，`mode="aspectFit"`），右侧文字 `完成后点亮专属徽章`；
     - **Step 2（已发码）**：左侧展示 `验证码已发至教育邮箱` 与高亮等宽 `maskEmail(email)`，右侧放置白色 S 档胶囊 `.verify__edit`（`改邮箱`——点击行为不变：`setStage('email')`、`setLeft(0)`、`setCodeError('')`；样式严格保留 `min-height: var(--btn-h-sm)`、`padding: 0 var(--btn-px-sm)`、`border-radius: var(--r-pill)`）；
  3. **底行（`1PX` 半透白分隔线之下）**：
     - **Step 1**：完整展示 `{VERIFY_INTRO_DESC}`（「用学校邮箱验证教育邮箱归属，公开页面只展示徽章。」）；
     - **Step 2**：左 `请查收企业微信收件箱`，右等宽亮金 `5 分钟内有效`。

---

### 3.3 主体操作 · 统一白琉璃表单大卡（`.verify__formcard`）

把步骤进度、输入字段、校验报错和主 CTA 收拢到同一张静态白琉璃卡片内（`border-radius: var(--r-card)`，不透明白底 + 柔和投影 + `inset` 高光，**零 `backdrop-filter`**）：

1. **克制两步进度条**：顶部用 `01 填邮箱` —— `02 输验证码` 细线连接（去除扩散动画光环，已过步显示 `✓`）。
2. **Step 1（填邮箱）**：
   - **标签行**：左「教育邮箱」，右新增 **`+ @gzasc.edu.cn`** 快捷后缀补全胶囊（后缀字面量引用已有常量 `CAMPUS_EMAIL_DOMAIN`）；点击时若已有输入，取 `@` 前前缀拼接 `CAMPUS_EMAIL_DOMAIN` 写入 `email` 并清空 `emailError`；若输入为空则聚焦输入框并轻提示或填入前缀占位；
     - _按钮规格注意_：若按按钮框体渲染，需遵循 `DESIGN.md §3.1`（S 档 `height: var(--btn-h-sm)` 或做透明外扩触控热区至 `88×88` / S 档行高，避免新增非标小框体触发尺寸巡检）；
   - **输入行（`.verify__input`）**：`height: 96px`、左 `ICONS.mailFg`（`32×32`）、中 `<Input>`、右在 `email.length > 0` 时展示清空图标 `ICONS.closeFg`（`24×24`，外扩触控热区 `88×88`）；
   - **辅助 / 报错同位槽**：沿用现有设计——无错时显示「仅支持校园教育邮箱，验证码 5 分钟内有效。」；报错时同位换为 `ICONS.warnDanger`（`24×24`）+ `emailError`；
   - **主 CTA（`.verify__btn-main`）**：`height: var(--btn-h-lg)`（96px）、`var(--r-pill)`、`var(--grad-brand)`，保留 `sendingRef` 防连点锁与 `.verify__spin`。
3. **Step 2（输 6 位验证码）**：
   - **6 格数字槽（`.verify__cells`）**：保留透明覆盖 `<Input className="verify__cells-input" />` 承接输入与整串粘贴（保留 `font-size: 1px` 既定基线豁免）；当前聚焦槽（`slot.index === code.length && !codeError`）内新增极简闪烁光标竖线（纯 CSS `opacity` 关键帧动画）；
   - **错误槽（`.verify__errslot`）**：严格保留 Owner 2026-11-07 拍板，无错时高度为 `0`，报错时紧贴 6 格下方自然撑高展示 `.verify__err`（`ICONS.warnDanger` `32×32` + `codeError`）；
   - **重发控制行（`.verify__resend`）**：左等宽倒计时文案，右 `.verify__resend-btn`（`height: var(--btn-h-sm)`、`padding: 0 var(--btn-px-sm)`、`ICONS.clockMuted` `32×32`），倒计时期间置灰占位不跳动；
   - **主 CTA**：`确认认证`（满 6 位且 `!submitting` 激活，保留 `submittingRef` 与 `requestSubscribe(['REVIEW'])`）。

---

### 3.4 底部极简「教育邮箱在哪儿看」指引卡与脚注（仅 Step 1）

- **折叠指引卡（`.verify__guide`）**：使用 `--accent-weak` 底 + `--accent-faint` 描边；标题行左「教育邮箱在哪儿看」，右「收起 / 展开」切换（配 `ICONS.chevronUpMuted` / `ICONS.chevronDownMuted` `24×24`）；
- **内容减噪**：去掉嵌套小白框，直接呈现等宽序号两行路径：
  - `01` 企业微信 › 设置 › **账号与安全**
  - `02` 企业微信 › 邮件 › **收件箱**
- **底部居中脚注**：完整渲染 `{VERIFY_FOOTNOTE}`（「认证信息仅用于核验教育邮箱，不会公开展示邮箱、学号与班级。」）。

---

### 3.5 已认证成功态（盖章点亮闭环）

- 保持现有三层递减信息结构与真实数据绑定（`status?.maskedEmail`、`formatVerifiedAt(status?.verifiedAt)`）：
  1. **成功头（`.verify__okwrap`）**：薄荷水波页头 + 象牙瓷釉与钴蓝金环印章盘（嵌入真实 `CAMPUS_ASSETS.crest` + 右下翡翠绿勾），挂载时增加 550ms `transform + opacity` 轻弹入动效；
  2. **徽章展示位置主卡（`.verify__card`）**：展示真实 `BADGE.verified` 在「我的 · 个人页（`.verify__badge`，`102×34`）」与「商品详情 · 卖家页（`.verify__badge-inline`，`72×24`）」的实景效果；
  3. **认证回执卡（`.verify__info`）** + 完整三段式隐私说明 `{VERIFY_PRIVACY_LEAD}{VERIFY_PRIVACY_EMPHASIS}{VERIFY_PRIVACY_TAIL}` + 通栏 `返回我的主页`。

---

## 四、素材整理与复用清单（零新增图片，`0 KB` 增量）

本页改版**不需要新增任何 PNG / SVG 图片资产**，全部视觉元素均复用仓库已入库的精工资产与纯 WXSS 渐变，主包体积净增 **`0 KB`**：

| 序号 | 资产出口 / 样式                             | 仓库真源路径                                     | 物理像素 | 端上显示尺寸（rpx）                                           | 本页使用位置与约束                                                                                       |
| :--- | :------------------------------------------ | :----------------------------------------------- | :------- | :------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------- |
| 1    | `CAMPUS_ASSETS.crest`                       | `src/assets/page-illustrations/campus-crest.png` | `96×96`  | `148×148`（水印）<br>`64×64`（印章）                          | 深海凭证卡右下角 12% 透明建筑水印；已认证印章盘核心                                                      |
| 2    | `BADGE.verified`                            | `src/assets/badge/verified-badge@3x.png`         | `153×51` | `132×44`（凭证卡）<br>`102×34`（个人页）<br>`72×24`（卖家页） | 深海凭证卡唯一视觉主角（`.verify__pass-badge`）；已认证徽章展示位置卡。**全部必须带 `mode="aspectFit"`** |
| 3    | `ICONS.mailFg`                              | `src/assets/lib-icons/mail-fg@3x.png`            | `72×72`  | `32×32`                                                       | 邮箱输入框左侧图标                                                                                       |
| 4    | `ICONS.closeFg`                             | `src/assets/lib-icons/close-fg@3x.png`           | `72×72`  | `24×24`                                                       | 邮箱输入框有内容时的清空按钮（无边框触控热区外扩至 `88×88`）                                             |
| 5    | `ICONS.warnDanger`                          | `src/assets/lib-icons/warn-danger@3x.png`        | `72×72`  | `24×24`（邮箱行内）<br>`32×32`（验证码槽下）                  | 邮箱报错行与验证码错误提示条                                                                             |
| 6    | `ICONS.clockMuted`                          | `src/assets/lib-icons/clock-muted@3x.png`        | `72×72`  | `32×32`                                                       | 验证码重发胶囊按钮内图标                                                                                 |
| 7    | `ICONS.chevronUpMuted` / `chevronDownMuted` | `src/assets/lib-icons/chevron-*-muted@3x.png`    | `72×72`  | `24×24`                                                       | 「教育邮箱在哪儿看」指引卡展开/收起指示                                                                  |
| 8    | 卡面纹路 & 水波页头                         | 纯 WXSS 渐变                                     | —        | 自适应                                                        | 复用 `campus-pass-card` 深海蓝曜渐变 + 124° 反光带 + 水波纹；**严禁 `backdrop-filter`**                  |

> **移除的旧资产引用**：从 `pkg-auth/pages/verify/index.tsx` 移除 `ICONS.shieldBrand`（避免与真实校徽 `CAMPUS_ASSETS.crest`、精工圆章 `BADGE.verified` 形成重复盾牌）。

---

## 五、合规红线、工程约束与改动文件清单

### 5.1 不可违反的业务与守门红线

1. **#86 / #177 语义与文案红线（[verify-messages.test.ts](../tests/verify-messages.test.ts)）**：
   - 严禁出现 `UNVERIFIED`、`验证在校身份`、`解除认证` 或任何暗示可自助解绑/换绑邮箱的文案；
   - `index.tsx` 必须继续引用并渲染 `{VERIFY_INTRO_DESC}`、`{VERIFY_FOOTNOTE}`、`{VERIFY_PRIVACY_LEAD}`、`{VERIFY_PRIVACY_EMPHASIS}`、`{VERIFY_PRIVACY_TAIL}`。
2. **#170 账号作用域与并发锁（[verify-lifecycle.test.ts](../tests/verify-lifecycle.test.ts)）**：
   - `src/pkg-auth/pages/verify/view.ts` 与 `index.tsx` 中的 `ownerChanged`、`epochRef`、`taskAlive`、`sendingRef`、`submittingRef`、`convergeVerified`、`verifyNeedsResend` 解锁判定**一字不动**。
3. **#758 性能与尺寸阶梯红线**：
   - 全文件 **0 处 `backdrop-filter`**（[campus-pass.test.ts:139](../tests/campus-pass.test.ts#L139)）；
   - `font-size` 严守 `var(--fs-*)`，保持仅 `.verify__cells-input` 一处 `1px` 既定基线（[font-size-scale.test.ts:115](../tests/font-size-scale.test.ts#L115)）；
   - `.verify__edit` 保持 S 档规格（[verify-button-ladder.test.ts](../tests/verify-button-ladder.test.ts)）；
   - `ICONS.*` 显示尺寸严格落入 `24 / 32 / 40 / 48` 四档（`icon-display-size.test.ts`）。

### 5.2 待改动文件清单（实施阶段）

| 序号 | 文件路径                                                | 改动内容                                                                                                      |
| :--- | :------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------ |
| 1    | `apps/miniapp/DESIGN.md`                                | 更新 `pkg-auth/pages/verify` 改版约定，记录 `.verify__pass-badge` 消费位                                      |
| 2    | `apps/miniapp/src/pkg-auth/pages/verify/index.tsx`      | 重构页头、深海曜蓝凭证卡、统一白琉璃表单卡（含 `+ @gzasc.edu.cn` 快捷后缀与清空钮）、折叠指引卡与成功印章动效 |
| 3    | `apps/miniapp/src/pkg-auth/pages/verify/index.scss`     | 实现水波页头、深海凭证卡工艺、取消居中空洞、光标动画与引导卡样式                                              |
| 4    | `apps/miniapp/tests/verified-badge-consistency.test.ts` | 在 `BADGE_DISPLAY` 白名单登记新增的 `.verify__pass-badge`（`width: 132, height: 44, places: 1`）              |

---

## 六、验证与端上验收清单

- **自动化检查（实施后必跑）**：
  - `bun test apps/miniapp/tests/verify-messages.test.ts apps/miniapp/tests/verify-lifecycle.test.ts apps/miniapp/tests/verify-button-ladder.test.ts apps/miniapp/tests/verified-badge-consistency.test.ts apps/miniapp/tests/campus-pass.test.ts apps/miniapp/tests/font-size-scale.test.ts apps/miniapp/tests/icon-display-size.test.ts`
  - `bun run typecheck`、`bun run lint`、`bun run build:miniapp`
- **端上逐态演示（按 [docs/miniapp-dev-workflow.md](../../../docs/miniapp-dev-workflow.md)）**：
  1. 未认证首屏（深海凭证卡展示、无大片空白、无 `UNVERIFIED`）；
  2. 点击 `+ @gzasc.edu.cn` 快捷补全与输入清空；
  3. 域名错误行内提示（页面不跳动）；
  4. 发码后凭证卡原地切回执、`改邮箱` 退回与 60s 重发锁定；
  5. 6 格验证码输入/整串粘贴、错误态与 `verifyNeedsResend` 解锁重发；
  6. 已认证成功态印章动画、真实徽章展示与脱敏回执。
