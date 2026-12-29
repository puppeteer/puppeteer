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
  preflightedId?: Protocol.Network.RequestId;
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
   * The requests that were suspended when the main frame left a document, by
   * the loader ID of this document.
   */
  #suspendedByPage = new Map<
    Protocol.Network.LoaderId,
    Protocol.Network.RequestId[]
  >();
  #mainLoaderId: Protocol.Network.LoaderId = '';

  requestSent(event: Protocol.Network.RequestWillBeSentEvent): void {
    const {requestId, frameId, loaderId, type, initiator} = event;
    // For a preflight request, this is the request that it is sent for. If it
    // is not active, its document is not shown any more: Chrome does not always
    // report the requests that a document sends right before it is replaced.
    const preflightedId = initiator.requestId;
    const isSuspended =
      this.#suspended.has(requestId) ||
      (preflightedId !== undefined && !this.#active.has(preflightedId));
    (isSuspended ? this.#suspended : this.#active).set(requestId, {
      frameId,
      loaderId,
      isNavigationRequest: requestId === loaderId && type === 'Document',
      preflightedId,
    });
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
  }

  isSuspended(requestId: Protocol.Network.RequestId): boolean {
    return this.#suspended.has(requestId);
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
    const suspendedIds = this.#suspend(request => {
      const isFromFrame = request.frameId === frameId;
      const isNextNavigation =
        isFromFrame &&
        request.isNavigationRequest &&
        request.loaderId !== this.#mainLoaderId;
      return (
        (isMainFrame || isFromFrame) &&
        // Requests of the new document can arrive before the navigation event.
        request.loaderId !== loaderId &&
        !isNextNavigation
      );
    });
    if (!isMainFrame) {
      return;
    }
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
    this.#suspend(request => {
      return request.frameId === frameId;
    });
  }

  #suspend(
    predicate: (request: PendingRequest) => boolean,
  ): Protocol.Network.RequestId[] {
    const requests = Array.from(this.#active).filter(([, request]) => {
      // Chrome does not report the frame and the document of a preflight
      // request. They are those of the request that it was sent for.
      return predicate(
        this.#active.get(request.preflightedId ?? '') ?? request,
      );
    });
    return requests.map(([requestId, request]) => {
      this.#active.delete(requestId);
      this.#suspended.set(requestId, request);
      return requestId;
    });
  }
}
