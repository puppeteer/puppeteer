/**
 * @license
 * Copyright 2024 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {EventEmitter} from '../../common/EventEmitter.js';
import {inertIfDisposed} from '../../util/decorators.js';
import {DisposableStack, disposeSymbol} from '../../util/disposable.js';

import type {BrowsingContext} from './BrowsingContext.js';
import type {Request} from './Request.js';

/**
 * @internal
 */
export interface NavigationInfo {
  url: string;
  timestamp: Date;
}

/**
 * @internal
 */
export class Navigation extends EventEmitter<{
  /** Emitted when navigation has a request associated with it. */
  request: Request;
  /** Emitted when navigation committed. */
  committed: void;
  /** Emitted when fragment navigation occurred. */
  fragment: NavigationInfo;
  /** Emitted when navigation failed. */
  failed: NavigationInfo;
  /** Emitted when navigation was aborted. */
  aborted: NavigationInfo;
}> {
  static from(context: BrowsingContext, id?: string | null): Navigation {
    const navigation = new Navigation(context, id);
    navigation.#initialize();
    return navigation;
  }

  #request: Request | undefined;
  #navigation: Navigation | undefined;
  readonly #browsingContext: BrowsingContext;
  readonly #disposables = new DisposableStack();
  #id?: string | null;
  readonly #committedNavigations = new Set<string>();

  private constructor(context: BrowsingContext, id?: string | null) {
    super();

    this.#browsingContext = context;
    if (id !== undefined && id !== null) {
      this.#id = id;
    }
  }

  #setRequest(request: Request) {
    const currentRequest = request.lastRedirect ?? request;
    this.#request = currentRequest;
    this.emit('request', currentRequest);
  }

  #initialize() {
    if (this.#id !== undefined && this.#id !== null) {
      const request = this.#browsingContext.getNavigationRequest(this.#id);
      if (request) {
        this.#setRequest(request);
      }
    }

    const browsingContextEmitter = this.#disposables.use(
      new EventEmitter(this.#browsingContext),
    );
    browsingContextEmitter.once('closed', () => {
      this.emit('failed', {
        url: this.#browsingContext.url,
        timestamp: new Date(),
      });
      this.dispose();
    });

    browsingContextEmitter.on('request', request => {
      if (
        request.navigation === undefined ||
        // If a request with a navigation ID comes in, then the navigation ID is
        // for this navigation.
        !this.#matches(request.navigation)
      ) {
        return;
      }

      this.#setRequest(request);
    });

    const sessionEmitter = this.#disposables.use(
      new EventEmitter(this.#session),
    );
    sessionEmitter.on('browsingContext.navigationStarted', info => {
      if (
        info.context !== this.#browsingContext.id ||
        (this.#navigation !== undefined && !this.#navigation.disposed)
      ) {
        return;
      }
      this.#navigation = Navigation.from(
        this.#browsingContext,
        info.navigation,
      );
      const nestedEmitter = this.#disposables.use(
        new EventEmitter(this.#navigation),
      );
      nestedEmitter.once('committed', () => {
        this.emit('committed', undefined);
        this.dispose();
      });
    });

    sessionEmitter.on('browsingContext.navigationCommitted', info => {
      if (
        info.context !== this.#browsingContext.id ||
        info.navigation === null
      ) {
        return;
      }
      // Record the commit even if it does not match this navigation. A
      // nested navigation can commit and then finish this navigation.
      this.#committedNavigations.add(info.navigation);
      if (!this.#matches(info.navigation)) {
        return;
      }
      this.emit('committed', undefined);
      this.dispose();
    });

    for (const eventName of [
      'browsingContext.domContentLoaded',
      'browsingContext.load',
    ] as const) {
      sessionEmitter.on(eventName, info => {
        if (
          info.context !== this.#browsingContext.id ||
          info.navigation === null ||
          // Lifecycle events that come before the commit are from the
          // previous document. Browsers can report them with the ID of the
          // new navigation (e.g. the error page of a failed navigation).
          !this.#committedNavigations.has(info.navigation) ||
          !this.#matches(info.navigation)
        ) {
          return;
        }

        this.dispose();
      });
    }

    // Per spec, a navigation that becomes a download ends with
    // downloadWillBegin alone (browsingContext.navigate waits for "download
    // started"), which is what Firefox sends. Chrome sends navigationFailed
    // first, so only end a navigation whose ID matches: by then the next
    // navigation may have started.
    sessionEmitter.on('browsingContext.downloadWillBegin', info => {
      if (
        info.context !== this.#browsingContext.id ||
        info.navigation === null ||
        this.#id !== info.navigation
      ) {
        return;
      }
      this.dispose();
    });

    for (const [eventName, event] of [
      ['browsingContext.fragmentNavigated', 'fragment'],
      ['browsingContext.navigationFailed', 'failed'],
      ['browsingContext.navigationAborted', 'aborted'],
    ] as const) {
      sessionEmitter.on(eventName, info => {
        if (
          info.context !== this.#browsingContext.id ||
          // Note we don't check if `navigation` is null since `null` means the
          // fragment navigated.
          !this.#matches(info.navigation)
        ) {
          return;
        }

        this.emit(event, {
          url: info.url,
          timestamp: new Date(info.timestamp),
        });
        this.dispose();
      });
    }
  }

  #matches(navigation: string | null): boolean {
    if (this.#navigation !== undefined && !this.#navigation.disposed) {
      return false;
    }
    if (this.#id === undefined) {
      this.#id = navigation;
      return true;
    }
    return this.#id === navigation;
  }

  get #session() {
    return this.#browsingContext.userContext.browser.session;
  }
  get disposed(): boolean {
    return this.#disposables.disposed;
  }
  get request(): Request | undefined {
    const request =
      this.#request ??
      (this.#id !== undefined && this.#id !== null
        ? this.#browsingContext.getNavigationRequest(this.#id)
        : undefined);
    return request?.lastRedirect ?? request;
  }
  get navigation(): Navigation | undefined {
    return this.#navigation;
  }

  @inertIfDisposed
  private dispose(): void {
    this[disposeSymbol]();
  }

  override [disposeSymbol](): void {
    this.#disposables.dispose();
    super[disposeSymbol]();
  }
}
