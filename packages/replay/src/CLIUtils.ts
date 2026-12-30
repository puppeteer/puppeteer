/**
 * @license
 * Copyright 2022 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {readFileSync, readdirSync, lstatSync} from 'node:fs';
import {join, isAbsolute, extname, relative} from 'node:path';
import {cwd} from 'node:process';
import {pathToFileURL} from 'node:url';
import {styleText} from 'node:util';

import type {Browser} from 'puppeteer';

import {PuppeteerRunnerOwningBrowserExtension} from './main.js';
import {parse, createRunner} from './main.js';

export class StatusReport extends Array<string[]> {
  override toString(): string {
    const headers = ['Title', 'Status', 'File', 'Duration'];
    const allRows = [headers, ...this];

    const colWidths = headers.map((_, colIndex) => {
      return Math.max(
        ...allRows.map(row => {
          return (row[colIndex] || '').length;
        }),
      );
    });

    return allRows
      .map((row, rowIndex) => {
        const paddedRow = row
          .map((cell, colIndex) => {
            const cellStr = cell || '';
            let formattedCell = cellStr;

            if (rowIndex > 0 && colIndex === 1) {
              formattedCell =
                cellStr === ' Success '
                  ? styleText(['white', 'bgGreen'], cellStr)
                  : styleText(['white', 'bgRed'], cellStr);
            }

            const padding = ' '.repeat(
              Math.max(0, colWidths[colIndex]! - cellStr.length),
            );
            return formattedCell + padding;
          })
          .join('  ');

        if (rowIndex === 0) {
          const separator = colWidths
            .map(w => {
              return '═'.repeat(w);
            })
            .join('══');
          return `${paddedRow}\n${separator}`;
        }
        return paddedRow;
      })
      .join('\n');
  }
}

export function getJSONFilesFromFolder(path: string): string[] {
  return readdirSync(path)
    .filter(file => {
      return extname(file) === '.json';
    })
    .map(file => {
      return join(path, file);
    });
}

export function getRecordingPaths(paths: string[], log = true): string[] {
  const recordingPaths: string[] = [];

  for (const path of paths) {
    let isDirectory;
    try {
      isDirectory = lstatSync(path).isDirectory();
    } catch (err) {
      if (log) {
        console.error(`Couldn't find file/folder: ${path}`, err);
      }

      continue;
    }

    if (isDirectory) {
      const filesInFolder = getJSONFilesFromFolder(path);

      if (!filesInFolder.length && log) {
        console.error(`There is no recordings in: ${path}`);
      }

      recordingPaths.push(...filesInFolder);
    } else {
      recordingPaths.push(path);
    }
  }

  return recordingPaths;
}

export function getHeadlessEnvVar(headless?: string): boolean | 'shell' {
  if (!headless) {
    return true;
  }
  switch (headless.toLowerCase()) {
    case '1':
    case 'true':
      return true;
    case 'shell':
      return 'shell';
    case '0':
    case 'false':
      return false;
    default:
      throw new Error('PUPPETEER_HEADLESS: unrecognized value');
  }
}

interface Result {
  startedAt: Date;
  file: string;
  finishedAt: Date;
  success: boolean;
  title: string;
}

export function createStatusReport(results: Result[]): StatusReport {
  const table = new StatusReport();

  for (const result of results) {
    const row: string[] = [];

    const duration =
      result.finishedAt.getTime() - result.startedAt.getTime() || 0;
    const status = result.success ? ' Success ' : ' Failure ';

    row.push(result.title);
    row.push(status);
    row.push(relative(process.cwd(), result.file));
    row.push(`${duration}ms`);

    table.push(row);
  }

  return table;
}

export async function importExtensionFromPath(path: string): Promise<any> {
  const module = await import(
    pathToFileURL(isAbsolute(path) ? path : join(cwd(), path)).toString()
  );
  return module.default;
}

export async function runFiles(
  files: string[],
  opts: {log: boolean; headless: boolean | 'shell'; extension?: string} = {
    log: true,
    headless: true,
  },
): Promise<void> {
  let Extension = PuppeteerRunnerOwningBrowserExtension;
  let browser: Browser | undefined;

  if (opts.extension) {
    Extension = await importExtensionFromPath(opts.extension);
  }

  const results: Result[] = [];
  for (const file of files) {
    const result: Result = {
      title: '',
      startedAt: new Date(),
      finishedAt: new Date(),
      file,
      success: true,
    };

    if (opts.log) {
      console.log(`Running ${file}...`);
    }
    try {
      const content = readFileSync(file, 'utf-8');
      const object = JSON.parse(content);
      const recording = parse(object);
      result.title = recording.title;

      const {default: puppeteer} = await import('puppeteer');
      browser = await puppeteer.launch({
        headless: opts.headless,
      });
      const page = await browser.newPage();
      const extension = new Extension(browser, page);
      const runner = await createRunner(recording, extension);
      await runner.run();
      if (opts.log) {
        console.log(`Finished running ${file}`);
      }
    } catch (err) {
      if (opts.log) {
        console.error(`Error running ${file}`, err);
      }
      result.success = false;
    } finally {
      result.finishedAt = new Date();
      results.push(result);

      await browser?.close();
    }
  }

  if (opts.log) {
    const statusReport = createStatusReport(results);
    console.log(statusReport.toString());
  }

  if (
    results.every(result => {
      return result.success;
    })
  ) {
    return;
  }

  throw new Error('Some recordings have failed to run.');
}
