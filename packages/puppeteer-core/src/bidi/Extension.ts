/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {Extension} from '../api/Extension.js';
import type {Page} from '../api/Page.js';
import type {WebWorker} from '../api/WebWorker.js';
import {UnsupportedOperation} from '../common/Errors.js';

/**
 * WebDriver BiDi `webExtension.install` only returns the extension ID, so
 * name and version are not available.
 *
 * @internal
 */
export class BidiExtension extends Extension {
  constructor(id: string, path: string) {
    super(id, '', '', path, true);
  }

  override workers(): Promise<WebWorker[]> {
    throw new UnsupportedOperation();
  }

  override pages(): Promise<Page[]> {
    throw new UnsupportedOperation();
  }

  override triggerAction(_page: Page): Promise<void> {
    throw new UnsupportedOperation();
  }
}
