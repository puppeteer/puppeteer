/**
 * @license
 * Copyright 2022 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type {JsonObject} from '@angular-devkit/core';

import type {TestRunner} from '../../schematics/utils/types.js';

export type PuppeteerBuilderOptions = JsonObject & {
  tsConfig?: string;
  testRunner: TestRunner;
  devServerTarget: string;
  port: number | null;
  baseUrl: string | null;
};
