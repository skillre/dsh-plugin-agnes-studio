![Agnes 工作室：侧栏入口打开一个带生图/生视频切换、提示词输入和结果画廊的面板；同样的能力在会话里以 agnes_image 与 agnes_video 工具直接调用](preview.zh.svg)


## 多供应商架构（0.9.0）

- 配置：`providers[]`（volatile）+ `defaultImageModel` / `defaultVideoModel`；旧单供应商字段保留一版，
  `providers` 为空时合成内置 `agnes`。
- 运行时：`resolveTarget(request)` → `{provider, model}`；每次操作重新解析该供应商的凭据
  （`apiKey` / `secretKey`）；驱动按 `driver` id 注册（`src/providers/drivers/*`）。
- 驱动契约：`MediaDriver.createClient(env)` 返回与旧 Agnes 客户端同形的
  `generateImage` / `generateVideo`（可选 `listModels` / `probe` / `optimizePrompt`）。
- 归一化参数：`prompt`、`model`、`size`、`ratio`、`seconds`、`seed`、引用图/首尾帧；模型级
  `extra` 是 JSON 文本，驱动映射后合并进请求体。
- Agent 工具：`media_provider_*` 与设置页共用 `ProviderSettingsPort`；密钥写凭据服务，永不回显。
- 安全：默认只允许 HTTPS；`allowPrivate` 打开后才允许 http/私网（本地推理服务）；结果下载有大小上限；
  上游错误体与日志按已知密钥脱敏。
