/**
 * @license
 * Copyright 2019 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type {Protocol} from 'devtools-protocol';

import {firstValueFrom, map, raceWith} from '../../third_party/rxjs/rxjs.js';
import type {CDPSession} from '../api/CDPSession.js';
import type {ElementHandle} from '../api/ElementHandle.js';
import type {Extension} from '../api/Extension.js';
import type {JSHandle} from '../api/JSHandle.js';
import {Realm} from '../api/Realm.js';
import type {Logger} from '../common/Debug.js';
import {EventEmitter} from '../common/EventEmitter.js';
import type {TimeoutSettings} from '../common/TimeoutSettings.js';
import type {EvaluateFunc, HandleFor} from '../common/types.js';
import {
  fromEmitterEvent,
  timeout,
  withSourcePuppeteerURLIfNone,
} from '../common/util.js';
import {disposeSymbol} from '../util/disposable.js';

import type {CdpBrowser} from './Browser.js';
import {CdpElementHandle, type CdpBackendNodeCache} from './ElementHandle.js';
import type {ExecutionContext} from './ExecutionContext.js';
import type {CdpFrame} from './Frame.js';
import type {PUPPETEER_WORLD} from './IsolatedWorlds.js';
import {MAIN_WORLD} from './IsolatedWorlds.js';
import {CdpJSHandle, releaseObject} from './JSHandle.js';
import {CdpWebWorker} from './WebWorker.js';

/**
 * @internal
 */
export interface PageBinding {
  name: string;
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  pptrFunction: Function;
}

/**
 * @internal
 */
export interface IsolatedWorldChart {
  [key: string]: IsolatedWorld;
  [MAIN_WORLD]: IsolatedWorld;
  [PUPPETEER_WORLD]: IsolatedWorld;
}

/**
 * @internal
 */
export type IsolatedWorldEmitter = EventEmitter<{
  // Emitted when the isolated world gets a new execution context.
  context: ExecutionContext;
  // Emitted when the isolated world is disposed.
  disposed: undefined;
  // Emitted when a new console message is logged.
  consoleapicalled: Protocol.Runtime.ConsoleAPICalledEvent;
  /** Emitted when a binding that is not installed by the ExecutionContext is called. */
  bindingcalled: Protocol.Runtime.BindingCalledEvent;
}>;

interface TargetPin {
  client: CDPSession;
  loaderId: string;
  context: ExecutionContext | undefined;
  contextGeneration: number;
  mainContext: ExecutionContext | undefined;
  mainGeneration: number;
}

/**
 * @internal
 */
export class IsolatedWorld extends Realm {
  #context?: ExecutionContext;
  #contextClient?: CDPSession;
  #contextGeneration = 0;
  #emitter: IsolatedWorldEmitter = new EventEmitter();
  #worldId: string | symbol;
  #origin?: string;

  readonly #frameOrWorker: CdpFrame | CdpWebWorker;
  #logger: Logger;

  constructor(
    frameOrWorker: CdpFrame | CdpWebWorker,
    timeoutSettings: TimeoutSettings,
    worldId: string | symbol,
    logger: Logger,
  ) {
    super(timeoutSettings);
    this.#frameOrWorker = frameOrWorker;
    this.#worldId = worldId;
    this.#logger = logger;
  }

  get environment(): CdpFrame | CdpWebWorker {
    return this.#frameOrWorker;
  }

  get client(): CDPSession {
    return this.#frameOrWorker.client;
  }

  get emitter(): IsolatedWorldEmitter {
    return this.#emitter;
  }

  setContext(context: ExecutionContext): void {
    this.#context?.[disposeSymbol]();
    context.once('disposed', this.#onContextDisposed.bind(this));
    context.on('consoleapicalled', this.#onContextConsoleApiCalled.bind(this));
    context.on('bindingcalled', this.#onContextBindingCalled.bind(this));
    this.#context = context;
    this.#contextClient = this.client;
    this.#contextGeneration++;
    this.#emitter.emit('context', context);
    void this.taskManager.rerunAll();
  }

  #onContextDisposed(): void {
    this.#context = undefined;
    this.#contextClient = undefined;
    if ('clearDocumentHandle' in this.#frameOrWorker) {
      this.#frameOrWorker.clearDocumentHandle();
    }
  }

  #onContextConsoleApiCalled(
    event: Protocol.Runtime.ConsoleAPICalledEvent,
  ): void {
    this.#emitter.emit('consoleapicalled', event);
  }

  #onContextBindingCalled(event: Protocol.Runtime.BindingCalledEvent): void {
    this.#emitter.emit('bindingcalled', event);
  }

  hasContext(): boolean {
    return !!this.#context;
  }

  get context(): ExecutionContext | undefined {
    return this.#context;
  }

  #executionContext(): ExecutionContext | undefined {
    if (this.disposed) {
      throw new Error(
        `Execution context is not available in detached frame or worker "${this.environment.url()}" (are you trying to evaluate?)`,
      );
    }
    return this.#context;
  }

  /**
   * Waits for the next context to be set on the isolated world.
   */
  async #waitForExecutionContext(): Promise<ExecutionContext> {
    const error = new Error('Execution context was destroyed');
    const result = await firstValueFrom(
      fromEmitterEvent(this.#emitter, 'context').pipe(
        raceWith(
          fromEmitterEvent(this.#emitter, 'disposed').pipe(
            map(() => {
              // The message has to match the CDP message expected by the WaitTask class.
              throw error;
            }),
          ),
          timeout(this.timeoutSettings.timeout()),
        ),
      ),
    );
    return result;
  }

  async evaluateHandle<
    Params extends unknown[],
    Func extends EvaluateFunc<Params> = EvaluateFunc<Params>,
  >(
    pageFunction: Func | string,
    ...args: Params
  ): Promise<HandleFor<Awaited<ReturnType<Func>>>> {
    pageFunction = withSourcePuppeteerURLIfNone(
      this.evaluateHandle.name,
      pageFunction,
    );
    // This code needs to schedule evaluateHandle call synchronously (at
    // least when the context is there) so we cannot unconditionally
    // await.
    let context = this.#executionContext();
    if (!context) {
      context = await this.#waitForExecutionContext();
    }
    return await context.evaluateHandle(pageFunction, ...args);
  }

  async evaluate<
    Params extends unknown[],
    Func extends EvaluateFunc<Params> = EvaluateFunc<Params>,
  >(
    pageFunction: Func | string,
    ...args: Params
  ): Promise<Awaited<ReturnType<Func>>> {
    pageFunction = withSourcePuppeteerURLIfNone(
      this.evaluate.name,
      pageFunction,
    );
    // This code needs to schedule evaluate call synchronously (at
    // least when the context is there) so we cannot unconditionally
    // await.
    let context = this.#executionContext();
    if (!context) {
      context = await this.#waitForExecutionContext();
    }
    return await context.evaluate(pageFunction, ...args);
  }

  #loaderId(): string {
    return '_loaderId' in this.#frameOrWorker
      ? this.#frameOrWorker._loaderId
      : '';
  }

  #mainRealm(): IsolatedWorld | undefined {
    return this.#worldId !== MAIN_WORLD && 'mainRealm' in this.#frameOrWorker
      ? (this.#frameOrWorker.mainRealm() as IsolatedWorld)
      : undefined;
  }

  #mainRealmContext(
    client: CDPSession = this.client,
  ): ExecutionContext | undefined {
    const mainRealm = this.#mainRealm();
    return mainRealm && mainRealm.#contextClient === client
      ? mainRealm.#context
      : undefined;
  }

  #mainRealmGeneration(): number {
    const mainRealm = this.#mainRealm();
    return mainRealm ? mainRealm.#contextGeneration : 0;
  }

  /**
   * @internal
   */
  isContextCurrent(
    context: ExecutionContext | undefined,
    client: CDPSession | undefined,
    loaderId: string | undefined,
  ): context is ExecutionContext {
    return (
      !this.disposed &&
      context !== undefined &&
      this.#context === context &&
      this.#contextClient === client &&
      this.client === client &&
      this.#loaderId() === loaderId
    );
  }

  #canWaitForContext(pin: TargetPin): boolean {
    if (pin.contextGeneration === 0 && pin.mainGeneration === 0) {
      return true;
    }
    return this.#worldId !== MAIN_WORLD && pin.mainContext !== undefined;
  }

  #captureTargetPin(): TargetPin {
    const client = this.client;
    const context = this.#executionContext();
    const pin: TargetPin = {
      client,
      loaderId: this.#loaderId(),
      context,
      contextGeneration: this.#contextGeneration,
      mainContext: this.#mainRealmContext(client),
      mainGeneration: this.#mainRealmGeneration(),
    };
    if (pin.context !== undefined) {
      if (this.#contextClient !== pin.client) {
        throw new Error('Execution context was destroyed');
      }
    } else if (!this.#canWaitForContext(pin)) {
      throw new Error('Execution context was destroyed');
    }
    return pin;
  }

  #assertCanContinueWaiting(pin: TargetPin): TargetPin {
    if (
      this.client !== pin.client ||
      this.#contextGeneration !== pin.contextGeneration
    ) {
      throw new Error('Execution context was destroyed');
    }
    const currentLoaderId = this.#loaderId();
    const currentMainContext = this.#mainRealmContext(pin.client);
    const currentMainGen = this.#mainRealmGeneration();
    if (pin.contextGeneration === 0 && pin.mainGeneration === 0) {
      if (
        (pin.loaderId !== '' && currentLoaderId !== pin.loaderId) ||
        currentMainGen > 1 ||
        (currentMainGen === 1 && currentMainContext === undefined)
      ) {
        throw new Error('Execution context was destroyed');
      }
      if (
        currentMainGen === 1 ||
        (pin.loaderId === '' && currentLoaderId !== '')
      ) {
        return {
          client: pin.client,
          loaderId: currentLoaderId,
          context: undefined,
          contextGeneration: pin.contextGeneration,
          mainContext: currentMainContext,
          mainGeneration: currentMainGen,
        };
      }
      return pin;
    }
    if (
      currentLoaderId !== pin.loaderId ||
      currentMainGen !== pin.mainGeneration ||
      currentMainContext !== pin.mainContext
    ) {
      throw new Error('Execution context was destroyed');
    }
    return pin;
  }

  #isPinnedTargetValid(
    targetContext: ExecutionContext,
    pin: TargetPin,
  ): boolean {
    const currentLoaderId = this.#loaderId();
    if (!this.isContextCurrent(targetContext, pin.client, currentLoaderId)) {
      return false;
    }
    if (pin.context !== undefined) {
      return (
        targetContext === pin.context &&
        this.#contextGeneration === pin.contextGeneration &&
        currentLoaderId === pin.loaderId
      );
    }
    if (pin.contextGeneration === 0 && pin.mainGeneration === 0) {
      if (this.#contextGeneration !== 1) {
        return false;
      }
      const mainGen = this.#mainRealmGeneration();
      if (
        mainGen > 1 ||
        (mainGen === 1 && this.#mainRealmContext(pin.client) === undefined)
      ) {
        return false;
      }
      return pin.loaderId === '' || currentLoaderId === pin.loaderId;
    }
    return (
      this.#contextGeneration === pin.contextGeneration + 1 &&
      currentLoaderId === pin.loaderId &&
      this.#mainRealmGeneration() === pin.mainGeneration &&
      this.#mainRealmContext(pin.client) === pin.mainContext
    );
  }

  async #resolveBackendNode(
    backendNodeId: Protocol.DOM.BackendNodeId | undefined,
    context: ExecutionContext,
    client: CDPSession,
    loaderId: string,
  ): Promise<JSHandle<Node>> {
    if (!this.isContextCurrent(context, client, loaderId)) {
      throw new Error('Execution context was destroyed');
    }
    const {object} = await client.send('DOM.resolveNode', {
      backendNodeId,
      executionContextId: context.id,
    });
    if (!this.isContextCurrent(context, client, loaderId)) {
      void releaseObject(client, object, this.#logger);
      throw new Error('Execution context was destroyed');
    }
    return this.createCdpHandle(
      object,
      backendNodeId !== undefined
        ? {backendNodeId, context, client, loaderId}
        : undefined,
    ) as JSHandle<Node>;
  }

  /**
   * Resolves a backend node against a pinned ExecutionContext and CDPSession
   * without waiting for a replacement context on navigation.
   *
   * @internal
   */
  async resolveBackendNodeInContext(
    backendNodeId: Protocol.DOM.BackendNodeId | undefined,
    context: ExecutionContext,
    client: CDPSession,
    loaderId: string,
  ): Promise<JSHandle<Node>> {
    return await this.#resolveBackendNode(
      backendNodeId,
      context,
      client,
      loaderId,
    );
  }

  override async adoptBackendNode(
    backendNodeId?: Protocol.DOM.BackendNodeId,
  ): Promise<JSHandle<Node>> {
    // This code needs to schedule resolveNode call synchronously (at
    // least when the context is there) so we cannot unconditionally
    // await.
    const pin = this.#captureTargetPin();
    let context = pin.context;
    if (context === undefined) {
      context = await this.#waitForExecutionContext();
      if (!this.#isPinnedTargetValid(context, pin)) {
        throw new Error('Execution context was destroyed');
      }
    }
    const loaderId = this.#loaderId();
    return await this.#resolveBackendNode(
      backendNodeId,
      context,
      pin.client,
      loaderId,
    );
  }

  async #adoptHandleFromOtherRealm<T extends JSHandle<Node>>(
    handle: T,
    objectId?: string,
  ): Promise<T> {
    if (handle.disposed) {
      throw new Error(`Attempted to use disposed ${handle.constructor.name}.`);
    }
    // Fail fast if this world is disposed or ineligible to resolve/wait, and
    // pin target state before awaiting DOM.describeNode / backendNodeId().
    const pin = this.#captureTargetPin();

    const sameClientElement =
      handle instanceof CdpElementHandle && handle.client === pin.client;
    const sourceRealm =
      handle.realm instanceof IsolatedWorld ? handle.realm : undefined;
    const sourceContext = sourceRealm?.context;
    const sourceClient = sourceRealm?.client;
    const sourceLoaderId = sourceRealm ? sourceRealm.#loaderId() : undefined;

    const assertSourceValid = (): void => {
      if (handle.disposed) {
        throw new Error(
          `Attempted to use disposed ${handle.constructor.name}.`,
        );
      }
      if (
        sourceRealm &&
        !sourceRealm.isContextCurrent(
          sourceContext,
          sourceClient,
          sourceLoaderId,
        )
      ) {
        throw new Error('Execution context was destroyed');
      }
    };

    assertSourceValid();

    const backendNodeId = sameClientElement
      ? await handle.backendNodeId()
      : (
          await pin.client.send('DOM.describeNode', {
            objectId,
          })
        ).node.backendNodeId;

    let effectivePin = pin;
    let targetContext: ExecutionContext;
    if (pin.context !== undefined) {
      targetContext = pin.context;
    } else {
      assertSourceValid();
      const currentContext = this.#executionContext();
      if (currentContext !== undefined) {
        targetContext = currentContext;
      } else {
        effectivePin = this.#assertCanContinueWaiting(pin);
        targetContext = await this.#waitForExecutionContext();
      }
    }

    assertSourceValid();
    if (!this.#isPinnedTargetValid(targetContext, effectivePin)) {
      throw new Error('Execution context was destroyed');
    }

    const targetLoaderId = this.#loaderId();
    const resolved = (await this.#resolveBackendNode(
      backendNodeId,
      targetContext,
      pin.client,
      targetLoaderId,
    )) as T;
    try {
      assertSourceValid();
    } catch (error) {
      void resolved.dispose();
      throw error;
    }
    return resolved;
  }

  async adoptHandle<T extends JSHandle<Node>>(handle: T): Promise<T> {
    if (handle.realm === this) {
      // If the context has already adopted this handle, clone it so downstream
      // disposal doesn't become an issue.
      return (await handle.evaluateHandle(value => {
        return value;
      })) as unknown as T;
    }
    return await this.#adoptHandleFromOtherRealm(handle, handle.id);
  }

  async transferHandle<T extends JSHandle<Node>>(handle: T): Promise<T> {
    if (handle.realm === this) {
      return handle;
    }
    // Implies it's a primitive value, probably.
    const objectId = handle.remoteObject().objectId;
    if (objectId === undefined) {
      return handle;
    }
    const newHandle = await this.#adoptHandleFromOtherRealm(handle, objectId);
    await handle.dispose();
    return newHandle;
  }

  /**
   * @internal
   */
  createCdpHandle(
    remoteObject: Protocol.Runtime.RemoteObject,
    backendNodeCache?: CdpBackendNodeCache,
  ): JSHandle | ElementHandle<Node> {
    if (remoteObject.subtype === 'node') {
      return new CdpElementHandle(
        this,
        remoteObject,
        this.#logger,
        backendNodeCache,
      );
    }
    return new CdpJSHandle(this, remoteObject, this.#logger);
  }

  override [disposeSymbol](): void {
    this.#context?.[disposeSymbol]();
    this.#context = undefined;
    this.#contextClient = undefined;
    this.#emitter.emit('disposed', undefined);
    this.#emitter.removeAllListeners();
    super[disposeSymbol]();
  }

  override get origin(): string | undefined {
    return this.#origin;
  }

  set origin(origin: string) {
    this.#origin = origin;
  }

  setWorldId(worldId: string | symbol): void {
    this.#worldId = worldId;
  }

  extension(): Extension | null {
    if (this.#frameOrWorker instanceof CdpWebWorker) {
      throw new Error('Unable to get extension from Realm');
    }

    if (typeof this.#worldId !== 'string') {
      return null;
    }

    const browser = this.#frameOrWorker._frameManager
      .page()
      .browser() as CdpBrowser;
    return browser._extension(this.#worldId) ?? null;
  }
}
