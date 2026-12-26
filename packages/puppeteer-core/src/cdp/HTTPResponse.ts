/**
 * @license
 * Copyright 2020 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {Protocol} from 'devtools-protocol';

import type {Frame} from '../api/Frame.js';
import {HTTPResponse, type RemoteAddress} from '../api/HTTPResponse.js';
import {ProtocolError} from '../common/Errors.js';
import {SecurityDetails} from '../common/SecurityDetails.js';
import {Deferred} from '../util/Deferred.js';
import {stringToTypedArray} from '../util/encoding.js';
import {normalizeHeaderValue} from '../util/httpUtils.js';

import type {CdpHTTPRequest} from './HTTPRequest.js';
import {createResponseBodyStream} from './ResponseBodyStream.js';

/**
 * @internal
 */
export class CdpHTTPResponse extends HTTPResponse {
  #request: CdpHTTPRequest;
  #contentPromise: Promise<Uint8Array> | null = null;
  #bodyLoadedDeferred = Deferred.create<void, Error>();
  #remoteAddress: RemoteAddress;
  #status: number;
  #statusText: string;
  #fromDiskCache: boolean;
  #fromServiceWorker: boolean;
  #headers: Record<string, string> = {};
  #securityDetails: SecurityDetails | null;
  #timing: Protocol.Network.ResourceTiming | null;
  #encodedDataLength = 0;

  constructor(
    request: CdpHTTPRequest,
    responsePayload: Protocol.Network.Response,
    extraInfo: Protocol.Network.ResponseReceivedExtraInfoEvent | null,
  ) {
    super();
    this.#request = request;

    // Chromium reports a response that was revalidated in the HTTP cache as
    // the cached response in Network.responseReceived (with the headers from
    // the revalidation merged in) and as the raw 304 in
    // Network.responseReceivedExtraInfo. The cached response is what the page
    // actually received, so prefer it over the raw 304 metadata.
    // See https://github.com/puppeteer/puppeteer/issues/10145.
    const revalidatedFromCache =
      extraInfo?.statusCode === 304 && responsePayload.status !== 304;
    let revalidatedHeaders: Record<string, string> = {};
    if (revalidatedFromCache && extraInfo) {
      // Chromium only sends some headers on the raw 304, such as set-cookie on
      // a 304 response. Merge them into the cached response headers instead of
      // dropping them.
      revalidatedHeaders = extraInfo.headers;
      extraInfo = null;
    }

    this.#remoteAddress = {
      ip: responsePayload.remoteIPAddress,
      port: responsePayload.remotePort,
    };
    this.#statusText =
      this.#parseStatusTextFromExtraInfo(extraInfo) ||
      responsePayload.statusText;
    this.#fromDiskCache =
      !!responsePayload.fromDiskCache || revalidatedFromCache;
    this.#fromServiceWorker = !!responsePayload.fromServiceWorker;

    this.#status = extraInfo ? extraInfo.statusCode : responsePayload.status;
    const headers = {
      ...revalidatedHeaders,
      ...(extraInfo ? extraInfo.headers : responsePayload.headers),
    };
    for (const [key, value] of Object.entries(headers)) {
      const headerName = key.toLowerCase();
      // See https://www.rfc-editor.org/rfc/rfc9110.html#name-field-order for
      // the set-cookie exception.
      this.#headers[headerName] = normalizeHeaderValue(headerName, value);
    }

    this.#securityDetails = responsePayload.securityDetails
      ? new SecurityDetails(responsePayload.securityDetails)
      : null;
    this.#timing = responsePayload.timing || null;
    this._setEncodedDataLength(responsePayload.encodedDataLength);
  }

  #parseStatusTextFromExtraInfo(
    extraInfo: Protocol.Network.ResponseReceivedExtraInfoEvent | null,
  ): string | undefined {
    if (!extraInfo || !extraInfo.headersText) {
      return;
    }
    const firstLine = extraInfo.headersText.split('\r', 1)[0];
    if (!firstLine || firstLine.length > 1_000) {
      return;
    }
    const match = firstLine.match(/[^ ]* [^ ]* (.*)/);
    if (!match) {
      return;
    }
    const statusText = match[1];
    if (!statusText) {
      return;
    }
    return statusText;
  }

  _setEncodedDataLength(encodedDataLength: number): void {
    // Chromium reports -1 when no data was transferred over the network (e.g.
    // data: or file: URLs) or when the size is unknown (e.g. synchronous XHRs
    // to data: URLs). Keep the last known value in that case, defaulting to 0.
    if (encodedDataLength >= 0) {
      this.#encodedDataLength = encodedDataLength;
    }
  }

  _resolveBody(err?: Error): void {
    if (err) {
      return this.#bodyLoadedDeferred.reject(err);
    }
    return this.#bodyLoadedDeferred.resolve();
  }

  override remoteAddress(): RemoteAddress {
    return this.#remoteAddress;
  }

  override url(): string {
    return this.#request.url();
  }

  override status(): number {
    return this.#status;
  }

  override statusText(): string {
    return this.#statusText;
  }

  override headers(): Record<string, string> {
    return this.#headers;
  }

  override securityDetails(): SecurityDetails | null {
    return this.#securityDetails;
  }

  override timing(): Protocol.Network.ResourceTiming | null {
    return this.#timing;
  }

  override encodedDataLength(): number {
    return this.#encodedDataLength;
  }

  override content(): Promise<Uint8Array> {
    if (!this.#contentPromise) {
      this.#contentPromise = this.#bodyLoadedDeferred
        .valueOrThrow()
        .then(async () => {
          try {
            // Use CDPSession from corresponding request to retrieve body, as it's client
            // might have been updated (e.g. for an adopted OOPIF).
            const response = await this.#request.client.send(
              'Network.getResponseBody',
              {
                requestId: this.#request.id,
              },
            );

            return stringToTypedArray(response.body, response.base64Encoded);
          } catch (error) {
            if (
              error instanceof ProtocolError &&
              error.originalMessage ===
                'No resource with given identifier found'
            ) {
              throw new ProtocolError(
                'Could not load response body for this request. This might happen if the request is a preflight request.',
              );
            }

            throw error;
          }
        });
    }
    return this.#contentPromise;
  }

  override async stream(): Promise<ReadableStream<Uint8Array>> {
    if (this.#bodyLoadedDeferred.finished()) {
      return await this.#contentStream();
    }
    try {
      // Use the request's client, as it might have been updated for an adopted
      // OOPIF.
      return await createResponseBodyStream(
        this.#request.client,
        this.#request.id,
      );
    } catch (error) {
      if (
        error instanceof ProtocolError &&
        error.originalMessage.includes('already finished loading')
      ) {
        return await this.#contentStream();
      }
      throw error;
    }
  }

  async #contentStream(): Promise<ReadableStream<Uint8Array>> {
    const content = await this.content();
    return new ReadableStream({
      start(controller) {
        controller.enqueue(content);
        controller.close();
      },
    });
  }

  override request(): CdpHTTPRequest {
    return this.#request;
  }

  override fromCache(): boolean {
    return this.#fromDiskCache || this.#request._fromMemoryCache;
  }

  override fromServiceWorker(): boolean {
    return this.#fromServiceWorker;
  }

  override frame(): Frame | null {
    return this.#request.frame();
  }
}
