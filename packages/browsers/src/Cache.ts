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
    // Fail at install time rather than persisting a path that
    // computeExecutablePath would later reject (or, previously, follow
    // outside the installation directory).
    resolveStoredExecutablePath(
      this.installationDir(browser, platform, buildId),
      executablePath,
    );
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
    // Only touch the file if something was actually removed so that we do not
    // create a .metadata for a browser that never had one.
    if (changed) {
      this.writeMetadata(browser, metadata);
    }
    fs.rmSync(installationDir, {
      force: true,
      recursive: true,
      maxRetries: 10,
      retryDelay: 500,
    });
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
    if (storedExecutablePath !== null) {
      // The metadata contains a relative path from the installation dir.
      // It comes from a provider / the on-disk .metadata file, so do not
      // follow it outside the installation directory: browserRoot() and
      // installationDir() already reject traversal in their components,
      // and the stored executable path must not bypass that containment.
      return resolveStoredExecutablePath(installationDir, storedExecutablePath);
    }

    return path.join(
      installationDir,
      executablePathByBrowser[options.browser](platform, buildId),
    );
  }
}

/**
 * Resolves a stored (provider-supplied / .metadata) executable path against
 * its installation directory, rejecting anything that is not a non-empty
 * relative path contained in that directory.
 */
function resolveStoredExecutablePath(
  installationDir: string,
  storedExecutablePath: string,
): string {
  const resolved =
    typeof storedExecutablePath === 'string' && storedExecutablePath
      ? path.resolve(installationDir, storedExecutablePath)
      : '';
  const relative = resolved
    ? path.relative(path.resolve(installationDir), resolved)
    : '';
  if (
    !resolved ||
    path.isAbsolute(storedExecutablePath) ||
    // A Windows absolute path is not absolute on POSIX (and vice versa the
    // metadata may have been written on another platform); reject both.
    path.win32.isAbsolute(storedExecutablePath) ||
    !relative ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(
      `Invalid executablePath: ${storedExecutablePath}. ` +
        `Expected a relative path inside ${installationDir}.`,
    );
  }
  // Join onto the (possibly relative) installationDir rather than
  // returning the resolved absolute path, so a relative Cache root
  // stays relative, consistent with installationDir and the default
  // computeExecutablePath branch.
  return path.join(installationDir, relative);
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
