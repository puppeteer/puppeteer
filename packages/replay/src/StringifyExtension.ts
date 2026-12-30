/**
 * @license
 * Copyright 2022 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {LineWriter} from './LineWriter.js';
import type {Step, UserFlow} from './Schema.js';

export class StringifyExtension {
  async beforeAllSteps?(_out: LineWriter, _flow: UserFlow): Promise<void> {}
  async afterAllSteps?(_out: LineWriter, _flow: UserFlow): Promise<void> {}
  async beforeEachStep?(
    _out: LineWriter,
    _step: Step,
    _flow?: UserFlow,
  ): Promise<void> {}
  async stringifyStep(
    _out: LineWriter,
    _step: Step,
    _flow?: UserFlow,
  ): Promise<void> {}
  async afterEachStep?(
    _out: LineWriter,
    _step: Step,
    _flow?: UserFlow,
  ): Promise<void> {}
}
