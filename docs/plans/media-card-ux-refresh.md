# 多媒体工作室：卡片信息分层与版本卡片堆叠优化方案

> 状态：**已确认并实施**（2026-12-08；M1–M6 已完成，真实 DSH 面板已验证）
> 依据：便签「多媒体工作室插件优化及问题修复」4 条（`a0be5fee`）+ 用户补充的微信多图卡片堆叠截图
> 范围：只改 Client 的卡片与画廊交互（`src/client/`、`text.ts`、`locale/`）；不改 Host、存储、工具与供应商配置
> 本文保留设计依据与验收标准；实施记录见提交与 `docs/evidence`。

---

## 0. 结论摘要

| # | 便签问题 | 根因 | 方案 | 主要改动 |
|---|---|---|---|---|
| 1 | 多版本图片的方块大小与单图不一致 | 当前把相邻版本的**画面裁条压在照片上**（单侧 17px、双侧 34px），卡外还有 26px 版本条 | 前台卡与单图**同宽同高、画面边到边**；后面的版本只以**空白卡边**露在卡外右侧/下方，不压画面 | `view.tsx`、`styles.ts` |
| 2 | 方框显示与左右切换不对 | 扇面斜叠 + 数字条 + 淡入淡出，不是微信那种「一叠卡片」 | 微信式**卡片堆叠**：前台卡 + 背后最多 3 张错位卡边；切换是**抽卡式**抽出 / 落位 | `view.tsx`、`styles.ts` |
| 3 | 【展开】【收起】位置不理想 | 展开在卡外右下、收起在虚线组头，两个位置、两种样式 | 同一颗胶囊固定在画面右上：展开态同一位置变「收起」；组头只留计数 | `view.tsx`、`styles.ts` |
| 4 | 卡片系统信息太多 | 模型、尺寸、耗时、参数、承接全部铺在卡面 | 卡面只留「模型 · 实际像素」；点卡片正文打开详情弹窗，全部字段进弹窗 | `view.tsx`、`styles.ts`、`text.ts` |

设计稿：

- [现在 vs 方案](assets/card-compare.png)
- [完整卡片与展开态](assets/card-proposed.png)
- [真实 DSH 面板（暗色，3 张卡边）](assets/real-dark-stack.png)
- [抽卡动效三帧](assets/draw-motion.png)
- [详情弹窗（设计稿）](assets/details-dialog.png)
- [真实 DSH 详情弹窗（暗色）](assets/real-dark-details.png)

---

## 1. 现状与证据

### 1.1 当前结构

一条版本链（`chainsOf`）在画廊里渲染成一个 `VersionStack`：

- 卡外：`.agnes__stackBar`（版本数字 1…n + 展开）在卡片下方，`min-height: 24px`，与卡片之间还有 6px 的 `gap`。
- 卡内：`.agnes__stackStage` → `.agnes__card--stacked` → `.agnes__stackMedia`。
- 画面：`.agnes__stackDeck` 里叠着每个版本的 `<img>`，`dealTransform(distance)` 把它们按 ±7.5% 偏移、±2.4° 旋转、缩放做成“发牌”扇面。
- 画面左右：`.agnes__stackStrip` 用相邻版本的真实画面裁成 13px / 8px（含描边 15px / 10px）的窄条，**压在照片的外缘上**，`z-index: 3`；单侧两层叠起来压住 17px。
- 卡身：所有版本的 `CardBody` 共享一个 grid 单元格（`visibility` 切换），所以卡高 = 最高版本，切换不跳。
- 卡面信息：`CardBody` 渲染 prompt、模型、`cardFacts()`（承接、像素、耗时、尝试次数、全部 `params`）与 5 个操作。

测量示例（原型环境，卡宽 221px；实际面板里绝对值随栏宽变化，看差值）：

| 元素 | 单图卡 | 多版本卡 |
|---|---|---|
| 卡片宽 | 221 | 221 |
| 画面框 | 219 × 164.3（4:3） | 219 × 164.3（理论） |
| 实际可见画面 | 219 宽 | 最新版时 **202 宽**；中间版本 **185 宽**（两侧各压 17px） |
| 卡片高度 | 306 | 325.5（body 取最高版本） |
| 卡片外附加 | 0 | **26px 版本条 + 6px 间距** |

### 1.2 四项问题的根因

1. **方块尺寸不一致**：不是网格列宽，而是画面被相邻画片裁条覆盖（单侧 17px、双侧 34px），加上卡外版本条把这一格撑高 32px（26px 条 + 6px 间距）。用户看到的是“同一张卡，图片变窄了、下面多一行”。
2. **方框与切换不对**：扇面是“碎图”语言，不是微信截图里的“一叠卡片”；发牌动效是斜向位移 + 交叉淡入，视觉重量轻、方向感弱，读不出“抽出一张卡”的动作。
3. **展开/收起位置**：展开在卡外右下、和版本数字挤在一行；收起跑到组头的虚线栏，样式也不同。两个入口不在同一视线/同一位置。
4. **信息密度**：`cardFacts()` 把承接、像素、耗时、尝试次数和所有参数拼进卡面，窄卡里常换 3–4 行；真正每天要看的只有提示词、模型和尺寸。其余字段只在排障/追溯时需要，应该收进详情层。

---

## 2. 目标与非目标

### 2.1 目标

- 单图卡与多版本卡的**前台卡完全同宽同高**，画面边到边；多版本卡不再有卡外工具条，画面不再被任何相邻画片压窄。
- 多版本卡呈现为微信截图里的**卡片堆叠**：背后最多 3 张空白卡边错位露出（右侧/下方、略微旋转），一眼看出“还有更多版本”，但不遮挡前台画面。
- 切换是**抽卡式**：旧画面被抽走，新画面从牌堆位置抬起落位；卡框、卡高、网格不回流。
- `展开` / `收起` 是**同一颗胶囊、同一个位置**（画面右上）。
- 卡面默认只保留关键信息；点卡片正文（不是图片）打开**详情弹窗**，完整参数、耗时、承接、ID 都在弹窗里。
- 键盘、触控、触控板、屏幕阅读器与减少动效偏好都可用；**不产生横向滚动**。

### 2.2 非目标

- 不改大图查看器（lightbox）的缩放/平移/翻页行为。
- 不改多选删除、重试、继续编辑、Host 轮询与存储。
- 不改供应商/模型配置、工具 schema、manifest。
- 不做“多版本并排对比”“版本命名”“收藏”等新能力。

---

## 3. 方案总览

### 3.1 卡片 anatomy

```
        ┌──────────────────────────────┐
        │                              │╲   ← 第 1 张卡边（+4px/+4px）
        │   4:3 画面，边到边     [展开] │  ╲ ← 第 2 张卡边（+8px/+8px）
        │                              │   ╲← 第 3 张卡边（+12px/+12px）
        │          <当前版本>           │  │
        │          ‹ 1 / 4 ›           │  │
        ├──────────────────────────────┤  │
        │ 提示词（最多 2 行）            │  │  ← 点正文 = 打开详情
        │ 模型 · 1024×1024      详情 ›  │  │
        ├──────────────────────────────┤  │
        │ 查看大图   继续编辑      🗑     │  │  ← 操作行独立
        └──────────────────────────────┘  │
           └─────────────────────────────┘
```

- 点**图片**仍打开大图查看器（现有行为）。
- 点**正文**（提示词 + 元信息）打开详情弹窗。
- 点**操作行**执行原动作，不打开详情。
- 背后的卡边是**装饰**，`pointer-events: none`，不进 tab 序，不遮挡前台画面；前台卡与单图卡逐像素一致。

### 3.2 与现有代码的关系

- 保留：`chainsOf()`、`stepIndex()`、`pinnedId` 跟随最新版的规则、`prefers-reduced-motion`、`eager` 预加载面 ±1 版、body 共享 grid 单元格。
- 删除：`dealTransform()`、`STACK_SLIVERS`、`.agnes__stackStrip`、`.agnes__stackDeck` 的扇面、`.agnes__stackBar`、`stack.badge/hint` 相关 UI。
- 新增：`.agnes__stackWrap` / `.agnes__stackDeck` / `.agnes__stackEdge`、`CardDetailsDialog`、`stack.position`、`detail.*`、卡片 `meta` 单行。

---

## 4. 逐项设计

### 4.1 同尺寸前台卡 + 卡外卡边（问题 1）

**结构**

```tsx
<div className="agnes__stackWrap">             {/* 网格单元；overflow 可见 */}
  <div className="agnes__stackDeck" aria-hidden="true">
    {/* 固定 2 个 span，按剩余版本数控制显隐，保证过渡可动画 */}
    <span className="agnes__stackEdge" data-depth="2" />
    <span className="agnes__stackEdge" data-depth="1" />
  </div>
  <article className="agnes__card agnes__card--stack">
    <div className="agnes__stackMedia">        {/* aspect-ratio: 4/3, overflow: hidden */}
      <div className="agnes__stackShots"> ...每个版本一张，绝对定位... </div>
      <button className="agnes__stackExpand">展开</button>
      <div className="agnes__stackPager"> ... ‹ 1 / 3 › ... </div>
    </div>
    <CardBody ... />                            {/* 正文可点 → 详情 */}
  </article>
</div>
```

**前台卡规格**

- 画面：`aspect-ratio: 4 / 3`，宽度 100%，`overflow: hidden`，`border-radius: calc(var(--a-radius) - 2px)`；照片 `object-fit: cover`。
- 不再给画面加左右内边距、负外边距、overlay 条；框宽 = 卡宽 - 2px 边框，和单图卡逐像素一致。
- 视频：同一 4:3 框，`object-fit: contain` + 深色底（沿用 `.agnes__thumb--contain`）。
- 失败记录：同一 4:3 框，居中错误图标（沿用 `.agnes__thumbEmpty`），不改变卡片尺寸。
- 卡高：body 仍共享一个 grid 单元格（切换不跳）；prompt 固定 2 行截断、meta 固定 1 行截断、操作行固定。
- 结果：单图与多版本的画面、卡片外框逐像素一致。真实 DSH 面板实测（1440px 视口）：单图卡 221.7 × 296.5、画面 219.7 × 164.7；多版本前台卡同为 221.7 × 296.5、画面 219.7 × 164.8（差 0.1px）。
- 真实面板实测卡边：depth 1/2/3 右缘分别超出 5.3 / 10.6 / 15.9px；`.agnes__grid` 与 `.agnes__gallery` 的 `scrollWidth == clientWidth`（721/721、723/723，无横向溢出）。见 `assets/real-dark-stack.png`。

**卡边规格**

- 数量：最多 **3 张**。每张卡边错位 4px，3 张共 12px；再叠加最多 1.5° 旋转的角位移约 3.4px，合计约 15.4px，仍在 18px 栅格间距内。
- 形状：与前台卡同尺寸的空白圆角矩形（`inset: 0`），只露出右/下边缘；不是画面裁条，**不显示下一版内容**。
- 错位（d = 1, 2, 3）：

  ```css
  transform:
    translate(calc(var(--d) * 4px), calc(var(--d) * 4px))
    rotate(calc(var(--d) * .5deg));
  ```

- 颜色/描边：`background: color-mix(in srgb, var(--a-fg) 8%, var(--a-surface))`、`border: 1px solid var(--a-border-strong)`、`border-radius: var(--a-radius)`、轻投影；亮/暗主题都靠宿主 token。
- 层叠：`.agnes__stackDeck { z-index: 0 }`、前台卡 `z-index: 1`；`.agnes__stackDeck { pointer-events: none }`。
- 计数：剩余版本 = `members.length - 1 - index`；`min(3, 剩余)` 张可见。翻到最旧一版时卡边为 0，视觉上明确“到底了”。
- 布局：卡边是绝对定位，不参与网格尺寸；**不会把卡片撑宽或撑高**。为避免最右列/最后一行卡边造成滚动：
  - `.agnes__grid` 使用 `gap: 18px`，并增加 `padding-right: 20px`、`padding-bottom: 18px`（20 > 实测最深 15.9px 卡边）；
  - 验收时断言 `scrollWidth <= clientWidth + 1`。
- 与单图卡的关系：前台卡的宽、高、画面尺寸、圆角、边框完全一致；差异只有卡外约 12px 的装饰卡边（含旋转最深约 15.4px），且卡边落在 18px 的栅格间隙里。

### 4.2 微信式卡堆 + 抽卡式切换（问题 2）

**画框与 chrome**

- 画面边到边，只有一圈 1px 内描边（`box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--a-fg) 8%, transparent)`）保证亮图/白底也有边界。
- 不再有：扇面、斜叠、窄条、`第 1/6 版` 图标徽标、悬浮“左右滑动”提示条。
- 底部计数：`‹ 1 / 3 ›` 胶囊
  - 高 24px，圆角 999，背景 `rgba(10, 12, 18, .56)`，`backdrop-filter: blur(10px)`，白色 10.5px / 650，等宽数字。
  - 左右箭头各 22×22 的透明按钮，禁用时 28% 透明；悬停 16% 白底。
  - 只有 `members.length > 1` 时出现；单图卡完全无 chrome。
  - 为什么用胶囊而不是微信的裸文字：微信的 `2/3` 压在黑色查看器上；这里是压在照片上，薄黑胶囊才能保证任何画面都可读。
- 键鼠/触控：沿用现有的 wheel（横向 / shift+wheel）、pointer drag、方向键、点击箭头；两端夹紧不循环。

**抽卡动效**

三帧见 `assets/draw-motion.png`（3 版链示意：2 张卡边递减到 1 张；4 版链的首帧见 `assets/card-proposed.png`，3 张卡边）。

| 阶段 | 图层 | 变换 | 时长 / 曲线 |
|---|---|---|---|
| 起手 | 当前版 | identity；背后最多 3 张卡边 | — |
| 抽离 | 旧画面（z=3） | `translate3d(-12%, -9%, 0) rotate(-3.4deg) scale(.955)`，透明度 1→0 | 220ms `cubic-bezier(.42,0,.58,1)` |
| 进入 | 新画面（z=4） | 从 `translate3d(4px, 4px, 0) rotate(.5deg)`、透明度 .35 → identity | 330ms `cubic-bezier(.16,1,.3,1)` |
| 落位 | 新画面 | identity；最远一张卡边淡出，剩余卡边保持原位 | 200ms 过渡 |
| 卡片 | 整张前台卡 | `translateY(-2px)` + 投影加深，落位后还原（transform，不回流） | 330ms |

- 方向：点右箭头 / 向左滑 / 向左拖 = 切到更旧的版本（抽出）；点左箭头 / 向右滑 / 向右拖 = 切回更新的版本（放回）。
- “抽卡”的读法：旧画面整体离场，新画面从背后卡堆的位置抬起、放大、正过来；不是交叉淡入。
- 只动 `transform` / `opacity`；画框、卡高、网格不回流。
- 卡边过渡：固定 3 个卡边 DOM，按剩余数量设置 `opacity`；最远一张淡出，不卸载，避免跳变。
- 拖拽跟手：面前这张按 `dx * 0.32`（夹 ±26px）横移、旋转 `dx * 0.02`（夹 ±1.6°）、`scale(1.012)`、透明度最低 .55；松手超过 42px 判定切换，否则 160ms 弹回。
- 减少动效：`@media (prefers-reduced-motion: reduce)` 下改为 0ms 直接换图（计数、卡边、内容仍更新）。
- 动画期间不接受第二次切换（`busy`），动画结束清理状态；组件卸载清理定时器。

**状态机**

```
idle ──拖拽/滚轮/箭头──▶ dragging ──释放 < 42px──▶ idle
  │                          └──释放 ≥ 42px / 点击──▶ switching
  └──点击箭头 / 方向键────────────────────────────▶ switching
switching ──220/330ms 结束──▶ idle（pinnedId 落到目标版本）
```

- 目标索引用 `stepIndex` 夹紧；索引 0 时清除 `pinnedId`（继续跟随最新版），与现有规则一致。
- 计数用 `aria-live="polite"` 播报「第 2 / 3 版」；画面 `role="group"`，`aria-label="3 个版本，当前第 1 版"`。
- 隐藏版本 `aria-hidden="true"`；只让当前版本进入 tab 序与命中测试；卡边整体 `aria-hidden`。

### 4.3 展开 / 收起（问题 3）

**位置**

- 展开：画面右上角，胶囊「展开」（图标 + 文字），高 24，距上/右 8px，半透明黑底 + blur，悬停加深。
- 收起：展开态下**同一位置、同一颗胶囊**，文案变「收起」。
- 删除卡外版本条与组头虚线栏；组头只保留「3 个版本」+ 一条 hairline（无按钮）。

**交互**

- 点击展开：`expandedChains` 加入链根 id（沿用现有状态键）；画廊位置不变。
- 点击收起：移出集合；焦点回到第一张卡的「展开」胶囊。
- `aria-expanded` / `aria-controls`（指向组 id）；Enter/Space 可用。
- 展开态仍是每版一张普通卡，保留各自的操作；第一张卡的右上角是「收起」；展开态不再画卡边。
- 为什么不改成弹窗：在网格里展开能直接左右对比版本、保留滚动位置与画廊上下文；弹窗会切断“这是同一组结果”的空间关系。

**取舍**

- 卡外数字条被移除后，跳转到第 6 版需要先展开；但展开后每一版都是完整卡片，可直接操作。对 2–5 版的主流场景，箭头足够；对长链，展开更清楚。若后续觉得需要“直接跳版本”，再在计数上加快捷菜单（不在本次范围）。

### 4.4 卡片信息分层与详情弹窗（问题 4）

**默认卡面**

- prompt：最多 2 行（现有 clamp）。
- meta：单行 `模型 · 实际像素`（如 `agnes-image-2.5-flash · 1024×1024`）；没有 asset（失败/生成中）时只显示模型。
- 失败态：保留错误文案与“可重试”提示（排障必需），其余事实仍不进卡面。
- 移除：承接 id、耗时、尝试次数、`size/ratio/references/seed` 等 `params`、版本位置（折叠态由画框计数承担；展开态没有画框，改用 `versionLabel` 在 meta 里显示「第 x / n 版」）。
- 操作行保持：查看大图 / 下载 / 继续编辑 / 删除（失败态换成重试 / 持续重试）。操作行在正文按钮之外，避免嵌套交互元素。

**正文可点**

- 正文（prompt + meta）是一个 `<button className="agnes__cardBodyBtn">`，点击打开详情；悬停出现「详情 ›」。
- 图片仍是独立按钮（查看大图）；操作行按钮各自独立。
- 键盘：Tab 到正文按钮 → Enter/Space 打开；焦点环用 `--a-accent`。
- 文案补偿：正文变成按钮后不能选中复制，详情弹窗里提供完整 prompt 与「复制提示词」。

**详情弹窗**

见 `assets/details-dialog.png`（设计稿）与 `assets/real-dark-details.png`（真实面板）。

- 尺寸：560px；`max-height: min(720px, 100vh - 48px)`；圆角 16；居中；背景 `--a-surface`；遮罩 `rgba(12,14,20,.34)` + `blur(2px)`；进出 130/180ms。
- 结构：
  - 头部：`记录详情` + 关闭。
  - 预览行：118×88 缩略图（点击开大图）+ 完整 prompt + 版本位置（`版本 2 / 3 · 已固定`）。
  - 生成参数（两列定义列表）：模型、供应商、能力（图片/视频）、分辨率、比例、实际像素、时长（视频）、参考图数量、随机种子、尝试次数。
  - 记录信息：生成耗时、创建时间、记录 ID（可复制）、承接版本（可跳转）、上游任务 ID（有则显示）、失败码（失败时）。
  - 底部：查看大图 / 下载 / 继续编辑（有 asset 时）；删除（危险，右）；关闭。
  - 版本链 > 1：显示「展开全部版本」，点击展开链并关闭弹窗。
- 行为：Esc 关闭；点遮罩关闭；打开时焦点落在关闭按钮，关闭后回到触发正文；`role="dialog"`、`aria-modal="true"`；移动端（< 620px）改为底部抽屉，`max-height: 82vh`。
- 失败/重试中：错误全文、重试次数与下次尝试时间、重试/持续重试入口；没有 asset 时不显示下载/查看大图。
- 数据：全部来自现有 `Generation` 字段（`providerLabel`、`params`、`asset`、`durationMs`、`createdAt`、`derivedFrom`、`upstreamId`、`attempts`、`errorCode`），**不需要 Host 改动**。

---

## 5. 实现清单

| 文件 | 改动 |
|---|---|
| `src/client/view.tsx` | 重写 `VersionStack`（删除 `dealTransform` / `STACK_SLIVERS` / `strip` / 外条；新增 `.agnes__stackWrap` + 固定 2 个卡边 `span`、`switching` 状态、抽卡类名、pager、展开胶囊）；拆分 `CardBody` 为「紧凑正文按钮 + 操作行」，新增 `versionLabel`（展开态传「第 x / n 版」）；新增 `CardDetailsDialog`；`cardFacts` 拆成 `cardMeta` 与 `detailRows`；`StudioPage` 增加 `details` 状态与 `onDetails` 传递；删除 `stack.badge/hint` 的渲染 |
| `src/client/styles.ts` | 删除 `.agnes__stackStrip/Deck/Bar/Pills/ExpandedBar` 等；新增 `.agnes__stackWrap/Deck/Edge/Media/Shots/Shot/Expand/Pager`、抽卡 keyframes、详情弹窗、正文按钮、移动端抽屉、减少动效；`.agnes__grid` 改 `gap: 18px` 并增加 `padding-right: 20px; padding-bottom: 18px`（给 3 张卡边留位，防横向滚动） |
| `src/client/text.ts` | 新增 `stack.position`、`detail.*`、`card.details`；更新 `stack.hint` / `stack.expand` / `stack.collapse`；计数显示复用 `gallery.position`；保留旧键直到测试清理 |
| `locale/zh.json`、`locale/en.json` | **无需改**：这两个文件只有插件的 title/description 元数据；全部界面文案在 `text.ts` 的 zh/en 字典里（`dictionaries` 测试会校验两边键集一致） |
| `tests/view.spec.ts` | 更新堆叠测试（不再有 strip/bar/pills）；新增：前台画面与单图尺寸一致、卡边数量/不遮挡画面、正文打开详情、图片不打开详情、操作按钮不打开详情、Esc/遮罩关闭、焦点返回、抽卡类名/状态机、减少动效 |
| `scripts/ui-verify.mjs`、`docs/evidence/browser-ui-check.json` | 在真实 CDP harness 里加：单图 vs 多版本画面尺寸、无扇面/无外条、卡边数量、`scrollWidth` 无横向溢出、展开/收起位置、详情开关与焦点返回；刷新 evidence 截图 |
| `docs/DETAIL.md`、`docs/DETAIL.zh.md` | 更新界面说明与截图引用（实施阶段） |
| `package.json` | 建议抬 minor 到 `0.10.0`（发布流程只自动抬 patch，按 AGENTS 需要人工先抬 minor；若按 0.9.x 发也可以，由发布时决定） |

**关键实现约束**

- 继续用 `chainsOf` / `stepIndex` / `pinnedId`，避免版本链逻辑回归。
- 展开状态继续以 rootId 为键，Host 轮询重写记录对象时不丢状态。
- 卡边是绝对定位装饰，不能进入布局、命中测试或 tab 序。
- 动画只写 CSS class/keyframes，不在 JS 里逐帧改样式。
- 不使用 `dangerouslySetInnerHTML`；prompt/错误文案继续走 React 文本。
- 不新增 Host RPC、DOM 全局副作用或额外网络请求。

---

## 6. 文案（新增/调整）

| key | 中文 | 英文（草案） |
|---|---|---|
| `stack.expand` | 展开 | Expand |
| `stack.collapse` | 收起 | Collapse |
| `stack.versions` | `{count} 个版本` | `{count} versions` |
| `stack.version` | 第 {index} 版 | Version {index} |
| `stack.position` | 第 {index} / {total} 版 | Version {index} of {total} |
| `stack.hint` | 左右滑动切换版本 | Swipe sideways to switch versions |
| `card.details` | 查看详情 | View details |
| `detail.title` | 记录详情 | Record details |
| `detail.preview` | 预览 | Preview |
| `detail.params` | 生成参数 | Generation parameters |
| `detail.record` | 记录信息 | Record |
| `detail.model` | 模型 | Model |
| `detail.provider` | 供应商 | Provider |
| `detail.kind` | 能力 | Capability |
| `detail.size` | 分辨率 | Resolution |
| `detail.ratio` | 比例 | Aspect ratio |
| `detail.pixels` | 实际像素 | Pixel size |
| `detail.duration` | 时长 | Duration |
| `detail.references` | 参考图 | References |
| `detail.seed` | 随机种子 | Seed |
| `detail.attempts` | 尝试次数 | Attempts |
| `detail.took` | 生成耗时 | Elapsed |
| `detail.createdAt` | 创建时间 | Created |
| `detail.recordId` | 记录 ID | Record ID |
| `detail.derivedFrom` | 承接 | Derived from |
| `detail.upstreamId` | 上游任务 | Upstream task |
| `detail.errorCode` | 失败码 | Error code |
| `detail.copyPrompt` | 复制提示词 | Copy prompt |
| `detail.expandAll` | 展开全部版本 | Expand all versions |
| `detail.close` | 关闭 | Close |
| `detail.copied` | 已复制 | Copied |

> 旧的 `stack.badge`、`stack.hintShort` 不再使用；`stack.followNewest` / `stack.pinned` 若仍用于读屏播报可保留。

---

## 7. 已确认（2026-12-08）

- **卡边数量：3 张**。栅格间距 18px、每张错位 4px、旋转 0.5°/层；实测最深 15.9px，仍在间隙内。
- **卡边内容：空白卡背**（不显示下一版画面）。
- **抽卡动效：默认「上抽 / 落位」**（不做 3D 翻牌）。
- **卡面 meta：`模型 · 实际像素`**（不含耗时；耗时进详情）。
- **详情入口：整块正文可点**；详情内提供「复制提示词」。

## 8. 验收标准

| # | 场景 | 通过标准 |
|---|---|---|
| A1 | 同尺寸前台卡 | 单图卡与多版本卡的画面、卡片外框 `getBoundingClientRect()` 宽高差 ≤ 1px；多版本卡外无额外工具行 |
| A2 | 卡边只在卡外 | 卡边不覆盖画面；画面四边没有其它版本内容；卡边 `pointer-events: none`、`aria-hidden`；前台卡 `z-index` 高于卡边 |
| A3 | 无横向滚动 | 画廊 `scrollWidth <= clientWidth + 1`；最右列、最后一行卡边不被裁切或造成横滚 |
| A4 | 卡边数量 | 剩余版本 ≥3 时 3 张、=2 时 2 张、=1 时 1 张、=0 时 0 张；切到最旧一版视觉上“到底” |
| A5 | 切换 | 点击箭头/滑动/方向键切一版：旧画面抽离、新画面从牌堆落位；卡框不回流；动画 ≤ 350ms；连点不排队 |
| A6 | 两端 | 第 1 版左箭头禁用、最后一版右箭头禁用；不循环；第 1 版清除 pinned，新版本到达时自动回到面上 |
| A7 | 展开/收起 | 两颗胶囊在画面右上的位置差 ≤ 2px；展开后组头只有计数；收起后焦点回到展开胶囊；`aria-expanded` 正确 |
| A8 | 详情 | 点正文打开；点图片开大图、不开详情；点操作按钮不动详情；Esc/遮罩关闭；关闭后焦点回正文；所有字段可见 |
| A9 | 信息密度 | 默认卡面 meta 只有 1 行；承接/耗时/尝试/参数不再出现在卡面 |
| A10 | 无障碍/主题 | 画面 `role="group"` + 计数 `aria-live`；隐藏版本 `aria-hidden`；抽卡动画尊重 `prefers-reduced-motion`；亮/暗主题下卡边可见；620px 以下无溢出 |
| A11 | 回归 | `npm run check` 全绿；版本链、重试、继续编辑、多选删除、Host 轮询行为不变 |

**测试计划**

- 单元（`tests/view.spec.ts`）：`chainsOf` / `stepIndex` 保留；新增 `VersionStack` 切换状态、卡边数量、`CardDetails` 字段、焦点返回、reduced-motion 分支。
- 组件：渲染单图/多版本/失败/重试中；断言 DOM、可访问标签与卡边不计入布局。
- 视觉/集成：`node scripts/ui-check.mjs` + `scripts/ui-verify.mjs`（owned profile + CDP）断言真实 DOM 尺寸、无扇面/无外条、卡边数量、无横向滚动、展开/收起位置、详情开关与焦点；刷新 `docs/evidence` 截图。
- 手工：触控板横滑、触屏拖动、键盘、亮/暗、窄屏。

---

## 9. 风险与回滚

| 风险 | 影响 | 缓解 |
|---|---|---|
| 卡边超出卡片导致横向滚动 | 画廊出现横滚条 | 卡边 12px + 旋转、栅格间距 18px、网格右/下 padding 20/18px；实测最深 15.9px；验收 A3 断言 |
| 卡边压到相邻卡片 | 视觉脏、点击误触 | 最多 3 张、总错位 12px + 旋转角位移 ≤ 18px；`pointer-events: none`；实测最深 15.9px < 18px 栅格间距 |
| 去掉扇面后“还有多版”不明显 | 用户不知道可切换 | 卡边常驻 + 计数 + 展开胶囊；切到最旧一版卡边归零，形成“到底”语义 |
| 卡边在亮色主题下太淡 | 看不出堆叠 | 8% 前景混合 + `--a-border-strong` + 投影；亮/暗两套截图验收 |
| 正文变按钮后不能选词复制 | 影响复制 prompt | 详情里提供完整 prompt + 复制按钮 |
| 动画在低端机掉帧 | 视觉卡顿 | 只动 transform/opacity；`will-change` 限定在面/邻版；减少动效降级 |
| 旧测试断言 DOM 结构 | `npm run check` 失败 | 同步更新测试；保留 `chainsOf`/`stepIndex` 的纯函数测试 |

回滚：纯 Client 改动，回滚一次提交即可；无数据迁移、无配置变更。

---

## 10. 实施顺序

1. **M1 结构**：前台卡同尺寸、卡边、删除扇面/外条、pager、展开胶囊（先不做动效）。
2. **M2 动效**：抽卡 keyframes、卡边递进、拖拽跟手、状态机、减少动效。
3. **M3 详情**：正文按钮、详情弹窗、焦点管理、文案与 i18n。
4. **M4 测试**：更新/新增测试，`npm run check`。
5. **M5 证据**：跑 `scripts/ui-check.mjs` 刷新 `docs/evidence/screenshots` 与 `browser-ui-check.json`，更新 DETAIL 文档与 README 截图。
