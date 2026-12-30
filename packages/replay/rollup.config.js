/**
 * @license
 * Copyright 2022 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import packageJson from './package.json' with {type: 'json'};

const nodeBuiltins = [
  /^node:/,
  'assert/strict',
  'child_process',
  'fs',
  'http',
  'path',
  'process',
  'url',
];

export default [
  {
    input: 'build/main.js',
    output: [
      {
        file: 'lib/main.js',
        sourcemap: true,
        format: 'es',
      },
    ],
    external: Object.keys(packageJson.peerDependencies),
  },
  {
    input: 'build/cli.js',
    output: {
      file: 'lib/cli.js',
      format: 'es',
      sourcemap: true,
      banner: '#!/usr/bin/env node',
    },
    external: [
      ...Object.keys({
        ...packageJson.dependencies,
        ...packageJson.peerDependencies,
      }),
      './main.js',
      ...nodeBuiltins,
    ],
  },
  {
    input: 'build/extension-test.js',
    output: {
      file: 'lib/extension-test.js',
      format: 'es',
      sourcemap: true,
      banner: '#!/usr/bin/env node',
    },
    external: [
      ...Object.keys({
        ...packageJson.dependencies,
        ...packageJson.peerDependencies,
      }),
      './main.js',
      ...nodeBuiltins,
    ],
  },
];
