/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import {describe, it} from 'node:test';

import expect from 'expect';
import type * as Bidi from 'webdriver-bidi-protocol';

import {EventEmitter} from '../../common/EventEmitter.js';

import type {BrowsingContext} from './BrowsingContext.js';
import {Navigation} from './Navigation.js';
import {Request} from './Request.js';

const CONTEXT_ID = 'context';
const NAVIGATION_ID = 'nav-1';
const NESTED_NAVIGATION_ID = 'nav-2';
const REQUEST_ID = 'req-1';

function createBrowsingContext() {
  const session = new EventEmitter<Record<string, any>>();
  const navigationRequests = new Map<string, Request>();
  const browsingContext = Object.assign(new EventEmitter(), {
    id: CONTEXT_ID,
    url: 'about:blank',
    userContext: {browser: {session}},
    getNavigationRequest(navigationId: string) {
      return navigationRequests.get(navigationId);
    },
  });
  return {
    browsingContext: browsingContext as unknown as BrowsingContext,
    navigationRequests,
    session,
  };
}

function requestEvent(
  navigation: string | null,
  redirectCount = 0,
): Bidi.Network.BeforeRequestSentParameters {
  return {
    context: CONTEXT_ID,
    isBlocked: false,
    navigation,
    redirectCount,
    request: {
      request: REQUEST_ID,
      url: 'http://localhost/',
      method: 'GET',
      headers: [],
      cookies: [],
      headersSize: 0,
      bodySize: 0,
      destination: '',
      initiatorType: null,
      timings: {} as Bidi.Network.FetchTimingInfo,
    },
    timestamp: 0,
  };
}

function navigationInfo(
  navigation: string | null,
): Bidi.BrowsingContext.NavigationInfo {
  return {
    context: CONTEXT_ID,
    navigation,
    timestamp: 0,
    url: 'http://localhost/',
  };
}

describe('Navigation', () => {
  it('should resolve request when beforeRequestSent arrives after navigationCommitted', () => {
    const {browsingContext, navigationRequests, session} =
      createBrowsingContext();
    const navigation = Navigation.from(browsingContext, NAVIGATION_ID);

    session.emit(
      'browsingContext.navigationCommitted',
      navigationInfo(NAVIGATION_ID),
    );
    expect(navigation.disposed).toBe(true);
    expect(navigation.request).toBeUndefined();

    const request = Request.from(browsingContext, requestEvent(NAVIGATION_ID));
    navigationRequests.set(NAVIGATION_ID, request);
    browsingContext.emit('request', request);

    expect(navigation.request).toBe(request);
  });

  it('should resolve request when beforeRequestSent arrives before navigationStarted', () => {
    const {browsingContext, navigationRequests} = createBrowsingContext();
    const request = Request.from(browsingContext, requestEvent(NAVIGATION_ID));
    navigationRequests.set(NAVIGATION_ID, request);

    const navigation = Navigation.from(browsingContext, NAVIGATION_ID);

    expect(navigation.request).toBe(request);
  });

  it('should resolve the final redirected request when beforeRequestSent arrives before navigationStarted', () => {
    const {browsingContext, navigationRequests, session} =
      createBrowsingContext();
    const initialRequest = Request.from(
      browsingContext,
      requestEvent(NAVIGATION_ID, 0),
    );
    navigationRequests.set(NAVIGATION_ID, initialRequest);

    session.emit('network.beforeRequestSent', requestEvent(NAVIGATION_ID, 1));
    const redirectedRequest = initialRequest.redirect!;
    expect(redirectedRequest).toBeDefined();

    const navigation = Navigation.from(browsingContext, NAVIGATION_ID);
    expect(navigation.request).toBe(redirectedRequest);

    session.emit('network.beforeRequestSent', requestEvent(NAVIGATION_ID, 2));
    const finalRequest = redirectedRequest.redirect!;
    expect(finalRequest).toBeDefined();
    expect(navigation.request).toBe(finalRequest);
  });

  it('should resolve the final redirected request when beforeRequestSent arrives after navigationCommitted', () => {
    const {browsingContext, navigationRequests, session} =
      createBrowsingContext();
    const navigation = Navigation.from(browsingContext, NAVIGATION_ID);

    session.emit(
      'browsingContext.navigationCommitted',
      navigationInfo(NAVIGATION_ID),
    );
    expect(navigation.disposed).toBe(true);

    const initialRequest = Request.from(
      browsingContext,
      requestEvent(NAVIGATION_ID, 0),
    );
    navigationRequests.set(NAVIGATION_ID, initialRequest);
    session.emit('network.beforeRequestSent', requestEvent(NAVIGATION_ID, 1));

    expect(navigation.request).toBe(initialRequest.redirect);
  });

  it('should dispose the outer navigation when a nested navigation commits', () => {
    const {browsingContext, session} = createBrowsingContext();
    const outerNavigation = Navigation.from(browsingContext, NAVIGATION_ID);

    session.emit(
      'browsingContext.navigationStarted',
      navigationInfo(NESTED_NAVIGATION_ID),
    );
    const nestedNavigation = outerNavigation.navigation!;
    expect(nestedNavigation).toBeDefined();
    expect(outerNavigation.disposed).toBe(false);
    expect(nestedNavigation.disposed).toBe(false);

    session.emit(
      'browsingContext.navigationCommitted',
      navigationInfo(NESTED_NAVIGATION_ID),
    );

    expect(nestedNavigation.disposed).toBe(true);
    expect(outerNavigation.disposed).toBe(true);
  });

  it('should keep the outer navigation alive when a nested navigation fails', () => {
    const {browsingContext, session} = createBrowsingContext();
    const outerNavigation = Navigation.from(browsingContext, NAVIGATION_ID);

    session.emit(
      'browsingContext.navigationStarted',
      navigationInfo(NESTED_NAVIGATION_ID),
    );
    const nestedNavigation = outerNavigation.navigation!;
    expect(nestedNavigation).toBeDefined();

    session.emit(
      'browsingContext.navigationFailed',
      navigationInfo(NESTED_NAVIGATION_ID),
    );

    expect(nestedNavigation.disposed).toBe(true);
    expect(outerNavigation.disposed).toBe(false);

    session.emit(
      'browsingContext.navigationCommitted',
      navigationInfo(NAVIGATION_ID),
    );

    expect(outerNavigation.disposed).toBe(true);
  });
});
