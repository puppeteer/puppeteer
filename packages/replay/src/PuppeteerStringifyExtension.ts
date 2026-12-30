/**
 * @license
 * Copyright 2022 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {formatJSONAsJS} from './JSONUtils.js';
import type {LineWriter} from './LineWriter.js';
import type {
  ChangeStep,
  ClickStep,
  CloseStep,
  DoubleClickStep,
  EmulateNetworkConditionsStep,
  HoverStep,
  KeyDownStep,
  KeyUpStep,
  NavigateStep,
  ScrollStep,
  SetViewportStep,
  Step,
  StepWithFrame,
  StepWithSelectors,
  UserFlow,
  WaitForElementStep,
  WaitForExpressionStep,
} from './Schema.js';
import {AssertedEventType, StepType} from './Schema.js';
import {
  assertAllStepTypesAreHandled,
  mouseButtonMap,
  selectorToPElementSelector,
} from './SchemaUtils.js';
import {StringifyExtension} from './StringifyExtension.js';

type TargetBrowser = 'chrome' | 'firefox';

export class PuppeteerStringifyExtension extends StringifyExtension {
  #shouldAppendWaitForElementHelper = false;
  #targetBrowser: TargetBrowser;

  constructor(targetBrowser: TargetBrowser = 'chrome') {
    super();
    this.#targetBrowser = targetBrowser;
  }

  override async beforeAllSteps(
    out: LineWriter,
    flow: UserFlow,
  ): Promise<void> {
    out.appendLine(
      "import { Locator, launch } from 'puppeteer'; // v25.0.0 or later",
    );
    out.appendLine('');
    if (this.#targetBrowser === 'firefox') {
      out.appendLine(`const browser = await launch({browser: 'firefox'});`);
    } else {
      out.appendLine('const browser = await launch();');
    }
    out.appendLine('const page = await browser.newPage();');
    out.appendLine(`const timeout = ${flow.timeout || defaultTimeout};`);
    out.appendLine('page.setDefaultTimeout(timeout);');
    out.appendLine('');
    this.#shouldAppendWaitForElementHelper = false;
  }

  override async afterAllSteps(
    out: LineWriter,
    _flow: UserFlow,
  ): Promise<void> {
    out.appendLine('');
    out.appendLine('await browser.close();');
    out.appendLine('');
    if (this.#shouldAppendWaitForElementHelper) {
      for (const line of waitForElementHelper.split('\n')) {
        out.appendLine(line);
      }
    }
  }

  override async stringifyStep(
    out: LineWriter,
    step: Step,
    _flow: UserFlow,
  ): Promise<void> {
    out.appendLine('{').startBlock();
    if (step.timeout !== undefined) {
      out.appendLine(`const timeout = ${step.timeout};`);
    }
    this.#appendContext(out, step);
    const waitForEvents =
      step.assertedEvents && step.type !== StepType.Navigate;
    if (waitForEvents) {
      out.appendLine('const promises = [];');
      out.appendLine('const startWaitingForEvents = () => {').startBlock();
      for (const event of step.assertedEvents!) {
        switch (event.type) {
          case AssertedEventType.Navigation: {
            out.appendLine(
              `promises.push(${
                'frame' in step && step.frame ? 'frame' : 'targetPage'
              }.waitForNavigation());`,
            );
            break;
          }
          default:
            throw new Error(`Event type ${event.type} is not supported`);
        }
      }
      out.endBlock().appendLine('}');
    }

    this.#appendStepType(out, step);

    if (waitForEvents) {
      out.appendLine('await Promise.all(promises);');
    }

    out.endBlock().appendLine('}');
  }

  #appendTarget(out: LineWriter, target: string): void {
    if (target === 'main') {
      out.appendLine('const targetPage = page;');
    } else {
      out.appendLine(
        `const target = await browser.waitForTarget(t => t.url() === ${formatJSONAsJS(
          target,
          out.getIndent(),
        )}, { timeout });`,
      );
      out.appendLine('const targetPage = await target.page();');
      out.appendLine('targetPage.setDefaultTimeout(timeout);');
    }
  }

  #appendFrame(out: LineWriter, path: number[]): void {
    out.appendLine('let frame = targetPage.mainFrame();');
    for (const index of path) {
      out.appendLine(`frame = frame.childFrames()[${index}];`);
    }
  }

  #appendContext(out: LineWriter, step: StepWithFrame): void {
    // TODO fix optional target: should it be main?
    this.#appendTarget(out, step.target || 'main');
    // TODO fix optional frame: should it be required?
    if (step.frame) {
      this.#appendFrame(out, step.frame);
    }
  }

  #appendLocators(
    out: LineWriter,
    step: StepWithSelectors,
    action: () => void,
  ) {
    out.appendLine('await Locator.race([').startBlock();
    out.appendLine(
      step.selectors
        .map(s => {
          return `${
            step.frame ? 'frame' : 'targetPage'
          }.locator(${formatJSONAsJS(
            selectorToPElementSelector(s),
            out.getIndent(),
          )})`;
        })
        .join(',\n'),
    );
    out.endBlock().appendLine('])');
    out.startBlock().appendLine('.setTimeout(timeout)');
    if (step.assertedEvents?.length) {
      out.appendLine(`.on('action', () => startWaitingForEvents())`);
    }
    action();
    out.endBlock();
  }

  #appendClickStep(out: LineWriter, step: ClickStep): void {
    this.#appendLocators(out, step, () => {
      out.appendLine('.click({');
      if (step.duration) {
        out.appendLine(`  delay: ${step.duration},`);
      }
      if (step.button) {
        out.appendLine(`  button: '${mouseButtonMap.get(step.button)}',`);
      }
      out.appendLine('  offset: {');
      out.appendLine(`    x: ${step.offsetX},`);
      out.appendLine(`    y: ${step.offsetY},`);
      out.appendLine('  },');
      out.appendLine('});');
    });
  }

  #appendDoubleClickStep(out: LineWriter, step: DoubleClickStep): void {
    this.#appendLocators(out, step, () => {
      out.appendLine('.click({');
      out.appendLine(`  count: 2,`);
      if (step.duration) {
        out.appendLine(`  delay: ${step.duration},`);
      }
      if (step.button) {
        out.appendLine(`  button: '${mouseButtonMap.get(step.button)}',`);
      }
      out.appendLine('  offset: {');
      out.appendLine(`    x: ${step.offsetX},`);
      out.appendLine(`    y: ${step.offsetY},`);
      out.appendLine('  },');
      out.appendLine('});');
    });
  }

  #appendHoverStep(out: LineWriter, step: HoverStep): void {
    this.#appendLocators(out, step, () => {
      out.appendLine('.hover();');
    });
  }

  #appendChangeStep(out: LineWriter, step: ChangeStep): void {
    this.#appendLocators(out, step, () => {
      out.appendLine(`.fill(${formatJSONAsJS(step.value, out.getIndent())});`);
    });
  }

  #appendEmulateNetworkConditionsStep(
    out: LineWriter,
    step: EmulateNetworkConditionsStep,
  ): void {
    out.appendLine('await targetPage.emulateNetworkConditions({');
    out.appendLine(`  offline: ${!step.download && !step.upload},`);
    out.appendLine(`  downloadThroughput: ${step.download},`);
    out.appendLine(`  uploadThroughput: ${step.upload},`);
    out.appendLine(`  latency: ${step.latency},`);
    out.appendLine('});');
  }

  #appendKeyDownStep(out: LineWriter, step: KeyDownStep): void {
    out.appendLine(
      `await targetPage.keyboard.down(${formatJSONAsJS(
        step.key,
        out.getIndent(),
      )});`,
    );
  }

  #appendKeyUpStep(out: LineWriter, step: KeyUpStep): void {
    out.appendLine(
      `await targetPage.keyboard.up(${formatJSONAsJS(
        step.key,
        out.getIndent(),
      )});`,
    );
  }

  #appendCloseStep(out: LineWriter, _step: CloseStep): void {
    out.appendLine('await targetPage.close()');
  }

  #appendViewportStep(out: LineWriter, step: SetViewportStep): void {
    out.appendLine(
      `await targetPage.setViewport(${formatJSONAsJS(
        {
          width: step.width,
          height: step.height,
        },
        out.getIndent(),
      )})`,
    );
  }

  #appendScrollStep(out: LineWriter, step: ScrollStep): void {
    const x = Number(step.x);
    const y = Number(step.y);
    if ('selectors' in step) {
      this.#appendLocators(out, step, () => {
        out.appendLine(`.scroll({ scrollTop: ${y}, scrollLeft: ${x}});`);
      });
    } else {
      out.appendLine(
        `await targetPage.evaluate((x, y) => { window.scroll(x, y); }, ${x}, ${y})`,
      );
    }
  }

  #appendStepType(out: LineWriter, step: Step): void {
    switch (step.type) {
      case StepType.Click:
        return this.#appendClickStep(out, step);
      case StepType.DoubleClick:
        return this.#appendDoubleClickStep(out, step);
      case StepType.Hover:
        return this.#appendHoverStep(out, step);
      case StepType.Change:
        return this.#appendChangeStep(out, step);
      case StepType.EmulateNetworkConditions:
        return this.#appendEmulateNetworkConditionsStep(out, step);
      case StepType.KeyDown:
        return this.#appendKeyDownStep(out, step);
      case StepType.KeyUp:
        return this.#appendKeyUpStep(out, step);
      case StepType.Close:
        return this.#appendCloseStep(out, step);
      case StepType.SetViewport:
        return this.#appendViewportStep(out, step);
      case StepType.Scroll:
        return this.#appendScrollStep(out, step);
      case StepType.Navigate:
        return this.#appendNavigationStep(out, step);
      case StepType.WaitForElement:
        return this.#appendWaitForElementStep(out, step);
      case StepType.WaitForExpression:
        return this.#appendWaitExpressionStep(out, step);
      case StepType.CustomStep:
        return; // TODO: implement these
      default:
        return assertAllStepTypesAreHandled(step);
    }
  }

  #appendNavigationStep(out: LineWriter, step: NavigateStep): void {
    out.appendLine(
      `await targetPage.goto(${formatJSONAsJS(step.url, out.getIndent())});`,
    );
  }

  #appendWaitExpressionStep(
    out: LineWriter,
    step: WaitForExpressionStep,
  ): void {
    out.appendLine(
      `await ${
        step.frame ? 'frame' : 'targetPage'
      }.waitForFunction(${formatJSONAsJS(
        step.expression,
        out.getIndent(),
      )}, { timeout });`,
    );
  }

  #appendWaitForElementStep(out: LineWriter, step: WaitForElementStep): void {
    this.#shouldAppendWaitForElementHelper = true;
    out.appendLine(
      `await waitForElement(${formatJSONAsJS(step, out.getIndent())}, ${
        step.frame ? 'frame' : 'targetPage'
      }, timeout);`,
    );
  }
}

const defaultTimeout = 5000;

const waitForElementHelper = `async function waitForElement(step, frame, timeout) {
  const {
    count = 1,
    operator = '>=',
    visible = true,
    properties,
    attributes,
  } = step;
  const compFn = {
    '==': (a, b) => a === b,
    '>=': (a, b) => a >= b,
    '<=': (a, b) => a <= b,
  }[operator];
  await waitForFunction(async () => {
    const elements = await querySelectorsAll(step.selectors, frame);
    let matchingCount = elements.length;
    try {
      if (elements.length > 0 && (properties || attributes)) {
        const elementsHandle = await frame.evaluateHandle((...elements) => {
          return elements;
        }, ...elements);
        try {
          matchingCount = await elementsHandle.evaluate(
            (elements, properties, attributes) => {
              return elements.filter((element) => {
                if (
                  attributes &&
                  Object.entries(attributes).some(
                    ([name, value]) => element.getAttribute(name) !== value
                  )
                ) {
                  return false;
                }
                return !properties || isDeepMatch(properties, element);
              }).length;

              function isDeepMatch(a, b) {
                if (a === b) {
                  return true;
                }
                if ((a && !b) || (!a && b)) {
                  return false;
                }
                if (!(a instanceof Object) || !(b instanceof Object)) {
                  return false;
                }
                for (const [key, value] of Object.entries(a)) {
                  if (!isDeepMatch(value, b[key])) {
                    return false;
                  }
                }
                return true;
              }
            },
            properties,
            attributes
          );
        } finally {
          await elementsHandle.dispose();
        }
      }
    } finally {
      await Promise.all(elements.map((element) => element.dispose()));
    }
    return compFn(matchingCount, count) === visible;
  }, timeout);
}

async function querySelectorsAll(selectors, frame) {
  for (const selector of selectors) {
    const result = await querySelectorAll(selector, frame);
    if (result.length) {
      return result;
    }
  }
  return [];
}

async function querySelectorAll(selector, frame) {
  if (!Array.isArray(selector)) {
    selector = [selector];
  }
  if (!selector.length) {
    throw new Error('Empty selector provided to querySelectorAll');
  }
  let elements = [];
  for (let i = 0; i < selector.length; i++) {
    const part = selector[i];
    if (i === 0) {
      elements = await frame.$$(part);
    } else {
      const tmpElements = elements;
      elements = [];
      for (const el of tmpElements) {
        elements.push(...(await el.$$(part)));
      }
    }
    if (elements.length === 0) {
      return [];
    }
    if (i < selector.length - 1) {
      const tmpElements = [];
      for (const el of elements) {
        const newEl = (await el.evaluateHandle(el => el.shadowRoot ? el.shadowRoot : el)).asElement();
        if (newEl) {
          tmpElements.push(newEl);
        }
      }
      elements = tmpElements;
    }
  }
  return elements;
}

async function waitForFunction(fn, timeout) {
  let isActive = true;
  const timeoutId = setTimeout(() => {
    isActive = false;
  }, timeout);
  while (isActive) {
    const result = await fn();
    if (result) {
      clearTimeout(timeoutId);
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Timed out');
}`;
