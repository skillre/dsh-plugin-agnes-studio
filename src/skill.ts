/**
 * The runtime skill that teaches an Agent how to configure media providers.
 *
 * Registering it means the user can say "接入火山方舟，Key 在 ARK_API_KEY" and the
 * Agent already knows the tool order, the field meaning and the security rule,
 * instead of the user pasting a manual into the conversation.
 *
 * The DSH `skills` service is read through a duck-typed face: a profile without it
 * (or an older host) simply never registers the skill, and the provider tools keep
 * working on their own.
 */

import type { Context } from '@deepseek-ai/cordis'

/** The face of the DSH skills service this plugin uses. */
interface SkillRegistration {
  readonly name: string
  readonly description: string
  readonly whenToUse?: string
  readonly source?: string
  readonly content: string
}

interface Skills {
  register(skill: SkillRegistration): () => void
}

/** The manual itself. Kept short: the tools carry the schema, this carries the flow. */
export const PROVIDER_SKILL_CONTENT = `# 配置图像/视频供应商（Media Studio）

目标：在不改代码、不重启插件的前提下接入一家图像/视频 API，并让 \`media_image\` / \`media_video\` 能用它生成。

## 工具顺序

1. \`media_provider_list\`：看已有供应商、可用驱动（driver id）、默认模型、密钥是否已配置。工具结果**永远不含密钥值**。
2. \`media_provider_save\`：新建/更新一个供应商。首次创建必须给 \`id\` + \`driver\`；\`models\` 会**整体替换**该供应商的模型列表，不传则保留原列表。
3. \`media_provider_test\`：\`live:false\` 只做本地校验（配置/地址/密钥存在性）；\`live:true\` 会真的请求上游（可能消耗额度）。
4. 生成：\`media_image\` / \`media_video\`，\`model\` 传 \`provider/model\` 限定名。

## 密钥规则（重要）

- 配置里只存**凭据引用名**（如 \`ARK_API_KEY\`），不存密钥值。
- 首选：让用户 \`export ARK_API_KEY=...\`，你把变量名填到 \`apiKeyEnv\`，密钥完全不经过对话。
- 退路：把密钥传给 \`apiKey\` 参数（write-only）。工具会写进 DSH 凭据库并提示：密钥已进入本次会话记录。
- 永远不要试图读取/回显密钥；工具结果只有 \`configured/source/masked\`。

## 常用驱动与默认值

| driver | 供应商 | 认证 | 默认 baseUrl | 说明 |
|---|---|---|---|---|
| \`agnes\` | Agnes AI | Bearer | https://apihub.agnes-ai.com/v1 | 内置、旧配置会自动映射到这里 |
| \`ark\` | 火山方舟 | Bearer | https://ark.cn-beijing.volces.com/api/v3 | Seedream 图像 / Seedance 视频 |
| \`dashscope\` | 阿里云百炼 | Bearer | https://dashscope.aliyuncs.com/api/v1 | 通义万相；图像 size 用 W*H |
| \`openai\` | OpenAI | Bearer | https://api.openai.com/v1 | gpt-image / Sora；也可指向 OpenAI 兼容网关 |
| \`kling\` | 可灵 | JWT（AK+SK） | https://api.klingai.com | 需要 \`apiKeyEnv\` + \`secretKeyEnv\` 两把 |

驱动给的都是**可编辑的默认模型**；模型 id 会变，以供应商文档为准。

## 字段要点

- \`id\`：2–32 位小写字母/数字/连字符，创建后不要改（改 id = 新建 + 删除）。
- \`baseUrl\`：留空用驱动默认；接自建网关时填到 \`/v1\` 这一层。
- \`allowPrivate\`：接本地推理服务（ComfyUI/Ollama）时才打开，允许 http 与私网。
- \`models[].sizes/ratios/modes/seconds\`：声明这个模型真正接受的取值，UI 和工具据此生成下拉；不声明会回退该能力的默认值。
- \`models[].extra\`：JSON 对象，驱动映射后追加进请求体（quality/watermark/negative_prompt/fps 等）。
- \`params\`：驱动专属参数（区域、版本）；\`headers\`：非机密静态请求头。
- \`makeDefaultFor: ['image','video']\`：把该供应商的第一个同类模型设为默认。

## 推荐对话

用户：帮我接入火山方舟，Key 在 ARK_API_KEY，图片用 Seedream 4.0，视频用 Seedance 1.0 Pro。

1. \`media_provider_list\` 确认没有 \`ark\`。
2. \`media_provider_save({ id:'ark', driver:'ark', label:'火山方舟', apiKeyEnv:'ARK_API_KEY', models:[...], makeDefaultFor:['image','video'] })\`
3. \`media_provider_test({ id:'ark', live:true })\`
4. 回报：供应商 id、可用模型、默认模型、密钥来源（环境变量/凭据库/未配置）、失败的检查项。

## 常见错误

- \`key-missing\`：环境变量没导出或凭据没写入；提示用户 export 或改填 \`apiKey\`。
- \`unauthorized\`：Key 无效/无该模型权限/区域不对（百炼 Key 有区域）。
- \`invalid-parameter\`：模型不支持该 size/ratio/seconds；让用户换取值或改模型声明。
- \`queue-full\` / \`rate-limited\`：上游容量问题，可重试，不要改配置。
- \`driver-unknown\`：driver 拼错或插件版本不含该驱动；用 \`media_provider_list\` 的 drivers 字段核对。
`

/** Register the provider onboarding skill when the host offers a skills registry. */
export function registerProviderSkill(ctx: Context): (() => void) | undefined {
  try {
    const skills = ctx.get('skills') as Skills | undefined
    if (skills === undefined) return undefined
    return skills.register({
      name: 'media-provider-setup',
      description: '配置或排障图像/视频供应商（driver、baseUrl、模型、密钥引用、默认模型），使用 Media Studio 的 media_provider_* 工具。',
      whenToUse: '用户要接入新的图像/视频 API、修改现有供应商、配置密钥、或生成时报 provider/key/model 相关错误时使用。',
      source: 'bundled',
      content: PROVIDER_SKILL_CONTENT,
    })
  } catch {
    return undefined
  }
}
