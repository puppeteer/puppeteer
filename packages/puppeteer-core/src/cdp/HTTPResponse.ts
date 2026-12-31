/**
 * @license
 * Copyright 2020 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {Protocol} from 'devtools-protocol';

import type {CDPSession} from '../api/CDPSession.js';
import type {Frame} from '../api/Frame.js';
import {
  handleError,
  headersArray,
  type ResponseForRequestInternal,
  STATUS_TEXTS,
} from '../api/HTTPRequest.js';
import {
  type ContinueResponseOverridesInternal,
  HTTPResponse,
  type RemoteAddress,
} from '../api/HTTPResponse.js';
import type {Logger} from '../common/Debug.js';
import {ProtocolError} from '../common/Errors.js';
import {SecurityDetails} from '../common/SecurityDetails.js';
import {Deferred} from '../util/Deferred.js';
import {stringToTypedArray} from '../util/encoding.js';
import {normalizeHeaderValue} from '../util/httpUtils.js';

import {type CdpHTTPRequest, toFulfillRequestParams} from './HTTPRequest.js';
import {createResponseBodyStream} from './ResponseBodyStream.js';

type ResponsePayload = Pick<
  Protocol.Network.Response,
  'status' | 'statusText' | 'headers'
> &
  Partial<
    Pick<
      Protocol.Network.Response,
      | 'remoteIPAddress'
      | 'remotePort'
      | 'fromDiskCache'
      | 'fromServiceWorker'
      | 'securityDetails'
      | 'timing'
      | 'encodedDataLength'
    >
  >;

interface PausedResponse {
  interceptionId: string;
  fetchClient: CDPSession;
  logger: Logger;
  event: Protocol.Fetch.RequestPausedEvent;
  onHandled: (response: CdpHTTPResponse) => void;
}

/**
 * @internal
 */
export class CdpHTTPResponse extends HTTPResponse {
  #request: CdpHTTPRequest;
  #contentPromise: Promise<Uint8Array> | null = null;
  #bodyLoadedDeferred = Deferred.create<void, Error>();
  #remoteAddress: RemoteAddress = {};
  #status = 0;
  #statusText = '';
  #fromDiskCache = false;
  #fromServiceWorker = false;
  #headers: Record<string, string> = {};
  #securityDetails: SecurityDetails | null = null;
  #timing: Protocol.Network.ResourceTiming | null = null;
  #encodedDataLength = 0;
  #paused?: PausedResponse;
  #pausedContentPromise: Promise<Uint8Array> | null = null;
  #modifiedByInterception = false;

  /**
   * True for a response created from `Fetch.requestPaused` that has not been
   * updated from `Network.responseReceived` yet.
   */
  _awaitingNetworkResponse = false;

  /**
   * Creates a response for a request paused at the response stage.
   */
  static fromPausedResponse(
    request: CdpHTTPRequest,
    event: Protocol.Fetch.RequestPausedEvent,
    fetchClient: CDPSession,
    logger: Logger,
    onHandled: (response: CdpHTTPResponse) => void,
  ): CdpHTTPResponse {
    const headers: Record<string, string> = {};
    for (const {name, value} of event.responseHeaders ?? []) {
      const key = name.toLowerCase();
      headers[key] =
        headers[key] === undefined ? value : `${headers[key]}\n${value}`;
    }
    const response = new CdpHTTPResponse(
      request,
      {
        status: event.responseStatusCode ?? 0,
        statusText:
          event.responseStatusText ??
          STATUS_TEXTS[event.responseStatusCode ?? 0] ??
          '',
        headers,
      },
      null,
      true,
    );
    response.#paused = {
      interceptionId: event.requestId,
      fetchClient,
      logger,
      event,
      onHandled,
    };
    response._awaitingNetworkResponse = true;
    return response;
  }

  constructor(
    request: CdpHTTPRequest,
    responsePayload: ResponsePayload,
    extraInfo: Protocol.Network.ResponseReceivedExtraInfoEvent | null,
    allowInterception = false,
  ) {
    super();
    this.#request = request;
    this.interception.enabled = allowInterception;
    this.#update(responsePayload, extraInfo);
  }

  /**
   * Updates a response created from `Fetch.requestPaused` with the data of
   * `Network.responseReceived`.
   */
  _update(
    responsePayload: ResponsePayload,
    extraInfo: Protocol.Network.ResponseReceivedExtraInfoEvent | null,
  ): void {
    this._awaitingNetworkResponse = false;
    // The extra info has the response as received from the network, without
    // the changes made by the interception.
    this.#update(
      responsePayload,
      this.#modifiedByInterception ? null : extraInfo,
    );
  }

  #update(
    responsePayload: ResponsePayload,
    extraInfo: Protocol.Network.ResponseReceivedExtraInfoEvent | null,
  ): void {
    this.#remoteAddress = {
      ip: responsePayload.remoteIPAddress,
      port: responsePayload.remotePort,
    };
    this.#statusText =
      this.#parseStatusTextFromExtraInfo(extraInfo) ||
      responsePayload.statusText;
    this.#fromDiskCache = !!responsePayload.fromDiskCache;
    this.#fromServiceWorker = !!responsePayload.fromServiceWorker;

    this.#status = extraInfo ? extraInfo.statusCode : responsePayload.status;
    const headers = extraInfo ? extraInfo.headers : responsePayload.headers;
    this.#headers = {};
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
    this._setEncodedDataLength(responsePayload.encodedDataLength ?? -1);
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

  #isPaused(): boolean {
    return this.#paused !== undefined && !this.interception.handled;
  }

  override content(): Promise<Uint8Array> {
    if (this.#isPaused()) {
      return this.#pausedContent();
    }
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

  #pausedContent(): Promise<Uint8Array> {
    if (!this.#pausedContentPromise) {
      const {interceptionId, fetchClient} = this.#paused!;
      this.#pausedContentPromise = fetchClient
        .send('Fetch.getResponseBody', {requestId: interceptionId})
        .then(response => {
          return stringToTypedArray(response.body, response.base64Encoded);
        });
    }
    return this.#pausedContentPromise;
  }

  override async stream(): Promise<ReadableStream<Uint8Array>> {
    if (this.#bodyLoadedDeferred.finished() || this.#isPaused()) {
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

  protected canBeIntercepted(): boolean {
    return this.#paused !== undefined;
  }

  _isPausedOn(client: CDPSession): boolean {
    return this.#paused?.fetchClient === client;
  }

  async _continue(overrides: ContinueResponseOverridesInternal): Promise<void> {
    const {interceptionId, fetchClient, event, onHandled} = this.#paused!;
    const {status, statusText, headers} = overrides;
    this.interception.handled = true;
    this.#modifiedByInterception =
      status !== undefined || statusText !== undefined || headers !== undefined;
    // Chrome only accepts the status and the headers together.
    const params: Protocol.Fetch.ContinueResponseRequest = {
      requestId: interceptionId,
    };
    if (this.#modifiedByInterception) {
      params.responseCode = status ?? event.responseStatusCode;
      params.responsePhrase =
        statusText ??
        (status !== undefined
          ? (STATUS_TEXTS[status] ?? 'Unknown')
          : event.responseStatusText);
      params.responseHeaders = headers
        ? headersArray(headers)
        : event.responseHeaders;
    }
    await fetchClient
      .send('Fetch.continueResponse', params)
      .catch(this.#onHandleError);
    onHandled(this);
  }

  async _respond(response: Partial<ResponseForRequestInternal>): Promise<void> {
    const {interceptionId, fetchClient, onHandled} = this.#paused!;
    this.interception.handled = true;
    this.#modifiedByInterception = true;
    await fetchClient
      .send(
        'Fetch.fulfillRequest',
        toFulfillRequestParams(interceptionId, response),
      )
      .catch(this.#onHandleError);
    onHandled(this);
  }

  #onHandleError = (error: ProtocolError): void => {
    try {
      handleError(error, this.#paused!.logger);
    } catch (error) {
      // The response is still paused, so it can be handled again.
      this.interception.handled = false;
      throw error;
    }
  };

  async _abort(
    errorReason: Protocol.Network.ErrorReason | null,
  ): Promise<void> {
    const {interceptionId, fetchClient, logger, onHandled} = this.#paused!;
    this.interception.handled = true;
    onHandled(this);
    await fetchClient
      .send('Fetch.failRequest', {
        requestId: interceptionId,
        errorReason: errorReason || 'Failed',
      })
      .catch(error => {
        return handleError(error, logger);
      });
  }
}
