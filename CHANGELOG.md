# Changelog

## 0.10.1

### Patch Changes

- **迁移到 DSH `0.4.0-alpha.1`**：`engines.dsh` 更新为 `^0.4.0-alpha.1`；Cordis peer/dev
  对齐 `4.2.2-alpha.3`，Schemastery 对齐 `3.20.2-alpha.3`，客户端改用 React `19.3.1`
  与对应类型。修复 React 19 移除全局 `JSX` 命名空间后的客户端类型错误。
- **验证**：`npm run check` 全绿（333 项测试、类型检查、publint、打包检查）；在隔离
  `DSH_HOME` 中用 `0.4.0-alpha.1` CLI 完成 tarball 安装、配置行核对、有界启动、鉴权
  与 `state`/`providers` API 检查，并用真实 headless Chrome 验证侧栏入口、工作室面板
  渲染及控制台无错误。

## 0.10.0

### Minor Changes

- **版本堆叠改为微信式卡片堆叠**：前台卡与单图卡同宽同高、画面边到边；背后的旧版本改为
  卡外最多 3 张空白卡背，按剩余版本数递减，不再用画面裁条压住照片，也不再有卡外版本条。
- **抽卡式切换**：旧画面向左上抽走，新画面从第一张卡背的位置抬起落位；整张前台卡轻抬并加深投影，
  卡框、卡高与网格不回流。支持横滑、拖动、方向键与分页器箭头；尊重 `prefers-reduced-motion`。
- **展开 / 收起同位**：展开胶囊固定在画面右上，展开态首张卡的同一位置变为「收起」；组头只保留计数。
- **卡面信息分层 + 详情弹窗**：卡面只留提示词与「模型 · 实际像素」；点正文打开详情，承接、耗时、
  尝试次数、分辨率、比例、参考图、种子、记录 ID 与失败码全部进弹窗；图片仍打开大图查看器，
  操作按钮不触发详情；详情内提供复制提示词与「展开全部版本」。
- **验证**：`npm run check` 333 测试全绿；真实 DSH 面板实测单图/多版本卡 221.7×296.5、画面
  219.7×164.7/164.8、3 张卡边右缘 5.3/10.6/15.9px、画廊无横向滚动。


## 0.9.2

### Patch Changes

- **修复设置页无法滚动**：0.9.1 里「工作室页固定高度 + `overflow: hidden`」的规则同时套到了设置区块上，
  供应商一多，下方内容被裁掉且整个设置页滚不动。现在固定高度只属于工作室页；设置页按内容自然撑高，
  由 DSH 设置壳自己的滚动区域负责滚动。浏览器验收新增真实滚动断言（655px 视口 / 1029px 内容，
  滚到底能看到保存按钮）并附截图。

## 0.9.1

### Patch Changes

- **收起参数栏后不再留一条窄栏**：折叠时整列移除，画廊占满宽度；唯一的返回入口是画廊标题栏里的
  「展开参数栏」按钮，不再是原来那条带竖排标题的 44px 窄条。
- **画廊支持多选删除**：右上角删除按钮不再直接清空全部，而是进入选择模式——每张卡变成可勾选的
  选择卡（一组版本算一张卡，勾选即整组；先「展开」可只选其中一版），顶部操作条显示已选条数，
  支持全选 / 清空选择 / 删除选中，Esc 退出。选择模式下卡片不再响应查看、下载、继续编辑，
  避免一次批量操作顺带触发别的动作。
- **新增 RPC `deleteMany`**：一次请求删除多条记录，索引只写一次；单条 `delete` 与 `clear`
  行为不变，旧客户端不受影响。新增/更新了存储批量删除、看板多选删除、折叠布局的测试。

## 0.9.0

### Minor Changes

- **升级为通用多媒体工作室**：新增 `Provider`（供应商）→ `Driver`（协议适配）→ `Model`（模型）三层。
  Runtime 只发归一化请求，驱动独占各家的 URL、认证、字段、轮询与解析；首批内置 `agnes`、`ark`
  （火山方舟）、`dashscope`（阿里云百炼）、`openai`、`kling`（可灵）五个驱动。
- **DSH 设置页重做**：`设置 → 多媒体工作室` 里可以增删/停用供应商，配置驱动、baseUrl、超时、
  认证覆盖、静态请求头与驱动参数；每个供应商单独维护模型清单（尺寸/比例/模式/时长/参考图/
  额外请求字段 JSON）；可设图片/视频默认模型；支持本地测试与在线测试。保存仍然立即生效、不重启插件。
- **密钥模型**：供应商只存**凭据引用名**（如 `ARK_API_KEY`），密钥值写入 DSH 凭据服务，支持环境变量
  回退、轮换即时生效；设置页与工具只显示 `configured / source / masked`，配置文件与工具结果都不含密钥。
- **Agent 可通过对话配置**：新增 `media_provider_list` / `media_provider_save` /
  `media_provider_remove` / `media_provider_test` 四个工具，并注册运行时技能
  `media-provider-setup` 作为操作手册；生成的 `media_image` / `media_video` 使用
  `provider/model` 限定名。
- **兼容 0.8.x**：旧 `baseUrl/credentialRef/apiKeyEnv/models` 在 `providers` 为空时自动合成内置
  Agnes 供应商；旧记录按 `agnes` 展示与重试；`agnes_image` / `agnes_video` 保留为兼容别名；
  旧 `models/saveModels` RPC 继续可用。
- **工作室页**：模型下拉按供应商分组显示（`供应商 · 模型`），提交时带上 `provider`；视频
  `keyframe` 模式改用命名的首/尾帧字段，图生视频支持从已保存记录取参考图。
- 新增测试：供应商配置/目录解析/校验、设置端口、Agent 工具、安全辅助（脱敏、地址校验、状态映射）、
  四个新驱动的契约测试；总计 327 个测试。

## 0.8.0

### Minor Changes

- **模型目录做成可配置**：后端提供哪些图像/视频模型不再写死。新增独立的 DSH 设置页
  （**设置 → Agnes 工作室**），可以逐条增删模型、改模型 ID / 显示名 / 说明 / 分辨率 / 比例 /
  模式 / 时长 / 最多参考图 / 参考视频音频支持。保存**立即生效、不重启插件**：正在运行的生成不中断，
  面板下拉框与会话里的 `agnes_image` / `agnes_video` 工具一起换成新目录。列表为空或点「恢复内置」
  时回到插件自带的 5 个模型。
- **打开插件不再等上游网络**：首屏先用本地状态渲染，模型目录探测改为后台进行并合并结果，
  网络慢或 Agnes 不可用时不会再出现最长 30 秒的「初始化中」。首屏请求失败也补上了重试入口。
- **生成记录与媒体的读取加了内存缓存**：画廊里每张图/视频的请求不再重新读一遍并解析整个索引，
  也不再对每个媒体文件做多次 `stat`；轮询改为同一时间只有一个请求，避免旧响应覆盖新状态。
- **左侧参数栏可收起**：表单列可折叠成一条带标题的窄栏，给结果画廊让出整行宽度；
  折叠状态按浏览器记住。窄屏下折叠为顶部横向条。
- 面板会跟随 DSH 界面语言切换实时重绘；修掉了分段控件被读屏软件读成「画廊」的错误标签。

## 0.7.0

### Minor Changes

- 修复版本堆叠把画廊撑宽、导致出现横向滚动条并让整屏跟着左右滑动的问题：堆叠卡不再借用格子外侧的宽度，
  与普通卡同宽，露出边改为卡片内部的装饰元素，面板里没有任何容器再产生横向溢出。
  同时把切换动画做成发牌效果：新的一版从侧面带轻微旋转与缩放压到正面，被换下的一版向反方向缩回并淡出，
  卡片与图片区的包围盒仍分毫不动。

## 0.6.0

### Minor Changes

- 版本堆叠改成类似微信「发送后合并展示」的照片堆：最新版是正面那张，其余版本从**左右两侧**露出
  自己那张图的窄边（真实画面，不是装饰条），用**触控板左右滑**、**按住图片横向拖**或**方向键**
  一次翻一版；滑到头就停住，不会莫名其妙跳回另一端，竖向滚轮仍然滚动画廊。
- 翻版本仍是纯淡入淡出、卡片包围盒逐像素不变（滑动 / 拖拽 / 方向键 / 点数字四条路径都量过），
  拖动松手不会误开大图，图片也不再触发浏览器原生拖拽。
- 两侧留边从格子外侧借（负 margin + 等量 padding），堆叠卡与普通卡**同宽**，操作行不再被挤到第二行。
- 版本数字栏仍是精确控制：点某一版直接跳过去，操作行跟着指向那一版；从旧版翻回「1」就恢复跟随最新版。

## 0.5.1

### Patch Changes

- e958f2e: 优化版本堆叠的显示与交互：切换版本不再闪烁、抖动或改变卡片高度（各版本的图与正文常驻、共用同一
  网格单元、切换只是淡入淡出），露出的层改为显示其它版本自己的图片，新增版本数字栏可直接固定某一版，
  图片区加入上下翻看的手势提示与 ns-resize 光标，触屏设备以版本数字栏为准。

## 0.5.0

### Minor Changes

- 「继续编辑」的结果改为**版本堆叠**：同一条血缘的多张卡收成一张，最新版在最上面，后面几版从上方露出发边，
  鼠标在缩略图上上下移动即可翻看（纯预览，移出后回到最新版），点「展开」把整条线拆成独立卡片、点「收起」收回。
  
  失败记录的「重试」旁新增「持续重试」：Host 按 15s→30s→60s→120s→180s 退避自动重排，最多 5 次，期间卡片显示
  「第 2 / 5 次尝试」与「N 秒后自动重试」倒计时，关掉看板或刷新页面都不中断；只重试可能自愈的失败（队列满、
  限流、5xx、超时、下载中断），确定性失败一次就报出。最终只写一条记录并标出「共尝试 N 次」。

## 0.4.0

### Minor Changes

- 结果卡片支持「继续编辑」：生成成功的图片会作为下一张的参考图（Host 从已存字节内联为 data: URI），
  失败记录可一键带回提示词与参数调整后重跑；两种操作都生成新记录并保留原记录与血缘。

## 0.3.1

### Patch Changes

- 重试不再凭空多出一张任务卡片：点击失败记录的「重试」后，进度直接显示在**这张记录卡片自己**里（转圈、「正在重试，完成后会更新这条记录」、取消），跑完仍是同一条记录原地更新；不会再在旁边插入一张占位卡再等它合并，也不会重复出现在后台任务提示条里。看板重新加载后，正在跑的重试同样按这个形态渲染。

## 0.3.0

### Minor Changes

- 看板支持后台任务、修复离场后重试失效，并新增提示词优化。
  
  **任务在 Host 上跑，不再随看板卸载而丢失。** 之前「在跑」这个标记只是客户端组件里的状态：切出去
  任务确实还在跑（Host 侧的 fetch 没有断），但组件卸载后标记就没了，于是切回来看到的是一个空闲面板，
  只能干等或以为任务丢了。现在生成请求登记为一个 Host 持有的 job，立刻返回，工作与 HTTP 请求解耦；
  `state` 里多出 `running` 列表，看板在有任务时轮询它，回来就能接着看到进度条。实测：提交生图 → 切走
  → 切回，任务仍在跑并显示进度，跑完自动变成结果卡片。任务也提供「取消」，取消不留失败记录。
  
  **重试改为按记录 id 走 Host。** 之前重试依赖客户端内存里「上次提交的请求」，离开看板再回来（或刷新
  页面）这段内存就没了，于是点「重试」没有任何反应 —— 这正是反馈的缺陷。现在点击重试只把记录 id 交给
  Host，由 Host 用**该记录自己保存的原始请求**重新发起，因此离开、返回、整页刷新后都能重试。实测：生视频
  失败 → 整页刷新 → 点重试 → 真的发起任务，且卡片数不增加。顺带修掉两个同源问题：重试会**原地更新**那一条
  记录（之前每点一次就多一条相同失败记录），并且重试请求的是**这张卡片自己的**请求（之前会误用「最后
  提交的」请求，把别的生成重新跑一遍）。
  
  **提示词优化。** 提示词框新增「优化提示词」，调用 Agnes 文字模型 `agnes-3.0-flash` 把草稿写具体；
  生图与生视频给不同建议（构图/光比/镜头 vs 运动/运镜/节奏），保持用户原来的语言与主体。改写可「撤销」
  回到原文，继续手动编辑即视为接受。
  
  **错误说明更准确。** 视频 503 `video_queue_full` 现在明确说明是上游并发容量限制、不是请求有问题
  （实测该状态可连续持续数分钟）；新增 403 `insufficient_user_quota` 的独立映射 —— 之前它会落进
  401/403 分支被报成「API Key 无效」，而 Key 其实是好的，只是余额不足。
  
  **布局。** 参数区左对齐贴住内容区左边缘。之前 `.agnes` 在 flex 父容器里按内容收缩到 953px，又被
  `margin: 0 auto` 居中，在 1232px 宽的列里留下两边各 139.5px 的空档；现在撑满整列，左空隙与右空隙
  实测都是 22px（即 padding），画廊拿到剩余全部宽度。
  
  验证：159 项离线测试（新增 14 项：state 报告在跑任务、后台失败落成记录、取消不留记录、dispose
  中止全部任务、被取消的任务无论客户端抛什么错误都不落记录、优化提示词及其空输入拒绝、按 id 重试、
  重试原地替换、非法参数在注册 job 之前即同步拒绝）；
  31 项真实 headless Chrome 检查（新增提示词优化按钮就位、空闲时不出现假的「生成中」）；隔离 profile
  内 23 项打包验证（新增「提交后能在 state.running 里看到任务」）；另做了带真实 key 的端到端实测
  （后台任务跨离开/返回、以及跨整页刷新均存活，刷新后重试生效，优化提示词真实改写并可撤销）。新增测试都做过反向验证：
  把实现改回旧行为会让对应测试失败。

### Patch Changes

- 2444efa: 修复 UI 验证脚本的临时 profile 清理竞态：删除成功后立刻退出循环，而仍在退出的 DSH 进程随后会把
  session 缓存写回刚删掉的目录，于是在临时根目录留下 `home/storages/...`。之前的重试只在「删除失败」
  时生效，而第一次 `rm` 是成功的，所以重试从未触发 —— 实际在失败运行后发现了三个残留目录。
  
  现在判据从「删除是否成功」改为「目录是否保持消失」：删除后等待 400ms 再检查，连续两次确认不存在
  才算干净，最多 12 轮；若仍残留，报错会列出残留文件路径，而不是只报一句清理失败。
  外层驱动 `ui-check.mjs` 有同一处竞态，一并修掉。
  
  只影响开发用的验证脚本，不进发布包。

## 0.2.0

### Minor Changes

- 重做看板的视觉与交互，并补上结果浏览的缺失能力。
  
  **布局**：原来是一列从上往下的全宽表单 + 全宽画廊，每个输入框都被拉到 1200px 宽，提示词输入框
  成了一条扁条，而结果起始位置在首屏之外。现在改成左参数区、右画廊的双栏布局，两栏各自滚动，
  生成按钮固定在参数区底部 —— 之前视频页的表单比可视区高，生成按钮落在折叠线以下，面板最主要的
  操作要先滚动页面才能点到。
  
  **参数控件按选项数量选形态**：2–4 个互斥选项（分辨率、视频模式）用分段控件全部摊开；8 种比例、
  9 个时长用胶囊标签，比例标签自己画出对应的小方框，扫一眼比读「21:9」快。原来所有参数都是
  `<select>`，把所有备选藏在弹层里 —— 对一个「选项之间确实有区别」的分辨率选择来说正好是反的。
  
  **配色改用宿主设计令牌**：之前所有表面都是 `color-mix(currentColor N%)`，在浅色主题下卡片、
  输入框、标签会塌成同一片近白，深色主题下塌成同一片近黑，整块面板没有层次。现在读
  `--dsw-*`（`bg-layer-*`、`border-l*`、`label-*`、`radius-*`、`elevation-*`），沿用应用本身的
  表面、边框、圆角与投影，明暗两套主题都跟随宿主。
  
  **主按钮**：之前禁用态是渐变加 45% 不透明度，在白底上就是一块淡紫色板上写白字，读不出内容，
  看起来像坏了而不是不可用。现在禁用态是平铺的浅表面 + 可读标签，渐变只在可用时以全强度出现。
  
  **其他**：模型说明（`note`）现在显示在控件下方，解释了分辨率为什么会被收窄；提示词带字数计数和
  示例标签；生成中有骨架卡片占住结果位置；空状态有图标和说明；缩略图统一 4:3 裁切（否则参差的
  自然比例会让网格下方出现空洞），悬停时浮出「查看大图」；分类筛选改成 tablist 并真的过滤。
  
  **图片查看器**：顶栏加了标题与参数、缩放读数和成组的缩放控件，缩放上下限会禁用对应按钮；
  支持左右方向键在多张图之间连续翻看并逐图重置缩放，关闭后焦点回到触发它的控件。之前只有工具栏
  按钮和 Esc，翻看下一张必须先关掉再打开。
  
  验证：145 项离线测试（新增 8 项，其中查看器翻页、缩放重置、焦点归位为新增覆盖）；29 项真实
  headless Chrome 检查（新增双栏几何、控件形态、按钮可达性、筛选真实生效、明暗主题实测配色、
  翻页与方向键）。新增检查都做过反向验证：把实现改回旧行为会让对应检查失败。

## 0.1.1

### Patch Changes

- 2072a05: Fix "打开原图" doing nothing, and replace it with an in-panel image viewer.
  
  - **The defect**: the control was an `<a target="_blank">` to the stored media URL. The Desktop shell
    denies every popup the page requests and only forwards `https:` URLs to the OS browser, so clicking
    it had no effect at all; the URL is also session-authenticated, so an external tab would have
    answered 401. It rendered, focused, and did nothing.
  - **The fix**: the panel owns the zoom. Clicking "打开原图" or the thumbnail opens a lightbox that
    covers the window, with a zoom readout, zoom in/out/reset controls, a download link and a close
    button. Click the picture to toggle between fit and 2x centred on the click point, scroll to zoom
    between 1x and 8x, drag to pan while zoomed, and press Escape, click the backdrop or use the close
    button to dismiss. The viewer is keyed by record id, so a Host state refresh does not close it.
  - The overlay renders in the component tree with `position: fixed` rather than through a portal: the
    browser bundle's module envelope resolves only `react`, so importing `react-dom` would break
    loading.
  - Wheel zoom binds natively with `passive: false`; React's synthetic wheel listener is passive at the
    root, where `preventDefault()` is ignored and the panel behind the overlay would scroll.
  - Pointer input with unusable coordinates no longer starts a pan. jsdom has no `PointerEvent`, and an
    undefined origin previously wrote `translate(NaNpx, NaNpx)` and blanked the picture.
  - Verification: 8 new offline viewer tests drive the actual interaction (the previous suite could not
    catch this class of defect, because DOM presence passes on a control that does nothing), and the
    headless-Chrome check now asserts that the overlay spans the viewport with no containing-block trap
    and that zoom changes the measured layout, not just the label.

This file is maintained by Changesets. The generated project shell has not been released.
