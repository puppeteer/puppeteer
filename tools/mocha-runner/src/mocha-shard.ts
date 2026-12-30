#! /usr/bin/env -S node

/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {spawn} from 'node:child_process';
import fs, {globSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import yargs from 'yargs';
import {hideBin} from 'yargs/helpers';

import {readJSON, selectShardSpecs} from './utils.js';

const {
  _: mochaArgs,
  spec: specPattern,
  shard,
  timings: timingsPath,
  timingsBucket,
  baseDir,
} = yargs(hideBin(process.argv))
  .parserConfiguration({'unknown-options-as-args': true})
  .scriptName('mocha-shard')
  .option('spec', {
    string: true,
    required: true,
    description: 'Glob pattern matching Mocha test files.',
  })
  .option('shard', {
    string: true,
    requiresArg: true,
    description:
      '1-based shard selector in the form "<shardId>-<totalShards>".',
  })
  .option('timings', {
    string: true,
    requiresArg: true,
    description: 'Optional path to a JSON file containing per-file weights.',
  })
  .option('timings-bucket', {
    string: true,
    requiresArg: true,
    description: 'Optional bucket key inside the timings JSON file.',
  })
  .option('base-dir', {
    string: true,
    requiresArg: true,
    description: 'Base directory for normalizing spec keys in timings.',
  })
  .parseSync();

function loadWeights(): Record<string, number> | undefined {
  if (!timingsPath || !fs.existsSync(timingsPath)) {
    return undefined;
  }
  try {
    const parsed = readJSON(timingsPath) as Record<string, unknown>;
    if (timingsBucket) {
      return parsed[timingsBucket] as Record<string, number> | undefined;
    }
    return parsed as Record<string, number>;
  } catch (error) {
    console.warn(
      `Failed to read ${timingsPath}, falling back to round-robin sharding:`,
      error,
    );
    return undefined;
  }
}

async function main(): Promise<void> {
  const specs = globSync(specPattern).sort((a, b) => {
    return a.localeCompare(b);
  });
  if (specs.length === 0) {
    throw new Error(`No test files matched pattern "${specPattern}".`);
  }

  let selectedSpecs = specs;
  if (shard) {
    const [shardId, shards] = shard.split('-').map(part => {
      return Number(part);
    }) as [number, number];
    const resolvedBaseDir = baseDir
      ? path.resolve(baseDir)
      : path.resolve(process.cwd());
    selectedSpecs = selectShardSpecs(
      specs,
      shardId,
      shards,
      loadWeights(),
      resolvedBaseDir,
    );
    if (selectedSpecs.length === 0) {
      throw new Error(`Shard ${shard} did not result in any test files.`);
    }
    console.log(
      `Running shard ${shardId}-${shards}. Picked ${selectedSpecs.length} files out of ${specs.length}.`,
    );
  }

  const mochaBinary = fileURLToPath(import.meta.resolve('mocha/bin/mocha.js'));
  const mochaCommand = [
    mochaBinary,
    ...mochaArgs.map(String),
    ...selectedSpecs,
  ];

  const handle = spawn(process.execPath, mochaCommand, {
    cwd: process.cwd(),
    stdio: 'inherit',
    windowsHide: true,
  });

  const {exitCode, exitSignal} = await new Promise<{
    exitCode: number | null;
    exitSignal: NodeJS.Signals | null;
  }>((resolve, reject) => {
    handle.on('error', reject);
    handle.on('exit', (code, signal) => {
      resolve({exitCode: code, exitSignal: signal});
    });
  });

  if (exitSignal) {
    process.kill(process.pid, exitSignal);
  }
  process.exit(exitCode ?? 1);
}

await main();
