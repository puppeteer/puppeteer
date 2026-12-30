/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import {stringify} from '../../lib/main.js';

console.log(
  await stringify({
    title: 'Test recording',
    steps: [],
  }),
);
