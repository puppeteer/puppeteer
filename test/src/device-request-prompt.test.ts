/**
 * @license
 * Copyright 2023 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import {getEventListeners} from 'node:events';

import expect from 'expect';
import {TimeoutError} from 'puppeteer';
import {CdpPage} from 'puppeteer-core/internal/cdp/Page.js';
import {TargetCloseError} from 'puppeteer-core/internal/common/Errors.js';
import sinon from 'sinon';

import {setupSeparateTestBrowserHooks} from './mocha-utils.js';

describe('device request prompt', function () {
  const state = setupSeparateTestBrowserHooks({
    args: ['--enable-features=WebBluetoothNewPermissionsBackend'],
    acceptInsecureCerts: true,
  });

  // Bug: #11072
  it('does not crash', async function () {
    this.timeout(1_000);

    const {page, httpsServer} = state;

    await page.goto(httpsServer.EMPTY_PAGE);

    await expect(
      page.waitForDevicePrompt({
        timeout: 10,
      }),
    ).rejects.toThrow(TimeoutError);
  });

  it('rejects concurrent waits on page close and removes listeners', async function () {
    const {page} = state;
    if (!(page instanceof CdpPage)) {
      this.skip();
    }
    const controller = new AbortController();
    const waits = [1, 2].map(() => {
      return page.waitForDevicePrompt({timeout: 0, signal: controller.signal});
    });
    const results = Promise.allSettled(waits);
    const watchdog = setTimeout(() => {
      return controller.abort();
    }, 2_000);
    try {
      await page.evaluate(() => {
        return 1;
      });
      await page.close();
      const outcomes = await results;
      for (const outcome of outcomes) {
        expect(outcome.status).toBe('rejected');
        if (outcome.status === 'rejected') {
          expect(outcome.reason).toBeInstanceOf(TargetCloseError);
        }
      }
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    } finally {
      clearTimeout(watchdog);
      controller.abort();
    }
  });

  it('preserves an abort that happens before page close', async function () {
    const {page} = state;
    const controller = new AbortController();
    const reason = new Error('aborted first');
    const result = page.waitForDevicePrompt({
      timeout: 0,
      signal: controller.signal,
    });
    const outcome = Promise.allSettled([result]);
    await page.evaluate(() => {
      return 1;
    });
    controller.abort(reason);
    await page.close();
    expect((await outcome)[0]).toEqual({status: 'rejected', reason});
  });

  it('continues waiting when a worker detaches', async function () {
    const {page} = state;
    if (!(page instanceof CdpPage)) {
      this.skip();
    }
    const controller = new AbortController();
    const reason = new Error('finished waiting');
    const result = page.waitForDevicePrompt({
      timeout: 0,
      signal: controller.signal,
    });
    const outcome = Promise.allSettled([result]);
    try {
      await page.evaluate(() => {
        (globalThis as any).testWorker = new Worker(
          URL.createObjectURL(new Blob([''], {type: 'text/javascript'})),
        );
      });
      const destroyed = new Promise<void>(resolve => {
        page.once('workerdestroyed', () => {
          return resolve();
        });
      });
      await page.evaluate(() => {
        return (globalThis as any).testWorker.terminate();
      });
      await destroyed;
      controller.abort(reason);
      expect((await outcome)[0]).toEqual({status: 'rejected', reason});
      const next = new AbortController();
      const nextResult = page.waitForDevicePrompt({signal: next.signal});
      next.abort(reason);
      await expect(nextResult).rejects.toBe(reason);
    } finally {
      controller.abort();
    }
  });

  it('preserves abort when enabling device access fails later', async function () {
    const {page} = state;
    if (!(page instanceof CdpPage)) {
      this.skip();
    }
    let rejectEnable!: (error: Error) => void;
    const enable = new Promise<void>((_resolve, reject) => {
      rejectEnable = reject;
    });
    const send = sinon.stub(page._client(), 'send').callThrough();
    send.withArgs('DeviceAccess.enable').returns(enable as never);
    const controller = new AbortController();
    const reason = new Error('abort first');
    const result = page.waitForDevicePrompt({signal: controller.signal});
    const outcome = Promise.allSettled([result]);
    controller.abort(reason);
    rejectEnable(new Error('enable failed'));
    expect((await outcome)[0]).toEqual({status: 'rejected', reason});
  });

  it('can be aborted', async function () {
    const {page} = state;

    const abortController = new AbortController();
    const task = page.waitForDevicePrompt({
      signal: abortController.signal,
    });

    abortController.abort();
    await expect(task).rejects.toThrow(/aborted/);
  });

  it('rejects immediately when the signal is already aborted', async function () {
    const {page} = state;

    await expect(
      page.waitForDevicePrompt({signal: AbortSignal.abort(), timeout: 1000}),
    ).rejects.toThrow(/aborted/);
  });

  it('removes the abort listener once the wait settles', async function () {
    const {page} = state;

    const abortController = new AbortController();
    await expect(
      page.waitForDevicePrompt({
        signal: abortController.signal,
        timeout: 10,
      }),
    ).rejects.toThrow(TimeoutError);

    expect(getEventListeners(abortController.signal, 'abort')).toHaveLength(0);
  });
});
