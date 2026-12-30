/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  AutofillAddressField,
  BrowserContextEvent,
  BrowserEvent,
  PageEvent,
} from 'puppeteer';

console.log(
  AutofillAddressField.NameFull,
  BrowserContextEvent.TargetCreated,
  BrowserEvent.Disconnected,
  PageEvent.Close,
);
