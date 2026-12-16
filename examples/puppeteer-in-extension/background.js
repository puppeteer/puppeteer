/**
 * @license
 * Copyright 2024 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  connect,
  ExtensionTransport,
} from 'puppeteer-core/lib/puppeteer/puppeteer-core-browser.js';

globalThis.testConnect = async url => {
  // Register the listener before creating the tab so we do not miss the
  // 'complete' event if the tab finishes loading before tabs.create resolves.
  const completedTabIds = new Set();
  let targetTabId;
  let resolveLoaded;
  const loaded = new Promise(resolve => {
    resolveLoaded = resolve;
  });

  function listener(tabId, changeInfo) {
    if (changeInfo.status !== 'complete') {
      return;
    }
    if (tabId === targetTabId) {
      resolveLoaded();
    } else {
      completedTabIds.add(tabId);
    }
  }

  chrome.tabs.onUpdated.addListener(listener);
  let tab;
  try {
    tab = await chrome.tabs.create({
      url,
    });
    targetTabId = tab.id;
    if (
      tab.status === 'complete' ||
      completedTabIds.has(tab.id) ||
      (await chrome.tabs.get(tab.id)).status === 'complete'
    ) {
      resolveLoaded();
    }
    await loaded;
  } finally {
    chrome.tabs.onUpdated.removeListener(listener);
  }

  const browser = await connect({
    transport: await ExtensionTransport.connectTab(tab.id),
  });
  try {
    const [page] = await browser.pages();
    const title = await page.evaluate(() => {
      return document.title;
    });
    const frame = await page.waitForFrame(frame => {
      return frame.url().endsWith('iframe.html');
    });
    const frameTitle = await frame.evaluate(() => {
      return document.title;
    });
    await page.waitForNetworkIdle();
    return title + '|' + frameTitle;
  } finally {
    await browser.disconnect();
  }
};
