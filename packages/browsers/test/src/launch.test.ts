/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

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
});
