/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {execSync} from 'node:child_process';

const LIGHTHOUSE_VERSION = '13.5.0';

function isLighthouseInstalled() {
  try {
    import.meta.resolve('lighthouse');
    return true;
  } catch {
    return false;
  }
}

if (!isLighthouseInstalled()) {
  if (process.env['CI']) {
    execSync(
      `npm install --no-save --no-workspaces lighthouse@${LIGHTHOUSE_VERSION}`,
      {
        stdio: 'inherit',
        env: {
          ...process.env,
          PUPPETEER_SKIP_DOWNLOAD: 'true',
        },
      },
    );
  } else {
    console.error(
      `Lighthouse is not installed. Run \`npm install --no-save --no-workspaces lighthouse@${LIGHTHOUSE_VERSION}\` in packages/replay to run Lighthouse e2e tests.`,
    );
    process.exit(1);
  }
}

execSync('npx tsc -p tsconfig.lighthouse.json', {stdio: 'inherit'});
execSync(
  'node --test --test-reporter=spec --import ./lib/test/setup.js lib/test/e2e/lighthouse.test.js',
  {stdio: 'inherit'},
);
