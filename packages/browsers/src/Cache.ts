/**
 * @license
 * Copyright 2023 Google Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  Browser,
  BrowserPlatform,
  executablePathByBrowser,
  getVersionComparator,
} from './browser-data/browser-data.js';
import {parseBuildId as parseFirefoxBuildId} from './browser-data/firefox.js';
import {DEBUG_PREFIXES, type Logger} from './debug.js';
import {detectBrowserPlatform} from './detectPlatform.js';

/**
 * @public
 */
export class InstalledBrowser {
  browser: Browser;
  buildId: string;
  platform: BrowserPlatform;
  readonly executablePath: string;

  #cache: Cache;

  /**
   * @internal
   */
  constructor(
    cache: Cache,
    browser: Browser,
    buildId: string,
    platform: BrowserPlatform,
  ) {
    this.#cache = cache;
    this.browser = browser;
    this.buildId = buildId;
    this.platform = platform;
    this.executablePath = cache.computeExecutablePath({
      browser,
      buildId,
      platform,
    });
  }

  /**
   * Path to the root of the installation folder. Use
   * {@link computeExecutablePath} to get the path to the executable binary.
   */
  get path(): string {
    return this.#cache.installationDir(
      this.browser,
      this.platform,
      this.buildId,
    );
  }

  readMetadata(): Metadata {
    return this.#cache.readMetadata(this.browser);
  }

  writeMetadata(metadata: Metadata): void {
    this.#cache.writeMetadata(this.browser, metadata);
  }
}

/**
 * @internal
 */
export interface ComputeExecutablePathOptions {
  /**
   * Determines which platform the browser will be suited for.
   *
   * @defaultValue **Auto-detected.**
   */
  platform?: BrowserPlatform;
  /**
   * Determines which browser to launch.
   */
  browser: Browser;
  /**
   * Determines which buildId to download. BuildId should uniquely identify
   * binaries and they are used for caching.
   */
  buildId: string;
}

/**
 * @public
 */
export interface Metadata {
  // Maps an alias (canary/latest/dev/etc.) to a buildId.
  aliases: Record<string, string>;
  // Maps installation key (platform-buildId) to executable path.
  executablePaths?: Record<string, string>;
}

/**
 * The cache used by Puppeteer relies on the following structure:
 *
 * - rootDir
 *   -- <browser1> | browserRoot(browser1)
 *   ---- <platform>-<buildId> | installationDir()
 *   ------ the browser-platform-buildId
 *   ------ specific structure.
 *   -- <browser2> | browserRoot(browser2)
 *   ---- <platform>-<buildId> | installationDir()
 *   ------ the browser-platform-buildId
 *   ------ specific structure.
 *   @internal
 */
export class Cache {
  #rootDir: string;
  #logger?: (message: string, ...args: unknown[]) => void;

  constructor(rootDir: string, logger?: Logger) {
    this.#rootDir = rootDir;
    this.#logger = logger?.(DEBUG_PREFIXES.cache);
  }

  /**
   * @internal
   */
  get rootDir(): string {
    return this.#rootDir;
  }

  browserRoot(browser: Browser): string {
    const browserRoot = path.join(this.#rootDir, browser);
    if (
      !browser ||
      path.dirname(path.resolve(browserRoot)) !== path.resolve(this.#rootDir) ||
      path.basename(path.resolve(browserRoot)) !== browser
    ) {
      throw new Error(`Invalid browser: ${browser}`);
    }
    return browserRoot;
  }

  metadataFile(browser: Browser): string {
    return path.join(this.browserRoot(browser), '.metadata');
  }

  readMetadata(browser: Browser): Metadata {
    const metatadaPath = this.metadataFile(browser);
    if (!fs.existsSync(metatadaPath)) {
      return {aliases: {}};
    }
    // TODO: add type-safe parsing.
    const data = JSON.parse(fs.readFileSync(metatadaPath, 'utf8'));
    if (typeof data !== 'object') {
      throw new Error('.metadata is not an object');
    }
    return data;
  }

  writeMetadata(browser: Browser, metadata: Metadata): void {
    const metatadaPath = this.metadataFile(browser);
    fs.mkdirSync(path.dirname(metatadaPath), {recursive: true});
    fs.writeFileSync(metatadaPath, JSON.stringify(metadata, null, 2));
  }

  readExecutablePath(
    browser: Browser,
    platform: BrowserPlatform,
    buildId: string,
  ): string | null {
    const metadata = this.readMetadata(browser);
    const key = `${platform}-${buildId}`;
    return metadata.executablePaths?.[key] ?? null;
  }

  writeExecutablePath(
    browser: Browser,
    platform: BrowserPlatform,
    buildId: string,
    executablePath: string,
  ): void {
    const metadata = this.readMetadata(browser);
    if (!metadata.executablePaths) {
      metadata.executablePaths = {};
    }
    const key = `${platform}-${buildId}`;
    metadata.executablePaths[key] = executablePath;
    this.writeMetadata(browser, metadata);
  }

  resolveAlias(browser: Browser, alias: string): string | undefined {
    const metadata = this.readMetadata(browser);
    if (alias === 'latest') {
      return Object.values(metadata.aliases || {})
        .sort(getVersionComparator(browser))
        .at(-1);
    }
    return metadata.aliases[alias];
  }

  installationDir(
    browser: Browser,
    platform: BrowserPlatform,
    buildId: string,
  ): string {
    const browserRoot = this.browserRoot(browser);
    const folderName = `${platform}-${buildId}`;
    const installationDir = path.join(browserRoot, folderName);
    if (
      !buildId ||
      !platform ||
      path.dirname(path.resolve(installationDir)) !==
        path.resolve(browserRoot) ||
      path.basename(path.resolve(installationDir)) !== folderName
    ) {
      throw new Error(`Invalid buildId: ${buildId}`);
    }
    return installationDir;
  }

  clear(): void {
    fs.rmSync(this.#rootDir, {
      force: true,
      recursive: true,
      maxRetries: 10,
      retryDelay: 500,
    });
  }

  /**
   * Removes all but the `keep` newest installations of each browser and
   * platform, and of each channel for Firefox. Chrome buildIds do not record
   * a channel. A failed removal does not stop the others.
   *
   * @internal
   */
  clearOld(keep: number): {
    removed: InstalledBrowser[];
    failed: Array<{installed: InstalledBrowser; error: unknown}>;
  } {
    if (!Number.isInteger(keep) || keep < 0) {
      throw new Error(`keep must be a non-negative integer, got ${keep}`);
    }
    const groups = new Map<string, InstalledBrowser[]>();
    for (const installed of this.getInstalledBrowsers()) {
      // Never remove a buildId the comparator cannot order.
      try {
        const compare = getVersionComparator(installed.browser);
        if (compare(installed.buildId, installed.buildId) !== 0) {
          continue;
        }
      } catch {
        continue;
      }
      const channel =
        installed.browser === Browser.FIREFOX
          ? parseFirefoxBuildId(installed.buildId)[0]
          : '';
      const key = `${installed.browser}-${installed.platform}-${channel}`;
      groups.set(key, [...(groups.get(key) ?? []), installed]);
    }
    const removed: InstalledBrowser[] = [];
    const failed: Array<{installed: InstalledBrowser; error: unknown}> = [];
    for (const group of groups.values()) {
      group.sort((a, b) => {
        return getVersionComparator(a.browser)(a.buildId, b.buildId);
      });
      const toRemove = group.slice(0, Math.max(0, group.length - keep));
      for (const installed of toRemove) {
        try {
          const {browser, platform, buildId} = installed;
          this.uninstall(browser, platform, buildId);
          removed.push(installed);
        } catch (error) {
          failed.push({installed, error});
        }
      }
    }
    return {removed, failed};
  }

  uninstall(
    browser: Browser,
    platform: BrowserPlatform,
    buildId: string,
  ): void {
    const installationDir = this.installationDir(browser, platform, buildId);
    const metadata = this.readMetadata(browser);
    let changed = false;
    for (const alias of Object.keys(metadata.aliases)) {
      if (metadata.aliases[alias] === buildId) {
        delete metadata.aliases[alias];
        changed = true;
      }
    }
    // Clean up executable path entry
    const key = `${platform}-${buildId}`;
    if (metadata.executablePaths?.[key]) {
      delete metadata.executablePaths[key];
      changed = true;
    }
    // Remove the directory first so that a failed removal keeps its aliases.
    fs.rmSync(installationDir, {
      force: true,
      recursive: true,
      maxRetries: 10,
      retryDelay: 500,
    });
    // Only touch the file if something was actually removed so that we do not
    // create a .metadata for a browser that never had one.
    if (changed) {
      this.writeMetadata(browser, metadata);
    }
  }

  getInstalledBrowsers(): InstalledBrowser[] {
    if (!fs.existsSync(this.#rootDir)) {
      return [];
    }
    const types = fs.readdirSync(this.#rootDir);
    const browsers = types.filter((t): t is Browser => {
      return (Object.values(Browser) as string[]).includes(t);
    });
    return browsers.flatMap(browser => {
      const files = fs.readdirSync(this.browserRoot(browser), {
        withFileTypes: true,
      });
      return files
        .map(file => {
          if (file.isFile()) {
            return null;
          }
          const result = parseFolderPath(file.name);
          if (!result) {
            return null;
          }
          return new InstalledBrowser(
            this,
            browser,
            result.buildId,
            result.platform,
          );
        })
        .filter((item: InstalledBrowser | null): item is InstalledBrowser => {
          return item !== null;
        });
    });
  }

  computeExecutablePath(options: ComputeExecutablePathOptions): string {
    const platform = options.platform ?? detectBrowserPlatform();
    if (!platform) {
      throw new Error(
        `Cannot download a binary for the provided platform: ${os.platform()} (${os.arch()})`,
      );
    }
    let buildId = options.buildId;
    try {
      buildId = this.resolveAlias(options.browser, buildId) ?? buildId;
    } catch {
      this.#logger?.('could not read .metadata file for the browser');
    }
    const installationDir = this.installationDir(
      options.browser,
      platform,
      buildId,
    );

    const storedExecutablePath = this.readExecutablePath(
      options.browser,
      platform,
      buildId,
    );
    if (storedExecutablePath) {
      // The metadata contains a resolved relative path from the installation dir
      return path.join(installationDir, storedExecutablePath);
    }

    return path.join(
      installationDir,
      executablePathByBrowser[options.browser](platform, buildId),
    );
  }
}

function parseFolderPath(
  folderPath: string,
): {platform: BrowserPlatform; buildId: string} | undefined {
  const name = path.basename(folderPath);
  const platform = Object.values(BrowserPlatform).find(platform => {
    return name.startsWith(`${platform}-`);
  });
  if (!platform) {
    return;
  }
  const buildId = name.slice(platform.length + 1);
  if (!buildId) {
    return;
  }
  return {platform, buildId};
}
