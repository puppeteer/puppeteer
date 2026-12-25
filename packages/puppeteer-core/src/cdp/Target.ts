/**
 * @license
 * Copyright 2019 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type {Protocol} from 'devtools-protocol';

import {
  defer,
  filter,
  firstValueFrom,
  from,
  ignoreElements,
  map,
  merge,
  race,
} from '../../third_party/rxjs/rxjs.js';
import {BrowserEvent, type Browser} from '../api/Browser.js';
import {
  BrowserContextEvent,
  type BrowserContext,
} from '../api/BrowserContext.js';
import type {CDPSession} from '../api/CDPSession.js';
import {PageEvent, type Page} from '../api/Page.js';
import {Target, TargetType, type LoadTargetOptions} from '../api/Target.js';
import {WebWorkerEvent} from '../api/WebWorker.js';
import {DEBUG_PREFIXES, type Logger} from '../common/Debug.js';
import {TargetCloseError} from '../common/Errors.js';
import {fromAbortSignal, fromEmitterEvent, timeout} from '../common/util.js';
import type {Viewport} from '../common/Viewport.js';
import {Deferred} from '../util/Deferred.js';

import type {CdpBrowser} from './Browser.js';
import type {CdpCDPSession} from './CdpSession.js';
import {LifecycleWatcher} from './LifecycleWatcher.js';
import {CdpPage} from './Page.js';
import type {TargetManager} from './TargetManager.js';
import {CdpWebWorker} from './WebWorker.js';

/**
 * @internal
 */
export enum InitializationStatus {
  SUCCESS = 'success',
  ABORTED = 'aborted',
}

/**
 * @internal
 */
export class CdpTarget extends Target {
  #browserContext?: BrowserContext;
  #session?: CdpCDPSession;
  #targetInfo: Protocol.Target.TargetInfo;
  #targetManager?: TargetManager;
  #sessionFactory:
    ((isAutoAttachEmulated: boolean) => Promise<CdpCDPSession>) | undefined;
  #logger: Logger;
  #parentTarget?: CdpTarget;
  #childTargets = new Set<CdpTarget>();
  #closePromise?: Promise<void>;
  /**
   * Pages for which this target is the tab target. A page keeps its tab target
   * for its whole life, but its primary target can change, for example when a
   * prerendered page activates.
   */
  #tabPages = new Set<CdpPage>();
  _initializedDeferred = Deferred.create<InitializationStatus>();
  _isClosedDeferred = Deferred.create<void>();
  _targetId: string;
  _asPagePromise?: Promise<Page>;
  /** @internal */
  pagePromise?: Promise<Page>;

  /**
   * To initialize the target for use, call initialize.
   *
   * @internal
   */
  constructor(
    targetInfo: Protocol.Target.TargetInfo,
    session: CdpCDPSession | undefined,
    browserContext: BrowserContext | undefined,
    targetManager: TargetManager | undefined,
    sessionFactory:
      ((isAutoAttachEmulated: boolean) => Promise<CdpCDPSession>) | undefined,
    logger: Logger,
    parentTarget?: CdpTarget,
  ) {
    super(logger);
    this.#session = session;
    this.#targetManager = targetManager;
    this.#targetInfo = targetInfo;
    this.#browserContext = browserContext;
    this._targetId = targetInfo.targetId;
    this.#sessionFactory = sessionFactory;
    this.#logger = logger;
    this.#parentTarget = parentTarget;
    if (this.#session) {
      this.#session.setTarget(this);
    }
  }

  override async page(): Promise<Page | null> {
    if (this.type() === TargetType.TAB) {
      return (await this._primaryChildTarget()?.page()) ?? null;
    }
    return null;
  }

  override async asPage(): Promise<Page> {
    if (this.type() === TargetType.TAB) {
      // Force a page for the content of the tab, like asPage() does for
      // other targets. The child can be a target that page() ignores.
      const child = this._primaryChildTarget();
      if (!child) {
        throw new Error('The tab target has no page.');
      }
      return await child.asPage();
    }
    if (this._subtype() === 'prerender') {
      throw new Error('Cannot create a page for a prerender target.');
    }
    this._adoptExistingPage();
    if (this.pagePromise) {
      const page = await this.pagePromise;
      if (page) {
        return page;
      }
    }
    if (!this._asPagePromise) {
      const session = this._session();
      this._asPagePromise = (
        session
          ? Promise.resolve(session)
          : this._sessionFactory()(/* isAutoAttachEmulated=*/ false)
      ).then(client => {
        return CdpPage._create(client, this, null, this.#logger);
      });
    }
    return (await this._asPagePromise) ?? null;
  }

  _subtype(): string | undefined {
    return this.#targetInfo.subtype;
  }

  override subtype(): string | undefined {
    return this.#targetInfo.subtype;
  }

  override isUnloaded(): boolean {
    return this.type() === TargetType.TAB && this._subtype() === 'unloaded';
  }

  override async load(options: LoadTargetOptions = {}): Promise<Page> {
    if (this.type() !== TargetType.TAB) {
      throw new Error('Only tab targets can be loaded.');
    }
    const browser = this.browser() as CdpBrowser;
    if (this._isClosedDeferred.resolved() || !browser.connected) {
      throw new TargetCloseError('Target closed');
    }
    const existingChild = this._primaryChildTarget();
    if (existingChild) {
      const page = await existingChild.page();
      if (!page) {
        throw new Error('Failed to create a page for the tab target.');
      }
      return page;
    }

    const {timeout: ms = 30_000, waitUntil = 'load', signal} = options;
    const startTime = Date.now();
    const childTarget$ = merge(
      fromEmitterEvent(browser, BrowserEvent.TargetCreated),
      fromEmitterEvent(browser, BrowserEvent.TargetChanged),
    ).pipe(
      filter(target => {
        return target.parent() === this && !target.subtype();
      }),
    );
    const closed$ = merge(
      from(this._isClosedDeferred.valueOrThrow()),
      fromEmitterEvent(browser, BrowserEvent.Disconnected),
    ).pipe(
      map(() => {
        throw new TargetCloseError('Target closed');
      }),
    );
    const loadCommand$ = defer(() => {
      return from(browser._loadTarget(this._targetId));
    }).pipe(ignoreElements());

    const childTarget = await firstValueFrom(
      race(
        fromAbortSignal(signal),
        closed$,
        timeout(ms),
        merge(childTarget$, loadCommand$),
      ),
    );
    const page = (await childTarget.page()) as CdpPage | null;
    if (!page) {
      throw new Error('Failed to create a page for the tab target.');
    }
    const isClosed = (): boolean => {
      return (
        this._isClosedDeferred.resolved() ||
        (childTarget as CdpTarget)._isClosedDeferred.resolved() ||
        !browser.connected ||
        page.isClosed()
      );
    };
    if (isClosed()) {
      throw new TargetCloseError('Target closed');
    }

    const mainFrame = page.mainFrame();
    const watcher = new LifecycleWatcher(
      mainFrame._frameManager.networkManager,
      mainFrame,
      waitUntil,
      ms === 0 ? 0 : Math.max(1, ms - (Date.now() - startTime)),
      signal,
    );
    try {
      const error = await Deferred.race<void | Error | undefined>([
        watcher.terminationPromise(),
        this._isClosedDeferred.valueOrThrow().then(() => {
          return new TargetCloseError('Target closed');
        }),
        mainFrame._loaderId === ''
          ? watcher.newDocumentNavigationPromise()
          : watcher.lifecyclePromise(),
      ]);
      if (error) {
        if (isClosed()) {
          throw new TargetCloseError('Target closed');
        }
        throw error;
      }
    } finally {
      watcher.dispose();
    }
    return page;
  }

  override parent(): CdpTarget | undefined {
    return this.#parentTarget;
  }

  _session(): CdpCDPSession | undefined {
    return this.#session;
  }

  _setSession(session: CdpCDPSession): void {
    this.#session = session;
    this.#session.setTarget(this);
  }

  _addChildTarget(target: CdpTarget): void {
    target.#parentTarget ??= this;
    this.#childTargets.add(target);
  }

  _removeChildTarget(target: CdpTarget): void {
    this.#childTargets.delete(target);
  }

  _addTabPage(page: CdpPage): void {
    this.#tabPages.add(page);
  }

  _removeTabPage(page: CdpPage): void {
    this.#tabPages.delete(page);
  }

  /**
   * For a tab target, returns the child target that shows the content of the
   * tab: the child without a subtype. Prerendered children have the
   * `"prerender"` subtype.
   */
  _primaryChildTarget(): CdpTarget | undefined {
    for (const child of this.#childTargets) {
      if (!child._subtype()) {
        return child;
      }
    }
    return undefined;
  }

  /**
   * If an open page already uses this target as its primary target, sets
   * `pagePromise` to that page. This happens when a prerendered target
   * activates: the page stays the same, but its primary target changes to this
   * target. Chrome detaches the old primary target before it activates the
   * prerendered target, so the old target cannot give its page to this target.
   */
  _adoptExistingPage(): void {
    if (this.pagePromise || !this.#parentTarget) {
      return;
    }
    for (const page of this.#parentTarget.#tabPages) {
      if (!page.isClosed() && page.target() === this) {
        this.pagePromise = Promise.resolve(page);
        return;
      }
    }
  }

  _childTargets(): ReadonlySet<CdpTarget> {
    return this.#childTargets;
  }

  protected _sessionFactory(): (
    isAutoAttachEmulated: boolean,
  ) => Promise<CdpCDPSession> {
    if (!this.#sessionFactory) {
      throw new Error('sessionFactory is not initialized');
    }
    return this.#sessionFactory;
  }

  override createCDPSession(): Promise<CdpCDPSession> {
    if (!this.#sessionFactory) {
      throw new Error('sessionFactory is not initialized');
    }
    return this.#sessionFactory(false).then(session => {
      session.setTarget(this);
      return session;
    });
  }

  override url(): string {
    if (this.type() === TargetType.TAB) {
      return this._primaryChildTarget()?.url() || this.#targetInfo.url;
    }
    return this.#targetInfo.url;
  }

  override type(): TargetType {
    const type = this.#targetInfo.type;
    switch (type) {
      case 'page':
        return TargetType.PAGE;
      case 'background_page':
        return TargetType.BACKGROUND_PAGE;
      case 'service_worker':
        return TargetType.SERVICE_WORKER;
      case 'shared_worker':
        return TargetType.SHARED_WORKER;
      case 'browser':
        return TargetType.BROWSER;
      case 'webview':
        return TargetType.WEBVIEW;
      case 'tab':
        return TargetType.TAB;
      default:
        return TargetType.OTHER;
    }
  }

  _targetManager(): TargetManager {
    if (!this.#targetManager) {
      throw new Error('targetManager is not initialized');
    }
    return this.#targetManager;
  }

  _getTargetInfo(): Protocol.Target.TargetInfo {
    return this.#targetInfo;
  }

  override browser(): Browser {
    if (!this.#browserContext) {
      throw new Error('browserContext is not initialized');
    }
    return this.#browserContext.browser();
  }

  override browserContext(): BrowserContext {
    if (!this.#browserContext) {
      throw new Error('browserContext is not initialized');
    }
    return this.#browserContext;
  }

  override opener(): Target | undefined {
    const {openerId} = this.#targetInfo;
    if (!openerId) {
      return;
    }
    return this.browser()
      .targets()
      .find(target => {
        return (target as CdpTarget)._targetId === openerId;
      });
  }

  override async close(): Promise<void> {
    // Chrome closes the whole page when it closes the target of a frame.
    if (this.#targetInfo.type === 'iframe') {
      throw new Error('The target of a frame does not support closing');
    }
    if (this._isClosedDeferred.resolved()) {
      return;
    }
    // Concurrent calls share one close operation, because a second
    // `Target.closeTarget` fails if the target is already gone.
    this.#closePromise ??= this.#close().finally(() => {
      this.#closePromise = undefined;
    });
    await this.#closePromise;
  }

  async #close(): Promise<void> {
    await (this.browser() as CdpBrowser)._closeTarget(this._targetId);
    if (this.#targetInfo.type === 'service_worker') {
      // Chrome reports a closed service worker as destroyed only after the
      // sessions attached to it detach.
      const sessions = await this._attachedSessions();
      await Promise.all(
        sessions.map(session => {
          return this.#detach(session);
        }),
      );
    }
    await this._isClosedDeferred.valueOrThrow();
  }

  async #detach(session: CDPSession): Promise<void> {
    if (session.detached) {
      return;
    }
    // `session.detach()` sends the command on the connection, which fails for
    // a session attached through a page. `parentSession()` returns the session
    // itself if it was attached through the connection.
    const parentSession = session.parentSession();
    try {
      await (
        parentSession === session ? session.connection() : parentSession
      )?.send('Target.detachFromTarget', {sessionId: session.id()});
    } catch (error) {
      // Chrome might have detached the session already, for example because
      // its page closed.
      if (!session.detached) {
        throw error;
      }
    }
  }

  /**
   * Returns the sessions that Puppeteer keeps attached to the target.
   */
  protected async _attachedSessions(): Promise<CDPSession[]> {
    return this._targetManager().getAttachedSessions(this._targetId);
  }

  /**
   * Whether `close()` is closing the target.
   */
  protected _isClosing(): boolean {
    return this.#closePromise !== undefined;
  }

  _targetInfoChanged(targetInfo: Protocol.Target.TargetInfo): void {
    this.#targetInfo = targetInfo;
    this._checkIfInitialized();
  }

  _initialize(): void {
    this._initializedDeferred.resolve(InitializationStatus.SUCCESS);
  }

  protected _checkIfInitialized(): void {
    if (!this._initializedDeferred.resolved()) {
      this._initializedDeferred.resolve(InitializationStatus.SUCCESS);
    }
  }
}

/**
 * @internal
 */
export class PageTarget extends CdpTarget {
  #defaultViewport?: Viewport;
  #deferInitialization = false;

  constructor(
    targetInfo: Protocol.Target.TargetInfo,
    session: CdpCDPSession | undefined,
    browserContext: BrowserContext,
    targetManager: TargetManager,
    sessionFactory: (isAutoAttachEmulated: boolean) => Promise<CdpCDPSession>,
    defaultViewport: Viewport | null,
    logger: Logger,
    parentTarget?: CdpTarget,
  ) {
    super(
      targetInfo,
      session,
      browserContext,
      targetManager,
      sessionFactory,
      logger,
      parentTarget,
    );
    this.#defaultViewport = defaultViewport ?? undefined;
  }

  override _initialize(): void {
    void this._initializedDeferred
      .valueOrThrow()
      .then(async result => {
        if (result === InitializationStatus.SUCCESS) {
          await this.#emitPopup();
        }
      })
      .catch(error => {
        this.logger?.(DEBUG_PREFIXES.error)?.(error);
      });
    this._checkIfInitialized();
  }

  async _initializePopup(resumed: Promise<void>): Promise<void> {
    this.#deferInitialization = true;
    try {
      await Deferred.race<Page | null | void>([
        this.#getPage(resumed),
        resumed,
      ]);
    } catch (error) {
      this.logger?.(DEBUG_PREFIXES.error)?.(error);
    } finally {
      this.#deferInitialization = false;
    }
    if (this._isClosing() || this._initializedDeferred.finished()) {
      return;
    }
    this._initializedDeferred.resolve(InitializationStatus.SUCCESS);
    await this.#emitPopup(true);
  }

  async #emitPopup(eager = false): Promise<void> {
    if (this.type() !== 'page') {
      return;
    }
    const opener = this.opener();
    if (!(opener instanceof PageTarget)) {
      return;
    }
    opener._adoptExistingPage();
    const openerPage = await opener.pagePromise;
    if (!openerPage?.listenerCount(PageEvent.Popup)) {
      return;
    }
    const popup = eager
      ? await Deferred.race([
          this.page(),
          Deferred.create<Page | null>({
            timeout: 1000,
            message: 'Timed out waiting for popup page after resume',
          }),
        ]).catch(error => {
          this.logger?.(DEBUG_PREFIXES.error)?.(error);
          return null;
        })
      : await this.page();
    if (eager ? !this._isClosedDeferred.finished() : popup) {
      openerPage.emit(PageEvent.Popup, popup);
    }
  }

  override page(): Promise<Page | null> {
    return this.#getPage();
  }

  async #getPage(resume?: Promise<void>): Promise<Page | null> {
    if (this._subtype() === 'prerender') {
      return null;
    }
    this._adoptExistingPage();
    if (!this.pagePromise) {
      const session = this._session();
      this.pagePromise = (
        session
          ? Promise.resolve(session)
          : this._sessionFactory()(/* isAutoAttachEmulated=*/ false)
      ).then(client => {
        return CdpPage._create(
          client,
          this,
          this.#defaultViewport ?? null,
          this.logger,
          resume,
        );
      });
    }
    return (await this.pagePromise) ?? null;
  }

  override _checkIfInitialized(): void {
    if (this.#deferInitialization || this._initializedDeferred.resolved()) {
      return;
    }
    if (this._getTargetInfo().url !== '') {
      this._initializedDeferred.resolve(InitializationStatus.SUCCESS);
    }
  }
}

/**
 * @internal
 */
export class DevToolsTarget extends PageTarget {}

/**
 * @internal
 */
export class WorkerTarget extends CdpTarget {
  #workerPromise?: Promise<CdpWebWorker>;

  override async worker(): Promise<CdpWebWorker | null> {
    if (!this.#workerPromise) {
      // `close()` detaches the sessions that are attached when Chrome closes
      // the target, so a session attached later would keep a closed service
      // worker alive.
      if (this._isClosing()) {
        throw new TargetCloseError('Target closed');
      }
      const session = this._session();
      this.#workerPromise = (
        session
          ? Promise.resolve(session)
          : this._sessionFactory()(/* isAutoAttachEmulated=*/ false)
      ).then(client => {
        // Service and shared workers create their own NetworkManager.
        const worker = new CdpWebWorker(
          client,
          this,
          () => {} /* exceptionThrown */,
          this.logger,
        );
        this.#bubbleConsoleMessages(worker);
        return worker;
      });
    }
    return await this.#workerPromise;
  }

  protected override async _attachedSessions(): Promise<CDPSession[]> {
    const sessions = new Set<CDPSession>(await super._attachedSessions());
    // Puppeteer detaches from service workers unless network rules are set,
    // so `worker()` may attach a session of its own. A failed `worker()` call
    // already rejected for its caller.
    const worker = await this.#workerPromise?.catch(() => {
      return undefined;
    });
    if (worker) {
      sessions.add(worker.client);
    }
    return [...sessions];
  }

  /**
   * Service and shared workers are not owned by a page, so their console
   * messages are bubbled up to the browser context and the browser here.
   */
  #bubbleConsoleMessages(worker: CdpWebWorker): void {
    worker.internalEmitter.on(WebWorkerEvent.Console, message => {
      const context = this.browserContext();
      const browser = this.browser();
      const hasListeners =
        worker.listenerCount(WebWorkerEvent.Console) > 0 ||
        context.listenerCount(BrowserContextEvent.Console) > 0 ||
        browser.listenerCount(BrowserEvent.Console) > 0;

      if (!hasListeners) {
        // eslint-disable-next-line max-len -- The comment is long.
        // eslint-disable-next-line @puppeteer/use-using -- These are not owned by this function.
        for (const arg of message.args()) {
          void arg.dispose().catch(error => {
            this.logger?.(DEBUG_PREFIXES.error)?.(error);
          });
        }
        return;
      }

      context.emit(BrowserContextEvent.Console, message);
      browser.emit(BrowserEvent.Console, message);
    });
  }
}

/**
 * @internal
 */
export class OtherTarget extends CdpTarget {}
