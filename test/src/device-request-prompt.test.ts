/**
 * @license
 * Copyright 2023 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import {getEventListeners} from 'node:events';

import expect from 'expect';
import {TimeoutError} from 'puppeteer';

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
