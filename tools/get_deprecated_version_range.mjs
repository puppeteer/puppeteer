/**
 * @license
 * Copyright 2022 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import {execFile as execFileCallback, spawn} from 'node:child_process';
import {promisify} from 'node:util';

import semver from 'semver';

const execFile = promisify(execFileCallback);
const puppeteerCoreRevisionsPath = 'packages/puppeteer-core/src/revisions.ts';

async function git(args) {
  const {stdout} = await execFile('git', args, {
    encoding: 'utf-8',
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout.trim();
}

function parseRevisions(content) {
  const chromeMatch = /(?:['"]chrome['"]|\bchrome)\s*:\s*['"]([^'"]+)['"]/.exec(
    content,
  );
  const firefoxMatch =
    /(?:['"]firefox['"]|\bfirefox)\s*:\s*['"]([^'"]+)['"]/.exec(content);
  if (!chromeMatch?.[1] || !firefoxMatch?.[1]) {
    throw new Error('Failed to parse revisions from revisions.ts');
  }
  return {
    chrome: chromeMatch[1],
    firefox: firefoxMatch[1],
  };
}

async function getReleaseTags() {
  let localTags = '';
  try {
    localTags = await git(['tag', '--list', 'puppeteer-v*']);
  } catch {
    // Gracefully ignore local tag listing error.
  }

  let remoteTags = '';
  try {
    remoteTags = await git([
      'ls-remote',
      '--tags',
      '--refs',
      'origin',
      'refs/tags/puppeteer-v*',
    ]);
  } catch {
    // Gracefully ignore remote error (e.g. offline, remote unreachable).
  }

  if (!localTags.trim() && !remoteTags.trim()) {
    throw new Error('Unable to list local or remote Puppeteer release tags.');
  }

  const rawTags = [...localTags.split('\n'), ...remoteTags.split('\n')]
    .map(line => {
      return line.trim();
    })
    .filter(Boolean)
    .map(line => {
      return line.split(/\s+/).at(-1);
    })
    .map(ref => {
      return ref.replace(/^refs\/tags\//, '');
    })
    .filter(tag => {
      return tag.startsWith('puppeteer-v');
    })
    .map(tag => {
      return tag.slice('puppeteer-v'.length);
    })
    .filter(version => {
      return /^\d+\.\d+\.\d+$/.test(version) && semver.valid(version) !== null;
    });

  return Array.from(new Set(rawTags)).sort(semver.rcompare);
}

async function ensureRefs(refs) {
  const missingRefs = [];
  for (const ref of refs) {
    if (!ref || ref.startsWith('-') || /[\r\n]/.test(ref)) {
      throw new Error(`Invalid git ref: ${ref}`);
    }
    try {
      await git(['rev-parse', '--verify', `${ref}^{commit}`]);
    } catch {
      missingRefs.push(ref);
    }
  }

  if (missingRefs.length === 0) {
    return;
  }

  const tagRefspecs = missingRefs
    .filter(tag => {
      return /^puppeteer-v\d+\.\d+\.\d+$/.test(tag);
    })
    .map(tag => {
      return `+refs/tags/${tag}:refs/tags/${tag}`;
    });

  if (tagRefspecs.length > 0) {
    try {
      await git(['fetch', '--depth=1', '--no-tags', 'origin', ...tagRefspecs]);
    } catch {
      // If fetch fails, continue to verify if refs can be resolved.
    }
  }

  for (const ref of missingRefs) {
    try {
      await git(['rev-parse', '--verify', `${ref}^{commit}`]);
    } catch {
      throw new Error(`Git ref does not exist: ${ref}`);
    }
  }
}

async function gitCatFileBatch(specs) {
  if (specs.length === 0) {
    return [];
  }

  const buffer = await new Promise((resolve, reject) => {
    const child = spawn('git', ['cat-file', '--batch']);
    const stdoutChunks = [];
    const stderrChunks = [];

    child.stdin.on('error', () => {
      // Ignore EPIPE if git exits before consuming stdin.
    });
    child.stdout.on('data', chunk => {
      stdoutChunks.push(chunk);
    });
    child.stderr.on('data', chunk => {
      stderrChunks.push(chunk);
    });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) {
        reject(
          new Error(
            `git cat-file --batch failed with code ${code}: ${Buffer.concat(stderrChunks).toString('utf-8').trim()}`,
          ),
        );
        return;
      }
      resolve(Buffer.concat(stdoutChunks));
    });

    child.stdin.end(`${specs.join('\n')}\n`);
  });

  const results = [];
  let offset = 0;
  for (const spec of specs) {
    const newlineIndex = buffer.indexOf(0x0a, offset);
    if (newlineIndex === -1) {
      throw new Error(`Unexpected EOF reading git object header for ${spec}`);
    }
    const header = buffer.subarray(offset, newlineIndex).toString('utf-8');
    if (header.endsWith(' missing')) {
      throw new Error(`Git object does not exist: ${spec}`);
    }
    const size = Number(header.split(' ')[2]);
    const contentStart = newlineIndex + 1;
    const contentEnd = contentStart + size;
    results.push(buffer.subarray(contentStart, contentEnd).toString('utf-8'));
    offset = contentEnd + 1;
  }

  return results;
}

function deduplicateBrowserVersions(versions) {
  if (versions.length <= 1) {
    return [...versions];
  }

  const ascending = [...versions].reverse();
  const retained = [];

  for (const current of ascending) {
    const last = retained.at(-1);
    if (
      !last ||
      current[1].chrome !== last[1].chrome ||
      current[1].firefox !== last[1].firefox
    ) {
      retained.push(current);
    }
  }

  return retained.reverse();
}

const tags = await getReleaseTags();
const v25Versions = tags.filter(version => {
  return semver.gte(version, '25.0.0');
});
const refs = v25Versions.map(version => {
  return `puppeteer-v${version}`;
});
await ensureRefs(refs);

const specs = refs.map(ref => {
  return `${ref}:${puppeteerCoreRevisionsPath}`;
});
const contents = await gitCatFileBatch(specs);
const versions = deduplicateBrowserVersions(
  v25Versions.map((version, index) => {
    return [`v${version}`, parseRevisions(contents[index])];
  }),
);

const latest = versions[0];
if (!latest) {
  console.error('Could not find any release versions');
  process.exit(1);
}
const latestMajor = new semver.SemVer(latest[1].chrome, true).major;
const targetMajor = latestMajor - 3;
const version = versions.find(([_puppeteerVersion, browserVersions]) => {
  return new semver.SemVer(browserVersions.chrome, true).major === targetMajor;
});
if (!version) {
  console.error('Could not find last maintained version');
  process.exit(1);
}
const puppeteerVersion = version[0];
console.log(`< ${puppeteerVersion.replace(/^v/, '')}`);
process.exit(0);
