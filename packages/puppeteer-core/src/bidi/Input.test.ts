/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {describe, it, mock} from 'node:test';

import expect from 'expect';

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
  } as unknown as BidiPage;
  return {mouse: new BidiMouse(page), performActions};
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
