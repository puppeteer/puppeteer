/**
 * @license
 * Copyright 2026 Google LLC.
 * SPDX-License-Identifier: Apache-2.0
 */
import {describe, it} from 'node:test';

import expect from 'expect';

import type {CdpHTTPRequest} from './HTTPRequest.js';
import {CdpHTTPResponse} from './HTTPResponse.js';

describe('CdpHTTPResponse', () => {
  it('should normalize set-cookie using \\n', () => {
    const request = {} as CdpHTTPRequest;
    const responsePayload = {
      remoteIPAddress: '127.0.0.1',
      remotePort: 80,
      status: 200,
      statusText: 'OK',
      headers: {
        'set-cookie': 'a=b\n  c=d',
      },
    } as any;
    const extraInfo = null;

    const response = new CdpHTTPResponse(request, responsePayload, extraInfo);
    expect(response.headers()['set-cookie']).toBe('a=b\n c=d');
  });

  it('should normalize other headers using ,', () => {
    const request = {} as CdpHTTPRequest;
    const responsePayload = {
      remoteIPAddress: '127.0.0.1',
      remotePort: 80,
      status: 200,
      statusText: 'OK',
      headers: {
        'content-type': 'text/html\n  charset=utf-8',
        'accept-language': 'en-US\n en',
      },
    } as any;
    const extraInfo = null;

    const response = new CdpHTTPResponse(request, responsePayload, extraInfo);
    expect(response.headers()['content-type']).toBe('text/html, charset=utf-8');
    expect(response.headers()['accept-language']).toBe('en-US, en');
  });

  it('should report the cached response for a revalidated 304 response', () => {
    const request = {_fromMemoryCache: false} as CdpHTTPRequest;
    // Chromium reports a response revalidated in the HTTP cache as the cached
    // response in Network.responseReceived and as the raw 304 in
    // Network.responseReceivedExtraInfo.
    const responsePayload = {
      remoteIPAddress: '127.0.0.1',
      remotePort: 80,
      status: 200,
      statusText: 'OK',
      headers: {
        'content-type': 'text/html; charset=utf-8',
        etag: '"abc"',
      },
    } as any;
    const extraInfo = {
      statusCode: 304,
      headers: {
        etag: '"abc"',
      },
    } as any;

    const response = new CdpHTTPResponse(request, responsePayload, extraInfo);
    expect(response.status()).toBe(200);
    expect(response.statusText()).toBe('OK');
    expect(response.headers()['content-type']).toBe('text/html; charset=utf-8');
    expect(response.fromCache()).toBe(true);
  });

  it('should keep headers that only arrive in the raw 304', () => {
    const request = {_fromMemoryCache: false} as CdpHTTPRequest;
    const responsePayload = {
      remoteIPAddress: '127.0.0.1',
      remotePort: 80,
      status: 200,
      statusText: 'OK',
      headers: {
        'content-type': 'text/html; charset=utf-8',
        etag: '"abc"',
      },
    } as any;
    // Chromium only reports some headers, such as set-cookie on a 304, in
    // Network.responseReceivedExtraInfo.
    const extraInfo = {
      statusCode: 304,
      headers: {
        etag: '"abc"',
        'set-cookie': 'a=b\n  c=d',
      },
    } as any;

    const response = new CdpHTTPResponse(request, responsePayload, extraInfo);
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toBe('text/html; charset=utf-8');
    expect(response.headers()['set-cookie']).toBe('a=b\n c=d');
    expect(response.fromCache()).toBe(true);
  });

  it('should keep the 304 metadata for non-revalidated 304 responses', () => {
    const request = {_fromMemoryCache: false} as CdpHTTPRequest;
    const responsePayload = {
      remoteIPAddress: '127.0.0.1',
      remotePort: 80,
      status: 304,
      statusText: 'Not Modified',
      headers: {},
    } as any;
    const extraInfo = {
      statusCode: 304,
      headers: {etag: '"abc"'},
    } as any;

    const response = new CdpHTTPResponse(request, responsePayload, extraInfo);
    expect(response.status()).toBe(304);
    expect(response.headers()['etag']).toBe('"abc"');
    expect(response.fromCache()).toBe(false);
  });
});
