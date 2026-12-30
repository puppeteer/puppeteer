/**
 * @license
 * Copyright 2022 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {UserFlow, Step} from './Schema.js';

export class RunnerExtension {
  async beforeAllSteps?(_flow?: UserFlow): Promise<void> {}
  async afterAllSteps?(_flow?: UserFlow): Promise<void> {}
  async beforeEachStep?(_step: Step, _flow?: UserFlow): Promise<void> {}
  async runStep(_step: Step, _flow?: UserFlow): Promise<void> {}
  async afterEachStep?(_step: Step, _flow?: UserFlow): Promise<void> {}
}
