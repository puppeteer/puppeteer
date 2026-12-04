/**
 * @license
 * Copyright 2024 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import expect from 'expect';

import {getTestState, launch, setupTestBrowserHooks} from './mocha-utils.js';
import {html, waitForFileExistence} from './utils.js';

describe('Download', () => {
  setupTestBrowserHooks();
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'downloads-'));
  });

  afterEach(async () => {
    await rm(tempDir, {recursive: true, force: true});
  });

  describe('Browser.createBrowserContext', () => {
    it('should download to configured location', async () => {
      const {browser, server} = await getTestState({
        skipContextCreation: true,
      });

      using context = await browser.createBrowserContext({
        downloadBehavior: {
          policy: 'allow',
          downloadPath: tempDir,
        },
      });
      const page = await context.newPage();
      await page.goto(server.PREFIX + '/download.html');
      await page.click('#download');
      await waitForFileExistence(join(tempDir, 'download.txt'));
    });
    it('should not download to location', async () => {
      const {browser, server} = await getTestState({
        skipContextCreation: true,
      });

      using context = await browser.createBrowserContext({
        downloadBehavior: {
          policy: 'deny',
          downloadPath: '/tmp',
        },
      });
      const page = await context.newPage();
      await page.goto(server.PREFIX + '/download.html');
      await page.click('#download');
      await expect(
        waitForFileExistence(join(tempDir, 'download.txt')),
      ).rejects.toThrow();
    });
    it('should navigate after a download', async () => {
      const {browser, server} = await getTestState({
        skipContextCreation: true,
      });

      using context = await browser.createBrowserContext({
        downloadBehavior: {
          policy: 'allow',
          downloadPath: tempDir,
        },
      });
      server.setRoute('/attachment', (_req, res) => {
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Content-Disposition', 'attachment; filename=file.txt');
        res.end('AABBCCDD');
      });
      const page = await context.newPage();
      await page.goto(server.EMPTY_PAGE);
      await page.setContent(
        html`<a href="${server.PREFIX}/attachment">file</a>`,
      );
      await page.click('a');
      await waitForFileExistence(join(tempDir, 'file.txt'));
      const response = await page.goto(server.EMPTY_PAGE);
      expect(response!.ok()).toBe(true);
      expect(page.url()).toBe(server.EMPTY_PAGE);
    });
  });

  describe('Puppeteer.launch', () => {
    it('should download to configured location in the default context', async () => {
      const {browser, server, close} = await launch(
        {
          downloadBehavior: {
            policy: 'allow',
            downloadPath: tempDir,
          },
        },
        {createPage: false},
      );

      try {
        const page = await browser.newPage();
        await page.goto(server.PREFIX + '/download.html');
        await page.click('#download');
        await waitForFileExistence(join(tempDir, 'download.txt'));
      } finally {
        await close();
      }
    });
  });
});
