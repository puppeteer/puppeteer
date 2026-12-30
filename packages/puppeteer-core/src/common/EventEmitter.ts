/**
 * @license
 * Copyright 2022 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {asyncDisposeSymbol, disposeSymbol} from '../util/disposable.js';

import {DEBUG_PREFIXES, type Logger} from './Debug.js';

/**
 * @public
 */
export type EventType = string | symbol;

/**
 * @public
 */
export type Handler<T = unknown> = (event: T) => void;

/**
 * @public
 */
export interface CommonEventEmitter<Events extends Record<EventType, unknown>> {
  on<Key extends keyof Events>(type: Key, handler: Handler<Events[Key]>): this;
  off<Key extends keyof Events>(
    type: Key,
    handler?: Handler<Events[Key]>,
  ): this;
  emit<Key extends keyof Events>(type: Key, event: Events[Key]): boolean;
  once<Key extends keyof Events>(
    type: Key,
    handler: Handler<Events[Key]>,
  ): this;
  listenerCount(event: keyof Events): number;

  removeAllListeners(event?: keyof Events): this;
}

/**
 * @public
 */
export type EventsWithWildcard<Events extends Record<EventType, unknown>> =
  Events & {
    '*': keyof Events;
  };

/**
 * The EventEmitter class that many Puppeteer classes extend.
 *
 * @remarks
 *
 * This allows you to listen to events that Puppeteer classes fire and act
 * accordingly. Therefore you'll mostly use {@link EventEmitter.on | on} and
 * {@link EventEmitter.off | off} to bind
 * and unbind to event listeners.
 *
 * @public
 */
export class EventEmitter<
  Events extends Record<EventType, unknown>,
> implements CommonEventEmitter<EventsWithWildcard<Events>> {
  #emitter?: EventEmitter<Events>;
  #handlers = new Map<keyof Events | '*', Array<(...args: any[]) => void>>();
  // Maps the handlers registered by `once` to the handlers passed to it.
  #onceHandlers = new WeakMap<object, unknown>();
  #logger?: Logger;

  /**
   * If you pass an emitter, the returned emitter will wrap the passed emitter.
   *
   * @internal
   */
  constructor(emitter?: EventEmitter<Events>, logger?: Logger) {
    this.#emitter = emitter;
    this.#logger = logger;
  }

  /**
   * Bind an event listener to fire when an event occurs.
   * @param type - the event type you'd like to listen to. Can be a string or symbol.
   * @param handler - the function to be called when the event occurs.
   * @returns `this` to enable you to chain method calls.
   */
  on<Key extends keyof EventsWithWildcard<Events>>(
    type: Key,
    handler: (
      event: EventsWithWildcard<Events>[Key],
      eventData: Key extends '*' ? Events[keyof Events] : never,
    ) => void,
  ): this {
    const handlers = this.#handlers.get(type);
    if (handlers === undefined) {
      this.#handlers.set(type, [handler]);
    } else {
      handlers.push(handler);
    }

    this.#emitter?.on(type, handler);
    return this;
  }

  /**
   * Remove an event listener from firing.
   * @param type - the event type you'd like to stop listening to.
   * @param handler - the function that should be removed.
   * @returns `this` to enable you to chain method calls.
   */
  off<Key extends keyof EventsWithWildcard<Events>>(
    type: Key,
    handler?: (
      event: EventsWithWildcard<Events>[Key],
      eventData: Key extends '*' ? Events[keyof Events] : never,
    ) => void,
  ): this {
    const handlers = this.#handlers.get(type);
    if (handlers === undefined) {
      return this;
    }
    if (handler === undefined) {
      if (this.#emitter) {
        for (const registeredHandler of handlers) {
          this.#emitter.off(type, registeredHandler);
        }
      }
      this.#handlers.delete(type);
      return this;
    }
    let index = handlers.length - 1;
    while (index > -1) {
      const registeredHandler = handlers[index];
      if (
        registeredHandler === handler ||
        (registeredHandler !== undefined &&
          this.#onceHandlers.get(registeredHandler) === handler)
      ) {
        break;
      }
      index--;
    }
    if (index > -1) {
      const [removed] = handlers.splice(index, 1);
      if (handlers.length === 0) {
        this.#handlers.delete(type);
      }
      if (removed) {
        this.#emitter?.off(type, removed);
      }
    }
    return this;
  }

  /**
   * Emit an event and call any associated listeners.
   *
   * @param type - the event you'd like to emit
   * @param event - any data you'd like to emit with the event
   * @returns `true` if there are any listeners, `false` if there are not.
   */
  emit<Key extends keyof EventsWithWildcard<Events>>(
    type: Key,
    event: EventsWithWildcard<Events>[Key],
  ): boolean {
    const hasListeners = this.listenerCount(type) > 0;
    if (this.#emitter) {
      this.#emitter.emit(type, event);
      return hasListeners;
    }
    const handlers = this.#handlers.get(type);
    if (handlers) {
      for (const handler of [...handlers]) {
        handler(event);
      }
    }
    if (type !== '*') {
      const wildcardHandlers = this.#handlers.get('*');
      if (wildcardHandlers) {
        for (const handler of [...wildcardHandlers]) {
          handler(type, event);
        }
      }
    }
    return hasListeners;
  }

  /**
   * Like `on` but the listener will only be fired once and then it will be removed.
   * @param type - the event you'd like to listen to
   * @param handler - the handler function to run when the event occurs
   * @returns `this` to enable you to chain method calls.
   */
  once<Key extends keyof EventsWithWildcard<Events>>(
    type: Key,
    handler: (
      event: EventsWithWildcard<Events>[Key],
      eventData: Key extends '*' ? Events[keyof Events] : never,
    ) => void,
  ): this {
    let called = false;
    const onceHandler: any = (...args: [any, any]) => {
      // emit() iterates over a snapshot, so a re-entrant emit can still reach
      // this handler after it was removed.
      if (called) {
        return;
      }
      called = true;
      this.off(type, onceHandler);
      return handler(...args);
    };

    // Read the count from `#handlers` directly rather than `listenerCount()`,
    // which a subclass can override, so both sides of the check below come
    // from the same source.
    const handlerCount = this.#handlers.get(type)?.length ?? 0;
    this.on(type, onceHandler);
    // Subclasses can register a wrapper of `onceHandler` in `on`, so map the
    // handler that was registered last. Only do it if `on` added exactly one
    // handler, otherwise `off(type, handler)` could remove an unrelated one.
    const handlers = this.#handlers.get(type);
    const lastHandler = handlers?.[handlers.length - 1];
    if (handlers && handlers.length === handlerCount + 1 && lastHandler) {
      this.#onceHandlers.set(lastHandler, handler);
    }
    return this;
  }

  /**
   * Gets the number of listeners for a given event.
   *
   * @param type - the event to get the listener count for
   * @returns the number of listeners bound to the given event
   */
  listenerCount(type: keyof EventsWithWildcard<Events>): number {
    return this.#handlers.get(type)?.length || 0;
  }

  /**
   * Removes all listeners. If given an event argument, it will remove only
   * listeners for that event.
   *
   * @param type - the event to remove listeners for.
   * @returns `this` to enable you to chain method calls.
   */
  removeAllListeners(type?: keyof EventsWithWildcard<Events>): this {
    if (type !== undefined) {
      return this.off(type);
    }
    this[disposeSymbol]();
    return this;
  }

  [disposeSymbol](): void {
    return void this[asyncDisposeSymbol]().catch(error => {
      this.#logger?.(DEBUG_PREFIXES.error)?.(error);
    });
  }

  async [asyncDisposeSymbol](): Promise<void> {
    if (this.#emitter) {
      for (const [type, handlers] of this.#handlers) {
        for (const handler of handlers) {
          this.#emitter.off(type, handler);
        }
      }
    }
    this.#handlers.clear();
  }
}
