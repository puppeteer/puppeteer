/**
 * @license
 * Copyright 2023 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import * as Bidi from 'webdriver-bidi-protocol';

import {BrowserEvent} from '../api/Browser.js';
import {BrowserContextEvent} from '../api/BrowserContext.js';
import type {CDPSession} from '../api/CDPSession.js';
import type {DeviceRequestPrompt} from '../api/DeviceRequestPrompt.js';
import {
  Frame,
  throwIfDetached,
  type GoToOptions,
  type SetContentWaitForOptions,
  type WaitForOptions,
} from '../api/Frame.js';
import {PageEvent, type WaitTimeoutOptions} from '../api/Page.js';
import type {Realm} from '../api/Realm.js';
import {Accessibility} from '../cdp/Accessibility.js';
import {DEBUG_PREFIXES, type Logger} from '../common/Debug.js';
import {TargetCloseError, UnsupportedOperation} from '../common/Errors.js';
import {EventEmitter} from '../common/EventEmitter.js';
import type {TimeoutSettings} from '../common/TimeoutSettings.js';
import type {Awaitable, HandleFor} from '../common/types.js';
import {
  abortError,
  onAbort,
  race,
  raceWithTimeoutAndSignal,
  scopedAbort,
  waitForEvent,
} from '../util/Async.js';
import {Deferred} from '../util/Deferred.js';
import {DisposableStack} from '../util/disposable.js';
import {isErrorLike} from '../util/ErrorLike.js';

import {BidiCdpSession} from './CDPSession.js';
import type {BrowsingContext} from './core/BrowsingContext.js';
import type {Navigation} from './core/Navigation.js';
import type {Request} from './core/Request.js';
import {BidiDialog} from './Dialog.js';
import {BidiElementHandle} from './ElementHandle.js';
import {ExposableFunction} from './ExposedFunction.js';
import {BidiHTTPRequest, requests} from './HTTPRequest.js';
import type {BidiHTTPResponse} from './HTTPResponse.js';
import {emitRequestFailed, emitRequestFinished} from './NetworkEvents.js';
import type {BidiPage} from './Page.js';
import type {BidiRealm} from './Realm.js';
import {BidiFrameRealm} from './Realm.js';
import {
  getConsoleMessage,
  isConsoleLogEntry,
  createPageErrorFromLogEntry,
  createRemoteExceptionFromLogEntry,
  isJavaScriptLogEntry,
  rewriteNavigationError,
} from './util.js';
import {BidiWebWorker} from './WebWorker.js';

export class BidiFrame extends Frame {
  static from(
    parent: BidiPage | BidiFrame,
    browsingContext: BrowsingContext,
    logger: Logger,
  ): BidiFrame {
    const frame = new BidiFrame(parent, browsingContext, logger);
    frame.#initialize();
    return frame;
  }

  readonly #parent: BidiPage | BidiFrame;
  readonly browsingContext: BrowsingContext;
  readonly #frames = new WeakMap<BrowsingContext, BidiFrame>();
  readonly realms: {default: BidiFrameRealm; internal: BidiFrameRealm};
  #logger: Logger;

  override readonly _id: string;
  override readonly client: BidiCdpSession;
  override readonly accessibility: Accessibility;

  private constructor(
    parent: BidiPage | BidiFrame,
    browsingContext: BrowsingContext,
    logger: Logger,
  ) {
    super(logger);
    this.#parent = parent;
    this.browsingContext = browsingContext;
    this.#logger = logger;

    this._id = browsingContext.id;
    this.client = new BidiCdpSession(this);
    this.realms = {
      default: BidiFrameRealm.from(
        this.browsingContext.defaultRealm,
        this,
        logger,
      ),
      internal: BidiFrameRealm.from(
        this.browsingContext.createWindowRealm(
          `__puppeteer_internal_${Math.ceil(Math.random() * 10000)}`,
        ),
        this,
        logger,
      ),
    };
    this.accessibility = new Accessibility(this.realms.default, logger);
  }

  #initialize(): void {
    for (const browsingContext of this.browsingContext.children) {
      this.#createFrameTarget(browsingContext);
    }

    this.browsingContext.on('browsingcontext', browsingContext => {
      this.#createFrameTarget(browsingContext);
    });
    this.browsingContext.on('closed', () => {
      for (const session of BidiCdpSession.sessions.values()) {
        if (session.frame === this) {
          session.onClose();
        }
      }
      this.page().trustedEmitter.emit(PageEvent.FrameDetached, this);
    });

    this.browsingContext.on('request', request => {
      const httpRequest = BidiHTTPRequest.from(
        request,
        this,
        this.page().isNetworkInterceptionEnabled,
        undefined,
        this.logger,
      );
      request.once('success', () => {
        emitRequestFinished(this.page(), httpRequest);
      });

      request.once('error', () => {
        emitRequestFailed(this.page(), httpRequest);
      });
      void httpRequest.finalizeInterceptions();
    });

    this.browsingContext.on('navigation', navigation => {
      navigation.once('fragment', () => {
        this.page().trustedEmitter.emit(PageEvent.FrameNavigated, this);
        this.page().trustedEmitter.emit(
          PageEvent.FrameNavigatedSameDocument,
          this,
        );
      });
    });
    this.browsingContext.on('historyUpdated', () => {
      this.page().trustedEmitter.emit(PageEvent.FrameNavigated, this);
      this.page().trustedEmitter.emit(
        PageEvent.FrameNavigatedSameDocument,
        this,
      );
    });
    // Like CDP, the page-level load events are only emitted for the main frame.
    this.browsingContext.on('load', () => {
      if (!this.parentFrame()) {
        this.page().trustedEmitter.emit(PageEvent.Load, undefined);
      }
    });
    this.browsingContext.on('DOMContentLoaded', () => {
      this._hasStartedLoading = true;
      if (!this.parentFrame()) {
        this.page().trustedEmitter.emit(PageEvent.DOMContentLoaded, undefined);
      }
      this.page().trustedEmitter.emit(PageEvent.FrameNavigated, this);
      this.page().trustedEmitter.emit(
        PageEvent.FrameNavigatedNewDocument,
        this,
      );
    });

    this.browsingContext.on('filedialogopened', info => {
      this.page()._onFileDialogOpened(this, info);
    });
    this.browsingContext.on('userprompt', userPrompt => {
      this.page().trustedEmitter.emit(
        PageEvent.Dialog,
        BidiDialog.from(userPrompt),
      );
    });

    this.browsingContext.on('log', entry => {
      if (this._id !== entry.source.context) {
        return;
      }
      // Chromium sets `source.context` of dedicated worker logs to the frame
      // that created the worker, so they pass the context check above. Since
      // BidiWorkerRealm emits them (console messages and exceptions) with the
      // correct worker and realm we can skip them here.
      if (this.#isWorkerRealm(entry.source.realm)) {
        return;
      }
      if (isConsoleLogEntry(entry)) {
        const page = this.page();
        if (
          !page.listenerCount(PageEvent.Console) &&
          !page.browserContext().listenerCount(BrowserContextEvent.Console) &&
          !page.browser().listenerCount(BrowserEvent.Console)
        ) {
          return;
        }
        const args = entry.args.map(arg => {
          return this.mainRealm().createHandle(arg);
        });

        page.emitConsoleMessage(getConsoleMessage(entry, args, this));
      } else if (isJavaScriptLogEntry(entry)) {
        this.page().trustedEmitter.emit(
          PageEvent.PageError,
          createPageErrorFromLogEntry(entry),
        );
        this.page().trustedEmitter.emit(
          PageEvent.Exception,
          createRemoteExceptionFromLogEntry(entry),
        );
      } else {
        this.#logger?.(DEBUG_PREFIXES.error)?.(
          `Unhandled LogEntry with type "${entry.type}", text "${entry.text}" and level "${entry.level}"`,
        );
      }
    });

    this.browsingContext.on('worker', realm => {
      const worker = BidiWebWorker.from(this, realm, this.#logger);
      realm.on('destroyed', () => {
        this.page().trustedEmitter.emit(PageEvent.WorkerDestroyed, worker);
      });
      this.page().trustedEmitter.emit(PageEvent.WorkerCreated, worker);
    });
  }

  #isWorkerRealm(realmId: string): boolean {
    return this.page()
      .workers()
      .some(worker => {
        return worker.mainRealm().realm.id === realmId;
      });
  }

  #createFrameTarget(browsingContext: BrowsingContext) {
    const frame = BidiFrame.from(this, browsingContext, this.#logger);
    this.#frames.set(browsingContext, frame);
    this.page().trustedEmitter.emit(PageEvent.FrameAttached, frame);

    browsingContext.on('closed', () => {
      this.#frames.delete(browsingContext);
    });

    return frame;
  }

  get timeoutSettings(): TimeoutSettings {
    return this.page()._timeoutSettings;
  }

  override mainRealm(): BidiFrameRealm {
    return this.realms.default;
  }

  override isolatedRealm(): BidiFrameRealm {
    return this.realms.internal;
  }

  realm(id: string): BidiRealm | undefined {
    for (const realm of Object.values(this.realms)) {
      if (realm.realm.id === id) {
        return realm;
      }
    }
    return;
  }

  override page(): BidiPage {
    let parent = this.#parent;
    while (parent instanceof BidiFrame) {
      parent = parent.#parent;
    }
    return parent;
  }

  override url(): string {
    return this.browsingContext.url;
  }

  override parentFrame(): BidiFrame | null {
    if (this.#parent instanceof BidiFrame) {
      return this.#parent;
    }
    return null;
  }

  override childFrames(): BidiFrame[] {
    return [...this.browsingContext.children].map(child => {
      return this.#frames.get(child)!;
    });
  }

  async #waitForDetached(signal?: AbortSignal): Promise<Frame> {
    if (this.detached) {
      return this;
    }
    return await waitForEvent(
      this.page().trustedEmitter,
      PageEvent.FrameDetached,
      {
        signal,
        predicate: detachedFrame => {
          return detachedFrame === this;
        },
      },
    );
  }

  @throwIfDetached
  override async goto(
    url: string,
    options: GoToOptions = {},
  ): Promise<BidiHTTPResponse | null> {
    options.signal?.throwIfAborted();
    const [response] = await Promise.all([
      this.waitForNavigation(options),
      // Some implementations currently only report errors when the
      // readiness=interactive.
      //
      // Related: https://bugzilla.mozilla.org/show_bug.cgi?id=1846601
      this.browsingContext
        .navigate(url, Bidi.BrowsingContext.ReadinessState.Interactive)
        .catch(error => {
          if (
            isErrorLike(error) &&
            error.message.includes('net::ERR_HTTP_RESPONSE_CODE_FAILURE')
          ) {
            return;
          }

          if (error.message.includes('navigation canceled')) {
            return;
          }

          if (
            error.message.includes(
              'Navigation was aborted by another navigation',
            )
          ) {
            return;
          }

          throw error;
        }),
    ]).catch(
      rewriteNavigationError(
        url,
        options.timeout ?? this.timeoutSettings.navigationTimeout(),
      ),
    );
    return response;
  }

  @throwIfDetached
  override async setContent(
    html: string,
    options: SetContentWaitForOptions = {},
  ): Promise<void> {
    options.signal?.throwIfAborted();
    await Promise.all([
      this.setFrameContent(html),
      raceWithTimeoutAndSignal(
        async signal => {
          await Promise.all([
            this.#waitForLoad(options, signal),
            this.#waitForNetworkIdle(options, signal),
          ]);
        },
        {signal: options.signal},
      ),
    ]);
  }

  @throwIfDetached
  override async waitForNavigation(
    options: WaitForOptions = {},
  ): Promise<BidiHTTPResponse | null> {
    const {timeout: ms = this.timeoutSettings.navigationTimeout(), signal} =
      options;

    const childFrames = this.childFrames();

    const waitForRequestFinished = async (
      request: Request,
      raceSignal: AbortSignal,
    ): Promise<void> => {
      let current: Request = request;
      while (true) {
        // Reduces flakiness if the response events arrive after the load event.
        // Usually, the response or error is already there at this point.
        if (current.response || current.error !== undefined) {
          return;
        }
        if (current.redirect) {
          current = current.redirect;
          continue;
        }
        await race<unknown>(
          [
            s => {
              return waitForEvent(current, 'success', {signal: s});
            },
            s => {
              return waitForEvent(current, 'error', {signal: s});
            },
            s => {
              return waitForEvent(current, 'redirect', {signal: s});
            },
          ],
          raceSignal,
        );
      }
    };

    const waitForNavLifecycle = async (
      navSignal: AbortSignal,
    ): Promise<Navigation | null> => {
      if (navSignal.aborted) {
        throw abortError(navSignal);
      }
      using stack = new DisposableStack();
      using lifecycle = scopedAbort(navSignal);
      const deferred = Deferred.create<Navigation | null>();

      stack.use(
        onAbort(navSignal, () => {
          deferred.reject(abortError(navSignal));
        }),
      );

      const contextEmitter = stack.use(new EventEmitter(this.browsingContext));
      contextEmitter.once('navigation', nav => {
        contextEmitter.removeAllListeners();

        const navEmitter = stack.use(new EventEmitter(nav));
        const finishWithNav = () => {
          deferred.resolve(nav);
        };
        // Attach fragment/failed/aborted and navigationCommitted
        // synchronously inside the navigation callback so same-tick events
        // are never missed.
        navEmitter.once('fragment', finishWithNav);
        navEmitter.once('failed', finishWithNav);
        navEmitter.once('aborted', finishWithNav);

        // Wait for the commit before the lifecycle events. Lifecycle events
        // of the previous document (e.g. the error page of a failed
        // navigation) can come after this navigation starts.
        contextEmitter.once('navigationCommitted', () => {
          void this.#waitForLoad(options, lifecycle.signal)
            .then(async () => {
              if (childFrames.length > 0) {
                await Promise.all(
                  childFrames.map(frame => {
                    return frame.#waitForDetached(lifecycle.signal);
                  }),
                );
              }
              finishWithNav();
            })
            .catch(error => {
              deferred.reject(error);
            });
        });
      });

      if (!options.ignoreSameDocumentNavigation) {
        contextEmitter.once('historyUpdated', () => {
          deferred.resolve(null);
        });
      }

      return await deferred.valueOrThrow();
    };

    const navigation = await raceWithTimeoutAndSignal(
      raceSignal => {
        return race(
          [
            async s => {
              const [nav] = await Promise.all([
                (async () => {
                  const navOrNull = await waitForNavLifecycle(s);
                  if (navOrNull === null) {
                    return null;
                  }
                  if (navOrNull.request) {
                    await waitForRequestFinished(navOrNull.request, s);
                  }
                  return navOrNull;
                })(),
                this.#waitForNetworkIdle(options, s),
              ]);
              return nav;
            },
            async s => {
              await this.#waitForDetached(s);
              throw new TargetCloseError('Frame detached.');
            },
          ],
          raceSignal,
        );
      },
      {timeout: ms, signal},
    );

    if (!navigation) {
      return null;
    }
    const request = navigation.request;
    if (!request) {
      return null;
    }
    const lastRequest = request.lastRedirect ?? request;
    const httpRequest = requests.get(lastRequest)!;
    return httpRequest.response();
  }

  override waitForDevicePrompt(
    options: WaitTimeoutOptions = {},
  ): Promise<DeviceRequestPrompt> {
    const {timeout = this.timeoutSettings.timeout(), signal} = options;
    return this.browsingContext.waitForDevicePrompt(timeout, signal);
  }

  override get detached(): boolean {
    return this.browsingContext.closed;
  }

  #exposedFunctions = new Map<string, ExposableFunction<never[], unknown>>();
  async exposeFunction<Args extends unknown[], Ret>(
    name: string,
    apply: (...args: Args) => Awaitable<Ret>,
  ): Promise<void> {
    if (this.#exposedFunctions.has(name)) {
      throw new Error(
        `Failed to add page binding with name ${name}: globalThis['${name}'] already exists!`,
      );
    }
    const exposable = await ExposableFunction.from(
      this,
      name,
      apply,
      false,
      this.#logger,
    );
    this.#exposedFunctions.set(name, exposable);
  }

  async removeExposedFunction(name: string): Promise<void> {
    const exposedFunction = this.#exposedFunctions.get(name);
    if (!exposedFunction) {
      throw new Error(
        `Failed to remove page binding with name ${name}: window['${name}'] does not exists!`,
      );
    }

    this.#exposedFunctions.delete(name);
    await exposedFunction[Symbol.asyncDispose]();
  }

  async createCDPSession(): Promise<CDPSession> {
    if (!this.page().browser().cdpSupported) {
      throw new UnsupportedOperation();
    }

    const cdpConnection = this.page().browser().cdpConnection!;
    return await cdpConnection._createSession({targetId: this._id});
  }

  async #waitForLoad(
    options: WaitForOptions = {},
    signal?: AbortSignal,
  ): Promise<void> {
    let {waitUntil = 'load'} = options;
    const {timeout: ms = this.timeoutSettings.navigationTimeout()} = options;

    if (!Array.isArray(waitUntil)) {
      waitUntil = [waitUntil];
    }

    const events = new Set<'load' | 'DOMContentLoaded'>();
    for (const lifecycleEvent of waitUntil) {
      switch (lifecycleEvent) {
        case 'load': {
          events.add('load');
          break;
        }
        case 'domcontentloaded': {
          events.add('DOMContentLoaded');
          break;
        }
      }
    }
    if (events.size === 0) {
      return;
    }

    await raceWithTimeoutAndSignal(
      raceSignal => {
        return race(
          [
            async s => {
              await Promise.all(
                [...events].map(event => {
                  return waitForEvent(this.browsingContext, event, {
                    signal: s,
                  });
                }),
              );
            },
            async s => {
              await this.#waitForDetached(s);
              throw new Error('Frame detached.');
            },
          ],
          raceSignal,
        );
      },
      {timeout: ms, signal},
    );
  }

  @throwIfDetached
  async #waitForNetworkIdle(
    options: WaitForOptions = {},
    signal?: AbortSignal,
  ): Promise<void> {
    let {waitUntil = 'load'} = options;
    if (!Array.isArray(waitUntil)) {
      waitUntil = [waitUntil];
    }

    let concurrency = Infinity;
    for (const event of waitUntil) {
      switch (event) {
        case 'networkidle0': {
          concurrency = Math.min(0, concurrency);
          break;
        }
        case 'networkidle2': {
          concurrency = Math.min(2, concurrency);
          break;
        }
      }
    }
    if (concurrency === Infinity) {
      return;
    }

    await this.page().waitForNetworkIdle({
      idleTime: 500,
      timeout: options.timeout ?? this.timeoutSettings.navigationTimeout(),
      concurrency,
      signal,
    });
  }

  @throwIfDetached
  async setFiles(element: BidiElementHandle, files: string[]): Promise<void> {
    await this.browsingContext.setFiles(
      // SAFETY: ElementHandles are always remote references.
      element.remoteValue() as Bidi.Script.SharedReference,
      files,
    );
  }

  @throwIfDetached
  override async frameElement(): Promise<HandleFor<HTMLIFrameElement> | null> {
    const parentFrame = this.parentFrame();
    if (!parentFrame) {
      return null;
    }
    const [node] = await parentFrame.browsingContext.locateNodes({
      type: 'context',
      value: {
        context: this._id,
      },
    });
    if (!node) {
      return null;
    }
    return BidiElementHandle.from(
      node,
      parentFrame.mainRealm(),
    ) as HandleFor<HTMLIFrameElement>;
  }

  @throwIfDetached
  async locateNodes(
    element: BidiElementHandle,
    locator: Bidi.BrowsingContext.Locator,
  ): Promise<Bidi.Script.NodeRemoteValue[]> {
    return await this.browsingContext.locateNodes(
      locator,
      // SAFETY: ElementHandles are always remote references.
      [element.remoteValue() as Bidi.Script.SharedReference],
    );
  }

  override extensionRealms(): Realm[] {
    throw new UnsupportedOperation();
  }
}
