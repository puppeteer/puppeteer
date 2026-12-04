/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */
import {describe, it} from 'node:test';

import expect from 'expect';

import type {CDPSession} from '../api/CDPSession.js';

import {CdpKeyboard, CdpMouse} from './Input.js';

describe('CdpMouse', () => {
  it('rejects drag() when drag interception is not enabled', async () => {
    let sentCommands = 0;
    const client = {
      send: async () => {
        sentCommands++;
      },
      once: () => {},
    } as unknown as CDPSession;
    const keyboard = new CdpKeyboard(client);
    const mouse = new CdpMouse(client, keyboard, () => {
      return false;
    });

    await expect(mouse.drag({x: 0, y: 0}, {x: 10, y: 10})).rejects.toThrow(
      'Drag Interception is not enabled!',
    );
    expect(sentCommands).toBe(0);
  });

  it('rejects dragAndDrop() when drag interception is not enabled', async () => {
    let sentCommands = 0;
    const client = {
      send: async () => {
        sentCommands++;
      },
      once: () => {},
    } as unknown as CDPSession;
    const keyboard = new CdpKeyboard(client);
    const mouse = new CdpMouse(client, keyboard, () => {
      return false;
    });

    await expect(
      mouse.dragAndDrop({x: 0, y: 0}, {x: 10, y: 10}),
    ).rejects.toThrow('Drag Interception is not enabled!');
    expect(sentCommands).toBe(0);
  });

  it('resolves drag() when drag interception is enabled', async () => {
    const dragData = {items: [], dragOperationsMask: 1};
    let listener: ((event: {data: typeof dragData}) => void) | undefined;
    const sent: string[] = [];
    const client = {
      send: async (method: string, params?: {type?: string}) => {
        sent.push(`${method}:${params?.type ?? ''}`);
        if (sent.length === 3 && listener) {
          listener({data: dragData});
        }
      },
      once: (_event: string, cb: (event: {data: typeof dragData}) => void) => {
        listener = cb;
      },
    } as unknown as CDPSession;
    const keyboard = new CdpKeyboard(client);
    const mouse = new CdpMouse(client, keyboard, () => {
      return true;
    });

    const result = await mouse.drag({x: 1, y: 2}, {x: 10, y: 20});
    expect(result).toEqual(dragData);
    expect(sent).toEqual([
      'Input.dispatchMouseEvent:mouseMoved',
      'Input.dispatchMouseEvent:mousePressed',
      'Input.dispatchMouseEvent:mouseMoved',
    ]);
  });
});
