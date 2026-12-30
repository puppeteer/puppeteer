/**
 * @license
 * Copyright 2022 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {formatJSONAsJS} from '../JSONUtils.js';
import type {LineWriter} from '../LineWriter.js';
import {PuppeteerStringifyExtension} from '../PuppeteerStringifyExtension.js';
import {StepType} from '../Schema.js';
import type {Step, UserFlow} from '../Schema.js';

import {isNavigationStep, isMobileFlow} from './helpers.js';

export class LighthouseStringifyExtension extends PuppeteerStringifyExtension {
  #isProcessingTimespan = false;

  override async beforeAllSteps(
    out: LineWriter,
    flow: UserFlow,
  ): Promise<void> {
    out.appendLine(`import fs from 'fs';`);

    await super.beforeAllSteps(out, flow);

    out.appendLine(
      `const lhApi = await import('lighthouse'); // v10.0.0 or later`,
    );

    const flags = {
      screenEmulation: {
        disabled: true,
      },
    };
    out.appendLine(`const flags = ${formatJSONAsJS(flags, out.getIndent())}`);

    if (isMobileFlow(flow)) {
      out.appendLine(`const config = undefined;`);
    } else {
      out.appendLine('const config = lhApi.desktopConfig;');
    }

    out.appendLine(
      `const lhFlow = await lhApi.startFlow(page, {name: ${formatJSONAsJS(
        flow.title,
        out.getIndent(),
      )}, config, flags});`,
    );
  }

  override async stringifyStep(
    out: LineWriter,
    step: Step,
    flow: UserFlow,
  ): Promise<void> {
    if (step.type === StepType.SetViewport) {
      await super.stringifyStep(out, step, flow);
      return;
    }

    const isNavigation = isNavigationStep(step);

    if (isNavigation) {
      if (this.#isProcessingTimespan) {
        out.appendLine(`await lhFlow.endTimespan();`);
        this.#isProcessingTimespan = false;
      }
      out.appendLine(`await lhFlow.startNavigation();`);
    } else if (!this.#isProcessingTimespan) {
      out.appendLine(`await lhFlow.startTimespan();`);
      this.#isProcessingTimespan = true;
    }

    await super.stringifyStep(out, step, flow);

    if (isNavigation) {
      out.appendLine(`await lhFlow.endNavigation();`);
    }
  }

  override async afterAllSteps(out: LineWriter, flow: UserFlow): Promise<void> {
    if (this.#isProcessingTimespan) {
      out.appendLine(`await lhFlow.endTimespan();`);
    }
    out.appendLine(`const lhFlowReport = await lhFlow.generateReport();`);
    out.appendLine(
      `fs.writeFileSync(import.meta.dirname + '/flow.report.html', lhFlowReport)`,
    );
    await super.afterAllSteps(out, flow);
  }
}
