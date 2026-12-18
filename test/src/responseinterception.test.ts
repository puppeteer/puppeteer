/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'node:fs';
import path from 'node:path';

import expect from 'expect';
import type {HTTPRequest} from 'puppeteer-core/internal/api/HTTPRequest.js';
import type {HTTPResponse} from 'puppeteer-core/internal/api/HTTPResponse.js';

import {getTestState, setupTestBrowserHooks} from './mocha-utils.js';
import {isFavicon, waitEvent} from './utils.js';

describe('response interception', function () {
  setupTestBrowserHooks();

  describe('Page.setResponseInterception', function () {
    it('should intercept', async () => {
      const {page, server} = await getTestState();

      await page.setResponseInterception(true);
      const urls: string[] = [];
      page.on('response', response => {
        urls.push(response.url());
        expect(response.interceptResolutionState().action).toBe('none');
        void response.continue();
      });
      const response = (await page.goto(server.EMPTY_PAGE))!;

      expect(response.ok()).toBe(true);
      expect(urls).toContain(server.EMPTY_PAGE);
      expect(response.interceptResolutionState().action).toBe(
        'already-handled',
      );
    });

    it('should not emit the response event twice', async () => {
      const {page, server} = await getTestState();

      await page.setResponseInterception(true);
      const responses: HTTPResponse[] = [];
      page.on('response', response => {
        if (!isFavicon(response.request())) {
          responses.push(response);
        }
        void response.continue();
      });
      const response = (await page.goto(server.EMPTY_PAGE))!;

      expect(responses).toEqual([response]);
    });

    it('should update the response with the network data', async () => {
      const {page, server} = await getTestState();

      await page.setResponseInterception(true);
      page.on('response', response => {
        void response.continue();
      });
      const response = (await page.goto(server.EMPTY_PAGE))!;

      expect(response.remoteAddress().port).toBe(server.PORT);
      expect(response.timing()).toBeTruthy();
    });

    it('should work with redirects', async () => {
      const {page, server} = await getTestState();

      server.setRedirect('/foo.html', '/empty.html');
      await page.setResponseInterception(true);
      const statuses: number[] = [];
      page.on('response', response => {
        if (!isFavicon(response.request())) {
          statuses.push(response.status());
        }
        void response.continue();
      });
      const response = (await page.goto(server.PREFIX + '/foo.html'))!;

      expect(response.status()).toBe(200);
      expect(statuses).toEqual([302, 200]);
      expect(response.request().redirectChain()).toHaveLength(1);
    });

    it('should work with request interception', async () => {
      const {page, server} = await getTestState();

      await page.setRequestInterception(true);
      await page.setResponseInterception(true);
      page.on('request', request => {
        void request.continue({headers: {...request.headers(), foo: 'bar'}});
      });
      page.on('response', response => {
        void response.continue();
      });
      const [request] = await Promise.all([
        server.waitForRequest('/empty.html'),
        page.goto(server.EMPTY_PAGE),
      ]);

      expect(request.headers['foo']).toBe('bar');
    });

    it('should stop intercepting', async () => {
      const {page, server} = await getTestState();

      await page.setResponseInterception(true);
      page.once('response', response => {
        void response.continue();
      });
      await page.goto(server.EMPTY_PAGE);
      await page.setResponseInterception(false);
      const response = (await page.goto(server.EMPTY_PAGE))!;

      expect(response.interceptResolutionState().action).toBe('disabled');
    });

    it('should emit requestfailed for network errors', async () => {
      const {page, server} = await getTestState();

      server.setRoute('/broken.html', req => {
        req.socket.destroy();
      });
      await page.setResponseInterception(true);
      let responses = 0;
      page.on('response', response => {
        if (!isFavicon(response.request())) {
          ++responses;
        }
        void response.continue();
      });
      const [request] = await Promise.all([
        waitEvent<HTTPRequest>(page, 'requestfailed'),
        page.goto(server.PREFIX + '/broken.html').catch(() => {}),
      ]);

      expect(request.failure()).toBeTruthy();
      expect(responses).toBe(0);
    });

    it('should work with request interception and redirects', async () => {
      const {page, server} = await getTestState();

      server.setRedirect('/foo.html', '/empty.html');
      await page.setRequestInterception(true);
      await page.setResponseInterception(true);
      const requests: string[] = [];
      const responses: number[] = [];
      page.on('request', request => {
        if (!isFavicon(request)) {
          requests.push(request.url());
        }
        void request.continue();
      });
      page.on('response', response => {
        if (!isFavicon(response.request())) {
          responses.push(response.status());
        }
        void response.continue();
      });
      const response = (await page.goto(server.PREFIX + '/foo.html'))!;

      expect(response.status()).toBe(200);
      expect(requests).toEqual([
        server.PREFIX + '/foo.html',
        server.EMPTY_PAGE,
      ]);
      expect(responses).toEqual([302, 200]);
    });

    it('should work with authentication', async () => {
      const {page, server} = await getTestState();

      server.setAuth('/empty.html', 'user', 'pass');
      await page.authenticate({username: 'user', password: 'pass'});
      await page.setResponseInterception(true);
      const statuses: number[] = [];
      page.on('response', response => {
        if (!isFavicon(response.request())) {
          statuses.push(response.status());
        }
        void response.continue();
      });
      const response = (await page.goto(server.EMPTY_PAGE))!;

      expect(response.status()).toBe(200);
      expect(statuses.at(-1)).toBe(200);
    });

    it('should work with cached responses', async () => {
      const {page, server} = await getTestState();

      await page.setResponseInterception(true);
      const responses = new Map<string, HTTPResponse>();
      page.on('response', response => {
        if (!isFavicon(response.request())) {
          responses.set(response.url().split('/').pop()!, response);
        }
        if (!response.isInterceptResolutionHandled()) {
          void response.continue();
        }
      });
      await page.goto(server.PREFIX + '/cached/one-style.html');
      responses.clear();
      await page.reload();

      // With WebDriver BiDi, Chrome bypasses the cache while intercepting.
      expect(responses.size).toBe(2);
    });

    it('should intercept responses of dedicated workers', async () => {
      const {page, server} = await getTestState();

      await page.goto(server.EMPTY_PAGE);
      await page.setResponseInterception(true);
      page.on('response', async response => {
        if (!response.url().endsWith('/simple.json')) {
          return await response.continue();
        }
        const data = await response.json();
        await response.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({...data, worker: true}),
        });
      });
      const data = await page.evaluate(() => {
        const source = `onmessage = async ({data: url}) => {
          const response = await fetch(url);
          postMessage(await response.json());
        };`;
        const worker = new Worker(
          URL.createObjectURL(new Blob([source], {type: 'text/javascript'})),
        );
        return new Promise(resolve => {
          worker.onmessage = event => {
            resolve(event.data);
          };
          worker.postMessage(new URL('/simple.json', location.href).href);
        });
      });

      expect(data).toEqual({foo: 'bar', worker: true});
    });

    it('should allow resolving responses that were not paused', async () => {
      const {page, server} = await getTestState();

      await page.setResponseInterception(true);
      const responses: HTTPResponse[] = [];
      page.on('response', async response => {
        responses.push(response);
        await response.continue();
      });
      await page.goto(server.PREFIX + '/serviceworkers/fetch/sw.html', {
        waitUntil: 'networkidle2',
      });
      await page.evaluate(async () => {
        return (globalThis as any).activationPromise;
      });
      responses.length = 0;
      await page.reload();

      const css = responses.find(response => {
        return response.url().endsWith('/style.css');
      })!;
      expect(css.status()).toBe(200);
    });

    it('should continue a paused response when interception is disabled', async () => {
      const {page, server} = await getTestState();

      await page.setResponseInterception(true);
      page.once('response', () => {
        void page.setResponseInterception(false);
      });
      const response = (await page.goto(server.EMPTY_PAGE))!;

      expect(response.status()).toBe(200);
    });

    it('should continue a paused response when interception is disabled with request interception enabled', async () => {
      const {page, server} = await getTestState();

      await page.setRequestInterception(true);
      await page.setResponseInterception(true);
      page.on('request', request => {
        void request.continue();
      });
      page.once('response', () => {
        void page.setResponseInterception(false);
      });
      const response = (await page.goto(server.EMPTY_PAGE))!;

      expect(response.status()).toBe(200);
    });

    it('should throw if interception is not enabled', async () => {
      const {page, server} = await getTestState();

      let error!: Error;
      page.on('response', async response => {
        try {
          await response.continue();
        } catch (error_) {
          error = error_ as Error;
        }
      });
      await page.goto(server.EMPTY_PAGE);

      expect(error.message).toContain('Response Interception is not enabled');
    });
  });

  describe('HTTPResponse.continue', function () {
    it('should override status and headers', async () => {
      const {page, server} = await getTestState();

      await page.setResponseInterception(true);
      page.on('response', response => {
        void response.continue({
          status: 201,
          headers: {...response.headers(), foo: 'bar'},
        });
      });
      const response = (await page.goto(server.EMPTY_PAGE))!;

      expect(response.status()).toBe(201);
      expect(response.statusText()).toBe('Created');
      expect(response.headers()['foo']).toBe('bar');
    });
  });

  describe('HTTPResponse.respond', function () {
    it('should replace the response', async () => {
      const {page, server} = await getTestState();

      await page.setResponseInterception(true);
      page.on('response', response => {
        void response.respond({
          status: 200,
          contentType: 'text/html',
          body: '<p>replaced</p>',
        });
      });
      const response = (await page.goto(server.EMPTY_PAGE))!;

      expect(response.status()).toBe(200);
      expect(
        await page.$eval('p', p => {
          return p.textContent;
        }),
      ).toBe('replaced');
    });

    it('should replace the body', async () => {
      const {page, server} = await getTestState();

      await page.setResponseInterception(true);
      page.on('response', async response => {
        if (isFavicon(response.request())) {
          return await response.continue();
        }
        const body = await response.text();
        await response.respond({
          status: response.status(),
          headers: response.headers(),
          body: body + '<p>modified</p>',
        });
      });
      await page.goto(server.EMPTY_PAGE);

      expect(
        await page.$eval('p', p => {
          return p.textContent;
        }),
      ).toBe('modified');
    });

    it('should replace the body of a subresource', async () => {
      const {page, server} = await getTestState();

      server.setRoute('/data.json', (_req, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({foo: 1}));
      });
      await page.goto(server.EMPTY_PAGE);
      await page.setResponseInterception(true);
      page.on('response', async response => {
        const data = await response.json();
        await response.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({...data, bar: 2}),
        });
      });
      const data = await page.evaluate(async () => {
        const response = await fetch('/data.json');
        return await response.json();
      });

      expect(data).toEqual({foo: 1, bar: 2});
    });
  });

  describe('HTTPResponse.content', function () {
    it('should read a binary body', async () => {
      const {page, server} = await getTestState();

      await page.goto(server.EMPTY_PAGE);
      await page.setResponseInterception(true);
      const contents: Uint8Array[] = [];
      page.on('response', async response => {
        if (response.url().endsWith('/pptr.png')) {
          contents.push(await response.content());
        }
        await response.continue();
      });
      await page.evaluate(async () => {
        await fetch('/pptr.png');
      });

      const expected = fs.readFileSync(
        path.join(import.meta.dirname, '../assets/pptr.png'),
      );
      expect(Buffer.from(contents[0]!).equals(expected)).toBe(true);
    });

    it('should stream the body of a paused response', async () => {
      const {page, server} = await getTestState();

      await page.goto(server.EMPTY_PAGE);
      await page.setResponseInterception(true);
      const texts: string[] = [];
      page.on('response', async response => {
        if (response.url().endsWith('/simple.json')) {
          const stream = await response.stream();
          texts.push(await new Response(stream).text());
        }
        await response.continue();
      });
      await page.evaluate(async () => {
        await fetch('/simple.json');
      });

      expect(JSON.parse(texts[0]!)).toEqual({foo: 'bar'});
    });
  });

  describe('HTTPResponse.abort', function () {
    it('should fail the request', async () => {
      const {page, server} = await getTestState();

      await page.setResponseInterception(true);
      page.on('response', response => {
        void response.abort('accessdenied');
      });
      const [request] = await Promise.all([
        waitEvent<HTTPRequest>(page, 'requestfailed'),
        page.goto(server.EMPTY_PAGE).catch(() => {}),
      ]);

      expect(request.failure()!.errorText).toBe('net::ERR_ACCESS_DENIED');
    });
  });

  describe('cooperative response interception', function () {
    it('should wait for async handlers', async () => {
      const {page, server} = await getTestState();

      await page.setResponseInterception(true);
      page.on('response', async response => {
        if (isFavicon(response.request())) {
          return void response.continue({}, 0);
        }
        await new Promise(resolve => {
          setTimeout(resolve, 50);
        });
        void response.continue({status: 201}, 1);
      });
      page.on('response', async response => {
        if (isFavicon(response.request())) {
          return;
        }
        await new Promise(resolve => {
          setTimeout(resolve, 100);
        });
        void response.continue({status: 202}, 2);
      });
      const response = (await page.goto(server.EMPTY_PAGE))!;

      expect(response.status()).toBe(202);
    });

    it('should not call a handler that was removed', async () => {
      const {page, server} = await getTestState();

      await page.setResponseInterception(true);
      const removed = () => {
        throw new Error('should not be called');
      };
      page.on('response', removed);
      page.off('response', removed);
      page.on('response', response => {
        void response.continue({}, 0);
      });
      const response = (await page.goto(server.EMPTY_PAGE))!;

      expect(response.status()).toBe(200);
    });

    it('should use the action with the highest priority', async () => {
      const {page, server} = await getTestState();

      await page.setResponseInterception(true);
      page.on('response', response => {
        void response.continue({status: 201}, 1);
      });
      page.on('response', response => {
        void response.continue({status: 202}, 2);
      });
      page.on('response', response => {
        response.enqueueInterceptAction(() => {
          expect(response.interceptResolutionState()).toEqual({
            action: 'continue',
            priority: 2,
          });
        });
      });
      const response = (await page.goto(server.EMPTY_PAGE))!;

      expect(response.status()).toBe(202);
    });

    it('should prefer respond over continue with the same priority', async () => {
      const {page, server} = await getTestState();

      await page.setResponseInterception(true);
      page.on('response', response => {
        void response.respond(
          {contentType: 'text/html', body: '<p>replaced</p>'},
          1,
        );
      });
      page.on('response', response => {
        void response.continue({}, 1);
      });
      await page.goto(server.EMPTY_PAGE);

      expect(
        await page.$eval('p', p => {
          return p.textContent;
        }),
      ).toBe('replaced');
    });
  });
});
