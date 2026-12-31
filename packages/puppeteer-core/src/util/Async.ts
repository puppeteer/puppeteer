/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {disposeSymbol} from './disposable.js';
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
