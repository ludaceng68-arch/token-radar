// Token Radar (radar-2) for make.fun's token-radar-01 bounty.
//
// The program reads the sealed snapshot from /input/snapshot.json (or --input
// <file|dir>), scores every pre-token protocol with the model in lib/model.ts,
// writes the ranked board to /output/board.json, writes the dashboard's data
// beside it as data.js, copies this repository's dashboard/ and screenshots/
// to /output, and writes /output/dossier.json with the vendored make.fun
// library. Node 22, standard library only, no network, no install.
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
//
// The entry point is deliberately only orchestration and gate-keeping: all
// scoring lives in lib/model.ts, and the dossier format lives in
// vendor/makefun-board.ts. What this file owns is the contract with the
// scorer — where inputs come from, which files land in /output, the caps on
// those files, and a read-back check that what was written is what the model
// produced. Every refusal names the offending file and the limit it broke,
// because the scorer's own caps refuse the whole entry without saying which
// file was at fault.

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

/** This repository's root, so dashboard/ and screenshots/ resolve beside main.ts. */
const here = fileURLToPath(new URL('.', import.meta.url));

/** The scorer's own caps: the text cap shapes the bytes, the rest refuse. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DASHBOARD_CAPS = { max_files: 400, max_bytes: 4_194_304 };
const MIN_SCREENSHOTS = 3;
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/**
 * Refuse the run with a named reason and a stable exit code. Exit 2 is
 * reserved for "the sealed input is not where it should be" (an operator or
 * mounting problem); exit 1 is "the entry itself broke a rule".
 */
function fail(message: string, code = 1): never {
  process.stderr.write(`token radar: ${message}\n`);
  process.exit(code);
}

/**
 * Read `--name <value>` or `--name=<value>` out of the arguments, falling
 * back when neither form is present. The space-separated form wins when both
 * appear, matching how the grader and the README invoke the program.
 */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

/**
 * Resolve the snapshot path: --input may name the snapshot file itself or the
 * directory holding it, and defaults to the sealed /input mount.
 */
function resolveInputFile(): string {
  const inputArg = arg('input', '/input');
  const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
  if (!existsSync(inputFile)) {
    fail(
      `no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input`,
      2,
    );
  }
  return inputFile;
}

/**
 * Resolve the output directory: --output wins, then MAKEFUN_OUTPUT_DIR, then
 * the scorer's /output. An empty or whitespace-only MAKEFUN_OUTPUT_DIR means
 * "not set", not the current directory: fall back to /output rather than
 * scattering the board wherever the process happens to stand.
 */
function resolveOutputDir(): string {
  const envOut = process.env.MAKEFUN_OUTPUT_DIR?.trim();
  return arg('output', envOut === undefined || envOut === '' ? '/output' : envOut);
}

/** One copied file: its name and the byte count measured while copying it. */
interface CopiedFile {
  name: string;
  bytes: number;
}

/**
 * Copy one directory's regular files into `to`, skipping names that start
 * with a dot, and return the copied files in sorted order so every later
 * message and check is deterministic regardless of filesystem order. Each
 * file is stat'ed exactly once, here, and its size travels with the result:
 * the cap checks below then need no second round of filesystem calls. A
 * missing source directory copies nothing; the caller's own count checks
 * decide whether that is fatal.
 */
function copyFiles(from: string, to: string): CopiedFile[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: CopiedFile[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    const stat = statSync(path);
    if (!stat.isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push({ name, bytes: stat.size });
  }
  return copied;
}

/**
 * Enforce the dashboard caps on the copied files: the scorer refuses an
 * over-cap dashboard wholesale, so refuse it here with the count and total
 * size that broke the cap. The sizes come from the copy pass, so this check
 * costs no extra I/O.
 */
function checkDashboard(files: CopiedFile[]): void {
  if (files.length > DASHBOARD_CAPS.max_files) {
    fail(`dashboard/ holds ${files.length} files, over the ${DASHBOARD_CAPS.max_files}-file cap`);
  }
  const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0);
  if (totalBytes > DASHBOARD_CAPS.max_bytes) {
    fail(`dashboard/ totals ${totalBytes} bytes, over the ${DASHBOARD_CAPS.max_bytes}-byte cap`);
  }
  for (const file of files) {
    if (file.bytes === 0) {
      fail(`dashboard/${file.name} is empty`);
    }
  }
}

/**
 * Enforce the screenshot contract on the copied images: at least the board,
 * a detail view and a filtered view; at most the scorer's cap; names the
 * scorer accepts; and each file within the per-image byte cap, refused here
 * with its name and size instead of by the scorer without either.
 */
function checkScreenshots(shots: CopiedFile[]): void {
  if (shots.length < MIN_SCREENSHOTS) {
    fail(
      `screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view`,
    );
  }
  if (shots.length > SCREENSHOT_CAPS.max) {
    fail(`screenshots/ holds ${shots.length} images, over the ${SCREENSHOT_CAPS.max}-image cap`);
  }
  for (const shot of shots) {
    if (!IMAGE_NAME.test(shot.name)) {
      fail(`screenshots/${shot.name}: a name is letters, digits and . _ -, 1 to 128 characters`);
    }
    if (shot.bytes > SCREENSHOT_CAPS.max_bytes) {
      fail(
        `screenshots/${shot.name} is ${shot.bytes} bytes, over the ${SCREENSHOT_CAPS.max_bytes}-byte cap`,
      );
    }
    if (shot.bytes === 0) {
      fail(`screenshots/${shot.name} is empty`);
    }
  }
}

/**
 * Read the written board back before claiming success: a short write or a
 * truncated file must fail loudly here, not surface as a silently smaller
 * board. The row count and the first and last ranks must match the model.
 */
function checkWrittenBoard(out: string, expectedRows: number): void {
  const written = JSON.parse(readFileSync(join(out, 'board.json'), 'utf8')) as {
    rows?: Array<{ rank?: unknown }>;
  };
  if (!Array.isArray(written.rows) || written.rows.length !== expectedRows) {
    fail(
      `board.json read back ${Array.isArray(written.rows) ? written.rows.length : 'no'} rows, wrote ${expectedRows}`,
    );
  }
  if (expectedRows > 0) {
    const first = written.rows[0]?.rank;
    const last = written.rows[written.rows.length - 1]?.rank;
    if (first !== 1 || last !== expectedRows) {
      fail(`board.json ranks run ${String(first)}..${String(last)}, wrote 1..${expectedRows}`);
    }
  }
}

/**
 * The dossier is the scorer's index of /output; an absent, empty or
 * unparseable dossier fails the entry even when every other file is right,
 * so confirm it landed as real JSON before reporting success.
 */
function checkWrittenDossier(out: string): void {
  const path = join(out, 'dossier.json');
  if (!existsSync(path) || statSync(path).size === 0) {
    fail('dossier.json is missing or empty after writing');
  }
  try {
    JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    fail('dossier.json does not parse as JSON after writing');
  }
}

/**
 * data.js carries the dashboard's copy of the radar; an empty script would
 * leave the dashboard blank while board.json still looked correct, so it is
 * checked on its own rather than inferred from the board.
 */
function checkWrittenDataScript(out: string): void {
  const path = join(out, 'data.js');
  if (!existsSync(path) || statSync(path).size === 0) {
    fail('data.js is missing or empty after writing');
  }
}

function main(): void {
  const inputFile = resolveInputFile();
  const out = resolveOutputDir();

  const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
  const { board, radar } = buildRadar(snapshot);
  const issue = boardIssue(board, snapshot);
  if (issue !== null) {
    fail(`the model wrote a board the gate refuses: ${issue}`);
  }

  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
  writeFileSync(join(out, 'data.js'), dataScript(radar));

  const dashboardFiles = copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
  const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
  checkDashboard(dashboardFiles);
  checkScreenshots(shots);

  // The dossier is written last: the scorer rebuilds it from this /output
  // and compares bytes, so every other output file must already be final.
  writeFileSync(
    join(out, 'dossier.json'),
    buildDossier(out, {
      text_max_bytes: TEXT_MAX_BYTES,
      screenshots: SCREENSHOT_CAPS,
      dashboard: DASHBOARD_CAPS,
    }),
  );

  checkWrittenBoard(out, board.length);
  checkWrittenDataScript(out);
  checkWrittenDossier(out);

  process.stdout.write(
    `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${radar.early_size} early, ${radar.live_size} live set aside)\n` +
      `token radar: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')} (${dashboardFiles.length} files), ${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')}\n`,
  );
}

main();
