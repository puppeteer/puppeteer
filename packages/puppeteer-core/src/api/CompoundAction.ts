/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {KeyInput} from '../common/USKeyboardLayout.js';

import type {
  KeyboardTypeOptions,
  KeyDownOptions,
  KeyPressOptions,
  MouseAction,
  MouseWheelActionOptions,
  PointerOptions,
} from './Input.js';

/**
 * Synchronously records keyboard actions for a compound input action.
 * @public
 */
export interface KeyboardAction {
  /** Records a key press. */
  down(key: KeyInput, options?: Readonly<KeyDownOptions>): void;
  /** Records a key release. */
  up(key: KeyInput): void;
  /** Records a key press and release. */
  press(key: KeyInput, options?: Readonly<KeyPressOptions>): void;
  /** Records text entry. */
  type(text: string, options?: Readonly<KeyboardTypeOptions>): void;
  /** Records a pause on the keyboard input source. */
  pause(duration: number): void;
}

/**
 * Synchronously records wheel actions for a compound input action.
 * @public
 */
export interface WheelAction {
  /** Records a scroll action. */
  scroll(options?: Readonly<MouseWheelActionOptions>): void;
  /** Records a pause on the wheel input source. */
  pause(duration: number): void;
}

/**
 * Options for a recorded touch action.
 * @public
 */
export interface TouchActionOptions extends PointerOptions {
  duration?: number;
}

/**
 * A touch source being recorded for a compound input action.
 * @public
 */
export interface TouchActionHandle {
  /** Records a touch movement. */
  move(x: number, y: number, options?: Readonly<TouchActionOptions>): void;
  /** Records the end of the touch. */
  end(): void;
  /** Records a pause on this touch input source. */
  pause(duration: number): void;
}

/**
 * Synchronously records touch sources for a compound input action.
 * @public
 */
export interface TouchAction {
  /** Starts a new touch source. */
  start(
    x: number,
    y: number,
    options?: Readonly<TouchActionOptions>,
  ): TouchActionHandle;
}

/**
 * Input sources available to {@link Page.compoundAction}.
 * @public
 */
export interface CompoundInput {
  /** Pointer input source. */
  readonly mouse: MouseAction;
  /** Keyboard input source. */
  readonly keyboard: KeyboardAction;
  /** Wheel input source. */
  readonly wheel: WheelAction;
  /** Touch input sources. */
  readonly touch: TouchAction;
  /**
   * Groups actions into one synchronized WebDriver BiDi tick.
   * The callback must be synchronous.
   */
  tick(callback: () => void): void;
  /** Pauses all input sources for the given duration. */
  pause(duration: number): void;
}
