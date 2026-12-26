/**
 * @license
 * Copyright 2023 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type Protocol from 'devtools-protocol';

import type {SecurityDetails} from '../common/SecurityDetails.js';
import {assert} from '../util/assert.js';

import type {Frame} from './Frame.js';
import {
  errorReasons,
  normalizeHeadersInput,
  type ErrorCode,
  type HeadersInput,
  type HTTPRequest,
  type ResponseForRequest,
  type ResponseForRequestInternal,
} from './HTTPRequest.js';

/**
 * @public
 */
export interface RemoteAddress {
  ip?: string;
  port?: number;
}

/**
 * Overrides for an intercepted response that is continued.
 *
 * @public
 */
export interface ContinueResponseOverrides {
  status?: number;
  /**
   * Defaults to the standard reason phrase for `status`.
   */
  statusText?: string;
  /**
   * Replaces all response headers. Either a
   * {@link https://developer.mozilla.org/en-US/docs/Web/API/Headers | Headers}
   * instance or a plain record of headers.
   */
  headers?: HeadersInput;
}

/**
 * @internal
 */
export type ContinueResponseOverridesInternal = Omit<
  ContinueResponseOverrides,
  'headers'
> & {
  headers?: Record<string, string | string[]>;
};

/**
 * The HTTPResponse class represents responses which are received by the
 * {@link Page} class.
 *
 * @public
 */
export abstract class HTTPResponse {
  /**
   * @internal
   */
  protected interception = {
    enabled: false,
    handled: false,
  };

  /**
   * @internal
   */
  constructor() {}

  /**
   * The IP address and port number used to connect to the remote
   * server.
   */
  abstract remoteAddress(): RemoteAddress;

  /**
   * The URL of the response.
   */
  abstract url(): string;

  /**
   * True if the response was successful (status in the range 200-299).
   */
  ok(): boolean {
    // TODO: document === 0 case?
    const status = this.status();
    return status === 0 || (status >= 200 && status <= 299);
  }

  /**
   * The status code of the response (e.g., 200 for a success).
   */
  abstract status(): number;

  /**
   * The status text of the response (e.g. usually an "OK" for a
   * success).
   */
  abstract statusText(): string;

  /**
   * An object with HTTP headers associated with the response. All header names
   * are lower-case. Duplicate header values are combined into a single
   * comma-separated list except for `Set-Cookie` that is separated by `\n`.
   */
  abstract headers(): Record<string, string>;

  /**
   * {@link SecurityDetails} if the response was received over the
   * secure connection, or `null` otherwise.
   */
  abstract securityDetails(): SecurityDetails | null;

  /**
   * Timing information related to the response.
   */
  abstract timing(): Protocol.Network.ResourceTiming | null;

  /**
   * Total number of bytes received for this request over the network.
   *
   * @remarks
   * The value is updated when the response finishes loading. During the
   * `response` event, it only covers the bytes received up to the response
   * headers. To get the total encoded transfer size (headers + compressed
   * body), read it in a `requestfinished` handler or after awaiting
   * {@link HTTPResponse.content}. If the request fails after the response is
   * received, the value is not updated. If the browser does not report a
   * size, e.g. for `data:` or `file:` URLs, the value is `0`.
   */
  abstract encodedDataLength(): number;

  /**
   * Promise which resolves to a buffer with response body.
   *
   * @remarks
   *
   * The buffer might be re-encoded by the browser
   * based on HTTP-headers or other heuristics. If the browser
   * failed to detect the correct encoding, the buffer might
   * be encoded incorrectly. See
   * https://github.com/puppeteer/puppeteer/issues/6478.
   */
  abstract content(): Promise<Uint8Array>;

  /**
   * Returns the response body as a stream of chunks as they arrive from the
   * network.
   *
   * @remarks
   *
   * Call this from the {@link PageEvent.Response | response} event to
   * receive the body while it is still loading. If the body has already
   * finished loading, the stream contains the whole body as a single chunk.
   *
   * @experimental
   */
  abstract stream(): Promise<ReadableStream<Uint8Array>>;

  /**
   * {@inheritDoc HTTPResponse.content}
   */
  async buffer(): Promise<Buffer> {
    const content = await this.content();
    return Buffer.from(content);
  }
  /**
   * Promise which resolves to a text (utf8) representation of response body.
   *
   * @remarks
   *
   * This method will throw if the content is not utf-8 string
   */
  async text(): Promise<string> {
    const content = await this.content();
    return new TextDecoder('utf-8', {fatal: true}).decode(content);
  }

  /**
   * Promise which resolves to a JSON representation of response body.
   *
   * @remarks
   *
   * This method will throw if the response body is not parsable via
   * `JSON.parse`.
   */
  async json(): Promise<any> {
    const content = await this.text();
    return JSON.parse(content);
  }

  /**
   * Converts the response to a Fetch API Response instance.
   *
   * @remarks
   *
   * Headers are copied to the new Response instance, with multi-line
   * `set-cookie` headers parsed into individual header entries.
   * For responses with null body statuses (101, 204, 205, 304), the body is
   * omitted.
   *
   * @returns A promise which resolves to a Fetch API Response object.
   */
  async asFetchResponse(): Promise<Response> {
    const headers = new Headers();
    for (const [key, value] of Object.entries(this.headers())) {
      if (key === 'set-cookie') {
        for (const cookie of value.split('\n')) {
          const trimmed = cookie.trim();
          if (trimmed) {
            headers.append(key, trimmed);
          }
        }
      } else {
        headers.append(key, value);
      }
    }

    const status = this.status();
    const isNullBodyStatus =
      status === 101 || status === 204 || status === 205 || status === 304;
    const body = isNullBodyStatus
      ? null
      : ((await this.content()) as unknown as BodyInit);

    return new Response(body, {
      status,
      statusText: this.statusText(),
      headers,
    });
  }

  /**
   * A matching {@link HTTPRequest} object.
   */
  abstract request(): HTTPRequest;

  /**
   * True if the response was served from either the browser's disk
   * cache or memory cache.
   */
  abstract fromCache(): boolean;

  /**
   * True if the response was served by a service worker.
   */
  abstract fromServiceWorker(): boolean;

  /**
   * A {@link Frame} that initiated this response, or `null` if
   * navigating to error pages.
   */
  abstract frame(): Frame | null;

  /**
   * @internal
   */
  abstract _continue(
    overrides: ContinueResponseOverridesInternal,
  ): Promise<void>;

  /**
   * @internal
   */
  abstract _respond(
    response: Partial<ResponseForRequestInternal>,
  ): Promise<void>;

  /**
   * @internal
   */
  abstract _abort(
    errorReason: Protocol.Network.ErrorReason | null,
  ): Promise<void>;

  /**
   * @internal
   */
  protected abstract canBeIntercepted(): boolean;

  /**
   * Whether the response is paused and waiting for an interception action.
   *
   * @internal
   */
  _isPaused(): boolean {
    return (
      this.interception.enabled &&
      !this.interception.handled &&
      this.canBeIntercepted()
    );
  }

  /**
   * @internal
   */
  protected verifyInterception(): void {
    assert(this.interception.enabled, 'Response Interception is not enabled!');
    assert(!this.interception.handled, 'Response is already handled!');
  }

  /**
   * Continues an intercepted response, optionally changing its status and
   * headers.
   *
   * @example
   *
   * ```ts
   * await page.setResponseInterception(true);
   * page.on('response', response => {
   *   response.continue({
   *     headers: {...response.headers(), 'cache-control': 'no-store'},
   *   });
   * });
   * ```
   *
   * @param overrides - optional overrides to apply to the response.
   *
   * @remarks
   *
   * To use this, response interception should be enabled with
   * {@link Page.setResponseInterception}.
   *
   * Exception is immediately thrown if the response interception is not
   * enabled.
   */
  async continue(overrides: ContinueResponseOverrides = {}): Promise<void> {
    this.verifyInterception();
    if (!this.canBeIntercepted()) {
      return;
    }
    const {headers, ...rest} = overrides;
    const normalizedOverrides: ContinueResponseOverridesInternal = {
      ...rest,
      ...(headers && {headers: normalizeHeadersInput(headers)}),
    };
    await this._continue(normalizedOverrides);
  }

  /**
   * Replaces an intercepted response with the given one.
   *
   * @example
   *
   * ```ts
   * await page.setResponseInterception(true);
   * page.on('response', async response => {
   *   if (!response.url().endsWith('/data.json')) {
   *     return await response.continue();
   *   }
   *   const data = await response.json();
   *   await response.respond({
   *     status: response.status(),
   *     headers: response.headers(),
   *     body: JSON.stringify({...data, patched: true}),
   *   });
   * });
   * ```
   *
   * @param response - the response to replace the intercepted one with.
   *
   * @remarks
   *
   * To use this, response interception should be enabled with
   * {@link Page.setResponseInterception}.
   *
   * Exception is immediately thrown if the response interception is not
   * enabled.
   */
  async respond(response: Partial<ResponseForRequest>): Promise<void> {
    this.verifyInterception();
    if (!this.canBeIntercepted()) {
      return;
    }
    const normalizedResponse: Partial<ResponseForRequestInternal> = {
      ...response,
      headers:
        response.headers instanceof Headers
          ? normalizeHeadersInput(response.headers)
          : response.headers,
    };
    await this._respond(normalizedResponse);
  }

  /**
   * Aborts an intercepted response. The request fails with the given error.
   *
   * @param errorCode - optional error code to provide.
   *
   * @remarks
   *
   * To use this, response interception should be enabled with
   * {@link Page.setResponseInterception}.
   *
   * Exception is immediately thrown if the response interception is not
   * enabled.
   */
  async abort(errorCode: ErrorCode = 'failed'): Promise<void> {
    this.verifyInterception();
    if (!this.canBeIntercepted()) {
      return;
    }
    const errorReason = errorReasons[errorCode];
    assert(errorReason, 'Unknown error code: ' + errorCode);
    await this._abort(errorReason);
  }
}
