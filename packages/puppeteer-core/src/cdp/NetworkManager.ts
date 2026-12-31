/**
 * @license
 * Copyright 2017 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type {Protocol} from 'devtools-protocol';

import type {Browser} from '../api/Browser.js';
import {CDPSessionEvent, type CDPSession} from '../api/CDPSession.js';
import type {Frame} from '../api/Frame.js';
import {headersInputToRecord, type HeadersInput} from '../api/HTTPRequest.js';
import type {Credentials} from '../api/Page.js';
import type {WebWorker} from '../api/WebWorker.js';
import {DEBUG_PREFIXES, type Logger} from '../common/Debug.js';
import {EventEmitter} from '../common/EventEmitter.js';
import {
  NetworkManagerEvent,
  type NetworkManagerEvents,
} from '../common/NetworkManagerEvents.js';
import {isString} from '../common/util.js';
import {assert} from '../util/assert.js';
import {DisposableStack} from '../util/disposable.js';
import {isErrorLike} from '../util/ErrorLike.js';

import {isTargetClosedError} from './Connection.js';
import {CdpHTTPRequest} from './HTTPRequest.js';
import {CdpHTTPResponse} from './HTTPResponse.js';
import {
  NetworkEventManager,
  type FetchRequestId,
} from './NetworkEventManager.js';

/**
 * @public
 */
export interface NetworkConditions {
  /**
   * Emulates the offline mode.
   *
   * @remarks
   *
   * Shortcut for {@link Page.setOfflineMode}.
   */
  offline?: boolean;
  /**
   * Download speed (bytes/s). If not provided, download throttling is
   * disabled and only the offline mode is emulated.
   */
  download?: number;
  /**
   * Upload speed (bytes/s). If not provided, upload throttling is
   * disabled and only the offline mode is emulated.
   */
  upload?: number;
  /**
   * Latency (ms). If not provided, no latency is emulated.
   */
  latency?: number;
}

/**
 * @public
 */
export interface InternalNetworkConditions extends NetworkConditions {
  offline: boolean;
  download: number;
  upload: number;
  latency: number;
}

/**
 * @internal
 */
export interface FrameProvider {
  frame(id: string): Frame | null;
  worker(client: CDPSession): WebWorker | null;
  browser(): Browser;
}

/**
 * @internal
 */
export class NetworkManager extends EventEmitter<NetworkManagerEvents> {
  #frameManager: FrameProvider;
  #networkEventManager = new NetworkEventManager();
  #extraHTTPHeaders?: Record<string, string>;
  #credentials: Credentials | null = null;
  #attemptedAuthentications = new Set<string>();
  #userRequestInterceptionEnabled = false;
  #protocolRequestInterceptionEnabled?: boolean;
  #userResponseInterceptionEnabled = false;
  #pausedResponses = new Set<CdpHTTPResponse>();
  #userCacheDisabled?: boolean;
  #emulatedNetworkConditions?: InternalNetworkConditions;
  #userAgent?: string;
  #userAgentMetadata?: Protocol.Emulation.UserAgentMetadata;
  #platform?: string;
  #acceptLanguage?: string;
  #userAgentOverrideApplied = false;
  /**
   * Document, script and stylesheet requests of the current document of each
   * frame, by frame id and then by URL without fragment. The first request
   * for a URL wins, as in the DevTools Network panel. Used to find a
   * request's initiator. A frame's entry is replaced when the frame commits
   * a navigation and dropped when the frame detaches.
   */
  #initiatorCandidates = new Map<string, Map<string, CdpHTTPRequest>>();
  /**
   * The navigation request of each frame that has not committed yet, with
   * its redirect hops, by frame id. A navigation that never commits, such as
   * a download, a `204` response or an aborted request, leaves the frame's
   * current document and its candidates in place.
   */
  #pendingNavigations = new Map<string, CdpHTTPRequest[]>();

  readonly #handlers = [
    ['Fetch.requestPaused', this.#onRequestPaused],
    ['Fetch.authRequired', this.#onAuthRequired],
    ['Network.requestWillBeSent', this.#onRequestWillBeSent],
    ['Network.requestWillBeSentExtraInfo', this.#onRequestWillBeSentExtraInfo],
    ['Network.requestServedFromCache', this.#onRequestServedFromCache],
    ['Network.responseReceived', this.#onResponseReceived],
    ['Network.loadingFinished', this.#onLoadingFinished],
    ['Network.loadingFailed', this.#onLoadingFailed],
    ['Network.responseReceivedExtraInfo', this.#onResponseReceivedExtraInfo],
    [CDPSessionEvent.Disconnected, this.#removeClient],
  ] as const;

  #clients = new Map<CDPSession, DisposableStack>();
  #networkEnabled: boolean;
  #logger: Logger;

  constructor(
    frameManager: FrameProvider,
    networkEnabled = true,
    logger: Logger,
  ) {
    super(undefined, logger);
    this.#frameManager = frameManager;
    this.#networkEnabled = networkEnabled ?? true;
    this.#logger = logger;
  }

  #canIgnoreError(error: unknown) {
    return (
      isErrorLike(error) &&
      (isTargetClosedError(error) ||
        error.message.includes('Not supported') ||
        error.message.includes("wasn't found"))
    );
  }

  async addClient(client: CDPSession): Promise<void> {
    if (!this.#networkEnabled || this.#clients.has(client)) {
      return;
    }
    const subscriptions = new DisposableStack();
    this.#clients.set(client, subscriptions);
    const clientEmitter = subscriptions.use(new EventEmitter(client));

    for (const [event, handler] of this.#handlers) {
      clientEmitter.on(event, (arg: any) => {
        return handler.bind(this)(client, arg);
      });
    }

    try {
      await Promise.all([
        client.send('Network.enable'),
        this.#applyExtraHTTPHeaders(client),
        this.#applyNetworkConditions(client),
        this.#applyProtocolCacheDisabled(client),
        this.#applyProtocolRequestInterception(client),
        this.#applyUserAgent(client),
      ]);
    } catch (error) {
      if (this.#canIgnoreError(error)) {
        return;
      }
      throw error;
    }
  }

  async #removeClient(client: CDPSession) {
    this.#clients.get(client)?.dispose();
    this.#clients.delete(client);
    for (const response of this.#pausedResponses) {
      if (response._isPausedOn(client)) {
        this.#pausedResponses.delete(response);
      }
    }

    // Settle pending response bodies of the session, as it no longer receives
    // loadingFinished or loadingFailed for them. A navigation can still finish
    // on another session (e.g. an OOP iframe navigating back to its parent's
    // process), unless no session remains.
    for (const request of this.#networkEventManager.requests()) {
      if (
        this.#clients.size === 0 ||
        (request.client === client && !request.isNavigationRequest())
      ) {
        request.response()?._resolveBody();
      }
    }

    // Only worker sessions (dedicated workers tracked by the page, and
    // service/shared workers with their own manager) leave requests pending
    // when their session goes away. The worker is still known here: the
    // session is closed before its owner handles the target detaching.
    if (!this.#frameManager.worker(client)) {
      return;
    }
    for (const requestId of this.#networkEventManager.requestIdsForClient(
      client,
    )) {
      if (client.connection()?._closed) {
        this.#networkEventManager.forgetRequest(requestId);
        this.#networkEventManager.forget(requestId);
      } else {
        this.#abortPendingWorkerRequest(requestId);
      }
    }
  }

  /**
   * Chrome does not send `Network.loadingFailed` or `Network.loadingFinished`
   * for requests that are still pending when a dedicated worker is
   * terminated. Fail them so that listeners observe the end of the request
   * and they no longer count as in flight (e.g. for `waitForNetworkIdle`).
   */
  #abortPendingWorkerRequest(requestId: string): void {
    const request = this.#networkEventManager.getRequest(requestId);
    if (!request) {
      // The request was never surfaced (e.g. still waiting for
      // `Fetch.requestPaused`), so only drop the buffered events.
      this.#networkEventManager.forget(requestId);
      return;
    }
    request._failureText = 'net::ERR_ABORTED';
    this.#forgetRequest(request, true);
    this.emit(NetworkManagerEvent.RequestFailed, request);
  }

  async authenticate(credentials: Credentials | null): Promise<void> {
    this.#credentials = credentials;
    const enabled = this.#userRequestInterceptionEnabled || !!this.#credentials;
    if (enabled === this.#protocolRequestInterceptionEnabled) {
      return;
    }
    this.#protocolRequestInterceptionEnabled = enabled;
    await this.#applyToAllClients(
      this.#applyProtocolRequestInterception.bind(this),
    );
  }

  async setExtraHTTPHeaders(headers: HeadersInput): Promise<void> {
    const extraHTTPHeaders: Record<string, string> = {};
    for (const [key, value] of Object.entries(headersInputToRecord(headers))) {
      assert(
        isString(value),
        `Expected value of header "${key}" to be String, but "${typeof value}" is found.`,
      );
      extraHTTPHeaders[key.toLowerCase()] = value;
    }
    this.#extraHTTPHeaders = extraHTTPHeaders;

    await this.#applyToAllClients(this.#applyExtraHTTPHeaders.bind(this));
  }

  async #applyExtraHTTPHeaders(client: CDPSession) {
    if (this.#extraHTTPHeaders === undefined) {
      return;
    }
    try {
      await client.send('Network.setExtraHTTPHeaders', {
        headers: this.#extraHTTPHeaders,
      });
    } catch (error) {
      if (this.#canIgnoreError(error)) {
        return;
      }
      throw error;
    }
  }

  extraHTTPHeaders(): Record<string, string> {
    return Object.assign({}, this.#extraHTTPHeaders);
  }

  inFlightRequestsCount(): number {
    return this.#networkEventManager.inFlightRequestsCount();
  }

  async setOfflineMode(value: boolean): Promise<void> {
    if (!this.#emulatedNetworkConditions) {
      this.#emulatedNetworkConditions = {
        offline: false,
        upload: -1,
        download: -1,
        latency: 0,
      };
    }
    this.#emulatedNetworkConditions.offline = value;
    await this.#applyToAllClients(this.#applyNetworkConditions.bind(this));
  }

  async emulateNetworkConditions(
    networkConditions: NetworkConditions | null,
  ): Promise<void> {
    if (!this.#emulatedNetworkConditions) {
      this.#emulatedNetworkConditions = {
        offline: networkConditions?.offline ?? false,
        upload: -1,
        download: -1,
        latency: 0,
      };
    }
    this.#emulatedNetworkConditions.upload = networkConditions?.upload ?? -1;
    this.#emulatedNetworkConditions.download =
      networkConditions?.download ?? -1;
    this.#emulatedNetworkConditions.latency = networkConditions?.latency ?? 0;
    this.#emulatedNetworkConditions.offline =
      networkConditions?.offline ?? false;
    await this.#applyToAllClients(this.#applyNetworkConditions.bind(this));
  }

  async #applyToAllClients(fn: (client: CDPSession) => Promise<unknown>) {
    await Promise.all(
      Array.from(this.#clients.keys()).map(client => {
        return fn(client);
      }),
    );
  }

  async #applyNetworkConditions(client: CDPSession): Promise<void> {
    if (this.#emulatedNetworkConditions === undefined) {
      return;
    }
    if (client.connection()?.rejectEmulateNetworkConditionsCalls) {
      throw new Error(
        'Cannot reset network conditions: rule-based emulation is enabled.',
      );
    }
    try {
      // `Network.emulateNetworkConditions` is deprecated by Chromium in favor
      // of `Network.emulateNetworkConditionsByRule`. Rules only shape the
      // network traffic, so `Network.overrideNetworkState` is also sent to
      // emulate the network state exposed to the page via `navigator.onLine`
      // and `navigator.connection`.
      await client.send('Network.overrideNetworkState', {
        offline: this.#emulatedNetworkConditions.offline,
        latency: this.#emulatedNetworkConditions.latency,
        uploadThroughput: this.#emulatedNetworkConditions.upload,
        downloadThroughput: this.#emulatedNetworkConditions.download,
      });
      await client.send('Network.emulateNetworkConditionsByRule', {
        matchedNetworkConditions: [
          {
            urlPattern: '',
            offline: this.#emulatedNetworkConditions.offline,
            latency: this.#emulatedNetworkConditions.latency,
            downloadThroughput: this.#emulatedNetworkConditions.download,
            uploadThroughput: this.#emulatedNetworkConditions.upload,
          },
        ],
      });
    } catch (error) {
      if (this.#canIgnoreError(error)) {
        return;
      }
      throw error;
    }
  }

  async setUserAgent(
    userAgent: string,
    userAgentMetadata?: Protocol.Emulation.UserAgentMetadata,
    platform?: string,
  ): Promise<void> {
    this.#userAgent = userAgent;
    this.#userAgentMetadata = userAgentMetadata;
    this.#platform = platform;
    await this.#applyToAllClients(this.#applyUserAgent.bind(this));
  }

  async setAcceptLanguage(acceptLanguage: string | undefined): Promise<void> {
    this.#acceptLanguage = acceptLanguage;
    await this.#applyToAllClients(this.#applyUserAgent.bind(this));
  }

  async #applyUserAgent(client: CDPSession) {
    const nothingToEmulate =
      this.#userAgent === undefined &&
      this.#userAgentMetadata === undefined &&
      this.#acceptLanguage === undefined &&
      this.#platform === undefined;
    // Still need to send once to reset a previously-applied override.
    if (nothingToEmulate && !this.#userAgentOverrideApplied) {
      return;
    }
    const userAgent =
      this.#userAgent ?? (await this.#frameManager.browser().userAgent());
    if (userAgent === undefined) {
      return;
    }
    try {
      await client.send('Network.setUserAgentOverride', {
        userAgent,
        acceptLanguage: this.#acceptLanguage,
        userAgentMetadata: this.#userAgentMetadata,
        platform: this.#platform,
      });
      this.#userAgentOverrideApplied = !nothingToEmulate;
    } catch (error) {
      if (this.#canIgnoreError(error)) {
        return;
      }
      throw error;
    }
  }

  async setCacheEnabled(enabled: boolean): Promise<void> {
    this.#userCacheDisabled = !enabled;
    await this.#applyToAllClients(this.#applyProtocolCacheDisabled.bind(this));
  }

  async setRequestInterception(value: boolean): Promise<void> {
    this.#userRequestInterceptionEnabled = value;
    const enabled = this.#userRequestInterceptionEnabled || !!this.#credentials;
    if (enabled === this.#protocolRequestInterceptionEnabled) {
      return;
    }
    this.#protocolRequestInterceptionEnabled = enabled;
    await this.#applyToAllClients(
      this.#applyProtocolRequestInterception.bind(this),
    );
  }

  async setResponseInterception(value: boolean): Promise<void> {
    if (value === this.#userResponseInterceptionEnabled) {
      return;
    }
    this.#userResponseInterceptionEnabled = value;
    this.#protocolRequestInterceptionEnabled ??= false;
    if (!value) {
      // Fetch can stay enabled for requests or authentication, in which case
      // changing the patterns does not release responses that are paused.
      await Promise.all(
        [...this.#pausedResponses]
          .filter(response => {
            return response._isPaused();
          })
          .map(response => {
            return response._continue({});
          }),
      );
    }
    await this.#applyToAllClients(
      this.#applyProtocolRequestInterception.bind(this),
    );
  }

  async #applyProtocolRequestInterception(client: CDPSession): Promise<void> {
    if (this.#protocolRequestInterceptionEnabled === undefined) {
      return;
    }
    if (this.#userCacheDisabled === undefined) {
      this.#userCacheDisabled = false;
    }
    const patterns: Protocol.Fetch.RequestPattern[] = [];
    if (this.#protocolRequestInterceptionEnabled) {
      patterns.push({urlPattern: '*'});
    }
    if (this.#userResponseInterceptionEnabled) {
      patterns.push({urlPattern: '*', requestStage: 'Response'});
    }
    try {
      if (patterns.length) {
        await Promise.all([
          this.#applyProtocolCacheDisabled(client),
          client.send('Fetch.enable', {
            handleAuthRequests: true,
            patterns,
          }),
        ]);
      } else {
        await Promise.all([
          this.#applyProtocolCacheDisabled(client),
          client.send('Fetch.disable'),
        ]);
      }
    } catch (error) {
      if (this.#canIgnoreError(error)) {
        return;
      }
      throw error;
    }
  }

  async #applyProtocolCacheDisabled(client: CDPSession): Promise<void> {
    if (this.#userCacheDisabled === undefined) {
      return;
    }
    try {
      await client.send('Network.setCacheDisabled', {
        cacheDisabled: this.#userCacheDisabled,
      });
    } catch (error) {
      if (this.#canIgnoreError(error)) {
        return;
      }
      throw error;
    }
  }

  #onRequestWillBeSent(
    client: CDPSession,
    event: Protocol.Network.RequestWillBeSentEvent,
  ): void {
    // Request interception doesn't happen for data URLs with Network Service.
    if (
      this.#userRequestInterceptionEnabled &&
      !event.request.url.startsWith('data:')
    ) {
      const {requestId: networkRequestId} = event;

      const previousRequestWillBeSent =
        this.#networkEventManager.getRequestWillBeSent(networkRequestId);
      if (previousRequestWillBeSent && event.redirectResponse) {
        this.#onRequest(
          previousRequestWillBeSent.client,
          previousRequestWillBeSent.event,
          undefined,
        );
      }

      this.#networkEventManager.storeRequestWillBeSent(
        networkRequestId,
        event,
        client,
      );

      /**
       * CDP may have sent a Fetch.requestPaused event already. Check for it.
       * It may come from another session, e.g. the page for a worker request.
       */
      const requestPaused =
        this.#networkEventManager.getRequestPaused(networkRequestId);
      if (requestPaused) {
        const {event: requestPausedEvent, client: fetchClient} = requestPaused;
        this.#patchRequestEventHeaders(event, requestPausedEvent);
        this.#onRequest(
          client,
          event,
          requestPausedEvent.requestId,
          fetchClient,
        );
        this.#networkEventManager.forgetRequestPaused(networkRequestId);
      }

      return;
    }
    this.#onRequest(client, event, undefined);
  }

  #onAuthRequired(
    client: CDPSession,
    event: Protocol.Fetch.AuthRequiredEvent,
  ): void {
    let response: Protocol.Fetch.AuthChallengeResponse['response'] = 'Default';
    if (this.#attemptedAuthentications.has(event.requestId)) {
      response = 'CancelAuth';
    } else if (this.#credentials) {
      response = 'ProvideCredentials';
      this.#attemptedAuthentications.add(event.requestId);
    }
    const {username, password} = this.#credentials || {
      username: undefined,
      password: undefined,
    };
    void client
      .send('Fetch.continueWithAuth', {
        requestId: event.requestId,
        authChallengeResponse: {response, username, password},
      })
      .catch(err => {
        this.#logger?.(DEBUG_PREFIXES.error)?.(err);
      });
  }

  /**
   * CDP may send a Fetch.requestPaused without or before a
   * Network.requestWillBeSent
   *
   * CDP may send multiple Fetch.requestPaused
   * for the same Network.requestWillBeSent.
   */
  #onRequestPaused(
    client: CDPSession,
    event: Protocol.Fetch.RequestPausedEvent,
  ): void {
    if (
      event.responseStatusCode !== undefined ||
      event.responseErrorReason !== undefined
    ) {
      this.#onResponsePaused(client, event);
      return;
    }
    if (!this.#userRequestInterceptionEnabled) {
      if (this.#protocolRequestInterceptionEnabled) {
        void client
          .send('Fetch.continueRequest', {
            requestId: event.requestId,
          })
          .catch(err => {
            this.#logger?.(DEBUG_PREFIXES.error)?.(err);
          });
      }
      const networkId = event.networkId;
      if (networkId) {
        const bufferedRequest =
          this.#networkEventManager.getRequestWillBeSent(networkId);
        if (bufferedRequest) {
          this.#onRequest(
            bufferedRequest.client,
            bufferedRequest.event,
            undefined,
          );
        }
      }
      return;
    }

    const {networkId: networkRequestId, requestId: fetchRequestId} = event;

    if (!networkRequestId) {
      this.#onRequestWithoutNetworkInstrumentation(client, event);
      return;
    }

    const requestWillBeSent =
      this.#networkEventManager.getRequestWillBeSent(networkRequestId);
    if (!requestWillBeSent) {
      // Chrome may restart a request and send a second Fetch.requestPaused
      // for a request Puppeteer already emitted (crbug.com/1196004). Repoint
      // that request instead of emitting a duplicate that never finishes.
      const request = this.#networkEventManager.getRequest(networkRequestId);
      if (request && this.#isRestartedRequest(request, event)) {
        this.#onRequestRestarted(client, request, fetchRequestId);
        return;
      }
      this.#networkEventManager.storeRequestPaused(
        networkRequestId,
        event,
        client,
      );
      return;
    }
    const {event: requestWillBeSentEvent, client: networkClient} =
      requestWillBeSent;

    // Redirect requests have the same `requestId`. Wait for the redirect's
    // own Network.requestWillBeSent.
    if (
      requestWillBeSentEvent.request.url !== event.request.url ||
      requestWillBeSentEvent.request.method !== event.request.method
    ) {
      this.#onRequest(networkClient, requestWillBeSentEvent, undefined);
      this.#networkEventManager.storeRequestPaused(
        networkRequestId,
        event,
        client,
      );
      return;
    }

    this.#patchRequestEventHeaders(requestWillBeSentEvent, event);
    this.#onRequest(
      networkClient,
      requestWillBeSentEvent,
      fetchRequestId,
      client,
    );
  }

  #onResponsePaused(
    client: CDPSession,
    event: Protocol.Fetch.RequestPausedEvent,
  ): void {
    const onError = (error: unknown) => {
      this.#logger?.(DEBUG_PREFIXES.error)?.(error);
    };
    // Let network errors through right away so that `requestfailed` is
    // emitted as usual. There is no response to show for them.
    if (event.responseErrorReason !== undefined) {
      void client
        .send('Fetch.continueRequest', {requestId: event.requestId})
        .catch(onError);
      return;
    }
    const request = event.networkId
      ? this.#networkEventManager.getRequest(event.networkId)
      : undefined;
    if (!this.#userResponseInterceptionEnabled || !request) {
      void client
        .send('Fetch.continueResponse', {requestId: event.requestId})
        .catch(onError);
      return;
    }
    const response = CdpHTTPResponse.fromPausedResponse(
      request,
      event,
      client,
      this.#logger,
      response => {
        this.#pausedResponses.delete(response);
      },
    );
    request._response = response;
    this.#pausedResponses.add(response);
    this.emit(NetworkManagerEvent.Response, response);
  }

  #isRestartedRequest(
    request: CdpHTTPRequest,
    event: Protocol.Fetch.RequestPausedEvent,
  ): boolean {
    // Only a request with no response yet can be restarted. Redirects are
    // excluded by id because in a same-URL redirect, the pause can arrive
    // before the response does.
    if (event.redirectedRequestId || request.response()) {
      return false;
    }
    // Chrome usually pauses the request the user continued to, but can pause
    // the original if it restarts before the overrides are applied.
    const overrides = request._continueOverrides;
    const eventUrl = event.request.url + (event.request.urlFragment ?? '');
    const urlMatches =
      eventUrl === request.url() ||
      eventUrl === overrides.url ||
      event.request.url === overrides.url;
    const methodMatches =
      event.request.method === request.method() ||
      event.request.method === overrides.method;
    return urlMatches && methodMatches;
  }

  #onRequestRestarted(
    client: CDPSession,
    request: CdpHTTPRequest,
    fetchRequestId: FetchRequestId,
  ): void {
    request._interceptionId = fetchRequestId;
    request._fetchClient = client;
    if (this.#userRequestInterceptionEnabled) {
      // If the user already resolved the interception, the restarted job needs
      // the same resolution or the request hangs.
      void request._replayInterception().catch(err => {
        this.#logger?.(DEBUG_PREFIXES.error)?.(err);
      });
    }
  }

  #patchRequestEventHeaders(
    requestWillBeSentEvent: Protocol.Network.RequestWillBeSentEvent,
    requestPausedEvent: Protocol.Fetch.RequestPausedEvent,
  ): void {
    requestWillBeSentEvent.request.headers = {
      ...requestWillBeSentEvent.request.headers,
      // includes extra headers, like: Accept, Origin
      ...requestPausedEvent.request.headers,
    };
  }

  #onRequestWithoutNetworkInstrumentation(
    client: CDPSession,
    event: Protocol.Fetch.RequestPausedEvent,
  ): void {
    // If an event has no networkId it should not have any network events. We
    // still want to dispatch it for the interception by the user.
    const frame = event.frameId
      ? this.#frameManager.frame(event.frameId)
      : null;

    const worker = this.#frameManager.worker(client);

    const request = new CdpHTTPRequest(
      client,
      frame,
      worker,
      event.requestId,
      this.#userRequestInterceptionEnabled,
      event,
      [],
      this.#logger,
    );
    this.emit(NetworkManagerEvent.Request, request);
    void request.finalizeInterceptions();
  }

  #onRequest(
    client: CDPSession,
    event: Protocol.Network.RequestWillBeSentEvent,
    fetchRequestId?: FetchRequestId,
    fetchClient = client,
    fromMemoryCache = false,
  ): void {
    // With request interception enabled, Network.loadingFailed may have
    // arrived before the Fetch.requestPaused that created this request.
    const storedRequestWillBeSent =
      this.#networkEventManager.getRequestWillBeSent(event.requestId);
    const loadingFailed =
      storedRequestWillBeSent?.event === event
        ? storedRequestWillBeSent.loadingFailed
        : undefined;
    if (storedRequestWillBeSent?.event === event) {
      this.#networkEventManager.forgetRequestWillBeSent(event.requestId);
    }
    let redirectChain: CdpHTTPRequest[] = [];
    if (event.redirectResponse) {
      // We want to emit a response and requestfinished for the
      // redirectResponse, but we can't do so unless we have a
      // responseExtraInfo ready to pair it up with. If we don't have any
      // responseExtraInfos saved in our queue, they we have to wait until
      // the next one to emit response and requestfinished, *and* we should
      // also wait to emit this Request too because it should come after the
      // response/requestfinished.
      let redirectResponseExtraInfo = null;
      if (event.redirectHasExtraInfo) {
        redirectResponseExtraInfo = this.#networkEventManager
          .responseExtraInfo(event.requestId)
          .shift();
        if (!redirectResponseExtraInfo) {
          this.#networkEventManager.queueRedirectInfo(event.requestId, {
            event,
            fetchRequestId,
            client,
            fetchClient,
          });
          return;
        }
      }

      const request = this.#networkEventManager.getRequest(event.requestId);
      // If we connect late to the target, we could have missed the
      // requestWillBeSent event.
      if (request) {
        this.#handleRequestRedirect(
          client,
          request,
          event.redirectResponse,
          redirectResponseExtraInfo,
        );
        redirectChain = request._redirectChain;

        const extraInfo = this.#networkEventManager
          .requestExtraInfo(event.requestId)
          .shift();
        if (extraInfo) {
          request.updateHeaders(extraInfo.headers);
        }
      }
    }
    const frame = event.frameId
      ? this.#frameManager.frame(event.frameId)
      : null;

    const worker = this.#frameManager.worker(client);

    const request = new CdpHTTPRequest(
      client,
      frame,
      worker,
      fetchRequestId,
      this.#userRequestInterceptionEnabled,
      event,
      redirectChain,
      this.#logger,
      fetchClient,
    );

    const extraInfo = this.#networkEventManager
      .requestExtraInfo(event.requestId)
      .shift();
    if (extraInfo) {
      request.updateHeaders(extraInfo.headers);
    }

    request._fromMemoryCache = fromMemoryCache;
    this.#trackInitiator(request, event, frame, redirectChain);
    this.#networkEventManager.storeRequest(event.requestId, request);
    this.emit(NetworkManagerEvent.Request, request);
    const interceptionsFinalized = request.finalizeInterceptions();
    if (loadingFailed) {
      // Emit the failure once the request's interception handlers have run,
      // using the session that reported it.
      void interceptionsFinalized.finally(() => {
        this.#emitLoadingFailed(loadingFailed.client, loadingFailed.event);
      });
    }
  }

  #trackInitiator(
    request: CdpHTTPRequest,
    event: Protocol.Network.RequestWillBeSentEvent,
    frame: Frame | null,
    redirectChain: CdpHTTPRequest[],
  ): void {
    const frameId = event.frameId;
    if (!frameId) {
      return;
    }
    const previousHop = event.redirectResponse ? redirectChain.at(-1) : null;
    if (previousHop) {
      // A redirect hop continues the same request, so it keeps the initiator
      // of the first hop. Looking it up again could fail: the document whose
      // script started a navigation may already be gone.
      request._initiatorRequest = previousHop._initiatorRequest;
    } else {
      const initiatorUrl = initiatorUrlOf(event.initiator);
      if (initiatorUrl) {
        request._initiatorRequest = this.#findInitiatorRequest(
          frameId,
          frame,
          initiatorUrl,
        );
      }
    }
    if (request.isNavigationRequest()) {
      // The frame keeps its current document until the navigation commits,
      // see frameNavigated().
      const pending = this.#pendingNavigations.get(frameId);
      if (previousHop && pending?.at(-1) === previousHop) {
        pending.push(request);
      } else {
        this.#pendingNavigations.set(frameId, [request]);
      }
      return;
    }
    if (
      event.type === 'Document' ||
      event.type === 'Script' ||
      event.type === 'Stylesheet'
    ) {
      this.#addInitiatorCandidate(frameId, request);
    }
  }

  #addInitiatorCandidate(frameId: string, request: CdpHTTPRequest): void {
    let candidates = this.#initiatorCandidates.get(frameId);
    if (!candidates) {
      candidates = new Map();
      this.#initiatorCandidates.set(frameId, candidates);
    }
    const url = withoutFragment(request.url());
    if (!candidates.has(url)) {
      candidates.set(url, request);
    }
  }

  /**
   * Replaces the candidates of a frame when it commits a navigation: the
   * requests of the previous document are dropped, and the committed
   * navigation request, with its redirect hops, becomes the first candidate
   * of the new document. A main frame navigation also drops the candidates of
   * every other frame.
   */
  frameNavigated(
    frameId: string,
    loaderId: string,
    url: string,
    isMainFrame: boolean,
  ): void {
    const pending = this.#pendingNavigations.get(frameId);
    if (isMainFrame) {
      for (const id of [...this.#initiatorCandidates.keys()]) {
        this.#dropInitiatorCandidates(id);
      }
      this.#pendingNavigations.clear();
    } else {
      this.#dropInitiatorCandidates(frameId);
      this.#pendingNavigations.delete(frameId);
    }
    if (
      pending &&
      (pending[0]!.id === loaderId ||
        withoutFragment(pending.at(-1)!.url()) === withoutFragment(url))
    ) {
      for (const request of pending) {
        this.#addInitiatorCandidate(frameId, request);
      }
    }
  }

  /**
   * Looks for a request for the URL in the frame, then in its parent frames,
   * then in the other frames of the page. A script of a parent frame can
   * start a request in a child frame (creating an iframe, calling the
   * child's `fetch`) and a script of a child frame can start one in a parent
   * frame (navigating `top`, calling `parent.fetch`).
   */
  #findInitiatorRequest(
    frameId: string,
    frame: Frame | null,
    url: string,
  ): CdpHTTPRequest | null {
    const searched = new Set<string>();
    const search = (id: string) => {
      searched.add(id);
      return this.#initiatorCandidates.get(id)?.get(url);
    };
    let request = search(frameId);
    for (
      let parent = frame?.parentFrame();
      !request && parent;
      parent = parent.parentFrame()
    ) {
      request = search(parent._id);
    }
    for (const id of this.#initiatorCandidates.keys()) {
      if (request) {
        break;
      }
      if (!searched.has(id)) {
        request = search(id);
      }
    }
    return request ?? null;
  }

  /**
   * Forgets the requests of the current document of a frame. The request
   * for that document also forgets its own initiator: the next document is
   * often started by a script of this one, so without this a frame that
   * navigates itself repeatedly would keep every earlier document, and their
   * scripts and responses, reachable through the initiator links.
   */
  #dropInitiatorCandidates(frameId: string): void {
    const candidates = this.#initiatorCandidates.get(frameId);
    if (!candidates) {
      return;
    }
    this.#initiatorCandidates.delete(frameId);
    for (const request of candidates.values()) {
      if (request.resourceType() === 'document') {
        request._initiatorRequest = null;
      }
    }
  }

  /**
   * Forgets the requests of a detached frame.
   */
  frameDetached(frameId: string): void {
    this.#dropInitiatorCandidates(frameId);
    this.#pendingNavigations.delete(frameId);
  }

  #onRequestWillBeSentExtraInfo(
    _client: CDPSession,
    event: Protocol.Network.RequestWillBeSentExtraInfoEvent,
  ): void {
    const request = this.#networkEventManager.getRequest(event.requestId);
    if (request) {
      request.updateHeaders(event.headers);
    } else {
      this.#networkEventManager.requestExtraInfo(event.requestId).push(event);
    }
  }

  #onRequestServedFromCache(
    client: CDPSession,
    event: Protocol.Network.RequestServedFromCacheEvent,
  ): void {
    const requestWillBeSent = this.#networkEventManager.getRequestWillBeSent(
      event.requestId,
    );
    let request = this.#networkEventManager.getRequest(event.requestId);
    // Requests served from memory cannot be intercepted.
    if (request) {
      request._fromMemoryCache = true;
    }
    // If request ended up being served from cache, we need to convert
    // requestWillBeSentEvent to a HTTP request.
    if (!request && requestWillBeSent) {
      this.#onRequest(client, requestWillBeSent.event, undefined, client, true);
      request = this.#networkEventManager.getRequest(event.requestId);
    }
    if (!request) {
      this.#logger?.(DEBUG_PREFIXES.error)?.(
        new Error(
          `Request ${event.requestId} was served from cache but we could not find the corresponding request object`,
        ),
      );
      return;
    }
    this.emit(NetworkManagerEvent.RequestServedFromCache, request);
  }

  #handleRequestRedirect(
    _client: CDPSession,
    request: CdpHTTPRequest,
    responsePayload: Protocol.Network.Response,
    extraInfo: Protocol.Network.ResponseReceivedExtraInfoEvent | null,
  ): void {
    // A redirect paused at the response stage was already emitted.
    const pausedResponse = request._response?._awaitingNetworkResponse
      ? request._response
      : null;
    pausedResponse?._update(responsePayload, extraInfo);
    const response =
      pausedResponse ??
      new CdpHTTPResponse(
        request,
        responsePayload,
        extraInfo,
        this.#userResponseInterceptionEnabled,
      );
    request._response = response;
    request._redirectChain.push(request);
    response._resolveBody(
      new Error('Response body is unavailable for redirect responses'),
    );
    this.#forgetRequest(request, false);
    if (!pausedResponse) {
      this.emit(NetworkManagerEvent.Response, response);
    }
    this.emit(NetworkManagerEvent.RequestFinished, request);
  }

  #emitResponseEvent(
    _client: CDPSession,
    responseReceived: Protocol.Network.ResponseReceivedEvent,
    extraInfo: Protocol.Network.ResponseReceivedExtraInfoEvent | null,
  ): void {
    const request = this.#networkEventManager.getRequest(
      responseReceived.requestId,
    );
    // FileUpload sends a response without a matching request.
    if (!request) {
      return;
    }

    const extraInfos = this.#networkEventManager.responseExtraInfo(
      responseReceived.requestId,
    );
    if (extraInfos.length) {
      this.#logger?.(DEBUG_PREFIXES.error)?.(
        new Error(
          'Unexpected extraInfo events for request ' +
            responseReceived.requestId,
        ),
      );
    }

    // Chromium sends wrong extraInfo events for responses served from cache.
    // See https://github.com/puppeteer/puppeteer/issues/9965 and
    // https://crbug.com/1340398.
    if (responseReceived.response.fromDiskCache) {
      extraInfo = null;
    }

    // A response paused at the response stage was already emitted.
    if (request._response?._awaitingNetworkResponse) {
      request._response._update(responseReceived.response, extraInfo);
      return;
    }

    const response = new CdpHTTPResponse(
      request,
      responseReceived.response,
      extraInfo,
      this.#userResponseInterceptionEnabled,
    );
    request._response = response;
    this.emit(NetworkManagerEvent.Response, response);
  }

  #onResponseReceived(
    client: CDPSession,
    event: Protocol.Network.ResponseReceivedEvent,
  ): void {
    const request = this.#networkEventManager.getRequest(event.requestId);
    let extraInfo = null;
    if (request && !request._fromMemoryCache && event.hasExtraInfo) {
      extraInfo = this.#networkEventManager
        .responseExtraInfo(event.requestId)
        .shift();
      if (!extraInfo) {
        // Wait until we get the corresponding ExtraInfo event.
        this.#networkEventManager.queueEventGroup(event.requestId, {
          responseReceivedEvent: event,
        });
        return;
      }
    }
    this.#emitResponseEvent(client, event, extraInfo);
  }

  #onResponseReceivedExtraInfo(
    client: CDPSession,
    event: Protocol.Network.ResponseReceivedExtraInfoEvent,
  ): void {
    // We may have skipped a redirect response/request pair due to waiting for
    // this ExtraInfo event. If so, continue that work now that we have the
    // request.
    const redirectInfo = this.#networkEventManager.takeQueuedRedirectInfo(
      event.requestId,
    );
    if (redirectInfo) {
      this.#networkEventManager.responseExtraInfo(event.requestId).push(event);
      this.#onRequest(
        redirectInfo.client,
        redirectInfo.event,
        redirectInfo.fetchRequestId,
        redirectInfo.fetchClient,
      );
      return;
    }

    // We may have skipped response and loading events because we didn't have
    // this ExtraInfo event yet. If so, emit those events now.
    const queuedEvents = this.#networkEventManager.getQueuedEventGroup(
      event.requestId,
    );
    if (queuedEvents) {
      this.#networkEventManager.forgetQueuedEventGroup(event.requestId);
      this.#emitResponseEvent(
        client,
        queuedEvents.responseReceivedEvent,
        event,
      );
      if (queuedEvents.loadingFinishedEvent) {
        this.#emitLoadingFinished(client, queuedEvents.loadingFinishedEvent);
      }
      if (queuedEvents.loadingFailedEvent) {
        this.#emitLoadingFailed(client, queuedEvents.loadingFailedEvent);
      }
      return;
    }

    // Wait until we get another event that can use this ExtraInfo event.
    this.#networkEventManager.responseExtraInfo(event.requestId).push(event);
  }

  #forgetRequest(request: CdpHTTPRequest, events: boolean): void {
    // Settle the body so `response.content()` does not wait forever. Under
    // certain conditions we never get the Network.responseReceived event from
    // protocol (@see https://crbug.com/883475), so the response can be
    // missing. A body that was already settled (e.g. rejected for a redirect)
    // keeps its value.
    request.response()?._resolveBody();
    if (request._response) {
      this.#pausedResponses.delete(request._response);
    }

    const requestId = request.id;
    const interceptionId = request._interceptionId;

    this.#networkEventManager.forgetRequest(requestId);
    if (interceptionId !== undefined) {
      this.#attemptedAuthentications.delete(interceptionId);
    }

    if (events) {
      this.#networkEventManager.forget(requestId);
    }
  }

  #onLoadingFinished(
    client: CDPSession,
    event: Protocol.Network.LoadingFinishedEvent,
  ): void {
    // If the response event for this request is still waiting on a
    // corresponding ExtraInfo event, then wait to emit this event too.
    const queuedEvents = this.#networkEventManager.getQueuedEventGroup(
      event.requestId,
    );
    if (queuedEvents) {
      queuedEvents.loadingFinishedEvent = event;
    } else {
      this.#emitLoadingFinished(client, event);
    }
  }

  #emitLoadingFinished(
    client: CDPSession,
    event: Protocol.Network.LoadingFinishedEvent,
  ): void {
    const request = this.#networkEventManager.getRequest(event.requestId);
    // For certain requestIds we never receive requestWillBeSent event.
    // @see https://crbug.com/750469
    if (!request) {
      return;
    }

    this.#adoptCdpSessionIfNeeded(client, request);

    request.response()?._setEncodedDataLength(event.encodedDataLength);
    this.#forgetRequest(request, true);
    this.emit(NetworkManagerEvent.RequestFinished, request);
  }

  #onLoadingFailed(
    client: CDPSession,
    event: Protocol.Network.LoadingFailedEvent,
  ): void {
    // If the response event for this request is still waiting on a
    // corresponding ExtraInfo event, then wait to emit this event too.
    const queuedEvents = this.#networkEventManager.getQueuedEventGroup(
      event.requestId,
    );
    if (queuedEvents) {
      queuedEvents.loadingFailedEvent = event;
    } else {
      this.#emitLoadingFailed(client, event);
    }
  }

  #emitLoadingFailed(
    client: CDPSession,
    event: Protocol.Network.LoadingFailedEvent,
  ): void {
    const request = this.#networkEventManager.getRequest(event.requestId);
    if (!request) {
      // With request interception enabled, the request is only created on
      // Fetch.requestPaused, which can arrive after Network.loadingFailed.
      // Keep the failure until then so that `requestfailed` is still emitted.
      if (this.#userRequestInterceptionEnabled) {
        this.#networkEventManager.storeLoadingFailedBeforeRequest(
          event.requestId,
          event,
          client,
        );
      }
      // For certain requestIds we never receive requestWillBeSent event.
      // @see https://crbug.com/750469
      return;
    }
    this.#adoptCdpSessionIfNeeded(client, request);
    request._failureText = event.errorText || event.blockedReason || null;
    this.#forgetRequest(request, true);
    this.emit(NetworkManagerEvent.RequestFailed, request);
  }

  #adoptCdpSessionIfNeeded(client: CDPSession, request: CdpHTTPRequest): void {
    // Document requests for OOPIFs start in the parent frame but are
    // adopted by their child frame, meaning their loadingFinished and
    // loadingFailed events are fired on the child session. In this case
    // we reassign the request CDPSession to ensure all subsequent
    // actions use the correct session (e.g. retrieving response body in
    // HTTPResponse). The same applies to main worker script requests.
    if (client !== request.client) {
      request.client = client;
    }
  }
}

/**
 * The URL of the resource that started a request, picked as in the DevTools
 * Network panel: the top frame of the initiator stack for script initiators,
 * otherwise the initiator URL.
 */
function initiatorUrlOf(
  initiator: Protocol.Network.Initiator | undefined,
): string | undefined {
  if (!initiator) {
    return undefined;
  }
  switch (initiator.type) {
    case 'script': {
      for (let stack = initiator.stack; stack; stack = stack.parent) {
        const [topFrame] = stack.callFrames;
        if (topFrame) {
          return topFrame.url ? withoutFragment(topFrame.url) : undefined;
        }
      }
      return initiator.url ? withoutFragment(initiator.url) : undefined;
    }
    case 'parser':
    case 'SignedExchange':
      return initiator.url ? withoutFragment(initiator.url) : undefined;
    default:
      return undefined;
  }
}

function withoutFragment(url: string): string {
  const index = url.indexOf('#');
  return index === -1 ? url : url.slice(0, index);
}
