/**
 * @license
 * Copyright 2026 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {parseArgs} from 'node:util';

const DEFAULT_REPO = 'puppeteer/puppeteer';
const OUTPUT_PATH = path.resolve(
  import.meta.dirname,
  '..',
  'test',
  'TestTimings.json',
);

const ARTIFACT_PATTERN =
  /^test-results-(ubuntu-latest|macos-15|windows-latest)-(.+)-(\d+)-(\d+)$/;

function normalizeTestFile(file) {
  const normalized = file.replace(/\\/g, '/');
  const marker = 'test/build/';
  const index = normalized.indexOf(marker);
  return index >= 0 ? normalized.slice(index + marker.length) : normalized;
}

function getBucketForSuite(suite) {
  if (suite.startsWith('firefox')) {
    return 'firefox';
  }
  if (suite.includes('bidi')) {
    return 'chrome-bidi';
  }
  return 'chrome-cdp';
}

function findLatestMainCiRunId(repo) {
  const stdout = execFileSync(
    'gh',
    [
      'run',
      'list',
      '--repo',
      repo,
      '--branch',
      'main',
      '--workflow',
      'CI',
      '--status',
      'success',
      '--limit',
      '1',
      '--json',
      'databaseId',
      '--jq',
      '.[0].databaseId',
    ],
    {encoding: 'utf8'},
  ).trim();
  if (!stdout) {
    throw new Error(`No successful CI run found on main in ${repo}.`);
  }
  return stdout;
}

function downloadArtifacts(repo, runId) {
  const tmpDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'puppeteer-test-timings-'),
  );
  execFileSync('gh', ['run', 'download', runId, '--repo', repo, '-D', tmpDir], {
    stdio: 'inherit',
  });
  return tmpDir;
}

function computeTimings(artifactsDir) {
  const groups = new Map();
  for (const entry of fs.readdirSync(artifactsDir).sort()) {
    const match = entry.match(ARTIFACT_PATTERN);
    if (!match) {
      continue;
    }
    const [, runnerOs, suite] = match;
    const groupKey = `${suite} on ${runnerOs}`;
    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        bucket: getBucketForSuite(suite),
        byFile: new Map(),
      });
    }
    const group = groups.get(groupKey);
    const artifactPath = path.join(artifactsDir, entry);
    const jsonFile = fs.readdirSync(artifactPath).find(file => {
      return file.endsWith('.json');
    });
    if (!jsonFile) {
      continue;
    }
    const data = JSON.parse(
      fs.readFileSync(path.join(artifactPath, jsonFile), 'utf8'),
    );
    for (const test of data.tests ?? []) {
      if (!test.file) {
        continue;
      }
      const fileKey = normalizeTestFile(test.file);
      group.byFile.set(
        fileKey,
        (group.byFile.get(fileKey) ?? 0) + (test.duration ?? 0),
      );
    }
  }

  const buckets = ['chrome-cdp', 'chrome-bidi', 'firefox'];
  const result = {};
  for (const bucket of buckets) {
    const subset = [...groups.values()].filter(group => {
      return group.bucket === bucket;
    });
    const totals = new Map();
    const counts = new Map();
    for (const group of subset) {
      const suiteTotal = [...group.byFile.values()].reduce((sum, duration) => {
        return sum + duration;
      }, 0);
      if (suiteTotal <= 0) {
        continue;
      }
      for (const [fileKey, duration] of group.byFile) {
        totals.set(fileKey, (totals.get(fileKey) ?? 0) + duration / suiteTotal);
        counts.set(fileKey, (counts.get(fileKey) ?? 0) + 1);
      }
    }
    const weights = {};
    for (const fileKey of [...totals.keys()].sort((a, b) => {
      return a.localeCompare(b);
    })) {
      const averageShare = totals.get(fileKey) / counts.get(fileKey);
      weights[fileKey] = Math.max(1, Math.round(averageShare * 10000));
    }
    result[bucket] = weights;
  }

  return result;
}

function main() {
  const {values} = parseArgs({
    options: {
      'run-id': {type: 'string'},
      dir: {type: 'string'},
      repo: {type: 'string', default: DEFAULT_REPO},
      output: {type: 'string', default: OUTPUT_PATH},
    },
  });

  let artifactsDir = values.dir;
  let tempDir;
  try {
    if (!artifactsDir) {
      const runId = values['run-id'] ?? findLatestMainCiRunId(values.repo);
      console.log(
        `Downloading CI artifacts for run ${runId} from ${values.repo}...`,
      );
      tempDir = downloadArtifacts(values.repo, runId);
      artifactsDir = tempDir;
    }

    const timings = computeTimings(artifactsDir);
    fs.writeFileSync(
      values.output,
      `${JSON.stringify(timings, null, 2)}\n`,
      'utf8',
    );
    console.log(
      `Updated ${values.output} (` +
        Object.entries(timings)
          .map(([bucket, weights]) => {
            return `${bucket}: ${Object.keys(weights).length} files`;
          })
          .join(', ') +
        ').',
    );
  } finally {
    if (tempDir) {
      fs.rmSync(tempDir, {recursive: true, force: true});
    }
  }
}

main();
