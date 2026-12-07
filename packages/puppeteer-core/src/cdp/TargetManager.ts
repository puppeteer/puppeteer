/**
 * @license
 * Copyright 2022 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type {Protocol} from 'devtools-protocol';

import {URLPattern} from '../../third_party/urlpattern-polyfill/urlpattern-polyfill.js';
import type {TargetFilterCallback} from '../api/Browser.js';
import type {NetworkRestrictions} from '../api/Browser.js';
import type {CDPSession} from '../api/CDPSession.js';
import {CDPSessionEvent} from '../api/CDPSession.js';
import {TargetType} from '../api/Target.js';
import {DEBUG_PREFIXES, type Logger} from '../common/Debug.js';
import {EventEmitter} from '../common/EventEmitter.js';
import {assertSupportedUrlRestrictions} from '../common/util.js';
import {assert} from '../util/assert.js';
import {Deferred} from '../util/Deferred.js';
import {DisposableStack} from '../util/disposable.js';

import {CdpCDPSession} from './CdpSession.js';
import type {Connection} from './Connection.js';
import type {CdpTarget} from './Target.js';
import {InitializationStatus} from './Target.js';
import type {TargetManagerEvents} from './TargetManageEvents.js';
import {TargetManagerEvent} from './TargetManageEvents.js';

/**
 * @internal
 */
export type TargetFactory = (
  targetInfo: Protocol.Target.TargetInfo,
  session?: CdpCDPSession,
  parentSession?: CdpCDPSession,
) => CdpTarget;

function isPageTargetBecomingPrimary(
  target: CdpTarget,
  newTargetInfo: Protocol.Target.TargetInfo,
): boolean {
  return (
    target.type() === TargetType.PAGE &&
    Boolean(target._subtype()) &&
    !newTargetInfo.subtype
  );
}

/**
 * TargetManager encapsulates all interactions with CDP targets and is
 * responsible for coordinating the configuration of targets with the rest of
 * Puppeteer. Code outside of this class should not subscribe `Target.*` events
 * and only use the TargetManager events.
 *
 * TargetManager uses the CDP's auto-attach mechanism to intercept
 * new targets and allow the rest of Puppeteer to configure listeners while
 * the target is paused.
 *
 * @internal
 */
export class TargetManager
  extends EventEmitter<TargetManagerEvents>
  implements TargetManager
{
  #connection: Connection;
  /**
   * Keeps track of the following events: 'Target.targetCreated',
   * 'Target.targetDestroyed', 'Target.targetInfoChanged'.
   *
   * A target becomes discovered when 'Target.targetCreated' is received.
   * A target is removed from this map once 'Target.targetDestroyed' is
   * received.
   *
   * `targetFilterCallback` has no effect on this map.
   */
  #discoveredTargetsByTargetId = new Map<string, Protocol.Target.TargetInfo>();
  /**
   * A target is added to this map once TargetManager has created
   * a Target and attached at least once to it.
   */
  #attachedTargetsByTargetId = new Map<string, CdpTarget>();
  /**
   * Tracks which sessions attach to which target.
   */
  #attachedTargetsBySessionId = new Map<string, CdpTarget>();
  /**
   * If a target was filtered out by `targetFilterCallback`, we still receive
   * events about it from CDP, but we don't forward them to the rest of Puppeteer.
   */
  #ignoredTargets = new Set<string>();
  #targetFilterCallback: TargetFilterCallback | undefined;
  #targetFactory: TargetFactory;

  #subscriptions = new DisposableStack();
  #attachmentSubscriptions = new WeakMap<
    CDPSession | Connection,
    DisposableStack
  >();

  #initializeDeferred = Deferred.create<void>();
  #waitForInitiallyDiscoveredTargets = true;

  #discoveryFilter: Protocol.Target.FilterEntry[] = [{}];
  // IDs of tab targets detected while running the initial Target.setAutoAttach
  // request. These are the targets whose initialization we want to await for
  // before resolving puppeteer.connect() or launch() to avoid flakiness.
  // Whenever a sub-target whose parent is a tab target is attached, we remove
  // the tab target from this list. Once the list is empty, we resolve the
  // initializeDeferred.
  #targetsIdsForInit = new Set<string>();
  // This is false until the connection-level Target.setAutoAttach request is
  // done. It indicates whethere we are running the initial auto-attach step or
  // if we are handling targets after that.
  #initialAttachDone = false;
  #popupGate?: CdpCDPSession;
  #popupGates = new Map<
    string,
    {ready: Deferred<void>; wait: Promise<void>; resumed: Promise<void>}
  >();
  readonly #networkEnabled: boolean;
  #blocklist: Array<{pattern: URLPattern; rule: string}> = [];
  #allowlist: Array<{pattern: URLPattern; rule: string}> = [];
  /**
   * All live sessions that network conditions are applied to, including
   * sessions that are not exposed via a target's `_session()` (e.g. workers,
   * manually attached targets and kept service worker sessions). Used to
   * re-apply network conditions at runtime.
   */
  #networkConditionsSessions = new Map<
    CDPSession,
    Protocol.Target.TargetInfo
  >();
  #logger?: Logger;

  constructor(
    connection: Connection,
    targetFactory: TargetFactory,
    targetFilterCallback?: TargetFilterCallback,
    waitForInitiallyDiscoveredTargets = true,
    blocklist?: string[],
    allowlist?: string[],
    logger?: Logger,
    networkEnabled = true,
  ) {
    super(undefined, logger);
    if (blocklist?.length && allowlist?.length) {
      throw new Error('Cannot specify both blockList and allowList');
    }

    this.#connection = connection;
    this.#networkEnabled = networkEnabled;
    this.#targetFilterCallback = targetFilterCallback;
    this.#targetFactory = targetFactory;
    this.#waitForInitiallyDiscoveredTargets = waitForInitiallyDiscoveredTargets;
    this.#logger = logger;

    this.#blocklist = this.#mapPatterns(blocklist);
    this.#allowlist = this.#mapPatterns(allowlist);

    const connectionEmitter = this.#subscriptions.use(
      new EventEmitter(this.#connection),
    );
    connectionEmitter.on('Target.targetCreated', this.#onTargetCreated);
    connectionEmitter.on('Target.targetDestroyed', this.#onTargetDestroyed);
    connectionEmitter.on('Target.targetInfoChanged', this.#onTargetInfoChanged);
    connectionEmitter.on(
      CDPSessionEvent.SessionDetached,
      this.#onSessionDetached,
    );
    this.#setupAttachmentListeners(this.#connection);
  }

  async initialize(): Promise<void> {
    await this.#connection.send('Target.setDiscoverTargets', {
      discover: true,
      filter: this.#discoveryFilter,
    });

    if (this.#networkEnabled) {
      await this.#initializePopupGate().catch(error => {
        this.#logger?.(DEBUG_PREFIXES.error)?.(error);
      });
    }
    await this.#connection.send('Target.setAutoAttach', {
      waitForDebuggerOnStart: true,
      flatten: true,
      autoAttach: true,
      filter: [
        {
          type: 'page',
          exclude: true,
        },
        ...this.#discoveryFilter,
      ],
    });
    this.#initialAttachDone = true;
    this.#finishInitializationIfReady();
    await this.#initializeDeferred.valueOrThrow();
  }

  async #initializePopupGate(): Promise<void> {
    const {sessionId} = await this.#connection.send(
      'Target.attachToBrowserTarget',
    );
    const gate = this.#connection._session(sessionId);
    assert(gate, 'Missing browser session for the popup gate');
    this.#popupGate = gate;
    gate.on('Target.attachedToTarget', event => {
      void this.#releasePopupGate(gate, event);
    });
    try {
      await gate.send('Target.setAutoAttach', {
        autoAttach: true,
        waitForDebuggerOnStart: true,
        flatten: true,
        filter: [{type: 'page'}, {exclude: true}],
      });
    } catch (error) {
      this.#popupGate = undefined;
      await gate.detach();
      throw error;
    }
  }

  async #releasePopupGate(
    gate: CdpCDPSession,
    event: Protocol.Target.AttachedToTargetEvent,
  ): Promise<void> {
    const {sessionId, targetInfo, waitingForDebugger} = event;
    const session = this.#connection._session(sessionId);
    if (!session) {
      return;
    }
    if (waitingForDebugger) {
      const resume = () => {
        return session
          .send('Runtime.runIfWaitingForDebugger', undefined, {timeout: 1000})
          .catch(error => {
            this.#logger?.(DEBUG_PREFIXES.error)?.(error);
          });
      };
      // Without opener access, Chrome cannot acknowledge Network.enable until
      // the root session resumes. Leave those targets on the ordinary path.
      if (
        targetInfo.openerId &&
        targetInfo.canAccessOpener &&
        !targetInfo.subtype
      ) {
        const ready = Deferred.create<void>({
          timeout: 1000,
          message: 'Timed out preparing popup network capture',
        });
        const wait = ready.valueOrThrow().catch(error => {
          this.#logger?.(DEBUG_PREFIXES.error)?.(error);
        });
        const resumed = wait.then(resume);
        this.#popupGates.set(targetInfo.targetId, {ready, wait, resumed});
        await resumed;
        this.#popupGates.delete(targetInfo.targetId);
      } else {
        await resume();
      }
    }
    await gate
      .send('Target.detachFromTarget', {sessionId}, {timeout: 1000})
      .catch(error => {
        this.#logger?.(DEBUG_PREFIXES.error)?.(error);
      });
  }

  popupNetworkGate(targetId: string): Promise<void> | undefined {
    return this.#popupGates.get(targetId)?.wait;
  }

  releasePopupGate(targetId: string): Promise<void> | undefined {
    // Closing a paused popup before resume can block the opener's window.open.
    const gate = this.#popupGates.get(targetId);
    gate?.ready.resolve();
    return gate?.resumed;
  }

  addToIgnoreTarget(targetId: string): void {
    this.#ignoredTargets.add(targetId);
  }

  getChildTargets(target: CdpTarget): ReadonlySet<CdpTarget> {
    return target._childTargets();
  }

  dispose(): void {
    if (this.#popupGate) {
      for (const {ready} of this.#popupGates.values()) {
        ready.resolve();
      }
      void this.#popupGate.detach().catch(error => {
        this.#logger?.(DEBUG_PREFIXES.error)?.(error);
      });
    }
    this.#subscriptions.dispose();
    this.#removeAttachmentListeners(this.#connection);
  }

  getAvailableTargets(): ReadonlyMap<string, CdpTarget> {
    return this.#attachedTargetsByTargetId;
  }

  /**
   * Returns the sessions that the target manager keeps attached to the target
   * with the given ID. A target that was reported gone and is attached again
   * gets a new {@link CdpTarget}, so the sessions are matched by ID.
   */
  getAttachedSessions(targetId: string): CdpCDPSession[] {
    const sessions: CdpCDPSession[] = [];
    for (const [sessionId, target] of this.#attachedTargetsBySessionId) {
      const session = this.#connection._session(sessionId);
      if (target._targetId === targetId && session) {
        sessions.push(session);
      }
    }
    return sessions;
  }

  /**
   * Returns the attached iframe target that has the given frame as its root
   * frame.
   */
  getFrameTarget(frameId: string): CdpTarget | undefined {
    const target = this.#attachedTargetsByTargetId.get(frameId);
    if (
      !target ||
      target._getTargetInfo().type !== 'iframe' ||
      !target._session()
    ) {
      return undefined;
    }
    return target;
  }

  getDiscoveredTargetInfos(): ReadonlyMap<string, Protocol.Target.TargetInfo> {
    return this.#discoveredTargetsByTargetId;
  }

  #setupAttachmentListeners(session: CDPSession | Connection): void {
    assert(!this.#attachmentSubscriptions.has(session));
    const subscriptions = new DisposableStack();
    const sessionEmitter = subscriptions.use(new EventEmitter(session));

    sessionEmitter.on('Target.attachedToTarget', event => {
      void this.#onAttachedToTarget(session, event);
    });

    sessionEmitter.on('Target.detachedFromTarget', event => {
      return this.#onDetachedFromTarget(session, event);
    });

    this.#attachmentSubscriptions.set(session, subscriptions);
  }

  #removeAttachmentListeners(session: CDPSession | Connection): void {
    const subscriptions = this.#attachmentSubscriptions.get(session);
    if (subscriptions) {
      subscriptions.dispose();
      this.#attachmentSubscriptions.delete(session);
    }
  }

  #silentDetach = async (
    session: CdpCDPSession,
    parentSession: Connection | CDPSession,
  ): Promise<void> => {
    await session.send('Runtime.runIfWaitingForDebugger').catch(error => {
      this.#logger?.(DEBUG_PREFIXES.error)?.(error);
    });
    // We don't use `session.detach()` because that dispatches all commands on
    // the connection instead of the parent session.
    await parentSession
      .send('Target.detachFromTarget', {
        sessionId: session.id(),
      })
      .catch(error => {
        this.#logger?.(DEBUG_PREFIXES.error)?.(error);
      });
  };

  #getParentTarget = (
    parentSession: Connection | CDPSession,
  ): CdpTarget | null => {
    return parentSession instanceof CdpCDPSession
      ? parentSession.target()
      : null;
  };

  #onSessionDetached = (session: CDPSession) => {
    this.#removeAttachmentListeners(session);
    this.#networkConditionsSessions.delete(session);
  };

  #onTargetCreated = async (event: Protocol.Target.TargetCreatedEvent) => {
    this.#discoveredTargetsByTargetId.set(
      event.targetInfo.targetId,
      event.targetInfo,
    );

    this.emit(TargetManagerEvent.TargetDiscovered, event.targetInfo);

    // The connection is already attached to the browser target implicitly,
    // therefore, no new CDPSession is created and we have special handling
    // here.
    if (event.targetInfo.type === 'browser' && event.targetInfo.attached) {
      if (this.#attachedTargetsByTargetId.has(event.targetInfo.targetId)) {
        return;
      }
      const target = this.#targetFactory(event.targetInfo, undefined);
      target._initialize();
      this.#attachedTargetsByTargetId.set(event.targetInfo.targetId, target);
    }
  };

  #onTargetDestroyed = (event: Protocol.Target.TargetDestroyedEvent) => {
    void this.releasePopupGate(event.targetId);
    const targetInfo = this.#discoveredTargetsByTargetId.get(event.targetId);
    this.#discoveredTargetsByTargetId.delete(event.targetId);
    this.#finishInitializationIfReady(event.targetId);

    if (targetInfo?.type === 'service_worker') {
      // Special case for service workers: report TargetGone event when
      // the worker is destroyed.
      const target = this.#attachedTargetsByTargetId.get(event.targetId);
      if (target) {
        this.emit(TargetManagerEvent.TargetGone, target);
        this.#attachedTargetsByTargetId.delete(event.targetId);
      }
    }
  };

  #onTargetInfoChanged = (event: Protocol.Target.TargetInfoChangedEvent) => {
    this.#discoveredTargetsByTargetId.set(
      event.targetInfo.targetId,
      event.targetInfo,
    );

    if (
      this.#ignoredTargets.has(event.targetInfo.targetId) ||
      !event.targetInfo.attached
    ) {
      return;
    }

    const target = this.#attachedTargetsByTargetId.get(
      event.targetInfo.targetId,
    );
    if (!target) {
      return;
    }
    const previousURL = target.url();
    const previousSubtype = target._subtype();
    const wasInitialized =
      target._initializedDeferred.value() === InitializationStatus.SUCCESS;

    if (isPageTargetBecomingPrimary(target, event.targetInfo)) {
      const session = target._session();
      assert(
        session,
        'Target that is being activated is missing a CDPSession.',
      );
      session.parentSession()?.emit(CDPSessionEvent.Swapped, session);
    }

    target._targetInfoChanged(event.targetInfo);

    if (
      wasInitialized &&
      (previousURL !== target.url() || previousSubtype !== target._subtype())
    ) {
      this.emit(TargetManagerEvent.TargetChanged, {
        target,
        wasInitialized,
        previousURL,
      });
    }
  };

  #onAttachedToTarget = async (
    parentSession: Connection | CDPSession,
    event: Protocol.Target.AttachedToTargetEvent,
  ) => {
    const targetInfo = event.targetInfo;
    if (targetInfo.type === 'browser') {
      return;
    }
    const session = this.#connection._session(event.sessionId);
    if (!session) {
      throw new Error(`Session ${event.sessionId} was not created.`);
    }

    if (!this.#connection.isAutoAttached(targetInfo.targetId)) {
      this.#networkConditionsSessions.set(session, targetInfo);
      await this.#maybeSetupNetworkConditions(session, targetInfo);
      return;
    }

    // If we connect to a browser that is already open,
    // immediately detach from any tab that is on the blocklist.
    if (!this.#initialAttachDone && !this.isUrlAllowed(targetInfo.url)) {
      await this.#silentDetach(session, parentSession);
      return;
    }

    // Special case for service workers: being attached to service workers will
    // prevent them from ever being destroyed. Therefore, when no
    // blocklist/allowlist is configured, we silently detach from service
    // workers unless the connection was manually created via `page.worker()`.
    // To determine this, we use
    // `this.#connection.isAutoAttached(targetInfo.targetId)`. In the future, we
    // should determine if a target is auto-attached or not with the help of
    // CDP.
    //
    // When a blocklist/allowlist is configured, we stay attached to every
    // service worker instead: network conditions are reset when the session
    // that set them detaches, so staying attached is what keeps the rules
    // enforced for requests the worker issues, including the ones it forwards
    // on behalf of controlled pages. Kept sessions are not released when rules
    // are cleared, so the browser never idle-terminates these service workers
    // once rules have been configured.
    if (targetInfo.type === 'service_worker') {
      if (this.#hasNetworkRules()) {
        this.#networkConditionsSessions.set(session, targetInfo);
        // The rules are applied before the worker is resumed so that requests
        // made during `install` are covered as well:
        // #maybeSetupNetworkConditions dispatches its commands synchronously,
        // so they are on the wire ahead of Runtime.runIfWaitingForDebugger.
        // They are only acknowledged once the worker runs, though, so they
        // are awaited after resuming it.
        const networkConditionsSetUp = this.#maybeSetupNetworkConditions(
          session,
          targetInfo,
        );
        await session.send('Runtime.runIfWaitingForDebugger').catch(error => {
          this.#logger?.(DEBUG_PREFIXES.error)?.(error);
        });
        await networkConditionsSetUp;
        // An already exposed WorkerTarget (created on the silent-detach path)
        // proceeds to #attachServiceWorkerTarget() even when its script URL is
        // now disallowed, so the target receives the kept session.
        if (
          (!this.isUrlAllowed(targetInfo.url) &&
            !this.#attachedTargetsByTargetId.has(targetInfo.targetId)) ||
          this.#ignoredTargets.has(targetInfo.targetId) ||
          !this.#discoveredTargetsByTargetId.has(targetInfo.targetId)
        ) {
          return;
        }
        this.#attachServiceWorkerTarget(targetInfo, session, parentSession);
        return;
      }
      await this.#silentDetach(session, parentSession);
      if (
        this.#attachedTargetsByTargetId.has(targetInfo.targetId) ||
        this.#ignoredTargets.has(targetInfo.targetId) ||
        !this.#discoveredTargetsByTargetId.has(targetInfo.targetId)
      ) {
        return;
      }
      const target = this.#targetFactory(targetInfo);
      target._initialize();
      this.#attachedTargetsByTargetId.set(targetInfo.targetId, target);
      this.emit(TargetManagerEvent.TargetAvailable, target);
      return;
    }

    let target = this.#attachedTargetsByTargetId.get(targetInfo.targetId);
    const isExistingTarget = target !== undefined;

    if (!target) {
      target = this.#targetFactory(
        targetInfo,
        session,
        parentSession instanceof CdpCDPSession ? parentSession : undefined,
      );
    }

    const parentTarget = this.#getParentTarget(parentSession);

    if (this.#targetFilterCallback && !this.#targetFilterCallback(target)) {
      void this.releasePopupGate(targetInfo.targetId);
      this.#ignoredTargets.add(targetInfo.targetId);
      if (parentTarget?.type() === 'tab') {
        this.#finishInitializationIfReady(parentTarget._targetId);
      }
      await this.#silentDetach(session, parentSession);
      return;
    }

    if (
      this.#waitForInitiallyDiscoveredTargets &&
      event.targetInfo.type === 'tab' &&
      !this.#initialAttachDone
    ) {
      this.#targetsIdsForInit.add(event.targetInfo.targetId);
    }

    this.#setupAttachmentListeners(session);

    if (isExistingTarget) {
      session.setTarget(target);
      this.#attachedTargetsBySessionId.set(session.id(), target);
    } else {
      target._initialize();
      this.#attachedTargetsByTargetId.set(targetInfo.targetId, target);
      this.#attachedTargetsBySessionId.set(session.id(), target);
    }

    parentTarget?._addChildTarget(target);

    const popupGate = this.popupNetworkGate(targetInfo.targetId);
    if (!isExistingTarget && targetInfo.type === 'page' && popupGate) {
      void target.page().catch(error => {
        void this.releasePopupGate(targetInfo.targetId);
        this.#logger?.(DEBUG_PREFIXES.error)?.(error);
      });
    }

    parentSession.emit(CDPSessionEvent.Ready, session);

    if (!isExistingTarget) {
      this.emit(TargetManagerEvent.TargetAvailable, target);
    }
    if (parentTarget?.type() === 'tab') {
      this.#finishInitializationIfReady(parentTarget._targetId);
    }

    this.#networkConditionsSessions.set(session, targetInfo);

    // The browser might be shutting down here, so we
    // ignore potential errors.
    await Promise.all([
      session
        .send('Target.setAutoAttach', {
          waitForDebuggerOnStart: true,
          flatten: true,
          autoAttach: true,
          filter: this.#discoveryFilter,
        })
        .finally(() => {
          // The browser attaches the existing children of the target before
          // it responds. A tab without a page, such as a discarded tab or a
          // tab that session restore did not load yet, has no child to wait
          // for.
          if (targetInfo.type === 'tab') {
            this.#finishInitializationIfReady(targetInfo.targetId);
          }
        }),
      this.#maybeSetupNetworkConditions(session, targetInfo),
      popupGate?.then(() => {
        return session.send('Runtime.runIfWaitingForDebugger');
      }) ?? session.send('Runtime.runIfWaitingForDebugger'),
    ]).catch(error => {
      this.#logger?.(DEBUG_PREFIXES.error)?.(error);
    });
  };

  /**
   * Registers a service worker session that is kept open (see the
   * blocklist/allowlist handling in {@link TargetManager.#onAttachedToTarget})
   * so that the session is visible to the manager's bookkeeping and
   * `WorkerTarget.worker()` reuses it instead of opening a second one.
   */
  #attachServiceWorkerTarget(
    targetInfo: Protocol.Target.TargetInfo,
    session: CdpCDPSession,
    parentSession: Connection | CDPSession,
  ): void {
    let target = this.#attachedTargetsByTargetId.get(targetInfo.targetId);
    const isExistingTarget = target !== undefined;
    if (!target) {
      target = this.#targetFactory(
        targetInfo,
        session,
        parentSession instanceof CdpCDPSession ? parentSession : undefined,
      );
    }

    this.#setupAttachmentListeners(session);

    if (isExistingTarget) {
      target._setSession(session);
    } else {
      target._initialize();
      this.#attachedTargetsByTargetId.set(targetInfo.targetId, target);
    }
    this.#attachedTargetsBySessionId.set(session.id(), target);
    this.#getParentTarget(parentSession)?._addChildTarget(target);

    if (!isExistingTarget) {
      this.emit(TargetManagerEvent.TargetAvailable, target);
    }
  }

  #finishInitializationIfReady(targetId?: string): void {
    if (targetId !== undefined) {
      this.#targetsIdsForInit.delete(targetId);
    }
    // If we are still initializing it might be that we have not learned about
    // some targets yet.
    if (!this.#initialAttachDone) {
      return;
    }
    if (this.#targetsIdsForInit.size === 0) {
      this.#initializeDeferred.resolve();
    }
  }

  #onDetachedFromTarget = (
    parentSession: Connection | CDPSession,
    event: Protocol.Target.DetachedFromTargetEvent,
  ) => {
    const target = this.#attachedTargetsBySessionId.get(event.sessionId);
    this.#attachedTargetsBySessionId.delete(event.sessionId);

    if (!target) {
      return;
    }

    if (parentSession instanceof CdpCDPSession) {
      parentSession.target()._removeChildTarget(target);
    }
    // A target can have several sessions, for example a service worker when
    // network rules are set, so it might already be gone or replaced.
    if (this.#attachedTargetsByTargetId.get(target._targetId) !== target) {
      return;
    }
    this.#attachedTargetsByTargetId.delete(target._targetId);
    this.emit(TargetManagerEvent.TargetGone, target);
  };

  #hasNetworkRules(): boolean {
    return this.#blocklist.length > 0 || this.#allowlist.length > 0;
  }

  /**
   * Helper to validate URL against blocklist patterns
   */
  isUrlAllowed = (url: string): boolean => {
    if (!this.#hasNetworkRules()) {
      return true;
    }

    // Always allow internal or setup pages
    if (!url || url === 'about:blank') {
      return true;
    }

    for (const item of this.#blocklist) {
      if (item.pattern.test(url)) {
        return false;
      }
    }

    if (this.#allowlist.length > 0) {
      for (const item of this.#allowlist) {
        if (item.pattern.test(url)) {
          return true;
        }
      }
      return false;
    }

    return true;
  };

  async setNetworkConditions(
    conditions?: NetworkRestrictions | null,
  ): Promise<void> {
    const blocklist = conditions?.blocklist ?? [];
    const allowlist = conditions?.allowlist ?? [];

    assertSupportedUrlRestrictions({
      blocklist: conditions?.blocklist,
      allowlist: conditions?.allowlist,
    });

    const wasActive = this.#hasNetworkRules();

    // Map both lists before assigning so that an invalid pattern does not
    // leave the manager in a partially updated state.
    const newBlocklist = this.#mapPatterns(blocklist);
    const newAllowlist = this.#mapPatterns(allowlist);
    this.#blocklist = newBlocklist;
    this.#allowlist = newAllowlist;

    const isActive = this.#hasNetworkRules();

    if (isActive && !wasActive) {
      await this.#attachToServiceWorkers();
    }

    if (isActive || wasActive) {
      await this.#reapplyNetworkConditions(wasActive && !isActive);
    }
  }

  async #reapplyNetworkConditions(forceClear?: boolean): Promise<void> {
    const promises: Array<Promise<unknown>> = [];
    // Iterate over all tracked sessions rather than `target._session()`, as
    // the latter is undefined for workers and targets that were not
    // auto-attached.
    for (const [session, targetInfo] of this.#networkConditionsSessions) {
      if (session.detached) {
        this.#networkConditionsSessions.delete(session);
        continue;
      }
      promises.push(
        this.#maybeSetupNetworkConditions(
          session,
          targetInfo,
          forceClear,
        ).catch(error => {
          this.#logger?.(DEBUG_PREFIXES.error)?.(error);
        }),
      );
    }
    await Promise.all(promises);
  }

  async #attachToServiceWorkers(): Promise<void> {
    const trackedTargetIds = new Set<string>();
    for (const [session, targetInfo] of this.#networkConditionsSessions) {
      if (!session.detached) {
        trackedTargetIds.add(targetInfo.targetId);
      }
    }

    const promises: Array<Promise<unknown>> = [];
    for (const targetInfo of this.#discoveredTargetsByTargetId.values()) {
      if (
        targetInfo.type !== 'service_worker' ||
        trackedTargetIds.has(targetInfo.targetId) ||
        this.#ignoredTargets.has(targetInfo.targetId)
      ) {
        continue;
      }
      promises.push(
        this.#connection._createSession(targetInfo, true).catch(error => {
          this.#logger?.(DEBUG_PREFIXES.error)?.(error);
        }),
      );
    }
    await Promise.all(promises);
  }

  #mapPatterns(rules?: string[]): Array<{pattern: URLPattern; rule: string}> {
    const result: Array<{pattern: URLPattern; rule: string}> = [];
    for (const rule of rules ?? []) {
      result.push({pattern: new URLPattern(rule), rule});
    }
    return result;
  }

  /**
   * Issues the `Network.*` commands that enforce the blocklist/allowlist on
   * `session`. The commands are sent synchronously (before this function
   * returns), so callers can rely on them being dispatched ahead of any command
   * they send afterwards. The returned promise settles once the commands are
   * acknowledged; for worker targets that only happens once the worker is
   * running, so it must not be awaited before `Runtime.runIfWaitingForDebugger`.
   */
  #maybeSetupNetworkConditions = (
    session: CDPSession,
    targetInfo: Protocol.Target.TargetInfo,
    forceClear?: boolean,
  ): Promise<unknown> => {
    if (!this.#hasNetworkRules() && !forceClear) {
      return Promise.resolve();
    }

    const matchedNetworkConditions = [];
    for (const item of this.#blocklist) {
      matchedNetworkConditions.push({
        urlPattern: item.rule,
        offline: true,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
    }

    if (this.#allowlist.length > 0) {
      for (const item of this.#allowlist) {
        matchedNetworkConditions.push({
          urlPattern: item.rule,
          offline: false,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: -1,
        });
      }
      matchedNetworkConditions.push({
        urlPattern: '',
        offline: true,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
    }

    const needsNetwork =
      targetInfo.type === 'worker' ||
      targetInfo.type === 'service_worker' ||
      targetInfo.type === 'shared_worker';

    const promises = [];
    if (needsNetwork) {
      promises.push(session.send('Network.enable'));
    }
    // When clearing network conditions (lists are empty), we must explicitly pass
    // `offline: false` to force CDP to clear any previously set global offline state.
    // When an allowlist is active, we must pass `undefined` to prevent globally
    // overriding the allowlist's catch-all offline rule. When a blocklist is
    // active, we pass `true`.
    let offline: boolean | undefined = undefined;
    if (this.#blocklist.length === 0 && this.#allowlist.length === 0) {
      offline = false;
    } else if (this.#blocklist.length > 0) {
      offline = true;
    }

    promises.push(
      session.send('Network.emulateNetworkConditionsByRule', {
        offline,
        matchedNetworkConditions,
      }),
    );
    return Promise.all(promises).catch(error => {
      this.#logger?.(DEBUG_PREFIXES.error)?.(error);
    });
  };
}
