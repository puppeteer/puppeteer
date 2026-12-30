/**
 * @license
 * Copyright 2023 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {statSync} from 'node:fs';

import expect from 'expect';
import type {Target} from 'puppeteer-core/internal/api/Target.js';
import type {ConsoleMessage} from 'puppeteer-core/internal/common/ConsoleMessage.js';

import {getTestState, setupTestBrowserHooks} from '../mocha-utils.js';
import {getUniqueVideoFilePlaceholder, waitEvent} from '../utils.js';

describe('Prerender', function () {
  setupTestBrowserHooks();

  it('can navigate to a prerendered page via input', async () => {
    const {page, server} = await getTestState();
    await page.goto(server.PREFIX + '/prerender/index.html');

    using button = await page.waitForSelector('button');
    await button?.click();

    using link = await page.waitForSelector('a');
    await Promise.all([page.waitForNavigation(), link?.click()]);
    expect(
      await page.evaluate(() => {
        return document.querySelector('div')?.innerText;
      }),
    ).toBe('true');
  });

  it('updates the main URL and attaches existing cross-origin frames on activation', async () => {
    const {page, server} = await getTestState();
    const childURL = server.CROSS_PROCESS_PREFIX + '/child.html';
    const target = server.PREFIX + '/prerender/target.html';
    server.setRoute('/prerender/target.html', (_, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.setHeader('Supports-Loading-Mode', 'prerender-cross-origin-frames');
      res.end(`<iframe src="${childURL}"></iframe>`);
    });
    server.setRoute('/child.html', (_, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end(`<script>
        if (document.prerendering) {
          fetch('/ready');
          document.addEventListener('prerenderingchange', () => fetch('/active'));
        }
      </script>`);
    });
    await page.goto(server.PREFIX + '/prerender/index.html');
    const main = page.mainFrame();
    await Promise.all([server.waitForRequest('/ready'), page.click('button')]);
    await Promise.all([
      server.waitForRequest('/active'),
      page.waitForNavigation(),
      page.click('a'),
    ]);
    expect(page.mainFrame()).toBe(main);
    expect(page.url()).toBe(target);
    const child = await page.waitForFrame(childURL);
    expect(main.childFrames()).toEqual([child]);
    expect(
      await child.evaluate(() => {
        return location.href;
      }),
    ).toBe(childURL);
  });

  it('reports the prerender target and keeps the page when it activates', async () => {
    const {page, server, browser} = await getTestState();
    await page.goto(server.PREFIX + '/prerender/index.html');
    const initialTarget = page.target();

    const prerenderTargetPromise = waitEvent<Target>(
      browser,
      'targetcreated',
      target => {
        return target.subtype() === 'prerender';
      },
    );
    using button = await page.waitForSelector('button');
    await button?.click();
    const prerenderTarget = await prerenderTargetPromise;

    expect(prerenderTarget.type()).toBe('page');
    const tabTarget = initialTarget.parent()!;
    expect(prerenderTarget.parent()).toBe(tabTarget);
    expect(tabTarget.url()).toBe(server.PREFIX + '/prerender/index.html');
    expect(browser.targets()).toContain(prerenderTarget);
    await expect(prerenderTarget.page()).resolves.toBeNull();
    await expect(prerenderTarget.asPage()).rejects.toThrow(
      'Cannot create a page for a prerender target.',
    );

    const changedTargetPromise = waitEvent<Target>(
      browser,
      'targetchanged',
      target => {
        return target === prerenderTarget;
      },
    );
    using link = await page.waitForSelector('a');
    await Promise.all([page.waitForNavigation(), link?.click()]);
    await changedTargetPromise;

    expect(prerenderTarget.subtype()).toBeUndefined();
    expect(page.target()).toBe(prerenderTarget);
    expect(tabTarget.url()).toBe(server.PREFIX + '/prerender/target.html');
    await expect(prerenderTarget.page()).resolves.toBe(page);
    await expect(prerenderTarget.parent()!.page()).resolves.toBe(page);
    expect(browser.targets()).not.toContain(initialTarget);
  });

  it('can take an accessibility snapshot after the page activates', async () => {
    const {page, server} = await getTestState();
    await page.goto(server.PREFIX + '/prerender/index.html');

    await page.click('button');
    await Promise.all([page.waitForNavigation(), page.click('a')]);
    expect(
      await page.evaluate(() => {
        return document.querySelector('div')?.innerText;
      }),
    ).toBe('true');

    const snapshot = await page.accessibility.snapshot();
    expect(snapshot!.children).toContainEqual(
      expect.objectContaining({
        role: 'heading',
        name: 'Is this page prerendered?',
      }),
    );
  });

  it('reports metrics after the page activates', async () => {
    const {page, server} = await getTestState();
    await page.goto(server.PREFIX + '/prerender/index.html');

    await page.click('button');
    await Promise.all([page.waitForNavigation(), page.click('a')]);
    expect(
      await page.evaluate(() => {
        return document.querySelector('div')?.innerText;
      }),
    ).toBe('true');

    const metrics = await page.metrics();
    expect(metrics.Nodes).toBeGreaterThan(0);
    expect(metrics.LayoutCount).toBeGreaterThan(0);
  });

  it('reports log entries from before and after the page activates', async () => {
    const {page, server} = await getTestState();
    server.setRoute('/prerender/target.html', (_, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end(`<script>
        new Image().src = '/missing-while-prerendering.png';
        document.addEventListener('prerenderingchange', () => {
          new Image().src = '/missing-after-activation.png';
        });
      </script>`);
    });
    const waitForLogEntry = (path: string) => {
      return waitEvent<ConsoleMessage>(page, 'console', message => {
        return message.location().url === server.PREFIX + path;
      });
    };
    const logEntries = Promise.all([
      waitForLogEntry('/missing-while-prerendering.png'),
      waitForLogEntry('/missing-after-activation.png'),
    ]);
    await page.goto(server.PREFIX + '/prerender/index.html');

    await Promise.all([
      server.waitForRequest('/missing-while-prerendering.png'),
      page.click('button'),
    ]);
    await Promise.all([page.waitForNavigation(), page.click('a')]);
    await logEntries;
  });

  it('keeps the settings of the page after the page activates', async () => {
    const {page, server} = await getTestState();
    server.setCSP('/prerender/target.html', "default-src 'none'");
    await page.setBypassCSP(true);
    await page.setDragInterception(true);
    await page.goto(server.PREFIX + '/prerender/index.html');

    await page.click('button');
    await Promise.all([page.waitForNavigation(), page.click('a')]);
    // The script that adds the element only runs without the CSP.
    expect(
      await page.evaluate(() => {
        return document.querySelector('div')?.innerText;
      }),
    ).toBe('true');

    using heading = await page.waitForSelector('h1');
    await heading!.evaluate(element => {
      element.draggable = true;
    });
    const data = await heading!.drag({x: 1, y: 1});
    expect(data).toBeDefined();
  });

  it('keeps bypassing service workers after the page activates', async () => {
    const {page, server} = await getTestState();
    await page.setBypassServiceWorker(true);
    await page.goto(server.PREFIX + '/prerender/index.html');

    await page.click('button');
    await Promise.all([page.waitForNavigation(), page.click('a')]);
    expect(
      await page.evaluate(() => {
        return document.querySelector('div')?.innerText;
      }),
    ).toBe('true');

    await page.goto(server.PREFIX + '/serviceworkers/fetch/sw.html');
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    const response = await page.reload();
    expect(response!.fromServiceWorker()).toBe(false);
  });

  it('can navigate to a prerendered page via Locator', async () => {
    const {page, server} = await getTestState();
    const timeout = 5000;
    for (let i = 0; i < 3; i++) {
      {
        const targetPage = page;
        await targetPage.goto(server.PREFIX + '/prerender/declarative.html');
      }
      {
        const targetPage = page;
        const promises: Array<Promise<any>> = [];
        const startWaitingForEvents = () => {
          promises.push(targetPage.waitForNavigation());
        };
        await targetPage
          .locator('a')
          .setTimeout(timeout)
          .on('action', () => {
            return startWaitingForEvents();
          })
          .click();
        await Promise.all(promises);
      }
      expect(
        await page.evaluate(() => {
          return document.querySelector('div')?.innerText;
        }),
      ).toBe('true');
    }
  });

  it('can navigate to a prerendered page via Puppeteer', async () => {
    const {page, server} = await getTestState();
    await page.goto(server.PREFIX + '/prerender/index.html');

    using button = await page.waitForSelector('button');
    await button?.click();

    await page.goto(server.PREFIX + '/prerender/target.html');
    expect(
      await page.evaluate(() => {
        return document.querySelector('div')?.innerText;
      }),
    ).toBe('false');
  });

  describe('via frame', () => {
    it('can navigate to a prerendered page via input', async () => {
      const {page, server} = await getTestState();
      await page.goto(server.PREFIX + '/prerender/index.html');

      using button = await page.waitForSelector('button');
      await button?.click();

      const mainFrame = page.mainFrame();
      using link = await mainFrame.waitForSelector('a');
      await Promise.all([mainFrame.waitForNavigation(), link?.click()]);
      expect(mainFrame).toBe(page.mainFrame());
      expect(
        await mainFrame.evaluate(() => {
          return document.querySelector('div')?.innerText;
        }),
      ).toBe('true');
      expect(mainFrame).toBe(page.mainFrame());
    });

    it('can navigate to a prerendered page via Puppeteer', async () => {
      const {page, server} = await getTestState();
      await page.goto(server.PREFIX + '/prerender/index.html');

      using button = await page.waitForSelector('button');
      await button?.click();

      const mainFrame = page.mainFrame();
      await mainFrame.goto(server.PREFIX + '/prerender/target.html');
      expect(
        await mainFrame.evaluate(() => {
          return document.querySelector('div')?.innerText;
        }),
      ).toBe('false');
      expect(mainFrame).toBe(page.mainFrame());
    });
  });

  it('can screencast', async () => {
    using file = getUniqueVideoFilePlaceholder();

    const {page, server} = await getTestState();

    const recorder = await page.screencast({
      path: file.filename,
      scale: 0.5,
      crop: {width: 100, height: 100, x: 0, y: 0},
      speed: 0.5,
    });

    await page.goto(server.PREFIX + '/prerender/index.html');

    using button = await page.waitForSelector('button');
    await button?.click();

    using link = await page.locator('a').waitHandle();
    await Promise.all([page.waitForNavigation(), link.click()]);
    using input = await page.locator('input').waitHandle();
    await input.type('ab', {delay: 100});

    await recorder.stop();

    expect(statSync(file.filename).size).toBeGreaterThan(0);
  });

  describe('with network requests', () => {
    it('can receive requests from the prerendered page', async () => {
      const {page, server} = await getTestState();

      const urls: string[] = [];
      page.on('request', request => {
        urls.push(request.url());
      });

      await page.goto(server.PREFIX + '/prerender/index.html');
      using button = await page.waitForSelector('button');
      await button?.click();
      const mainFrame = page.mainFrame();
      using link = await mainFrame.waitForSelector('a');
      await Promise.all([mainFrame.waitForNavigation(), link?.click()]);
      expect(mainFrame).toBe(page.mainFrame());
      expect(
        await mainFrame.evaluate(() => {
          return document.querySelector('div')?.innerText;
        }),
      ).toBe('true');
      expect(mainFrame).toBe(page.mainFrame());
      expect(
        urls.find(url => {
          return url.endsWith('prerender/target.html');
        }),
      ).toBeTruthy();
      expect(
        urls.find(url => {
          return url.includes('prerender/index.html');
        }),
      ).toBeTruthy();
      expect(
        urls.find(url => {
          return url.includes('prerender/target.html?fromPrerendered');
        }),
      ).toBeTruthy();
    });
  });

  describe('with emulation', () => {
    it('can configure viewport for prerendered pages', async () => {
      const {page, server} = await getTestState();
      await page.setViewport({
        width: 300,
        height: 400,
      });
      await page.goto(server.PREFIX + '/prerender/index.html');
      using button = await page.waitForSelector('button');
      await button?.click();
      using link = await page.waitForSelector('a');
      await Promise.all([page.waitForNavigation(), link?.click()]);
      const result = await page.evaluate(() => {
        return {
          width: document.documentElement.clientWidth,
          height: document.documentElement.clientHeight,
          dpr: window.devicePixelRatio,
        };
      });
      expect({
        width: result.width,
        height: result.height,
      }).toStrictEqual({
        width: 300 * result.dpr,
        height: 400 * result.dpr,
      });
    });
  });
});
