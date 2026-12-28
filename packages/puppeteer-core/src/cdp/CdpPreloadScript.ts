/**
 * @license
 * Copyright 2024 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import type {CDPSession} from '../api/CDPSession.js';

import type {CdpFrame} from './Frame.js';

/**
 * @internal
 */
export class CdpPreloadScript {
  /**
   * This is the ID of the preload script returned by
   * Page.addScriptToEvaluateOnNewDocument in the main frame.
   *
   * Sub-frames would get a different CDP ID because
   * addScriptToEvaluateOnNewDocument is called for each subframe. But
   * users only see this ID and subframe IDs are internal to Puppeteer.
   */
  #id: string;
  #source: string;
  #frameToId = new WeakMap<CdpFrame, {client: CDPSession; id: string}>();

  constructor(
    mainFrame: CdpFrame,
    client: CDPSession,
    id: string,
    source: string,
  ) {
    this.#id = id;
    this.#source = source;
    this.#frameToId.set(mainFrame, {client, id});
  }

  get id(): string {
    return this.#id;
  }

  get source(): string {
    return this.#source;
  }

  /**
   * Returns the ID in the current session of the frame. A frame that moves to
   * another session (on prerender activation, or when an iframe becomes
   * out-of-process again) needs the script in that session too.
   */
  getIdForFrame(frame: CdpFrame): string | undefined {
    const entry = this.#frameToId.get(frame);
    return entry?.client === frame.client ? entry.id : undefined;
  }

  setIdForFrame(frame: CdpFrame, identifier: string): void {
    this.#frameToId.set(frame, {client: frame.client, id: identifier});
  }
}
