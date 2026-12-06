# FISH 小程序 V3.1 UI 升级与「广应科校园通行证」设计规范（套系 A · 全系清透晴空琉璃定稿）

> **文档状态**：Owner 已按交互渲染图定稿拍板（分支 `feat/miniapp-campus-pass-ui`，基线 `origin/main = e201eaee`；认证徽章指定还原自提交 `09f84c2a` / `#548` 透明底 3D 魔方「认证」原图）。
> **上级真源**：所有尺寸换算、颜色令牌、字号阶梯、按钮四档及包体红线均以 [`apps/miniapp/DESIGN.md`](../DESIGN.md) 为最高准则；小程序端上验收流程见 [`docs/miniapp-dev-workflow.md`](../../../docs/miniapp-dev-workflow.md)。
> **门禁测试**：[campus-pass.test.ts](../tests/campus-pass.test.ts) / [verified-badge-consistency.test.ts](../tests/verified-badge-consistency.test.ts) / [v31-review-regressions.test.ts](../tests/v31-review-regressions.test.ts) / [uid-display-wiring.test.ts](../tests/uid-display-wiring.test.ts) / [glass-surfaces.test.ts](../tests/glass-surfaces.test.ts) / [font-size-scale.test.ts](../tests/font-size-scale.test.ts)

---

## 一、Owner 拍板结论与核心红线

针对前期实机中「深黑金/紫粉卡面与晴空浅冰蓝主题割裂」「右侧黄色大圆章突兀挤占行宽」「卡内双层嵌套边框累赘」等问题，本次正式定稿如下 4 条核心决策：

1. **采用「套系 A · 全系清透晴空琉璃」六阶主题套系（LV.1–LV.6）**
   - 彻底去除深黑金、紫罗兰、粉紫等偏离品牌色相的杂色，全 6 阶均保持**明亮通透的晴空冰蓝 / 清泉薄荷 / 晴川鎏金冰蓝 / 极光珠母白金**同色系渐进体系（全部 `dark: false`），靠光韵、水波细纹、边框金属质感与进度条渐变拉开等级层次。
   - **移除 `useObsidianDefault` 强覆盖黑金逻辑**：通行证按用户真实等级（或已穿戴装扮皮肤）自然呈现对应阶位，不再把低等级卡强行压成黑金卡。
2. **认证徽章指定用回 `09f84c2a`（`#548`）透明底 3D 魔方「认证」原图**
   - 卡面右上角不再使用 CSS 手绘深黑金/分阶珐琅胶囊（`.profile__auth-badge--lv*` / `.profile__auth-coin`），已认证态直接渲染原版透明底 PNG `<Image className="profile__auth-badge" src={BADGE.verified} mode="aspectFit" />`（高度约 `50rpx`，宽度自适应原图比例；未认证态保留暖金虚线 `待校园认证 ›` 轻入口）。
   - `BADGE.verified` 产物资产从仓库历史提交 `09f84c2a` 还原（蓝底立体「用 / AST」3D 魔方 + 粗体白字「认证」透明底 PNG），全端消费位保持同一视觉真源。
3. **删除右侧黄色圆形勋章（`.profile__crest-medal`）**
   - 彻底移除头像/昵称行最右侧的圆形校徽勋章（`.profile__crest-medal`），释放横向空间，保证长昵称、等级胶囊与个性签名行舒展不拥挤。
4. **单层利落外框 + 保留底层魔方校徽暗纹**
   - 卡面只保留**单层外边框**（`border-radius: 32rpx`），严禁嵌套第二层内框（移除 `.profile__pass--lv5::before` 等双层内边框）。
   - 全 6 阶保留卡面中右下背景层的立体校徽「魔方」轻透暗纹（`CAMPUS_ASSETS.crest`，`opacity: 0.095`，`pointer-events: none`，置于前景文字之下，不干扰可读性）。

### 必须严守的四条工程红线

- **隐私红线（`#86`）**：公开 UI 与通行证卡面**严禁**展示学院、校区、学号、宿舍区号等敏感字段；签名示例统一中性化（如「闲置都很爱惜用 · 欢迎校内面交」）。
- **WXSS 语法与字号红线（`#628`）**：禁用 `color-mix()` / `oklch()`，页面专属卡阶渐变全部预计算为 hex / rgba；`font-size` 一律使用 `--fs-*` 偶数 px 令牌（SCSS px = 设计稿 pt × 2），按钮框体严守 `L(96) / M(80) / S(68) / label(44)` 四档胶囊。
- **主包体积极限（`#695`）**：`scripts/check-package-size.ts` 限制主包 `< 1984KB`。还原的 `verified-badge@3x.png` 需按 `tools/artwork/build.ts` 规范控制尺寸与体积，纯校徽暗纹 `campus-crest.png` 维持 `96×96px`（≤15KB）；高阶卡面纯 CSS 渐变不占包体。
- **性能与降级红线（`#624` / `#686` / `#758`）**：通行证卡片与统计托盘**禁止使用 `backdrop-filter`**（静态光学渐变 + 不透明兜底）；页头动效受 `.profile--anim-paused` 与 `prefers-reduced-motion` 控制。

---

## 二、原版导航栏与页头保留规范（刚性不变）

| 区域               | 源码真源                                              | 规范要求                                                                                                                                                                                              |
| :----------------- | :---------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **顶部导航栏**     | `apps/miniapp/src/pages/profile/index.tsx`            | 保持极简形态：左侧渲染随胶囊栅格对齐的扫码图标 + `广应科校园名片`（点进本人公开主页），避让右侧微信原生胶囊；未登录态仅显示 `我的`。                                                                  |
| **六层 Mesh 页头** | `apps/miniapp/src/pages/profile/index.scss`           | 保留原版冰蓝→薄荷六层径向渐变（`#6ca0ff` / `#5ec1ff` / `#8cf2ff` / `#b0fae9` → `#f7faff`），以及 `heroGlow` / `heroSweep` + `.profile--anim-paused` 离页停帧机制。                                    |
| **底部自定义底栏** | `apps/miniapp/src/custom-tab-bar/index.tsx` & `.scss` | 保持原版 5 槽悬浮液态玻璃胶囊：**`首页 / 许愿 / 〔＋〕 / 消息 / 我的`**（中间 `＋` 为凸起品牌渐变动作钮，无文字标签；选中胶囊为单层透明玻璃高光 `.tabbar__capsule`，不叠第二层实时模糊）。            |
| **原有入口保留**   | `pages/profile/index.tsx`                             | 「主页」「扫码」「复制 UID」「改签名」与「校园身份认证 / 设置 / 意见反馈 / 关于鱼小应」全部保留原有跳转与权限边界；未登录（`anonymous`）与冷启动恢复中（`unknown`）分支**不渲染**通行证与等级进度条。 |

---

## 三、认证徽章指定原图规范（`09f84c2a` · 蓝底 3D 魔方「认证」）

1. **指定资产源**：
   - 还原提交 `09f84c2a`（`#548`）的透明底 3D 蓝底魔方「认证」徽章（`git show 09f84c2a:apps/miniapp/src/assets/badge/verified-badge@3x.png` 与对应母版，经 `tools/artwork/build.ts` 保持确定性产物口径与体积预算）。
   - 纯魔方暗纹继续复用 `apps/miniapp/src/assets/page-illustrations/campus-crest.png`（`CAMPUS_ASSETS.crest`），仅作卡面背景暗纹与认证页印章，**不再**在卡面身份行渲染圆形勋章。
2. **通行证右上角渲染口径**：
   - **已认证态（`verified === true`）**：直接渲染 `<Image className="profile__auth-badge" src={BADGE.verified} mode="aspectFit" />`（高度 `50rpx`，宽度随原图比例自然展开，点击进 `/pkg-auth/pages/verify/index`）。
   - **未认证态（`verified === false`）**：渲染轻量暖金虚线提示标签 `待校园认证 ›`（`#FFFBEB` 底 + `2px dashed #F59E0B` 描边 + `#B45309` 文字），点击引导前往校园认证。

---

## 四、「广应科校园通行证」套系 A 六阶实体卡面矩阵（LV.1–LV.6）

> 全 6 阶统一特性：**单层外框（`border-radius: 32px`，无双层内框）** + **极克制同心水波细纹** + **中右下 `CAMPUS_ASSETS.crest` 魔方暗纹（`opacity: 0.095`）** + **全员浅色高可读深字排版（`dark: false`）** + **移除 `.profile__crest-medal`**。

| 等级     | 称号 / 卡面名称               | 卡面底材渐变（SCSS `px = rpx`）                                                                                                                                                                                                                                                                                                                                                          | 单层描边 & 柔和投影                                                 | 头像环 / 等级胶囊 / 进度条                                                                                                                                              | 文本色（主 / 次 / UID / 状态）                              |
| :------- | :---------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------- |
| **LV.1** | **小鱼苗 · 晨雾白瓷卡**       | `linear-gradient(150deg, #ffffff 0%, #f3f8ff 62%, #e6f0ff 100%)`                                                                                                                                                                                                                                                                                                                         | `2px solid #d4e4fc`<br>`0 28px 60px -40px rgba(37, 99, 235, 0.22)`  | 环：`#c6dcff → #93c5fd`<br>胶囊：`#eff5ff` / 边 `#c6dcff` / 字 `#1d56d8`<br>轨：`#60a5fa → #2563eb`                                                                     | 主 `#0f172a` · 次 `#475569`<br>UID `#1e3a8a` · 态 `#2563eb` |
| **LV.2** | **冒泡鱼 · 清泉薄荷卡**       | `radial-gradient(360px 220px at 88% 12%, rgba(84,245,208,0.28) 0%, transparent 70%), linear-gradient(146deg, #f2fcff 0%, #ddf5ff 52%, #d8fbf2 100%)`                                                                                                                                                                                                                                     | `2px solid #99e8e4`<br>`0 28px 60px -36px rgba(20, 184, 166, 0.24)` | 环：`#38bdf8 → #54f5d0`<br>胶囊：`rgba(255,255,255,0.82)` / 边 `#7ce3dc` / 字 `#0f766e`<br>轨：`#38bdf8 → #14b8a6`                                                      | 主 `#0f172a` · 次 `#334155`<br>UID `#0369a1` · 态 `#0f766e` |
| **LV.3** | **跃浪鱼 · 晴空冰蓝卡**       | `radial-gradient(420px 240px at 88% 14%, rgba(56,189,248,0.34) 0%, transparent 72%), radial-gradient(360px 200px at 14% 88%, rgba(37,99,235,0.14) 0%, transparent 70%), linear-gradient(142deg, #eff6ff 0%, #d4e8ff 52%, #bfd9ff 100%)`                                                                                                                                                  | `3px solid #93c5fd`<br>`0 32px 68px -36px rgba(37, 99, 235, 0.32)`  | 环：`#2563eb → #38bdf8`<br>胶囊：`rgba(37,99,235,0.12)` / 边 `rgba(37,99,235,0.35)` / 字 `#1d4ed8`（`✦ `）<br>轨：`#2563eb → #38bdf8`                                   | 主 `#0f172a` · 次 `#1e3a5f`<br>UID `#1d4ed8` · 态 `#1d56d8` |
| **LV.4** | **珊瑚鲸 · 碧海极光琉璃卡**   | `radial-gradient(440px 260px at 86% 12%, rgba(25,230,255,0.36) 0%, transparent 72%), radial-gradient(400px 240px at 12% 85%, rgba(84,245,208,0.32) 0%, transparent 72%), linear-gradient(140deg, #e0f7ff 0%, #c4ebff 48%, #c7f9f1 100%)`                                                                                                                                                 | `3px solid #67d8f7`<br>`0 32px 68px -36px rgba(14, 165, 233, 0.34)` | 环：`#0ea5e9 → #54f5d0`<br>胶囊：`rgba(255,255,255,0.72)` / 边 `#38bdf8` / 字 `#0369a1`（`✦ `）<br>轨：`#0284c7 → #2dd4bf`                                              | 主 `#0c1f3a` · 次 `#1e405d`<br>UID `#0c4a6e` · 态 `#0369a1` |
| **LV.5** | **鎏金鲲 · 晴川鎏金冰蓝卡**   | `radial-gradient(440px 260px at 88% 12%, rgba(245,196,105,0.36) 0%, transparent 70%), radial-gradient(400px 240px at 10% 80%, rgba(56,189,248,0.22) 0%, transparent 72%), linear-gradient(142deg, #f4f8ff 0%, #dcebff 52%, #fff6e5 100%)`                                                                                                                                                | `3px solid #e2b86b`<br>`0 36px 72px -36px rgba(180, 114, 30, 0.28)` | 环：`#f6c465 → #38bdf8`<br>胶囊：`rgba(255,245,226,0.92)` / 边 `rgba(212,152,66,0.55)` / 字 `#9a5b13`（`✦ `）<br>轨：`#2563eb → #d9993e`                                | 主 `#0f172a` · 次 `#334155`<br>UID `#9a5b13` · 态 `#1d56d8` |
| **LV.6** | **星海龙鱼 · 极光珠母白金卡** | `linear-gradient(122deg, rgba(255,255,255,0.75) 0%, rgba(255,255,255,0) 36%, rgba(255,255,255,0.55) 48%, rgba(255,255,255,0) 64%), radial-gradient(420px 240px at 86% 14%, rgba(251,207,118,0.34) 0%, transparent 70%), radial-gradient(440px 260px at 14% 16%, rgba(56,189,248,0.34) 0%, transparent 72%), linear-gradient(140deg, #f2fbff 0%, #dbeeff 46%, #dafaf3 76%, #fff8e8 100%)` | `3px solid #7dd3fc`<br>`0 40px 80px -36px rgba(37, 99, 235, 0.32)`  | 环：`#2563eb → #54f5d0 → #f6c465`<br>胶囊：`linear-gradient(135deg, #2563eb, #0ea5e9)` / 边 `rgba(255,255,255,0.8)` / 白字（`✦ `）<br>轨：`#2563eb → #19e6ff → #f5b942` | 主 `#0f172a` · 次 `#1e3a5f`<br>UID `#0f172a` · 态 `#0284c7` |

等级胶囊采用 label 档外观，高 `44rpx`，左右内边距各 `20rpx`，文字为 `--fs-2xs`。可点击的外层保持透明，点击热区高度为 `68rpx`。

> **纪念卡面（`.profile__pass--campus`）**：保持同系晴空暖金薄荷淡釉（`linear-gradient(140deg, #f6fbff, #daf4ed 62%, #c7dcff)` + 单层 `#d4b768` 描边），同样单层外框、保留魔方暗纹、不渲染右侧圆圈勋章。

### 卡内结构与 #703 交互口径

```text
┌─────────────────────────────────────────────────────┐ ← 单层利落外框（32rpx 圆角，无双层内框）
│ [🐟 鱼小应]                         [ 🟦(魔方) 认证 ] │ ← 左品牌标 + 右 09f84c2a 原图 BADGE.verified
│                                                     │
│  ( 头像 )  Celestial ›  [✦ LV.3 跃浪鱼]              │ ← 右侧不再放置黄色圆圈勋章，整行舒展留白
│            闲置都很爱惜用 · 欢迎校内面交 ✎           │
│                                            [魔方暗纹]│ ← 背景层 9.5% 透明度 campus-crest.png
│  UID 2943033443             广应科认证 · 已完成 4 笔交易 │ ← 严守 #703 连续 10 位 UID，整行可点复制
│  ━━━━━━━━━━━━━━━░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░ │ ← 4rpx EXP 光轨
│ ─────────────────────────────────────────────────── │ ← 1px 淡分隔线（无外加圆角白盒）
│     2      │      57      │      0      │      3    │ ← 4 格竖分隔统计托盘（收藏 / 足迹 / 关注 / 愿望）
│    收藏    │     足迹     │     关注    │    愿望   │
└─────────────────────────────────────────────────────┘
```

1. **UID 与 `#703` 兼容**：严格保持 `UID {user.uid}` 连续 10 位等宽数字，不分组、不截断，整行可点复制裸 10 位 `uid` 并保持 `UID 已复制` / `复制失败` toast 口径。
2. **4 格统计托盘**：保持顶部淡分隔线 + 格间 `1px` 竖细线，**不使用 `backdrop-filter`**（守 `#758` / `glass-surfaces.test.ts`）。

---

## 五、「我的交易」五项入口图标优化规范

针对「在售 / 卖出 / 买入 / 评价 / 举报」五格入口，继续锁定 **方案 1 · 复用原仓白瓷鎏金 3D（Ceramic & Gold）**：

- **图标资产**：直接复用 `PROFILE_PAGE_ICONS`（`72×72px`，显示 `48rpx × 48rpx`，满足 `icon-display-size.test.ts`）。
- **底槽容器**：`.profile__cell-tile`（`74×74rpx`）浅冰蓝凹槽方底 `linear-gradient(145deg, #dcebff 0%, #eff5ff 100%)` + `2rpx solid #d4e4fc`。
- **未读角标**：延续 `#431` 规范（`≤9` 为正圆，`≥10` / `99+` 为胶囊），沿用 `@include num-badge(32px, var(--fs-sm), $ring: 4px)`。

---

## 六、代码落地清单与守门测试同步

### 6.1 涉及改动文件

| 文件                                                                                                                                                                              | 改动要点                                                                                                                                                                                                                                                                                               |
| :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/miniapp/tools/artwork/badge-master.png` & `apps/miniapp/src/assets/badge/verified-badge@3x.png`                                                                             | 还原提交 `09f84c2a` 的蓝底 3D 魔方「认证」透明底原图（经 `artwork` 构建或直出验证体积与比例）。                                                                                                                                                                                                        |
| [apps/miniapp/src/features/profile/campus-pass.ts](../src/features/profile/campus-pass.ts)                                                                                        | 更新 `TIER_META` 1–6 阶 `cardName` 与 `dark: false`、`hasWatermark: true`（全 6 阶统一清透浅色与魔方暗纹）。                                                                                                                                                                                           |
| [apps/miniapp/src/components/campus-pass-card/index.tsx](../src/components/campus-pass-card/index.tsx)                                                                            | ① 移除右侧 `.profile__crest-medal`；② 已认证态改用 `<Image className="profile__auth-badge" src={BADGE.verified} mode="aspectFit" />`；③ 取消 `useObsidianDefault` 强覆为 LV.5 的逻辑；④ 全 6 阶渲染背景 `.profile__pass-wm` 魔方暗纹。                                                                 |
| [apps/miniapp/src/components/campus-pass-card/index.scss](../src/components/campus-pass-card/index.scss)                                                                          | ① 按第四节「套系 A · 全系清透晴空琉璃」重写 `.profile__pass--lv1` ~ `.profile__pass--lv6`；② 移除 `.profile__pass--lv5::before` 双层内框、`.profile__crest-medal*` 与手绘 `.profile__auth-badge--lv*` / `.profile__auth-coin`；③ 外圆角收至 `32px`（单层框），`.profile__pass-wm` 透明度统一 `0.095`。 |
| [apps/miniapp/src/pages/profile/index.tsx](../src/pages/profile/index.tsx) & [apps/miniapp/src/pkg-growth/pages/cosmetics/index.tsx](../src/pkg-growth/pages/cosmetics/index.tsx) | 同步去掉 `useObsidianDefault` 强制黑金默认传参，使个人页与装扮馆预览一致展示套系 A 真实阶位卡面。                                                                                                                                                                                                      |

### 6.2 守门测试同步与验证顺序

- 同步更新断言：
  - [apps/miniapp/tests/campus-pass.test.ts](../tests/campus-pass.test.ts)（更新 6 阶 `cardName`、`dark: false`、`hasWatermark: true`）
  - [apps/miniapp/tests/v31-review-regressions.test.ts](../tests/v31-review-regressions.test.ts)（移除原对 `.profile__crest-medal` 的正向断言，改为断言不含 `.profile__crest-medal` 与双层内框）
  - [apps/miniapp/tests/verified-badge-consistency.test.ts](../tests/verified-badge-consistency.test.ts)（核对还原 `09f84c2a` 原图后的尺寸/体积/全端一致口径）
- 合并前必跑门禁：
  1. `bun test --isolate apps/miniapp/tests/campus-pass.test.ts apps/miniapp/tests/verified-badge-consistency.test.ts apps/miniapp/tests/v31-review-regressions.test.ts apps/miniapp/tests/glass-surfaces.test.ts apps/miniapp/tests/font-size-scale.test.ts`
  2. `bun run --filter '@fish/miniapp' typecheck`
  3. `bun run lint`
  4. `bun test --isolate`
  5. `bun run --filter '@fish/miniapp' build:weapp`（主包 `< 1984KB`）
  6. 按 [docs/miniapp-dev-workflow.md](../../../docs/miniapp-dev-workflow.md) 在微信开发者工具逐页演示并经 Owner 认可后合入。
