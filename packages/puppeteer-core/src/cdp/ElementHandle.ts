/**
 * @license
 * Copyright 2019 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type {Protocol} from 'devtools-protocol';

import type {CDPSession} from '../api/CDPSession.js';
import {
  bindIsolatedHandle,
  ElementHandle,
  type AutofillData,
} from '../api/ElementHandle.js';
import {DEBUG_PREFIXES, type Logger} from '../common/Debug.js';
import type {AwaitableIterable} from '../common/types.js';
import {environment} from '../environment.js';
import {assert} from '../util/assert.js';
import {throwIfDisposed} from '../util/decorators.js';

import type {ExecutionContext} from './ExecutionContext.js';
import type {CdpFrame} from './Frame.js';
import type {FrameManager} from './FrameManager.js';
import type {IsolatedWorld} from './IsolatedWorld.js';
import {CdpJSHandle} from './JSHandle.js';

const NON_ELEMENT_NODE_ROLES = new Set(['StaticText', 'InlineTextBox']);
const QUERY_AX_TREE_BATCH_SIZE = 64;

/**
 * @internal
 */
export interface CdpBackendNodeCache {
  backendNodeId: Protocol.DOM.BackendNodeId;
  context: ExecutionContext;
  client: CDPSession;
  loaderId: string;
}

/**
 * The CdpElementHandle extends ElementHandle now to keep compatibility
 * with `instanceof` because of that we need to have methods for
 * CdpJSHandle to in this implementation as well.
 *
 * @internal
 */
export class CdpElementHandle<
  ElementType extends Node = Element,
> extends ElementHandle<ElementType> {
  declare protected readonly handle: CdpJSHandle<ElementType>;
  #backendNodeId?: number;
  #backendNodeIdContext?: WeakRef<ExecutionContext>;
  #backendNodeIdClient?: WeakRef<CDPSession>;
  #backendNodeIdLoaderId?: string;
  #logger: Logger;

  constructor(
    world: IsolatedWorld,
    remoteObject: Protocol.Runtime.RemoteObject,
    logger: Logger,
    backendNodeCache?: CdpBackendNodeCache,
  ) {
    super(new CdpJSHandle(world, remoteObject, logger), logger);
    this.#logger = logger;
    if (backendNodeCache) {
      this.#cacheBackendNodeId(
        backendNodeCache.backendNodeId,
        backendNodeCache.context,
        backendNodeCache.client,
        backendNodeCache.loaderId,
      );
    }
  }

  #isSameContext(
    context: ExecutionContext | undefined,
    client: CDPSession | undefined,
    loaderId: string | undefined,
  ): context is ExecutionContext {
    return this.realm.isContextCurrent(context, client, loaderId);
  }

  #cacheBackendNodeId(
    backendNodeId: number,
    context: ExecutionContext | undefined,
    client: CDPSession,
    loaderId: string,
  ): void {
    if (this.#isSameContext(context, client, loaderId)) {
      this.#backendNodeId = backendNodeId;
      this.#backendNodeIdContext = new WeakRef(context);
      this.#backendNodeIdClient = new WeakRef(client);
      this.#backendNodeIdLoaderId = loaderId;
    }
  }

  #cachedBackendNodeId(): number | undefined {
    if (
      this.#backendNodeId === undefined ||
      this.disposed ||
      !this.#isSameContext(
        this.#backendNodeIdContext?.deref(),
        this.#backendNodeIdClient?.deref(),
        this.#backendNodeIdLoaderId,
      )
    ) {
      return undefined;
    }
    return this.#backendNodeId;
  }

  override get realm(): IsolatedWorld {
    return this.handle.realm;
  }

  get client(): CDPSession {
    return this.handle.client;
  }

  override remoteObject(): Protocol.Runtime.RemoteObject {
    return this.handle.remoteObject();
  }

  get #frameManager(): FrameManager {
    return this.frame._frameManager;
  }

  override get frame(): CdpFrame {
    return this.realm.environment as CdpFrame;
  }

  override async contentFrame(
    this: ElementHandle<HTMLIFrameElement>,
  ): Promise<CdpFrame>;

  @throwIfDisposed()
  override async contentFrame(): Promise<CdpFrame | null> {
    const context = this.realm.context;
    const client = this.client;
    const loaderId = this.frame._loaderId;
    const nodeInfo = await client.send('DOM.describeNode', {
      objectId: this.id,
    });
    this.#cacheBackendNodeId(
      nodeInfo.node.backendNodeId,
      context,
      client,
      loaderId,
    );
    if (typeof nodeInfo.node.frameId !== 'string') {
      return null;
    }
    return this.#frameManager.frame(nodeInfo.node.frameId);
  }

  @throwIfDisposed()
  @bindIsolatedHandle
  override async scrollIntoView(
    this: CdpElementHandle<Element>,
  ): Promise<void> {
    await this.assertConnectedElement();
    try {
      await this.client.send('DOM.scrollIntoViewIfNeeded', {
        objectId: this.id,
      });
    } catch (error) {
      this.#logger?.(DEBUG_PREFIXES.error)?.(error);
      // Fallback to Element.scrollIntoView if DOM.scrollIntoViewIfNeeded is not supported
      await super.scrollIntoView();
    }
  }

  @throwIfDisposed()
  @bindIsolatedHandle
  override async uploadFile(
    this: CdpElementHandle<HTMLInputElement>,
    ...files: string[]
  ): Promise<void> {
    const context = this.realm.context;
    const client = this.client;
    const loaderId = this.frame._loaderId;
    if (!this.#isSameContext(context, client, loaderId)) {
      throw new Error('Execution context was destroyed');
    }
    const isMultiple = await this.evaluate(element => {
      return element.multiple;
    });
    if (this.disposed) {
      throw new Error(`Attempted to use disposed ${this.constructor.name}.`);
    }
    if (!this.#isSameContext(context, client, loaderId)) {
      throw new Error('Execution context was destroyed');
    }
    assert(
      files.length <= 1 || isMultiple,
      'Multiple file uploads only work with <input type=file multiple>',
    );

    // Locate all files and confirm that they exist.
    const path = environment.value.path;
    if (path) {
      files = files.map(filePath => {
        if (
          path.win32.isAbsolute(filePath) ||
          path.posix.isAbsolute(filePath)
        ) {
          return filePath;
        } else {
          return path.resolve(filePath);
        }
      });
    }

    /**
     * The zero-length array is a special case, it seems that
     * DOM.setFileInputFiles does not actually update the files in that case, so
     * the solution is to eval the element value to a new FileList directly.
     */
    if (files.length === 0) {
      // XXX: These events should converted to trusted events. Perhaps do this
      // in `DOM.setFileInputFiles`?
      await this.evaluate(element => {
        element.files = new DataTransfer().files;

        // Dispatch events for this case because it should behave akin to a user action.
        element.dispatchEvent(
          new Event('input', {bubbles: true, composed: true}),
        );
        element.dispatchEvent(new Event('change', {bubbles: true}));
      });
      return;
    }

    const backendNodeId = await this.backendNodeId();
    if (this.disposed) {
      throw new Error(`Attempted to use disposed ${this.constructor.name}.`);
    }
    if (!this.#isSameContext(context, client, loaderId)) {
      throw new Error('Execution context was destroyed');
    }
    await client.send('DOM.setFileInputFiles', {
      objectId: this.id,
      files,
      backendNodeId,
    });
  }

  @throwIfDisposed()
  override async autofill(data: AutofillData): Promise<void> {
    const context = this.realm.context;
    const client = this.client;
    const loaderId = this.frame._loaderId;
    const frameId = this.frame._id;
    // Always validate objectId liveness before sending PII via Autofill.trigger.
    const {node} = await client.send('DOM.describeNode', {
      objectId: this.handle.id,
    });
    if (this.disposed) {
      throw new Error(`Attempted to use disposed ${this.constructor.name}.`);
    }
    if (
      !this.#isSameContext(context, client, loaderId) ||
      this.frame._id !== frameId
    ) {
      throw new Error('Execution context was destroyed');
    }
    this.#cacheBackendNodeId(node.backendNodeId, context, client, loaderId);
    await client.send('Autofill.trigger', {
      fieldId: node.backendNodeId,
      frameId,
      card: data.creditCard,
      address: data.address,
    });
  }

  override async *queryAXTree(
    name?: string | undefined,
    role?: string | undefined,
  ): AwaitableIterable<ElementHandle<Node>> {
    if (this.disposed) {
      throw new Error(`Attempted to use disposed ${this.constructor.name}.`);
    }
    const context = this.realm.context;
    const client = this.client;
    const loaderId = this.frame._loaderId;
    const assertSameContext = (): ExecutionContext => {
      if (!this.#isSameContext(context, client, loaderId)) {
        throw new Error('Execution context was destroyed');
      }
      return context;
    };

    assertSameContext();
    const {nodes} = await client.send('Accessibility.queryAXTree', {
      objectId: this.id,
      accessibleName: name,
      role,
    });
    assertSameContext();

    const results = nodes.filter(node => {
      if (node.ignored) {
        return false;
      }
      if (!node.role) {
        return false;
      }
      if (NON_ELEMENT_NODE_ROLES.has(node.role.value)) {
        return false;
      }
      return true;
    });

    if (results.length === 0) {
      return;
    }

    // Resolve the first match lazily so single-element queries (queryOne)
    // do not issue extra DOM.resolveNode RPCs. Exit the `using` scope before
    // yielding so `@moveable`'s single-use move token is consumed first.
    const resolveFirstMatch = async (): Promise<ElementHandle<Node>> => {
      const firstContext = assertSameContext();
      using firstHandle = (await this.realm.resolveBackendNodeInContext(
        results[0]!.backendDOMNodeId,
        firstContext,
        client,
        loaderId,
      )) as ElementHandle<Node>;
      assertSameContext();
      return firstHandle.move();
    };
    yield await resolveFirstMatch();

    // Pipeline remaining resolutions in bounded batches for multi-element
    // queries ($$ / $$eval) while disposing unconsumed handles on early exit.
    for (let i = 1; i < results.length; i += QUERY_AX_TREE_BATCH_SIZE) {
      const batchContext = assertSameContext();
      const chunk = results.slice(i, i + QUERY_AX_TREE_BATCH_SIZE);
      const settled = await Promise.allSettled(
        chunk.map(node => {
          return this.realm.resolveBackendNodeInContext(
            node.backendDOMNodeId,
            batchContext,
            client,
            loaderId,
          ) as Promise<ElementHandle<Node>>;
        }),
      );
      let consumed = 0;
      try {
        for (const outcome of settled) {
          assertSameContext();
          if (outcome.status === 'rejected') {
            throw outcome.reason;
          }
          consumed++;
          yield outcome.value;
        }
      } finally {
        for (const outcome of settled.slice(consumed)) {
          if (outcome.status === 'fulfilled') {
            void outcome.value.dispose();
          }
        }
      }
    }
  }

  @throwIfDisposed()
  override async backendNodeId(): Promise<number> {
    const cached = this.#cachedBackendNodeId();
    if (cached !== undefined) {
      return cached;
    }
    const context = this.realm.context;
    const client = this.client;
    const loaderId = this.frame._loaderId;
    const {node} = await client.send('DOM.describeNode', {
      objectId: this.handle.id,
    });
    this.#cacheBackendNodeId(node.backendNodeId, context, client, loaderId);
    return node.backendNodeId;
  }
}
