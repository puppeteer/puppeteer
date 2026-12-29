/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {describe, it, mock} from 'node:test';

import expect from 'expect';

import {createIncrementalIdGenerator} from '../util/incremental-id-generator.js';

import {BidiCompoundActionRecorder} from './CompoundAction.js';
import type {BrowsingContext} from './core/BrowsingContext.js';
import {BidiMouse} from './Input.js';
import type {BidiPage} from './Page.js';

function createMouse() {
  const performActions = mock.fn<BrowsingContext['performActions']>(
    async () => {},
  );
  const page = {
    mainFrame() {
      return {browsingContext: {performActions}};
    },
    touchscreen: {idGenerator: createIncrementalIdGenerator()},
  } as unknown as BidiPage;
  const mouse = new BidiMouse(page);
  Object.assign(page, {mouse});
  page.compoundAction = async callback => {
    const recorder = new BidiCompoundActionRecorder(page);
    recorder.record(callback);
    await recorder.perform();
  };
  return {page, mouse, performActions};
}

describe('BidiMouse.compoundAction', () => {
  it('sends the entire sequence on the same pointer source as mouse.up()', async () => {
    const {mouse, performActions} = createMouse();

    await mouse.compoundAction(action => {
      action.move(20.6, 40.4);
      action.down();
      action.up();
      action.down({button: 'right'});
    });
    await mouse.up({button: 'right'});

    expect(
      performActions.mock.calls.map(call => {
        return call.arguments[0];
      }),
    ).toEqual([
      [
        {
          type: 'pointer',
          id: '__puppeteer_mouse',
          actions: [
            {type: 'pointerMove', x: 21, y: 40},
            {type: 'pointerDown', button: 0},
            {type: 'pointerUp', button: 0},
            {type: 'pointerDown', button: 2},
          ],
        },
      ],
      [
        {
          type: 'pointer',
          id: '__puppeteer_mouse',
          actions: [{type: 'pointerUp', button: 2}],
        },
      ],
    ]);
  });

  it('does not send an empty action sequence', async () => {
    const {mouse, performActions} = createMouse();

    await mouse.compoundAction(() => {});

    expect(performActions.mock.callCount()).toBe(0);
  });
});

describe('Page.compoundAction', () => {
  it('aligns keyboard, pointer, and wheel sources across ticks', async () => {
    const {page, performActions} = createMouse();

    await page.compoundAction(input => {
      input.tick(() => {
        input.keyboard.down('Shift');
        input.mouse.down();
      });
      input.pause(10);
      input.tick(() => {
        input.mouse.up();
        input.keyboard.up('Shift');
        input.wheel.scroll({deltaY: 5});
      });
    });

    expect(performActions.mock.calls[0]?.arguments[0]).toMatchObject([
      {
        type: 'key',
        id: '__puppeteer_keyboard',
        actions: [
          {type: 'keyDown', value: '\uE008'},
          {type: 'pause', duration: 10},
          {type: 'keyUp', value: '\uE008'},
        ],
      },
      {
        type: 'pointer',
        id: '__puppeteer_mouse',
        actions: [
          {type: 'pointerDown', button: 0},
          {type: 'pause', duration: 10},
          {type: 'pointerUp', button: 0},
        ],
      },
      {
        type: 'wheel',
        id: '__puppeteer_wheel',
        actions: [
          {type: 'pause', duration: 10},
          {type: 'scroll', x: 0, y: 0, deltaX: 0, deltaY: 5},
        ],
      },
    ]);
  });

  it('records pointer steps, origin, duration, and button properties', async () => {
    const {page, performActions} = createMouse();

    await page.compoundAction(input => {
      input.mouse.move(10, 20, {
        steps: 2,
        origin: 'viewport',
        duration: 5,
        pressure: 0.5,
      });
      input.mouse.down({button: 'right', pressure: 0.5});
      input.mouse.pause(7);
      input.mouse.up({button: 'right'});
    });

    expect(performActions.mock.calls[0]?.arguments[0]).toMatchObject([
      {
        type: 'pointer',
        id: '__puppeteer_mouse',
        actions: [
          {
            type: 'pointerMove',
            x: 0,
            y: 0,
            origin: 'viewport',
            duration: 5,
            pressure: 0.5,
          },
          {
            type: 'pointerMove',
            x: 5,
            y: 10,
            origin: 'viewport',
            duration: 5,
            pressure: 0.5,
          },
          {
            type: 'pointerMove',
            x: 10,
            y: 20,
            origin: 'viewport',
            duration: 5,
            pressure: 0.5,
          },
          {
            type: 'pointerDown',
            button: 2,
            pressure: 0.5,
          },
          {type: 'pause', duration: 7},
          {type: 'pointerUp', button: 2},
        ],
      },
    ]);
  });

  it('records touch sources and handles', async () => {
    const {page, performActions} = createMouse();

    await page.compoundAction(input => {
      const touch = input.touch.start(1, 2, {pressure: 0.5});
      touch.move(3, 4, {origin: 'pointer'});
      touch.pause(3);
      touch.end();
    });

    expect(performActions.mock.calls[0]?.arguments[0]).toMatchObject([
      {
        type: 'pointer',
        id: '__puppeteer_finger_1',
        parameters: {pointerType: 'touch'},
        actions: [
          {type: 'pointerMove', x: 1, y: 2, pressure: 0.5},
          {type: 'pointerDown', button: 0, pressure: 0.5},
          {type: 'pointerMove', x: 3, y: 4, origin: 'pointer'},
          {type: 'pause', duration: 3},
          {type: 'pointerUp', button: 0},
        ],
      },
    ]);
  });

  it('rejects asynchronous recording callbacks', async () => {
    const {page, performActions} = createMouse();

    await expect(
      page.compoundAction(async () => {
        await Promise.resolve();
      }),
    ).rejects.toThrow('synchronous');
    expect(performActions.mock.callCount()).toBe(0);
  });
});
