/**
 * @license
 * Copyright 2022 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import expect from 'expect';
import type {CdpBrowser} from 'puppeteer-core/internal/cdp/Browser.js';

import {setupSeparateTestBrowserHooks} from '../mocha-utils.js';
import {attachFrame, detachFrame, navigateFrame, waitEvent} from '../utils.js';

describe('TargetManager', () => {
  // We start a new browser instance for this test because we need the
  // --site-per-process flag.
  const state = setupSeparateTestBrowserHooks(
    {
      args: ['--site-per-process'],
    },
    {
      createPage: false,
    },
  );

  // CDP-specific test.
  it('should handle targets', async () => {
    const {server, context, browser} = state;

    const targetManager = (browser as CdpBrowser)._targetManager();

    const initialTargetCount = targetManager.getAvailableTargets().size;
    // There could be an conditional extra prerender target.
    expect(initialTargetCount === 3 || initialTargetCount === 4).toBeTruthy();

    expect(await context.pages()).toHaveLength(0);
    expect(targetManager.getAvailableTargets().size).toBe(initialTargetCount);

    const page = await context.newPage();
    expect(await context.pages()).toHaveLength(1);
    expect(targetManager.getAvailableTargets().size).toBe(
      initialTargetCount + 2,
    );

    await page.goto(server.EMPTY_PAGE);
    expect(await context.pages()).toHaveLength(1);
    expect(targetManager.getAvailableTargets().size).toBe(
      initialTargetCount + 2,
    );

    // attach a local iframe.
    let framePromise = page.waitForFrame(frame => {
      return frame.url().endsWith('/empty.html');
    });
    await attachFrame(page, 'frame1', server.EMPTY_PAGE);
    await framePromise;
    expect(await context.pages()).toHaveLength(1);
    expect(targetManager.getAvailableTargets().size).toBe(
      initialTargetCount + 2,
    );
    expect(page.frames()).toHaveLength(2);

    // // attach a remote frame iframe.
    framePromise = page.waitForFrame(frame => {
      return frame.url() === server.CROSS_PROCESS_PREFIX + '/empty.html';
    });
    await attachFrame(
      page,
      'frame2',
      server.CROSS_PROCESS_PREFIX + '/empty.html',
    );
    await framePromise;
    expect(await context.pages()).toHaveLength(1);
    expect(targetManager.getAvailableTargets().size).toBe(
      initialTargetCount + 3,
    );
    expect(page.frames()).toHaveLength(3);

    framePromise = page.waitForFrame(frame => {
      return frame.url() === server.CROSS_PROCESS_PREFIX + '/empty.html';
    });
    await attachFrame(
      page,
      'frame3',
      server.CROSS_PROCESS_PREFIX + '/empty.html',
    );
    await framePromise;
    expect(await context.pages()).toHaveLength(1);
    expect(targetManager.getAvailableTargets().size).toBe(
      initialTargetCount + 4,
    );
    expect(page.frames()).toHaveLength(4);
  });

  it('should keep waiting when an OOP iframe becomes a normal iframe', async () => {
    const {server, context} = state;
    const page = await context.newPage();
    await page.goto(server.EMPTY_PAGE);
    const frame = await attachFrame(
      page,
      'frame1',
      server.CROSS_PROCESS_PREFIX + '/empty.html',
    );

    const ready = waitEvent(page, 'console');
    const button = frame.waitForSelector('button');
    const result = frame.waitForFunction(() => {
      console.log('polling');
      return document.querySelector('button')?.textContent;
    });
    await ready;
    const [element, text] = await Promise.all([
      button,
      result,
      navigateFrame(page, 'frame1', server.PREFIX + '/input/button.html'),
    ]);
    const label = await element?.evaluate(el => {
      return el.textContent;
    });
    expect(label).toBe('Click target');
    expect(await text.jsonValue()).toBe('Click target');
  });

  it('should reject pending waits when an OOP iframe is removed', async () => {
    const {server, context} = state;
    const page = await context.newPage();
    await page.goto(server.EMPTY_PAGE);
    const frame = await attachFrame(
      page,
      'frame1',
      server.CROSS_PROCESS_PREFIX + '/empty.html',
    );

    await Promise.all([
      expect(
        frame.waitForSelector('button', {timeout: 0}),
      ).rejects.toMatchObject({
        cause: {message: 'waitForFunction failed: frame got detached.'},
      }),
      detachFrame(page, 'frame1'),
    ]);
  });
});
