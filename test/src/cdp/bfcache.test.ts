/**
 * @license
 * Copyright 2023 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import expect from 'expect';
import {PageEvent} from 'puppeteer-core';

import {setupSeparateTestBrowserHooks} from '../mocha-utils.js';
import {attachFrame, waitEvent} from '../utils.js';

describe('BFCache', function () {
  const state = setupSeparateTestBrowserHooks({
    acceptInsecureCerts: true,
  });

  it('can navigate to a BFCached page', async () => {
    const {httpsServer, page} = state;

    page.setDefaultTimeout(3000);

    await page.goto(httpsServer.PREFIX + '/cached/bfcache/index.html');

    await Promise.all([page.waitForNavigation(), page.locator('a').click()]);

    expect(page.url()).toContain('target.html');

    await Promise.all([page.waitForNavigation(), page.goBack()]);

    expect(
      await page.evaluate(() => {
        return document.body.innerText;
      }),
    ).toBe('BFCachednext');
  });

  it('can call a function exposed on a page restored from bfcache', async () => {
    const {httpsServer, page} = state;
    let message = '';
    page.setDefaultTimeout(3000);
    await page.exposeFunction('ping', (msg: string) => {
      message = msg;
    });
    await page.goto(httpsServer.PREFIX + '/cached/bfcache/index.html');

    await page.evaluate(async () => {
      await (window as any).ping('1');
    });
    expect(message).toBe('1');

    await Promise.all([page.waitForNavigation(), page.locator('a').click()]);

    expect(page.url()).toContain('target.html');

    await page.evaluate(async () => {
      await (window as any).ping('2');
    });
    expect(message).toBe('2');

    await Promise.all([page.waitForNavigation(), page.goBack()]);
    await page.evaluate(async () => {
      await (window as any).ping('3');
    });
    expect(message).toBe('3');
    expect(
      await page.evaluate(() => {
        return document.body.innerText;
      }),
    ).toBe('BFCachednext');
  });

  it('can navigate to a BFCached page containing an OOPIF and a worker', async () => {
    const {httpsServer, page} = state;
    page.setDefaultTimeout(3000);
    const [worker1] = await Promise.all([
      waitEvent(page, PageEvent.WorkerCreated),
      page.goto(
        httpsServer.PREFIX + '/cached/bfcache/worker-iframe-container.html',
      ),
    ]);
    expect(await worker1.evaluate('1 + 1')).toBe(2);
    await Promise.all([page.waitForNavigation(), page.locator('a').click()]);

    const [worker2] = await Promise.all([
      waitEvent(page, PageEvent.WorkerCreated),
      page.waitForNavigation(),
      page.goBack(),
    ]);
    expect(await worker2.evaluate('1 + 1')).toBe(2);
  });

  it('can access the OOPIFs of a page restored from bfcache', async () => {
    const {httpsServer, page} = state;
    page.setDefaultTimeout(3000);
    const waitForFrames = async () => {
      const oopif = await page.waitForFrame(frame => {
        return frame.url().endsWith('?depth=1');
      });
      const nestedOopif = await page.waitForFrame(frame => {
        return frame.url().endsWith('?depth=0');
      });
      return [page.mainFrame(), oopif, nestedOopif];
    };
    await page.goto(
      httpsServer.PREFIX + '/cached/bfcache/nested-iframes.html?depth=2',
    );
    await waitForFrames();

    await page.goto(httpsServer.PREFIX + '/cached/bfcache/target.html');
    // The frames of this page should not stay in the frame tree.
    for (const prefix of [
      httpsServer.PREFIX,
      httpsServer.CROSS_PROCESS_PREFIX,
    ]) {
      await attachFrame(page, 'frame', prefix + '/cached/bfcache/target.html');
    }
    expect(page.frames()).toHaveLength(3);

    await Promise.all([page.waitForNavigation(), page.goBack()]);
    const frames = await waitForFrames();
    expect(page.frames()).toEqual(expect.arrayContaining(frames));
    expect(page.frames()).toHaveLength(3);
    expect(frames[1]!.parentFrame()).toBe(frames[0]);
    expect(frames[2]!.parentFrame()).toBe(frames[1]);
    expect(
      await Promise.all(
        frames.map(frame => {
          return frame.evaluate(() => {
            return location.search;
          });
        }),
      ),
    ).toEqual(['?depth=2', '?depth=1', '?depth=0']);
  });
});
