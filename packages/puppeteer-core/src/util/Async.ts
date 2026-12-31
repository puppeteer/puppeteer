/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {TimeoutError} from '../common/Errors.js';

import {Deferred} from './Deferred.js';
import {DisposableStack, disposeSymbol} from './disposable.js';

/**
 * Converts an aborted `AbortSignal`'s reason into an `Error`, attaching
 * `cause` on a best-effort basis without masking frozen, sealed, or
 * throwing-getter reasons.
 *
 * @internal
 */
export function abortError(signal: AbortSignal, cause?: Error): Error {
  const {reason} = signal;
  if (reason instanceof Error) {
    if (cause !== undefined) {
      try {
        if (reason.cause === undefined) {
          reason.cause = cause;
        }
      } catch {
        // The caller-provided reason may be frozen, sealed, have a
        // non-writable `cause`, or define a throwing `cause` getter.
      }
    }
    return reason;
  }
  return cause !== undefined
    ? new Error(reason as string | undefined, {cause})
    : new Error(reason as string | undefined);
}

/**
 * Combines multiple optional `AbortSignal`s into a single signal.
 *
 * @internal
 */
export function combineSignals(
  ...signals: Array<AbortSignal | undefined>
): AbortSignal | undefined {
  const active: AbortSignal[] = [];
  for (const signal of signals) {
    if (signal) {
      active.push(signal);
    }
  }
  if (active.length === 0) {
    return undefined;
  }
  if (active.length === 1) {
    return active[0];
  }
  return AbortSignal.any(active);
}

/**
 * Creates a scoped `AbortController` linked to an optional `outerSignal`.
 *
 * @internal
 */
export function scopedAbort(outerSignal?: AbortSignal): {
  readonly controller: AbortController;
  readonly signal: AbortSignal;
  [disposeSymbol](): void;
} {
  const controller = new AbortController();
  const signal = outerSignal
    ? AbortSignal.any([outerSignal, controller.signal])
    : controller.signal;
  return {
    controller,
    signal,
    [disposeSymbol]() {
      controller.abort();
    },
  };
}

/**
 * Registers a one-shot `abort` listener on `signal` and returns a `Disposable`.
 *
 * @internal
 */
export function onAbort(
  signal: AbortSignal | undefined,
  listener: () => void,
): Disposable {
  signal?.addEventListener('abort', listener, {once: true});
  return {
    [disposeSymbol]() {
      signal?.removeEventListener('abort', listener);
    },
  };
}

/**
 * Resolves after `ms` milliseconds, or rejects immediately if `signal` aborts.
 * Always clears the timer on completion or abort.
 *
 * @internal
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(abortError(signal));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timerId);
      reject(abortError(signal!));
    };
    const timerId = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, {once: true});
  });
}

function invokeTask<T>(
  task: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  try {
    return task(signal);
  } catch (error) {
    return Promise.reject(error);
  }
}

/**
 * Runs `tasks` concurrently with a child `AbortSignal` derived from
 * `outerSignal`. As soon as the first task settles (or `outerSignal` aborts),
 * the child signal is aborted so every losing task cleans up its listeners,
 * timers, and nested races.
 *
 * Each task is invoked synchronously before returning so event listeners
 * registered by tasks are attached immediately.
 *
 * @internal
 */
export async function race<T>(
  tasks: Array<(signal: AbortSignal) => Promise<T>>,
  outerSignal?: AbortSignal,
  cause?: Error,
): Promise<T> {
  if (outerSignal?.aborted) {
    throw abortError(outerSignal, cause);
  }
  using stack = new DisposableStack();
  using scope = scopedAbort(outerSignal);

  const promises: Array<Promise<T>> = [];
  if (outerSignal) {
    promises.push(
      new Promise<never>((_, reject) => {
        stack.use(
          onAbort(outerSignal, () => {
            reject(abortError(outerSignal, cause));
          }),
        );
      }),
    );
  }
  for (const task of tasks) {
    if (outerSignal?.aborted) {
      break;
    }
    promises.push(invokeTask(task, scope.signal));
  }
  // Prevent losing branches that reject on abort from surfacing as unhandled.
  for (const promise of promises) {
    promise.catch(() => {});
  }
  return await Deferred.race(promises);
}

/**
 * Races `task` against an optional timeout (`timeout > 0`) and an optional
 * `AbortSignal`. Passing `timeout: 0` or `undefined` disables the timer.
 *
 * @internal
 */
export function raceWithTimeoutAndSignal<T>(
  task: (signal: AbortSignal) => Promise<T>,
  options: {
    timeout?: number;
    signal?: AbortSignal;
    cause?: Error;
  } = {},
): Promise<T> {
  const {timeout: ms, signal, cause} = options;
  const tasks: Array<(signal: AbortSignal) => Promise<T>> = [task];
  if (ms !== undefined && ms !== 0 && Number.isFinite(ms)) {
    tasks.push(async raceSignal => {
      if (ms > 0) {
        await sleep(ms, raceSignal);
      }
      throw new TimeoutError(`Timed out after waiting ${ms}ms`, {cause});
    });
  }
  return race(tasks, signal, cause);
}
