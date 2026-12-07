/**
 * Terminal-state polling for asynchronous provider tasks.
 *
 * Every vendor exposes the same shape: submit returns a task id, then a status
 * endpoint reports queued/running/finished. Drivers only supply the probe and the
 * message for a terminal failure; cadence, timeout and cancellation live here.
 */

import { StudioError } from '../errors.js'
import type { DriverEnv } from './types.js'

/** What one status probe found. */
export interface PollProbe {
  /** Upstream status, for the timeout message. */
  readonly status: string
  /** True when the task reached its terminal SUCCESS state. */
  readonly done: boolean
  /** Set when the task reached a terminal failure state. */
  readonly failed?: StudioError
}

/** Options for {@link pollUntilDone}. */
export interface PollOptions {
  readonly label: string
  readonly intervalMs: number
  readonly timeoutMs: number
  readonly probe: (attempt: number) => Promise<PollProbe>
}

/**
 * Poll until the task settles, times out, or the caller cancels.
 *
 * The first probe runs after one interval: generation endpoints commonly answer
 * a status of `queued` immediately, and hammering them in the same tick would
 * only waste a request. The timeout is a hard deadline across ALL probes.
 */
export async function pollUntilDone(env: DriverEnv, options: PollOptions): Promise<void> {
  const deadline = Date.now() + options.timeoutMs
  let lastStatus = 'queued'
  let attempt = 0
  for (;;) {
    if (env.signal?.aborted === true) throw new StudioError('cancelled', '请求已取消。')
    if (Date.now() > deadline) {
      throw new StudioError(
        'timeout',
        `${options.label} 等待超时（已等待 ${Math.round(options.timeoutMs / 1000)} 秒，最后状态 ${lastStatus}）。任务可能仍在生成，可稍后重试。`,
        {},
        true,
      )
    }
    await env.sleep(options.intervalMs, env.signal)
    attempt += 1
    const probe = await options.probe(attempt)
    lastStatus = probe.status
    if (probe.failed !== undefined) throw probe.failed
    if (probe.done) return
  }
}
