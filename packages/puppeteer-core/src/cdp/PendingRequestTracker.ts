/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type {Protocol} from 'devtools-protocol';

interface PendingRequest {
  frameId?: Protocol.Page.FrameId;
  loaderId?: Protocol.Network.LoaderId;
  isNavigationRequest: boolean;
}

/**
 * Tracks which pending requests are suspended. Chrome does not report how these
 * requests end.
 *
 * These are mainly the requests of documents that are not shown any more. If
 * Chrome restores a document from the back/forward cache, it also resumes the
 * requests of this document.
 *
 * @internal
 */
export class PendingRequestTracker {
  #active = new Map<Protocol.Network.RequestId, PendingRequest>();
  #suspended = new Map<Protocol.Network.RequestId, PendingRequest>();
  /**
   * The IDs of the requests that the preflight requests are sent for, by the ID
   * of the preflight request.
   */
  #preflightedIds = new Map<
    Protocol.Network.RequestId,
    Protocol.Network.RequestId
  >();
  /**
   * The requests that were suspended when the main frame left a document, by
   * the loader ID of this document.
   */
  #suspendedByPage = new Map<
    Protocol.Network.LoaderId,
    Protocol.Network.RequestId[]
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
   * Returns whether this resumes a preflight request. Chrome can report it
   * before the request that it is sent for.
   */
  requestSent(event: Protocol.Network.RequestWillBeSentEvent): boolean {
    const {requestId, frameId, loaderId, type, initiator} = event;
    if (initiator.requestId !== undefined) {
      this.#preflightedIds.set(requestId, initiator.requestId);
      return false;
    }
    const isSuspended = this.#suspended.has(requestId);
    (isSuspended ? this.#suspended : this.#active).set(requestId, {
      frameId,
      loaderId,
      isNavigationRequest: requestId === loaderId && type === 'Document',
    });
    return (
      !isSuspended &&
      Array.from(this.#preflightedIds.values()).includes(requestId)
    );
  }

  /**
   * With request interception enabled, Chrome sends only a
   * `Fetch.requestPaused` event for some requests, for example for downloads.
   */
  requestSentWithoutNetworkEvents(requestId: Protocol.Fetch.RequestId): void {
    this.#suspended.set(requestId, {isNavigationRequest: false});
  }

  requestEnded(requestId: Protocol.Network.RequestId): void {
    this.#active.delete(requestId);
    this.#suspended.delete(requestId);
    this.#preflightedIds.delete(requestId);
  }

  isSuspended(requestId: Protocol.Network.RequestId): boolean {
    const preflightedId = this.#preflightedIds.get(requestId);
    if (preflightedId === undefined) {
      return this.#suspended.has(requestId);
    }
    // Chrome does not report the document of a preflight request. It is the
    // document of the request that the preflight request is sent for. If this
    // request is not known, Chrome either reports it soon, or its document was
    // replaced right after sending it.
    return !this.#active.has(preflightedId);
  }

  /**
   * Must be called before the child frames of the previous document are
   * detached. Otherwise, their requests are not resumed with the document.
   */
  frameNavigated(
    frameId: Protocol.Page.FrameId,
    loaderId: Protocol.Network.LoaderId,
    isMainFrame: boolean,
  ): void {
    const currentFrameLoaderId = isMainFrame
      ? this.#mainLoaderId
      : this.#childLoaderIds.get(frameId);
    const lastNavigationRequest = Array.from(this.#active.values())
      .filter(request => {
        return request.frameId === frameId && request.isNavigationRequest;
      })
      .at(-1);
    const suspendedIds = this.#suspend(request => {
      // Only the last navigation request can be for the next document. An
      // earlier one is still active if its document was not reported, for
      // example if a prerendered page navigates before it is activated.
      const isNextNavigation =
        request === lastNavigationRequest &&
        request.loaderId !== currentFrameLoaderId;
      return (
        (isMainFrame || request.frameId === frameId) &&
        // Requests of the new document can arrive before the navigation event.
        request.loaderId !== loaderId &&
        !isNextNavigation
      );
    });
    if (!isMainFrame) {
      this.#childLoaderIds.set(frameId, loaderId);
      return;
    }
    this.#childLoaderIds.clear();
    if (suspendedIds.length > 0) {
      this.#suspendedByPage.set(this.#mainLoaderId, suspendedIds);
    }
    this.#mainLoaderId = loaderId;
    for (const requestId of this.#suspendedByPage.get(loaderId) ?? []) {
      const request = this.#suspended.get(requestId);
      if (request) {
        this.#suspended.delete(requestId);
        this.#active.set(requestId, request);
      }
    }
    this.#suspendedByPage.delete(loaderId);
  }

  frameDetached(frameId: Protocol.Page.FrameId): void {
    this.#childLoaderIds.delete(frameId);
    this.#suspend(request => {
      return request.frameId === frameId;
    });
  }

  #suspend(
    predicate: (request: PendingRequest) => boolean,
  ): Protocol.Network.RequestId[] {
    const requests = Array.from(this.#active).filter(([, request]) => {
      return predicate(request);
    });
    return requests.map(([requestId, request]) => {
      this.#active.delete(requestId);
      this.#suspended.set(requestId, request);
      return requestId;
    });
  }
}
