/**
 * @license
 * Copyright 2017 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import expect from 'expect';

import {getTestState, setupTestBrowserHooks} from '../mocha-utils.js';

describe('ElementHandle.backendNodeId', function () {
  setupTestBrowserHooks();

  it('should work', async () => {
    const {page} = await getTestState();
    using handle = await page.evaluateHandle('document');
    const id = await handle.asElement()!.backendNodeId();
    expect(id).toBeGreaterThan(0);
  });

  it('should not reuse cached backendNodeId after same-process navigation', async () => {
    const {page, server} = await getTestState();
    await page.goto(server.PREFIX + '/credit-card.html');
    using handle = (await page.waitForSelector('#name'))!;
    expect(await handle.backendNodeId()).toBeGreaterThan(0);

    await page.goto(server.PREFIX + '/credit-card.html');

    const isolatedRealm = page.mainFrame().isolatedRealm();
    await expect(isolatedRealm.adoptHandle(handle)).rejects.toThrow();
    await expect(isolatedRealm.transferHandle(handle)).rejects.toThrow();
    await expect(
      (async () => {
        await handle.autofill({
          creditCard: {
            number: '4444444444444444',
            name: 'John Smith',
            expiryMonth: '01',
            expiryYear: '2030',
            cvc: '123',
          },
        });
      })(),
    ).rejects.toThrow();
    expect(
      await page.$eval('#name', el => {
        return (el as HTMLInputElement).value;
      }),
    ).toBe('');
  });

  it('should not reuse cached backendNodeId after cross-process navigation', async () => {
    const {page, server} = await getTestState();
    await page.goto(server.PREFIX + '/credit-card.html');
    using handle = (await page.waitForSelector('#name'))!;
    expect(await handle.backendNodeId()).toBeGreaterThan(0);

    await page.goto(server.CROSS_PROCESS_PREFIX + '/credit-card.html');

    const isolatedRealm = page.mainFrame().isolatedRealm();
    await expect(isolatedRealm.adoptHandle(handle)).rejects.toThrow();
    await expect(isolatedRealm.transferHandle(handle)).rejects.toThrow();
    await expect(
      (async () => {
        await handle.autofill({
          creditCard: {
            number: '4444444444444444',
            name: 'John Smith',
            expiryMonth: '01',
            expiryYear: '2030',
            cvc: '123',
          },
        });
      })(),
    ).rejects.toThrow();
    expect(
      await page.$eval('#name', el => {
        return (el as HTMLInputElement).value;
      }),
    ).toBe('');
  });
});
