/**
 * @license
 * Copyright 2023 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import {DEBUG_PREFIXES, type Logger} from '../../common/Debug.js';
import type {EventType} from '../../common/EventEmitter.js';
import {EventEmitter} from '../../common/EventEmitter.js';
import type {
  Awaitable,
  HandleFor,
  InnerParams,
  NodeFor,
} from '../../common/types.js';
import {
  abortError,
  race,
  raceWithTimeoutAndSignal,
  retry,
} from '../../util/Async.js';
import {DisposableStack} from '../../util/disposable.js';
import type {
  BoundingBox,
  ClickOptions,
  ElementHandle,
} from '../ElementHandle.js';
import type {Frame} from '../Frame.js';
import type {JSHandle} from '../JSHandle.js';
import type {Page} from '../Page.js';

/**
 * Whether to wait for the element to be
 * {@link ElementHandle.isVisible | visible} or
 * {@link ElementHandle.isHidden | hidden}.
 * `null` to disable visibility checks.
 *
 * @public
 */
export type VisibilityOption = 'hidden' | 'visible' | null;

/**
 * @public
 */
export interface ActionOptions {
  /**
   * A signal to abort the locator action.
   */
  signal?: AbortSignal;
}
/**
 * @public
 */
export type LocatorClickOptions = ClickOptions & ActionOptions;
/**
 * @public
 */
export interface LocatorFillOptions extends ActionOptions {
  /**
   * The number of characters to type before switching to a faster fill-out
   * method.
   *
   * @defaultValue `100`
   */
  typingThreshold?: number;
}
/**
 * @public
 */
export interface LocatorScrollOptions extends ActionOptions {
  scrollTop?: number;
  scrollLeft?: number;
}
/**
 * All the events that a locator instance may emit.
 *
 * @public
 */
export enum LocatorEvent {
  /**
   * Emitted every time before the locator performs an action on the located element(s).
   */
  Action = 'action',
}

/**
 * @public
 */
export interface LocatorEvents extends Record<EventType, unknown> {
  [LocatorEvent.Action]: undefined;
}

/**
 * Handles passed to {@link NodeLocator.createFromHandle}. They belong to the
 * caller, so a failed attempt must not dispose them: the next attempt uses the
 * same handle.
 */
const callerOwnedHandles = new WeakSet<object>();

/**
 * Locators describe a strategy of locating objects and performing an action on
 * them. If the action fails because the object is not ready for the action, the
 * whole operation is retried. Various preconditions for a successful action are
 * checked automatically.
 *
 * If the operation times out or is aborted, the error of the last failed
 * attempt, if any, is included in the cause chain of the thrown error.
 *
 * See {@link https://pptr.dev/guides/page-interactions#locators} for details.
 *
 * @public
 */
export abstract class Locator<T> extends EventEmitter<LocatorEvents> {
  #logger: Logger;

  /**
   * @internal
   */
  constructor(logger: Logger) {
    super(undefined, logger);
    this.#logger = logger;
  }

  /**
   * @internal
   */
  protected disposeIfOwned(handle: HandleFor<unknown>): void {
    if (callerOwnedHandles.has(handle)) {
      return;
    }
    void handle.dispose().catch(error => {
      this.#logger?.(DEBUG_PREFIXES.error)?.(error);
    });
  }

  /**
   * @internal
   */
  get logger(): Logger {
    return this.#logger;
  }
  /**
   * Creates a race between multiple locators trying to locate elements in
   * parallel but ensures that only a single element receives the action.
   *
   * @public
   */
  static race<Locators extends readonly unknown[] | []>(
    locators: Locators,
  ): Locator<AwaitedLocator<Locators[number]>> {
    return RaceLocator.create(locators);
  }

  /**
   * Used for nominally typing {@link Locator}.
   */
  declare _?: T;

  /**
   * @internal
   */
  protected visibility: VisibilityOption = null;
  /**
   * @internal
   */
  protected _timeout = 30000;
  #ensureElementIsInTheViewport = true;
  #waitForEnabled = true;
  #waitForStableBoundingBox = true;

  /**
   * @internal
   */
  protected runWithRetry<R>(
    task: (signal: AbortSignal) => Promise<R>,
    signal?: AbortSignal,
    cause?: Error,
  ): Promise<R> {
    return raceWithTimeoutAndSignal(
      raceSignal => {
        return retry(task, {
          delay: RETRY_DELAY,
          signal: raceSignal,
          onError: error => {
            // The timeout and abort errors only tell when the locator gave
            // up. Keep why the last attempt failed next to the call site.
            if (cause) {
              cause.cause = error;
            }
          },
        });
      },
      {timeout: this._timeout, signal, cause},
    );
  }

  // Determines when the locator will timeout for actions.
  get timeout(): number {
    return this._timeout;
  }

  /**
   * Creates a new locator instance by cloning the current locator and setting
   * the total timeout for the locator actions.
   *
   * Pass `0` to disable timeout.
   *
   * @defaultValue `Page.getDefaultTimeout()`
   */
  setTimeout(timeout: number): Locator<T> {
    const locator = this._clone();
    locator._timeout = timeout;
    return locator;
  }

  /**
   * Creates a new locator instance by cloning the current locator with the
   * visibility property changed to the specified value.
   */
  setVisibility<NodeType extends Node>(
    this: Locator<NodeType>,
    visibility: VisibilityOption,
  ): Locator<NodeType> {
    const locator = this._clone();
    locator.visibility = visibility;
    return locator;
  }

  /**
   * Creates a new locator instance by cloning the current locator and
   * specifying whether to wait for input elements to become enabled before the
   * action. Applicable to `click` and `fill` actions.
   *
   * @defaultValue `true`
   */
  setWaitForEnabled<NodeType extends Node>(
    this: Locator<NodeType>,
    value: boolean,
  ): Locator<NodeType> {
    const locator = this._clone();
    locator.#waitForEnabled = value;
    return locator;
  }

  /**
   * Creates a new locator instance by cloning the current locator and
   * specifying whether the locator should scroll the element into viewport if
   * it is not in the viewport already.
   *
   * @defaultValue `true`
   */
  setEnsureElementIsInTheViewport<ElementType extends Element>(
    this: Locator<ElementType>,
    value: boolean,
  ): Locator<ElementType> {
    const locator = this._clone();
    locator.#ensureElementIsInTheViewport = value;
    return locator;
  }

  /**
   * Creates a new locator instance by cloning the current locator and
   * specifying whether the locator has to wait for the element's bounding box
   * to be same between two consecutive animation frames.
   *
   * @defaultValue `true`
   */
  setWaitForStableBoundingBox<ElementType extends Element>(
    this: Locator<ElementType>,
    value: boolean,
  ): Locator<ElementType> {
    const locator = this._clone();
    locator.#waitForStableBoundingBox = value;
    return locator;
  }

  /**
   * @internal
   */
  copyOptions<T>(locator: Locator<T>): this {
    this._timeout = locator._timeout;
    this.visibility = locator.visibility;
    this.#waitForEnabled = locator.#waitForEnabled;
    this.#ensureElementIsInTheViewport = locator.#ensureElementIsInTheViewport;
    this.#waitForStableBoundingBox = locator.#waitForStableBoundingBox;
    return this;
  }

  /**
   * If the element has a "disabled" property, wait for the element to be
   * enabled.
   */
  #waitForEnabledIfNeeded = async <ElementType extends Node>(
    handle: HandleFor<ElementType>,
    signal?: AbortSignal,
  ): Promise<void> => {
    if (!this.#waitForEnabled) {
      return;
    }
    await handle.frame.waitForFunction(
      element => {
        if (!(element instanceof HTMLElement)) {
          return true;
        }
        const isNativeFormControl = [
          'BUTTON',
          'INPUT',
          'SELECT',
          'TEXTAREA',
          'OPTION',
          'OPTGROUP',
        ].includes(element.nodeName);
        // `:disabled` also covers controls in a disabled <fieldset>.
        return !isNativeFormControl || !element.matches(':disabled');
      },
      {
        timeout: this._timeout,
        signal,
      },
      handle,
    );
  };

  /**
   * Compares the bounding box of the element for two consecutive animation
   * frames and waits till they are the same.
   */
  #waitForStableBoundingBoxIfNeeded = async <ElementType extends Element>(
    handle: HandleFor<ElementType>,
    signal?: AbortSignal,
  ): Promise<void> => {
    if (!this.#waitForStableBoundingBox) {
      return;
    }
    await retry(
      async () => {
        // Note we don't use waitForFunction because that relies on RAF.
        const [rect1, rect2] = await handle.evaluate(element => {
          return new Promise<[BoundingBox, BoundingBox]>(resolve => {
            window.requestAnimationFrame(() => {
              const rect1 = element.getBoundingClientRect();
              window.requestAnimationFrame(() => {
                const rect2 = element.getBoundingClientRect();
                resolve([
                  {
                    x: rect1.x,
                    y: rect1.y,
                    width: rect1.width,
                    height: rect1.height,
                  },
                  {
                    x: rect2.x,
                    y: rect2.y,
                    width: rect2.width,
                    height: rect2.height,
                  },
                ]);
              });
            });
          });
        });
        if (
          rect1.x !== rect2.x ||
          rect1.y !== rect2.y ||
          rect1.width !== rect2.width ||
          rect1.height !== rect2.height
        ) {
          throw new Error('Bounding box is not stable');
        }
      },
      {delay: RETRY_DELAY, signal},
    );
  };

  /**
   * Checks if the element is in the viewport and auto-scrolls it if it is not.
   */
  #ensureElementIsInTheViewportIfNeeded = async <ElementType extends Element>(
    handle: HandleFor<ElementType>,
    signal?: AbortSignal,
  ): Promise<void> => {
    if (!this.#ensureElementIsInTheViewport) {
      return;
    }
    const isIntersectingViewport = await handle.isIntersectingViewport({
      threshold: 0,
    });
    if (isIntersectingViewport) {
      return;
    }
    await handle.scrollIntoView();
    await retry(
      async () => {
        const intersecting = await handle.isIntersectingViewport({
          threshold: 0,
        });
        if (!intersecting) {
          throw new Error('Element is not in the viewport');
        }
      },
      {delay: RETRY_DELAY, signal},
    );
  };

  #runAction<ElementType extends Element>(
    this: Locator<ElementType>,
    name: string,
    conditions: Array<Action<ElementType, void>>,
    action: (handle: HandleFor<ElementType>) => Promise<void>,
    options?: Readonly<ActionOptions>,
  ): Promise<void> {
    const cause = new Error(name);
    return this.runWithRetry(
      async raceSignal => {
        using stack = new DisposableStack();
        const handle = stack.adopt(
          await this._wait({...options, signal: raceSignal}),
          h => {
            this.disposeIfOwned(h);
          },
        );
        if (raceSignal.aborted) {
          throw abortError(raceSignal, cause);
        }
        await Promise.all(
          conditions.map(condition => {
            return condition(handle, raceSignal);
          }),
        );
        if (raceSignal.aborted) {
          throw abortError(raceSignal, cause);
        }
        this.emit(LocatorEvent.Action, undefined);
        await action(handle);
      },
      options?.signal,
      cause,
    );
  }

  #click<ElementType extends Element>(
    this: Locator<ElementType>,
    options?: Readonly<LocatorClickOptions>,
  ): Promise<void> {
    return this.#runAction(
      'Locator.click',
      [
        this.#ensureElementIsInTheViewportIfNeeded,
        this.#waitForStableBoundingBoxIfNeeded,
        this.#waitForEnabledIfNeeded,
      ],
      handle => {
        return handle.click(options);
      },
      options,
    );
  }

  async #fillElement<ElementType extends Element>(
    handle: HandleFor<ElementType>,
    value: string | boolean,
    typingThreshold: number,
  ): Promise<void> {
    const inputType = await (
      handle as unknown as ElementHandle<HTMLElement>
    ).evaluate((el, newValue) => {
      if (el instanceof HTMLSelectElement) {
        if (
          !Array.from(el.options).some(option => {
            return option.value === newValue;
          })
        ) {
          throw new Error(
            `Element has no option with the value "${newValue}".`,
          );
        }
        return 'select';
      }
      if (el instanceof HTMLTextAreaElement) {
        if (el.readOnly) {
          throw new Error('Element is read-only.');
        }
        return 'typeable-input';
      }
      if (el instanceof HTMLInputElement) {
        if (el.type === 'checkbox' || el.type === 'radio') {
          return 'checkable-input';
        }
        if (
          el.readOnly &&
          [
            'text',
            'search',
            'url',
            'tel',
            'email',
            'password',
            'number',
            'date',
            'month',
            'week',
            'time',
            'datetime-local',
          ].includes(el.type)
        ) {
          throw new Error('Element is read-only.');
        }
        if (el.type !== 'file' && String(newValue) !== '') {
          // Validate without modifying the element before a possible retry.
          const probe = document.createElement('input');
          probe.type = el.type;
          probe.value = String(newValue);
          if (probe.value === '') {
            throw new Error(`Element did not accept the value "${newValue}".`);
          }
        }
        switch (el.type) {
          case 'text':
          case 'url':
          case 'tel':
          case 'search':
          case 'password':
          case 'number':
          case 'email':
            return 'typeable-input';
          default:
            return 'other-input';
        }
      }

      switch (el.getAttribute('role')) {
        case 'checkbox':
        case 'radio':
        case 'switch':
          return 'checkable-input';
      }

      if (el.isContentEditable) {
        return 'contenteditable';
      }

      return 'unknown';
    }, value);

    const fillDirectly = async (): Promise<void> => {
      await handle.focus();
      await handle.evaluate((input, newValue) => {
        const element = input as HTMLElement;
        const valString = String(newValue);
        const currentValue = element.isContentEditable
          ? element.innerText
          : (element as HTMLInputElement).value;
        if (currentValue === valString) {
          return;
        }
        if (element.isContentEditable) {
          element.innerText = valString;
        } else {
          (element as HTMLInputElement).value = valString;
        }
        element.dispatchEvent(new Event('input', {bubbles: true}));
        element.dispatchEvent(new Event('change', {bubbles: true}));
      }, value);
    };

    const toggleIfNeeded = async (): Promise<void> => {
      const currentState = await handle.evaluate(toggleEl => {
        if (
          (toggleEl as HTMLInputElement).indeterminate ||
          toggleEl.getAttribute('aria-checked') === 'mixed'
        ) {
          return 'mixed';
        }
        return (
          (toggleEl as HTMLInputElement).checked ||
          toggleEl.getAttribute('aria-checked') === 'true'
        );
      });
      if (currentState === 'mixed' || currentState !== !!value) {
        await handle.click();
      }
    };

    switch (inputType) {
      case 'checkable-input':
        await toggleIfNeeded();
        break;
      case 'select':
        await handle.select(value as string);
        break;
      case 'contenteditable':
      case 'typeable-input':
        if (typeof value === 'string' && value.length < typingThreshold) {
          const textToType = await (
            handle as unknown as ElementHandle<HTMLInputElement>
          ).evaluate((input, newValue) => {
            const element = input as HTMLElement;
            const valString = String(newValue);
            const currentValue = element.isContentEditable
              ? element.innerText
              : (input as HTMLInputElement).value;

            if (currentValue === valString) {
              return '';
            }

            // Clear the input if the current value does not match the filled
            // out value. Setting innerText does not move the caret to the
            // end, so contenteditable elements are always typed out in full.
            if (
              element.isContentEditable ||
              !valString.startsWith(currentValue) ||
              !currentValue
            ) {
              if (element.isContentEditable) {
                element.innerText = '';
              } else {
                (input as HTMLInputElement).value = '';
              }
              return valString;
            }

            // If the value is partially filled out, only type the rest. Move
            // cursor to the end of the common prefix.
            (input as HTMLInputElement).value = '';
            (input as HTMLInputElement).value = currentValue;
            return valString.substring(currentValue.length);
          }, value);
          if (textToType) {
            await handle.type(textToType);
          }
        } else {
          await fillDirectly();
        }
        break;
      case 'other-input':
        await fillDirectly();
        break;
      case 'unknown':
        throw new Error(`Element cannot be filled out.`);
    }
  }

  #fill<ElementType extends Element>(
    this: Locator<ElementType>,
    value: string | boolean,
    options?: Readonly<LocatorFillOptions>,
  ): Promise<void> {
    const typingThreshold = options?.typingThreshold ?? 100;
    return this.#runAction(
      'Locator.fill',
      [
        this.#ensureElementIsInTheViewportIfNeeded,
        this.#waitForStableBoundingBoxIfNeeded,
        this.#waitForEnabledIfNeeded,
      ],
      handle => {
        return this.#fillElement(handle, value, typingThreshold);
      },
      options,
    );
  }

  #hover<ElementType extends Element>(
    this: Locator<ElementType>,
    options?: Readonly<ActionOptions>,
  ): Promise<void> {
    return this.#runAction(
      'Locator.hover',
      [
        this.#ensureElementIsInTheViewportIfNeeded,
        this.#waitForStableBoundingBoxIfNeeded,
      ],
      handle => {
        return handle.hover();
      },
      options,
    );
  }

  #scroll<ElementType extends Element>(
    this: Locator<ElementType>,
    options?: Readonly<LocatorScrollOptions>,
  ): Promise<void> {
    return this.#runAction(
      'Locator.scroll',
      [
        this.#ensureElementIsInTheViewportIfNeeded,
        this.#waitForStableBoundingBoxIfNeeded,
      ],
      handle => {
        return handle.evaluate(
          (el, scrollTop, scrollLeft) => {
            if (scrollTop !== undefined) {
              el.scrollTop = scrollTop;
            }
            if (scrollLeft !== undefined) {
              el.scrollLeft = scrollLeft;
            }
          },
          options?.scrollTop,
          options?.scrollLeft,
        );
      },
      options,
    );
  }

  /**
   * @internal
   */
  abstract _clone(): Locator<T>;

  /**
   * @internal
   */
  abstract _wait(options?: Readonly<ActionOptions>): Promise<HandleFor<T>>;

  /**
   * Clones the locator.
   */
  clone(): Locator<T> {
    return this._clone();
  }

  /**
   * Waits for the locator to get a handle from the page.
   *
   * @public
   */
  async waitHandle(options?: Readonly<ActionOptions>): Promise<HandleFor<T>> {
    const cause = new Error('Locator.waitHandle');
    return await this.runWithRetry(
      async raceSignal => {
        const handle = await this._wait({...options, signal: raceSignal});
        if (raceSignal.aborted) {
          this.disposeIfOwned(handle);
          throw abortError(raceSignal, cause);
        }
        return handle;
      },
      options?.signal,
      cause,
    );
  }

  /**
   * Waits for the locator to get the serialized value from the page.
   *
   * Note this requires the value to be JSON-serializable.
   *
   * @public
   */
  async wait(options?: Readonly<ActionOptions>): Promise<T> {
    using handle = await this.waitHandle(options);
    return await handle.jsonValue();
  }

  /**
   * Maps the locator using the provided mapper.
   *
   * @public
   */
  map<To, Args extends unknown[] = []>(
    mapper: Mapper<T, To, Args>,
    ...args: Args
  ): Locator<To> {
    return new MappedLocator(this._clone(), handle => {
      // SAFETY: TypeScript cannot deduce the type.
      return (handle as any).evaluateHandle(mapper, ...args);
    });
  }

  /**
   * Creates an expectation that is evaluated against located values.
   *
   * If the expectations do not match, then the locator will retry.
   *
   * @public
   */
  filter<S extends T, Args extends unknown[] = []>(
    predicate: Predicate<T, S, Args>,
    ...args: Args
  ): Locator<S> {
    return new FilteredLocator(
      this._clone(),
      async (handle, signal, timeout) => {
        const frame = handle.asElement()?.frame;
        if (!frame) {
          return Boolean(
            await (handle as JSHandle<T>).evaluate(predicate, ...args),
          );
        }
        await frame.waitForFunction(
          predicate as Predicate<Node, Node, Args>,
          {signal, timeout},
          handle as ElementHandle<Node>,
          ...args,
        );
        return true;
      },
    );
  }

  /**
   * Creates an expectation that is evaluated against located handles.
   *
   * If the expectations do not match, then the locator will retry.
   *
   * @internal
   */
  filterHandle<S extends T>(
    predicate: Predicate<HandleFor<T>, HandleFor<S>>,
  ): Locator<S> {
    return new FilteredLocator(this._clone(), predicate);
  }

  /**
   * Maps the locator using the provided mapper.
   *
   * @internal
   */
  mapHandle<To>(mapper: HandleMapper<T, To>): Locator<To> {
    return new MappedLocator(this._clone(), mapper);
  }

  /**
   * Clicks the located element.
   */
  click<ElementType extends Element>(
    this: Locator<ElementType>,
    options?: Readonly<LocatorClickOptions>,
  ): Promise<void> {
    return this.#click(options);
  }

  /**
   * Fills out the input identified by the locator using the provided value. The
   * type of the input is determined at runtime and the appropriate fill-out
   * method is chosen based on the type. `contenteditable`, select, textarea and
   * input elements are supported. For checkboxes, radio buttons and switches
   * specify a boolean value.
   * Read-only elements and values the element does not accept are rejected without
   * modifying the element.
   */
  fill<ElementType extends Element>(
    this: Locator<ElementType>,
    value: string | boolean,
    options?: Readonly<LocatorFillOptions>,
  ): Promise<void> {
    return this.#fill(value, options);
  }

  /**
   * Hovers over the located element.
   */
  hover<ElementType extends Element>(
    this: Locator<ElementType>,
    options?: Readonly<ActionOptions>,
  ): Promise<void> {
    return this.#hover(options);
  }

  /**
   * Scrolls the located element.
   */
  scroll<ElementType extends Element>(
    this: Locator<ElementType>,
    options?: Readonly<LocatorScrollOptions>,
  ): Promise<void> {
    return this.#scroll(options);
  }
}

/**
 * @internal
 */
export class FunctionLocator<T> extends Locator<T> {
  static create<Ret>(
    pageOrFrame: Page | Frame,
    func: () => Awaitable<Ret>,
  ): Locator<Ret> {
    return new FunctionLocator<Ret>(pageOrFrame, func).setTimeout(
      'getDefaultTimeout' in pageOrFrame
        ? pageOrFrame.getDefaultTimeout()
        : pageOrFrame.page().getDefaultTimeout(),
    );
  }

  #pageOrFrame: Page | Frame;
  #func: () => Awaitable<T>;

  private constructor(pageOrFrame: Page | Frame, func: () => Awaitable<T>) {
    super(pageOrFrame.logger);

    this.#pageOrFrame = pageOrFrame;
    this.#func = func;
  }

  override _clone(): FunctionLocator<T> {
    return new FunctionLocator(this.#pageOrFrame, this.#func).copyOptions(this);
  }

  override async _wait(
    options?: Readonly<ActionOptions>,
  ): Promise<HandleFor<T>> {
    const signal = options?.signal;
    return await this.#pageOrFrame.waitForFunction(this.#func, {
      timeout: this.timeout,
      signal,
    });
  }
}

/**
 * @public
 */
export type Predicate<
  From,
  To extends From = From,
  Args extends unknown[] = [],
> =
  | ((value: From, ...args: InnerParams<Args>) => value is To)
  | ((value: From, ...args: InnerParams<Args>) => Awaitable<boolean>);
/**
 * @internal
 */
export type HandlePredicate<From, To extends From = From> =
  | ((
      value: HandleFor<From>,
      signal?: AbortSignal,
      timeout?: number,
    ) => value is HandleFor<To>)
  | ((
      value: HandleFor<From>,
      signal?: AbortSignal,
      timeout?: number,
    ) => Awaitable<boolean>);

/**
 * @internal
 */
export abstract class DelegatedLocator<T, U> extends Locator<U> {
  #delegate: Locator<T>;

  constructor(delegate: Locator<T>) {
    super(delegate.logger);

    this.#delegate = delegate;
    this.copyOptions(this.#delegate);
  }

  protected get delegate(): Locator<T> {
    return this.#delegate;
  }

  override setTimeout(timeout: number): DelegatedLocator<T, U> {
    const locator = super.setTimeout(timeout) as DelegatedLocator<T, U>;
    locator.#delegate = this.#delegate.setTimeout(timeout);
    return locator;
  }

  override setVisibility<ValueType extends Node, NodeType extends Node>(
    this: DelegatedLocator<ValueType, NodeType>,
    visibility: VisibilityOption,
  ): DelegatedLocator<ValueType, NodeType> {
    const locator = super.setVisibility<NodeType>(
      visibility,
    ) as DelegatedLocator<ValueType, NodeType>;
    locator.#delegate = locator.#delegate.setVisibility<ValueType>(visibility);
    return locator;
  }

  override setWaitForEnabled<ValueType extends Node, NodeType extends Node>(
    this: DelegatedLocator<ValueType, NodeType>,
    value: boolean,
  ): DelegatedLocator<ValueType, NodeType> {
    const locator = super.setWaitForEnabled<NodeType>(
      value,
    ) as DelegatedLocator<ValueType, NodeType>;
    locator.#delegate = this.#delegate.setWaitForEnabled(value);
    return locator;
  }

  override setEnsureElementIsInTheViewport<
    ValueType extends Element,
    ElementType extends Element,
  >(
    this: DelegatedLocator<ValueType, ElementType>,
    value: boolean,
  ): DelegatedLocator<ValueType, ElementType> {
    const locator = super.setEnsureElementIsInTheViewport<ElementType>(
      value,
    ) as DelegatedLocator<ValueType, ElementType>;
    locator.#delegate = this.#delegate.setEnsureElementIsInTheViewport(value);
    return locator;
  }

  override setWaitForStableBoundingBox<
    ValueType extends Element,
    ElementType extends Element,
  >(
    this: DelegatedLocator<ValueType, ElementType>,
    value: boolean,
  ): DelegatedLocator<ValueType, ElementType> {
    const locator = super.setWaitForStableBoundingBox<ElementType>(
      value,
    ) as DelegatedLocator<ValueType, ElementType>;
    locator.#delegate = this.#delegate.setWaitForStableBoundingBox(value);
    return locator;
  }

  abstract override _clone(): DelegatedLocator<T, U>;
  abstract override _wait(
    options?: Readonly<ActionOptions>,
  ): Promise<HandleFor<U>>;
}

/**
 * @internal
 */
export class FilteredLocator<From, To extends From> extends DelegatedLocator<
  From,
  To
> {
  #predicate: HandlePredicate<From, To>;

  constructor(base: Locator<From>, predicate: HandlePredicate<From, To>) {
    super(base);
    this.#predicate = predicate;
  }

  override _clone(): FilteredLocator<From, To> {
    return new FilteredLocator(
      this.delegate.clone(),
      this.#predicate,
    ).copyOptions(this);
  }

  override async _wait(
    options?: Readonly<ActionOptions>,
  ): Promise<HandleFor<To>> {
    using stack = new DisposableStack();
    const handle = stack.adopt(await this.delegate._wait(options), h => {
      this.disposeIfOwned(h);
    });
    const value = await this.#predicate(handle, options?.signal, this._timeout);
    if (!value || options?.signal?.aborted) {
      throw new Error('Predicate did not match');
    }
    stack.move();
    // SAFETY: It passed the predicate, so this is correct.
    return handle as HandleFor<To>;
  }
}

/**
 * @public
 */
export type Mapper<From, To, Args extends unknown[] = []> = (
  value: From,
  ...args: InnerParams<Args>
) => Awaitable<To>;
/**
 * @internal
 */
export type HandleMapper<From, To> = (
  value: HandleFor<From>,
  signal?: AbortSignal,
) => Awaitable<HandleFor<To>>;
/**
 * @internal
 */
export class MappedLocator<From, To> extends DelegatedLocator<From, To> {
  #mapper: HandleMapper<From, To>;

  constructor(base: Locator<From>, mapper: HandleMapper<From, To>) {
    super(base);
    this.#mapper = mapper;
  }

  override _clone(): MappedLocator<From, To> {
    return new MappedLocator(this.delegate.clone(), this.#mapper).copyOptions(
      this,
    );
  }

  override async _wait(
    options?: Readonly<ActionOptions>,
  ): Promise<HandleFor<To>> {
    const handle = await this.delegate._wait(options);
    return await this.#mapper(handle, options?.signal);
  }
}

/**
 * @internal
 */
export type Action<T, U = void> = (
  element: HandleFor<T>,
  signal?: AbortSignal,
) => Promise<U>;
/**
 * @internal
 */
export class NodeLocator<T extends Node> extends Locator<T> {
  static create<Selector extends string>(
    pageOrFrame: Page | Frame,
    selector: Selector,
  ): Locator<NodeFor<Selector>> {
    return new NodeLocator<NodeFor<Selector>>(pageOrFrame, selector).setTimeout(
      'getDefaultTimeout' in pageOrFrame
        ? pageOrFrame.getDefaultTimeout()
        : pageOrFrame.page().getDefaultTimeout(),
    );
  }

  static createFromHandle<T extends Node>(
    pageOrFrame: Page | Frame,
    handle: ElementHandle<T>,
  ): Locator<T> {
    callerOwnedHandles.add(handle);
    return new NodeLocator<T>(pageOrFrame, handle).setTimeout(
      'getDefaultTimeout' in pageOrFrame
        ? pageOrFrame.getDefaultTimeout()
        : pageOrFrame.page().getDefaultTimeout(),
    );
  }

  #pageOrFrame: Page | Frame;
  #selectorOrHandle: string | ElementHandle<T>;

  private constructor(pageOrFrame: Page | Frame, selector: string);
  private constructor(pageOrFrame: Page | Frame, handle: ElementHandle<T>);
  private constructor(
    pageOrFrame: Page | Frame,
    selectorOrHandle: string | ElementHandle<T>,
  ) {
    super(pageOrFrame.logger);
    this.#pageOrFrame = pageOrFrame;
    this.#selectorOrHandle = selectorOrHandle;
  }

  /**
   * Waits for the element to become visible or hidden. visibility === 'visible'
   * means that the element has a computed style, the visibility property other
   * than 'hidden' or 'collapse' and non-empty bounding box. visibility ===
   * 'hidden' means the opposite of that.
   */
  #waitForVisibilityIfNeeded = async (
    handle: HandleFor<T>,
    signal?: AbortSignal,
  ): Promise<void> => {
    if (!this.visibility) {
      return;
    }

    await retry(
      async () => {
        const matches =
          this.visibility === 'hidden'
            ? await handle.isHidden()
            : await handle.isVisible();
        if (!matches) {
          throw new Error(`Element is not ${this.visibility}`);
        }
      },
      {delay: RETRY_DELAY, signal},
    );
  };

  override _clone(): NodeLocator<T> {
    return new NodeLocator<T>(
      this.#pageOrFrame,
      // @ts-expect-error TSC does cannot parse private overloads.
      this.#selectorOrHandle,
    ).copyOptions(this);
  }

  override async _wait(
    options?: Readonly<ActionOptions>,
  ): Promise<HandleFor<T>> {
    const signal = options?.signal;
    const handle =
      typeof this.#selectorOrHandle === 'string'
        ? ((await this.#pageOrFrame.waitForSelector(this.#selectorOrHandle, {
            visible: false,
            timeout: this._timeout,
            signal,
          })) as HandleFor<T> | null)
        : (this.#selectorOrHandle as HandleFor<T>);
    if (handle === null) {
      throw new Error(`Element not found`);
    }
    using stack = new DisposableStack();
    stack.adopt(handle, h => {
      this.disposeIfOwned(h);
    });
    await this.#waitForVisibilityIfNeeded(handle, signal);
    stack.move();
    return handle;
  }
}

/**
 * @public
 */
export type AwaitedLocator<T> = T extends Locator<infer S> ? S : never;
function checkLocatorArray<T extends readonly unknown[] | []>(
  locators: T,
): ReadonlyArray<Locator<AwaitedLocator<T[number]>>> {
  for (const locator of locators) {
    if (!(locator instanceof Locator)) {
      throw new Error('Unknown locator for race candidate');
    }
  }
  return locators as ReadonlyArray<Locator<AwaitedLocator<T[number]>>>;
}
/**
 * @internal
 */
export class RaceLocator<T> extends Locator<T> {
  static create<T extends readonly unknown[]>(
    locators: T,
  ): Locator<AwaitedLocator<T[number]>> {
    const array = checkLocatorArray(locators);
    return new RaceLocator(array);
  }

  #locators: ReadonlyArray<Locator<T>>;

  constructor(locators: ReadonlyArray<Locator<T>>) {
    super(
      locators[0]?.logger ??
        (() => {
          return undefined;
        }),
    );
    this.#locators = locators;
    if (locators.length > 0) {
      this._timeout = locators.some(locator => {
        return locator.timeout === 0;
      })
        ? 0
        : Math.max(
            ...locators.map(locator => {
              return locator.timeout;
            }),
          );
    }
  }

  override _clone(): RaceLocator<T> {
    return new RaceLocator<T>(
      this.#locators.map(locator => {
        return locator.clone();
      }),
    ).copyOptions(this);
  }

  protected override runWithRetry<R>(
    task: (signal: AbortSignal) => Promise<R>,
    signal?: AbortSignal,
    cause?: Error,
  ): Promise<R> {
    if (this.#locators.length === 0) {
      return Promise.reject(new Error('No locators provided to race', {cause}));
    }
    return super.runWithRetry(task, signal, cause);
  }

  override async _wait(
    options?: Readonly<ActionOptions>,
  ): Promise<HandleFor<T>> {
    let won = false;
    return await race(
      this.#locators.map(locator => {
        return async signal => {
          const handle = await locator._wait({...options, signal});
          if (won || signal.aborted) {
            this.disposeIfOwned(handle);
            throw abortError(signal);
          }
          won = true;
          return handle;
        };
      }),
      options?.signal,
    );
  }
}

/**
 * Delay between locator retry attempts in milliseconds.
 *
 * @internal
 */
export const RETRY_DELAY = 100;
