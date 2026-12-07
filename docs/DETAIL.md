![Agnes Studio: a sidebar entry opens a panel with an image/video toggle, a prompt field and a result gallery; the same capability is callable in a session as agnes_image and agnes_video](preview.svg)


## Multi-provider architecture (0.9.0)

- Config: `providers[]` (volatile) plus `defaultImageModel` / `defaultVideoModel`; the legacy
  single-vendor fields remain for one release and synthesize the built-in `agnes` provider when
  `providers` is empty.
- Runtime: `resolveTarget(request)` → `{provider, model}`; the provider's credentials
  (`apiKey` / `secretKey`) are re-resolved on every operation; drivers register by id under
  `src/providers/drivers/*`.
- Driver contract: `MediaDriver.createClient(env)` returns the same
  `generateImage` / `generateVideo` shape the legacy Agnes client used (optional `listModels`,
  `probe`, `optimizePrompt`).
- Normalized parameters: `prompt`, `model`, `size`, `ratio`, `seconds`, `seed`, image/frame
  references; a model-level `extra` JSON object is merged into the request body after the driver's
  own mapping.
- Agent tools: `media_provider_*` share `ProviderSettingsPort` with the Settings page; keys go to the
  credentials store and are never echoed.
- Security: HTTPS only by default; `allowPrivate` opts into http/private endpoints (local inference
  servers); downloads are bounded; upstream error bodies and logs are redacted against known secrets.
