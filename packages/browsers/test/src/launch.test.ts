/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';
import os from 'node:os';
import path from 'node:path';

import {launch, type Process} from '../../lib/main.js';

describe('launch', () => {
  let browsers: Process[] = [];

  afterEach(async () => {
    await Promise.all(
      browsers.map(browser => {
        return browser.close();
      }),
    );
  });

  it('should close all browsers when the Node process receives a signal', async () => {
    browsers = Array.from({length: 3}, () => {
      return launch({
        executablePath: process.execPath,
        args: ['-e', 'setInterval(() => {}, 1000)'],
      });
    });

    process.emit('SIGTERM', 'SIGTERM');

    await Promise.all(
      browsers.map(browser => {
        return browser.hasClosed();
      }),
    );
  });

  it('should call onExit and settle hasClosed() if the process fails to spawn', async () => {
    let onExitCalls = 0;
    const browser = launch({
      executablePath: path.join(os.tmpdir(), 'puppeteer-missing-browser'),
      onExit: async () => {
        onExitCalls++;
      },
    });

    await assert.rejects(
      browser.waitForLineOutput(/DevTools listening on (.*)/),
      /Failed to launch the browser process/,
    );
    await browser.hasClosed();
    await browser.close();
    assert.strictEqual(onExitCalls, 1);
  });
});
