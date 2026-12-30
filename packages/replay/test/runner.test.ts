/**
 * @license
 * Copyright 2022 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';
import path from 'node:path';
import {describe, it, before, beforeEach, afterEach, after} from 'node:test';

import {TestServer} from '@pptr/testserver';
import type {Browser, Page} from 'puppeteer';
import puppeteer from 'puppeteer';

import {PuppeteerRunnerExtension} from '../src/PuppeteerRunnerExtension.js';
import {createRunner} from '../src/Runner.js';
import {RunnerExtension} from '../src/RunnerExtension.js';
import {AssertedEventType, StepType} from '../src/Schema.js';
import type {Step, UserFlow} from '../src/Schema.js';

async function createServers() {
  const resources = path.join(process.cwd(), 'test', 'resources');
  const httpServer = await TestServer.create(resources);
  const httpsServer = await TestServer.createHTTPS(resources);

  return {httpServer, httpsServer};
}

describe('Runner', () => {
  let browser: Browser;
  let page: Page;
  let httpServer: TestServer;
  let httpsServer: TestServer;
  let OOPIF_PREFIX: string;

  before(async () => {
    const servers = await createServers();
    httpServer = servers.httpServer;
    httpsServer = servers.httpsServer;
    OOPIF_PREFIX = `http://oopifdomain:${httpServer.port}`;
    const headless = process.env['PUPPETEER_HEADFUL'] !== 'true';
    browser = await puppeteer.launch({
      headless,
      args: ['--site-per-process', '--host-rules=MAP oopifdomain 127.0.0.1'],
    });
  });

  beforeEach(async () => {
    page = await browser.newPage();
  });

  afterEach(async () => {
    await page.close();
  });

  after(async () => {
    await browser.close();
    await httpServer.stop();
    await httpsServer.stop();
  });

  it('should run an empty flow using Puppeteer', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
  });

  it('should run return true when all the steps are run', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [],
      },
      new PuppeteerRunnerExtension(browser, page),
    );

    const isFinished = await runner.run();

    assert.ok(isFinished);
  });

  it('should navigate to the right URL', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/empty.html`,
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
    assert.strictEqual(page.url(), `${httpServer.PREFIX}/empty.html`);
  });

  it('should be able to replay mouse click steps', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/main.html`,
          },
          {
            type: StepType.Click,
            button: 'primary',
            selectors: ['#test'],
            offsetX: 1,
            offsetY: 1,
          },
          {
            type: StepType.Click,
            button: 'auxiliary',
            selectors: ['#test'],
            offsetX: 1,
            offsetY: 1,
          },
          {
            type: StepType.Click,
            button: 'secondary',
            selectors: ['#test'],
            offsetX: 1,
            offsetY: 1,
          },
          {
            type: StepType.Click,
            button: 'back',
            selectors: ['#test'],
            offsetX: 1,
            offsetY: 1,
          },
          {
            type: StepType.Click,
            button: 'forward',
            selectors: ['#test'],
            offsetX: 1,
            offsetY: 1,
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
    assert.ok(
      await page.evaluate(() => {
        const context = window as unknown as {
          buttonClicks: number[];
        };
        return (
          context.buttonClicks[0] === 0 &&
          context.buttonClicks[1] === 1 &&
          context.buttonClicks[2] === 2 &&
          context.buttonClicks[3] === 3 &&
          context.buttonClicks[4] === 4
        );
      }),
    );
  });

  it('should be able to replay click steps on SVG elements', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/svg.html`,
          },
          {
            type: StepType.Click,
            selectors: ['svg > path'],
            offsetX: 150,
            offsetY: 150,
          },
          {
            type: StepType.Click,
            selectors: ['svg'],
            offsetX: 1,
            offsetY: 1,
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
  });

  it('should be able to click elements inside invisible parents', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/invisible-parent.html`,
          },
          {
            type: StepType.Click,
            selectors: ['.parent > .child'],
            offsetX: 1,
            offsetY: 1,
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
  });

  it('should throw an error if an element is not found', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/checkbox.html`,
          },
          {
            type: StepType.Click,
            selectors: [['.not-found']],
            offsetX: 1,
            offsetY: 1,
            timeout: 300,
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    let error;
    try {
      await runner.run();
    } catch (err) {
      error = err;
    }
    assert(error instanceof Error, 'runner did not throw as expected');
  });

  it('should be able to replay click steps on checkboxes', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/checkbox.html`,
          },
          {
            type: StepType.Click,
            selectors: ['input'],
            offsetX: 1,
            offsetY: 1,
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
    assert.ok(
      await page.evaluate(() => {
        return document.querySelector('input')?.checked;
      }),
    );
  });

  it('should be able to replay keyboard events', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/input.html`,
          },
          {
            type: StepType.KeyDown,
            target: 'main',
            key: 'Tab',
          },
          {
            type: StepType.KeyUp,
            target: 'main',
            key: 'Tab',
          },
          {
            type: StepType.KeyDown,
            target: 'main',
            key: '1',
          },
          {
            type: StepType.KeyUp,
            target: 'main',
            key: '1',
          },
          {
            type: StepType.KeyDown,
            target: 'main',
            key: 'Tab',
          },
          {
            type: StepType.KeyUp,
            target: 'main',
            key: 'Tab',
          },
          {
            type: StepType.KeyDown,
            target: 'main',
            key: '2',
          },
          {
            type: StepType.KeyUp,
            target: 'main',
            key: '2',
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
    const value = await page.$eval('#log', e => {
      return (e as HTMLElement).innerText.trim();
    });
    assert.strictEqual(value, ['one:1', 'two:2'].join('\n'));
  });

  it('should be able to replay events on select', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/select.html`,
          },
          {
            type: StepType.Change,
            target: 'main',
            selectors: ['aria/Select'],
            value: 'O2',
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
    const value = await page.$eval('#select', e => {
      return (e as HTMLSelectElement).value;
    });
    assert.strictEqual(value, 'O2');
  });

  it('should close the select dropdown after the click + change', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/select.html`,
          },
          {
            type: StepType.Click,
            target: 'main',
            selectors: ['aria/Select'],
            offsetX: 1,
            offsetY: 1,
          },
          {
            type: StepType.Change,
            target: 'main',
            selectors: ['aria/Select'],
            value: 'O2',
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
    const value = await page.$eval('#select', e => {
      return (e as HTMLSelectElement).value;
    });
    assert.strictEqual(value, 'O2');
    // Unfortunately, there is no way to assert that the select dropdown is
    // opened or closed (AFAIK). So this behaviour needs to be checked visually
    // in headful mode or we need to have screenshot tests.
  });

  it('should be able to replay change events on non-text inputs', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/input.html`,
          },
          {
            type: StepType.Change,
            target: 'main',
            selectors: ['#color'],
            value: '#333333',
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
    const value = await page.$eval('#color', e => {
      return (e as HTMLSelectElement).value;
    });
    assert.strictEqual(value, '#333333');
  });

  it('should be able to override the value in text inputs that have a value already', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/input.html`,
          },
          {
            type: StepType.Change,
            target: 'main',
            selectors: ['#prefilled'],
            value: 'cba',
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
    const value = await page.$eval('#prefilled', e => {
      return (e as HTMLSelectElement).value;
    });
    assert.strictEqual(value, 'cba');
  });

  it('should be able to override the value in text inputs that are partially prefilled', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/input.html`,
          },
          {
            type: StepType.Change,
            target: 'main',
            selectors: ['#partially-prefilled'],
            value: 'abcdef',
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
    const value = await page.$eval('#partially-prefilled', e => {
      return (e as HTMLSelectElement).value;
    });
    assert.strictEqual(value, 'abcdef');
  });

  it('should be able to replay viewport change', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/select.html`,
          },
          {
            type: StepType.SetViewport,
            width: 800,
            height: 600,
            isLandscape: false,
            isMobile: false,
            deviceScaleFactor: 1,
            hasTouch: false,
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
    assert.strictEqual(
      await page.evaluate(() => {
        return window.visualViewport?.width;
      }),
      800,
    );
    assert.strictEqual(
      await page.evaluate(() => {
        return window.visualViewport?.height;
      }),
      600,
    );
  });

  it('should be able to replay scroll events', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/scroll.html`,
          },
          {
            type: StepType.SetViewport,
            width: 800,
            height: 600,
            isLandscape: false,
            isMobile: false,
            deviceScaleFactor: 1,
            hasTouch: false,
          },
          {
            type: StepType.Scroll,
            target: 'main',
            selectors: ['body > div:nth-child(1)'],
            x: 0,
            y: 40,
          },
          {
            type: StepType.Scroll,
            target: 'main',
            x: 40,
            y: 40,
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
    assert.strictEqual(
      await page.evaluate(() => {
        return window.pageXOffset;
      }),
      40,
    );
    assert.strictEqual(
      await page.evaluate(() => {
        return window.pageYOffset;
      }),
      40,
    );
    assert.strictEqual(
      await page.evaluate(() => {
        return document.querySelector('#overflow')?.scrollTop;
      }),
      40,
    );
    assert.strictEqual(
      await page.evaluate(() => {
        return document.querySelector('#overflow')?.scrollLeft;
      }),
      0,
    );
  });

  it('should be able to scroll into view when needed', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [
          {
            type: StepType.SetViewport,
            width: 800,
            height: 600,
            isLandscape: false,
            isMobile: false,
            deviceScaleFactor: 1,
            hasTouch: false,
          },
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/scroll-into-view.html`,
          },
          {
            type: StepType.Click,
            selectors: [['button']],
            offsetX: 1,
            offsetY: 1,
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
    assert.strictEqual(
      await page.evaluate(() => {
        return document.querySelector('button')?.innerText;
      }),
      'clicked',
    );
  });

  it('should be able to replay ARIA selectors on inputs', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/form.html`,
          },
          {
            type: StepType.SetViewport,
            width: 800,
            height: 600,
            isLandscape: false,
            isMobile: false,
            deviceScaleFactor: 1,
            hasTouch: false,
          },
          {
            type: StepType.Click,
            target: 'main',
            selectors: ['aria/Name:'],
            offsetX: 1,
            offsetY: 1,
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
    assert.strictEqual(
      await page.evaluate(() => {
        return document.activeElement?.id;
      }),
      'name',
    );
  });

  it('should be able to replay text selectors', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/main.html`,
          },
          {
            type: StepType.SetViewport,
            width: 800,
            height: 600,
            isLandscape: false,
            isMobile: false,
            deviceScaleFactor: 1,
            hasTouch: false,
          },
          {
            type: StepType.Click,
            target: 'main',
            selectors: ['text/Inp'],
            offsetX: 1,
            offsetY: 1,
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
    assert.strictEqual(
      await page.evaluate(() => {
        return document.activeElement?.id;
      }),
      'input',
    );
  });

  describe('waitForElement', async () => {
    it('should work', async () => {
      const runner = await createRunner(
        {
          title: 'test',
          steps: [
            {
              type: StepType.Navigate,
              url: `${httpServer.PREFIX}/shadow-dynamic.html`,
            },
            {
              type: StepType.WaitForElement,
              selectors: [['custom-element', 'button']],
            },
          ],
        },
        new PuppeteerRunnerExtension(browser, page),
      );
      await runner.run();
    });
    it('should work with operators', async () => {
      const runner = await createRunner(
        {
          title: 'test',
          steps: [
            {
              type: StepType.Navigate,
              url: `${httpServer.PREFIX}/shadow-dynamic.html`,
            },
            {
              type: StepType.WaitForElement,
              selectors: [['custom-element', 'button']],
            },
            {
              type: StepType.Click,
              target: 'main',
              selectors: [['custom-element', 'button']],
              offsetX: 1,
              offsetY: 1,
            },
            {
              type: StepType.WaitForElement,
              selectors: [['custom-element', 'button']],
              operator: '>=',
              count: 2,
            },
          ],
        },
        new PuppeteerRunnerExtension(browser, page),
      );
      await runner.run();
      assert.strictEqual(
        await page.evaluate(() => {
          return document.querySelectorAll('custom-element').length;
        }),
        2,
      );
    });
    it('should count only elements matching the requested attributes and properties', async () => {
      await page.setContent(`
        <button class="item" data-ready="yes" data-stage="done"></button>
        <button class="item" data-ready="yes" data-stage="pending"></button>
        <button class="item" data-ready="no" data-stage="done"></button>
      `);

      const type = StepType.WaitForElement;
      const selectors = ['.item'];
      const attributes = {'data-ready': 'yes'};
      const properties = {dataset: {stage: 'done'}};
      const runner = await createRunner(
        {
          title: 'count matching elements',
          timeout: 500,
          steps: [
            {type, selectors, count: 3, operator: '=='},
            {type, selectors, count: 2, operator: '==', attributes},
            {type, selectors, count: 2, operator: '>=', properties},
            {
              type,
              selectors,
              count: 1,
              operator: '==',
              attributes,
              properties,
            },
            {
              type,
              selectors,
              count: 1,
              operator: '<=',
              attributes,
              properties,
            },
            {
              type,
              selectors,
              count: 0,
              operator: '==',
              attributes: {'data-ready': 'missing'},
            },
          ],
        },
        new PuppeteerRunnerExtension(browser, page),
      );

      assert.ok(await runner.run());
    });

    it('should succeed when the inverted filter count is different', async () => {
      await page.setContent(`
        <button class="item" data-ready="yes"></button>
        <button class="item" data-ready="no"></button>
      `);

      const runner = await createRunner(
        {
          title: 'invert a different matching count',
          timeout: 500,
          steps: [
            {
              type: StepType.WaitForElement,
              selectors: ['.item'],
              operator: '==',
              count: 0,
              visible: false,
              attributes: {'data-ready': 'yes'},
            },
          ],
        },
        new PuppeteerRunnerExtension(browser, page),
      );
      await runner.run();
    });

    it('should time out when the inverted filter count is equal', async () => {
      await page.setContent(`
        <button class="item" data-ready="yes"></button>
        <button class="item" data-ready="no"></button>
      `);

      const runner = await createRunner(
        {
          title: 'invert an equal matching count',
          timeout: 500,
          steps: [
            {
              type: StepType.WaitForElement,
              selectors: ['.item'],
              operator: '==',
              count: 1,
              visible: false,
              attributes: {'data-ready': 'yes'},
            },
          ],
        },
        new PuppeteerRunnerExtension(browser, page),
      );
      await assert.rejects(runner.run(), /waitForElement timed out/);
    });

    it('should count zero elements when no selector finds any', async () => {
      await page.setContent('<button></button>');
      const runner = await createRunner(
        {
          title: 'count zero selector hits',
          timeout: 500,
          steps: [
            {
              type: StepType.WaitForElement,
              selectors: ['.not-present'],
              operator: '==',
              count: 0,
              attributes: {'data-ready': 'yes'},
            },
          ],
        },
        new PuppeteerRunnerExtension(browser, page),
      );
      await runner.run();
    });

    it('should work with hidden', async () => {
      const runner = await createRunner(
        {
          title: 'test',
          steps: [
            {
              type: StepType.Navigate,
              url: `${httpServer.PREFIX}/shadow-dynamic.html`,
            },
            {
              type: StepType.WaitForElement,
              selectors: [['custom-element', 'button']],
              visible: false,
              properties: {
                className: 'test',
              },
            },
          ],
        },
        new PuppeteerRunnerExtension(browser, page),
      );
      await runner.run();
    });
    it('should work with properties and attributes', async () => {
      const runner = await createRunner(
        {
          title: 'test',
          steps: [
            {
              type: StepType.Navigate,
              url: `${httpServer.PREFIX}/shadow-dynamic.html`,
            },
            {
              type: StepType.WaitForElement,
              selectors: [['custom-element', 'button']],
              properties: {
                className: 'unknown',
              },
              attributes: {
                class: 'unknown',
              },
            },
          ],
        },
        new PuppeteerRunnerExtension(browser, page),
      );
      await runner.run();
    });
  });

  it('should be able to waitForExpression', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/shadow-dynamic.html`,
          },
          {
            type: StepType.Click,
            target: 'main',
            selectors: [['custom-element', 'button']],
            offsetX: 1,
            offsetY: 1,
          },
          {
            type: StepType.WaitForExpression,
            target: 'main',
            expression:
              'document.querySelectorAll("custom-element").length === 2',
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
    assert.strictEqual(
      await page.evaluate(() => {
        return document.querySelectorAll('custom-element').length;
      }),
      2,
    );
  });

  it('should be able to replay actions with popups', async () => {
    const runner = await createRunner({
      title: 'test',
      steps: [
        {
          type: StepType.Navigate,
          url: `${httpServer.PREFIX}/main.html`,
          assertedEvents: [
            {
              title: '',
              type: AssertedEventType.Navigation,
              url: `${httpServer.PREFIX}/main.html`,
            },
          ],
        },
        {
          type: StepType.Click,
          selectors: [['aria/Open Popup'], ['#popup']],
          target: 'main',
          offsetX: 1,
          offsetY: 1,
        },
        {
          type: StepType.Click,
          selectors: [['aria/Button in Popup'], ['body > button']],
          target: `${httpServer.PREFIX}/popup.html`,
          offsetX: 1,
          offsetY: 1,
        },
        {
          type: StepType.Close,
          target: `${httpServer.PREFIX}/popup.html`,
        },
      ],
    });
    await runner.run();
  });

  it('should run an empty flow using provided Puppeteer', async () => {
    const runner = await createRunner(
      {
        title: 'test',
        steps: [],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
  });

  it('should run an empty flow auto-imported Puppeteer', async () => {
    const runner = await createRunner({
      title: 'test',
      steps: [],
    });
    await runner.run();
  });

  it('should run all extension hooks', async () => {
    class DummyExtension implements RunnerExtension {
      #log: string[] = [];

      getLog(): string {
        return this.#log.join(',');
      }

      async beforeAllSteps(): Promise<void> {
        this.#log.push('beforeAll');
      }

      async beforeEachStep(step: Step, flow: UserFlow): Promise<void> {
        this.#log.push('beforeStep' + flow.steps.indexOf(step));
      }

      async runStep(step: Step, flow: UserFlow): Promise<void> {
        this.#log.push('runStep' + flow.steps.indexOf(step));
      }

      async afterEachStep(step: Step, flow: UserFlow): Promise<void> {
        this.#log.push('afterStep' + flow.steps.indexOf(step));
      }

      async afterAllSteps(): Promise<void> {
        this.#log.push('afterAll');
      }
    }
    const extension = new DummyExtension();
    const runner = await createRunner(
      {
        title: 'test',
        steps: [{type: StepType.CustomStep, name: 'step1', parameters: {}}],
      },
      extension,
    );
    assert.strictEqual(await runner.run(), true);
    assert.strictEqual(
      extension.getLog(),
      'beforeAll,beforeStep0,runStep0,afterStep0,afterAll',
    );
    await runner.runBeforeAllSteps();
    await runner.runAfterAllSteps();
    assert.strictEqual(
      extension.getLog(),
      'beforeAll,beforeStep0,runStep0,afterStep0,afterAll,beforeAll,afterAll',
    );
  });

  it('should record interactions with OOPIFs', async () => {
    const runner = await createRunner(
      {
        title: 'Test Recording',
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/oopif.html`,
            assertedEvents: [
              {
                title: '',
                type: AssertedEventType.Navigation,
                url: `${httpServer.PREFIX}/oopif.html`,
              },
            ],
          },
          {
            type: StepType.Click,
            target: `${OOPIF_PREFIX}/iframe1.html`,
            selectors: [['aria/To iframe 2'], ['body > a']],
            offsetX: 1,
            offsetY: 1,
            assertedEvents: [
              {
                type: AssertedEventType.Navigation,
                title: '',
                url: `${OOPIF_PREFIX}/iframe2.html`,
              },
            ],
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
    const frame = page.frames().find(frame => {
      return frame.url() === `${OOPIF_PREFIX}/iframe2.html`;
    });
    assert.ok(frame, 'Frame that the target page navigated to is not found');
  });

  it('should replay navigations from local from to OOPIF', async () => {
    const runner = await createRunner(
      {
        title: 'Test Recording',
        timeout: 3000,
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/local-to-oopif.html`,
            assertedEvents: [
              {
                title: '',
                type: AssertedEventType.Navigation,
                url: `${httpServer.PREFIX}/local-to-oopif.html`,
              },
            ],
          },
          {
            type: StepType.Click,
            frame: [0],
            selectors: [['aria/To iframe 2']],
            offsetX: 1,
            offsetY: 1,
            assertedEvents: [
              {
                type: AssertedEventType.Navigation,
                title: '',
                url: `${OOPIF_PREFIX}/iframe2.html`,
              },
            ],
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
    const frame = page.waitForFrame(frame => {
      return frame.url() === `${OOPIF_PREFIX}/iframe2.html`;
    });
    assert.ok(frame, 'Frame that the target page navigated to is not found');
  });

  it('should replay hovers', async () => {
    const runner = await createRunner(
      {
        title: 'Test Recording',
        timeout: 3000,
        steps: [
          {
            type: StepType.Navigate,
            url: `${httpServer.PREFIX}/main.html`,
            assertedEvents: [
              {
                title: '',
                type: AssertedEventType.Navigation,
                url: `${httpServer.PREFIX}/main.html`,
              },
            ],
          },
          {
            type: StepType.Hover,
            target: 'main',
            selectors: [['#hover-button']],
          },
        ],
      },
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.run();
    assert.ok(
      await page.evaluate(() => {
        return document.getElementById('hover-button')?.textContent;
      }),
      'Hovered',
    );
  });

  it('should replay individual steps', async () => {
    const runner = await createRunner(
      new PuppeteerRunnerExtension(browser, page),
    );
    await runner.runStep({
      type: StepType.Navigate as const,
      url: `${httpServer.PREFIX}/main.html`,
      assertedEvents: [
        {
          title: '',
          type: AssertedEventType.Navigation,
          url: `${httpServer.PREFIX}/main.html`,
        },
      ],
    });
    await runner.runStep({
      type: StepType.Hover as const,
      selectors: [['#hover-button']],
    });
    assert.ok(
      await page.evaluate(() => {
        return document.getElementById('hover-button')?.textContent;
      }),
      'Hovered',
    );
  });

  describe('abort', () => {
    it('should abort execution of remaining steps', async () => {
      class AbortAfterFirstStepExtension extends RunnerExtension {
        ranSteps = 0;
        #abortFn?: () => void;

        setAbortFn(abortFn: () => void) {
          this.#abortFn = abortFn;
        }

        override async runStep(step: Step, flow: UserFlow) {
          if (flow.steps.indexOf(step) === 0) {
            this.#abortFn?.();
          }

          await super.runStep(step, flow);
          this.ranSteps++;
        }
      }
      const extension = new AbortAfterFirstStepExtension();
      const runner = await createRunner(
        {
          title: 'test',
          steps: [
            {type: StepType.CustomStep, name: 'step1', parameters: {}},
            {type: StepType.CustomStep, name: 'step2', parameters: {}},
            {type: StepType.CustomStep, name: 'step3', parameters: {}},
          ],
        },
        extension,
      );
      extension.setAbortFn(() => {
        return runner.abort();
      });

      await runner.run();

      assert.strictEqual(extension.ranSteps, 1);
    });

    it('should run afterAllSteps if the execution is aborted', async () => {
      class AbortAfterFirstStepExtension extends RunnerExtension {
        isAfterAllStepsRan = false;
        #abortFn?: () => void;

        setAbortFn(abortFn: () => void) {
          this.#abortFn = abortFn;
        }

        override async runStep(step: Step, flow: UserFlow) {
          if (flow.steps.indexOf(step) === 0) {
            this.#abortFn?.();
          }

          await super.runStep(step, flow);
        }

        override async afterAllSteps() {
          this.isAfterAllStepsRan = true;
        }
      }
      const extension = new AbortAfterFirstStepExtension();
      const runner = await createRunner(
        {
          title: 'test',
          steps: [
            {type: StepType.CustomStep, name: 'step1', parameters: {}},
            {type: StepType.CustomStep, name: 'step2', parameters: {}},
            {type: StepType.CustomStep, name: 'step3', parameters: {}},
          ],
        },
        extension,
      );
      extension.setAbortFn(() => {
        return runner.abort();
      });

      await runner.run();

      assert.ok(extension.isAfterAllStepsRan);
    });

    it('should return false when the execution is aborted before all the steps are executed', async () => {
      class AbortAfterFirstStepExtension extends RunnerExtension {
        #abortFn?: () => void;

        setAbortFn(abortFn: () => void) {
          this.#abortFn = abortFn;
        }

        override async runStep(step: Step, flow: UserFlow) {
          if (flow.steps.indexOf(step) === 0) {
            this.#abortFn?.();
          }

          await super.runStep(step, flow);
        }
      }
      const extension = new AbortAfterFirstStepExtension();
      const runner = await createRunner(
        {
          title: 'test',
          steps: [
            {type: StepType.CustomStep, name: 'step1', parameters: {}},
            {type: StepType.CustomStep, name: 'step2', parameters: {}},
            {type: StepType.CustomStep, name: 'step3', parameters: {}},
          ],
        },
        extension,
      );
      extension.setAbortFn(() => {
        return runner.abort();
      });

      const isFinished = await runner.run();

      assert.strictEqual(isFinished, false);
    });
  });
});
