/**
 * @license
 * Copyright 2022 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {LineWriter} from './LineWriter.js';
import type {Step, UserFlow} from './Schema.js';
import {StringifyExtension} from './StringifyExtension.js';

/**
 * Stringifies a user flow to JSON with source maps.
 *
 * You probably want to strip the source map because not all
 * parsers support comments in JSON.
 */
export class JSONStringifyExtension extends StringifyExtension {
  override async beforeAllSteps(
    out: LineWriter,
    flow: UserFlow,
  ): Promise<void> {
    const copy = {
      ...flow,
      steps: undefined,
    };
    // Stringify top-level attributes.
    const text = JSON.stringify(copy, null, out.getIndent());
    const lines = text.split('\n');
    lines.pop();
    lines[lines.length - 1] += ',';
    lines.push(out.getIndent() + `"steps": [`);
    out.appendLine(lines.join('\n')).startBlock().startBlock();
  }

  override async afterAllSteps(out: LineWriter): Promise<void> {
    out
      .endBlock()
      .endBlock()
      .appendLine(out.getIndent() + `]`)
      .appendLine('}');
  }

  override async stringifyStep(
    out: LineWriter,
    step: Step,
    flow?: UserFlow,
  ): Promise<void> {
    const stepText = JSON.stringify(step, null, out.getIndent());
    if (!flow) {
      out.appendLine(stepText);
      return;
    }
    const separator =
      flow.steps.lastIndexOf(step) === flow.steps.length - 1 ? '' : ',';
    out.appendLine(stepText + separator);
  }
}
