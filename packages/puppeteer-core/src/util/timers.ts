/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * The longest delay supported by `setTimeout` and `setInterval` (about 24.8
 * days). A longer one, such as `Infinity`, fires almost immediately.
 *
 * @internal
 */
export const MAX_TIMER_DELAY = 2 ** 31 - 1;
