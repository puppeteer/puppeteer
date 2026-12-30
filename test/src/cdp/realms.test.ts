/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert';
import path from 'node:path';

import expect from 'expect';
import type {JSHandle} from 'puppeteer-core/internal/api/JSHandle.js';

import {setupSeparateTestBrowserHooks} from '../mocha-utils.js';

const EXTENSION_PATH = path.join(
  import.meta.dirname,
  '../../assets/simple-extension',
);

const EXTENSION_WITH_EXCEPTION_PATH = path.join(
  import.meta.dirname,
  '../../assets/extension-with-exception',
);

describe('extension realms', function () {
  const state = setupSeparateTestBrowserHooks(
    {
      enableExtensions: true,
    },
    {createContext: false},
  );

  it('should include content script realms', async () => {
    const {browser, server} = state;

    const page = await browser.newPage();
    const {id: extId} = await browser.installExtension(EXTENSION_PATH);
    await browser.waitForTarget(target => {
      return target.url().includes(extId);
    });

    await page.goto(server.EMPTY_PAGE);

    const realms = page.extensionRealms();
    expect(realms.length).toBeGreaterThanOrEqual(1);

    let realm;
    for (realm of realms) {
      const extension = realm.extension();

      assert(extension, 'there should always be an extension');
      if (extension.id === extId) {
        break;
      }
    }

    expect(realm).toBeDefined();
  });

  it('realm should return extension that created it', async () => {
    const {browser, server} = state;

    const page = await browser.newPage();
    const installed = await browser.installExtension(EXTENSION_PATH);
    const extId = installed.id;
    await browser.waitForTarget(target => {
      return target.url().includes(extId);
    });

    await page.goto(server.EMPTY_PAGE);
    const realms = page.extensionRealms();

    let realm;
    for (realm of realms) {
      const extension = realm.extension();

      assert(extension, 'there should always be an extension');
      if (extension.id === extId) {
        break;
      }
    }
    assert(realm, 'realm should be defined');

    const extension = realm.extension();
    assert(extension, 'realm should be defined');
    expect(extension).toBe(installed);
  });

  it('should evaluate in content script realms', async () => {
    const {browser, server} = state;

    const page = await browser.newPage();
    const {id: extId} = await browser.installExtension(EXTENSION_PATH);
    await browser.waitForTarget(target => {
      return target.url().includes(extId);
    });

    await page.goto(server.EMPTY_PAGE);
    const realms = page.extensionRealms();

    let contentScriptRealm;
    for (contentScriptRealm of realms) {
      const extension = contentScriptRealm.extension();

      assert(extension, 'there should always be an extension');
      if (extension.id === extId) {
        break;
      }
    }
    assert(contentScriptRealm, 'realm should be defined');

    const isContentScript = await contentScriptRealm!.evaluate(() => {
      return (globalThis as any).thisIsTheContentScript;
    });
    expect(isContentScript).toBe(true);

    const isContentScriptInMain = await page.evaluate(() => {
      return (globalThis as any).thisIsTheContentScript;
    });

    expect(isContentScriptInMain).toBeUndefined();
  });

  it('should expose exceptions from content scripts via a moved handle', async () => {
    const {browser, server} = state;

    const page = await browser.newPage();
    await browser.installExtension(EXTENSION_WITH_EXCEPTION_PATH);
    await page.goto(server.EMPTY_PAGE);

    const handlePromise = new Promise<JSHandle | undefined>(resolve => {
      page.once('exception', exception => {
        resolve(exception.handle()?.move());
      });
    });
    await page.evaluate(() => {
      window.dispatchEvent(new Event('throw-from-content-script'));
    });
    using handle = await handlePromise;
    expect(handle).toBeDefined();
    expect(
      await handle!.evaluate(error => {
        return (error as Error).message;
      }),
    ).toBe('from-content-script');
  });
});
