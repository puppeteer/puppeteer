/**
 * @license
 * Copyright 2022 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {FlowResult, UserFlow as LighthouseUserFlow} from 'lighthouse';

import {PuppeteerRunnerExtension} from '../PuppeteerRunnerExtension.js';
import type {Step, UserFlow} from '../Schema.js';
import {StepType} from '../Schema.js';

import {isMobileFlow, isNavigationStep} from './helpers.js';

export class LighthouseRunnerExtension extends PuppeteerRunnerExtension {
  #isTimespanRunning = false;
  #isNavigationRunning = false;
  #lhFlow?: LighthouseUserFlow;

  async createFlowResult(): Promise<FlowResult> {
    if (!this.#lhFlow) {
      throw new Error('Cannot get flow result before running the flow');
    }
    return await this.#lhFlow.createFlowResult();
  }

  override async beforeAllSteps(flow: UserFlow): Promise<void> {
    await super.beforeAllSteps?.(flow);

    const {startFlow, desktopConfig} = await import('lighthouse');

    let config = undefined;
    if (!isMobileFlow(flow)) {
      config = desktopConfig;
    }

    this.#lhFlow = await startFlow(this.page, {
      config,
      flags: {screenEmulation: {disabled: true}},
      name: flow.title,
    });
  }

  override async beforeEachStep(step: Step, flow?: UserFlow): Promise<void> {
    await super.beforeEachStep?.(step, flow);
    if (step.type === StepType.SetViewport) {
      return;
    }

    if (isNavigationStep(step)) {
      if (this.#isTimespanRunning) {
        await this.#lhFlow!.endTimespan();
        this.#isTimespanRunning = false;
      }
      await this.#lhFlow!.startNavigation();
      this.#isNavigationRunning = true;
    } else if (!this.#isTimespanRunning) {
      await this.#lhFlow!.startTimespan();
      this.#isTimespanRunning = true;
    }
  }

  override async afterEachStep(step: Step, flow?: UserFlow): Promise<void> {
    if (this.#isNavigationRunning) {
      await this.#lhFlow!.endNavigation();
      this.#isNavigationRunning = false;
    }
    await super.afterEachStep?.(step, flow);
  }

  override async afterAllSteps(flow: UserFlow): Promise<void> {
    if (this.#isTimespanRunning) {
      await this.#lhFlow!.endTimespan();
    }
    await super.afterAllSteps?.(flow);
  }
}
