/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

declare module 'lighthouse' {
  export type FlowResult = Record<string, unknown>;

  export interface UserFlow {
    startNavigation(): Promise<void>;
    endNavigation(): Promise<void>;
    startTimespan(): Promise<void>;
    endTimespan(): Promise<void>;
    createFlowResult(): Promise<FlowResult>;
  }

  export const desktopConfig: unknown;

  export function startFlow(
    page: unknown,
    options?: {
      config?: unknown;
      flags?: {
        screenEmulation?: {
          disabled?: boolean;
        };
      };
      name?: string;
    },
  ): Promise<UserFlow>;
}
