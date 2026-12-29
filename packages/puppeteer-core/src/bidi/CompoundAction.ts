/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import * as Bidi from 'webdriver-bidi-protocol';

import type {
  CompoundInput,
  KeyboardAction,
  TouchAction,
  TouchActionHandle,
  TouchActionOptions,
  WheelAction,
} from '../api/CompoundAction.js';
import type {Point} from '../api/ElementHandle.js';
import {
  MouseButton,
  type MouseAction,
  type MouseActionButtonOptions,
  type MouseActionClickOptions,
  type MouseActionMoveOptions,
  type MouseWheelActionOptions,
  type PointerOptions,
  type PointerProperties,
} from '../api/Input.js';
import {UnsupportedOperation} from '../common/Errors.js';
import type {KeyInput} from '../common/USKeyboardLayout.js';

import {BidiElementHandle} from './ElementHandle.js';
import {
  ActionType,
  InputId,
  SourceActionsType,
  getBidiButton,
  getBidiKeyValue,
  type BidiMouse,
} from './Input.js';
import type {BidiPage} from './Page.js';

type SourceAction =
  | Bidi.Input.KeySourceAction
  | Bidi.Input.PointerSourceAction
  | Bidi.Input.WheelSourceAction;

interface SourceBuilder {
  type:
    SourceActionsType.Key | SourceActionsType.Pointer | SourceActionsType.Wheel;
  id: string;
  parameters?: Bidi.Input.PointerParameters;
  actions: SourceAction[][];
}

interface RecordedTick {
  duration: number;
}

const pointerPropertyKeys = [
  'width',
  'height',
  'pressure',
  'tangentialPressure',
  'twist',
  'altitudeAngle',
  'azimuthAngle',
] as const;

function getPointerProperties(
  options: Readonly<PointerProperties>,
): Bidi.Input.PointerCommonProperties {
  const properties: Bidi.Input.PointerCommonProperties = {};
  for (const key of pointerPropertyKeys) {
    const value = options[key];
    if (value !== undefined) {
      Object.assign(properties, {[key]: value});
    }
  }
  return properties;
}

function getOrigin(
  origin: PointerOptions['origin'],
): Bidi.Input.Origin | undefined {
  if (!origin) {
    return undefined;
  }
  if (typeof origin === 'string') {
    return origin;
  }
  if (origin.element instanceof BidiElementHandle) {
    return {
      type: 'element',
      // SAFETY: ElementHandles are always remote references.
      element: origin.element.remoteValue() as Bidi.Script.SharedReference,
    };
  }
  throw new UnsupportedOperation(
    'Element origins require a BiDi element handle.',
  );
}

function isViewportOrigin(origin: PointerOptions['origin']): boolean {
  return origin === undefined || origin === 'viewport';
}

function getActionDuration(action: SourceAction): number {
  switch (action.type) {
    case ActionType.Pause:
    case ActionType.PointerMove:
    case ActionType.Scroll:
      return action.duration ?? 0;
    default:
      return 0;
  }
}

function runSynchronous(callback: () => void): void {
  const result = callback() as unknown;
  if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
    throw new Error('Compound action callbacks must be synchronous.');
  }
}

/** @internal */
export class BidiCompoundActionRecorder implements CompoundInput {
  readonly mouse: MouseAction;
  readonly keyboard: KeyboardAction;
  readonly wheel: WheelAction;
  readonly touch: TouchAction;

  readonly #page: BidiPage;
  readonly #mouse: BidiMouse;
  readonly #sources = new Map<string, SourceBuilder>();
  readonly #ticks: RecordedTick[] = [{duration: 0}];
  #currentTick = 0;
  #currentTickHasActions = false;
  #position: Point;
  #finalPosition?: Point;

  constructor(page: BidiPage) {
    this.#page = page;
    this.#mouse = page.mouse;
    this.#position = {...page.mouse.position};

    this.mouse = {
      move: (x, y, options = {}) => {
        this.#move(x, y, options);
      },
      down: (options = {}) => {
        this.#down(options);
      },
      up: (options = {}) => {
        this.#up(options);
      },
      click: (x, y, options = {}) => {
        this.#click(x, y, options);
      },
      wheel: (options = {}) => {
        this.#wheel(options);
      },
      pause: duration => {
        this.#pause(
          this.#getSource(SourceActionsType.Pointer, InputId.Mouse),
          duration,
        );
      },
    };
    this.keyboard = {
      down: (key, _options) => {
        this.#addAction(
          this.#getSource(SourceActionsType.Key, InputId.Keyboard),
          {
            type: ActionType.KeyDown,
            value: getBidiKeyValue(key),
          },
        );
      },
      up: key => {
        this.#addAction(
          this.#getSource(SourceActionsType.Key, InputId.Keyboard),
          {
            type: ActionType.KeyUp,
            value: getBidiKeyValue(key),
          },
        );
      },
      press: (key, options = {}) => {
        this.#keyPress(key, options.delay ?? 0);
      },
      type: (text, options = {}) => {
        this.#keyType(text, options.delay ?? 0);
      },
      pause: duration => {
        this.#pause(
          this.#getSource(SourceActionsType.Key, InputId.Keyboard),
          duration,
        );
      },
    };
    this.wheel = {
      scroll: (options = {}) => {
        this.#wheel(options);
      },
      pause: duration => {
        this.#pause(
          this.#getSource(SourceActionsType.Wheel, InputId.Wheel),
          duration,
        );
      },
    };
    this.touch = {
      start: (x, y, options = {}) => {
        return this.#startTouch(x, y, options);
      },
    };
  }

  record(callback: (input: CompoundInput) => void): void {
    runSynchronous(() => {
      return callback(this);
    });
  }

  tick(callback: () => void): void {
    if (
      this.#currentTickHasActions ||
      this.#ticks[this.#currentTick]!.duration > 0
    ) {
      this.#newTick();
    }
    runSynchronous(callback);
    this.#newTick();
  }

  pause(duration: number): void {
    if (duration < 0) {
      throw new Error('Pause duration must be non-negative.');
    }
    this.#ticks[this.#currentTick]!.duration += duration;
    this.#newTick();
  }

  async perform(): Promise<void> {
    const sources = [...this.#sources.values()];
    if (sources.length === 0) {
      return;
    }
    const hasActions = this.#ticks.some((tick, tickIndex) => {
      return (
        tick.duration > 0 ||
        sources.some(source => {
          return (source.actions[tickIndex]?.length ?? 0) > 0;
        })
      );
    });
    if (!hasActions) {
      return;
    }

    const output = sources.map(source => {
      return {
        type: source.type,
        id: source.id,
        ...(source.parameters ? {parameters: source.parameters} : {}),
        actions: [] as SourceAction[],
      };
    });

    for (let tickIndex = 0; tickIndex < this.#ticks.length; ++tickIndex) {
      const explicitDuration = this.#ticks[tickIndex]!.duration;
      const entries = sources.map((source, sourceIndex) => {
        const actions = source.actions[tickIndex] ?? [];
        return {
          output: output[sourceIndex]!,
          actions,
          duration: actions.reduce((total, action) => {
            return total + getActionDuration(action);
          }, 0),
        };
      });
      const longestAction = Math.max(
        0,
        ...entries.map(entry => {
          return entry.duration;
        }),
      );
      const tickDuration = explicitDuration + longestAction;
      for (const entry of entries) {
        entry.output.actions.push(...entry.actions);
        const remaining = tickDuration - entry.duration;
        if (remaining > 0) {
          entry.output.actions.push({
            type: ActionType.Pause,
            duration: remaining,
          });
        }
      }
    }

    const actions = output
      .filter(source => {
        return source.actions.length > 0;
      })
      .map(source => {
        return {
          type: source.type,
          id: source.id,
          ...(source.parameters ? {parameters: source.parameters} : {}),
          actions: source.actions,
        };
      }) as Bidi.Input.SourceActions[];
    if (actions.length > 0) {
      await this.#mouse.performCompoundActions(actions, this.#finalPosition);
    }
  }

  #newTick(): void {
    this.#ticks.push({duration: 0});
    for (const source of this.#sources.values()) {
      source.actions.push([]);
    }
    this.#currentTick = this.#ticks.length - 1;
    this.#currentTickHasActions = false;
  }

  #getSource(
    type: SourceBuilder['type'],
    id: string,
    parameters?: Bidi.Input.PointerParameters,
  ): SourceBuilder {
    let source = this.#sources.get(id);
    if (!source) {
      source = {
        type,
        id,
        parameters,
        actions: this.#ticks.map(() => {
          return [];
        }),
      };
      this.#sources.set(id, source);
    } else if (parameters) {
      source.parameters = parameters;
    }
    return source;
  }

  #addAction(source: SourceBuilder, action: SourceAction): void {
    source.actions[this.#currentTick]!.push(action);
    this.#currentTickHasActions = true;
  }

  #pause(source: SourceBuilder, duration: number): void {
    if (duration < 0) {
      throw new Error('Pause duration must be non-negative.');
    }
    this.#addAction(source, {type: ActionType.Pause, duration});
  }

  #move(x: number, y: number, options: Readonly<MouseActionMoveOptions>): void {
    const from = this.#position;
    const to = {x: Math.round(x), y: Math.round(y)};
    const source = this.#getSource(SourceActionsType.Pointer, InputId.Mouse);
    const origin = getOrigin(options.origin);
    const properties = getPointerProperties(options);
    const steps = options.steps ?? 0;
    for (let i = 0; i < steps; ++i) {
      const action: Bidi.Input.PointerMoveAction = {
        ...properties,
        type: ActionType.PointerMove,
        x: from.x + (to.x - from.x) * (i / steps),
        y: from.y + (to.y - from.y) * (i / steps),
        origin,
        duration: options.duration,
      };
      this.#addAction(source, action);
    }
    this.#addAction(source, {
      ...properties,
      type: ActionType.PointerMove,
      ...to,
      origin,
      duration: options.duration,
    });
    if (isViewportOrigin(options.origin)) {
      this.#position = to;
      this.#finalPosition = to;
    }
  }

  #down(options: Readonly<MouseActionButtonOptions>): void {
    this.#addAction(this.#getSource(SourceActionsType.Pointer, InputId.Mouse), {
      ...getPointerProperties(options),
      type: ActionType.PointerDown,
      button: getBidiButton(options.button ?? MouseButton.Left),
    });
  }

  #up(options: Readonly<MouseActionButtonOptions>): void {
    this.#addAction(this.#getSource(SourceActionsType.Pointer, InputId.Mouse), {
      type: ActionType.PointerUp,
      button: getBidiButton(options.button ?? MouseButton.Left),
    });
  }

  #click(
    x: number,
    y: number,
    options: Readonly<MouseActionClickOptions>,
  ): void {
    const to = {x: Math.round(x), y: Math.round(y)};
    const source = this.#getSource(SourceActionsType.Pointer, InputId.Mouse);
    const properties = getPointerProperties(options);
    const origin = getOrigin(options.origin);
    this.#addAction(source, {
      ...properties,
      type: ActionType.PointerMove,
      ...to,
      origin,
    });
    const button = getBidiButton(options.button ?? MouseButton.Left);
    const down: Bidi.Input.PointerDownAction = {
      ...properties,
      type: ActionType.PointerDown,
      button,
    };
    const up: Bidi.Input.PointerUpAction = {
      type: ActionType.PointerUp,
      button,
    };
    for (let i = 1; i < (options.count ?? 1); ++i) {
      this.#addAction(source, down);
      this.#addAction(source, up);
    }
    this.#addAction(source, down);
    if (options.delay) {
      this.#addAction(source, {
        type: ActionType.Pause,
        duration: options.delay,
      });
    }
    this.#addAction(source, up);
    if (isViewportOrigin(options.origin)) {
      this.#position = to;
      this.#finalPosition = to;
    }
  }

  #wheel(options: Readonly<MouseWheelActionOptions>): void {
    this.#addAction(this.#getSource(SourceActionsType.Wheel, InputId.Wheel), {
      type: ActionType.Scroll,
      x: this.#position.x,
      y: this.#position.y,
      deltaX: options.deltaX ?? 0,
      deltaY: options.deltaY ?? 0,
      origin: getOrigin(options.origin),
      duration: options.duration,
    });
  }

  #keyPress(key: KeyInput, delay: number): void {
    const source = this.#getSource(SourceActionsType.Key, InputId.Keyboard);
    const value = getBidiKeyValue(key);
    this.#addAction(source, {type: ActionType.KeyDown, value});
    if (delay > 0) {
      this.#addAction(source, {type: ActionType.Pause, duration: delay});
    }
    this.#addAction(source, {type: ActionType.KeyUp, value});
  }

  #keyType(text: string, delay: number): void {
    const values = ([...text] as KeyInput[]).map(getBidiKeyValue);
    if (values.length === 0) {
      return;
    }
    const source = this.#getSource(SourceActionsType.Key, InputId.Keyboard);
    for (const value of values) {
      this.#addAction(source, {type: ActionType.KeyDown, value});
      if (delay > 0) {
        this.#addAction(source, {type: ActionType.Pause, duration: delay});
      }
      this.#addAction(source, {type: ActionType.KeyUp, value});
    }
  }

  #startTouch(
    x: number,
    y: number,
    options: Readonly<TouchActionOptions>,
  ): TouchActionHandle {
    const id = this.#page.touchscreen.idGenerator();
    const source = this.#getSource(
      SourceActionsType.Pointer,
      `${InputId.Finger}_${id}`,
      {pointerType: Bidi.Input.PointerType.Touch},
    );
    const properties = getPointerProperties(options);
    this.#addAction(source, {
      ...properties,
      type: ActionType.PointerMove,
      x: Math.round(x),
      y: Math.round(y),
      origin: getOrigin(options.origin),
      duration: options.duration,
    });
    this.#addAction(source, {
      ...properties,
      type: ActionType.PointerDown,
      button: 0,
    });
    let ended = false;
    return {
      move: (x, y, options = {}) => {
        if (ended) {
          throw new Error('Touch has already ended.');
        }
        this.#addAction(source, {
          ...getPointerProperties(options),
          type: ActionType.PointerMove,
          x: Math.round(x),
          y: Math.round(y),
          origin: getOrigin(options.origin),
          duration: options.duration,
        });
      },
      end: () => {
        if (ended) {
          return;
        }
        ended = true;
        this.#addAction(source, {type: ActionType.PointerUp, button: 0});
      },
      pause: duration => {
        if (ended) {
          throw new Error('Touch has already ended.');
        }
        this.#pause(source, duration);
      },
    };
  }
}
