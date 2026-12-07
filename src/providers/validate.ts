/**
 * One request validated against ONE provider-scoped model.
 *
 * The legacy validator in `agnes.ts` looks a model up by id in a flat catalog.
 * With several providers that lookup can be ambiguous, so the runtime resolves
 * `{provider, model}` first and validates the chosen model here. The rules are the
 * same ones the dashboard has always enforced; only the error text now names the
 * provider so a multi-vendor failure is diagnosable.
 */

import { StudioError } from '../errors.js'
import { assertPublicReference, assertReferenceLocator } from '../agnes.js'
import { LIMITS, type GenerationRequest, type MediaReferenceKind, type ModelSpec } from '../types.js'

/** Validate one request, returning the model it was validated against. */
export function validateRequestForModel(
  request: GenerationRequest,
  model: ModelSpec,
  options: { readonly allowPrivate?: boolean; readonly providerLabel?: string } = {},
): ModelSpec {
  const label = options.providerLabel ?? model.providerLabel ?? model.id
  if (model.kind !== request.kind) {
    throw new StudioError(
      'invalid-model',
      `${model.id} 是${model.kind === 'image' ? '图片' : '视频'}模型，不能用于${request.kind === 'image' ? '生图' : '生视频'}。`,
    )
  }
  if (request.prompt.trim() === '') throw new StudioError('bad-request', '提示词不能为空。')
  if (request.prompt.length > LIMITS.prompt) throw new StudioError('bad-request', `提示词超过 ${LIMITS.prompt} 字符上限。`)
  if (request.kind === 'image') {
    if (!model.sizes.includes(request.size)) {
      throw new StudioError('invalid-parameter', `${label} / ${model.id} 不支持尺寸 ${request.size}；可用：${model.sizes.join(' / ')}。`)
    }
    if (!model.ratios.includes(request.ratio)) {
      throw new StudioError('invalid-parameter', `${label} / ${model.id} 不支持比例 ${request.ratio}；可用：${model.ratios.join(' / ')}。`)
    }
    const images = request.references.filter((reference) => reference.kind === 'image')
    if (images.length > model.maxImages) {
      throw new StudioError('invalid-reference', `${label} / ${model.id} 最多接受 ${model.maxImages} 张参考图，收到 ${images.length} 张。`)
    }
    if (request.references.length > images.length) {
      throw new StudioError('invalid-reference', '生图只接受图片作为参考，不接受音频或视频。')
    }
    for (const reference of request.references) assertLocator(reference, options.allowPrivate === true)
    return model
  }
  if (!model.modes.includes(request.mode)) {
    throw new StudioError('invalid-parameter', `${label} / ${model.id} 不支持 ${request.mode} 模式；可用：${model.modes.join(' / ')}。`)
  }
  if (!model.sizes.includes(request.size)) {
    throw new StudioError('invalid-parameter', `${label} / ${model.id} 的分辨率只支持 ${model.sizes.join(' / ')}。`)
  }
  if (!model.ratios.includes(request.ratio)) {
    throw new StudioError('invalid-parameter', `${label} / ${model.id} 不支持比例 ${request.ratio}；可用：${model.ratios.join(' / ')}。`)
  }
  if (!model.seconds.includes(request.seconds)) {
    throw new StudioError('invalid-parameter', `${label} / ${model.id} 的时长只支持 ${model.seconds.join('/')} 秒。`)
  }
  if (request.seed !== undefined && (!Number.isInteger(request.seed) || request.seed < 0)) {
    throw new StudioError('invalid-parameter', '随机种子必须是非负整数。')
  }
  const images = request.references.filter((reference) => reference.kind === 'image')
  const videos = request.references.filter((reference) => reference.kind === 'video')
  const audios = request.references.filter((reference) => reference.kind === 'audio')
  if (request.references.length > LIMITS.references) throw new StudioError('invalid-reference', `参考素材最多 ${LIMITS.references} 个。`)
  for (const reference of request.references) assertLocator(reference, options.allowPrivate === true)

  /**
   * Mode rules.
   *
   * `text` is prompt-only, `image` is image-to-video, `keyframe` uses the named
   * first/last slots, `reference` accepts style/content media. A model may declare
   * a vendor-specific mode we do not know; those skip the media-set rules and are
   * left to the driver.
   */
  if (request.mode === 'text') {
    if (request.references.length > 0) throw new StudioError('invalid-reference', 'text 模式不接受任何参考素材；请改用 image、keyframe 或 reference 模式。')
    if (request.firstFrame !== undefined || request.lastFrame !== undefined) {
      throw new StudioError('invalid-reference', 'text 模式不接受首尾帧；请改用 keyframe 模式。')
    }
  }
  if (request.mode === 'image') {
    if (images.length === 0 && request.firstFrame === undefined) {
      throw new StudioError('invalid-reference', 'image 模式需要至少一张参考图（或首帧）。')
    }
    if (images.length > model.maxImages) {
      throw new StudioError('invalid-reference', `${label} / ${model.id} 最多接受 ${model.maxImages} 张参考图，收到 ${images.length} 张。`)
    }
    if (videos.length > 0 || audios.length > 0) throw new StudioError('invalid-reference', 'image 模式只接受图片。')
  }
  if (request.mode === 'keyframe') {
    if (request.references.length > 0) {
      throw new StudioError('invalid-reference', 'keyframe 模式请用 firstFrame / lastFrame 传首尾帧，不要放进 references。')
    }
    if (request.firstFrame === undefined && request.lastFrame === undefined) {
      throw new StudioError('invalid-reference', 'keyframe 模式至少需要一张首帧或尾帧图片。')
    }
    for (const frame of [request.firstFrame, request.lastFrame]) {
      if (frame === undefined) continue
      assertLocator({ url: frame, kind: 'image' }, options.allowPrivate === true)
    }
  }
  if (request.mode === 'reference') {
    if (images.length + audios.length + videos.length === 0) {
      throw new StudioError('invalid-reference', 'reference 模式至少需要一个参考素材。')
    }
    if (images.length > model.maxImages) {
      throw new StudioError('invalid-reference', `${label} / ${model.id} 最多接受 ${model.maxImages} 张参考图，收到 ${images.length} 张。`)
    }
    if (audios.length > 3) throw new StudioError('invalid-reference', 'reference 模式最多接受 3 段参考音频。')
    if (videos.length > 1) throw new StudioError('invalid-reference', 'reference 模式最多接受 1 段参考视频。')
    if (videos.length > 0 && !model.supportsVideoReference) {
      throw new StudioError('invalid-reference', `${label} / ${model.id} 不支持参考视频。`)
    }
    if (audios.length > 0 && !model.supportsAudioReference) {
      throw new StudioError('invalid-reference', `${label} / ${model.id} 不支持参考音频。`)
    }
  }
  return model
}

/** Validate one reference locator; private endpoints are allowed only when opted in. */
function assertLocator(reference: { readonly url?: string; readonly kind: MediaReferenceKind }, allowPrivate: boolean): void {
  if (allowPrivate) {
    // A local provider legitimately fetches from localhost/LAN, so only the
    // locator shape is checked; the endpoint opt-in is the trust boundary.
    assertReferenceLocator({ ...reference } as Parameters<typeof assertReferenceLocator>[0])
    return
  }
  assertPublicReference({ ...reference } as Parameters<typeof assertPublicReference>[0])
}
