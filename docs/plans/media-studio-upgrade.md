# 多媒体工作室升级方案（0.9.0）

> 状态：**范围已确认，待实施**（2026-12-07）
> 范围：把单供应商的 Agnes Studio 升级为通用多媒体工作室；图像/视频供应商与模型、Key、参数全部可在 DSH Settings 中配置，并且可以由 Agent 通过对话完成配置。
> 已确认：保留技术身份、发 0.9.0；首批驱动 = 内置 `agnes` + `ark` + `dashscope` + `openai` + `kling`；音频只预留数据结构（0.11 再接驱动）。
> 本文只写方案，不改代码。确认后按阶段实施。

---

## 0. 结论摘要

| 维度 | 结论 |
|---|---|
| 架构 | 在现有 Runtime 与 HTTP 之间插入 **Provider（供应商）+ Driver（协议适配器）+ Model（模型）** 三层。Runtime 只认识归一化请求，Driver 独占各家的 URL/认证/字段/轮询/解析。 |
| 配置 | DSH Settings 新增「多媒体工作室」页，管理 **供应商列表**（driver、baseUrl、超时、认证方式、高级参数）与每个供应商下的 **模型列表**（能力、尺寸、比例、时长、额外请求参数）。 |
| 密钥 | **密钥不进配置文件**。每个供应商只记录凭据引用名（如 `ARK_API_KEY`），值写入 DSH `credentials` 服务，支持环境变量回退、轮换即时生效、界面只显示「已配置/来源/掩码」。 |
| Agent 配置 | 新增 4 个工具：`media_provider_list` / `media_provider_save` / `media_provider_remove` / `media_provider_test`。再加一个运行时技能 `media-provider-setup`，让 Agent 知道该问什么、怎么写、怎么验证。 |
| 生成工具 | `agnes_image` / `agnes_video` 改为 `media_image` / `media_video`（模型用 `provider/model` 限定名），旧名保留一个版本作为别名。 |
| 兼容 | 旧配置自动合成为内置 `agnes` 供应商；旧生成记录、旧模型目录、旧工具别名全部继续可用；数据目录、行 id、凭据名不变。 |
| 版本 | 首个版本 **0.9.0**（minor）：纯增量配置 + 旧字段保留一版。重命名/清理旧字段留到 1.0.0。 |
| 工作量 | 0.9.0（含 `ark`/`dashscope`/`openai`/`kling` 四个首批驱动）约 **36 人日**；分 M0–M11 共 12 个里程碑。 |

---

## 1. 现状与差距

### 1.1 现在能做什么

- DSH 插件（Host + Client 两半），侧栏面板 + DSH Settings 独立配置栏。
- 单一上游：Agnes（`baseUrl` 固定语义），图像/视频两种能力。
- 模型目录已可配置（volatile 热更新、保存不重启、工具 enum 自动更新）。
- 生成任务 Host 侧后台运行、历史与媒体存储、Range 播放、重试、继续编辑。
- 工具：`agnes_image`、`agnes_video`。

### 1.2 面向「通用多媒体工作室」的结构性限制

| 位置 | 现状 | 问题 |
|---|---|---|
| `src/agnes.ts` | 硬编码 Agnes 的路径、字段名、响应结构、轮询和 `OPTIMIZE_MODEL='agnes-3.0-flash'` | 换任何一家供应商都要改核心代码 |
| `src/runtime.ts` | 依赖单个 `baseUrl` + 单个 `resolveKey` | 无法按供应商取 URL、取 Key、设超时 |
| `src/types.ts` | `ModelSpec` 没有供应商归属；`configured/keySource/baseUrl` 是单供应商假设 | 多供应商下 UI 无法解释「这个模型属于谁、用哪把 Key」 |
| `src/config.ts` | 只有 `baseUrl/credentialRef/apiKeyEnv/models` | 没有供应商、模型归属、默认模型、驱动参数 |
| Settings 页 | 只能编辑一个扁平模型列表 | 无法增删供应商、管理 Key、测试连接 |
| `src/transport.ts` | 只有 `models/saveModels` | 没有供应商读写、密钥写入、连接测试 |
| `src/tools.ts` | 工具名与品牌绑定；枚举只描述单目录 | 通用化后 Agent 不知道有哪些供应商可选 |
| `src/store.ts` | 媒体类型只覆盖 png/jpeg/webp/gif/mp4/webm | 音频、avif、mov 等需要扩展 |
| 客户端 | 图片/视频两个 tab，模型选择扁平 | 多供应商模型选择、来源徽标、默认模型缺位 |

### 1.3 本次必须同时守住的启动/运行基线（0.8.0 已达成）

- 打开插件不发起上游网络请求；首屏只等本地状态。
- 保存配置走 volatile，**不重启插件、不打断进行中的生成**。
- Host `apply` 不读大文件、不做同步网络/磁盘扫描。
- 工具注册可热替换，schema 与当前目录一致。

> 本次新增的供应商解析、驱动注册都必须保持同样的约束：**无网络、纯内存、可缓存**。

---

## 2. 目标、非目标、验收标准

### 2.1 目标

1. 任意 OpenAI 兼容或主流图像/视频 API，都能以「供应商 + 模型」的形式接入，不改插件核心代码（首批内置驱动 + 后续通用 HTTP 驱动）。
2. DSH Settings 有且只有一个配置入口，能完成：新增/编辑/停用/删除供应商、填 Key、测试连接、增删模型、设默认模型。
3. Agent 可以通过对话完成同样的配置（列清单 → 写入 → 测试 → 报告），且 Key 不以明文回显。
4. 旧用户升级零操作；旧配置、旧记录、旧工具调用继续工作。
5. 生成结果记录供应商/驱动/模型，历史可追溯、可重试。
6. 启动与首屏无明显回归（有预算测试）。

### 2.2 非目标（本版不做）

- 不做工作流编排、画布、批量队列、多模型对比。
- 不做计费/账单/价格抓取（只记录用量字段，留给以后）。
- 不做模型训练、微调、LoRA 管理。
- 不做代理池、账号池、自动重试换 Key。
- 不把音频/音乐做成完整能力（数据模型和存储预留，见 12.3）。

### 2.3 验收标准（可执行）

| # | 场景 | 通过标准 |
|---|---|---|
| A1 | 老用户升级 0.8.0 → 0.9.0 | 不改配置，旧模型目录仍可用，旧历史仍能打开/重试；`agnes_image` 仍可调用 |
| A2 | 设置页新增供应商 | 选驱动 → 填 baseUrl/Key/模型 → 保存即时生效，无需重启；未填 Key 时明确显示「未配置」且不触发请求 |
| A3 | 对话配置 | 对 Agent 说「接入火山方舟，Key 用环境变量 ARK_API_KEY，图片模型 seedream-4.0，视频模型 seedance-1.0-pro」→ 工具调用后设置页出现该供应商，`media_image` 可用它出图 |
| A4 | 密钥安全 | 配置文件、RPC 响应、工具结果、日志里均不出现完整 Key；只出现 `configured/masked/source` |
| A5 | 失败可诊断 | Key 错/额度空/参数不支持/队列满/超时分别映射到稳定错误码，文案给出下一步动作 |
| A6 | 连接测试 | `testProvider` 能区分「配置不完整」「Key 缺失」「认证失败」「网络不可达」「能力可用」 |
| A7 | 性能 | `apply` 无网络；工作室页首屏不等待供应商探测；设置页打开 1 次 RPC；工具 schema 体积有预算测试 |
| A8 | 回归 | `npm run check` 全绿；旧测试全部保留并通过 |

---

## 3. 总体架构

### 3.1 分层

```mermaid
flowchart TD
  subgraph Client
    P[工作室页<br/>图片 / 视频 / 音频]
    S[DSH Settings 页<br/>供应商 · 模型 · 密钥]
  end
  P -->|POST /api/agnes-studio| RPC[传输层 zod + 分发]
  S -->|同一 RPC| RPC
  RPC --> PS[ProviderSettingsPort<br/>读写配置 + 写凭据]
  RPC --> RT[StudioRuntime<br/>任务/历史/重试/存储]
  PS --> CFG[(DSH settings<br/>providers 数组)]
  PS --> CRED[(DSH credentials<br/>每个 provider 的 Key 引用)]
  RT --> RES[ProviderResolver<br/>配置 → 有效供应商/模型]
  RES --> CFG
  RT --> REG[DriverRegistry]
  REG --> D1[agnes]
  REG --> D2[ark]
  REG --> D3[dashscope]
  REG --> D4[openai]
  REG --> D5[kling]
  RT --> ST[(媒体与索引存储)]
  T[模型工具 media_* / media_provider_*] --> RT
  T --> PS
  SK[运行时技能 media-provider-setup] -.指导.-> T
```

### 3.2 关键对象

| 对象 | 归属 | 职责 |
|---|---|---|
| `ProviderConfig` | DSH 配置（volatile） | 用户写的一条供应商：driver、baseUrl、凭据引用名、认证覆盖、超时、高级参数、模型列表 |
| `ResolvedProvider` | Host 运行时 | 合并驱动默认值后的有效供应商（含 `apiKeyEnv` 派生值、解析后的 params） |
| `ProviderModel` / `SystemModel` | 配置 → 运行时 | 模型声明；`SystemModel` 带 `providerId` 与 `key = providerId/modelId` |
| `MediaDriver` | 代码（内置） | 协议适配：认证、提交、轮询、解析、下载提示、可选的模型发现/探测/提示词优化 |
| `ProviderSettingsPort` | Host | 配置读取/校验/持久化、默认模型、凭据读写、连接测试；UI 与 Agent 共用 |
| `StudioRuntime` | Host | 选择供应商、解析 Key、执行任务、存历史、重试、取消、状态 |

### 3.3 一条请求的路径

1. 客户端/工具提交 `{ kind, modelKey, prompt, size, ratio, seconds, seed, references }`。
2. Runtime 用 `ProviderResolver` 把 `modelKey` 解析成 `SystemModel` + `ResolvedProvider`。
3. 校验：模型能力、尺寸/比例/时长、引用数量、Key 是否存在。
4. 解析 Key：按供应商的凭据引用逐个 `credentials.resolve`（**每次操作都解析**，轮换即时生效）。
5. Driver 构造请求 → 提交 →（视频/异步）轮询 → 返回结果 URL 或字节。
6. Runtime 下载/落盘、写索引、推送状态；记录 `provider/driver/model`。

---

## 4. 配置模型（DSH Settings）

### 4.1 配置项（Schemastery 草案）

```ts
// src/config.ts（示意）
const ProviderModelSchema = Schema.object({
  id: Schema.string().required(),             // 上游模型 id，原样发送
  // 0.9 先只开放 image/video，音频在 0.11 扩展（见 §12.3）
  kind: Schema.union([Schema.const('image'), Schema.const('video')]).default('image'),
  label: Schema.string().default(''),
  note: Schema.string().default(''),
  sizes: Schema.array(Schema.string()).default([]),    // 归一化档位或 WxH；空 = 驱动默认
  ratios: Schema.array(Schema.string()).default([]),
  modes: Schema.array(Schema.string()).default([]),    // text / image / keyframe / reference
  seconds: Schema.array(Schema.number()).default([]),
  maxImages: Schema.number().min(0).max(12).step(1).default(8),
  supportsVideoReference: Schema.boolean().default(false),
  supportsAudioReference: Schema.boolean().default(false),
  extra: Schema.string().default(''),          // JSON 文本：静态附加字段（quality/watermark/negative_prompt…）
})

const ProviderSchema = Schema.object({
  id: Schema.string().required(),              // ^[a-z][a-z0-9-]{1,31}$，全局唯一
  label: Schema.string().default(''),
  driver: Schema.string().default('agnes'),    // 驱动 id，见 §5.2
  baseUrl: Schema.string().default(''),        // 空 = 驱动默认
  enabled: Schema.boolean().default(true),
  apiKeyEnv: Schema.string().default(''),      // 凭据引用名；空 = 按 id 派生
  secretKeyEnv: Schema.string().default(''),   // JWT 类驱动的第二把密钥
  authType: Schema.union([Schema.const('auto'), Schema.const('bearer'), Schema.const('header'),
                          Schema.const('query'), Schema.const('jwt-hmac'), Schema.const('none')]).default('auto'),
  headerName: Schema.string().default('Authorization'),
  headerPrefix: Schema.string().default(''),  // header 认证的前缀（如 fal 的 "Key "）
  queryParam: Schema.string().default('key'),
  allowPrivate: Schema.boolean().default(false), // 允许 http/私网 baseUrl（本地 ComfyUI 等），默认只允许 https 公网
  headers: Schema.string().default(''),        // JSON 文本：非机密静态请求头（如 X-Runway-Version）
  params: Schema.string().default(''),         // JSON 文本：驱动专属参数（region/version/deployment…）
  timeoutMs: Schema.number().min(0).max(3_600_000).step(1000).default(0), // 0 = 驱动默认
  models: Schema.array(ProviderModelSchema).max(30).default([]),
})

export const Config = Schema.object({
  // ── 新增，全部 volatile：保存即生效、不重启 ──
  providers: Schema.array(ProviderSchema).max(12).default([]).volatile(),
  defaultImageModel: Schema.string().default('').volatile(),   // systemModelKey
  defaultVideoModel: Schema.string().default('').volatile(),
  // ── 旧字段：保留一版，作为内置 agnes 供应商的来源 ──
  baseUrl: ..., credentialRef: ..., apiKeyEnv: ..., models: ....volatile(),
  // 其余不变（dataDir / enableTools / 超时 / 重试 / historyLimit）
})
```

约束：

- 供应商 ≤ 12；每个 ≤ 30 个模型；全目录 ≤ 120 个模型。
- **实现前先验证两个 Schemastery 行为**：① 标量字段（`defaultImageModel`/`defaultVideoModel`）能否 `.volatile()`；② 一次 `settings.update` 同时写多个 volatile 字段。任一不成立则降级：默认模型改为供应商条目内的 `defaultFor: ['image'|'video']`（仍在 volatile 数组里），保存时一次只写一个 volatile 字段。
- `id` 全局唯一、不可在 UI 中直接改（改 id = 新建 + 删除；Agent 工具支持 `replaceId`）。
- `apiKeyEnv` 必须是 POSIX 标识符 `[A-Za-z_][A-Za-z0-9_]*`；空则派生：
  `AGNES_STUDIO_<ID大写_连字符转下划线>_API_KEY`（稳定、可预测、可写进 CI）。
- `secretKeyEnv` 只对 `jwt-hmac` 等双密钥驱动有意义。
- `params/headers/extra` 用 **JSON 文本**存储：避免 Schemastery 对任意对象的差异，也让设置页与 YAML 手写都简单；写入前用 zod 校验并给出字段级错误。

### 4.2 YAML 示例

```yaml
- name: '@skillre/dsh-plugin-agnes-studio'
  config:
    enableTools: true
    providers:
      - id: agnes
        label: Agnes AI
        driver: agnes
        baseUrl: https://apihub.agnes-ai.com/v1
        apiKeyEnv: AGNES_API_KEY
        models:
          - id: agnes-image-2.5-flash
            kind: image
            sizes: [1K, 2K, 4K]
            ratios: ['1:1', '16:9', '9:16']
          - id: agnes-video-2.5
            kind: video
            sizes: [720P, 1080P]
            ratios: ['16:9', '9:16']
            modes: [text, keyframe, reference]
            seconds: [4, 5, 8, 10]
      - id: ark
        label: 火山方舟
        driver: ark
        apiKeyEnv: ARK_API_KEY
        models:
          - id: doubao-seedream-4-0-250828
            kind: image
            sizes: [1K, 2K, 4K]
            ratios: ['1:1', '4:3', '16:9', '9:16']
            extra: '{"watermark": false}'
          - id: doubao-seedance-1-0-pro-250528
            kind: video
            sizes: [480p, 720p, 1080p]
            ratios: ['16:9', '9:16', '1:1']
            modes: [text, image, keyframe]
            seconds: [5, 10]
      - id: kling
        label: 可灵
        driver: kling
        apiKeyEnv: KLING_ACCESS_KEY
        secretKeyEnv: KLING_SECRET_KEY
        timeoutMs: 900000
        models:
          - id: kling-v2-1
            kind: video
            sizes: [1k, 2k]
            ratios: ['16:9', '9:16', '1:1']
            modes: [text, image]
            seconds: [5, 10]
    defaultImageModel: ark/doubao-seedream-4-0-250828
    defaultVideoModel: ark/doubao-seedance-1-0-pro-250528
```

### 4.3 字段说明与语义

| 字段 | 语义 / 规则 | 谁使用 |
|---|---|---|
| `driver` | 协议族。决定默认 baseUrl、认证、请求/轮询/解析 | Runtime 选择驱动 |
| `baseUrl` | 覆盖驱动默认；末尾斜杠规范化；校验协议与主机 | 驱动 |
| `authType` | 默认 `auto` 取驱动默认；`jwt-hmac` 需要两把密钥 | 认证器 |
| `apiKeyEnv` | 凭据引用名，不是密钥；空则派生 | 凭据解析 |
| `allowPrivate` | 是否允许 `http://` 与私网 baseUrl；默认 false（只允许 https 公网）。本地推理服务显式打开 | 传输安全 |
| `headerPrefix` | header 认证的前缀（默认空；fal 用 `"Key "`） | 认证器 |
| `params` | 驱动专属：区域、API 版本、部署名、Endpoint ID 等 | 驱动 |
| `models[].sizes/ratios/...` | 一个模型真正接受的取值；UI 与工具据此生成 enum，Host 据此拒绝非法组合 | 校验 + UI + 工具 |
| `models[].extra` | 每次请求固定附加的 JSON 字段（如 `quality`、`watermark`、`negative_prompt`） | 驱动合并进 body |
| `defaultImageModel` | `provider/model` 限定名；空 = 第一个启用的同类模型 | UI 默认值 |

> 为什么 `sizes` 用自由字符串：各家的「尺寸」根本不是一回事（Agnes 是 `1K/2K` 档位，DashScope 是 `1280*1280`，Kling 是 `1k/2k` + `aspect_ratio`，OpenAI 是 `1024x1536`）。归一化只保证「UI 有一个选择控件」，具体映射由驱动完成。

### 4.4 密钥模型（关键设计）

**结论：配置只存「引用名」，密钥值存进 DSH `credentials` 服务，走引用空间（CredentialRef）。**

- DSH 已核实能力（本机 `cordis_inspect`）：
  - `ctx.credentials.resolve(ref)` → `{ value, source }`；**每次操作解析**，轮换即时生效。
  - `ctx.credentials.describe(ref)` → `{ configured, source?, writable, masked? }`，**永不返回值**。
  - `ctx.credentials.set(ref, value)` / `unset(ref)`；空值拒绝，用 `unset`。
  - 引用名是环境变量形状（POSIX 标识符），解析顺序含「托管存储 → 进程环境 → `.env`」。
- 为什么不用 `credentialKey` 记录：记录是「插件为某 id 持有什么」的单值空间，且只有 Host 侧 `modifyRecord` 写；本场景需要**每个供应商 1–2 把独立密钥**、需要环境变量回退、需要与 DSH 其他适配器一致的「已配置/来源」展示。引用空间完全覆盖，且配置天然可分享（`cordis.patch.yml` 不含秘密）。
- 每个供应商的 `apiKeyEnv` / `secretKeyEnv` 两个引用，分别对应 `apiKey` / `secretKey` 角色。
- 密钥写入路径（两条，同一 Host 实现）：
  - 设置页 → RPC `setProviderKey` → Host `credentials.set/unset`；
  - Agent 工具 `media_provider_save` 的 `apiKey` 参数 → 同一路径。
- 读取/展示：`providers` RPC 对每个角色返回 `CredentialStatus`（`configured/source/writable/masked`），**绝不返回 value**；`state` 不批量读密钥状态，避免每次状态轮询都打凭据库。
- 轮换：不需要改配置；`resolve` 每次请求都读，下一张图就用新 Key。
- 环境变量优先建议：文档与工具描述都引导「把 Key 放到环境变量、告诉 Agent 变量名」，这样 Key 不经过对话记录。

**安全兜底：**

1. 所有上游错误体、日志、工具结果在输出前做 `redact(text, secrets)`，替换完整值及 `Bearer <value>`。
2. 工具不接受、不返回、不回显完整 Key；`apiKey` 只在入参里出现一次，结果只报告「已写入/已存在」。
3. 文档明确：在对话里直接贴 Key 会进入会话记录；优先 env。
4. 配置校验时不允许把看起来像密钥的值写进 `baseUrl/params/headers`（启发式告警，不阻断）。

### 4.5 旧配置迁移（读时合成，写时归并）

优先级：`providers` 非空 → 用它；否则用旧字段合成一个 `agnes` 供应商。

```
合成规则（readProviders）：
  id = 'agnes'，label = 'Agnes AI'，driver = 'agnes'
  baseUrl = legacy.baseUrl
  apiKeyEnv = legacy.credentialRef || legacy.apiKeyEnv || 'AGNES_API_KEY'
  models = legacy.models.length ? legacy.models : BUILTIN_MODELS
```

- 第一次从新设置页保存时：写 `providers`，同时把旧 `models` 写空（`[]`），避免两套目录并存；`baseUrl/credentialRef/apiKeyEnv` 保留不动（回滚时仍可用）。
- 旧目录非空时，合成供应商的模型就是用户自定义目录，语义不变。
- `modelsCustom` 的判定改为「providers 非空 或 legacy.models 非空」。
- 旧记录：`Generation.provider` 缺省视为 `agnes`；展示用保存时的 `providerLabel` 快照，供应商后来被删也能正确显示。

### 4.6 热更新路径

- `providers` / `defaultImageModel` / `defaultVideoModel` 都是 volatile：保存由 DSH 提交到运行中的引用，**不 remount**。
- 监听 `loader/volatile-update`：`paths[0] ∈ {providers, defaultImageModel, defaultVideoModel}` 时刷新 resolver 缓存、重注册生成工具（enum 变化）。
- 密钥变更不触发 volatile：不需要重注册，下一次 `resolve` 自然读到。
- 保存冲突：带 `revision` 写入；冲突时返回可读错误（沿用现有 `storage-failed` 模式）。

---

## 5. 驱动层（核心新增）

### 5.1 Driver 接口

```ts
export interface DriverContext {
  readonly provider: ResolvedProvider
  readonly fetcher: FetchLike
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  readonly signal: AbortSignal
  readonly secrets: Readonly<Record<'apiKey' | 'secretKey', string>>
  readonly options: Readonly<Record<string, unknown>>   // provider.params（已解析）
  readonly log: (event: string, fields?: Record<string, unknown>) => void
  readonly progress: (phase: 'submit' | 'poll' | 'download', value?: number) => void
}

export interface NormalizedRequest {
  readonly kind: MediaKind
  readonly model: SystemModel
  readonly prompt: string
  readonly size?: string
  readonly ratio?: string
  readonly seconds?: number
  readonly seed?: number
  readonly references: readonly ResolvedReference[]   // { kind, url?, bytes?, mediaType }
  readonly firstFrame?: string
  readonly lastFrame?: string
  readonly extra: Readonly<Record<string, unknown>>   // 模型 extra + 单次 options
}

export interface DriverResult {
  readonly artifacts: readonly ({ url: string } | { bytes: Uint8Array; mediaType?: string })[]
  readonly upstreamId?: string
  readonly usage?: Record<string, unknown>
}

export interface MediaDriver {
  readonly id: string
  readonly label: string
  readonly kinds: readonly MediaKind[]
  readonly auth: DriverAuthSpec            // 支持的认证方式、默认方式、需要的密钥角色
  readonly defaultBaseUrl: string
  readonly defaultTimeoutMs: number
  readonly defaultModels?: readonly ProviderModelConfig[]   // 新增供应商向导预填
  validate?(provider: ResolvedProvider, model: SystemModel): string[]
  generate(ctx: DriverContext, request: NormalizedRequest): Promise<DriverResult>
  optimizePrompt?(ctx: DriverContext, prompt: string, kind: MediaKind): Promise<string>
  listModels?(ctx: DriverContext): Promise<readonly string[]>
  probe?(ctx: DriverContext): Promise<{ ok: boolean; message: string }>
}
```

设计原则：

- **驱动拥有 HTTP**，Runtime 不拼 URL/字段；Runtime 只管任务、存储、重试、取消、状态。
- 视频轮询统一走 `src/providers/poll.ts` 的 `pollTask()`：提交 → 间隔（可退避）→ 终态 → 结果；超时、取消、`retryable` 分类由驱动声明。
- 结果统一交给 Runtime 下载（`downloadArtifact`）：大小上限、超时、`content-type` 嗅探、拒绝 HTML、错误脱敏。
- 密钥只通过 `ctx.secrets` 进入驱动，驱动不得把它写进 URL（query 认证除外）或日志。

### 5.2 注册表与首批驱动

注册表按 `driver` id 懒查；内置驱动全部静态导入（体积可控），后续可改动态 import。

| driver | 能力 | 默认 baseUrl | 认证 | 异步 | 关键差异（归一化参数 → 上游字段） | 状态 |
|---|---|---|---|---|---|---|
| `agnes` | image + video | `https://apihub.agnes-ai.com/v1` | Bearer | 视频轮询 | `size` 档位、`ratio`、`mode`、`first_frame/last_frame`、`seconds` | 已有，迁入 |
| `ark` | image + video | `https://ark.cn-beijing.volces.com/api/v3` | Bearer | 视频任务 | `size: 1K/2K/4K 或 WxH`；视频 `content[]` + `role`；`resolution/duration/ratio` | 新 |
| `dashscope` | image + video | `https://dashscope.aliyuncs.com/api/v1` | Bearer + `X-DashScope-Async` | 任务 | 图像 `W*H`、`n` 默认 4；视频 `resolution/ratio/duration`；`output.task_status` | 新 |
| `openai` | image + video | `https://api.openai.com/v1` | Bearer | 视频任务 | 图像 `size: WxH`、`quality`、base64 返回；视频 `seconds/size` `string` | 新 |
| `kling` | image + video | `https://api.klingai.com` | **JWT HS256（AK+SK）** | 任务 | `model_name`、`aspect_ratio`、`duration:"5"/"10"`、`resolution:1k/2k` | 新 |
| `gemini` | image + video | `https://generativelanguage.googleapis.com/v1beta` | header `x-goog-api-key` | LRO | `generationConfig.imageConfig`；Veo `instances/parameters` | 二期 |
| `siliconflow` | image + video | `https://api.siliconflow.cn/v1` | Bearer | 任务 | `image_size`、`batch_size`、`seed` | 二期 |
| `fal` / `replicate` | 任意 | 各自 | `Key` / Bearer | 队列/预测 | 模型自有 input schema，需要 per-model 映射 | 二期/三期 |
| `http-json` | 任意 | 用户填 | 可配置 | 可配置 | 通用 JSON DSL（§5.7） | 二期/三期 |

> 驱动 API 细节来自 2026-12 的官方文档/机器可读规格调研（见附录 A），**实现时逐项二次核验**；标记 UNVERIFIED 的条目不得直接写死。

### 5.3 认证

```ts
type AuthKind = 'bearer' | 'header' | 'query' | 'jwt-hmac' | 'none'

interface DriverAuthSpec {
  readonly defaultKind: AuthKind
  readonly supported: readonly AuthKind[]
  readonly defaultHeader?: string          // header 认证的默认头名
  readonly queryParam?: string             // query 认证的默认参数名
  readonly secretRoles: readonly ('apiKey' | 'secretKey')[]
}
```

- `bearer`：`Authorization: Bearer <apiKey>`。
- `header`：`<headerName>: <headerPrefix><apiKey>`（如 `x-goog-api-key` 无前缀、`x-key` 无前缀、fal 的 `Authorization: Key <key>` 用 `headerPrefix: "Key "`）。
- `query`：`?<queryParam>=<apiKey>`（仅 HTTPS；日志与错误里必须抹掉该参数）。
- `jwt-hmac`：Kling 式自签：`header={alg:HS256,typ:JWT}`，`payload={iss:<apiKey>,exp:now+1800,nbf:now-5}`，HMAC-SHA256(`secretKey`)；**每次调用/每次轮询前重新签**，时钟偏差容忍 ±5s。
- `none`：本地/无鉴权端点。

认证覆盖只在必要时配置（例如同一驱动接自建网关）；默认 `auto` 用驱动推荐值。

### 5.4 参数归一化

工作室 UI 永远只暴露一组「核心参数」：`prompt`、`model`、`size`、`ratio`、`seconds`、`seed`、引用图/首尾帧。驱动负责映射到自家字段：

| 归一化 | agnes | ark | dashscope | openai | kling |
|---|---|---|---|---|---|
| prompt | `prompt` | `content[text]` | `input.messages[].content[text]` / `input.prompt` | `prompt` | `prompt` |
| size | `size` | `size` | `parameters.size`（`W*H`） | `size`（`WxH`） | `resolution`（`1k/2k`） |
| ratio | `ratio` | 视频 `ratio`；图像走 size | 图像走 size；视频 `parameters.ratio` | 无（由 size 决定） | `aspect_ratio` |
| seconds | `seconds` | `duration` | `parameters.duration` | `seconds`（字符串） | `duration`（字符串） |
| seed | `seed` | `seed` | `parameters.seed` | 无 | 无 |
| negative | 无 | 折叠进 prompt | `negative_prompt` | 无 | `negative_prompt` |
| 参考图 | `references[]` | `image`/`content[]` | `img_url`/`messages` | `input_reference`（上传/URL） | `image` |
| 帧控制 | `first_frame/last_frame` | `role:first_frame/last_frame` | 首尾帧参数 | `input_reference` | `image` |

- 模型级 `extra` 在驱动映射之后合并（驱动字段优先，`extra` 只补驱动未覆盖的键），用于 `quality`、`watermark`、`negative_prompt`、`guidance_scale`、`fps` 等「其他参数」。
- 单次请求的额外参数：生成工具增加可选 `options` 对象（`additionalProperties: true`），Host 用模型声明的白名单（`extra` 的键 + 驱动通用键）过滤；不在白名单的键返回 `unsupported-parameter`。
- 校验顺序：模型能力 → 归一化取值 → 驱动 `validate()` → 上游。

### 5.5 异步任务状态机

```mermaid
stateDiagram-v2
  [*] --> submitting
  submitting --> polling: 拿到 taskId
  submitting --> failed: HTTP/业务错误
  polling --> polling: queued/running（退避）
  polling --> downloading: succeeded
  polling --> failed: failed/expired/超时/取消
  downloading --> succeeded: 落盘成功
  downloading --> failed: 下载失败/超限
```

- 轮询间隔：默认 2s，连续 `running` 后指数退避到 10s；单任务总超时 = 供应商 `timeoutMs`（0 用驱动默认）。
- 分类：`video_queue_full` / `rate_limited` / `quota_exceeded` → `retryable`（沿用现有连续重试逻辑）；参数错误/内容审核 → 不可重试。
- 取消：HTTP 取消只停止轮询与下载；上游若支持 cancel 端点则调用（驱动 `cancel?`），否则在 UI 上说明「上游任务可能继续」。
- 结果 URL 过期：下载失败时若驱动声明可重新获取（task 仍可查），重试一次再判失败。

### 5.6 结果解析与媒体下载

- 支持三种产物：`url`、`b64_json`/内联 base64、二进制响应。
- `downloadArtifact()`：只允许 `https:`；本地供应商需在配置里显式打开 `allowPrivate` 才允许 `http://127.0.0.1`/私网（见 §4.3）；跟随重定向但校验最终协议；`content-length` 超限即中止；流式累计超限中止；嗅探首字节判断媒体类型；拒绝 `text/html`。
- 图片/视频/音频统一存入现有 store；`GenerationAsset.mediaType` 已是自由字符串，media 路由按 content-type 服务。

### 5.7 通用 HTTP-JSON 驱动（二期）

目标：**不写代码**也能接入「提交 → 轮询 → 取结果」的 JSON API。DSL 草案：

```json
{
  "submit": {
    "method": "POST",
    "url": "{{baseUrl}}/v1/images/generations",
    "headers": { "Authorization": "Bearer {{apiKey}}" },
    "body": { "model": "{{model}}", "prompt": "{{prompt}}", "size": "{{size}}", "n": {{n}} }
  },
  "response": { "taskId": "$.data[0].task_id" },
  "poll": {
    "method": "GET",
    "url": "{{baseUrl}}/v1/tasks/{{taskId}}",
    "statusPath": "$.status",
    "done": ["succeeded", "SUCCESS"],
    "failed": ["failed", "FAIL"],
    "resultPath": "$.data[0].url",
    "intervalMs": 3000
  }
}
```

边界与安全：

- 模板只允许白名单变量（`baseUrl/provider/model/prompt/size/ratio/seconds/seed/taskId/apiKey`），**不做任意 JS eval**，不读文件、不访问环境。
- JSONPath 仅支持 `$.a.b[0].c` 子集，不引入完整实现。
- 密钥插值只允许出现在 `headers`/`query`，禁止出现在 body 被回显的场景（仍会脱敏）。
- 这是「救急接入」路径：不保证覆盖 multipart 上传、签名算法、SSE 流式；遇到就写正式驱动。

### 5.8 Agent 自动生成驱动（远期，不在本版）

不做。原因：任意协议生成代码要执行第三方代码，安全与可维护性不可控。替代：内置驱动 + `http-json` DSL + 插件作者新增驱动。

---

## 6. 运行层改造

### 6.1 Runtime 依赖变化

```ts
interface RuntimeDeps {
  // 原有：store / 超时 / 重试 / models…
  readonly providers: () => readonly ResolvedProvider[]     // 有效供应商（含模型）
  readonly defaultModel: (kind: MediaKind) => SystemModel | undefined
  readonly resolveSecrets: (provider: ResolvedProvider) => Promise<DriverSecrets>
  readonly drivers: DriverRegistry
  readonly providerSettings?: ProviderSettingsPort          // 设置/测试/密钥
  readonly fetchImpl?: FetchLike
  readonly sleep?: ...
}
```

`baseUrl` + `resolveKey` 两个单供应商依赖删除（内部改为 resolver）；`models()` 保留为「展平后的 SystemModel 列表」，供工具与旧调用。

### 6.2 请求与记录结构

```ts
interface GenerationRequest {
  // 原有字段
  kind: MediaKind
  prompt: string
  model: string          // systemModelKey（provider/model）；旧客户端传裸 id 时按唯一性解析
  size?: string
  ratio?: string
  seconds?: number
  seed?: number
  references: MediaReference[]
  firstFrame?: string
  lastFrame?: string
  options?: Record<string, unknown>   // 新增：单次额外参数
  provider?: string                   // 新增：显式覆盖（默认由 modelKey 推断）
}

interface Generation {
  // 原有字段
  provider?: string        // 新增
  providerLabel?: string   // 新增：快照，供应商删除后仍可展示
  driver?: string          // 新增
  // model 仍是上游模型 id
}
```

- `SystemModel.key = `${providerId}/${modelId}``；解析用第一个 `/` 切分，模型 id 里的 `/` 原样保留。
- 工具/UI 的模型 enum 用 `key`；旧工具 `agnes_image` 的 enum 保留裸 id（兼容）。
- 记录写入 `provider/providerLabel/driver`；旧记录读时补齐（`agnes`）。
- 重试、继续编辑都按记录里的 provider 走；供应商被删时返回明确错误（`provider-not-found`）而不是静默换供应商。

### 6.3 并发、重试、取消

- 图像：可并发（`isConcurrencySafe = true`），每个请求独立。
- 视频：按供应商串行队列（同一供应商一次只跑一个视频任务，避免把上游队列打满）；不同供应商可并行。实现：`Map<providerId, Promise>` 串行化器。
- 连续重试：按错误分类 + provider 的 `retryAttempts/retryBaseDelayMs`；换供应商不在本版自动发生。
- 取消：`AbortController` 贯穿 driver；store 记录保留取消状态（当前只有 succeeded/failed，可加 `cancelled` 或沿用 failed + `errorCode:'cancelled'`，实现时定）。

### 6.4 提示词优化降级

- 现在是 Agnes 文本模型 `agnes-3.0-flash` 硬编码。
- 新规则：只有驱动实现 `optimizePrompt` 时，UI 才显示「优化提示词」按钮；没有则隐藏并保留原文。`agnes` 驱动保留现实现。

### 6.5 启动与运行预算

| 项 | 预算 | 保障 |
|---|---|---|
| Host `apply` 同步耗时 | < 20ms（不含 store 打开） | 无网络、无大文件读；驱动静态导入 |
| 首次 `state` | < 150ms（本地） | 不做上游探测；不批量读密钥 |
| 设置页打开 | 1 次 RPC，< 300ms | 只读配置 + 凭据 `describe`（并行、仅当前页） |
| 工具 schema JSON | < 6KB（2 个生成工具 + 4 个供应商工具） | 模型 enum 只放 key；描述精简 |
| 保存配置 | 不重启、不中断任务 | volatile 路径沿用 0.8.0 |
| 上游连接 | 只在生成/显式测试时发生 | 无后台心跳 |

新增预算测试：`tests/perf.spec.ts` 断言 `registerAgentTools` 产出的 schema 字符数、`normalizeProviders` 50 次耗时上限（宽松阈值防回归）。

---

## 7. 设置页（DSH Settings）

### 7.1 信息架构

```
多媒体工作室（设置栏）
├─ 页头：标题 / 状态徽标（内置 / 自定义 N 个供应商）/ 「保存立即生效」/ 只读警告
├─ 供应商
│  ├─ [卡片] Agnes AI        agnes   ●已配置   [测试] [编辑] [⋯]
│  ├─ [卡片] 火山方舟        ark     ○未配置   ...
│  └─ [+ 添加供应商]
├─ 默认模型
│  ├─ 图片默认：[select 按供应商分组]
│  └─ 视频默认：[select 按供应商分组]
└─ 页脚：[保存] [重置全部]  提示：密钥不写入配置文件
```

供应商卡片展开内容：

1. 基本信息：label、driver（新建时可选，之后只读）、baseUrl（占位符显示驱动默认）、启用开关。
2. 密钥：API Key（password 输入，占位符显示 `已配置（sk-…abcd）` 或 `未配置`）、Secret Key（仅双密钥驱动）、保存/清除；下方提示 `也可用环境变量 ARK_API_KEY` + 复制按钮。
3. 认证与高级（折叠）：authType/headerName/queryParam、timeoutMs、params JSON、headers JSON。
4. 模型：紧凑表（id、kind、label、能力摘要、删除）+「添加模型」；高级字段（sizes/ratios/modes/seconds/maxImages/extra）折叠编辑。

### 7.2 交互细节

- **新增供应商向导**：选模板（按驱动）→ 自动填 id/label/baseUrl/默认模型 → 填 Key（可跳过）→ 可选「测试连接」→ 保存。测试失败不阻止保存（很多 Key 需要先保存才能测）。
- **测试连接**：`testProvider` 分四级：配置完整性（本地校验）→ 密钥存在性（describe）→ 认证探测（若驱动支持 `probe`：`listModels` 或轻量请求）→ 能力探测（可选）。结果逐条显示，不打印 Key。
- **未配置 Key**：卡片显示「未配置」，生成按钮在该供应商模型上禁用，并给出「去配置 / 用环境变量」引导；不干扰其他供应商。
- **删除供应商**：二次确认，提示「引用该供应商的默认模型会被清空；历史记录保留」。
- **重置**：确认后写 `providers: []` + 默认模型空 → 回到内置 Agnes。
- **保存模型**：沿用草稿模式（文本草稿 → 一次提交 → Host 校验 → 返回权威列表）；错误定位到卡片/字段。
- **冲突**：Host 带 revision 校验，冲突时提示「配置已被其他窗口修改，请刷新」。

### 7.3 状态与错误

- 页面状态机：`loading → ready | loadError`；`busy` 时禁用写操作；`notice` 显示保存成功。
- 所有 Host 错误走 `ActionError`，页面展示 `message`（已脱敏），细节可折叠。
- 只读 profile：与 0.8.0 一致，显示 `writeError` 并禁用写按钮。

### 7.4 多语言与主题

- 文案全部进 `src/client/text.ts`（zh/en），设置页沿用 locale revision 订阅。
- 新增样式沿用 `.agnesSet__*` token；不引入新字体/外部资源。

---

## 8. 工作室页面（多媒体）

### 8.1 模型选择

- 分组展示：`<optgroup label="火山方舟">` 或自定义下拉；每项显示 `label` + 供应商徽标。
- 默认值：`defaultImageModel/defaultVideoModel` → 否则该能力第一个启用模型。
- 供应商未配置 Key：该项仍显示但标记「未配置」，选中后提交前拦截并给引导。

### 8.2 标签与能力

- 顶部 tab：图片 / 视频（音频驱动就绪后出现）。
- 每个 tab 的表单由「模型声明」驱动：只显示该模型声明的 size/ratio/modes/seconds 控件；不声明则不显示（例如 OpenAI 图像没有 ratio）。
- 当前 `size` 概念在部分供应商是像素：UI 仍用下拉，值就是 `1024x1536` 这样的字符串，不做额外解释。

### 8.3 参数控件

- 核心：prompt、model、size、ratio、seconds、seed、参考图/首尾帧。
- 高级：折叠的 `options` JSON（单次额外参数），旁边列出该模型白名单键。
- 输入校验：前端做即时提示，Host 做最终裁决。

### 8.4 卡片、历史、重试、继续编辑

- 卡片显示：产物、供应商标签、模型、耗时、状态；失败显示错误码 + 可重试标记。
- 重试：用记录里的 `request`（含 provider/options）原样重发；供应商已删则提示。
- 继续编辑：沿用 derivation，把上一张图作为 reference；供应商/模型沿用原记录。
- 历史过滤：按 kind（现有）+ 可选按供应商（本版可只做展示，不做过滤）。

### 8.5 引导

- 无供应商：空态卡片「还没有可用的供应商」→ 按钮「去设置」。
- 有供应商但无 Key：该供应商卡片提示「未配置密钥」+ 设置页链接。
- 完全没有可用模型：隐藏提交按钮，显示「先在设置里添加模型」。

---

## 9. Agent 可配置

### 9.1 工具清单

| 工具 | 作用 | 关键参数 | 返回 |
|---|---|---|---|
| `media_provider_list` | 列出供应商（含密钥状态，永不返回值） | `includeDisabled?` | 供应商、模型、默认模型、可用驱动目录、writable |
| `media_provider_save` | 新建/更新一个供应商（可同时写 Key） | `id`、`driver`（新建必填）、`label`、`baseUrl`、`enabled`、`apiKeyEnv`、`secretKeyEnv`、`authType`、`headerName`、`queryParam`、`params`、`headers`、`timeoutMs`、`models[]`、`apiKey`、`secretKey`、`makeDefaultFor[]` | 更新后的供应商（掩码）+ warnings |
| `media_provider_remove` | 删除供应商 | `id` | 剩余供应商列表 + 影响提示 |
| `media_provider_test` | 本地校验 + 可选在线探测 | `id`、`live?` | 逐项检查结果 |
| `media_image` | 生成图片 | `prompt`、`model`、`size?`、`ratio?`、`referenceImages?`、`options?` | 现有输出 + `provider` |
| `media_video` | 生成视频 | 现有参数 + `options?` | 现有输出 + `provider` |

实现要点：

- 工具 schema 动态生成：模型 enum 用 `systemModelKey`；4 个供应商工具的参数是静态 schema。
- 工具结果全部 JSON-safe；`apiKey` 永不回显；错误用稳定 code。
- `media_provider_save` 的 `models` 语义：**整表替换**。工具描述明确「先 list，再传完整列表（含新增）」；返回 `warnings`（尺寸/时长回退、Key 未配置等）。
- 工具写配置走 `ProviderSettingsPort`，与 UI 完全同一条 Host 校验/持久化路径，避免两套逻辑。
- 工具注册受 `enableTools` 控制；`enableProviderTools`（默认 true）可单独关掉配置类工具。

### 9.2 对话剧本（写进工具描述与技能）

```
1) 识别：供应商名/驱动、baseUrl（默认值可省略）、模型 id、Key 来源（env 名 or 直接值）
2) 预检：media_provider_list 看是否已存在；media_provider_test（live=false）不需要，save 内部会校验
3) 写入：media_provider_save（一次一个供应商；models 传完整列表）
4) 验证：media_provider_test（live=true 可选）→ 失败时按返回的 code 修正
5) 报告：供应商 id、可用模型、默认模型、Key 状态（已配置/来自环境变量/未配置）、下一步建议
```

示例对话（目标行为）：

> 用户：帮我接入火山方舟，Key 在 ARK_API_KEY，图片用 seedream 4.0，视频用 seedance 1.0 pro。
>
> Agent：调用 `media_provider_list` → 不存在 `ark` → `media_provider_save({ id:'ark', driver:'ark', label:'火山方舟', apiKeyEnv:'ARK_API_KEY', models:[...] , makeDefaultFor:['image'] })` → `media_provider_test({ id:'ark', live:true })` → 回复「已接入，模型 `ark/doubao-seedream-4-0-250828` 已设为图片默认；Key 从环境变量 ARK_API_KEY 读取」。

### 9.3 安全边界

- Key 在对话中出现：工具接受，但结果与提示明确「已写入凭据库；Key 已进入本次会话记录，建议改用环境变量」。
- 优先推荐：用户先 `export ARK_API_KEY=...`，再让 Agent 只接收变量名。
- 工具不允许批量导出 Key、不允许读取他人供应商配置、不允许把 Key 写进 `params/headers`（校验拒绝形似密钥的字段值）。
- 删除/重置类操作在工具描述里标注影响面；执行前不需要二次确认（配置可恢复），但结果必须说明影响。

### 9.4 运行时技能 `media-provider-setup`

DSH 已核实 `ctx.skills.register(skill)` 可用（Host 行注册到全局层）。插件 mount 时（`ctx.inject(['skills'])`）注册一份简短技能：

- `name`: `media-provider-setup`
- `description` / `whenToUse`: 配置/排障图像视频供应商时使用
- `source`: `bundled`
- `content`: 一页 Markdown：黄金流程、字段含义、各驱动默认值、Provider 模板（agnes/ark/dashscope/openai/kling）、常见错误码与处理、密钥安全提示。

技能只做「操作手册」，不复制各家的完整 API 文档（避免过期与体积）。

### 9.5 失败与回滚

- 保存失败：Host 返回 schema/驱动校验错误，工具结果带上 `issues` 与建议修正字段。
- 部分成功：供应商已保存但 Key 未配置 → `ok:true` + `warnings`，不视为失败。
- 回滚：`providers: []` 即回到内置；UI 有「重置全部」，Agent 用 `media_provider_remove` 逐个删除（保底）。

---

## 10. 兼容、品牌与发布

### 10.1 版本与兼容矩阵

| 版本 | 内容 | 兼容性 |
|---|---|---|
| 0.9.0 | providers/new tools/旧字段保留 | 旧配置自动合成；旧工具别名可用 |
| 0.10.x | 更多驱动、http-json、音频预览 | 同上 |
| 1.0.0 | 移除旧字段/别名、可能改名 | 提供迁移脚本与升级说明 |

- 配置 schema 只增不改；旧字段标记 deprecated 但继续生效。
- RPC 旧 action（`models/saveModels`）保留，内部映射到新 provider 结构（`models` 读最后一个 agnes 供应商或合成目录）。
- 旧 `agnes_image/agnes_video` 工具：0.9 注册为别名（`legacyToolAliases` 默认 true），1.0 移除。

### 10.2 品牌与命名（已确认：方案 A）

| 方案 | 内容 | 影响面 | 风险 |
|---|---|---|---|
| A. 保留技术身份（**本次采用**） | 包名/行 id/endpoint/数据目录/凭据名不变；显示名改「多媒体工作室 / Media Studio」；Agnes 变成默认供应商 | 只改文案、图标、README、描述 | 低；可立即发布 |
| B. 改名 `media-studio`（1.0.0 再评估） | 新包 `@skillre/dsh-plugin-media-studio`、行 id `skillre-media-studio`、endpoint `/api/media-studio`、数据目录 `media-studio`、凭据前缀 `MEDIA_STUDIO_` | 新 npm 包、设置迁移、数据目录迁移、旧包 deprecate | 高；需要一次性迁移与双包过渡 |

已确认：**0.9.0 采用 A**，把通用能力做稳；1.0.0 再评估 B（若改名，迁移项：设置行、数据目录、历史索引、凭据引用名、旧工具别名、文档链接）。

### 10.3 发布流程

沿用现有：push `main` → `release.yml` 升 patch（本次需要手动把 0.8.0 → 0.9.0）→ CI → `npm-publish` 审批 → npm + GitHub Release + 市场索引。
注意：`npm version minor` 产生 0.9.0；`CHANGELOG`、README/README.en、docs/DETAIL、cordis.patch.yml 注释、locale 同步。

---

## 11. 测试策略

### 11.1 单元与契约测试

| 层 | 用例 |
|---|---|
| 配置 normalize/validate | 供应商 id 非法、重复、超限；模型缺失字段回退；JSON 参数解析失败；凭据名派生 |
| 迁移 | 旧 `models` → 合成 agnes；providers 非空优先；首次保存清空 legacy models；默认模型非法时回退 |
| Runtime | 按 modelKey 路由；缺 Key 报 `key-missing`；供应商禁用；默认模型；重试/取消；并发串行化 |
| 每个驱动 | 用录制的请求/响应 fixture：请求 URL/头/body 逐字段断言；轮询状态迁移；结果解析；错误映射；超时/取消 |
| 认证 | bearer/header/query/jwt-hmac 的签名与头；JWT 的 exp/nbf；query 参数脱敏 |
| 设置端口 | 写入走 settings.update + revision；configEditor 回退；凭据 set/unset；只读 profile |
| 工具 | schema 生成、enum 完整性、Key 不回显、warnings、删除影响 |
| 客户端 | 设置页草稿/校验/保存/重置/只读；模型选择分组；tab 空态；locale |

### 11.2 集成 / E2E

- **本地 mock 上游**（关键）：起一个 Node HTTP server 模拟 `openai` 驱动（images/generations + videos 轮询），把供应商 `baseUrl` 指向 `http://127.0.0.1:<port>`，在临时 `DSH_HOME` 里整包安装、真实 RPC 调用：
  - 设置页保存 → 生成图片 → 落盘 → media 路由可取；
  - Agent 工具配置 → 生成；
  - Key 掩码、错误路径。
- 真供应商 smoke 不进 CI（需付费 Key）；提供 `npm run smoke:live` 脚本 + 文档，手动跑。
- 回归：现有 9 个测试文件全部保留；新增 `tests/providers.spec.ts`、`tests/drivers/*.spec.ts`、`tests/provider-settings.spec.ts`、`tests/provider-tools.spec.ts`、`tests/security.spec.ts`、`tests/perf.spec.ts`。

### 11.3 安全测试

- Key 泄漏扫描：把假 Key 注入配置/错误体/日志，断言输出中不出现。
- SSRF：`baseUrl` 指向私网/元数据地址/AWS metadata；reference URL 指向 `169.254.169.254`、`file:`、`javascript:`。
- 巨型响应：模拟 200MB 流，断言提前中止。
- 重定向：302 到 `http://169.254.169.254`，断言拒绝。

### 11.4 性能验收

- `apply` 耗时（mock 环境）上限；`registerAgentTools` schema 字节数上限；设置页 RPC 往返（本地）上限。
- 保留 0.8.0 的首屏快路径：`state()` 立即返回，后台探测不影响首屏。

---

## 12. 里程碑与工作量

### 12.1 0.9.0 里程碑（估算，人日）

| # | 里程碑 | 交付 | 估时 |
|---|---|---|---|
| M0 | 方案确认 | 本文 + 决策项确认 | 0.5 |
| M1 | Provider 配置层 | types/schema/normalize/migrate；resolver；`ProviderSettingsPort`（含凭据读写） | 4 |
| M2 | Driver SDK + agnes 迁移 | 接口、注册表、poll/download/redact/auth；`agnes` 行为不变 | 4 |
| M3 | 驱动 A：`ark` | 图片 + 视频 + 任务轮询 + fixture 测试 | 3 |
| M4 | 驱动 B：`dashscope` | 图片（W*H）+ 视频 + 异步任务 | 3 |
| M5 | 驱动 C：`openai` | 图片（base64）+ Sora 视频（异步） | 3 |
| M6 | 驱动 D：`kling` | JWT 认证 + 图片/视频任务 | 3 |
| M7 | Runtime 接入 | provider 路由、默认模型、记录字段、串行化、错误映射 | 3 |
| M8 | 设置页 | 供应商/模型/密钥/默认值/测试连接 | 4 |
| M9 | 工作室页 | 分组模型选择、来源徽标、空态、options | 2 |
| M10 | Agent 工具 + 技能 | 4 个工具 + `media-provider-setup` | 3 |
| M11 | 测试与发布 | 单测/契约/E2E/安全/性能；文档与发布 | 4 |

合计约 **36 人日**（含 4 个首批驱动：`ark` / `dashscope` / `openai` / `kling`）。工作量最大变量是驱动数量与各家 API 细节核验；若砍到 2 个驱动（`ark` + `openai`）约 **30 人日**。

**实施顺序**：严格按 M1 → M2 →（M3/M4/M5/M6 可并行）→ M7 → M8 → M9 → M10 → M11。**第一个 PR 只做 M1 + M2**：Provider 配置层 + Driver SDK + `agnes` 迁移 + 迁移/契约测试 + `ProviderSettingsPort`，**不改 UI、不加新驱动**，确保 0.8.0 行为零变化、`npm run check` 全绿后再继续。这样把「抽象是否正确」和「各家 API 细节」拆成两次风险暴露。

### 12.2 后续版本

- 0.10：`gemini`、`siliconflow`、`fal`/`replicate`、`http-json` 通用驱动；模型自动发现（`listModels`）；`options` 白名单完善。
- 0.11：音频（TTS/音乐）驱动、音频 tab、音频播放；`MediaKind='audio'` 全线打通。
- 1.0：移除旧字段与旧工具别名；若决定改名，执行 §10.2 方案 B。

### 12.3 音频预留

- `MediaKind` 增加 `'audio'`；`ModelSpec` 增加 `voice`/`format` 等能力位（先用 `extra` 承载）。
- store 的媒体类型/扩展名/`<audio>` 路由扩展。
- UI tab 与工具 `media_audio` 留到有驱动时再露出，避免空壳。

---

## 13. 风险与待决事项

| 风险 | 影响 | 缓解 |
|---|---|---|
| 各家 API 字段/模型 id 变动快 | 驱动失效 | fixture 契约测试 + `npm run smoke:live` + 版本注释；`http-json` 兜底 |
| 参考图上传差异（multipart/URL/base64） | 某些模型无法 i2v/i2i | 驱动内实现；runtime 提供「把 reference 解析为 bytes 或 url」两种形态 |
| 异步任务 URL 过期/审核失败 | 下载失败、任务白跑 | 驱动声明可重取；错误码区分 `content_filtered` |
| 密钥出现在对话/日志 | 泄漏 | 优先 env；工具不回显；全局脱敏；安全测试 |
| 配置 UI 变复杂 | 用户迷路 | 向导 + 默认模板 + 折叠高级项；内置驱动自带默认模型 |
| 多供应商模型重名 | 选择歧义 | 一律用 `provider/model`；UI 显示供应商徽标 |
| 改名迁移 | 数据/配置断裂 | 0.9 先不改名；真改名时提供迁移脚本与双包过渡 |
| 上游限流/队列满 | 体验差 | 分类 retryable + 连续重试（现有）；按供应商串行视频任务 |

### 已确认决策（2026-12-07）

1. **命名与版本**：保留 `@skillre/dsh-plugin-agnes-studio` 的包名、行 id、endpoint `/api/agnes-studio`、数据目录与凭据命名；只改显示名为「多媒体工作室 / Media Studio」，Agnes 作为内置默认供应商。**发 0.9.0**。1.0.0 再评估是否改名。
2. **首批驱动**：`agnes`（内置）+ **火山方舟 Ark**、**阿里云百炼 DashScope**、**OpenAI**、**可灵 Kling**。`siliconflow`/`gemini`/`fal`/`replicate`/`http-json` 放 0.10+。
3. **音频**：0.9.0 只预留数据结构（`MediaKind='audio'` 的扩展点、存储/路由/UI tab 预留），不接驱动；0.11 再接第一条音频链路。

### 实施中仍需逐项确认（不阻塞开工）

- 各驱动字段/模型 id 以实现时的官方文档为准（附录 A 已标 UNVERIFIED 的条目必须复核）。
- 标量 volatile 与多 volatile 字段一次写入的行为，按 §4.1 的降级方案处理。
- 音频具体供应商（0.11 时再定）。

---

## 附录 A：驱动 API 事实（2026-12 调研，实现时二次核验）

> 来源：官方文档/机器可读规格的调研结果；`UNVERIFIED` 表示未直接确认，写代码前必须核对。

### A.1 国内

| 供应商 | 认证 | 图像提交 | 视频提交 | 轮询/结果 | 关键坑 |
|---|---|---|---|---|---|
| 火山方舟 Ark | `Authorization: Bearer` | `POST /api/v3/images/generations`；`model/prompt/image/size/seed/watermark/sequential_image_generation`；无 `n`、无 `negative_prompt`；默认 `watermark:true` | `POST /api/v3/contents/generations/tasks`；`content[]`（text/image_url + `role`）；`resolution/ratio/duration/seed` | `GET …/tasks/{id}`；`queued/running/succeeded/failed/cancelled/expired`；`content.video_url` | 图像 URL 24h；`ratio:"adaptive"` 特例；旧 `/v1/videos` 兼容层不建议用 |
| 阿里百炼 DashScope | `Authorization: Bearer` + `X-DashScope-Async: enable`（异步） | 新协议 `POST /services/aigc/multimodal-generation/generation`；`input.messages`、`parameters.size`=`W*H`、`n` 默认 4 | `POST /services/aigc/video-generation/video-synthesis`；`input.prompt/img_url`、`parameters.resolution/ratio/duration` | `GET /api/v1/tasks/{id}`；`output.task_status`；`output.video_url` / `output.results[].url` | 少 `X-DashScope-Async` 会报同步不支持；新旧两代协议；`n=4` 默认成本 |
| 智谱 BigModel | Bearer | `POST /images/generations`（同步） | `POST /videos/generations`；`image_url` 数组 2 = 首尾帧 | `GET /async-result/{id}`；`PROCESSING/SUCCESS/FAIL` | 图像同步、视频异步；并发按等级限制 |
| MiniMax | Bearer | `POST /v1/image_generation`；`aspect_ratio`、`n 1–9`、`response_format` | `POST /v1/video_generation`；`duration 6/10`、`resolution` | `GET /v1/query/video_generation?task_id=` → `file_id` → `GET /v1/files/retrieve` | 图像结果是 `data.image_urls[]`；HTTP 200 也要看 `base_resp.status_code`；URL 24h/1h |
| 可灵 Kling | **JWT HS256**（AK+SK，`iss/exp/nbf`） | `POST /v1/images/generations`；`model_name/aspect_ratio/resolution/n/negative_prompt` | `POST /v1/videos/text2video` 或 `/image2video`；`duration` 为字符串 `"5"/"10"`；`mode std/pro` | `GET /v1/videos/{type}/{task_id}`；`task_status submitted/processing/succeed/failed` | Token ≤30min 需重签；结果树以官方为准（部分 UNVERIFIED） |
| 硅基流动 | Bearer | `POST /v1/images/generations`；`image_size`、`batch_size`、`seed`；模型参数 `oneOf` 差异大 | `POST /v1/video/submit` → `requestId` | `GET /v1/video/status?requestId=`（部分 UNVERIFIED） | 图像参数无统一 `n/size`；另有 OpenAI 兼容层（`sf_*`，UNVERIFIED） |

### A.2 海外

| 供应商 | 认证 | 图像 | 视频 | 轮询/结果 | 关键坑 |
|---|---|---|---|---|---|
| OpenAI | Bearer | `POST /v1/images/generations`（JSON，base64 返回）；编辑 `/v1/images/edits`（multipart） | `POST /v1/videos`；`seconds "4"/"8"/"12"`、`size`、`input_reference` | `GET /v1/videos/{id}`；`queued/in_progress/completed/failed`；`GET …/content` 取字节 | 图像模型 id 变动（`gpt-image-1` 已下线，2026-10）；无 seed/negative；`expires_at` |
| Google Gemini | `x-goog-api-key` | `POST /v1beta/models/{model}:generateContent`；`generationConfig.imageConfig`；base64 返回 | `:predictLongRunning`；`instances/parameters` | LRO `GET /v1beta/{operation.name}`；`done:true` | 2026 起推荐 Interactions API（字段 UNVERIFIED）；Veo 旧 id 已下线；图像无 n/seed |
| fal.ai | `Authorization: Key <FAL_KEY>` | `POST https://queue.fal.run/{owner}/{app}`，body = 模型 input schema | 同队列 | `GET {status_url}`；`IN_QUEUE/IN_PROGRESS/COMPLETED`；`GET {response_url}` | 必须用返回的 status/response URL；媒体 URL 会过期 |
| Replicate | Bearer | `POST /v1/predictions`（`version` + `input`） | 同 | `GET /v1/predictions/{id}`；`starting/processing/succeeded/failed/canceled` | 输入输出默认 1h 删除；data URL ≤256KB；输出需鉴权下载 |
| Luma | Bearer | `POST /generations/image` | `POST /dream-machine/v1/generations/video`；`keyframes`、`duration "5s"` | `GET /v1/generations/{id}`；`queued/dreaming/completed/failed` | 视频无 negative/seed；有 callback |
| Runway | Bearer + `X-Runway-Version` | `/v1/text_to_image` | `/v1/image_to_video`；`promptImage`、`ratio "1280:720"`、`duration` | `GET /v1/tasks/{id}`；`PENDING/THROTTLED/RUNNING/SUCCEEDED/FAILED/CANCELLED` | 输出 URL 24–48h；轮询 ≥5s；安全失败码 |
| Black Forest Labs | `x-key` | `POST /v1/{endpoint}`；`width/height/seed` | FLUX 3 视频 | `{id, polling_url}` → `GET polling_url`；`Ready/Error` 等 | 结果 URL 10min；无 negative/n；24 并发 |

### A.3 结论

- 共同形状确实是「submit → id → poll → result」，**驱动抽象可行**；差异集中在认证（5 种）、尺寸语义（4 种）、参考图形态（URL/base64/multipart/文件 API）、异步结果层级。
- 一期只做有代表性和高需求的 4 家，把接口打磨稳；其余用 `http-json` 或后续驱动补齐。

---

## 附录 B：错误码

| code | 含义 | retryable | 文案方向 |
|---|---|---|---|
| `provider-not-found` | 供应商不存在/已删 | 否 | 去设置里重新添加 |
| `provider-disabled` | 供应商被停用 | 否 | 启用或换供应商 |
| `driver-unknown` | 驱动 id 不存在 | 否 | 更新插件/检查 driver |
| `model-not-found` | 模型不在目录 | 否 | 设置里添加模型 |
| `key-missing` | 该供应商没有可用 Key | 否 | 填 Key 或设环境变量 |
| `auth-rejected` | 401/403 | 否 | Key 无效/无权限/过期 |
| `rate-limited` | 429 | 是 | 稍后重试（自动） |
| `video_queue_full` | 队列满 | 是 | 已自动重试 |
| `quota-exceeded` | 余额/配额 | 否 | 充值/换供应商 |
| `content-filtered` | 审核拒绝 | 否 | 改提示词 |
| `unsupported-parameter` | 参数不在模型能力内 | 否 | 换取值/换模型 |
| `bad-response` | 上游返回无法解析 | 视情况 | 报告 + 换供应商 |
| `media-too-large` | 产物超过上限 | 否 | 降低规格 |
| `timeout` | 总超时 | 是 | 重试 |
| `cancelled` | 用户取消 | 否 | — |
| `storage-failed` | 配置/凭据写入失败 | 否 | 看 Host 日志 |

---

## 附录 C：改动文件清单（预估）

**新增**

- `src/providers/types.ts`（Provider/Driver/SystemModel/normalize）
- `src/providers/registry.ts`
- `src/providers/auth.ts`（bearer/header/query/jwt）
- `src/providers/http.ts`（timeout/redact/download/SSRF）
- `src/providers/poll.ts`
- `src/providers/drivers/agnes.ts`（由 `src/agnes.ts` 迁移）
- `src/providers/drivers/{ark,dashscope,openai,kling}.ts`
- `src/providerSettings.ts`
- `src/providerTools.ts`
- `src/client/settingsProviders.tsx`（或重写 `settings.tsx`）
- `docs/plans/media-studio-upgrade.md`（本文）
- `tests/providers.spec.ts`、`tests/drivers/*.spec.ts`、`tests/provider-settings.spec.ts`、`tests/provider-tools.spec.ts`、`tests/security.spec.ts`、`tests/perf.spec.ts`

**修改**

- `src/types.ts`（MediaKind、Provider/模型类型、SystemModel、RPC 请求/结果）
- `src/config.ts`（providers/defaults/旧字段保留）
- `src/index.ts`（resolver、settings port、工具、技能、volatile 监听）
- `src/runtime.ts`（provider 路由、默认模型、记录字段、串行化）
- `src/tools.ts`（`media_*` + `media_provider_*` + 旧别名）
- `src/transport.ts`（新 action + zod）
- `src/store.ts`（音频/新媒体类型）
- `src/agnes.ts`（保留导出兼容或迁移）
- `src/client/{api,view,text,styles,index}.tsx`
- `package.json`（版本/描述/关键词）、`cordis.patch.yml`（示例字段）、`README*`、`CHANGELOG.md`、`docs/DETAIL*`
