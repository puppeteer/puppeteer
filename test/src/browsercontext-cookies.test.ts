/**
 * @license
 * Copyright 2024 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import expect from 'expect';
import type {DeleteCookiesRequest} from 'puppeteer-core';

import {
  expectCookieEquals,
  setupSeparateTestBrowserHooks,
} from './mocha-utils.js';

describe('BrowserContext cookies', () => {
  const state = setupSeparateTestBrowserHooks({
    acceptInsecureCerts: true,
  });

  describe('BrowserContext.cookies', () => {
    it('should find no cookies in new context', async () => {
      const {browser} = state;
      using context = await browser.createBrowserContext();
      expect(await context.cookies()).toEqual([]);
    });
    it('should find cookie created in page', async () => {
      const {page, server, context} = state;
      await page.goto(server.EMPTY_PAGE);
      await page.evaluate(() => {
        document.cookie = 'infoCookie = secret';
      });
      await expectCookieEquals(await context.cookies(), [
        {
          name: 'infoCookie',
          value: 'secret',
          domain: 'localhost',
          path: '/',
          expires: -1,
          size: 16,
          httpOnly: false,
          secure: false,
          session: true,
          sourceScheme: 'NonSecure',
        },
      ]);
    });
    it('should find partitioned cookie', async () => {
      const {context, isChrome} = state;
      const topLevelSite = 'https://example.test';
      await context.setCookie({
        name: 'infoCookie',
        value: 'secret',
        domain: new URL(topLevelSite).hostname,
        path: '/',
        expires: -1,
        httpOnly: false,
        secure: true,
        partitionKey: isChrome
          ? {
              sourceOrigin: topLevelSite,
              hasCrossSiteAncestor: false,
            }
          : {
              sourceOrigin: topLevelSite,
            },
      });
      const cookies = await context.cookies();
      expect(cookies.length).toEqual(1);
      // In Firefox with WebDriver BiDi, we do not know the actual
      // partition.
      expect(cookies[0]?.partitionKey).toEqual(
        isChrome
          ? {
              sourceOrigin: topLevelSite,
              hasCrossSiteAncestor: false,
            }
          : undefined,
      );
    });

    it('should properly report "Default" sameSite cookie', async () => {
      const {context, server, page} = state;
      await page.goto(server.EMPTY_PAGE);
      const name = 'defaultSameSite';
      await context.setCookie({
        name,
        value: 'b',
        domain: 'localhost',
        sameSite: 'Default',
      });
      const cookies = await context.cookies();
      const cookie = cookies.find(c => {
        return c.name === name;
      });
      expect(cookie).toBeDefined();
      // Different browsers have different sameSite values for the "Default" sameSite.
      expect(['Default', 'Lax', undefined]).toContain(cookie!.sameSite);
      await context.deleteMatchingCookies({name, domain: 'localhost'});
    });
  });
  describe('BrowserContext.setCookie', function () {
    it('should set with undefined partition key', async () => {
      const {page, context, server} = state;
      await context.setCookie({
        name: 'infoCookie',
        value: 'secret',
        domain: 'localhost',
        path: '/',
        expires: -1,
        httpOnly: false,
        secure: false,
        sourceScheme: 'NonSecure',
      });

      await page.goto(server.EMPTY_PAGE);

      expect(
        await page.evaluate(() => {
          return document.cookie;
        }),
      ).toEqual('infoCookie=secret');
    });

    it('should set cookie with a partition key', async () => {
      const {page, context, httpsServer, isChrome} = state;
      const url = new URL(httpsServer.EMPTY_PAGE);
      await context.setCookie({
        name: 'infoCookie',
        value: 'secret',
        domain: url.hostname,
        secure: true,
        partitionKey: isChrome
          ? {
              sourceOrigin: url.origin.replace(`:${url.port}`, ''),
              hasCrossSiteAncestor: false,
            }
          : {
              sourceOrigin: url.origin,
            },
      });

      await page.goto(url.toString());

      expect(
        await page.evaluate(() => {
          return document.cookie;
        }),
      ).toEqual('infoCookie=secret');
    });
  });

  describe('BrowserContext.deleteCookies', () => {
    it('should delete cookies', async () => {
      const {page, context, server} = state;
      await page.goto(server.EMPTY_PAGE);
      await context.setCookie(
        {
          name: 'cookie1',
          value: '1',
          domain: 'localhost',
          path: '/',
          expires: -1,
          httpOnly: false,
          secure: false,
          sourceScheme: 'NonSecure',
        },
        {
          name: 'cookie2',
          value: '2',
          domain: 'localhost',
          path: '/',
          expires: -1,
          httpOnly: false,
          secure: false,
          sourceScheme: 'NonSecure',
        },
      );
      expect(
        await page.evaluate(() => {
          return document.cookie;
        }),
      ).toEqual('cookie1=1; cookie2=2');
      await context.deleteCookie({
        name: 'cookie1',
        value: '1',
        domain: 'localhost',
        path: '/',
        expires: -1,
        size: 16,
        httpOnly: false,
        secure: false,
        session: true,
        sourceScheme: 'NonSecure',
      });
      expect(
        await page.evaluate(() => {
          return document.cookie;
        }),
      ).toEqual('cookie2=2');
    });

    it('should be able to delete "Default" sameSite cookie', async () => {
      const {page, context, server} = state;
      await page.goto(server.EMPTY_PAGE);
      const name = 'deleteDefaultSameSite';
      await context.setCookie({
        name,
        value: 'b',
        domain: 'localhost',
        sameSite: 'Default',
      });
      const cookies = await context.cookies();
      const cookie = cookies.find(c => {
        return c.name === name;
      });
      expect(cookie).toBeDefined();
      await context.deleteMatchingCookies({name, domain: 'localhost'});
      const cookiesAfter = await context.cookies();
      expect(
        cookiesAfter.find(c => {
          return c.name === name;
        }),
      ).toBeUndefined();
    });
  });

  describe('BrowserContext.deleteMatchingCookies', () => {
    const filters: DeleteCookiesRequest[] = [
      {
        name: 'cookie1',
      },
      {
        url: 'https://example.test/test',
        name: 'cookie1',
      },
      {
        domain: 'example.test',
        name: 'cookie1',
      },
      {
        path: '/test',
        name: 'cookie1',
      },
      {
        name: 'cookie1',
        partitionKey: {
          sourceOrigin: 'https://example.test',
        },
      },
    ];
    for (const filter of filters) {
      it(`should delete cookies matching ${JSON.stringify(filter)}`, async function () {
        const {page, context, server, isChrome} = state;
        if (filter.partitionKey !== undefined && !isChrome) {
          // In Firefox with WebDriver BiDi, we do not know the actual
          // partition.
          this.skip();
        }
        await page.goto(server.EMPTY_PAGE);
        expect(await context.cookies()).toHaveLength(0);
        const topLevelSite = 'https://example.test';
        await context.setCookie(
          {
            name: 'cookie1',
            value: 'secret',
            domain: new URL(topLevelSite).hostname,
            path: '/test',
            expires: -1,
            httpOnly: false,
            secure: true,
            partitionKey: isChrome
              ? {
                  sourceOrigin: topLevelSite,
                  hasCrossSiteAncestor: false,
                }
              : undefined,
          },
          {
            name: 'cookie2',
            value: 'secret',
            domain: new URL(topLevelSite).hostname,
            path: '/test',
            expires: -1,
            httpOnly: false,
            secure: true,
            partitionKey: isChrome
              ? {
                  sourceOrigin: topLevelSite,
                  hasCrossSiteAncestor: false,
                }
              : undefined,
          },
        );
        expect(await context.cookies()).toHaveLength(2);
        await context.deleteMatchingCookies(filter);
        const cookies = await context.cookies();
        expect(cookies).toHaveLength(1);
        expect(cookies[0]!.name).toBe('cookie2');
      });
    }

    const narrowingFilters: DeleteCookiesRequest[] = [
      {
        url: 'https://example.test/test',
        name: 'cookie1',
      },
      {
        domain: 'example.test',
        name: 'cookie1',
      },
      {
        path: '/test',
        name: 'cookie1',
      },
    ];
    for (const filter of narrowingFilters) {
      it(`should only delete cookies matching ${JSON.stringify(filter)}`, async () => {
        const {page, context, server} = state;
        await page.goto(server.EMPTY_PAGE);
        await context.setCookie(
          {
            name: 'cookie1',
            value: 'secret',
            domain: 'example.test',
            path: '/test',
            expires: -1,
            httpOnly: false,
            secure: true,
          },
          {
            name: 'cookie1',
            value: 'secret',
            domain: 'other.test',
            path: '/other',
            expires: -1,
            httpOnly: false,
            secure: true,
          },
        );
        expect(await context.cookies()).toHaveLength(2);
        await context.deleteMatchingCookies(filter);
        const cookies = await context.cookies();
        expect(cookies).toHaveLength(1);
        expect(cookies[0]!.domain).toBe('other.test');
      });
    }

    it('should delete the cookies that apply to the given url', async () => {
      const {context} = state;
      const cookies = [
        {domain: 'app.example.test', path: '/'},
        {domain: 'app.example.test', path: '/account'},
        {domain: '.example.test', path: '/'},
        // These do not apply to the URL below.
        {domain: 'app.example.test', path: '/acc'},
        {domain: 'app.example.test', path: '/admin'},
        {domain: 'example.test', path: '/'},
      ];
      await context.setCookie(
        ...cookies.map(cookie => {
          return {
            ...cookie,
            name: 'cookie1',
            value: 'secret',
            expires: -1,
            httpOnly: false,
            secure: true,
          };
        }),
      );
      expect(await context.cookies()).toHaveLength(6);
      await context.deleteMatchingCookies({
        name: 'cookie1',
        url: 'https://app.example.test/account/login',
      });
      const remaining = (await context.cookies()).map(cookie => {
        return `${cookie.domain}${cookie.path}`;
      });
      expect(remaining.sort()).toEqual([
        'app.example.test/acc',
        'app.example.test/admin',
        'example.test/',
      ]);
    });

    it('should only delete cookies in the matching partition', async function () {
      const {context, isChrome} = state;
      if (!isChrome) {
        // In Firefox with WebDriver BiDi, we do not know the actual
        // partition.
        this.skip();
      }
      await context.setCookie(
        {
          name: 'cookie1',
          value: 'secret',
          domain: 'example.test',
          path: '/',
          expires: -1,
          httpOnly: false,
          secure: true,
          partitionKey: {
            sourceOrigin: 'https://example.test',
            hasCrossSiteAncestor: false,
          },
        },
        {
          name: 'cookie1',
          value: 'secret',
          domain: 'other.test',
          path: '/',
          expires: -1,
          httpOnly: false,
          secure: true,
          partitionKey: {
            sourceOrigin: 'https://other.test',
            hasCrossSiteAncestor: false,
          },
        },
      );
      expect(await context.cookies()).toHaveLength(2);
      await context.deleteMatchingCookies({
        name: 'cookie1',
        partitionKey: {
          sourceOrigin: 'https://example.test',
        },
      });
      const cookies = await context.cookies();
      expect(cookies).toHaveLength(1);
      expect(cookies[0]!.domain).toBe('other.test');
    });

    it('should not delete unpartitioned cookies when partitionKey is given', async function () {
      const {context, isChrome} = state;
      if (!isChrome) {
        // In Firefox with WebDriver BiDi, we do not know the actual
        // partition.
        this.skip();
      }
      await context.setCookie(
        {
          name: 'cookie1',
          value: 'secret',
          domain: 'example.test',
          path: '/',
          expires: -1,
          httpOnly: false,
          secure: true,
          partitionKey: {
            sourceOrigin: 'https://example.test',
            hasCrossSiteAncestor: false,
          },
        },
        {
          name: 'cookie1',
          value: 'secret',
          domain: 'other.test',
          path: '/',
          expires: -1,
          httpOnly: false,
          secure: true,
        },
      );
      expect(await context.cookies()).toHaveLength(2);
      await context.deleteMatchingCookies({
        name: 'cookie1',
        partitionKey: {
          sourceOrigin: 'https://example.test',
        },
      });
      const cookies = await context.cookies();
      expect(cookies).toHaveLength(1);
      expect(cookies[0]!.domain).toBe('other.test');
    });

    it('should match hasCrossSiteAncestor in partitionKey', async function () {
      const {context, isChrome} = state;
      if (!isChrome) {
        // In Firefox with WebDriver BiDi, we do not know the actual
        // partition.
        this.skip();
      }
      await context.setCookie({
        name: 'cookie1',
        value: 'secret',
        domain: 'example.test',
        path: '/',
        expires: -1,
        httpOnly: false,
        secure: true,
        partitionKey: {
          sourceOrigin: 'https://example.test',
          hasCrossSiteAncestor: false,
        },
      });
      await context.deleteMatchingCookies({
        name: 'cookie1',
        partitionKey: {
          sourceOrigin: 'https://example.test',
          hasCrossSiteAncestor: true,
        },
      });
      expect(await context.cookies()).toHaveLength(1);
      await context.deleteMatchingCookies({
        name: 'cookie1',
        partitionKey: {
          sourceOrigin: 'https://example.test',
          hasCrossSiteAncestor: false,
        },
      });
      expect(await context.cookies()).toHaveLength(0);
    });
  });
});
