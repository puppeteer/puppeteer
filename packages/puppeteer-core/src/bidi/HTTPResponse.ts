/**
 * @license
 * Copyright 2020 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {Protocol} from 'devtools-protocol';
import type * as Bidi from 'webdriver-bidi-protocol';

import type {Frame} from '../api/Frame.js';
import {
  handleError,
  type ResponseForRequestInternal,
  STATUS_TEXTS,
} from '../api/HTTPRequest.js';
import {
  type ContinueResponseOverridesInternal,
  HTTPResponse,
  type RemoteAddress,
} from '../api/HTTPResponse.js';
import {DEBUG_PREFIXES, type Logger} from '../common/Debug.js';
import {UnsupportedOperation} from '../common/Errors.js';
import {SecurityDetails} from '../common/SecurityDetails.js';
import {normalizeHeaderValue} from '../util/httpUtils.js';

import type {Request} from './core/Request.js';
import {
  type BidiHTTPRequest,
  getBidiHeaders,
  toProvideResponseParams,
} from './HTTPRequest.js';
import {emitRequestServedFromCache, emitResponse} from './NetworkEvents.js';

/**
 * @internal
 */
export class BidiHTTPResponse extends HTTPResponse {
  /**
   * Returns a new BidiHTTPResponse or updates the existing one if it already exists.
   */
  static from(
    data: Bidi.Network.ResponseData,
    request: BidiHTTPRequest,
    cdpSupported: boolean,
    bidiRequest: Request,
    logger: Logger,
  ): BidiHTTPResponse {
    const existingResponse = request.response();
    if (existingResponse) {
      // Update existing response data with up-to-date data.
      existingResponse.#data = data;
      return existingResponse;
    }

    const response = new BidiHTTPResponse(
      data,
      request,
      cdpSupported,
      bidiRequest,
      logger,
    );
    response.#initialize();
    return response;
  }

  #data: Bidi.Network.ResponseData;
  #request: BidiHTTPRequest;
  #securityDetails?: SecurityDetails;
  #cdpSupported = false;
  #bidiRequest: Request;
  #logger: Logger;

  private constructor(
    data: Bidi.Network.ResponseData,
    request: BidiHTTPRequest,
    cdpSupported: boolean,
    bidiRequest: Request,
    logger: Logger,
  ) {
    super();
    this.#data = data;
    this.#request = request;
    this.#cdpSupported = cdpSupported;
    this.#bidiRequest = bidiRequest;
    this.#logger = logger;

    // @ts-expect-error non-standard property.
    const securityDetails = data['goog:securityDetails'];
    if (cdpSupported && securityDetails) {
      this.#securityDetails = new SecurityDetails(
        securityDetails as Protocol.Network.SecurityDetails,
      );
    }
  }

  #initialize() {
    if (this.#data.fromCache) {
      this.#request._fromMemoryCache = true;
    }
    // Requests from dedicated workers have no frame and are not reported.
    const page = this.#request.frame()?.page();
    if (!page) {
      return;
    }
    if (this.#data.fromCache) {
      emitRequestServedFromCache(page, this.#request);
    }
    this.interception.enabled = page.isResponseInterceptionEnabled;
    const paused = this.interception.enabled && this.#bidiRequest.isBlocked;
    if (paused) {
      page._pausedResponses.add(this);
    }
    emitResponse(page, this);
    if (paused) {
      void this.finalizeInterceptions().catch(error => {
        this.#logger?.(DEBUG_PREFIXES.error)?.(error);
      });
    }
  }

  override remoteAddress(): RemoteAddress {
    return {
      ip: '',
      port: -1,
    };
  }

  override url(): string {
    return this.#data.url;
  }

  override status(): number {
    return this.#data.status;
  }

  override statusText(): string {
    return this.#data.statusText;
  }

  override headers(): Record<string, string> {
    const headers: Record<string, string> = {};
    for (const header of this.#data.headers) {
      // TODO: How to handle Binary Headers
      // https://w3c.github.io/webdriver-bidi/#type-network-Header
      if (header.value.type === 'string') {
        const headerName = header.name.toLowerCase();
        const value =
          headerName in headers
            ? `${headers[headerName]}\n${header.value.value}`
            : header.value.value;
        headers[headerName] = normalizeHeaderValue(headerName, value);
      }
    }
    return headers;
  }

  override request(): BidiHTTPRequest {
    return this.#request;
  }

  override fromCache(): boolean {
    return this.#data.fromCache;
  }

  override timing(): Protocol.Network.ResourceTiming | null {
    const bidiTiming = this.#request.timing();
    return {
      requestTime: bidiTiming.requestTime,
      proxyStart: -1,
      proxyEnd: -1,
      dnsStart: bidiTiming.dnsStart,
      dnsEnd: bidiTiming.dnsEnd,
      connectStart: bidiTiming.connectStart,
      connectEnd: bidiTiming.connectEnd,
      sslStart: bidiTiming.tlsStart,
      sslEnd: -1,
      workerStart: -1,
      workerReady: -1,
      workerFetchStart: -1,
      workerRespondWithSettled: -1,
      workerRouterEvaluationStart: -1,
      workerCacheLookupStart: -1,
      sendStart: bidiTiming.requestStart,
      sendEnd: -1,
      pushStart: -1,
      pushEnd: -1,
      receiveHeadersStart: bidiTiming.responseStart,
      receiveHeadersEnd: bidiTiming.responseEnd,
    };
  }

  override encodedDataLength(): number {
    // Chromium reports -1 when the size is unknown, e.g. for data: URLs.
    return Math.max(this.#data.bytesReceived, 0);
  }

  override frame(): Frame | null {
    return this.#request.frame();
  }

  override fromServiceWorker(): boolean {
    return false;
  }

  override securityDetails(): SecurityDetails | null {
    if (!this.#cdpSupported) {
      throw new UnsupportedOperation();
    }
    return this.#securityDetails ?? null;
  }

  async content(): Promise<Uint8Array> {
    if (this.#bidiRequest.isBlocked && !this.interception.handled) {
      throw new UnsupportedOperation(
        'Reading the body of an intercepted response is not supported with WebDriver BiDi yet.',
      );
    }
    return await this.#request.getResponseContent();
  }

  override stream(): never {
    throw new UnsupportedOperation();
  }

  protected canBeIntercepted(): boolean {
    return this.#bidiRequest.isBlocked;
  }

  async _continue(overrides: ContinueResponseOverridesInternal): Promise<void> {
    this.#request.frame()?.page()._pausedResponses.delete(this);
    const {status, statusText} = overrides;
    const headers = getBidiHeaders(overrides.headers);
    this.interception.handled = true;
    await this.#bidiRequest
      .continueResponse({
        statusCode: status,
        reasonPhrase:
          statusText ??
          (status !== undefined
            ? (STATUS_TEXTS[status] ?? 'Unknown')
            : undefined),
        headers: overrides.headers ? headers : undefined,
      })
      .catch(error => {
        this.interception.handled = false;
        return handleError(error, this.#logger);
      });
  }

  async _respond(response: Partial<ResponseForRequestInternal>): Promise<void> {
    this.#request.frame()?.page()._pausedResponses.delete(this);
    this.interception.handled = true;
    await this.#bidiRequest
      .provideResponse(toProvideResponseParams(response))
      .catch(error => {
        this.interception.handled = false;
        return handleError(error, this.#logger);
      });
  }

  async _abort(): Promise<void> {
    this.#request.frame()?.page()._pausedResponses.delete(this);
    this.interception.handled = true;
    await this.#bidiRequest.failRequest().catch(error => {
      this.interception.handled = false;
      return handleError(error, this.#logger);
    });
  }
}
