/**
 * @license
 * Copyright 2017 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type {ChildProcess} from 'node:child_process';

import type {Protocol} from 'devtools-protocol';

import type {
  CreatePageOptions,
  DebugInfo,
  ExtensionInstallOptions,
} from '../api/Browser.js';
import {
  Browser as BrowserBase,
  BrowserEvent,
  type BrowserCloseCallback,
  type BrowserContextOptions,
  type IsPageTargetCallback,
  type TargetFilterCallback,
  type ScreenInfo,
  type AddScreenParams,
  type WindowBounds,
  type WindowId,
  type InstallPWAOptions,
  type UninstallPWAOptions,
  type LaunchPWAOptions,
  type GetPWAStateOptions,
  type PWAState,
  type NetworkRestrictions,
  type InputVisualizationOptions,
} from '../api/Browser.js';
import {BrowserContextEvent} from '../api/BrowserContext.js';
import {CDPSessionEvent} from '../api/CDPSession.js';
import type {Extension} from '../api/Extension.js';
import type {Page} from '../api/Page.js';
import type {Target} from '../api/Target.js';
import {DEBUG_PREFIXES} from '../common/Debug.js';
import type {Logger} from '../common/Debug.js';
import type {DownloadBehavior} from '../common/DownloadBehavior.js';
import {EventEmitter} from '../common/EventEmitter.js';
import type {Viewport} from '../common/Viewport.js';
import {Deferred} from '../util/Deferred.js';
import {DisposableStack} from '../util/disposable.js';

import {CdpBrowserContext} from './BrowserContext.js';
import type {CdpCDPSession} from './CdpSession.js';
import type {Connection} from './Connection.js';
import {CdpExtension} from './Extension.js';
import {
  DevToolsTarget,
  InitializationStatus,
  OtherTarget,
  PageTarget,
  WorkerTarget,
  type CdpTarget,
} from './Target.js';
import {TargetManagerEvent} from './TargetManageEvents.js';
import {TargetManager} from './TargetManager.js';

/**
 * @internal
 */
function isDevToolsPageTarget(url: string): boolean {
  return url.startsWith('devtools://devtools/bundled/devtools_app.html');
}

/**
 * @internal
 */
export class CdpBrowser extends BrowserBase {
  readonly protocol = 'cdp';

  static async _create(
    connection: Connection,
    contextIds: string[],
    acceptInsecureCerts: boolean,
    defaultViewport: Viewport | null | undefined = undefined,
    downloadBehavior: DownloadBehavior | undefined = undefined,
    process: ChildProcess | undefined = undefined,
    closeCallback: BrowserCloseCallback | undefined = undefined,
    targetFilterCallback: TargetFilterCallback | undefined = undefined,
    isPageTargetCallback: IsPageTargetCallback | undefined = undefined,
    waitForInitiallyDiscoveredTargets = true,
    networkEnabled = true,
    issuesEnabled = true,
    handleDevToolsAsPage = false,
    blocklist: string[] | undefined = undefined,
    allowlist: string[] | undefined = undefined,
    logger: Logger,
    forcePopupPages = false,
  ): Promise<CdpBrowser> {
    const browser = new CdpBrowser(
      connection,
      contextIds,
      defaultViewport,
      process,
      closeCallback,
      targetFilterCallback,
      isPageTargetCallback,
      waitForInitiallyDiscoveredTargets,
      networkEnabled,
      issuesEnabled,
      handleDevToolsAsPage,
      blocklist,
      allowlist,
      logger,
      forcePopupPages,
    );

    if (acceptInsecureCerts) {
      await connection.send('Security.setIgnoreCertificateErrors', {
        ignore: true,
      });
    }
    await browser._attach(downloadBehavior);
    return browser;
  }
  #defaultViewport?: Viewport | null;
  #process?: ChildProcess;
  #connection: Connection;
  #closeCallback: BrowserCloseCallback;
  #targetFilterCallback: TargetFilterCallback;
  #isPageTargetCallback!: IsPageTargetCallback;
  #defaultContext: CdpBrowserContext;
  #contexts = new Map<string, CdpBrowserContext>();
  #networkEnabled = true;
  #issuesEnabled = true;
  #targetManager: TargetManager;
  #handleDevToolsAsPage = false;
  #extensions = new Map<string, Extension>();
  // Bumped on install/uninstall to discard stale `Extensions.getExtensions`
  // responses.
  #extensionsGeneration = 0;
  #pendingExtensionsFetch?: {
    generation: number;
    promise: Promise<Map<string, Extension>>;
  };
  #prefetchedExtensionIds = new Set<string>();
  #version?: Deferred<Protocol.Browser.GetVersionResponse>;
  #hasNetworkRestrictions = false;
  #inputVisualization: Required<InputVisualizationOptions> = {
    clicks: false,
  };
  #subscriptions = new DisposableStack();

  constructor(
    connection: Connection,
    contextIds: string[],
    defaultViewport: Viewport | null | undefined = undefined,
    process: ChildProcess | undefined = undefined,
    closeCallback: BrowserCloseCallback | undefined = undefined,
    targetFilterCallback: TargetFilterCallback | undefined = undefined,
    isPageTargetCallback: IsPageTargetCallback | undefined = undefined,
    waitForInitiallyDiscoveredTargets = true,
    networkEnabled = true,
    issuesEnabled = true,
    handleDevToolsAsPage = false,
    blocklist: string[] | undefined = undefined,
    allowlist: string[] | undefined = undefined,
    logger: Logger,
    forcePopupPages = false,
  ) {
    super(logger);
    this.#networkEnabled = networkEnabled;
    this.#issuesEnabled = issuesEnabled;
    this.#defaultViewport = defaultViewport;
    this.#process = process;
    this.#connection = connection;
    this.#closeCallback = closeCallback || (() => {});
    this.#targetFilterCallback =
      targetFilterCallback ||
      (() => {
        return true;
      });
    this.#handleDevToolsAsPage = handleDevToolsAsPage;
    this.#setIsPageTargetCallback(isPageTargetCallback);
    this.#hasNetworkRestrictions = Boolean(
      (blocklist && blocklist.length > 0) ||
      (allowlist && allowlist.length > 0),
    );
    connection.rejectEmulateNetworkConditionsCalls =
      this.#hasNetworkRestrictions;
    this.#targetManager = new TargetManager(
      connection,
      this.#createTarget,
      this.#targetFilterCallback,
      waitForInitiallyDiscoveredTargets,
      blocklist,
      allowlist,
      logger,
      forcePopupPages,
    );
    this.#defaultContext = new CdpBrowserContext(
      this.#connection,
      this,
      undefined,
      logger,
    );
    for (const contextId of contextIds) {
      this.#contexts.set(
        contextId,
        new CdpBrowserContext(this.#connection, this, contextId, logger),
      );
    }
  }

  #emitDisconnected = () => {
    this.emit(BrowserEvent.Disconnected, undefined);
  };

  async _attach(downloadBehavior: DownloadBehavior | undefined): Promise<void> {
    const connectionEmitter = this.#subscriptions.use(
      new EventEmitter(this.#connection),
    );
    connectionEmitter.on(CDPSessionEvent.Disconnected, this.#emitDisconnected);
    if (downloadBehavior) {
      await this.#defaultContext.setDownloadBehavior(downloadBehavior);
    }
    const targetManagerEmitter = this.#subscriptions.use(
      new EventEmitter(this.#targetManager),
    );
    targetManagerEmitter.on(
      TargetManagerEvent.TargetAvailable,
      this.#onAttachedToTarget,
    );
    targetManagerEmitter.on(
      TargetManagerEvent.TargetGone,
      this.#onDetachedFromTarget,
    );
    targetManagerEmitter.on(
      TargetManagerEvent.TargetChanged,
      this.#onTargetChanged,
    );
    targetManagerEmitter.on(
      TargetManagerEvent.TargetDiscovered,
      this.#onTargetDiscovered,
    );
    await this.#targetManager.initialize();
  }

  _detach(): void {
    this.#subscriptions.dispose();
  }

  override process(): ChildProcess | null {
    return this.#process ?? null;
  }

  _targetManager(): TargetManager {
    return this.#targetManager;
  }

  override async restrictNetwork(
    conditions?: NetworkRestrictions | null,
  ): Promise<void> {
    await this.#targetManager.setNetworkConditions(conditions);
    // Only update the state once the target manager has accepted the new
    // conditions so that failures (e.g. invalid URL patterns) do not leave
    // the browser and connection out of sync with the target manager.
    this.#hasNetworkRestrictions = Boolean(
      (conditions?.blocklist && conditions.blocklist.length > 0) ||
      (conditions?.allowlist && conditions.allowlist.length > 0),
    );
    this.#connection.rejectEmulateNetworkConditionsCalls =
      this.#hasNetworkRestrictions;
  }

  override async visualizeInput(
    options: InputVisualizationOptions | null,
  ): Promise<void> {
    this.#inputVisualization = {clicks: options?.clicks ?? false};
    const pages = await this.pages();
    await Promise.all(
      pages.map(page => {
        return page.visualizeInput(options);
      }),
    );
  }

  /**
   * The input visualization configuration for all pages of the browser. See
   * {@link CdpBrowser.visualizeInput}.
   *
   * @internal
   */
  _inputVisualization(): Required<InputVisualizationOptions> {
    return this.#inputVisualization;
  }

  #setIsPageTargetCallback(isPageTargetCallback?: IsPageTargetCallback): void {
    this.#isPageTargetCallback =
      isPageTargetCallback ||
      ((target: Target): boolean => {
        return (
          target.type() === 'page' ||
          target.type() === 'background_page' ||
          target.type() === 'webview' ||
          (this.#handleDevToolsAsPage &&
            target.type() === 'other' &&
            isDevToolsPageTarget(target.url()))
        );
      });
  }

  _getIsPageTargetCallback(): IsPageTargetCallback | undefined {
    return this.#isPageTargetCallback;
  }

  override async createBrowserContext(
    options: BrowserContextOptions = {},
  ): Promise<CdpBrowserContext> {
    const {proxyServer, proxyBypassList, downloadBehavior} = options;

    const {browserContextId} = await this.#connection.send(
      'Target.createBrowserContext',
      {
        proxyServer,
        proxyBypassList: proxyBypassList && proxyBypassList.join(','),
      },
    );
    const context = new CdpBrowserContext(
      this.#connection,
      this,
      browserContextId,
      this.logger,
    );
    if (downloadBehavior) {
      await context.setDownloadBehavior(downloadBehavior);
    }
    this.#contexts.set(browserContextId, context);
    return context;
  }

  override browserContexts(): CdpBrowserContext[] {
    return [this.#defaultContext, ...Array.from(this.#contexts.values())];
  }

  override defaultBrowserContext(): CdpBrowserContext {
    return this.#defaultContext;
  }

  async _disposeContext(contextId?: string): Promise<void> {
    if (!contextId) {
      return;
    }
    await this.#connection.send('Target.disposeBrowserContext', {
      browserContextId: contextId,
    });
    this.#contexts.delete(contextId);
  }

  async _closeTarget(targetId: string): Promise<void> {
    const resumed = this.#targetManager.releasePopupGate(targetId);
    if (resumed) {
      await resumed;
    }
    const {success} = await this.#connection.send('Target.closeTarget', {
      targetId,
    });
    // chrome-headless-shell does not throw for a target that it cannot close.
    if (success === false) {
      throw new Error('The target does not support closing');
    }
  }

  async _loadTarget(targetId: string): Promise<void> {
    // TODO: remove @ts-expect-error once devtools-protocol includes
    // Target.loadTarget.
    // @ts-expect-error Target.loadTarget is not in devtools-protocol yet.
    await this.#connection.send('Target.loadTarget', {
      targetId,
    });
  }

  #createTarget = (
    targetInfo: Protocol.Target.TargetInfo,
    session?: CdpCDPSession,
    parentSession?: CdpCDPSession,
  ) => {
    const {browserContextId} = targetInfo;
    const context =
      browserContextId && this.#contexts.has(browserContextId)
        ? this.#contexts.get(browserContextId)
        : this.#defaultContext;

    if (!context) {
      throw new Error('Missing browser context');
    }

    const createSession = (isAutoAttachEmulated: boolean) => {
      return this.#connection._createSession(targetInfo, isAutoAttachEmulated);
    };
    const parentTarget = parentSession?.target();
    const otherTarget = new OtherTarget(
      targetInfo,
      session,
      context,
      this.#targetManager,
      createSession,
      this.logger,
      parentTarget,
    );
    // A tab target is never a page target, even if its URL is a DevTools URL
    // or the isPageTarget callback accepts it. CdpTarget.page() returns the
    // page of the tab.
    if (targetInfo.type === 'tab') {
      return otherTarget;
    }
    if (targetInfo.url && isDevToolsPageTarget(targetInfo.url)) {
      return new DevToolsTarget(
        targetInfo,
        session,
        context,
        this.#targetManager,
        createSession,
        this.#defaultViewport ?? null,
        this.logger,
        parentTarget,
      );
    }
    if (this.#isPageTargetCallback(otherTarget)) {
      return new PageTarget(
        targetInfo,
        session,
        context,
        this.#targetManager,
        createSession,
        this.#defaultViewport ?? null,
        this.logger,
        parentTarget,
      );
    }
    if (
      targetInfo.type === 'service_worker' ||
      targetInfo.type === 'shared_worker'
    ) {
      return new WorkerTarget(
        targetInfo,
        session,
        context,
        this.#targetManager,
        createSession,
        this.logger,
        parentTarget,
      );
    }
    return otherTarget;
  };

  #onAttachedToTarget = async (target: CdpTarget) => {
    if (
      (await target._initializedDeferred.valueOrThrow()) ===
      InitializationStatus.SUCCESS
    ) {
      this.emit(BrowserEvent.TargetCreated, target);
      target.browserContext().emit(BrowserContextEvent.TargetCreated, target);
    }
  };

  #onDetachedFromTarget = async (target: CdpTarget): Promise<void> => {
    target._initializedDeferred.resolve(InitializationStatus.ABORTED);
    target._isClosedDeferred.resolve();
    if (
      (await target._initializedDeferred.valueOrThrow()) ===
      InitializationStatus.SUCCESS
    ) {
      this.emit(BrowserEvent.TargetDestroyed, target);
      target.browserContext().emit(BrowserContextEvent.TargetDestroyed, target);
    }
  };

  #onTargetChanged = ({target}: {target: CdpTarget}): void => {
    this.emit(BrowserEvent.TargetChanged, target);
    target.browserContext().emit(BrowserContextEvent.TargetChanged, target);
  };

  #onTargetDiscovered = (targetInfo: Protocol.Target.TargetInfo): void => {
    this.emit(BrowserEvent.TargetDiscovered, targetInfo);
  };

  override wsEndpoint(): string {
    return this.#connection.url();
  }

  override async newPage(options?: CreatePageOptions): Promise<Page> {
    return await this.#defaultContext.newPage(options);
  }

  async _createPageInContext(
    contextId?: string,
    options?: CreatePageOptions,
  ): Promise<Page> {
    const hasTargets =
      this.targets().filter(t => {
        return t.browserContext().id === contextId;
      }).length > 0;
    const windowBounds =
      options?.type === 'window' ? options.windowBounds : undefined;
    const {targetId} = await this.#connection.send('Target.createTarget', {
      url: 'about:blank',
      browserContextId: contextId || undefined,
      left: windowBounds?.left,
      top: windowBounds?.top,
      width: windowBounds?.width,
      height: windowBounds?.height,
      windowState: windowBounds?.windowState,
      // Works around crbug.com/454825274.
      newWindow: hasTargets && options?.type === 'window' ? true : undefined,
      background: options?.background,
    });
    const target = (await this.waitForTarget(t => {
      return (t as CdpTarget)._targetId === targetId;
    })) as CdpTarget;
    if (!target) {
      throw new Error(`Missing target for page (id = ${targetId})`);
    }
    const initialized =
      (await target._initializedDeferred.valueOrThrow()) ===
      InitializationStatus.SUCCESS;
    if (!initialized) {
      throw new Error(`Failed to create target for page (id = ${targetId})`);
    }
    const page = await target.page();
    if (!page) {
      throw new Error(
        `Failed to create a page for context (id = ${contextId})`,
      );
    }
    return page;
  }

  async _createDevToolsPage(pageTargetId: string): Promise<Page> {
    const openDevToolsResponse = await this.#connection.send(
      'Target.openDevTools',
      {
        targetId: pageTargetId,
      },
    );
    return await this._getDevToolsTargetPage(openDevToolsResponse.targetId);
  }

  async _getDevToolsTargetPage(devtoolsTargetId: string): Promise<Page> {
    const target = (await this.waitForTarget(t => {
      return (t as CdpTarget)._targetId === devtoolsTargetId;
    })) as CdpTarget;
    if (!target) {
      throw new Error(
        `Missing target for DevTools page (id = ${devtoolsTargetId})`,
      );
    }
    const initialized =
      (await target._initializedDeferred.valueOrThrow()) ===
      InitializationStatus.SUCCESS;
    if (!initialized) {
      throw new Error(
        `Failed to create target for DevTools page (id = ${devtoolsTargetId})`,
      );
    }
    const page = await target.page();
    if (!page) {
      throw new Error(
        `Failed to create a DevTools Page for target (id = ${devtoolsTargetId})`,
      );
    }
    return page;
  }

  async _hasDevToolsTarget(pageTargetId: string): Promise<string | undefined> {
    const response = await this.#connection.send('Target.getDevToolsTarget', {
      targetId: pageTargetId,
    });
    return response.targetId;
  }

  override async installExtension(
    path: string,
    options?: ExtensionInstallOptions,
  ): Promise<Extension> {
    const existingTargetIds = new Set(
      this._targetManager().getDiscoveredTargetInfos().keys(),
    );
    const {id} = await this.#connection.send('Extensions.loadUnpacked', {
      path,
      enableInIncognito: options?.enabledInIncognito ?? false,
    });
    // Invalidate fetches that started before the install completed and drop
    // any stale instance (e.g. on re-install) so that the refresh below
    // creates a fresh one with up-to-date metadata.
    this.#extensionsGeneration++;
    this.#extensions.delete(id);
    await this.#destroyExtensionServiceWorkerTargets(id, existingTargetIds);
    const extension = (await this.#refreshExtensions()).get(id);
    if (!extension) {
      throw new Error(`Extension ${id} not found after installation`);
    }
    return extension;
  }

  override async uninstallExtension(
    extensionOrId: Extension | string,
  ): Promise<void> {
    const id =
      typeof extensionOrId === 'string' ? extensionOrId : extensionOrId.id;
    await this.#connection.send('Extensions.uninstall', {id});
    // Invalidate fetches that started before the uninstall completed so they
    // cannot re-insert the extension.
    this.#extensionsGeneration++;
    this.#extensions.delete(id);
    // Allow prefetching again if the extension is re-installed outside
    // Puppeteer.
    this.#prefetchedExtensionIds.delete(id);
    await this.#destroyExtensionServiceWorkerTargets(id);
  }

  /**
   * Returns the cached {@link Extension} for the given ID, if known.
   *
   * @internal
   */
  _extension(id: string): Extension | undefined {
    return this.#extensions.get(id);
  }

  /**
   * Refreshes the extension cache in the background if the given extension
   * is not cached yet. Each ID is attempted at most once, so extensions that
   * `Extensions.getExtensions` does not list (or environments where it fails)
   * do not trigger a request for every new frame.
   *
   * @internal
   */
  _prefetchExtension(id: string): void {
    if (this.#extensions.has(id) || this.#prefetchedExtensionIds.has(id)) {
      return;
    }
    this.#prefetchedExtensionIds.add(id);
    this.#refreshExtensions().catch(error => {
      this.logger?.(DEBUG_PREFIXES.error)?.(error);
    });
  }

  async #destroyExtensionServiceWorkerTargets(
    id: string,
    existingTargetIds?: ReadonlySet<string>,
  ): Promise<void> {
    // Currently sending Extensions.loadUnpacked (when re-installing an
    // existing extension) or Extensions.uninstall does not trigger the
    // Target.targetDestroyed event for replaced/uninstalled service workers.
    // This causes flakiness in extension tests and leaves stale targets in
    // browser.targets().
    // TODO(nroscino): Remove this once the event is correctly emitted.
    const targetDestroyedPromises = [];
    for (const [targetId, targetInfo] of this._targetManager()
      .getDiscoveredTargetInfos()
      .entries()) {
      if (
        (!existingTargetIds || existingTargetIds.has(targetId)) &&
        targetInfo.url.includes(id) &&
        targetInfo.type === 'service_worker'
      ) {
        this._targetManager().addToIgnoreTarget(targetId);
        targetDestroyedPromises.push(
          new Promise(resolve => {
            return setTimeout(() => {
              this.#connection.emit('Target.targetDestroyed', {
                targetId: targetId,
              });
              resolve(null);
            }, 0);
          }),
        );
      }
    }
    await Promise.all(targetDestroyedPromises);
  }

  override async installPWA(options: InstallPWAOptions): Promise<string> {
    if (this.#hasNetworkRestrictions) {
      throw new Error(
        'PWA APIs are not supported when network restrictions are configured.',
      );
    }
    await this.#connection.send('PWA.install', {
      manifestId: options.manifestId,
      installUrlOrBundleUrl: options.installUrlOrBundleUrl,
    });
    if (options.displayMode) {
      await this.#connection.send('PWA.changeAppUserSettings', {
        manifestId: options.manifestId,
        displayMode: options.displayMode,
      });
    }
    return options.manifestId;
  }

  override async uninstallPWA(options: UninstallPWAOptions): Promise<void> {
    if (this.#hasNetworkRestrictions) {
      throw new Error(
        'PWA APIs are not supported when network restrictions are configured.',
      );
    }
    await this.#connection.send('PWA.uninstall', {
      manifestId: options.manifestId,
    });
  }

  override async launchPWA(options: LaunchPWAOptions): Promise<Page> {
    if (this.#hasNetworkRestrictions) {
      throw new Error(
        'PWA APIs are not supported when network restrictions are configured.',
      );
    }
    // `PWA.launch` resolves with the id of the launched *tab* target (see the
    // CDP `PWA.LaunchResponse` docs). The page target of the tab can attach
    // after the tab target, so wait for the page target directly.
    const {targetId: tabTargetId} = await this.#connection.send('PWA.launch', {
      manifestId: options.manifestId,
      url: options.url,
    });
    const target = (await this.waitForTarget(
      candidate => {
        const tab = this.#targetManager.getAvailableTargets().get(tabTargetId);
        if (tab?.type() !== 'tab') {
          return false;
        }
        for (const child of tab._childTargets()) {
          if (child === candidate) {
            return true;
          }
        }
        return false;
      },
      {timeout: options.timeout},
    )) as CdpTarget;
    const page = await target.page();
    if (!page) {
      throw new Error(
        `Failed to create a page for the launched PWA (manifestId = ${options.manifestId})`,
      );
    }
    return page;
  }

  override async getPWAState(options: GetPWAStateOptions): Promise<PWAState> {
    if (this.#hasNetworkRestrictions) {
      throw new Error(
        'PWA APIs are not supported when network restrictions are configured.',
      );
    }
    const {badgeCount, fileHandlers} = await this.#connection.send(
      'PWA.getOsAppState',
      {manifestId: options.manifestId},
    );
    return {badgeCount, fileHandlers};
  }

  override async screens(): Promise<ScreenInfo[]> {
    const {screenInfos} = await this.#connection.send(
      'Emulation.getScreenInfos',
    );
    return screenInfos;
  }

  override async addScreen(params: AddScreenParams): Promise<ScreenInfo> {
    const {screenInfo} = await this.#connection.send(
      'Emulation.addScreen',
      params,
    );
    return screenInfo;
  }

  override async removeScreen(screenId: string): Promise<void> {
    return await this.#connection.send('Emulation.removeScreen', {screenId});
  }

  override async getWindowBounds(windowId: WindowId): Promise<WindowBounds> {
    const {bounds} = await this.#connection.send('Browser.getWindowBounds', {
      windowId: Number(windowId),
    });
    return bounds;
  }

  override async setWindowBounds(
    windowId: WindowId,
    windowBounds: WindowBounds,
  ): Promise<void> {
    await this.#connection.send('Browser.setWindowBounds', {
      windowId: Number(windowId),
      bounds: windowBounds,
    });
  }

  override targets(): CdpTarget[] {
    return Array.from(
      this.#targetManager.getAvailableTargets().values(),
    ).filter(target => {
      return (
        target._initializedDeferred.value() === InitializationStatus.SUCCESS
      );
    });
  }

  override target(): CdpTarget {
    const browserTarget = this.targets().find(target => {
      return target.type() === 'browser';
    });
    if (!browserTarget) {
      throw new Error('Browser target is not found');
    }
    return browserTarget;
  }

  override async version(): Promise<string> {
    const version = await this.#getVersion();
    return version.product;
  }

  override async userAgent(): Promise<string> {
    const version = await this.#getVersion();
    return version.userAgent;
  }

  override async close(): Promise<void> {
    try {
      await this.#closeCallback.call(null);
    } catch (error) {
      // Fail silently.
      this.logger?.(DEBUG_PREFIXES.error)?.(error);
    } finally {
      await this.disconnect();
    }
  }

  override disconnect(): Promise<void> {
    this.#targetManager.dispose();
    this.#connection.dispose();
    this._detach();
    return Promise.resolve();
  }

  /**
   * @internal
   */
  get _connection(): Connection {
    return this.#connection;
  }

  override get connected(): boolean {
    return !this.#connection._closed;
  }

  async #getVersion(): Promise<Protocol.Browser.GetVersionResponse> {
    if (!this.#version) {
      this.#version = Deferred.create<Protocol.Browser.GetVersionResponse>();
      try {
        this.#version.resolve(
          await this.#connection.send('Browser.getVersion'),
        );
      } catch (error) {
        this.#version.reject(error as Error);
      }
    }
    return await this.#version.valueOrThrow();
  }

  override get debugInfo(): DebugInfo {
    return {
      pendingProtocolErrors: this.#connection.getPendingProtocolErrors(),
    };
  }

  override isNetworkEnabled(): boolean {
    return this.#networkEnabled;
  }

  override async extensions(): Promise<Map<string, Extension>> {
    // Return a copy so callers cannot mutate the internal cache.
    return new Map(await this.#refreshExtensions());
  }

  /**
   * Fetches the installed extensions and updates the cache. Concurrent calls
   * share one in-flight request unless an install/uninstall happened since
   * it started.
   */
  #refreshExtensions(): Promise<Map<string, Extension>> {
    const pending = this.#pendingExtensionsFetch;
    if (pending && pending.generation === this.#extensionsGeneration) {
      return pending.promise;
    }
    const generation = this.#extensionsGeneration;
    const promise = this.#fetchExtensions(generation).finally(() => {
      if (this.#pendingExtensionsFetch?.promise === promise) {
        this.#pendingExtensionsFetch = undefined;
      }
    });
    this.#pendingExtensionsFetch = {generation, promise};
    return promise;
  }

  async #fetchExtensions(generation: number): Promise<Map<string, Extension>> {
    const response = await this.#connection.send('Extensions.getExtensions');

    if (generation !== this.#extensionsGeneration) {
      // An install/uninstall completed while this request was in flight, so
      // the response may be stale. Fetch again instead of overwriting the
      // cache with it.
      return await this.#refreshExtensions();
    }

    const extensionsMap = new Map<string, Extension>();

    for (const currExtension of response.extensions) {
      if (this.#extensions.has(currExtension.id)) {
        extensionsMap.set(
          currExtension.id,
          this.#extensions.get(currExtension.id)!,
        );
      } else {
        const newExtension = new CdpExtension(
          currExtension.id,
          currExtension.version,
          currExtension.name,
          currExtension.path,
          currExtension.enabled,
          this,
          this.logger,
        );

        extensionsMap.set(currExtension.id, newExtension);
      }
    }

    this.#extensions = extensionsMap;
    return this.#extensions;
  }

  override isIssuesEnabled(): boolean {
    return this.#issuesEnabled;
  }
}
