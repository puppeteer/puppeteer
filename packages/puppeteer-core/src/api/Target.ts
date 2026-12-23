/**
 * @license
 * Copyright 2023 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type {PuppeteerLifeCycleEvent} from '../cdp/LifecycleWatcher.js';
import type {Logger} from '../common/Debug.js';
import {UnsupportedOperation} from '../common/Errors.js';

import type {Browser} from './Browser.js';
import type {BrowserContext} from './BrowserContext.js';
import type {CDPSession} from './CDPSession.js';
import type {Page} from './Page.js';
import type {WebWorker} from './WebWorker.js';

/**
 * @public
 */
export enum TargetType {
  PAGE = 'page',
  BACKGROUND_PAGE = 'background_page',
  SERVICE_WORKER = 'service_worker',
  SHARED_WORKER = 'shared_worker',
  BROWSER = 'browser',
  WEBVIEW = 'webview',
  OTHER = 'other',
  /**
   * A browser tab. With CDP, a tab target is the parent of the page target
   * that shows the tab content.
   */
  TAB = 'tab',
}

/**
 * Options for {@link Target.load}.
 *
 * @public
 * @experimental
 */
export interface LoadTargetOptions {
  /**
   * Maximum wait time in milliseconds. Pass `0` to disable the timeout.
   *
   * @defaultValue `30_000`
   */
  timeout?: number;

  /**
   * When to consider loading succeeded. Given an array of event strings,
   * loading is considered to be successful after all events have been fired.
   *
   * @defaultValue `'load'`
   */
  waitUntil?: PuppeteerLifeCycleEvent | PuppeteerLifeCycleEvent[];

  /**
   * A signal object that allows you to cancel the load wait.
   */
  signal?: AbortSignal;
}

/**
 * Target represents a
 * {@link https://chromedevtools.github.io/devtools-protocol/tot/Target/ | CDP target}.
 * In CDP a target is something that can be debugged, such as a frame, a page or a
 * worker.
 *
 * @remarks
 *
 * With CDP, Puppeteer reports all targets that it attaches to. This includes
 * `"tab"` targets and targets with a {@link Target.subtype | subtype}, such as
 * prerendered pages. Each tab has a `"tab"` target and a `"page"` target with
 * the same URL. To find the target that shows the content of a tab, check the
 * type and the subtype:
 *
 * ```ts
 * const target = await browser.waitForTarget(target => {
 *   return (
 *     target.type() === 'page' &&
 *     !target.subtype() &&
 *     target.url() === 'https://www.example.com/'
 *   );
 * });
 * ```
 *
 * @public
 */
export abstract class Target {
  /**
   * @internal
   */
  protected constructor(protected logger: Logger) {}

  /**
   * If the target is not of type `"service_worker"` or `"shared_worker"`, returns `null`.
   */
  async worker(): Promise<WebWorker | null> {
    return null;
  }

  /**
   * Returns the {@link Page} of the target, or `null` if the target has no
   * page.
   *
   * @remarks
   *
   * - A `"tab"` target and its primary `"page"` target return the same
   *   {@link Page}.
   * - A target with the `"prerender"` {@link Target.subtype | subtype} returns
   *   `null`. After Chrome activates the prerendered page, the target returns
   *   the {@link Page} of the tab.
   * - Targets that are not of type `"page"`, `"tab"`, `"webview"` or
   *   `"background_page"` return `null`.
   */
  async page(): Promise<Page | null> {
    return null;
  }

  /**
   * Forcefully creates a page for a target of any type. It is useful if you
   * want to handle a CDP target of type `other` as a page. If you deal with a
   * regular page target, use {@link Target.page}.
   *
   * @remarks
   *
   * For a `"tab"` target, forces a page for the child target that shows the
   * content of the tab, and throws if the tab has no such child yet. Throws
   * for a target with the `"prerender"` {@link Target.subtype | subtype}.
   */
  abstract asPage(): Promise<Page>;

  /**
   * Returns the URL of the target.
   *
   * @remarks
   *
   * For a `"tab"` target with CDP, `url()` returns the URL of its primary child
   * target and falls back to the tab target's own URL when no primary child has
   * a URL (for example, when the tab is unloaded).
   *
   * During normal navigations, `targetchanged` fires on the `"page"` target and
   * not on the `"tab"` target. Callers using {@link Browser.waitForTarget} to
   * wait for a URL should therefore match the `"page"` target.
   */
  abstract url(): string;

  /**
   * Creates a Chrome Devtools Protocol session attached to the target.
   */
  abstract createCDPSession(): Promise<CDPSession>;

  /**
   * Identifies what kind of target this is.
   *
   * @remarks
   *
   * See {@link https://developer.chrome.com/extensions/background_pages | docs} for more info about background pages.
   */
  abstract type(): TargetType;

  /**
   * Get the browser the target belongs to.
   */
  abstract browser(): Browser;

  /**
   * Get the browser context the target belongs to.
   */
  abstract browserContext(): BrowserContext;

  /**
   * Get the target that opened this target. Top-level targets return `null`.
   */
  abstract opener(): Target | undefined;

  /**
   * Closes the target.
   *
   * @remarks
   *
   * It does not create a {@link Page} for the target, so it also closes a
   * page target whose page could not be created. It does not run
   * `beforeunload` handlers.
   *
   * Throws if the target does not support closing, for example the browser
   * target, the target of a frame or a dedicated worker.
   *
   * Chrome destroys a service worker only after all CDP sessions attached to
   * it detach. While a different session, for example one from
   * {@link Target.createCDPSession}, stays attached to a service worker,
   * `close()` might not resolve.
   *
   * @experimental
   */
  abstract close(): Promise<void>;

  /**
   * Returns the subtype of the target, as CDP reports it. For example,
   * a prerendered page has the subtype `"prerender"`. Returns `undefined` if
   * the target has no subtype.
   *
   * @remarks
   *
   * Only supported for Chrome and the CDP protocol. With WebDriver BiDi,
   * returns `undefined`.
   */
  subtype(): string | undefined {
    return undefined;
  }

  /**
   * Returns `true` if the target is a `"tab"` target and the tab has no
   * loaded document, for example after a discard, after session restore
   * without a load, or after a renderer crash.
   *
   * @remarks
   *
   * An unloaded tab without a page target (for example, a discarded tab or a
   * tab that session restore did not load yet) returns `null` from
   * {@link Target.page}, throws from {@link Target.asPage}, and is not
   * included in {@link Browser.pages}. A crashed tab keeps its page target,
   * so {@link Target.page} still returns its {@link Page}.
   *
   * A {@link Page} that is open when its tab is discarded closes. When the
   * tab loads again, it gets a new page target and a new {@link Page}.
   *
   * Puppeteer emits `targetchanged` for the tab target when its unloaded
   * state changes.
   *
   * Only supported for Chrome and the CDP protocol. With WebDriver BiDi,
   * returns `false`.
   */
  isUnloaded(): boolean {
    return false;
  }

  /**
   * Loads an unloaded `"tab"` target without focusing the tab, waits for its
   * initial navigation to finish, and returns its {@link Page}.
   *
   * @remarks
   *
   * If the tab already has a primary page target (for example, it is already
   * loaded or crashed), returns its {@link Page} without reloading or waiting
   * for a navigation.
   *
   * Throws if the target is not of type `"tab"` or is already closed. Rejects
   * if the tab closes or the browser disconnects while loading, if the load
   * times out, or if `signal` aborts.
   *
   * Only supported for Chrome and the CDP protocol. With WebDriver BiDi,
   * throws {@link UnsupportedOperation}.
   *
   * @experimental
   */
  async load(options?: LoadTargetOptions): Promise<Page> {
    void options;
    throw new UnsupportedOperation();
  }

  /**
   * Returns the target that Puppeteer attached this target through. For
   * example, the parent of a `"page"` target is the `"tab"` target of its tab.
   * Returns `undefined` for top-level targets, such as `"tab"` targets.
   *
   * @remarks
   *
   * Only supported for Chrome and the CDP protocol. With WebDriver BiDi,
   * returns `undefined`.
   */
  parent(): Target | undefined {
    return undefined;
  }
}
