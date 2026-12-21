/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import path from 'node:path';

import expect from 'expect';
import {TimeoutError} from 'puppeteer';
import type {Browser} from 'puppeteer-core/internal/api/Browser.js';
import type {Page} from 'puppeteer-core/internal/api/Page.js';
import type {Target} from 'puppeteer-core/internal/api/Target.js';
import type {WebWorker} from 'puppeteer-core/internal/api/WebWorker.js';

import {setupSeparateTestBrowserHooks} from '../mocha-utils.js';
import {waitEvent} from '../utils.js';

const extensionPath = path.join(
  import.meta.dirname,
  '..',
  '..',
  'assets',
  'tab-discard-extension',
);

declare const globalThis: {
  discardTab(url: string): Promise<void>;
  reloadTab(url: string): Promise<void>;
  closeTabs(url: string): Promise<void>;
};

describe('Discarded tabs', function () {
  const state = setupSeparateTestBrowserHooks(
    {
      enableExtensions: true,
    },
    {createContext: false},
  );

  let extensionWorker: WebWorker;
  const openPages: Page[] = [];
  const discardedUrls: string[] = [];

  before(async () => {
    const {browser} = state;
    const {id: extensionId} = await browser.installExtension(extensionPath);
    const workerTarget = await browser.waitForTarget(target => {
      return (
        target.type() === 'service_worker' && target.url().includes(extensionId)
      );
    });
    extensionWorker = (await workerTarget.worker())!;
  });

  afterEach(async () => {
    await Promise.all(
      openPages.splice(0).map(page => {
        return page.isClosed() ? undefined : page.close();
      }),
    );
    // Close the tabs that are still discarded. They have no page to close.
    await Promise.all(
      discardedUrls.splice(0).map(url => {
        return extensionWorker.evaluate(url => {
          return globalThis.closeTabs(url);
        }, url);
      }),
    );
  });

  async function newPage(browser: Browser, url: string): Promise<Page> {
    const page = await browser.newPage();
    openPages.push(page);
    await page.goto(url);
    return page;
  }

  /**
   * Opens a page in a tab, and opens a second tab, because Chrome does not
   * discard the active tab. Returns the page and its tab target.
   */
  async function openBackgroundTab(
    url: string,
  ): Promise<{page: Page; activePage: Page; tabTarget: Target}> {
    const {browser} = state;
    const page = await newPage(browser, url);
    const activePage = await newPage(browser, state.server.EMPTY_PAGE);
    return {page, activePage, tabTarget: page.target().parent()!};
  }

  async function discard(tabTarget: Target, url: string): Promise<void> {
    discardedUrls.push(url);
    await Promise.all([
      waitEvent<Target>(state.browser, 'targetchanged', target => {
        return target === tabTarget && target.isUnloaded();
      }),
      extensionWorker.evaluate(url => {
        return globalThis.discardTab(url);
      }, url),
    ]);
  }

  it('should report a discarded tab as unloaded', async () => {
    const {browser, server} = state;
    const url = `${server.EMPTY_PAGE}?discard`;
    const {page, tabTarget} = await openBackgroundTab(url);
    expect(tabTarget.isUnloaded()).toBe(false);
    expect(page.target().isUnloaded()).toBe(false);

    const pageClosed = waitEvent(page, 'close');
    await discard(tabTarget, url);
    await pageClosed;

    expect(tabTarget.isUnloaded()).toBe(true);
    expect(tabTarget.subtype()).toBe('unloaded');
    expect(tabTarget.url()).toBe(url);
    expect(browser.targets()).toContain(tabTarget);
    await expect(tabTarget.page()).resolves.toBeNull();
    await expect(tabTarget.asPage()).rejects.toThrow(
      'The tab target has no page.',
    );
    const pages = await browser.pages();
    expect(pages).not.toContain(page);
    expect(
      pages.map(page => {
        return page.url();
      }),
    ).not.toContain(url);
  });

  it('should connect to a browser with a discarded tab', async () => {
    const {browser, server, puppeteer} = state;
    const url = `${server.EMPTY_PAGE}?connect`;
    const {tabTarget} = await openBackgroundTab(url);
    await discard(tabTarget, url);

    // Disposing a connected browser disconnects it.
    using remoteBrowser = await puppeteer.connect({
      browserWSEndpoint: browser.wsEndpoint(),
      protocol: browser.protocol,
    });
    const remoteTab = remoteBrowser.targets().find(target => {
      return target.isUnloaded();
    });
    expect(remoteTab?.type()).toBe('tab');
    expect(remoteTab?.url()).toBe(url);
    await expect(remoteTab!.page()).resolves.toBeNull();
  });

  it('should give a new page to a discarded tab that loads again', async () => {
    const {browser, server} = state;
    const url = `${server.EMPTY_PAGE}?reload`;
    const {page, tabTarget} = await openBackgroundTab(url);
    await discard(tabTarget, url);

    const [pageTarget] = await Promise.all([
      browser.waitForTarget(target => {
        return target.parent() === tabTarget && !target.subtype();
      }),
      waitEvent<Target>(browser, 'targetchanged', target => {
        return target === tabTarget && !target.isUnloaded();
      }),
      extensionWorker.evaluate(url => {
        return globalThis.reloadTab(url);
      }, url),
    ]);

    expect(tabTarget.isUnloaded()).toBe(false);
    const newPage = (await tabTarget.page())!;
    openPages.push(newPage);
    expect(newPage).not.toBeNull();
    expect(newPage).not.toBe(page);
    expect(newPage.target()).toBe(pageTarget);
    await expect(browser.pages()).resolves.toContain(newPage);
  });

  it('should load a discarded tab without focusing it', async () => {
    const {browser, server} = state;
    const url = `${server.EMPTY_PAGE}?load`;
    const {page, activePage, tabTarget} = await openBackgroundTab(url);
    await discard(tabTarget, url);

    const [newPage] = await Promise.all([
      tabTarget.load(),
      waitEvent<Target>(browser, 'targetchanged', target => {
        return target === tabTarget && !target.isUnloaded();
      }),
    ]);
    openPages.push(newPage);

    expect(tabTarget.isUnloaded()).toBe(false);
    expect(newPage).not.toBe(page);
    await expect(tabTarget.page()).resolves.toBe(newPage);
    await expect(browser.pages()).resolves.toContain(newPage);
    expect(
      await activePage.evaluate(() => {
        return document.visibilityState;
      }),
    ).toBe('visible');
    expect(
      await newPage.evaluate(() => {
        return document.visibilityState;
      }),
    ).toBe('hidden');
  });

  function holdSecondRequest(
    route: string,
    body: string,
    contentType = 'text/html',
    onHold?: (release: () => void) => void,
  ): () => void {
    let count = 0;
    let released = false;
    let release: (() => void) | undefined;
    state.server.setRoute(route, (_req, res) => {
      const send = () => {
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'no-store');
        res.end(body);
      };
      if (++count === 1 || released) {
        send();
      } else {
        release = send;
        onHold?.(send);
      }
    });
    return () => {
      released = true;
      release?.();
      release = undefined;
    };
  }

  it('should wait for the restored navigation to finish before resolving load()', async () => {
    holdSecondRequest(
      '/slow-restore.html',
      '<title>Restored</title><script>window.__restored = true;</script><img src="/slow-restore.png">',
      'text/html',
      release => {
        setTimeout(release, 150);
      },
    );
    holdSecondRequest('/slow-restore.png', '', 'image/png', release => {
      setTimeout(release, 100);
    });

    const url = `${state.server.PREFIX}/slow-restore.html`;
    const {tabTarget} = await openBackgroundTab(url);
    await discard(tabTarget, url);

    const newPage = await tabTarget.load();
    openPages.push(newPage);

    expect(newPage.url()).toBe(url);
    expect(
      await newPage.evaluate(() => {
        return {
          title: document.title,
          restored: (window as {__restored?: boolean}).__restored,
          readyState: document.readyState,
        };
      }),
    ).toEqual({
      title: 'Restored',
      restored: true,
      readyState: 'complete',
    });
  });

  it('should not hang when loading a fast cached discarded tab', async () => {
    state.server.setRoute('/cached-restore.html', (_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.end('<title>Cached</title>');
    });

    const url = `${state.server.PREFIX}/cached-restore.html`;
    const {tabTarget} = await openBackgroundTab(url);
    await discard(tabTarget, url);

    const newPage = await tabTarget.load();
    openPages.push(newPage);

    expect(newPage.url()).toBe(url);
    expect(
      await newPage.evaluate(() => {
        return document.title;
      }),
    ).toBe('Cached');
  });

  it('should resolve load() immediately for an already-loaded tab', async () => {
    const {browser, server} = state;
    const page = await newPage(browser, server.EMPTY_PAGE);
    const tabTarget = page.target().parent()!;

    const loadedPage = await tabTarget.load();
    expect(loadedPage).toBe(page);
    expect(loadedPage.url()).toBe(server.EMPTY_PAGE);
  });

  it('should respect waitUntil option in load()', async () => {
    state.server.setRoute('/wait-until-restore.html', (_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.setHeader('Cache-Control', 'no-store');
      res.end('<title>DCL</title><img src="/wait-until-restore.png">');
    });
    const releaseImg = holdSecondRequest(
      '/wait-until-restore.png',
      '',
      'image/png',
    );

    const url = `${state.server.PREFIX}/wait-until-restore.html`;
    const {tabTarget} = await openBackgroundTab(url);
    await discard(tabTarget, url);

    try {
      const newPage = await tabTarget.load({waitUntil: 'domcontentloaded'});
      openPages.push(newPage);

      expect(newPage.url()).toBe(url);
      expect(
        await newPage.evaluate(() => {
          return document.title;
        }),
      ).toBe('DCL');
    } finally {
      releaseImg();
    }
  });

  it('should respect timeout and signal options in load()', async () => {
    let held = false;
    const releaseTimeout = holdSecondRequest(
      '/timeout-restore.html',
      '<title>Timeout</title>',
      'text/html',
      () => {
        held = true;
      },
    );
    const timeoutUrl = `${state.server.PREFIX}/timeout-restore.html`;
    const {tabTarget: timeoutTab} = await openBackgroundTab(timeoutUrl);
    await discard(timeoutTab, timeoutUrl);

    try {
      await expect(timeoutTab.load({timeout: 500})).rejects.toThrow(
        TimeoutError,
      );
      expect(held).toBe(true);
    } finally {
      releaseTimeout();
      const page = await timeoutTab.page();
      if (page) {
        openPages.push(page);
      }
    }

    const controller = new AbortController();
    const releaseAbort = holdSecondRequest(
      '/abort-restore.html',
      '<title>Abort</title>',
      'text/html',
      () => {
        controller.abort();
      },
    );
    const abortUrl = `${state.server.PREFIX}/abort-restore.html`;
    const {tabTarget: abortTab} = await openBackgroundTab(abortUrl);
    await discard(abortTab, abortUrl);

    try {
      await expect(abortTab.load({signal: controller.signal})).rejects.toThrow(
        /abort/i,
      );
    } finally {
      releaseAbort();
      const page = await abortTab.page();
      if (page) {
        openPages.push(page);
      }
    }
  });
});
