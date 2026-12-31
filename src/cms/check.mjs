/**
 * src/cms/check.mjs
 *
 * Run the CMS's checks and say which ones failed.
 *
 *   npm run cms:check            the offline suites, about ten seconds
 *   npm run cms:check:browser    the ones that open a browser, a few minutes
 *   npm run cms:check:e2e        the two that write to GitHub on a throwaway branch
 *   node src/cms/check.mjs all   everything except e2e
 *
 *   node src/cms/check.mjs browser "preview,site shell"
 *                                only the named suites of a group: a suite's
 *                                name as the table prints it, or any part of
 *                                its file's path ("records/harness")
 *
 * Run the suites a change can reach, not the whole browser group: the map
 * from what you touched to what to run is section 9 of cms/AGENTS.md. The
 * whole group is seventeen minutes, and most of it drives editor surfaces a
 * change to a page's CSS cannot touch.
 *
 * WHY A RUNNER AND NOT `a && b && c`. A chain stops at the first failure, so
 * one broken suite hides every suite after it, and you fix things one slow
 * round trip at a time. This runs all of them and prints a table. Exit code
 * is the number of suites that failed, capped at 1, so CI reads it normally.
 *
 * Each suite already prints its own detail. This only prints the detail of
 * the ones that failed, at the end, so a passing run is six lines.
 *
 * The suites are listed here and nowhere else; `cms/README.md` describes what
 * each one is for.
 */

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../../', import.meta.url));

/** Nothing here opens a browser or touches the network. */
const OFFLINE = [
  ['fixtures', 'src/cms/fixtures/verify.ts'],
  ['render', 'src/cms/render/selftest.ts'],
  ['state', 'src/cms/app/state/verify-state.ts'],
  ['site state', 'src/cms/app/state/verify-site-state.ts'],
  ['crash copy', 'src/cms/app/state/verify-local-draft.ts'],
  ['rename redirects', 'src/cms/server/verify-moves.ts'],
  ['prose', 'src/cms/app/prose/verify.ts'],
  ['canvas geometry', 'src/cms/app/canvas/verify-geometry.ts'],
  ['records', 'src/cms/app/records/verify.ts'],
  ['assets', 'src/cms/assets/verify.ts'],
  ['preview', 'src/cms/preview/selftest.ts'],
  ['pre-publish checklist', 'src/cms/verify-preflight.ts'],
  ['hidden pages', 'src/cms/verify-hidden.ts'],
  ['css strings', 'src/cms/styles/verify-css-strings.ts'],
  ['theme tokens', 'src/cms/styles/verify-tokens.ts'],
  ['body size', 'src/cms/styles/verify-type-scale.ts'],
  ['server', 'src/cms/server/verify.ts', ['--offline']],
  ['admin gate', 'src/admin/verify.ts'],
  ['whoop connection', 'src/admin/whoop/verify.ts'],
];

/**
 * These open headless Chrome. `render/verify-sections.ts` also fetches
 * jinhyuk.org, because comparing against the live page is the whole point
 * of it.
 */
const BROWSER = [
  ['prose component', 'src/cms/app/prose/harness/run.mjs'],
  ['block-boundary keys', 'src/cms/app/prose/harness/keys.mjs'],
  ['editor shell', 'src/cms/app/shell/harness/drive.mjs'],
  ['site shell', 'src/cms/app/shell/site-harness/drive.mjs'],
  ['editor vs page type', 'src/cms/app/shell/verify-typography.mjs'],
  ['space above a block', 'src/cms/styles/verify-spacing.mjs'],
  ['body size measured', 'src/cms/styles/verify-type-scale-browser.mjs'],
  ['record editors', 'src/cms/app/records/harness/drive.mjs'],
  ['nav and footer', 'src/cms/app/chrome/harness/run.mjs'],
  ['the guide', 'src/cms/app/guide/harness/run.mjs'],
  ['the library', 'src/cms/app/library/harness/run.mjs'],
  ['canvas in a browser', 'src/cms/app/canvas/harness/verify-browser.mjs'],
  ['preview', 'src/cms/preview/verify.ts'],
  ['render layout', 'src/cms/render/verify.ts'],
  ['render vs the live site', 'src/cms/render/verify-sections.ts'],
  // ASCII on purpose: padEnd counts a Hangul syllable as one column and the
  // terminal draws it as two, which knocks the table out of line.
  ['the wongoji note', 'src/cms/render/verify-home-note.mjs'],
  ['integration', 'src/cms/app/integration/verify.ts'],
  // Opens no browser. It is here because it runs two whole builds.
  ['admin in the real build', 'src/admin/verify-build.mjs'],
];

/**
 * These create a branch on GitHub, drive a real dev server against it, and
 * delete the branch in a `finally`. They never write to main. Separate
 * because they need a token and take a few minutes each.
 */
const E2E = [
  ['one page, end to end', 'src/cms/app/integration/e2e.mjs'],
  ['the whole site, end to end', 'src/cms/app/integration/site-e2e.mjs'],
];

const GROUPS = { offline: OFFLINE, browser: BROWSER, e2e: E2E };

const asked = process.argv[2] ?? 'offline';
const group =
  asked === 'all' ? [...OFFLINE, ...BROWSER] : GROUPS[asked] ?? null;

if (group === null) {
  console.error(`Unknown group "${asked}". One of: offline, browser, e2e, all.`);
  process.exit(2);
}

/*
 * The optional list of suites to run. A name that matches nothing is an
 * error, not a skip: a typo that silently ran no suites would print
 * "All 0 passed", which reads exactly like a passing run.
 */
const only = (process.argv[3] ?? '')
  .split(',')
  .map((name) => name.trim().toLowerCase())
  .filter((name) => name !== '');
const matches = (name, [label, file]) => label.toLowerCase() === name || file.toLowerCase().includes(name);
const unmatched = only.filter((name) => !group.some((suite) => matches(name, suite)));
if (unmatched.length > 0) {
  console.error(
    `No ${asked} suite is called ${unmatched.map((name) => `"${name}"`).join(', ')}. ` +
      `The ${asked} suites are: ${group.map(([label]) => label).join(', ')}.`,
  );
  process.exit(2);
}
const suites = only.length === 0 ? group : group.filter((suite) => only.some((name) => matches(name, suite)));

function run(file, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file, ...args], {
      cwd: REPO,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    child.on('close', (code) => resolve({ code: code ?? 1, output }));
  });
}

console.log(`${suites.length} ${asked === 'all' ? '' : `${asked} `}suites\n`);

const failed = [];
const started = Date.now();

for (const [label, file, args = []] of suites) {
  process.stdout.write(`  ${label.padEnd(28)}`);
  const began = Date.now();
  const result = await run(file, args);
  const took = `${((Date.now() - began) / 1000).toFixed(1)}s`;
  if (result.code === 0) {
    console.log(`pass  ${took.padStart(7)}`);
  } else {
    console.log(`FAIL  ${took.padStart(7)}`);
    failed.push([label, file, result.output]);
  }
}

const elapsed = `${((Date.now() - started) / 1000).toFixed(1)}s`;

if (failed.length === 0) {
  console.log(`\nAll ${suites.length} passed in ${elapsed}.`);
  process.exit(0);
}

for (const [label, file, output] of failed) {
  console.log(`\n${'='.repeat(70)}\n${label}  (node ${file})\n${'='.repeat(70)}`);
  const lines = output.split('\n');
  /*
   * The failing lines FIRST, then the tail.
   *
   * The tail alone was not enough. `preview/verify.ts` fails intermittently
   * in a full-group run and passes every time on its own, and three group
   * runs in a row reported only "420/424" with forty lines of `ok` above it,
   * because its failures were four hundred lines earlier. A runner that
   * cannot say WHAT failed turns an intermittent failure into a mystery.
   */
  const named = lines.filter((line) => /\bFAIL\b/.test(line) && !/^FAIL\s+\d/.test(line.trim()));
  if (named.length > 0) {
    console.log(named.slice(0, 30).join('\n').trimEnd());
    if (named.length > 30) console.log(`  … and ${named.length - 30} more`);
    console.log('');
  }
  console.log(lines.slice(-12).join('\n').trimEnd());
}

console.log(`\n${failed.length} of ${suites.length} failed in ${elapsed}.`);
process.exit(1);
