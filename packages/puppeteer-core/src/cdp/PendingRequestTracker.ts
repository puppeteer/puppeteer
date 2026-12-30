/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type {Protocol} from 'devtools-protocol';

/**
 * The number of pages that Chrome keeps in the back/forward cache by default. It
 * cannot resume the requests of other pages.
 */
const MAX_SUSPENDED_PAGES = 6;

interface PendingRequest {
  frameId?: Protocol.Page.FrameId;
  loaderId: Protocol.Network.LoaderId;
}

type PendingRequests = Map<Protocol.Network.RequestId, PendingRequest>;

/**
 * Tracks which pending requests are suspended. Chrome does not report how these
 * requests end.
 *
 * These are mainly the requests of documents that are not shown any more. If
 * Chrome restores a page from the back/forward cache, it also resumes the
 * requests of this page. The requests that Chrome cannot resume are not tracked
 * any more, but they stay suspended.
 *
 * @internal
 */
export class PendingRequestTracker {
  #active: PendingRequests = new Map();
  /**
   * The requests that were suspended when the main frame left a document, by
   * the loader ID of this document. The document that was left first is the
   * first one.
   */
  #suspendedByPage = new Map<Protocol.Network.LoaderId, PendingRequests>();
  /**
   * The IDs of the preflight requests that Chrome reported before the request
   * that they are sent for, by the ID of this request.
   */
  #earlyPreflightIds = new Map<
    Protocol.Network.RequestId,
    Set<Protocol.Network.RequestId>
  >();
  /**
   * The loader ID of the document in the main frame.
   */
  #mainLoaderId: Protocol.Network.LoaderId = '';
  /**
   * The loader IDs of the documents in the child frames, by frame ID.
   */
  #childLoaderIds = new Map<Protocol.Page.FrameId, Protocol.Network.LoaderId>();
  /**
   * The loader IDs of the last navigation requests, by frame ID.
   */
  #lastNavigationIds = new Map<
    Protocol.Page.FrameId,
    Protocol.Network.LoaderId
  >();

  /**
   * Returns the IDs of the preflight requests that this resumes.
   */
  requestSent(
    event: Protocol.Network.RequestWillBeSentEvent,
  ): Protocol.Network.RequestId[] {
    const {requestId, frameId, loaderId, type, initiator} = event;
    // Other requests can have the ID of an initiator request as well.
    if (initiator.type === 'preflight' && initiator.requestId !== undefined) {
      this.#preflightRequestSent(requestId, initiator.requestId);
      return [];
    }
    const requests = this.#findRequests(requestId) ?? this.#active;
    requests.set(requestId, {frameId, loaderId});
    if (
      frameId !== undefined &&
      requestId === loaderId &&
      type === 'Document'
    ) {
      this.#lastNavigationIds.set(frameId, loaderId);
    }
    const preflightIds = Array.from(
      this.#earlyPreflightIds.get(requestId) ?? [],
    );
    this.#earlyPreflightIds.delete(requestId);
    for (const preflightId of preflightIds) {
      this.#preflightRequestSent(preflightId, requestId);
    }
    return preflightIds;
  }

  #preflightRequestSent(
    requestId: Protocol.Network.RequestId,
    preflightedId: Protocol.Network.RequestId,
  ): void {
    const requests = this.#findRequests(preflightedId);
    if (requests) {
      // Chrome does not report the document of a preflight request. It is the
      // document of the request that the preflight request is sent for.
      requests.set(requestId, requests.get(preflightedId)!);
      return;
    }
    // Chrome either reports this request soon, or its document was replaced
    // right after sending it.
    const preflightIds = this.#earlyPreflightIds.get(preflightedId);
    if (preflightIds) {
      preflightIds.add(requestId);
    } else {
      this.#earlyPreflightIds.set(preflightedId, new Set([requestId]));
    }
  }

  /**
   * Must be called when a request gets a response or fails.
   */
  requestEnded(requestId: Protocol.Network.RequestId): void {
    for (const requests of [
      this.#active,
      ...this.#suspendedByPage.values(),
      ...this.#earlyPreflightIds.values(),
    ]) {
      requests.delete(requestId);
    }
  }

  isSuspended(requestId: Protocol.Network.RequestId): boolean {
    return !this.#active.has(requestId);
  }

  /**
   * Must be called before the child frames of the previous document are
   * detached. Otherwise, their requests are not resumed with the document.
   *
   * Returns the IDs of the requests that this suspends and resumes.
   */
  frameNavigated(
    frameId: Protocol.Page.FrameId,
    loaderId: Protocol.Network.LoaderId,
    isMainFrame: boolean,
  ): {
    suspendedIds: Protocol.Network.RequestId[];
    resumedIds: Protocol.Network.RequestId[];
  } {
    const currentFrameLoaderId = isMainFrame
      ? this.#mainLoaderId
      : this.#childLoaderIds.get(frameId);
    const lastNavigationId = this.#lastNavigationIds.get(frameId);
    const suspended = this.#suspend(request => {
      // Only the last navigation request can be for the next document. An
      // earlier one is still active if its document was not reported, for
      // example if a prerendered page navigates before it is activated.
      const isNextNavigation =
        request.loaderId === lastNavigationId &&
        request.loaderId !== currentFrameLoaderId;
      return (
        (isMainFrame || request.frameId === frameId) &&
        // Requests of the new document can arrive before the navigation event.
        request.loaderId !== loaderId &&
        !isNextNavigation
      );
    });
    const suspendedIds = Array.from(suspended.keys());
    if (!isMainFrame) {
      this.#childLoaderIds.set(frameId, loaderId);
      return {suspendedIds, resumedIds: []};
    }

    // The other frames and the requests of the early preflight requests belong
    // to the previous page.
    this.#childLoaderIds.clear();
    this.#lastNavigationIds.clear();
    this.#earlyPreflightIds.clear();
    if (suspended.size > 0) {
      this.#suspendedByPage.set(this.#mainLoaderId, suspended);
    }
    this.#mainLoaderId = loaderId;
    const resumed: PendingRequests =
      this.#suspendedByPage.get(loaderId) ?? new Map();
    this.#suspendedByPage.delete(loaderId);
    for (const [requestId, request] of resumed) {
      this.#active.set(requestId, request);
    }
    if (this.#suspendedByPage.size > MAX_SUSPENDED_PAGES) {
      const [firstLoaderId] = this.#suspendedByPage.keys();
      this.#suspendedByPage.delete(firstLoaderId!);
    }
    return {suspendedIds, resumedIds: Array.from(resumed.keys())};
  }

  /**
   * Returns the IDs of the requests that this suspends.
   */
  frameDetached(frameId: Protocol.Page.FrameId): Protocol.Network.RequestId[] {
    this.#childLoaderIds.delete(frameId);
    this.#lastNavigationIds.delete(frameId);
    const suspended = this.#suspend(request => {
      return request.frameId === frameId;
    });
    return Array.from(suspended.keys());
  }

  #suspend(predicate: (request: PendingRequest) => boolean): PendingRequests {
    const requests = new Map(
      Array.from(this.#active).filter(([, request]) => {
        return predicate(request);
      }),
    );
    for (const requestId of requests.keys()) {
      this.#active.delete(requestId);
    }
    return requests;
  }

  #findRequests(
    requestId: Protocol.Network.RequestId,
  ): PendingRequests | undefined {
    return [this.#active, ...this.#suspendedByPage.values()].find(requests => {
      return requests.has(requestId);
    });
  }
}
