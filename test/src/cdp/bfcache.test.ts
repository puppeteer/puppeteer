/**
 * @license
 * Copyright 2023 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type {ServerResponse} from 'node:http';

import expect from 'expect';
import {PageEvent, TimeoutError} from 'puppeteer-core';
import type {Frame} from 'puppeteer-core/internal/api/Frame.js';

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

  it('should wait for the network requests of a restored page', async () => {
    const {httpsServer, page} = state;
    page.setDefaultTimeout(3000);
    const responses: ServerResponse[] = [];
    const startDelayedRequest = async (frame: Frame, path: string) => {
      httpsServer.setRoute(path, (_req, res) => {
        responses.push(res);
      });
      await Promise.all([
        httpsServer.waitForRequest(path),
        frame.evaluate(path => {
          void fetch(path);
        }, path),
      ]);
    };

    await page.goto(httpsServer.PREFIX + '/cached/bfcache/index.html');
    await startDelayedRequest(page.mainFrame(), '/delayed-1');
    const iframe = await attachFrame(page, 'frame', httpsServer.EMPTY_PAGE);
    await startDelayedRequest(iframe, '/delayed-2');
    await Promise.all([page.waitForNavigation(), page.locator('a').click()]);
    await page.waitForNetworkIdle({idleTime: 100});

    await Promise.all([page.waitForNavigation(), page.goBack()]);
    for (const response of responses) {
      await expect(
        page.waitForNetworkIdle({idleTime: 100, timeout: 500}),
      ).rejects.toThrow(TimeoutError);

      const requestFinished = waitEvent(page, PageEvent.RequestFinished);
      response.end();
      await requestFinished;
    }
    await page.waitForNetworkIdle({idleTime: 100});
  });
});
