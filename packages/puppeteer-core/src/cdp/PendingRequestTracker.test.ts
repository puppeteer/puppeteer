/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {describe, it} from 'node:test';

import type {Protocol} from 'devtools-protocol';
import expect from 'expect';

import {PendingRequestTracker} from './PendingRequestTracker.js';

describe('PendingRequestTracker', () => {
  /**
   * The main frame shows the document `page-1`, which contains `iframe` with
   * the document `iframe-1`.
   */
  function createTracker() {
    const tracker = new PendingRequestTracker();
    tracker.frameNavigated('main', 'page-1', true);
    tracker.frameNavigated('iframe', 'iframe-1', false);
    return tracker;
  }

  function sendRequest(
    tracker: PendingRequestTracker,
    requestId: string,
    event: Partial<Protocol.Network.RequestWillBeSentEvent>,
  ) {
    return tracker.requestSent({
      requestId,
      loaderId: '',
      type: 'Fetch',
      initiator: {type: 'script'},
      ...event,
    } as Protocol.Network.RequestWillBeSentEvent);
  }

  function sendNavigationRequest(
    tracker: PendingRequestTracker,
    frameId: string,
    loaderId: string,
  ) {
    sendRequest(tracker, loaderId, {frameId, loaderId, type: 'Document'});
  }

  function sendPreflightRequest(
    tracker: PendingRequestTracker,
    requestId: string,
    preflightedId: string,
  ) {
    sendRequest(tracker, requestId, {
      initiator: {type: 'preflight', requestId: preflightedId},
    });
  }

  /**
   * `FrameManager` detaches the iframe after it reports the navigation.
   */
  function leavePage(tracker: PendingRequestTracker) {
    tracker.frameNavigated('main', 'page-2', true);
    tracker.frameDetached('iframe');
  }

  function suspendedOf(tracker: PendingRequestTracker, requestIds: string[]) {
    return requestIds.filter(requestId => {
      return tracker.isSuspended(requestId);
    });
  }

  it('should suspend the requests of a page that was left', () => {
    const tracker = createTracker();
    sendNavigationRequest(tracker, 'main', 'page-1');
    sendRequest(tracker, 'main', {frameId: 'main', loaderId: 'page-1'});
    sendRequest(tracker, 'iframe', {frameId: 'iframe', loaderId: 'iframe-1'});
    // Chrome does not report the document of a worker script.
    sendRequest(tracker, 'worker', {frameId: 'main', type: 'Script'});
    const requestIds = ['page-1', 'main', 'iframe', 'worker'];
    expect(suspendedOf(tracker, requestIds)).toEqual([]);

    leavePage(tracker);
    expect(suspendedOf(tracker, requestIds)).toEqual(requestIds);
  });

  it('should not suspend requests of the new page and of the next navigation', () => {
    const tracker = createTracker();
    sendRequest(tracker, 'early', {frameId: 'main', loaderId: 'page-2'});
    sendNavigationRequest(tracker, 'main', 'page-3');

    leavePage(tracker);
    expect(suspendedOf(tracker, ['early', 'page-3'])).toEqual([]);

    // `FrameManager` can report the same document again.
    tracker.frameNavigated('main', 'page-2', true);
    expect(suspendedOf(tracker, ['early', 'page-3'])).toEqual([]);
  });

  it('should suspend the requests of a frame that navigates or is detached', () => {
    const tracker = createTracker();
    sendRequest(tracker, 'main', {frameId: 'main', loaderId: 'page-1'});
    sendRequest(tracker, 'old', {frameId: 'iframe', loaderId: 'iframe-1'});
    tracker.frameNavigated('iframe', 'iframe-2', false);
    sendRequest(tracker, 'new', {frameId: 'iframe', loaderId: 'iframe-2'});
    const requestIds = ['main', 'old', 'new'];
    expect(suspendedOf(tracker, requestIds)).toEqual(['old']);

    tracker.frameDetached('iframe');
    expect(suspendedOf(tracker, requestIds)).toEqual(['old', 'new']);
  });

  it('should suspend the navigation request of a frame that navigates again', () => {
    const tracker = createTracker();
    const requestIds = ['iframe-2', 'iframe-3'];
    sendNavigationRequest(tracker, 'iframe', 'iframe-2');
    sendNavigationRequest(tracker, 'iframe', 'iframe-3');
    tracker.frameNavigated('iframe', 'iframe-2', false);
    expect(suspendedOf(tracker, requestIds)).toEqual([]);

    tracker.frameNavigated('iframe', 'iframe-3', false);
    expect(suspendedOf(tracker, requestIds)).toEqual(['iframe-2']);

    // There is no request for about:blank.
    tracker.frameNavigated('iframe', 'about-blank', false);
    expect(suspendedOf(tracker, requestIds)).toEqual(requestIds);
  });

  it('should suspend the earlier navigation requests of an activated page', () => {
    const tracker = createTracker();
    sendNavigationRequest(tracker, 'prerendered', 'prerendered-1');
    // The page navigates before it is activated. Only its last document is
    // reported when it becomes the main frame.
    sendNavigationRequest(tracker, 'prerendered', 'prerendered-2');
    tracker.requestEnded('prerendered-2');

    tracker.frameNavigated('prerendered', 'prerendered-2', true);
    expect(tracker.isSuspended('prerendered-1')).toBe(true);
  });

  it('should resume the requests of a restored page', () => {
    const tracker = createTracker();
    sendRequest(tracker, 'main', {frameId: 'main', loaderId: 'page-1'});
    sendRequest(tracker, 'iframe', {frameId: 'iframe', loaderId: 'iframe-1'});
    sendRequest(tracker, 'ended', {frameId: 'main', loaderId: 'page-1'});
    leavePage(tracker);
    sendRequest(tracker, 'new', {frameId: 'main', loaderId: 'page-2'});
    tracker.requestEnded('ended');
    const requestIds = ['main', 'iframe', 'new'];
    expect(suspendedOf(tracker, requestIds)).toEqual(['main', 'iframe']);

    expect(tracker.frameNavigated('main', 'page-1', true)).toEqual({
      suspendedIds: ['new'],
      resumedIds: ['main', 'iframe'],
    });
    expect(suspendedOf(tracker, requestIds)).toEqual(['new']);
  });

  it('should not resume the requests of a frame that navigated or was detached', () => {
    const tracker = createTracker();
    sendRequest(tracker, 'old', {frameId: 'iframe', loaderId: 'iframe-1'});
    expect(tracker.frameNavigated('iframe', 'iframe-2', false)).toEqual({
      suspendedIds: ['old'],
      resumedIds: [],
    });
    sendRequest(tracker, 'removed', {frameId: 'iframe', loaderId: 'iframe-2'});
    expect(tracker.frameDetached('iframe')).toEqual(['removed']);
    sendRequest(tracker, 'main', {frameId: 'main', loaderId: 'page-1'});
    leavePage(tracker);

    const {resumedIds} = tracker.frameNavigated('main', 'page-1', true);
    expect(resumedIds).toEqual(['main']);
    expect(suspendedOf(tracker, ['old', 'removed', 'main'])).toEqual([
      'old',
      'removed',
    ]);
  });

  it('should only resume the requests of pages that Chrome can restore', () => {
    const tracker = new PendingRequestTracker();
    for (let i = 1; i <= 8; i++) {
      tracker.frameNavigated('main', `page-${i}`, true);
      sendRequest(tracker, `request-${i}`, {
        frameId: 'main',
        loaderId: `page-${i}`,
      });
    }

    // Seven pages were left, and Chrome keeps six of them.
    const page2 = tracker.frameNavigated('main', 'page-2', true);
    expect(page2.resumedIds).toEqual(['request-2']);
    expect(tracker.isSuspended('request-2')).toBe(false);

    const page1 = tracker.frameNavigated('main', 'page-1', true);
    expect(page1.resumedIds).toEqual([]);
    expect(tracker.isSuspended('request-1')).toBe(true);
  });

  it('should suspend a preflight request with the request that it is sent for', () => {
    const tracker = createTracker();
    sendRequest(tracker, 'main', {frameId: 'main', loaderId: 'page-1'});
    sendPreflightRequest(tracker, 'main-preflight', 'main');
    sendRequest(tracker, 'iframe', {frameId: 'iframe', loaderId: 'iframe-1'});
    sendPreflightRequest(tracker, 'iframe-preflight', 'iframe');
    const requestIds = ['main-preflight', 'iframe-preflight'];
    expect(suspendedOf(tracker, requestIds)).toEqual([]);

    tracker.frameNavigated('iframe', 'iframe-2', false);
    expect(suspendedOf(tracker, requestIds)).toEqual(['iframe-preflight']);

    leavePage(tracker);
    expect(suspendedOf(tracker, requestIds)).toEqual(requestIds);
  });

  it('should suspend a preflight request that arrives after its page was left', () => {
    const tracker = createTracker();
    sendRequest(tracker, 'main', {frameId: 'main', loaderId: 'page-1'});
    leavePage(tracker);
    sendPreflightRequest(tracker, 'preflight-1', 'main');
    sendPreflightRequest(tracker, 'preflight-2', 'not-reported');
    expect(tracker.isSuspended('preflight-1')).toBe(true);
    expect(tracker.isSuspended('preflight-2')).toBe(true);
  });

  it('should resume a preflight request that arrives before the request that it is sent for', () => {
    const tracker = createTracker();
    const event = {frameId: 'main', loaderId: 'page-1'};
    sendPreflightRequest(tracker, 'preflight', 'main');
    expect(tracker.isSuspended('preflight')).toBe(true);

    expect(sendRequest(tracker, 'main', event)).toEqual(['preflight']);
    expect(tracker.isSuspended('preflight')).toBe(false);
    // A redirect has the same request ID.
    expect(sendRequest(tracker, 'main', event)).toEqual([]);

    leavePage(tracker);
    expect(tracker.isSuspended('preflight')).toBe(true);
    const {resumedIds} = tracker.frameNavigated('main', 'page-1', true);
    expect(resumedIds).toEqual(['main', 'preflight']);
  });

  it('should not resume an early preflight request that ended or whose page was left', () => {
    const tracker = createTracker();
    const event = {frameId: 'main', loaderId: 'page-2'};
    sendPreflightRequest(tracker, 'left', 'request-1');
    leavePage(tracker);
    sendPreflightRequest(tracker, 'ended', 'request-2');
    tracker.requestEnded('ended');

    expect(sendRequest(tracker, 'request-1', event)).toEqual([]);
    expect(sendRequest(tracker, 'request-2', event)).toEqual([]);
    expect(suspendedOf(tracker, ['left', 'ended'])).toEqual(['left', 'ended']);
  });

  it('should not handle other requests with an initiator request as preflight requests', () => {
    const tracker = createTracker();
    sendRequest(tracker, 'ended', {frameId: 'main', loaderId: 'page-1'});
    tracker.requestEnded('ended');
    sendRequest(tracker, 'other', {
      frameId: 'main',
      loaderId: 'page-1',
      initiator: {type: 'other', requestId: 'ended'},
    });
    expect(tracker.isSuspended('other')).toBe(false);

    leavePage(tracker);
    expect(tracker.isSuspended('other')).toBe(true);
  });
});
