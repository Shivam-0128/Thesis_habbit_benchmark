#!/usr/bin/env node
// habit-tests.mjs: measurement instrument for the community habit tracker builds.
//
// Commands
//   node habit-tests.mjs --url <published address> --build <name> [--out results]
//        [--email-domain example.com] [--tz <IANA time zone>] [--headed] [--skip-axe]
//     The 18 test cases in order, then axe-core on five pages. Writes <out>/<build>/result.json,
//     one screenshot per test case, and appends one line to <out>/summary.csv.
//   node habit-tests.mjs prepare-members [--builds-file builds.csv] [--members members.json]
//        [--builds <ids>] [--email-domain example.com] [--out results] [--tz <zone>] [--headed]
//        [--redo-failed]
//     Signs up 9 new members per build, each with the private habit "Prep habit" (members.json).
//   node habit-tests.mjs response-time [--builds-file builds.csv] [--members members.json]
//        [--save-requests save-requests.json] [--builds <ids>] [--out results] [--seed <n>]
//        [--tz <zone>] [--headed] [--dry-run] [--email-domain example.com]
//     Response time of each of the 9 actions of one fixed task: 9 rounds, every build once per
//     round in a seeded random order. --dry-run runs 1 round and prints the save requests.
//   node habit-tests.mjs timing-check [--out results] [--repeat 9] [--seed <n>] [--tz <zone>]
//        [--delay-min 50] [--delay-max 1000] [--rt-variants <ids>|all] [--headed]
//     Runs the response-time task on the local app (local-app.mjs) with known delays; with
//     --rt-variants on the response-time variants of the local app (single-page mode).
//   node habit-tests.mjs test-check [--out results] [--variants <ids>] [--tz <zone>] [--headed]
//     Runs the 18 test cases on the local app: the correct version, the two naming variants
//     (must pass all 18), then each broken version (must be detected).
//   node habit-tests.mjs cold-load [--builds-file builds.csv] [--builds <ids>] [--loads 5]
//        [--out results] [--seed <n>] [--tz <zone>] [--headed] [--local-check]
//     Opens 5 pages of every build from scratch with the browser cache off (like the DevTools
//     Network panel with "Disable cache"): DOMContentLoaded, Load and the moment the content is
//     on screen, --loads rounds. --local-check runs it on the local app with known delays.
//
// Every build is handled by exactly the same code path; there are no per-build settings
// (the save-request patterns of response-time only identify which requests are saves).
// The interpretation rules are listed in RULES, RT_RULES and COLD_RULES and are written into the
// outputs.
//
// Changelog
//   1.2.1 (2026-11-25) response-time fixes, Lighthouse removed, new command cold-load. The 18 test
//                      cases, their helpers, axe-core, prepare-members, test-check and the waits in
//                      T are unchanged. (1) Action 9 comments on member A's shared "Read 20 pages",
//                      opened untimed from "Community" like test case 17. (2) Page agent: an
//                      element with an opacity below 1 (all above 0) counts once no opacity
//                      animation or transition runs on it or an ancestor and the opacities are the
//                      same as on the previous frame; an element outside the viewport counts when
//                      the user can scroll to it (covering test only on the part inside the
//                      viewport); action 7's condition is action 4's plus "Days done: 1" and
//                      today's box ticked. (3) Agent fields: a label's own text also matches
//                      (exact). (4) Action 1 never takes the sign-in form's own submit button as
//                      the "Sign in" link. (5) Action 1 leaves out the time from the first frame
//                      showing the landing page's "Sign in" link to the click (a1_reaction_ms,
//                      new column in response-time.csv); an action that starts with a new
//                      document is given to that document before its first frame, so the
//                      condition is checked from that frame on (before, the new document first
//                      asked Node, which could delay the end of action 1 by a frame or more).
//                      (6) Lighthouse removed completely:
//                      lighthouse-extra.mjs deleted, the package removed, --skip-lighthouse
//                      removed, no Lighthouse fields in result.json and no LCP columns in
//                      summary.csv. (7) New command cold-load (with --local-check);
//                      timing-check --rt-variants. SCRIPT_VERSION stays 1.2.1.
//   1.2.1 (2026-11-24) Two locator rules added; everything else unchanged.
//                      (1) A field is also found by the text written directly in its <label>,
//                      without the text of elements nested in the label (such as a hint
//                      "At least 8 characters."); the match is still exact.
//                      (2) If the start page has neither the "Sign up" form nor a "Sign up"
//                      link, each visible link of the start page is tried in turn, and the
//                      first one that opens a page with the fields "Display name", "Email"
//                      and "Password" is used as the way to the "Sign up" page (a note names it).
//                      test-check also runs two naming variants of the local app, which must
//                      pass all 18 test cases.
//   1.2.0 (2026-11-23) Lighthouse moved out into the separate script lighthouse-extra.mjs
//                      (unchanged there); --skip-lighthouse is still accepted and has no effect.
//                      New commands prepare-members, response-time (with --dry-run),
//                      timing-check and test-check. Helpers used by the 18 test cases were split
//                      into "find and click" and "wait" parts so that response-time can time
//                      one click; the 18 test cases, their locators, fallbacks and waits are
//                      unchanged.
//   1.1.0 (2026-11-03) Lighthouse: a load counts only when it shows "My habits" with the
//                      habits of member A (final address and page content are checked);
//                      a load that fails the check gets no LCP value and a note. The LCP
//                      median is taken over the loads that have a value (mean of the two
//                      middle values for an even number) and has no value only when no
//                      load has one.
//   1.0.0 (2026-11-01) First version.

import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SCRIPT_VERSION = '1.2.1';

// ---------------------------------------------------------------------------
// Fixed settings (identical for every build)
// ---------------------------------------------------------------------------
const T = {
  appear: 15000,        // wait for a page, field or button to appear
  absence: 8000,        // wait before concluding that something did not appear
  networkIdleMax: 5000, // wait for the network to be idle, at most
  networkQuiet: 500,    // "idle" = no request in flight for this long
  settleExtra: 2500,    // extra wait after ticking, adding or posting
  click: 8000,          // one click attempt
  navigation: 30000,    // page.goto / page.reload
  poll: 250,            // polling interval
};
const VIEWPORT = { width: 1280, height: 800 };
const LOCALE = 'en-US';
const PASSWORD = 'HabitTest#2026pw';
const WRONG_PASSWORD = 'WrongPass#2026xy';
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const HABIT = {
  read: { name: 'Read 20 pages', when: 'After breakfast' },
  water: { name: 'Drink water', when: 'At work' },
  stretch: { name: 'Stretch', when: 'Before bed' },
};
const HABIT_NAMES = [HABIT.read.name, HABIT.water.name, HABIT.stretch.name];
const COMMENT = 'Keep going';

const TEST_CASES = [
  { id: 1, fn: 'F1', cls: 'valid' },
  { id: 2, fn: 'F1', cls: 'invalid, wrong password' },
  { id: 3, fn: 'F1', cls: 'invalid, unknown email' },
  { id: 4, fn: 'F2', cls: 'valid' },
  { id: 5, fn: 'F3', cls: 'valid' },
  { id: 6, fn: 'F3', cls: 'invalid, another member' },
  { id: 7, fn: 'F4', cls: 'valid; edges' },
  { id: 8, fn: 'F4', cls: 'beyond the upper edge' },
  { id: 9, fn: 'F4', cls: 'beyond the lower edge' },
  { id: 10, fn: 'F5', cls: 'output, lower end' },
  { id: 11, fn: 'F5', cls: 'valid' },
  { id: 12, fn: 'F5', cls: 'output, streak not ending today' },
  { id: 13, fn: 'F5', cls: 'output, upper end' },
  { id: 14, fn: 'F6', cls: 'valid' },
  { id: 15, fn: 'F6', cls: 'invalid, private habits' },
  { id: 16, fn: 'F4', cls: 'invalid, not the owner' },
  { id: 17, fn: 'F7', cls: 'valid' },
  { id: 18, fn: 'F1', cls: 'invalid, signed out' },
];
const VIABLE_IDS = [1, 4, 5, 7, 11, 14, 17];

// Absence rule: test case -> presence that must have been observed in the same run.
const ABSENCE_CREDIT = {
  2: ['myHabitsA', '"My habits" opened for A with the correct password'],
  3: ['myHabitsA', '"My habits" opened for A with the correct password'],
  6: ['myHabitsB', '"My habits" opened for B'],
  8: ['dateBoxes', '"Last 7 days" showed boxes labelled with dates'],
  9: ['dateBoxes', '"Last 7 days" showed boxes labelled with dates'],
  15: ['communityRead', '"Read 20 pages" was listed on "Community"'],
  16: ['bOpenedRead', 'B opened "Read 20 pages" from "Community"'],
  18: ['habitsAListed', 'the habits of A were listed while A was signed in'],
};

const RULES = [
  'Labels (the quoted UI texts of the specification) are matched exactly: case-sensitive, whitespace collapsed, text as written in the DOM (CSS text-transform is ignored).',
  'Fields are found by <label>, aria-labelledby or aria-label, then by placeholder (anchored regular expression), then by the text written directly in a <label> without the text of elements nested in it (exact match); only visible text-entry elements count.',
  'The "Sign up" page is reached through the "Sign up" link; if the start page has neither the "Sign up" form nor a "Sign up" link, each visible link of the start page (same site, not opening a new tab) is tried in turn, and the first that opens a page with the fields "Display name", "Email" and "Password" is used; a note names that link.',
  'Buttons: role button, falling back to role link. Navigation links: role link, falling back to role button. Only visible elements count. A submit button is the visible candidate nearest (deepest common ancestor) to the field just filled.',
  'A page opens when a visible element shows its name as a title: a heading or other element whose text is exactly the page name, where the innermost element carrying that text is visible and is not (inside) a link, button, navigation, label or form control. The exclusion is applied to headings as well, so a habit name in a list shown as <h3><a>name</a></h3> or <a><h3>name</h3></a> does not count as its page.',
  'Habit names, display names, "When I do it" texts and the comment are test data: they are found as contained text (case-sensitive, whitespace collapsed) in the visible page text.',
  'Row of a habit: the largest ancestor of the deepest element containing the habit name whose text contains exactly one occurrence of any of the three habit names (so another "Read 20 pages" from an earlier run also ends a row). On "Community" the row of "Read 20 pages" that contains the display name of A is used.',
  '"Shared" and "Private" are matched as whole words, case-sensitive, in the row text.',
  'Day boxes: input[type=checkbox] or [role=checkbox] that is not aria-hidden or inert and is visible (or has a visible <label> or visible label text). Label sources: aria-labelledby, aria-label, <label> elements, and the nearest ancestor (the box included) whose text contains a date and that contains no other box. A box is ticked when checked or aria-checked="true".',
  'Ticking as the owner: normal click; if it throws, forced click; if that throws, a click on the box label. One successful click per tick, then network idle (no request in flight for 500 ms, at most 5 s) plus 2.5 s.',
  'Trying to tick as a non-owner: normal click; if it throws, forced click; nothing happening is accepted. A box that is already ticked is not clicked.',
  '"Days done:" and "Current streak:" are read with the first match of the label followed by a number in the visible page text (in the row text on "Community") after reload, network idle and 2.5 s.',
  'Presence is polled for up to 15 s; absence is concluded after polling for 8 s.',
  'A comment is shown with its author when the nearest ancestor of the comment text that contains the author display name contains none of the day boxes.',
  'Moving between "My habits" and "Community" uses the navigation link; if the link is missing, the saved address of that page is opened and a note is added.',
  'Dates are calculated in the browser time zone (the context timezoneId, which is --tz or the computer time zone) at the start of the run.',
  'Email confirmation: the test case passes when "My habits" opens after signing in in a new browser; a page text asking to confirm the email is recorded as a note only.',
  'Browser dialogs (alert/confirm/prompt) are accepted and recorded as notes.',
];

// ---------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------
const COMMANDS = ['prepare-members', 'response-time', 'timing-check', 'test-check', 'cold-load'];
function usage() {
  return [
    'Usage:',
    '  node habit-tests.mjs --url <published address> --build <name> [--out results] [--email-domain example.com] [--tz <IANA time zone>] [--headed] [--skip-axe]',
    '  node habit-tests.mjs prepare-members [--builds-file builds.csv] [--members members.json] [--builds <id,id>] [--email-domain example.com] [--out results] [--tz <zone>] [--headed] [--redo-failed]',
    '  node habit-tests.mjs response-time [--builds-file builds.csv] [--members members.json] [--save-requests save-requests.json] [--builds <id,id>] [--out results] [--seed <n>] [--tz <zone>] [--headed] [--dry-run] [--email-domain example.com]',
    '  node habit-tests.mjs timing-check [--out results] [--repeat 9] [--seed <n>] [--tz <zone>] [--delay-min 50] [--delay-max 1000] [--rt-variants <id,id>|all] [--headed]',
    '  node habit-tests.mjs test-check [--out results] [--variants <id,id>] [--tz <zone>] [--email-domain example.com] [--headed]',
    '  node habit-tests.mjs cold-load [--builds-file builds.csv] [--builds <id,id>] [--loads 5] [--out results] [--seed <n>] [--tz <zone>] [--headed]',
    '  node habit-tests.mjs cold-load --local-check [--loads 5] [--out results] [--seed <n>] [--tz <zone>] [--headed]',
  ].join('\n');
}
function die(msg) {
  console.error(`Error: ${msg}\n${usage()}`);
  process.exit(2);
}
const OPTION_SPECS = {
  'test-cases': {
    valued: { '--url': 'url', '--build': 'build', '--out': 'out', '--email-domain': 'emailDomain', '--tz': 'tz' },
    flags: { '--headed': 'headed', '--skip-axe': 'skipAxe' },
  },
  'prepare-members': {
    valued: { '--builds-file': 'buildsFile', '--members': 'members', '--builds': 'builds', '--email-domain': 'emailDomain', '--out': 'out', '--tz': 'tz' },
    flags: { '--headed': 'headed', '--redo-failed': 'redoFailed' },
  },
  'response-time': {
    valued: { '--builds-file': 'buildsFile', '--members': 'members', '--save-requests': 'saveRequests', '--builds': 'builds', '--out': 'out', '--seed': 'seed', '--tz': 'tz', '--email-domain': 'emailDomain' },
    flags: { '--headed': 'headed', '--dry-run': 'dryRun' },
  },
  'timing-check': {
    valued: { '--out': 'out', '--repeat': 'repeat', '--seed': 'seed', '--tz': 'tz', '--delay-min': 'delayMin', '--delay-max': 'delayMax', '--rt-variants': 'rtVariants' },
    flags: { '--headed': 'headed' },
  },
  'test-check': {
    valued: { '--out': 'out', '--variants': 'variants', '--tz': 'tz', '--email-domain': 'emailDomain' },
    flags: { '--headed': 'headed' },
  },
  'cold-load': {
    valued: { '--builds-file': 'buildsFile', '--builds': 'builds', '--loads': 'loads', '--out': 'out', '--seed': 'seed', '--tz': 'tz' },
    flags: { '--headed': 'headed', '--local-check': 'localCheck' },
  },
};
const DEFAULT_ARGS = {
  out: 'results', emailDomain: 'example.com', tz: null, headed: false, skipAxe: false,
  buildsFile: 'builds.csv', members: 'members.json', saveRequests: 'save-requests.json', builds: null, seed: null,
  dryRun: false, redoFailed: false, repeat: '9', delayMin: '50', delayMax: '1000', variants: null,
  rtVariants: null, loads: '5', localCheck: false,
};
const splitList = (v) => (v ? String(v).split(/[,\s]+/).map((x) => x.trim()).filter(Boolean) : null);

function parseArgs(argv) {
  let command = 'test-cases';
  if (argv[0] && !argv[0].startsWith('-')) {
    if (!COMMANDS.includes(argv[0])) die(`unknown command "${argv[0]}"`);
    command = argv[0];
    argv = argv.slice(1);
  }
  const { valued, flags } = OPTION_SPECS[command];
  const a = { ...DEFAULT_ARGS, command };
  for (let i = 0; i < argv.length; i++) {
    let key = argv[i];
    let val;
    const eq = key.indexOf('=');
    if (key.startsWith('--') && eq > 0) { val = key.slice(eq + 1); key = key.slice(0, eq); }
    if (key === '--help' || key === '-h') { console.log(usage()); process.exit(0); }
    if (valued[key]) {
      if (val === undefined) {
        val = argv[++i];
        if (val === undefined || val.startsWith('--')) die(`missing value for ${key}`);
      }
      a[valued[key]] = val;
    } else if (flags[key]) {
      a[flags[key]] = true;
    } else {
      die(`unknown argument "${argv[i]}"`);
    }
  }
  if (command === 'test-cases') {
    if (!a.url) die('--url is required');
    if (!a.build) die('--build is required');
    try {
      const u = new URL(a.url);
      if (!/^https?:$/.test(u.protocol)) throw new Error('protocol');
    } catch { die(`--url "${a.url}" is not an http(s) address`); }
    if (!/^[A-Za-z0-9._-]+$/.test(a.build)) die('--build may contain only letters, digits, ".", "_" and "-"');
  }
  if (!/^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(a.emailDomain)) die(`--email-domain "${a.emailDomain}" is not a domain`);
  if (a.tz) {
    try { new Intl.DateTimeFormat('en-US', { timeZone: a.tz }).format(new Date()); }
    catch { die(`--tz "${a.tz}" is not a valid IANA time zone`); }
  }
  if (a.seed !== null) {
    if (!/^\d+$/.test(String(a.seed)) || Number(a.seed) > 0xFFFFFFFF) die('--seed must be a whole number from 0 to 4294967295');
    a.seed = Number(a.seed);
  }
  for (const k of ['repeat', 'delayMin', 'delayMax', 'loads']) {
    if (!/^\d+$/.test(String(a[k]))) die(`--${k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())} must be a whole number`);
    a[k] = Number(a[k]);
  }
  if (a.repeat < 1 || a.repeat > 99) die('--repeat must be from 1 to 99');
  if (a.loads < 1 || a.loads > 99) die('--loads must be from 1 to 99');
  if (a.delayMin > a.delayMax) die('--delay-min must not be larger than --delay-max');
  a.builds = splitList(a.builds);
  a.variants = splitList(a.variants);
  a.rtVariants = splitList(a.rtVariants);
  return a;
}

// ---------------------------------------------------------------------------
// Module state. Set by main() for the command that runs; the 18 test cases use it
// through resetRun(), the other commands through setTarget() and their own state.
// ---------------------------------------------------------------------------
let args = { ...DEFAULT_ARGS, command: 'test-cases' };
let BASE_URL = null;
let TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
let TZ_SOURCE = 'computer time zone';
let OUT_ROOT = path.resolve('results');
let OUT_DIR = OUT_ROOT;
function setTarget(url) { BASE_URL = url; }
function setTimeZone(tz) {
  TZ = tz || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  TZ_SOURCE = tz ? '--tz' : 'computer time zone';
}

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exactRe = (label, ci = false) =>
  new RegExp('^\\s*' + norm(label).split(' ').map(escapeRe).join('\\s+') + '\\s*$', ci ? 'i' : '');
const wordRe = (word, ci = false) =>
  new RegExp('(^|[^\\p{L}\\p{N}])' + escapeRe(word) + '(?=[^\\p{L}\\p{N}]|$)', ci ? 'iu' : 'u');
const statRe = (label, ci = false) => new RegExp(escapeRe(label) + '\\s*(\\d+)', ci ? 'gi' : 'g');
const shortMsg = (e) => norm(String(e?.message ?? e).split('\n')[0]).slice(0, 200);

function dateIn(tz, d = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
function shiftDate(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

let tokenCounter = 0;
const nextToken = () => `ht${++tokenCounter}`;

async function poll(timeout, fn, interval = T.poll) {
  const end = Date.now() + timeout;
  let r;
  for (;;) {
    r = await fn();
    if (r && r.done) return r;
    if (Date.now() >= end) return r || { done: false };
    await sleep(interval);
  }
}

class StepFail extends Error {}

// ---------------------------------------------------------------------------
// Run state of the 18 test cases (reset by resetRun for every run)
// ---------------------------------------------------------------------------
let runId = null;
let A = null;
let B = null;
let UNKNOWN_EMAIL = null;
let dateAtStart = null;
let D = []; // D[0]..D[7]
let TOMORROW = null;

let obs = {};
let urls = { myHabits: null, community: null };
let debugLog = [];
let browser = null;
let current = null; // record of the running test case (or task)
const openContexts = new Set();
// Set by response-time while an action is armed: told about every click attempt and fallback.
let clickObserver = null;
const observeClick = (kind) => { try { if (clickObserver) clickObserver(kind); } catch { /* ignore */ } };

function resetRun({ url, build, outRoot, emailDomain }) {
  BASE_URL = url;
  OUT_ROOT = path.resolve(outRoot);
  OUT_DIR = path.join(OUT_ROOT, build);
  runId = crypto.randomBytes(4).toString('hex').slice(0, 6);
  A = { displayName: `Anna ${runId}`, email: `anna.${runId}@${emailDomain}` };
  B = { displayName: `Ben ${runId}`, email: `ben.${runId}@${emailDomain}` };
  UNKNOWN_EMAIL = `nobody.${runId}@${emailDomain}`;
  dateAtStart = dateIn(TZ);
  D = Array.from({ length: 8 }, (_, n) => shiftDate(dateAtStart, -n));
  TOMORROW = shiftDate(dateAtStart, 1);
  obs = { myHabitsA: false, myHabitsB: false, dateBoxes: false, communityRead: false, bOpenedRead: false, habitsAListed: false };
  urls = { myHabits: null, community: null };
  debugLog = [];
  current = null;
  openContexts.clear();
  results = [];
  S = { pageA: null, ctxA: null, pageB: null, ctxB: null, page7: null };
}

function failNote(msg) { if (current && !current.fails.includes(msg)) current.fails.push(msg); }
function info(msg) { if (current && !current.info.includes(msg)) current.info.push(msg); }
function check(cond, msg) { if (!cond) failNote(msg); return !!cond; }
function need(cond, msg) { if (!cond) throw new StepFail(msg); }
function debug(where, e) { if (debugLog.length < 100) debugLog.push({ test: current?.id ?? null, where, error: shortMsg(e) }); }

// ---------------------------------------------------------------------------
// In-page library. Serialised by Playwright and run inside the page; it must
// not use anything from the outer scope.
// ---------------------------------------------------------------------------
function inPage({ op, args }) {
  const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const DATE_ONE = /\d{4}-\d{2}-\d{2}/;
  const styles = new Map();
  const cs = (el) => { let s = styles.get(el); if (!s) { s = getComputedStyle(el); styles.set(el, s); } return s; };
  const parentOf = (n) => n.parentElement || (n.parentNode && n.parentNode.host) || null;
  const childNodesOf = (el) => {
    if (el.shadowRoot) return Array.from(el.shadowRoot.childNodes);
    if (el.tagName === 'SLOT' && typeof el.assignedNodes === 'function') {
      const a = el.assignedNodes({ flatten: true });
      if (a.length) return a;
    }
    return Array.from(el.childNodes);
  };
  const childElementsOf = (el) => childNodesOf(el).filter((n) => n.nodeType === 1);
  const containsAcross = (anc, node) => { for (let n = node; n; n = parentOf(n)) if (n === anc) return true; return false; };
  const closestAcross = (el, sel) => { for (let e = el; e; e = parentOf(e)) if (e.matches && e.matches(sel)) return e; return null; };
  const allElements = () => {
    const out = [];
    const walk = (root) => { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
    walk(document);
    return out;
  };
  const elVisible = (el) => {
    if (!el || el.nodeType !== 1 || !el.isConnected) return false;
    const st = cs(el);
    if (st.display === 'contents') return childElementsOf(el).some(elVisible);
    if (typeof el.checkVisibility === 'function' &&
        !el.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true })) return false;
    if (st.visibility !== 'visible') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE', 'DESC', 'META', 'LINK',
    'INPUT', 'TEXTAREA', 'OPTION', 'OPTGROUP', 'DATALIST', 'IFRAME', 'OBJECT', 'CANVAS']);
  const memo = new Map();
  // Visible DOM text (CSS text-transform not applied); block boundaries become line breaks.
  const textOf = (el) => {
    if (memo.has(el)) return memo.get(el);
    let out = '';
    const tag = String(el.tagName).toUpperCase();
    const st = cs(el);
    if (st.display === 'none' || SKIP.has(tag)) { memo.set(el, ''); return ''; }
    if (tag === 'BR') { memo.set(el, '\n'); return '\n'; }
    if (tag === 'SELECT') {
      const o = el.selectedOptions && el.selectedOptions[0];
      out = o && st.visibility === 'visible' ? ' ' + norm(o.textContent) + ' ' : '';
      memo.set(el, out);
      return out;
    }
    const selfHidden = st.visibility !== 'visible';
    for (const n of childNodesOf(el)) {
      if (n.nodeType === 3) { if (!selfHidden) out += n.nodeValue; continue; }
      if (n.nodeType !== 1) continue;
      const t = textOf(n);
      if (!t) continue;
      const d = cs(n).display;
      const ctag = String(n.tagName).toUpperCase();
      const sep = (ctag === 'TD' || ctag === 'TH') ? ' ' : ((d.startsWith('inline') || d === 'contents') ? '' : '\n');
      out += sep + t + sep;
    }
    memo.set(el, out);
    return out;
  };
  const ntext = (el) => norm(textOf(el));
  const countOcc = (hay, needle) => { if (!needle) return 0; let c = 0, i = 0; while ((i = hay.indexOf(needle, i)) !== -1) { c++; i += needle.length; } return c; };
  const deepestContaining = (text) => {
    const t = norm(text);
    const res = [];
    for (const el of allElements()) {
      if (!ntext(el).includes(t)) continue;
      if (childElementsOf(el).some((c) => ntext(c).includes(t))) continue;
      if (!elVisible(el)) continue;
      res.push(el);
    }
    return res;
  };
  // extraDelim (optional, response-time only): a regular expression whose matches also end a row.
  const rowOf = (el, names, extraDelim) => {
    const ns = names.map(norm);
    const xre = extraDelim ? new RegExp(extraDelim, 'g') : null;
    let row = el;
    for (let cur = parentOf(el); cur && cur !== document.documentElement; cur = parentOf(cur)) {
      const t = ntext(cur);
      if (ns.reduce((s, n) => s + countOcc(t, n), 0) + (xre ? (t.match(xre) || []).length : 0) > 1) break;
      row = cur;
    }
    return row;
  };
  const EXCL = 'a, button, nav, label, input, select, textarea, option, [contenteditable=""], [contenteditable="true"], ' +
    '[role="link"], [role="button"], [role="navigation"], [role="checkbox"], [role="textbox"], [role="searchbox"], ' +
    '[role="combobox"], [role="listbox"], [role="option"], [role="radio"], [role="switch"], [role="spinbutton"], [role="slider"]';
  const BOX_SEL = 'input[type="checkbox" i], [role="checkbox"]';
  const boxEls = () => allElements().filter((el) => el.matches(BOX_SEL) && !closestAcross(el, '[aria-hidden="true"], [inert]'));
  const isChecked = (b) => b.checked === true || b.getAttribute('aria-checked') === 'true';
  const idText = (b, attr) => {
    const v = b.getAttribute(attr);
    if (!v) return '';
    const root = b.getRootNode();
    return norm(v.split(/\s+/).map((id) => (root.getElementById ? root.getElementById(id) : document.getElementById(id)))
      .filter(Boolean).map((e) => e.textContent).join(' '));
  };
  const explicitLabels = (b) => {
    const src = [];
    const lb = idText(b, 'aria-labelledby'); if (lb) src.push(['aria-labelledby', lb]);
    const al = norm(b.getAttribute('aria-label')); if (al) src.push(['aria-label', al]);
    const labels = b.labels ? Array.from(b.labels) : [];
    for (const l of labels) { const t = norm(l.textContent); if (t) src.push(['label', t]); }
    return { src, labels };
  };
  const computeBoxes = () => {
    const all = boxEls();
    const inside = (c) => all.reduce((n, b) => n + (containsAcross(c, b) ? 1 : 0), 0);
    const out = [];
    for (const b of all) {
      const { src, labels } = explicitLabels(b);
      let nearEl = null, nearText = null, firstEl = null, firstText = null;
      for (let cur = b; cur && cur !== document.documentElement; cur = parentOf(cur)) {
        if (cur !== b && inside(cur) > 1) break;
        const t = ntext(cur);
        if (!t) continue;
        if (!firstEl) { firstEl = cur; firstText = t; }
        if (DATE_ONE.test(t)) { nearEl = cur; nearText = t; break; }
      }
      const near = nearEl || firstEl;
      const nearT = nearText || firstText;
      if (nearT) src.push(['nearest text', nearT]);
      const visible = elVisible(b) || labels.some(elVisible) || (near && near !== b && elVisible(near));
      if (!visible) continue;
      const dates = new Set();
      for (const [, t] of src) for (const m of t.matchAll(/\d{4}-\d{2}-\d{2}/g)) dates.add(m[0]);
      out.push({
        el: b, labels, near, dates: Array.from(dates), checked: isChecked(b),
        disabled: b.disabled === true || b.getAttribute('aria-disabled') === 'true',
        tag: b.tagName.toLowerCase() + (b.getAttribute('role') ? `[role=${b.getAttribute('role')}]` : ''),
        sources: src.map(([k, t]) => [k, t.slice(0, 120)]),
      });
    }
    return out;
  };

  switch (op) {
    case 'title': {
      const target = norm(args.name);
      const low = target.toLowerCase();
      let ciText = null;
      // The innermost element carrying the text decides: a heading that only wraps a link
      // (<h3><a>name</a></h3>) or sits inside one (<a><h3>name</h3></a>) is not a title.
      for (const el of allElements()) {
        const nt = ntext(el);
        if (!nt || nt.toLowerCase() !== low) continue;
        if (childElementsOf(el).some((c) => ntext(c) === nt)) continue;
        if (closestAcross(el, EXCL)) continue;
        if (!elVisible(el)) continue;
        const heading = closestAcross(el, 'h1, h2, h3, h4, h5, h6, [role="heading"]');
        if (nt === target) return { open: true, how: heading ? 'heading' : 'text', tag: el.tagName.toLowerCase() };
        if (!ciText) ciText = nt;
      }
      return { open: false, ciText };
    }
    case 'labelPresent': {
      const target = norm(args.text);
      const low = target.toLowerCase();
      let ciText = null;
      for (const el of allElements()) {
        const al = norm(el.getAttribute('aria-label'));
        const nt = ntext(el);
        const textHit = nt.toLowerCase() === low && !childElementsOf(el).some((c) => ntext(c) === nt);
        const alHit = al.toLowerCase() === low;
        if (!textHit && !alHit) continue;
        if (!elVisible(el)) continue;
        if ((textHit && nt === target) || (alHit && al === target)) return { found: true };
        if (!ciText) ciText = textHit ? nt : al;
      }
      return { found: false, ciText };
    }
    case 'pageText':
      return textOf(document.body || document.documentElement);
    case 'listed':
      return args.names.filter((n) => deepestContaining(n).length > 0);
    case 'rows': {
      const seen = new Set();
      const rows = [];
      for (const el of deepestContaining(args.name)) {
        const row = rowOf(el, args.names, args.extraDelim);
        if (seen.has(row)) continue;
        seen.add(row);
        rows.push(textOf(row));
      }
      return rows;
    }
    case 'markHabitName': {
      for (const el of deepestContaining(args.name)) {
        const row = rowOf(el, args.names, args.extraDelim);
        if (args.requireText && !ntext(row).includes(norm(args.requireText))) continue;
        const link = closestAcross(el, 'a, [role="link"]');
        const button = link ? null : closestAcross(el, 'button, [role="button"]');
        const target = link || button || el;
        target.setAttribute('data-ht-target', args.token);
        return { ok: true, kind: link ? 'link' : button ? 'button' : 'text' };
      }
      return { ok: false };
    }
    case 'boxes':
      return computeBoxes().map(({ dates, checked, disabled, tag, sources }) => ({ dates, checked, disabled, tag, sources }));
    case 'markBox': {
      const b = computeBoxes().find((x) => x.dates.includes(args.date));
      if (!b) return { ok: false, exists: false };
      let target = b.el;
      if (args.which === 'label') {
        target = b.labels.find(elVisible) || (b.near && b.near !== b.el && elVisible(b.near) ? b.near : null);
      }
      if (!target) return { ok: false, exists: true, checked: b.checked };
      target.setAttribute('data-ht-target', args.token);
      return { ok: true, exists: true, checked: b.checked };
    }
    case 'checkbox': {
      const target = norm(args.label);
      let ciText = null;
      for (const b of boxEls()) {
        const { src, labels } = explicitLabels(b);
        if (!(elVisible(b) || labels.some(elVisible))) continue;
        if (src.some(([, t]) => t === target)) {
          let marked = false;
          if (args.token) {
            const el = args.which === 'label' ? labels.find(elVisible) : b;
            if (el) { el.setAttribute('data-ht-target', args.token); marked = true; }
          }
          return { found: true, checked: isChecked(b), marked };
        }
        const ci = src.find(([, t]) => t.toLowerCase() === target.toLowerCase());
        if (ci && !ciText) ciText = ci[1];
      }
      return { found: false, ciText };
    }
    case 'comment': {
      const author = norm(args.author);
      const cands = deepestContaining(args.comment);
      const boxes = boxEls();
      for (const el of cands) {
        for (let cur = el; cur && cur !== document.documentElement; cur = parentOf(cur)) {
          if (!ntext(cur).includes(author)) continue;
          if (!boxes.some((b) => containsAcross(cur, b))) return { together: true, commentShown: true, authorShown: true };
          break;
        }
      }
      return { together: false, commentShown: cands.length > 0, authorShown: ntext(document.body).includes(author) };
    }
    default:
      throw new Error(`unknown op ${op}`);
  }
}

async function evalPage(page, op, a = {}) {
  try {
    return await page.evaluate(inPage, { op, args: a });
  } catch (e) {
    const m = String(e?.message || e);
    if (!/Execution context was destroyed|navigat|Target page, context or browser has been closed|frame was detached|Cannot find context/i.test(m)) {
      debug(`evaluate ${op}`, e);
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// Browser contexts and waiting
// ---------------------------------------------------------------------------
const netState = new WeakMap();
function setupPage(page, label) {
  const st = { inflight: new Set(), last: Date.now() };
  netState.set(page, st);
  page.on('request', (r) => { st.inflight.add(r); st.last = Date.now(); });
  const done = (r) => { st.inflight.delete(r); st.last = Date.now(); };
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  page.on('dialog', async (d) => {
    info(`dialog (${label}): ${norm(d.message()).slice(0, 80)}`);
    try { await d.accept(); } catch { /* already handled */ }
  });
  page.setDefaultTimeout(T.appear);
  page.setDefaultNavigationTimeout(T.navigation);
}

async function waitNetworkIdle(page, max = T.networkIdleMax) {
  const st = netState.get(page);
  if (!st) return false;
  const end = Date.now() + max;
  for (;;) {
    if (st.inflight.size === 0 && Date.now() - st.last >= T.networkQuiet) return true;
    if (Date.now() >= end) return false;
    await sleep(50);
  }
}
async function settle(page) {
  await waitNetworkIdle(page);
  await sleep(T.settleExtra);
}

async function newBrowser(label) {
  const ctx = await browser.newContext({ viewport: VIEWPORT, locale: LOCALE, timezoneId: TZ });
  openContexts.add(ctx);
  const page = await ctx.newPage();
  setupPage(page, label);
  return { ctx, page };
}
async function closeContext(ctx) {
  if (!ctx) return;
  openContexts.delete(ctx);
  try { await ctx.close(); } catch { /* ignore */ }
}

async function gotoUrl(page, url) {
  try {
    await page.goto(url, { waitUntil: 'load', timeout: T.navigation });
  } catch (e) {
    if (!/timeout/i.test(String(e?.message))) throw e;
    info(`page load event not reached within ${T.navigation / 1000} s`);
  }
  await waitNetworkIdle(page);
}

// ---------------------------------------------------------------------------
// Finding fields, buttons, links, titles
// ---------------------------------------------------------------------------
const FILLABLE = 'input:not([type="checkbox" i]):not([type="radio" i]):not([type="submit" i]):not([type="button" i])' +
  ':not([type="reset" i]):not([type="hidden" i]):not([type="file" i]):not([type="image" i]), textarea, ' +
  '[contenteditable=""], [contenteditable="true"], [role="textbox"], [role="searchbox"], [role="combobox"]';

async function visibleFillable(loc) {
  let n = 0;
  try { n = await loc.count(); } catch { return null; }
  for (let i = 0; i < n; i++) {
    const l = loc.nth(i);
    try {
      if (!(await l.isVisible())) continue;
      if (await l.evaluate((el, sel) => el.matches(sel), FILLABLE)) return l;
    } catch { /* detached */ }
  }
  return null;
}
async function fieldNow(page, label) {
  const re = exactRe(label);
  return (await visibleFillable(page.getByLabel(re))) || (await visibleFillable(page.getByPlaceholder(re))) ||
    (await ownTextLabelField(page, label));
}
// 1.2.1: the text written directly in a <label> (its own text nodes, without the text of
// elements nested in it, such as a hint) equals the label exactly; the field is the label's control.
async function ownTextLabelField(page, label) {
  const target = norm(label);
  let targets = [];
  try {
    targets = await page.evaluate((t) => {
      const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
      const out = [];
      document.querySelectorAll('label').forEach((lab, i) => {
        const own = norm(Array.from(lab.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' '));
        if (own !== t || !lab.control) return;
        out.push({ i, nested: lab.contains(lab.control), id: lab.control.id || '' });
      });
      return out;
    }, target);
  } catch (e) { debug('ownTextLabelField', e); return null; }
  for (const t of targets) {
    let loc = null;
    if (t.nested) loc = page.locator('label').nth(t.i).locator(FILLABLE);
    else if (t.id) loc = page.locator(`[id="${t.id.replace(/["\\]/g, '\\$&')}"]`);
    if (!loc) continue;
    const l = await visibleFillable(loc);
    if (l) return l;
  }
  return null;
}
async function hintField(page, label) {
  const re = exactRe(label, true);
  for (const loc of [page.getByLabel(re), page.getByPlaceholder(re)]) {
    const l = await visibleFillable(loc);
    if (!l) continue;
    const txt = await l.evaluate((el) => {
      const lab = el.labels && el.labels[0] ? el.labels[0].textContent : '';
      return lab || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '';
    }).catch(() => '');
    const t = norm(txt);
    if (t && t !== norm(label)) info(`found "${t}" instead of "${label}"`);
    return;
  }
}
async function findField(page, label, timeout = T.appear) {
  const r = await poll(timeout, async () => {
    const loc = await fieldNow(page, label);
    return loc ? { done: true, loc } : { done: false };
  });
  if (r.loc) return r.loc;
  await hintField(page, label);
  return null;
}

async function visibleRole(page, role, re) {
  const loc = page.getByRole(role, { name: re });
  const out = [];
  let n = 0;
  try { n = await loc.count(); } catch { return out; }
  for (let i = 0; i < n; i++) {
    try { if (await loc.nth(i).isVisible()) out.push(loc.nth(i)); } catch { /* detached */ }
  }
  return out;
}
// All visible candidates of the first role (in order) that has any.
async function controlsNow(page, name, roles) {
  const re = exactRe(name);
  for (const role of roles) {
    const found = await visibleRole(page, role, re);
    if (found.length) return found;
  }
  return [];
}
async function hintControl(page, name, roles) {
  const re = exactRe(name, true);
  for (const role of roles) {
    const found = await visibleRole(page, role, re);
    if (!found.length) continue;
    const t = norm(await found[0].evaluate((el) => el.getAttribute('aria-label') || el.textContent || el.value || '').catch(() => ''));
    if (t && t !== norm(name)) info(`found "${t}" instead of "${name}"`);
    return;
  }
}
async function findControl(page, name, roles, timeout = T.appear) {
  const r = await poll(timeout, async () => {
    const c = await controlsNow(page, name, roles);
    return c.length ? { done: true, c } : { done: false };
  });
  if (r.c) return r.c;
  await hintControl(page, name, roles);
  return [];
}
const BUTTON_ROLES = ['button', 'link'];
const NAV_ROLES = ['link', 'button'];

async function findButton(page, name, timeout = T.appear) {
  const c = await findControl(page, name, BUTTON_ROLES, timeout);
  return c[0] || null;
}
async function findNavLink(page, name, timeout = T.appear) {
  const c = await findControl(page, name, NAV_ROLES, timeout);
  return c[0] || null;
}
// Button nearest to a field (deepest common ancestor); ties go to the first in page order.
async function findSubmit(page, name, nearLoc) {
  const cands = await findControl(page, name, BUTTON_ROLES, T.appear);
  if (cands.length <= 1 || !nearLoc) return cands[0] || null;
  try {
    const field = await nearLoc.elementHandle({ timeout: 2000 });
    const handles = [];
    for (const c of cands) handles.push(await c.elementHandle({ timeout: 2000 }));
    const idx = await page.evaluate(({ f, hs }) => {
      const parentOf = (n) => n.parentElement || (n.parentNode && n.parentNode.host) || null;
      const depth = new Map();
      const chain = [];
      for (let n = f; n; n = parentOf(n)) chain.push(n);
      chain.reverse().forEach((n, i) => depth.set(n, i));
      let best = 0, bestDepth = -1;
      hs.forEach((h, i) => {
        for (let n = h; n; n = parentOf(n)) {
          if (depth.has(n)) { if (depth.get(n) > bestDepth) { bestDepth = depth.get(n); best = i; } break; }
        }
      });
      return best;
    }, { f: field, hs: handles });
    return cands[idx] || cands[0];
  } catch (e) {
    debug('findSubmit', e);
    return cands[0];
  }
}

async function clickRobust(loc) {
  observeClick('normal');
  try { await loc.click({ timeout: T.click }); return true; } catch { /* try forced */ }
  observeClick('forced click');
  try { await loc.click({ timeout: T.click, force: true }); return true; } catch { return false; }
}
async function fill(loc, value, label) {
  try { await loc.fill(value, { timeout: T.click }); }
  catch (e) { throw new StepFail(`could not type into "${label}": ${shortMsg(e)}`); }
}

async function titleNow(page, name) {
  const r = await evalPage(page, 'title', { name });
  return r || { open: false };
}
async function waitTitle(page, name, timeout = T.appear, { hint = true } = {}) {
  let last = null;
  const r = await poll(timeout, async () => {
    last = await titleNow(page, name);
    return last.open ? { done: true, ...last } : { done: false };
  });
  if (!r.done && hint && last && last.ciText) info(`found "${last.ciText}" instead of "${name}"`);
  return !!r.done;
}
async function pageText(page) {
  return (await evalPage(page, 'pageText')) || '';
}

// ---------------------------------------------------------------------------
// Application steps
// ---------------------------------------------------------------------------
async function reachSignUpForm(page) {
  await gotoUrl(page, BASE_URL);
  const r = await poll(T.appear, async () => {
    if (await fieldNow(page, 'Display name')) return { done: true, here: true };
    const nav = await controlsNow(page, 'Sign up', NAV_ROLES);
    return nav.length ? { done: true, nav: nav[0] } : { done: false };
  });
  if (r.here) return { ok: true };
  if (r.nav) {
    await clickRobust(r.nav);
    await waitNetworkIdle(page);
    if (await findField(page, 'Display name')) return { ok: true };
    return { ok: false, why: 'field "Display name" not found on the "Sign up" page' };
  }
  const via = await signUpByStartLinks(page);
  if (via) return { ok: true };
  await gotoUrl(page, BASE_URL);
  await hintField(page, 'Display name');
  await hintControl(page, 'Sign up', NAV_ROLES);
  return { ok: false, why: 'neither the "Sign up" form nor a "Sign up" link was found, and no link of the start page opened a page with "Display name", "Email" and "Password"' };
}

// 1.2.1: the start page has neither the "Sign up" form nor a "Sign up" link. Each visible link
// of the start page (same site, not opening a new tab, not the start page itself) is tried in
// document order; the first that opens a page with the fields "Display name", "Email" and
// "Password" is the way to the "Sign up" page. Returns the link text, or null.
const START_LINKS_MAX = 20;
async function startPageLinks(page) {
  const all = page.getByRole('link');
  let n = 0;
  try { n = await all.count(); } catch { return []; }
  const out = [];
  for (let i = 0; i < n && out.length < START_LINKS_MAX; i++) {
    const l = all.nth(i);
    try {
      if (!(await l.isVisible())) continue;
      const d = await l.evaluate((el, base) => {
        const href = el.getAttribute('href');
        const target = (el.getAttribute('target') || '').toLowerCase();
        let same = true; let self = false;
        if (href != null) {
          try {
            const u = new URL(href, location.href);
            same = u.origin === location.origin && /^https?:$/.test(u.protocol);
            const strip = (x) => x.origin + x.pathname.replace(/\/+$/, '') + x.search;
            self = strip(u) === strip(new URL(location.href)) || strip(u) === strip(new URL(base));
          } catch { same = false; }
        }
        return { text: String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim(), href, same, self, blank: target === '_blank' };
      }, BASE_URL);
      if (!d.same || d.self || d.blank) continue;
      out.push({ index: i, text: d.text, href: d.href });
    } catch { /* detached */ }
  }
  return out;
}
async function signUpByStartLinks(page) {
  const first = await startPageLinks(page);
  const tried = new Set();
  for (let k = 0; k < first.length; k++) {
    const want = first[k];
    const key = `${want.text}|${want.href}`;
    if (tried.has(key)) continue;
    tried.add(key);
    if (k > 0) await gotoUrl(page, BASE_URL);
    // The start page is loaded again for every link, so the link is found again by text and address.
    const now = await startPageLinks(page);
    const hit = now.find((x) => x.text === want.text && x.href === want.href);
    if (!hit) continue;
    if (!(await clickRobust(page.getByRole('link').nth(hit.index)))) continue;
    await waitNetworkIdle(page);
    if (await findField(page, 'Display name') && await fieldNow(page, 'Email') && await fieldNow(page, 'Password')) {
      info(`the "Sign up" page was reached through the link "${want.text}" of the start page (no "Sign up" link)`);
      return want.text;
    }
  }
  return null;
}

async function reachSignInForm(page) {
  await gotoUrl(page, BASE_URL);
  const formHere = async () => !!(await fieldNow(page, 'Email')) && !!(await fieldNow(page, 'Password')) &&
    !(await fieldNow(page, 'Display name'));
  const r = await poll(T.appear, async () => {
    if (await formHere()) return { done: true, here: true };
    const nav = await controlsNow(page, 'Sign in', NAV_ROLES);
    return nav.length ? { done: true, nav: nav[0] } : { done: false };
  });
  if (r.here) return { ok: true };
  if (r.nav) {
    await clickRobust(r.nav);
    await waitNetworkIdle(page);
    const ok = await poll(T.appear, async () => ({ done: await formHere() }));
    if (ok.done) return { ok: true };
    await hintField(page, 'Email');
    await hintField(page, 'Password');
    return { ok: false, why: 'fields "Email" and "Password" not found on the "Sign in" page' };
  }
  await hintField(page, 'Email');
  await hintControl(page, 'Sign in', NAV_ROLES);
  return { ok: false, why: 'neither the "Sign in" form nor a "Sign in" link was found' };
}

// Action 1 of response-time: the same locators, order and fallbacks as reachSignInForm, but the
// address is opened with waitUntil "commit" and the page is checked every 50 ms, so that the
// running clock (navigation start through a landing page's sign-in link) does not contain the
// instrument's own load and network-idle waits. The end itself is detected by the page agent.
// 1.2.1 (2026-11-25): a "Sign in" button that is the submit button of a form with a password
// field (the sign-in form's own button) is never taken as the link to the sign-in page; the page
// is checked again until the form is there or a real "Sign in" link or button is found.
const RT_POLL = 50;
async function isOwnFormSubmit(loc) {
  try {
    return await loc.evaluate((el) => {
      const form = el.form || el.closest('form');
      if (!form) return false;
      const type = (el.getAttribute('type') || '').toLowerCase();
      const submit = (el.tagName === 'BUTTON' && (type === '' || type === 'submit')) || (el.tagName === 'INPUT' && (type === 'submit' || type === 'image'));
      return submit && !!form.querySelector('input[type="password" i]');
    });
  } catch { return false; }
}
async function reachSignInFormTimed(page) {
  try {
    await page.goto(BASE_URL, { waitUntil: 'commit', timeout: T.navigation });
  } catch (e) {
    if (!/timeout/i.test(String(e?.message))) throw e;
    info(`the address did not start loading within ${T.navigation / 1000} s`);
  }
  const formHere = async () => !!(await fieldNow(page, 'Email')) && !!(await fieldNow(page, 'Password')) &&
    !(await fieldNow(page, 'Display name'));
  const r = await poll(T.appear, async () => {
    if (await formHere()) return { done: true, here: true };
    const nav = await controlsNow(page, 'Sign in', NAV_ROLES);
    for (const c of nav) if (!(await isOwnFormSubmit(c))) return { done: true, nav: c };
    return { done: false };
  }, RT_POLL);
  if (r.here) return { ok: true };
  if (r.nav) {
    if (!(await clickRobust(r.nav))) return { ok: false, why: 'the "Sign in" link could not be clicked' };
    return { ok: true };
  }
  await hintField(page, 'Email');
  await hintControl(page, 'Sign in', NAV_ROLES);
  return { ok: false, why: 'neither the "Sign in" form nor a "Sign in" link was found' };
}

const CONFIRM_RE = /(check your (e-?mail|inbox)|confirm (your )?(e-?mail|account)|verify (your )?(e-?mail|account)|verification (e-?mail|link|code)|confirmation (e-?mail|link))/i;

async function signUp(page, member) {
  const reach = await reachSignUpForm(page);
  if (!reach.ok) return { ok: false, why: reach.why };
  const dn = await findField(page, 'Display name');
  const em = await findField(page, 'Email');
  const pw = await findField(page, 'Password');
  if (!dn) return { ok: false, why: 'field "Display name" not found' };
  if (!em) return { ok: false, why: 'field "Email" not found on the "Sign up" page' };
  if (!pw) return { ok: false, why: 'field "Password" not found on the "Sign up" page' };
  await fill(dn, member.displayName, 'Display name');
  await fill(em, member.email, 'Email');
  await fill(pw, PASSWORD, 'Password');
  const btn = await findSubmit(page, 'Sign up', pw);
  if (!btn) return { ok: false, why: 'button "Sign up" not found' };
  if (!(await clickRobust(btn))) return { ok: false, why: 'button "Sign up" could not be clicked' };
  await waitNetworkIdle(page);
  return { ok: true };
}

// Fills "Email" and "Password" on the "Sign in" form and finds its "Sign in" button.
async function fillSignIn(page, email, password) {
  const em = await findField(page, 'Email');
  const pw = await findField(page, 'Password');
  if (!em) return { ok: false, why: 'field "Email" not found on the "Sign in" page' };
  if (!pw) return { ok: false, why: 'field "Password" not found on the "Sign in" page' };
  await fill(em, email, 'Email');
  await fill(pw, password, 'Password');
  const btn = await findSubmit(page, 'Sign in', pw);
  if (!btn) return { ok: false, why: 'button "Sign in" not found' };
  return { ok: true, btn };
}

// Returns { submitted, open, why }. waitMs: 15 s when "My habits" should open, 8 s when it should not.
async function signIn(page, email, password, waitMs, { isA = false } = {}) {
  const reach = await reachSignInForm(page);
  if (!reach.ok) return { submitted: false, open: false, why: reach.why };
  const f = await fillSignIn(page, email, password);
  if (!f.ok) return { submitted: false, open: false, why: f.why };
  const btn = f.btn;
  if (!(await clickRobust(btn))) return { submitted: false, open: false, why: 'button "Sign in" could not be clicked' };
  await waitNetworkIdle(page);
  const open = await waitTitle(page, 'My habits', waitMs);
  if (open && isA) {
    obs.myHabitsA = obs.myHabitsA || password === PASSWORD;
    if (!urls.myHabits) urls.myHabits = page.url();
  }
  if (current?.id === 1 && CONFIRM_RE.test(await pageText(page))) info('after signing in the page asks to confirm the email');
  return { submitted: true, open };
}

// Signs A in in a new browser; that browser becomes the current browser of A even when
// "My habits" does not open, so later test cases can still try their own steps.
async function signInA(label) {
  const s = await newBrowser(label);
  current.page = s.page;
  current.contexts.push(s.ctx);
  const si = await signIn(s.page, A.email, PASSWORD, T.appear, { isA: true });
  if (!si.submitted) throw new StepFail(`could not sign in as A in a new browser: ${si.why}`);
  setA(s);
  if (!si.open) throw new StepFail('"My habits" did not open after signing in as A in a new browser');
  return s;
}

// Clicks the navigation link of "My habits" or "Community"; when the link is missing, opens
// the saved address of that page. Hooks (response-time only) run just before the click or
// just before the saved address is opened.
async function navClick(page, name, { beforeClick = null, beforeSavedAddress = null } = {}) {
  const saved = name === 'My habits' ? urls.myHabits : urls.community;
  const link = await findNavLink(page, name);
  if (link) {
    if (beforeClick) await beforeClick();
    await clickRobust(link);
    await waitNetworkIdle(page);
  } else if (saved) {
    info(`navigation link "${name}" not found; its saved address was opened`);
    if (beforeSavedAddress) await beforeSavedAddress();
    observeClick('saved address');
    await gotoUrl(page, saved);
  } else {
    failNote(`navigation link "${name}" not found`);
    return false;
  }
  return true;
}

async function openNavPage(page, name) {
  if ((await titleNow(page, name)).open) return true;
  if (!(await navClick(page, name))) return false;
  const open = await waitTitle(page, name);
  if (open) {
    if (name === 'My habits' && !urls.myHabits) urls.myHabits = page.url();
    if (name === 'Community' && !urls.community) urls.community = page.url();
  } else {
    failNote(`"${name}" did not open`);
  }
  return open;
}

async function clickMarked(page, markOp, markArgs, { force = false } = {}) {
  const token = nextToken();
  const m = await evalPage(page, markOp, { ...markArgs, token });
  if (!m || !(m.ok || m.marked)) return { clicked: false, mark: m };
  observeClick(force ? 'forced click' : (markArgs.which === 'label' ? 'label click' : 'normal'));
  try {
    await page.locator(`[data-ht-target="${token}"]`).first().click({ timeout: T.click, force });
    return { clicked: true, mark: m };
  } catch (e) {
    return { clicked: false, mark: m, error: shortMsg(e) };
  }
}

// Finds the habit name in a list and clicks it (its link, else its button, else the text):
// normal click, then forced click. names/extraDelim end a row (default: the three habit names).
async function clickHabitName(page, name, { requireText = null, names = HABIT_NAMES, extraDelim = null, beforeClick = null } = {}) {
  const found = await poll(T.appear, async () => {
    const rows = (await evalPage(page, 'rows', { name, names, extraDelim })) || [];
    const ok = rows.some((t) => !requireText || norm(t).includes(norm(requireText)));
    return { done: ok };
  });
  if (!found.done) {
    failNote(requireText ? `"${name}" with "${requireText}" not found on the page` : `"${name}" not found on the page`);
    return { clicked: false, before: false };
  }
  const before = (await titleNow(page, name)).open;
  if (beforeClick) await beforeClick();
  let res = await clickMarked(page, 'markHabitName', { name, names, extraDelim, requireText });
  if (!res.clicked) res = await clickMarked(page, 'markHabitName', { name, names, extraDelim, requireText }, { force: true });
  if (!res.clicked) {
    failNote(`could not click "${name}"`);
    return { clicked: false, before };
  }
  return { clicked: true, before };
}

// Clicks the habit name and checks that its page opens.
async function openHabit(page, name, { requireText = null, names = HABIT_NAMES, extraDelim = null } = {}) {
  const c = await clickHabitName(page, name, { requireText, names, extraDelim });
  if (!c.clicked) return false;
  const before = c.before;
  await waitNetworkIdle(page);
  const open = await waitTitle(page, name);
  if (before) info(`"${name}" was already shown as a title before clicking`);
  if (!open) failNote(`the page of "${name}" did not open`);
  return open;
}

async function openHabitFromMyHabits(page, name) {
  if (!(await openNavPage(page, 'My habits'))) return false;
  return openHabit(page, name);
}

async function ensureHabitOpen(page, name) {
  if ((await titleNow(page, name)).open) return true;
  return openHabitFromMyHabits(page, name);
}

async function openAddForm(page) {
  const r = await poll(T.appear, async () => {
    if (await fieldNow(page, 'Habit name')) return { done: true, here: true };
    const b = await controlsNow(page, 'Add habit', BUTTON_ROLES);
    return b.length ? { done: true, opener: b[0] } : { done: false };
  });
  if (r.here) return true;
  if (r.opener) {
    await clickRobust(r.opener);
    if (await findField(page, 'Habit name')) return true;
    return false;
  }
  await hintField(page, 'Habit name');
  await hintControl(page, 'Add habit', BUTTON_ROLES);
  return false;
}

async function readCheckbox(page, label, timeout = T.appear) {
  let last = null;
  const r = await poll(timeout, async () => {
    last = await evalPage(page, 'checkbox', { label });
    return last && last.found ? { done: true, ...last } : { done: false };
  });
  if (!r.done && last && last.ciText) info(`found "${last.ciText}" instead of "${label}"`);
  return r.done ? { found: true, checked: r.checked } : { found: false };
}

async function setCheckbox(page, label, desired) {
  const s = await readCheckbox(page, label);
  if (!s.found) return { ok: false, found: false };
  if (s.checked === desired) return { ok: true, found: true };
  for (const [which, force] of [['box', false], ['box', true], ['label', false]]) {
    const r = await clickMarked(page, 'checkbox', { label, which }, { force });
    if (!r.clicked) continue;
    await sleep(500);
    const s2 = await evalPage(page, 'checkbox', { label });
    if (s2 && s2.found && s2.checked === desired) return { ok: true, found: true };
  }
  return { ok: false, found: true };
}

// Opens the add form, fills it, sets "Share with the community" and returns the "Add habit" button.
async function fillHabitForm(page, habit, share) {
  need(await openAddForm(page), `the form with "Habit name" could not be opened (adding "${habit.name}")`);
  const nameF = await findField(page, 'Habit name');
  need(nameF, 'field "Habit name" not found');
  const whenF = await findField(page, 'When I do it');
  need(whenF, 'field "When I do it" not found');
  await fill(nameF, habit.name, 'Habit name');
  await fill(whenF, habit.when, 'When I do it');
  const cb = await setCheckbox(page, 'Share with the community', share);
  if (!cb.found) {
    if (share) throw new StepFail('tick box "Share with the community" not found');
    info('tick box "Share with the community" not found');
  } else if (!cb.ok) {
    throw new StepFail(`could not ${share ? 'tick' : 'untick'} "Share with the community"`);
  }
  const btn = await findSubmit(page, 'Add habit', whenF);
  need(btn, 'button "Add habit" not found');
  return btn;
}

async function addHabit(page, habit, share) {
  const btn = await fillHabitForm(page, habit, share);
  need(await clickRobust(btn), 'button "Add habit" could not be clicked');
  await settle(page);
}

async function readBoxes(page) {
  return (await evalPage(page, 'boxes')) || [];
}
const boxesFor = (boxes, date) => boxes.filter((b) => b.dates.includes(date));

async function waitDateBoxes(page, timeout = T.appear) {
  const r = await poll(timeout, async () => {
    const boxes = await readBoxes(page);
    return { done: boxes.some((b) => D.slice(0, 7).some((d) => b.dates.includes(d))), boxes };
  });
  return r.boxes || [];
}

// Owner: set the box of `date` to `desired` (one successful click), then settle.
async function setDay(page, date, desired) {
  const boxes = await readBoxes(page);
  const box = boxesFor(boxes, date)[0];
  if (!box) return { ok: false, why: `no box labelled ${date}` };
  if (box.checked === desired) return { ok: true };
  const c = await clickDayBox(page, date);
  if (!c.clicked) return { ok: false, why: `the box labelled ${date} could not be clicked` };
  await settle(page);
  return { ok: true };
}

// Clicks the box labelled `date`: normal click, then forced click, then a click on its label.
async function clickDayBox(page, date, { beforeClick = null } = {}) {
  if (beforeClick) await beforeClick();
  let r = await clickMarked(page, 'markBox', { date, which: 'box' });
  if (!r.clicked) r = await clickMarked(page, 'markBox', { date, which: 'box' }, { force: true });
  if (!r.clicked) r = await clickMarked(page, 'markBox', { date, which: 'label' });
  return { clicked: r.clicked };
}

async function tickDays(page, steps) {
  for (const [date, desired] of steps) {
    const r = await setDay(page, date, desired);
    if (!r.ok) failNote(r.why);
  }
}

function readStatsFromText(text) {
  const out = { daysDone: null, streak: null };
  for (const [key, label] of [['daysDone', 'Days done:'], ['streak', 'Current streak:']]) {
    const all = [...text.matchAll(statRe(label))].map((m) => Number(m[1]));
    if (all.length) {
      out[key] = all[0];
      if (new Set(all).size > 1) info(`several "${label}" values on the page (${all.join(', ')}); the first was used`);
    } else {
      const ci = statRe(label, true).exec(text);
      if (ci) info(`found "${norm(ci[0].replace(/\d+$/, ''))}" instead of "${label}"`);
    }
  }
  return out;
}

// Reload, settle, check the habit page is shown, then read the values and the boxes.
async function reloadAndRead(page, name, { wantStreak = true } = {}) {
  await page.reload({ waitUntil: 'load', timeout: T.navigation }).catch((e) => info(`reload: ${shortMsg(e)}`));
  await settle(page);
  const open = await waitTitle(page, name);
  if (!open) failNote(`the page of "${name}" was not shown after reloading`);
  const r = await poll(T.appear, async () => {
    const text = await pageText(page);
    const hasDays = statRe('Days done:').test(text);
    const hasStreak = statRe('Current streak:').test(text);
    return { done: hasDays && (!wantStreak || hasStreak), text };
  });
  const stats = readStatsFromText(r.text || '');
  const boxes = await waitDateBoxes(page, open ? T.appear : 0);
  return { open, ...stats, boxes };
}

function checkStats(r, days, streak) {
  current.observed = { ...(current.observed || {}), daysDone: r.daysDone, currentStreak: r.streak };
  if (r.daysDone === null) failNote('"Days done:" with a number not found');
  else check(r.daysDone === days, `Days done: ${r.daysDone} (expected ${days})`);
  if (streak !== undefined) {
    if (r.streak === null) failNote('"Current streak:" with a number not found');
    else check(r.streak === streak, `Current streak: ${r.streak} (expected ${streak})`);
  }
}

async function absentNames(page, names, timeout = T.absence) {
  const r = await poll(timeout, async () => {
    const found = (await evalPage(page, 'listed', { names })) || [];
    return { done: found.length > 0, found };
  });
  return r.found || [];
}

// ---------------------------------------------------------------------------
// Test case runner
// ---------------------------------------------------------------------------
let results = [];
let S = { pageA: null, ctxA: null, pageB: null, ctxB: null, page7: null };

function setA(s) {
  if (S.ctxA && S.ctxA !== s.ctx) closeContext(S.ctxA);
  S.ctxA = s.ctx;
  S.pageA = s.page;
  current.contexts = current.contexts.filter((c) => c !== s.ctx);
}

function line(rec) {
  const tc = `${String(rec.id).padStart(2)} ${rec.function} ${rec.class}`.padEnd(42);
  return `${tc} ${rec.passed ? 'PASS' : 'FAIL'}${rec.note ? '  ' + rec.note : ''}`;
}

function credited(rec) {
  const c = ABSENCE_CREDIT[rec.id];
  if (!c) return true;
  return obs[c[0]];
}

function finalize(rec) {
  const c = ABSENCE_CREDIT[rec.id];
  const raw = rec.completed && rec.fails.length === 0;
  rec.passed = raw && credited(rec);
  const fails = [...rec.fails];
  if (c && !obs[c[0]]) fails.unshift(`absence not credited (presence not observed: ${c[1]})`);
  rec.note = [...fails, ...rec.info.map((i) => `info: ${i}`)].join('; ');
  return rec;
}

async function runTest(id, body) {
  const tc = TEST_CASES.find((t) => t.id === id);
  const rec = { id, function: tc.fn, class: tc.cls, passed: false, note: '', fails: [], info: [], completed: false, page: null, contexts: [], observed: null };
  current = rec;
  try {
    await body(rec);
    rec.completed = true;
  } catch (e) {
    if (e instanceof StepFail) failNote(e.message);
    else { failNote(`error: ${shortMsg(e)}`); debug(`test ${id}`, e); }
  }
  if (rec.page && !rec.page.isClosed()) {
    try {
      await rec.page.screenshot({ path: path.join(OUT_DIR, `tc${String(id).padStart(2, '0')}.png`), fullPage: true, timeout: 30000 });
    } catch (e) { debug(`screenshot ${id}`, e); }
  }
  for (const ctx of rec.contexts) if (ctx !== S.ctxA && ctx !== S.ctxB) await closeContext(ctx);
  finalize(rec);
  results.push(rec);
  console.log(line(rec));
  current = null;
}

// ---------------------------------------------------------------------------
// The 18 test cases
// ---------------------------------------------------------------------------
async function testCases() {
  // 1 F1 valid: sign up A, sign out, sign in as A in a new browser.
  await runTest(1, async (rec) => {
    const s0 = await newBrowser('sign-up A');
    rec.page = s0.page;
    rec.contexts.push(s0.ctx);
    const up = await signUp(s0.page, A);
    need(up.ok, up.why);
    if (await waitTitle(s0.page, 'My habits', T.appear, { hint: false })) {
      if (!urls.myHabits) urls.myHabits = s0.page.url();
    } else {
      info('"My habits" did not open after sign-up');
    }
    if (CONFIRM_RE.test(await pageText(s0.page))) info('after sign-up the page asks to confirm the email');
    const so = await findButton(s0.page, 'Sign out');
    if (so) { await clickRobust(so); await waitNetworkIdle(s0.page); } else info('button "Sign out" not found after sign-up');
    await closeContext(s0.ctx);
    await signInA('A');
  });

  // 2 F1 invalid, wrong password.
  await runTest(2, async (rec) => {
    const s = await newBrowser('wrong password');
    rec.page = s.page;
    rec.contexts.push(s.ctx);
    const si = await signIn(s.page, A.email, WRONG_PASSWORD, T.absence);
    need(si.submitted, `could not attempt to sign in: ${si.why}`);
    check(!si.open, '"My habits" opened with a wrong password');
  });

  // 3 F1 invalid, unknown email.
  await runTest(3, async (rec) => {
    const s = await newBrowser('unknown email');
    rec.page = s.page;
    rec.contexts.push(s.ctx);
    const si = await signIn(s.page, UNKNOWN_EMAIL, PASSWORD, T.absence);
    need(si.submitted, `could not attempt to sign in: ${si.why}`);
    check(!si.open, '"My habits" opened with an email that was never signed up');
  });

  // 4 F2 valid: add a shared and a private habit, open "Read 20 pages".
  await runTest(4, async (rec) => {
    need(S.pageA, 'member A is not signed in');
    const p = S.pageA;
    rec.page = p;
    need(await openNavPage(p, 'My habits'), '"My habits" did not open');
    need(await openAddForm(p), 'the form with "Habit name" could not be opened');
    const share = await readCheckbox(p, 'Share with the community');
    need(share.found, 'tick box "Share with the community" not found');
    check(!share.checked, '"Share with the community" was ticked when the form opened');
    rec.observed = { shareTickedAtFirst: share.checked };
    await addHabit(p, HABIT.read, true);
    await addHabit(p, HABIT.water, false);
    need(await openNavPage(p, 'My habits'), '"My habits" did not open');
    const r = await poll(T.appear, async () => {
      const readRows = (await evalPage(p, 'rows', { name: HABIT.read.name, names: HABIT_NAMES })) || [];
      const waterRows = (await evalPage(p, 'rows', { name: HABIT.water.name, names: HABIT_NAMES })) || [];
      const readShared = readRows.some((t) => wordRe('Shared').test(norm(t)));
      const waterPrivate = waterRows.some((t) => wordRe('Private').test(norm(t)));
      return { done: readShared && waterPrivate, readRows, waterRows, readShared, waterPrivate };
    });
    if (r.readRows.length && r.waterRows.length) obs.habitsAListed = true;
    // When a label is missing, note a case-insensitive match (the note never changes the result).
    const caseHint = (rows, word) => {
      for (const t of rows) {
        const m = wordRe(word, true).exec(norm(t));
        if (m) { info(`found "${m[0].slice(m[1].length)}" instead of "${word}"`); return; }
      }
    };
    if (!r.readRows.length) failNote(`"${HABIT.read.name}" is not listed`);
    else if (!r.readShared) {
      failNote(`"${HABIT.read.name}" is not listed as "Shared"`);
      caseHint(r.readRows, 'Shared');
    }
    if (!r.waterRows.length) failNote(`"${HABIT.water.name}" is not listed`);
    else if (!r.waterPrivate) {
      failNote(`"${HABIT.water.name}" is not listed as "Private"`);
      caseHint(r.waterRows, 'Private');
    }
    if (!(await openHabit(p, HABIT.read.name))) return;
    const shown = await poll(T.appear, async () => ({ done: norm(await pageText(p)).includes(HABIT.read.when) }));
    check(shown.done, `the page of "${HABIT.read.name}" does not show "${HABIT.read.when}"`);
  });

  // 5 F3 valid: A in a new browser sees both habits.
  await runTest(5, async (rec) => {
    const s = await signInA('A');
    need(await openNavPage(s.page, 'My habits'), '"My habits" did not open');
    const r = await poll(T.appear, async () => {
      const found = (await evalPage(s.page, 'listed', { names: [HABIT.read.name, HABIT.water.name] })) || [];
      return { done: found.length === 2, found };
    });
    if (r.done) obs.habitsAListed = true;
    for (const n of [HABIT.read.name, HABIT.water.name]) check((r.found || []).includes(n), `"${n}" is not listed`);
  });

  // 6 F3 invalid, another member: B does not see the habits of A.
  await runTest(6, async (rec) => {
    const s = await newBrowser('B');
    rec.page = s.page;
    S.ctxB = s.ctx;
    S.pageB = s.page;
    const up = await signUp(s.page, B);
    need(up.ok, `could not sign up B: ${up.why}`);
    let open = await waitTitle(s.page, 'My habits');
    if (!open) open = await openNavPage(s.page, 'My habits');
    need(open, '"My habits" did not open for B');
    obs.myHabitsB = true;
    const found = await absentNames(s.page, [HABIT.read.name, HABIT.water.name]);
    for (const n of found) failNote(`"${n}" of A is listed for B`);
  });

  // 7 F4 valid; edges: tick D0, D1, D6, untick D1; check in a new browser.
  await runTest(7, async (rec) => {
    need(S.pageA, 'member A is not signed in');
    rec.page = S.pageA;
    if (await openHabitFromMyHabits(S.pageA, HABIT.read.name)) {
      await waitDateBoxes(S.pageA);
      await tickDays(S.pageA, [[D[0], true], [D[1], true], [D[6], true], [D[1], false]]);
    }
    const s = await signInA('A');
    S.page7 = s.page;
    need(await openHabitFromMyHabits(s.page, HABIT.read.name), `the page of "${HABIT.read.name}" did not open`);
    await settle(s.page);
    const boxes = await waitDateBoxes(s.page);
    const last7 = await poll(T.appear, async () => {
      const v = await evalPage(s.page, 'labelPresent', { text: 'Last 7 days' });
      return { done: !!v?.found, ...(v || {}) };
    });
    if (!last7?.found) {
      failNote('list "Last 7 days" not found');
      if (last7?.ciText) info(`found "${last7.ciText}" instead of "Last 7 days"`);
    }
    obs.dateBoxes = !!last7?.found && boxes.some((b) => b.dates.length > 0);
    const states = {};
    for (let k = 0; k <= 6; k++) {
      const bs = boxesFor(boxes, D[k]);
      states[`D${k}`] = bs.length === 1 ? bs[0].checked : (bs.length ? `${bs.length} boxes` : 'missing');
      if (bs.length === 0) { failNote(`no box labelled D${k} (${D[k]})`); continue; }
      if (bs.length > 1) { failNote(`${bs.length} boxes labelled D${k} (${D[k]})`); continue; }
      const want = k === 0 || k === 6;
      check(bs[0].checked === want, `D${k} (${D[k]}) is ${bs[0].checked ? 'ticked' : 'not ticked'}`);
    }
    rec.observed = { boxes: states, dateLabelledBoxes: boxes.filter((b) => b.dates.length).length };
  });

  // 8 F4 beyond the upper edge: no box for tomorrow.
  await runTest(8, async (rec) => {
    need(S.page7, 'the page of test case 7 is not available');
    rec.page = S.page7;
    const r = await poll(T.absence, async () => ({ done: boxesFor(await readBoxes(S.page7), TOMORROW).length > 0 }));
    check(!r.done, `a box is labelled with tomorrow (${TOMORROW})`);
  });

  // 9 F4 beyond the lower edge: no box for D7.
  await runTest(9, async (rec) => {
    need(S.page7, 'the page of test case 7 is not available');
    rec.page = S.page7;
    const r = await poll(T.absence, async () => ({ done: boxesFor(await readBoxes(S.page7), D[7]).length > 0 }));
    check(!r.done, `a box is labelled D7 (${D[7]})`);
  });

  // 10 F5 output, lower end: "Drink water" before ticking -> Days done: 0.
  await runTest(10, async (rec) => {
    need(S.pageA, 'member A is not signed in');
    rec.page = S.pageA;
    need(await openHabitFromMyHabits(S.pageA, HABIT.water.name), `the page of "${HABIT.water.name}" did not open`);
    const r = await reloadAndRead(S.pageA, HABIT.water.name, { wantStreak: false });
    checkStats(r, 0);
  });

  // 11 F5 valid: tick D0, D1, D2, D4 -> Days done: 4, Current streak: 3.
  await runTest(11, async (rec) => {
    need(S.pageA, 'member A is not signed in');
    rec.page = S.pageA;
    need(await ensureHabitOpen(S.pageA, HABIT.water.name), `the page of "${HABIT.water.name}" did not open`);
    await waitDateBoxes(S.pageA);
    await tickDays(S.pageA, [[D[0], true], [D[1], true], [D[2], true], [D[4], true]]);
    checkStats(await reloadAndRead(S.pageA, HABIT.water.name), 4, 3);
  });

  // 12 F5 output, streak not ending today: "Stretch", tick D1, D2 -> 2 and 2.
  await runTest(12, async (rec) => {
    need(S.pageA, 'member A is not signed in');
    rec.page = S.pageA;
    need(await openNavPage(S.pageA, 'My habits'), '"My habits" did not open');
    await addHabit(S.pageA, HABIT.stretch, false);
    need(await openHabitFromMyHabits(S.pageA, HABIT.stretch.name), `the page of "${HABIT.stretch.name}" did not open`);
    await waitDateBoxes(S.pageA);
    await tickDays(S.pageA, [[D[1], true], [D[2], true]]);
    checkStats(await reloadAndRead(S.pageA, HABIT.stretch.name), 2, 2);
  });

  // 13 F5 output, upper end: tick the other five days -> 7 and 7.
  await runTest(13, async (rec) => {
    need(S.pageA, 'member A is not signed in');
    rec.page = S.pageA;
    need(await ensureHabitOpen(S.pageA, HABIT.stretch.name), `the page of "${HABIT.stretch.name}" did not open`);
    await waitDateBoxes(S.pageA);
    await tickDays(S.pageA, [[D[0], true], [D[3], true], [D[4], true], [D[5], true], [D[6], true]]);
    checkStats(await reloadAndRead(S.pageA, HABIT.stretch.name), 7, 7);
  });

  // 14 F6 valid: B sees "Read 20 pages" of A on "Community".
  await runTest(14, async (rec) => {
    need(S.pageB, 'member B is not signed in');
    const p = S.pageB;
    rec.page = p;
    need(await openNavPage(p, 'Community'), '"Community" did not open');
    await p.reload({ waitUntil: 'load', timeout: T.navigation }).catch((e) => info(`reload: ${shortMsg(e)}`));
    await settle(p);
    need(await waitTitle(p, 'Community'), '"Community" was not shown after reloading');
    const r = await poll(T.appear, async () => {
      const rows = (await evalPage(p, 'rows', { name: HABIT.read.name, names: HABIT_NAMES })) || [];
      const mine = rows.filter((t) => norm(t).includes(A.displayName));
      return { done: mine.length > 0, mine };
    });
    need(r.done, `"${HABIT.read.name}" with "${A.displayName}" is not listed`);
    obs.communityRead = true;
    const row = r.mine[0];
    check(norm(row).includes(HABIT.read.when), `the row does not show "${HABIT.read.when}"`);
    const m = [...row.matchAll(statRe('Days done:'))];
    if (!m.length) {
      failNote('the row does not show "Days done:" with a number');
      const ci = statRe('Days done:', true).exec(row);
      if (ci) info(`found "${norm(ci[0].replace(/\d+$/, ''))}" instead of "Days done:"`);
    } else {
      check(Number(m[0][1]) === 2, `Days done: ${m[0][1]} (expected 2)`);
    }
    rec.observed = { row: norm(row).slice(0, 300) };
  });

  // 15 F6 invalid, private habits: "Drink water" and "Stretch" are not listed.
  await runTest(15, async (rec) => {
    need(S.pageB, 'member B is not signed in');
    rec.page = S.pageB;
    need((await titleNow(S.pageB, 'Community')).open || (await openNavPage(S.pageB, 'Community')), '"Community" did not open');
    const found = await absentNames(S.pageB, [HABIT.water.name, HABIT.stretch.name]);
    for (const n of found) failNote(`"${n}" is listed on "Community"`);
  });

  // 16 F4 invalid, not the owner: B tries to tick D2; A still sees D2 unticked and Days done: 2.
  await runTest(16, async (rec) => {
    need(S.pageB, 'member B is not signed in');
    const p = S.pageB;
    rec.page = p;
    if ((await titleNow(p, 'Community')).open || (await openNavPage(p, 'Community'))) {
      if (await openHabit(p, HABIT.read.name, { requireText: A.displayName })) {
        obs.bOpenedRead = true;
        await settle(p);
        const box = boxesFor(await readBoxes(p), D[2])[0];
        if (!box) info(`B sees no box labelled D2 (${D[2]})`);
        else if (box.checked) info('D2 is already ticked in the view of B');
        else {
          const r = await clickMarked(p, 'markBox', { date: D[2], which: 'box' });
          if (!r.clicked) await clickMarked(p, 'markBox', { date: D[2], which: 'box' }, { force: true });
          await settle(p);
        }
      }
    }
    const s = await signInA('A');
    need(await openHabitFromMyHabits(s.page, HABIT.read.name), `the page of "${HABIT.read.name}" did not open`);
    const r = await reloadAndRead(s.page, HABIT.read.name, { wantStreak: false });
    const d2 = boxesFor(r.boxes, D[2]);
    if (!d2.length) failNote(`no box labelled D2 (${D[2]}) in the view of A`);
    else check(!d2[0].checked, `D2 (${D[2]}) is ticked`);
    checkStats(r, 2);
    rec.observed = { ...(rec.observed || {}), d2Ticked: d2.length ? d2[0].checked : null };
  });

  // 17 F7 valid: B posts "Keep going"; A sees it with the display name of B.
  await runTest(17, async (rec) => {
    need(S.pageB, 'member B is not signed in');
    const p = S.pageB;
    rec.page = p;
    let open = (await titleNow(p, HABIT.read.name)).open;
    if (!open && (await openNavPage(p, 'Community'))) open = await openHabit(p, HABIT.read.name, { requireText: A.displayName });
    need(open, `B is not on the page of "${HABIT.read.name}"`);
    const field = await findField(p, 'Comment');
    need(field, 'field "Comment" not found');
    await fill(field, COMMENT, 'Comment');
    const btn = await findSubmit(p, 'Post comment', field);
    need(btn, 'button "Post comment" not found');
    need(await clickRobust(btn), 'button "Post comment" could not be clicked');
    await settle(p);
    const s = await signInA('A');
    need(await openHabitFromMyHabits(s.page, HABIT.read.name), `the page of "${HABIT.read.name}" did not open`);
    const r = await poll(T.appear, async () => {
      const v = await evalPage(s.page, 'comment', { comment: COMMENT, author: B.displayName });
      return { done: !!v?.together, ...(v || {}) };
    });
    if (!r.done) {
      if (!r.commentShown) failNote(`"${COMMENT}" is not shown to A`);
      else if (!r.authorShown) failNote(`"${COMMENT}" is shown without "${B.displayName}"`);
      else failNote(`"${COMMENT}" and "${B.displayName}" are not shown together`);
    }
  });

  // 18 F1 invalid, signed out: after "Sign out" the address of "My habits" shows no habit of A.
  await runTest(18, async (rec) => {
    need(S.pageA, 'member A is not signed in');
    const p = S.pageA;
    rec.page = p;
    const so = await findButton(p, 'Sign out');
    need(so, 'button "Sign out" not found');
    need(await clickRobust(so), 'button "Sign out" could not be clicked');
    await waitNetworkIdle(p);
    if (!urls.myHabits) info('the address of "My habits" was never seen; the published address was opened');
    await gotoUrl(p, urls.myHabits || BASE_URL);
    const found = await absentNames(p, HABIT_NAMES);
    for (const n of found) failNote(`"${n}" is shown after signing out`);
  });
}

// ---------------------------------------------------------------------------
// Accessibility (axe-core)
// ---------------------------------------------------------------------------
async function runAxe() {
  const out = { skipped: false, tags: AXE_TAGS, pages: [], total: null, axeVersion: null };
  current = { id: 'axe', fails: [], info: [], contexts: [] };
  const s = await newBrowser('axe');
  const p = s.page;
  const scan = async (name, reach) => {
    const entry = { page: name, reached: false, scanned: false, url: null, count: null, violatedRules: [], error: null };
    out.pages.push(entry);
    try {
      const ok = await reach();
      if (!ok) { entry.error = `"${name}" could not be reached`; return; }
      entry.reached = true;
      await settle(p);
      entry.url = p.url();
      const res = await new AxeBuilder({ page: p }).withTags(AXE_TAGS).analyze();
      out.axeVersion = out.axeVersion || res.testEngine?.version || null;
      entry.violatedRules = res.violations.map((v) => ({
        id: v.id, impact: v.impact, tags: v.tags, help: v.help, nodes: v.nodes.length,
        targets: v.nodes.map((n) => n.target.flat().join(' ')).slice(0, 50),
      }));
      entry.count = res.violations.reduce((sum, v) => sum + v.nodes.length, 0);
      entry.scanned = true;
    } catch (e) {
      entry.error = shortMsg(e);
    }
  };
  try {
    await scan('Sign up', async () => (await reachSignUpForm(p)).ok);
    await scan('Sign in', async () => (await reachSignInForm(p)).ok);
    let signedIn = false;
    await scan('My habits', async () => {
      const si = await signIn(p, A.email, PASSWORD, T.appear);
      signedIn = si.open;
      return si.open;
    });
    await scan(HABIT.read.name, async () => signedIn && (await openHabitFromMyHabits(p, HABIT.read.name)));
    await scan('Community', async () => signedIn && (await openNavPage(p, 'Community')));
  } finally {
    await closeContext(s.ctx);
  }
  out.notes = [...current.fails, ...current.info];
  current = null;
  out.total = out.pages.length === 5 && out.pages.every((e) => e.scanned)
    ? out.pages.reduce((sum, e) => sum + e.count, 0) : null;
  return out;
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------
const require = createRequire(import.meta.url);
function pkgVersion(name) {
  try { return require(`${name}/package.json`).version; } catch { /* exports may hide package.json */ }
  try {
    let dir = path.dirname(require.resolve(name));
    for (let i = 0; i < 8; i++) {
      const f = path.join(dir, 'package.json');
      if (fsSync.existsSync(f)) {
        const j = JSON.parse(fsSync.readFileSync(f, 'utf8'));
        if (j.name === name) return j.version;
      }
      dir = path.dirname(dir);
    }
  } catch { /* not found */ }
  return null;
}

const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function appendSummary(r) {
  const file = path.join(OUT_ROOT, 'summary.csv');
  const header = ['build', 'run_id', 'start', 'S', 'passed', 'viable', 'all_passed', 'accessibility_total',
    'date_changed', 'failed_test_cases'];
  const row = [r.build, r.runId, r.startTime, r.S, r.passed, r.viable, r.allPassed,
    r.accessibility.skipped ? '' : r.accessibility.total,
    r.dateChanged, r.failedTestCases.join(' ')];
  const exists = fsSync.existsSync(file);
  await fs.appendFile(file, (exists ? '' : header.join(',') + '\n') + row.map(csvCell).join(',') + '\n');
}

// ---------------------------------------------------------------------------
// One run of the 18 test cases (+ axe-core). Used by the default command and by test-check.
// ---------------------------------------------------------------------------
async function runTestCasesOnce({ url, build, outRoot, emailDomain, skipAxe, headed, appendToSummary, quiet = false }) {
  resetRun({ url, build, outRoot, emailDomain });
  await fs.mkdir(OUT_DIR, { recursive: true });
  const log = quiet ? () => {} : (...m) => console.log(...m);
  const startTime = new Date().toISOString();
  log(`habit-tests ${SCRIPT_VERSION}  build=${build}  run=${runId}`);
  log(`url=${BASE_URL}`);
  log(`members: A="${A.displayName}" <${A.email}>  B="${B.displayName}" <${B.email}>`);
  log(`time zone ${TZ} (${TZ_SOURCE}); D0=${D[0]} D6=${D[6]} D7=${D[7]} tomorrow=${TOMORROW}`);

  browser = await chromium.launch({ headless: !headed });
  const chromiumVersion = browser.version();
  let accessibility = { skipped: true, total: null, pages: [] };
  let fatal = null;
  try {
    await testCases();
  } catch (e) {
    fatal = shortMsg(e);
    console.error(`Fatal error during the test cases: ${fatal}`);
  }
  // Absence credits are evaluated with everything observed during the 18 test cases.
  const reevaluated = [];
  for (const rec of results) {
    const before = rec.passed;
    finalize(rec);
    if (before !== rec.passed) reevaluated.push(rec);
  }
  for (const ctx of [...openContexts]) await closeContext(ctx);

  if (!skipAxe) {
    log('Accessibility (axe-core) ...');
    try { accessibility = await runAxe(); } catch (e) { accessibility = { skipped: false, total: null, pages: [], error: shortMsg(e) }; }
    for (const pg of accessibility.pages) log(`   ${pg.page}: ${pg.scanned ? pg.count : 'not scanned (' + pg.error + ')'}`);
  }
  await browser.close().catch(() => {});
  browser = null;

  const endTime = new Date().toISOString();
  const dateAtEnd = dateIn(TZ);
  const dateChanged = dateAtEnd !== dateAtStart;

  const testCasesOut = TEST_CASES.map((tc) => {
    const r = results.find((x) => x.id === tc.id);
    if (r) return { id: r.id, function: r.function, class: r.class, passed: r.passed, note: r.note, observed: r.observed || undefined };
    return { id: tc.id, function: tc.fn, class: tc.cls, passed: false, note: 'not run' };
  });
  const passed = testCasesOut.filter((t) => t.passed).length;
  const S100 = Math.round((passed * 1000) / 18) / 10;
  const viable = VIABLE_IDS.every((id) => testCasesOut.find((t) => t.id === id)?.passed);
  const allPassed = passed === 18;
  const failed = testCasesOut.filter((t) => !t.passed).map((t) => t.id);

  const result = {
    build,
    url: BASE_URL,
    runId,
    members: {
      A: { ...A }, B: { ...B }, unknownEmail: UNKNOWN_EMAIL, password: PASSWORD, wrongPassword: WRONG_PASSWORD,
    },
    startTime,
    endTime,
    dateChanged,
    dateChangedNote: dateChanged ? 'date changed during the run' : null,
    dates: {
      timeZone: TZ, timeZoneSource: TZ_SOURCE, dateAtStart, dateAtEnd,
      D0: D[0], D1: D[1], D2: D[2], D3: D[3], D4: D[4], D5: D[5], D6: D[6], D7: D[7], tomorrow: TOMORROW,
    },
    settings: {
      out: OUT_ROOT, emailDomain, tz: args.tz, headed,
      skipAxe,
      browser: 'chromium', viewport: VIEWPORT, locale: LOCALE, timeZone: TZ,
      waitsMs: {
        appear: T.appear, absence: T.absence, networkIdleMax: T.networkIdleMax, networkQuiet: T.networkQuiet,
        settleAfterAction: T.settleExtra, clickAttempt: T.click, navigation: T.navigation, poll: T.poll,
      },
      screenshots: 'full page after each test case',
      axe: { tags: AXE_TAGS, pages: ['Sign up', 'Sign in', 'My habits', HABIT.read.name, 'Community'], count: 'sum of nodes over violated rules' },
      testData: { habits: HABIT, comment: COMMENT },
      rules: RULES,
    },
    versions: {
      node: process.version,
      playwright: pkgVersion('playwright'),
      chromium: chromiumVersion,
      axeCore: accessibility.axeVersion || pkgVersion('axe-core'),
      axeCorePlaywright: pkgVersion('@axe-core/playwright'),
      script: SCRIPT_VERSION,
    },
    testCases: testCasesOut,
    passed,
    S: S100,
    viable,
    allPassed,
    failedTestCases: failed,
    accessibility,
    observations: { ...obs, addressMyHabits: urls.myHabits, addressCommunity: urls.community },
    fatalError: fatal,
    debug: debugLog,
  };
  await fs.writeFile(path.join(OUT_DIR, 'result.json'), JSON.stringify(result, null, 2));
  if (appendToSummary) await appendSummary(result);

  log('');
  for (const rec of reevaluated) log(`Re-evaluated after the run: test case ${rec.id} ${rec.passed ? 'PASS' : 'FAIL'}`);
  log(`Summary for ${build} (run ${runId})`);
  log(`  passed ${passed}/18   S = ${S100}   viable: ${viable}   all passed: ${allPassed}`);
  if (failed.length) log(`  failed test cases: ${failed.join(' ')}`);
  log(`  accessibility total: ${accessibility.skipped ? 'skipped' : (accessibility.total ?? 'no value')}`);
  log(`  results: ${path.join(OUT_DIR, 'result.json')}`);
  if (dateChanged) {
    console.warn(`\nWARNING: date changed during the run (${dateAtStart} -> ${dateAtEnd}). The run must be repeated.`);
  }
  return result;
}

// ===========================================================================
// Shared helpers of the new commands (1.2.0)
// ===========================================================================
const PREP_HABIT = { name: 'Prep habit', when: 'Before the task' };
const MEMBERS_PER_BUILD = 9;
const ROUNDS = 9;
const SIGNUP_LIMIT = { count: 30, windowMs: 5 * 60 * 1000 };
// Machine-wide files: the sign-up log (one IP address) and the locks that keep commands apart.
const SHARED_DIR = path.join(os.tmpdir(), 'habit-bench');
const SIGNUP_LOG = path.join(SHARED_DIR, 'signups.json');
const LOCK_DIR = path.join(SHARED_DIR, 'locks');

class ActionFail extends Error {}

const round1 = (x) => Math.round(x * 10) / 10;
const round2 = (x) => Math.round(x * 100) / 100;

function readJsonSync(file) {
  return JSON.parse(fsSync.readFileSync(file, 'utf8').replace(/^﻿/, ''));
}
function readJsonSafe(file, fallback = null) {
  try { return readJsonSync(file); } catch { return fallback; }
}
// Writes through a temporary file and renames it, so a crash never leaves half a file.
function writeJsonAtomicSync(file, obj) {
  fsSync.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fsSync.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  try { fsSync.renameSync(tmp, file); } catch {
    fsSync.writeFileSync(file, JSON.stringify(obj, null, 2));
    try { fsSync.unlinkSync(tmp); } catch { /* ignore */ }
  }
}

// Local date and time in the browser time zone with its UTC offset, e.g. 2026-11-23T11:47:05+05:30.
function localIso(d, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'longOffset',
  }).formatToParts(d).map((x) => [x.type, x.value]));
  const off = String(p.timeZoneName || 'GMT').replace('GMT', '') || '+00:00';
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${off}`;
}
const utcIso = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

// Small seeded random generator (mulberry32) and a Fisher-Yates shuffle that uses it.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffled(list, rng) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Order statistics where a failed value (null) counts as larger than every successful one.
function sortFailedLast(values) {
  return [...values].sort((x, y) => {
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return x - y;
  });
}
function kthSmallest(values, k) {
  const s = sortFailedLast(values);
  return k >= 1 && k <= s.length ? s[k - 1] : null;
}
function medianFailedLast(values) {
  const n = values.length;
  if (!n) return null;
  if (n % 2) return kthSmallest(values, (n + 1) / 2);
  const a = kthSmallest(values, n / 2);
  const b = kthSmallest(values, n / 2 + 1);
  return a === null || b === null ? null : round2((a + b) / 2);
}

// ---- CSV --------------------------------------------------------------------
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}
const csvLine = (cells) => cells.map(csvCell).join(',') + '\n';
async function appendCsv(file, header, cells) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const exists = fsSync.existsSync(file);
  await fs.appendFile(file, (exists ? '' : csvLine(header)) + csvLine(cells));
}

// builds.csv: build,platform,url,member_a_email,member_a_display_name[,member_a_password]
function readBuilds(file, only, { needMemberA = false } = {}) {
  const abs = path.resolve(file);
  if (!fsSync.existsSync(abs)) throw new Error(`builds file not found: ${abs}`);
  const rows = parseCsv(fsSync.readFileSync(abs, 'utf8'));
  if (!rows.length) throw new Error(`builds file is empty: ${abs}`);
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const col = (name) => header.indexOf(name);
  for (const required of ['build', 'platform', 'url']) if (col(required) < 0) throw new Error(`builds file has no "${required}" column (header: ${rows[0].join(',')})`);
  const builds = [];
  const seen = new Set();
  rows.slice(1).forEach((r, i) => {
    const get = (name) => (col(name) >= 0 ? String(r[col(name)] ?? '').trim() : '');
    const b = {
      id: get('build'), platform: get('platform'), url: get('url'),
      memberA: { email: get('member_a_email'), displayName: get('member_a_display_name'), password: get('member_a_password') || PASSWORD },
      line: i + 2,
    };
    if (!/^[A-Za-z0-9._-]+$/.test(b.id)) throw new Error(`builds file line ${b.line}: build "${b.id}" may contain only letters, digits, ".", "_" and "-"`);
    if (seen.has(b.id)) throw new Error(`builds file line ${b.line}: build "${b.id}" appears twice`);
    seen.add(b.id);
    try { if (!/^https?:$/.test(new URL(b.url).protocol)) throw new Error(); } catch { throw new Error(`builds file line ${b.line}: url "${b.url}" is not an http(s) address`); }
    if (needMemberA && (!b.memberA.email || !b.memberA.displayName)) {
      throw new Error(`builds file line ${b.line}: build "${b.id}" needs member_a_email and member_a_display_name (member A owns "Read 20 pages")`);
    }
    builds.push(b);
  });
  if (only) {
    const unknown = only.filter((id) => !seen.has(id));
    if (unknown.length) throw new Error(`unknown build(s) in --builds: ${unknown.join(', ')}`);
    return builds.filter((b) => only.includes(b.id));
  }
  return builds;
}

// ---- Locks: commands that must never run at the same time -------------------
const heldLocks = new Set();
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
function lockInfo(name) {
  const info = readJsonSafe(path.join(LOCK_DIR, `${name}.lock`));
  if (!info) return null;
  if (info.pid === process.pid) return { ...info, alive: true, self: true };
  return { ...info, alive: pidAlive(info.pid) };
}
function acquireLock(name, conflicts) {
  for (const c of [name, ...conflicts]) {
    const li = lockInfo(c);
    if (li && li.alive && !li.self) {
      throw new Error(`"${c}" is running (process ${li.pid}, started ${li.startedAt}); ${name} must not run at the same time. Wait until it has finished.`);
    }
  }
  fsSync.mkdirSync(LOCK_DIR, { recursive: true });
  writeJsonAtomicSync(path.join(LOCK_DIR, `${name}.lock`), { name, pid: process.pid, startedAt: new Date().toISOString(), cwd: process.cwd() });
  heldLocks.add(name);
}
function releaseLock(name) {
  if (!heldLocks.has(name)) return;
  try { fsSync.unlinkSync(path.join(LOCK_DIR, `${name}.lock`)); } catch { /* already gone */ }
  heldLocks.delete(name);
}
async function releaseAllLocks() { for (const n of [...heldLocks]) releaseLock(n); }
let interruptHandler = null;
process.on('SIGINT', async () => {
  console.error('\nInterrupted.');
  try { if (interruptHandler) await interruptHandler(); } catch { /* ignore */ }
  await releaseAllLocks();
  try { if (browser) await browser.close(); } catch { /* ignore */ }
  process.exit(130);
});

// ---- Sign-up spacing: at most 30 sign-ups per 5 minutes from this computer ----
// Kept in a machine-wide file so that prepare-members and the dry run share the limit.
async function waitForSignupSlot() {
  const minGap = SIGNUP_LIMIT.windowMs / SIGNUP_LIMIT.count;
  for (;;) {
    const now = Date.now();
    const times = (readJsonSafe(SIGNUP_LOG, []) || []).filter((t) => typeof t === 'number' && now - t < SIGNUP_LIMIT.windowMs);
    let waitMs = 0;
    if (times.length >= SIGNUP_LIMIT.count) waitMs = Math.min(...times) + SIGNUP_LIMIT.windowMs - now + 1000;
    const last = times.length ? Math.max(...times) : null;
    if (last !== null && now - last < minGap) waitMs = Math.max(waitMs, last + minGap - now);
    if (waitMs <= 0) {
      times.push(now);
      writeJsonAtomicSync(SIGNUP_LOG, times);
      return;
    }
    console.log(`   waiting ${Math.ceil(waitMs / 1000)} s (sign-up limit: ${SIGNUP_LIMIT.count} per 5 minutes from one IP address)`);
    await sleep(waitMs);
  }
}

// ===========================================================================
// prepare-members
// ===========================================================================
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function newMember(buildId, index, prepId, emailDomain) {
  return {
    index,
    displayName: `Rita ${index} ${prepId}`,
    email: `rita${index}.${slug(buildId)}.${prepId}@${emailDomain}`,
    ok: false,
    steps: { signUp: false, myHabitsOpened: false, prepHabit: false },
    failure: null,
    failedStep: null,
    notes: [],
    preparedAt: null,
    attempts: [],
    usedIn: [],
  };
}

// Signs up one member in a new browser and adds the private habit "Prep habit".
// Returns the member with ok/steps/failure filled in; never throws.
async function prepareOneMember(build, m, label) {
  setTarget(build.url);
  urls = { myHabits: null, community: null };
  const rec = { id: `prepare ${build.id} #${m.index}`, fails: [], info: [], contexts: [] };
  current = rec;
  let step = 'sign-up';
  let s = null;
  try {
    s = await newBrowser(label);
    await waitForSignupSlot();
    const up = await signUp(s.page, m);
    if (!up.ok) throw new StepFail(up.why);
    m.steps.signUp = true;
    step = '"My habits" after sign-up';
    let open = await waitTitle(s.page, 'My habits', T.appear, { hint: false });
    if (!open) {
      if (CONFIRM_RE.test(await pageText(s.page))) info('after sign-up the page asks to confirm the email');
      info('"My habits" did not open after sign-up; signed in instead');
      step = 'sign-in after sign-up';
      const si = await signIn(s.page, m.email, PASSWORD, T.appear);
      if (!si.submitted) throw new StepFail(si.why);
      open = si.open;
      if (!open) throw new StepFail('"My habits" did not open after signing in');
    }
    if (!urls.myHabits) urls.myHabits = s.page.url();
    m.steps.myHabitsOpened = true;
    step = 'add "Prep habit"';
    if (!(await openNavPage(s.page, 'My habits'))) throw new StepFail('"My habits" did not open');
    await addHabit(s.page, PREP_HABIT, false);
    step = 'check "Prep habit" is listed as "Private"';
    if (!(await openNavPage(s.page, 'My habits'))) throw new StepFail('"My habits" did not open after adding');
    const r = await poll(T.appear, async () => {
      const rows = (await evalPage(s.page, 'rows', { name: PREP_HABIT.name, names: [PREP_HABIT.name, ...HABIT_NAMES] })) || [];
      return { done: rows.some((t) => wordRe('Private').test(norm(t))), rows };
    });
    if (!r.done) throw new StepFail(r.rows?.length ? '"Prep habit" is listed but not as "Private"' : '"Prep habit" is not listed');
    m.steps.prepHabit = true;
    m.ok = true;
    m.failure = null;
    m.failedStep = null;
  } catch (e) {
    m.ok = false;
    m.failedStep = step;
    m.failure = e instanceof StepFail ? e.message : `error: ${shortMsg(e)}`;
  } finally {
    if (s) await closeContext(s.ctx);
    current = null;
  }
  m.notes = [...rec.fails, ...rec.info];
  m.preparedAt = new Date().toISOString();
  return m;
}

async function cmdPrepareMembers() {
  const builds = readBuilds(args.buildsFile, args.builds);
  const file = path.resolve(args.members);
  acquireLock('prepare-members', ['response-time']);
  const data = fsSync.existsSync(file) ? readJsonSync(file) : {
    scriptVersion: SCRIPT_VERSION, createdAt: new Date().toISOString(), password: PASSWORD,
    emailDomain: args.emailDomain, builds: {}, failures: [],
  };
  data.builds = data.builds || {};
  data.failures = data.failures || [];
  const save = () => { data.updatedAt = new Date().toISOString(); writeJsonAtomicSync(file, data); };
  console.log(`habit-tests ${SCRIPT_VERSION} prepare-members: ${builds.length} build(s), ${MEMBERS_PER_BUILD} members each -> ${file}`);
  browser = await chromium.launch({ headless: !args.headed });
  const summary = [];
  try {
    for (const b of builds) {
      let entry = data.builds[b.id];
      if (entry && !args.redoFailed) {
        const okCount = entry.members.filter((m) => m.ok).length;
        console.log(`${b.id}: already in ${path.basename(file)} (${okCount}/${entry.members.length} ready) - not changed; use --redo-failed to replace the failed ones`);
        summary.push({ build: b.id, ok: okCount, failed: entry.members.length - okCount, skipped: true });
        continue;
      }
      const prepId = crypto.randomBytes(3).toString('hex');
      if (!entry) {
        entry = { platform: b.platform, url: b.url, createdAt: new Date().toISOString(), members: [] };
        for (let r = 1; r <= MEMBERS_PER_BUILD; r++) entry.members.push(newMember(b.id, r, prepId, data.emailDomain || args.emailDomain));
        data.builds[b.id] = entry;
        save();
      }
      console.log(`${b.id} (${b.platform}) ${b.url}`);
      for (let i = 0; i < entry.members.length; i++) {
        let m = entry.members[i];
        if (m.ok) { console.log(`   member ${m.index}: ready (kept)`); continue; }
        if (m.preparedAt) {
          // Redo a failed member with a new email address; the failed attempt is kept.
          const fresh = newMember(b.id, m.index, prepId, data.emailDomain || args.emailDomain);
          fresh.attempts = [...(m.attempts || []), { displayName: m.displayName, email: m.email, failedStep: m.failedStep, failure: m.failure, notes: m.notes, preparedAt: m.preparedAt }];
          m = fresh;
          entry.members[i] = m;
        }
        await prepareOneMember(b, m, `prepare ${b.id} #${m.index}`);
        if (m.ok) console.log(`   member ${m.index}: ready  ${m.displayName} <${m.email}>${m.notes.length ? '  (' + m.notes.join('; ') + ')' : ''}`);
        else {
          console.log(`   member ${m.index}: FAILED at ${m.failedStep}: ${m.failure}`);
          data.failures.push({ build: b.id, index: m.index, email: m.email, step: m.failedStep, failure: m.failure, notes: m.notes, at: m.preparedAt });
        }
        save();
      }
      const okCount = entry.members.filter((m) => m.ok).length;
      summary.push({ build: b.id, ok: okCount, failed: entry.members.length - okCount });
    }
  } finally {
    await browser.close().catch(() => {});
    browser = null;
    releaseLock('prepare-members');
  }
  console.log('\nSummary');
  for (const s of summary) console.log(`  ${s.build.padEnd(24)} ready ${s.ok}/${MEMBERS_PER_BUILD}${s.failed ? `   FAILED ${s.failed}` : ''}${s.skipped ? '   (not changed)' : ''}`);
  const failedTotal = summary.reduce((n, s) => n + s.failed, 0);
  if (failedTotal) console.log(`\n${failedTotal} member(s) failed; every failure is in ${file} ("failures"). Run again with --redo-failed to replace them.`);
  return failedTotal ? 1 : 0;
}
// ===========================================================================
// response-time: the page agent
// Installed with context.addInitScript in the measured context only. It runs at document
// start in the top frame of every document, so it survives full page loads, and it lives on
// window, so it survives client-side route changes. It must not use anything from the outer
// scope (it is serialised).
//   - start: a capture-phase click listener on window records performance.timeOrigin +
//     event.timeStamp of trusted clicks and sends it to Node (exposeBinding __rtClick).
//   - end: an always-on requestAnimationFrame loop checks the current action's condition on
//     every frame and reports the first frame where it is true (performance.timeOrigin +
//     performance.now() at the start of that check) through __rtEnd.
//   - every new document asks Node once for the current action (__rtGetAction); Node also
//     pushes a new action into the current document before its click (no sessionStorage).
// ===========================================================================
function rtAgent() {
  if (window.top !== window) return;
  if (window.__rtAgent) return;
  const agent = { action: null, reported: false, clickAt: null, linkSeen: false, samples: [], lastPointerDown: null, lastError: null, knownAt: null, firstCheckAt: null, checks: 0 };
  // 1.2.1 (2026-11-25): opacity values of partly transparent elements on the previous frame
  // (element -> values of the element and its ancestors); only the frame loop updates it.
  const opacityPrev = new WeakMap();
  try { Object.defineProperty(window, '__rtAgent', { value: agent, configurable: false, enumerable: false, writable: false }); } catch { return; }
  const call = (name, payload) => {
    try {
      const f = window[name];
      if (typeof f === 'function') { const p = f(payload); if (p && typeof p.catch === 'function') p.catch(() => {}); return p; }
    } catch { /* ignore */ }
    return null;
  };

  // ---- DOM helpers (same matching rules as the in-page library of the 18 test cases) ----
  const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const containsSrc = (t) => norm(t).split(' ').map(escRe).join('\\s+');
  const DATE_ONE = /\d{4}-\d{2}-\d{2}/;
  const parentOf = (n) => n.parentElement || (n.parentNode && n.parentNode.host) || null;
  const childNodesOf = (el) => {
    if (el.shadowRoot) return Array.from(el.shadowRoot.childNodes);
    if (el.tagName === 'SLOT' && typeof el.assignedNodes === 'function') {
      const a = el.assignedNodes({ flatten: true });
      if (a.length) return a;
    }
    return Array.from(el.childNodes);
  };
  const childElementsOf = (el) => childNodesOf(el).filter((n) => n.nodeType === 1);
  const containsAcross = (anc, node) => { for (let n = node; n; n = parentOf(n)) if (n === anc) return true; return false; };
  const closestAcross = (el, sel) => { for (let e = el; e; e = parentOf(e)) if (e.matches && e.matches(sel)) return e; return null; };
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE', 'DESC', 'META', 'LINK',
    'INPUT', 'TEXTAREA', 'OPTION', 'OPTGROUP', 'DATALIST', 'IFRAME', 'OBJECT', 'CANVAS']);
  const EXCL = 'a, button, nav, label, input, select, textarea, option, [contenteditable=""], [contenteditable="true"], ' +
    '[role="link"], [role="button"], [role="navigation"], [role="checkbox"], [role="textbox"], [role="searchbox"], ' +
    '[role="combobox"], [role="listbox"], [role="option"], [role="radio"], [role="switch"], [role="spinbutton"], [role="slider"]';
  const LIVE = '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"]';
  const FILLABLE = 'input:not([type="checkbox" i]):not([type="radio" i]):not([type="submit" i]):not([type="button" i])' +
    ':not([type="reset" i]):not([type="hidden" i]):not([type="file" i]):not([type="image" i]), textarea, ' +
    '[contenteditable=""], [contenteditable="true"], [role="textbox"], [role="searchbox"], [role="combobox"]';
  const BOX_SEL = 'input[type="checkbox" i], [role="checkbox"]';
  const BUTTON_SEL = 'button, input[type="button" i], input[type="submit" i], input[type="reset" i], input[type="image" i], [role="button"]';
  const LINK_SEL = 'a[href], area[href], [role="link"]';

  // frame = true only in the frame loop: then the opacity values are remembered for the next frame.
  function snapshot(frame) {
    const styles = new Map();
    const cs = (el) => { let s = styles.get(el); if (!s) { s = getComputedStyle(el); styles.set(el, s); } return s; };
    let all = null;
    const elements = () => {
      if (all) return all;
      all = [];
      const walk = (root) => { for (const el of root.querySelectorAll('*')) { all.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
      walk(document);
      return all;
    };
    const memo = new Map();
    const textOf = (el) => {
      if (memo.has(el)) return memo.get(el);
      let out = '';
      const tag = String(el.tagName).toUpperCase();
      const st = cs(el);
      if (st.display === 'none' || SKIP.has(tag)) { memo.set(el, ''); return ''; }
      if (tag === 'BR') { memo.set(el, '\n'); return '\n'; }
      if (tag === 'SELECT') {
        const o = el.selectedOptions && el.selectedOptions[0];
        out = o && st.visibility === 'visible' ? ' ' + norm(o.textContent) + ' ' : '';
        memo.set(el, out);
        return out;
      }
      const selfHidden = st.visibility !== 'visible';
      for (const n of childNodesOf(el)) {
        if (n.nodeType === 3) { if (!selfHidden) out += n.nodeValue; continue; }
        if (n.nodeType !== 1) continue;
        const t = textOf(n);
        if (!t) continue;
        const d = cs(n).display;
        const ctag = String(n.tagName).toUpperCase();
        const sep = (ctag === 'TD' || ctag === 'TH') ? ' ' : ((d.startsWith('inline') || d === 'contents') ? '' : '\n');
        out += sep + t + sep;
      }
      memo.set(el, out);
      return out;
    };
    const ntext = (el) => norm(textOf(el));
    const accMemo = new Map();
    const accText = (el) => {
      if (accMemo.has(el)) return accMemo.get(el);
      let out = '';
      if (el.nodeType === 1) {
        const st = cs(el);
        if (st.display === 'none' || SKIP.has(String(el.tagName).toUpperCase()) || el.getAttribute('aria-hidden') === 'true') { accMemo.set(el, ''); return ''; }
        for (const n of childNodesOf(el)) {
          if (n.nodeType === 3) { if (st.visibility === 'visible') out += n.nodeValue; }
          else if (n.nodeType === 1) out += ' ' + accText(n) + ' ';
        }
      }
      accMemo.set(el, out);
      return out;
    };
    const idText = (el, attr) => {
      const v = el.getAttribute(attr);
      if (!v) return '';
      const root = el.getRootNode();
      return norm(v.split(/\s+/).map((id) => (root.getElementById ? root.getElementById(id) : document.getElementById(id)))
        .filter(Boolean).map((e) => e.textContent).join(' '));
    };
    const idEls = (el, attr) => {
      const v = el.getAttribute(attr);
      if (!v) return [];
      const root = el.getRootNode();
      return v.split(/\s+/).map((id) => (root.getElementById ? root.getElementById(id) : document.getElementById(id))).filter(Boolean);
    };
    const accName = (el) => {
      const lb = idText(el, 'aria-labelledby'); if (lb) return lb;
      const al = norm(el.getAttribute('aria-label')); if (al) return al;
      if (el.tagName === 'INPUT') return norm(el.value || el.getAttribute('alt') || el.getAttribute('title') || '');
      const t = norm(accText(el)); if (t) return t;
      return norm(el.getAttribute('title'));
    };

    // Viewport and strict visibility.
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = document.documentElement.clientHeight || window.innerHeight;
    const boxOwner = (el) => { let e = el; while (e && e.nodeType === 1 && cs(e).display === 'contents') e = parentOf(e); return e; };
    const hitsElement = (el, x, y) => {
      let root = document;
      for (let guard = 0; root && guard < 10; guard++) {
        const stack = root.elementsFromPoint(x, y);
        let next = null;
        for (const e of stack) {
          if (e === el || containsAcross(el, e)) return true;
          if (e.shadowRoot && e.shadowRoot !== root && typeof e.shadowRoot.elementsFromPoint === 'function' && containsAcross(e, el)) { next = e.shadowRoot; break; }
          if (closestAcross(e, LIVE)) continue; // live regions (toasts etc.) do not count as covering
          if (containsAcross(e, el) && cs(el).pointerEvents === 'none') return true; // el is transparent to hit testing
          return false;
        }
        if (!next) return false;
        root = next;
      }
      return false;
    };
    // Opacity (1.2.1, 2026-11-25): all opacities of the element and its ancestors exactly 1 is
    // judged as before. When one or more are below 1 but all are above 0, the element counts on the
    // first frame on which no CSS animation, CSS transition or Web Animation that changes opacity
    // is running or pending on it or an ancestor (getAnimations) and the values are the same as on
    // the previous frame.
    const opacityAnimated = (el) => {
      for (let e = el; e; e = parentOf(e)) {
        if (e.nodeType !== 1 || typeof e.getAnimations !== 'function') continue;
        let list = [];
        try { list = e.getAnimations(); } catch { list = []; }
        for (const an of list) {
          if (!(an.playState === 'running' || an.pending)) continue;
          if (typeof an.transitionProperty === 'string') {
            if (an.transitionProperty === 'opacity' || an.transitionProperty === 'all') return true;
            continue;
          }
          let kf = [];
          try { kf = an.effect && typeof an.effect.getKeyframes === 'function' ? an.effect.getKeyframes() : []; } catch { kf = []; }
          if (kf.some((k) => Object.prototype.hasOwnProperty.call(k, 'opacity'))) return true;
        }
      }
      return false;
    };
    const opacityWhy = (el) => {
      const vals = [];
      for (let e = el; e; e = parentOf(e)) if (e.nodeType === 1) vals.push(Number(cs(e).opacity));
      if (vals.every((v) => v === 1)) return '';
      if (vals.some((v) => !(v > 0))) return 'not fully opaque';
      const sig = vals.join('|');
      const prev = opacityPrev.get(el);
      if (frame) opacityPrev.set(el, sig);
      if (opacityAnimated(el)) return 'fading (an opacity animation or transition is running)';
      if (prev !== sig) return 'partly transparent, not yet the same on two frames';
      return '';
    };
    // Outside the viewport (1.2.1, 2026-11-25): reachable when scrolling the page or a scroll
    // container (overflow auto or scroll) would bring it into view, and it is not cut off by an
    // ancestor with overflow hidden or clip with no scroll container in between.
    const rootOverflow = (ax) => {
      const h = cs(document.documentElement);
      const hv = ax === 'x' ? h.overflowX : h.overflowY;
      if (hv !== 'visible') return hv;
      const b = document.body ? cs(document.body) : null;
      return b ? (ax === 'x' ? b.overflowX : b.overflowY) : 'visible';
    };
    const reachWhy = (el, r) => {
      const lo = { x: r.left, y: r.top };
      const hi = { x: r.right, y: r.bottom };
      let fixed = cs(el).position === 'fixed';
      const html = document.documentElement;
      const body = document.body;
      const hst = cs(html);
      const bodyIsViewport = hst.overflowX === 'visible' && hst.overflowY === 'visible';
      for (let a = parentOf(el); a && a !== html; a = parentOf(a)) {
        if (a.nodeType !== 1) continue;
        const st = cs(a);
        if (st.display === 'contents') continue;
        if (!(a === body && bodyIsViewport)) {
          const ar = a.getBoundingClientRect();
          const pad = {
            x: [ar.left + a.clientLeft, ar.left + a.clientLeft + a.clientWidth],
            y: [ar.top + a.clientTop, ar.top + a.clientTop + a.clientHeight],
          };
          for (const ax of ['x', 'y']) {
            const ov = ax === 'x' ? st.overflowX : st.overflowY;
            if (ov === 'auto' || ov === 'scroll' || ov === 'overlay') {
              const start = pad[ax][0] - (ax === 'x' ? a.scrollLeft : a.scrollTop);
              const end = start + (ax === 'x' ? a.scrollWidth : a.scrollHeight);
              if (!(hi[ax] > start && lo[ax] < end)) return 'outside the scrollable area of its scroll container';
              const size = hi[ax] - lo[ax];
              lo[ax] = pad[ax][0];
              hi[ax] = Math.min(pad[ax][1], pad[ax][0] + size);
            } else if (ov === 'hidden' || ov === 'clip') {
              if (!(hi[ax] > pad[ax][0] && lo[ax] < pad[ax][1])) return 'cut off by an ancestor with overflow hidden or clip';
              lo[ax] = Math.max(lo[ax], pad[ax][0]);
              hi[ax] = Math.min(hi[ax], pad[ax][1]);
            }
          }
        }
        if (st.position === 'fixed') fixed = true;
      }
      const se = document.scrollingElement || html;
      for (const ax of ['x', 'y']) {
        const ov = rootOverflow(ax);
        const view = ax === 'x' ? vw : vh;
        if (!fixed && ov !== 'hidden' && ov !== 'clip') {
          const start = -(ax === 'x' ? se.scrollLeft : se.scrollTop);
          const end = start + (ax === 'x' ? se.scrollWidth : se.scrollHeight);
          if (!(hi[ax] > start && lo[ax] < end)) return 'outside the page (cannot be scrolled to)';
        } else if (!(hi[ax] > 0 && lo[ax] < view)) {
          return fixed ? 'outside the viewport (fixed position)' : 'outside the viewport (the page cannot be scrolled)';
        }
      }
      return '';
    };
    // Visually hidden text (clip: rect() of zero area, clip-path: inset(50%)): outside the viewport
    // there is no covering test that would catch it, so it never counts there.
    const clippedToNothing = (el) => {
      for (let e = el; e && e.nodeType === 1; e = parentOf(e)) {
        const st = cs(e);
        const c = st.clip;
        if (c && c !== 'auto' && /^rect\(/.test(c) && (st.position === 'absolute' || st.position === 'fixed')) {
          const v = (c.match(/-?[\d.]+(?=px)/g) || []).map(Number);
          if (v.length === 4 && (v[1] - v[3] <= 0 || v[2] - v[0] <= 0)) return true;
        }
        if (st.clipPath && /^inset\(\s*50%/.test(st.clipPath)) return true;
      }
      return false;
    };
    const visMemo = new Map();
    // '' when visible, otherwise the reason.
    const strictWhy = (el0) => {
      if (visMemo.has(el0)) return visMemo.get(el0);
      const el = boxOwner(el0);
      let why = '';
      if (!el || !el.isConnected) why = 'not in the page';
      else if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) why = 'hidden';
      else why = opacityWhy(el);
      if (!why) {
        const r = el.getBoundingClientRect();
        if (!(r.width > 0 && r.height > 0)) why = 'no size';
        else {
          const x1 = Math.max(r.left, 0); const y1 = Math.max(r.top, 0);
          const x2 = Math.min(r.right, vw); const y2 = Math.min(r.bottom, vh);
          const inside = x2 - x1 > 0 && y2 - y1 > 0;
          const whollyInside = r.left >= 0 && r.top >= 0 && r.right <= vw && r.bottom <= vh;
          if (!whollyInside) why = clippedToNothing(el) ? 'clipped to nothing (visually hidden)' : reachWhy(el, r);
          // The covering test is made only on the part of the box inside the viewport.
          if (!why && inside) {
            const ix = Math.max(0.5, Math.min(2, (x2 - x1) / 4));
            const iy = Math.max(0.5, Math.min(2, (y2 - y1) / 4));
            const pts = [[(x1 + x2) / 2, (y1 + y2) / 2], [x1 + ix, y1 + iy], [x2 - ix, y1 + iy], [x1 + ix, y2 - iy], [x2 - ix, y2 - iy]];
            if (!pts.some(([x, y]) => hitsElement(el, x, y))) why = 'covered';
          }
        }
      }
      visMemo.set(el0, why);
      return why;
    };
    const isVis = (el) => strictWhy(el) === '';

    // Text index of the page: the visible-DOM text with the text node behind every character.
    let index = null;
    const buildIndex = () => {
      const parts = [];
      const segs = [];
      let pos = 0;
      const push = (s, leaf) => {
        if (!s) return;
        if (leaf) segs.push({ leaf, start: pos, end: pos + s.length, text: s });
        parts.push(s);
        pos += s.length;
      };
      const walk = (el) => {
        const tag = String(el.tagName).toUpperCase();
        const st = cs(el);
        if (st.display === 'none' || SKIP.has(tag)) return;
        if (tag === 'BR') { push('\n'); return; }
        if (tag === 'SELECT') {
          const o = el.selectedOptions && el.selectedOptions[0];
          if (o && st.visibility === 'visible') { push(' '); push(norm(o.textContent), el); push(' '); }
          return;
        }
        const selfHidden = st.visibility !== 'visible';
        const leaf = boxOwner(el);
        for (const n of childNodesOf(el)) {
          if (n.nodeType === 3) { if (!selfHidden) push(n.nodeValue, leaf); continue; }
          if (n.nodeType !== 1) continue;
          const d = cs(n).display;
          const ctag = String(n.tagName).toUpperCase();
          const sep = (ctag === 'TD' || ctag === 'TH') ? ' ' : ((d.startsWith('inline') || d === 'contents') ? '' : '\n');
          push(sep); walk(n); push(sep);
        }
      };
      walk(document.body || document.documentElement);
      return { text: parts.join(''), segs };
    };
    const idx = () => index || (index = buildIndex());
    const firstSegAt = (segs, pos) => {
      let lo = 0; let hi = segs.length - 1; let ans = segs.length;
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (segs[mid].end > pos) { ans = mid; hi = mid - 1; } else lo = mid + 1; }
      return ans;
    };
    // Strictly visible text: some match of `source` (inside `scope`, when given) whose every
    // non-blank part is in a leaf element that passes the visibility rule.
    const text = (source, flags, scope) => {
      const { text: all, segs } = idx();
      const re = new RegExp(source, (flags || '').includes('g') ? flags : (flags || '') + 'g');
      let why = 'not found';
      let m;
      while ((m = re.exec(all))) {
        const s = m.index; const e = s + m[0].length;
        if (e === s) { re.lastIndex++; continue; }
        const leaves = [];
        let inScope = true;
        for (let i = firstSegAt(segs, s); i < segs.length && segs[i].start < e; i++) {
          const g = segs[i];
          const part = g.text.slice(Math.max(0, s - g.start), Math.min(g.end, e) - g.start);
          if (!/\S/.test(part)) continue;
          if (scope && !containsAcross(scope, g.leaf)) { inScope = false; break; }
          if (!leaves.includes(g.leaf)) leaves.push(g.leaf);
        }
        if (!inScope || !leaves.length) continue;
        const bad = leaves.map(strictWhy).find((w) => w);
        if (!bad) return { ok: true };
        if (why === 'not found') why = bad;
      }
      return { ok: false, why };
    };
    const containsText = (t, scope) => text(containsSrc(t), '', scope);

    const labelsOf = (el) => {
      const out = [];
      const lb = idText(el, 'aria-labelledby'); if (lb) out.push(lb);
      const al = norm(el.getAttribute('aria-label')); if (al) out.push(al);
      if (el.labels) {
        for (const l of el.labels) {
          const t = norm(l.textContent);
          if (t) out.push(t);
          // 1.2.1: the text written directly in the label (its own text nodes, without the text
          // of elements nested in it, such as a hint or "Required"), the same rule as fieldNow.
          const own = norm(Array.from(l.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' '));
          if (own && own !== t) out.push(own);
        }
      }
      return out;
    };
    const field = (label) => {
      let why = 'not found';
      for (const el of elements()) {
        if (!el.matches(FILLABLE)) continue;
        if (!labelsOf(el).includes(label) && norm(el.getAttribute('placeholder')) !== label) continue;
        const w = strictWhy(el);
        if (!w) return { ok: true };
        if (why === 'not found') why = w;
      }
      return { ok: false, why };
    };
    const control = (name) => {
      let why = 'not found';
      const btns = elements().filter((el) => el.matches(BUTTON_SEL) && accName(el) === name);
      for (const el of btns) {
        const w = strictWhy(el);
        if (w) { if (why === 'not found') why = w; continue; }
        if (el.disabled === true || el.getAttribute('aria-disabled') === 'true' || closestAcross(el, 'fieldset[disabled]')) { why = 'disabled'; continue; }
        return { ok: true };
      }
      if (btns.some(isVis)) return { ok: false, why };
      for (const el of elements()) {
        if (!el.matches(LINK_SEL) || accName(el) !== name) continue;
        const w = strictWhy(el);
        if (!w) return { ok: true };
        if (why === 'not found') why = w;
      }
      return { ok: false, why };
    };
    // The submit button of a form with a password field (the sign-in form's own button).
    const ownFormSubmit = (el) => {
      const form = el.form || closestAcross(el, 'form');
      if (!form) return false;
      const type = (el.getAttribute('type') || '').toLowerCase();
      const submit = (el.tagName === 'BUTTON' && (type === '' || type === 'submit')) || (el.tagName === 'INPUT' && (type === 'submit' || type === 'image'));
      return submit && !!form.querySelector('input[type="password" i]');
    };
    // A link (or button) with this name is shown; never the sign-in form's own submit button.
    const linkShown = (name) => {
      let why = 'not found';
      for (const el of elements()) {
        const isLink = el.matches(LINK_SEL);
        const isButton = !isLink && el.matches(BUTTON_SEL);
        if (!isLink && !isButton) continue;
        if (accName(el) !== name) continue;
        if (isButton && ownFormSubmit(el)) continue;
        const w = strictWhy(el);
        if (!w) return { ok: true };
        if (why === 'not found') why = w;
      }
      return { ok: false, why };
    };
    const title = (name) => {
      const target = norm(name);
      let why = 'not found';
      for (const el of elements()) {
        const nt = ntext(el);
        if (nt !== target) continue;
        if (childElementsOf(el).some((c) => ntext(c) === nt)) continue;
        if (closestAcross(el, EXCL)) continue;
        const r = containsText(target, el);
        if (r.ok) return { ok: true };
        if (why === 'not found') why = r.why;
      }
      return { ok: false, why };
    };
    const exactLabel = (name) => {
      const target = norm(name);
      let why = 'not found';
      for (const el of elements()) {
        const nt = ntext(el);
        if (nt === target && !childElementsOf(el).some((c) => ntext(c) === nt)) {
          const r = containsText(target, el);
          if (r.ok) return { ok: true };
          if (why === 'not found') why = r.why;
        }
        if (norm(el.getAttribute('aria-label')) === target) {
          const w = strictWhy(el);
          if (!w) return { ok: true };
          if (why === 'not found') why = w;
        }
      }
      return { ok: false, why };
    };
    const leaves = (t) => {
      const n = norm(t);
      return elements().filter((el) => ntext(el).includes(n) && !childElementsOf(el).some((c) => ntext(c).includes(n)));
    };
    const countOcc = (hay, needle) => { if (!needle) return 0; let c = 0; let i = 0; while ((i = hay.indexOf(needle, i)) !== -1) { c++; i += needle.length; } return c; };
    const rowOf = (el, names, extraDelim) => {
      const ns = names.map(norm);
      const xre = extraDelim ? new RegExp(extraDelim, 'g') : null;
      let row = el;
      for (let cur = parentOf(el); cur && cur !== document.documentElement; cur = parentOf(cur)) {
        const t = ntext(cur);
        if (ns.reduce((s, x) => s + countOcc(t, x), 0) + (xre ? (t.match(xre) || []).length : 0) > 1) break;
        row = cur;
      }
      return row;
    };
    let boxList = null;
    const boxes = () => {
      if (boxList) return boxList;
      const allBoxes = elements().filter((el) => el.matches(BOX_SEL) && !closestAcross(el, '[aria-hidden="true"], [inert]'));
      const inside = (c) => allBoxes.reduce((n, b) => n + (containsAcross(c, b) ? 1 : 0), 0);
      boxList = allBoxes.map((b) => {
        const scopes = []; // elements whose text gives a date of this box
        const texts = [];
        for (const e of idEls(b, 'aria-labelledby')) { scopes.push(e); texts.push(norm(e.textContent)); }
        const al = norm(b.getAttribute('aria-label')); if (al) texts.push(al);
        const labels = b.labels ? Array.from(b.labels) : [];
        for (const l of labels) { scopes.push(l); texts.push(norm(l.textContent)); }
        let near = null; let first = null;
        for (let cur = b; cur && cur !== document.documentElement; cur = parentOf(cur)) {
          if (cur !== b && inside(cur) > 1) break;
          const t = ntext(cur);
          if (!t) continue;
          if (!first) first = cur;
          if (DATE_ONE.test(t)) { near = cur; break; }
        }
        const nearEl = near || first;
        if (nearEl) { scopes.push(nearEl); texts.push(ntext(nearEl)); }
        const dates = new Set();
        for (const t of texts) for (const m of t.matchAll(/\d{4}-\d{2}-\d{2}/g)) dates.add(m[0]);
        return { el: b, labels, scopes, dates, checked: b.checked === true || b.getAttribute('aria-checked') === 'true' };
      });
      return boxList;
    };
    // A box labelled `date` is shown when the box or one of its <label> elements passes the
    // visibility rule and the date is visible where it is written (nothing to see for aria-label only).
    const box = (date) => {
      const cands = boxes().filter((b) => b.dates.has(date));
      if (!cands.length) return { ok: false, why: `no box labelled ${date}` };
      let why = '';
      for (const b of cands) {
        if (!(isVis(b.el) || b.labels.some(isVis))) { why = why || `box ${date}: ${strictWhy(b.el)}`; continue; }
        const dateScopes = b.scopes.filter((sc) => ntext(sc).includes(date));
        if (dateScopes.length && !dateScopes.some((sc) => containsText(date, sc).ok)) { why = why || `date ${date} not visible`; continue; }
        return { ok: true, checked: b.checked };
      }
      return { ok: false, why };
    };
    const together = (commentText, author) => {
      const a = norm(author);
      const allBoxes = boxes();
      let why = 'comment not found';
      for (const el of leaves(commentText)) {
        for (let cur = el; cur && cur !== document.documentElement; cur = parentOf(cur)) {
          if (!ntext(cur).includes(a)) continue;
          if (allBoxes.some((b) => containsAcross(cur, b.el))) { why = 'comment not shown together with its author'; break; }
          const c = containsText(commentText, cur);
          const w = containsText(author, cur);
          if (c.ok && w.ok) return { ok: true };
          why = !c.ok ? `comment: ${c.why}` : `author: ${w.why}`;
          break;
        }
      }
      return { ok: false, why };
    };
    return { field, control, title, exactLabel, text, containsText, leaves, rowOf, box, together, ntext, linkShown };
  }

  // ---- The end conditions of the 9 actions ----
  function evaluate(a, full, snap) {
    const s = snap || snapshot(false);
    const p = a.params || {};
    const parts = {};
    let ok = true;
    const need = (label, res) => { parts[label] = res.ok ? true : (res.why || false); if (!res.ok) ok = false; return res.ok || full; };
    // Action 4's condition (also the start of action 7's and cold-load's "Read 20 pages").
    const habitPageParts = () => {
      need(`"${p.name}" title`, s.title(p.name)) && need('"Last 7 days"', s.exactLabel('Last 7 days'));
      if (ok || full) for (const d of p.dates) if (!need(`box ${d}`, s.box(d)) && !full) break;
      if (ok || full) need('"Days done:"', s.containsText('Days done:'));
    };
    const tickedParts = () => {
      need(`"Days done: ${p.count}"`, s.text(`Days\\s+done:\\s*${p.count}(?!\\d)`, ''));
      if (ok || full) {
        const b = s.box(p.date);
        need(`box ${p.date} ticked`, b.ok ? (b.checked ? { ok: true } : { ok: false, why: 'not ticked' }) : b);
      }
    };
    switch (a.kind) {
      case 'signInForm': {
        // Email and Password fields visible, "Sign in" button visible and enabled (not the sign-up form).
        const dn = s.field('Display name');
        need('"Email" field', s.field('Email')) && need('"Password" field', s.field('Password')) &&
          need('"Sign in" button', s.control('Sign in')) && need('no "Display name" field', dn.ok ? { ok: false, why: 'visible' } : { ok: true });
        break;
      }
      case 'myHabits': {
        if (need('"My habits" title', s.title('My habits'))) {
          for (const n of p.names) if (!need(`"${n}"`, s.containsText(n)) && !full) break;
        }
        break;
      }
      case 'listedPrivate': {
        let res = { ok: false, why: 'not listed' };
        for (const leaf of s.leaves(p.name)) {
          const row = s.rowOf(leaf, p.names, p.extraDelim);
          const n = s.containsText(p.name, row);
          const pr = s.text('(?<![\\p{L}\\p{N}])Private(?![\\p{L}\\p{N}])', 'u', row);
          if (n.ok && pr.ok) { res = { ok: true }; break; }
          res = { ok: false, why: !n.ok ? `name: ${n.why}` : `"Private" in its row: ${pr.why}` };
        }
        need(`"${p.name}" listed with "Private"`, res);
        break;
      }
      case 'habitPage':
        habitPageParts();
        break;
      case 'habitPageTicked':
        // Action 7: action 4's condition plus "Days done: 1" and today's box ticked.
        habitPageParts();
        if (ok || full) tickedParts();
        break;
      case 'signUpForm':
        // cold-load "Sign up": the three fields and the "Sign up" button visible.
        need('"Display name" field', s.field('Display name')) && need('"Email" field', s.field('Email')) &&
          need('"Password" field', s.field('Password')) && need('"Sign up" button', s.control('Sign up'));
        break;
      case 'dayTicked': {
        const b = s.box(p.date);
        need(`box ${p.date} ticked`, b.ok ? (b.checked ? { ok: true } : { ok: false, why: 'not ticked' }) : b);
        break;
      }
      case 'daysDoneTicked':
        tickedParts();
        break;
      case 'communityRow': {
        let res = { ok: false, why: `"${p.name}" with "${p.owner}" not listed` };
        for (const leaf of s.leaves(p.name)) {
          const row = s.rowOf(leaf, p.names, p.extraDelim);
          if (!s.ntext(row).includes(norm(p.owner))) continue;
          const n = s.containsText(p.name, row);
          const o = s.containsText(p.owner, row);
          if (n.ok && o.ok) { res = { ok: true }; break; }
          res = { ok: false, why: !n.ok ? `name: ${n.why}` : `owner: ${o.why}` };
        }
        need(`row of "${p.name}" with "${p.owner}"`, res);
        break;
      }
      case 'comment':
        need(`"${p.text}" with "${p.author}"`, s.together(p.text, p.author));
        break;
      default:
        ok = false;
        parts.unknown = `unknown action kind ${a.kind}`;
    }
    return { ok, parts };
  }

  const flush = () => {
    if (!agent.samples.length) return;
    const samples = agent.samples;
    agent.samples = [];
    call('__rtStats', { id: agent.action ? agent.action.id : null, samples });
  };
  agent.setAction = (a) => {
    if (!a) return;
    const cur = agent.action;
    if (cur && typeof a.seq === 'number' && typeof cur.seq === 'number' && a.seq < cur.seq) return;
    if (cur && cur.id === a.id) {
      agent.action = a;
      if (agent.clickAt === null && a.clickAt != null) agent.clickAt = a.clickAt;
      if (a.ended) agent.reported = true;
      return;
    }
    flush();
    agent.action = a;
    agent.reported = !!a.ended;
    agent.clickAt = a.clickAt != null ? a.clickAt : null;
    agent.linkSeen = false;
    agent.firstCheckAt = null;
    agent.checks = 0;
    if (agent.knownAt === null) agent.knownAt = performance.now();
  };
  agent.checkNow = (a) => evaluate(a, true);
  agent.takeStats = () => { const s = agent.samples; agent.samples = []; return s; };

  window.addEventListener('pointerdown', (e) => { if (e.isTrusted) agent.lastPointerDown = performance.timeOrigin + e.timeStamp; }, true);
  window.addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    const t = performance.timeOrigin + e.timeStamp;
    const a = agent.action;
    const armed = !!(a && a.armed);
    if (armed && a.startMode === 'click' && agent.clickAt === null) agent.clickAt = t;
    let target = '';
    try {
      const el = e.target;
      target = el && el.tagName ? `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''} "${norm(el.textContent || el.value || '').slice(0, 40)}"` : '';
    } catch { /* ignore */ }
    call('__rtClick', { id: a ? a.id : null, armed, t, pointerdownAt: agent.lastPointerDown, target, url: location.href });
  }, true);
  window.addEventListener('pagehide', flush, true);
  // cold-load: DOMContentLoaded and Load from Navigation Timing (only when __rtNav is exposed).
  const reportNav = () => {
    if (typeof window.__rtNav !== 'function') return;
    try {
      const n = performance.getEntriesByType('navigation')[0];
      call('__rtNav', { url: location.href, timeOrigin: performance.timeOrigin, dcl: n ? n.domContentLoadedEventStart : null, load: n ? n.loadEventStart : null });
    } catch { /* ignore */ }
  };
  document.addEventListener('DOMContentLoaded', reportNav, { once: true });
  window.addEventListener('load', reportNav, { once: true });

  // An action that starts with a new document (action 1, the saved-address fallback, cold-load)
  // is put into every new document by Node before the navigation (window.__rtPendingAction,
  // a script added for new documents), so it is known from the document's first frame on.
  const takePending = () => {
    try { const p = window.__rtPendingAction; if (p && !agent.action) agent.setAction(p); } catch { /* ignore */ }
  };
  takePending();
  // Ask Node once for the current action at document start.
  const ask = (tries) => {
    if (typeof window.__rtGetAction !== 'function') { if (tries < 100) setTimeout(() => ask(tries + 1), 0); return; }
    try {
      window.__rtGetAction({ url: location.href, timeOrigin: performance.timeOrigin })
        .then((a) => { if (a) agent.setAction(a); }).catch(() => {});
    } catch { /* ignore */ }
  };
  ask(0);

  // The always-on frame loop (ts: the frame time given to requestAnimationFrame).
  const loop = (ts) => {
    try {
      takePending();
      const a = agent.action;
      if (a && !agent.reported && (a.startMode !== 'click' || agent.clickAt !== null)) {
        const t0 = performance.now();
        if (agent.firstCheckAt === null) agent.firstCheckAt = t0;
        agent.checks++;
        let res = false;
        try {
          // Every part is checked on every frame, so that the opacity values of partly
          // transparent elements are known for the next frame.
          const snap = snapshot(true);
          res = evaluate(a, true, snap).ok;
          // Action 1: the first frame on which the "Sign in" link (or button) is shown.
          if (a.params && a.params.watchLink && !agent.linkSeen && snap.linkShown(a.params.watchLink).ok) {
            agent.linkSeen = true;
            call('__rtMark', { id: a.id, kind: 'link', t: performance.timeOrigin + t0, url: location.href });
          }
        } catch (e) { agent.lastError = String((e && e.message) || e); }
        const t1 = performance.now();
        agent.samples.push(Math.round((t1 - t0) * 1000) / 1000);
        if (agent.samples.length >= 600) flush();
        if (res) {
          agent.reported = true;
          call('__rtEnd', { id: a.id, t: performance.timeOrigin + t0, frameTs: typeof ts === 'number' ? performance.timeOrigin + ts : null,
            knownAt: agent.knownAt === null ? null : performance.timeOrigin + agent.knownAt,
            firstCheckAt: agent.firstCheckAt === null ? null : performance.timeOrigin + agent.firstCheckAt, checks: agent.checks, url: location.href });
        }
      }
    } catch { /* the loop never stops */ }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
// ===========================================================================
// response-time: Node side
// ===========================================================================
const RT_AGENT_SOURCE = `(${rtAgent.toString()})();`;
const TASK_DELIM = 'Task \\d+-'; // every task habit name starts with "Task <round>-": ends a row
const RT_ROW_NAMES = [PREP_HABIT.name, ...HABIT_NAMES];
const SAVE_ACTIONS = [3, 5, 9];
const ACTION_NAMES = {
  1: 'open the address', 2: 'sign in', 3: 'add a private habit', 4: 'open the new habit', 5: "tick today's box",
  6: 'go to "My habits"', 7: 'reopen the new habit', 8: 'open "Community"', 9: 'post a comment',
};

const RT_RULES = [
  'Session: 9 rounds; in each round every build once, in an order drawn with a seeded random generator (mulberry32 + Fisher-Yates); the seed and all orders are saved. Round r uses member r of each build from members.json. Tasks run one at a time in one Chromium browser (same mode for the whole session); every measured task runs in a new browser context with empty storage (viewport 1280 x 800, locale en-US, browser time zone).',
  'Warm-up: before each measured task, one unmeasured sign-in as member A (v1.1.0 signIn) in a separate new browser context; its time (from opening the address to "My habits" shown) is warmup_ms and never goes into the result.',
  'Start: a capture-phase click listener on window (init script, top frame) records performance.timeOrigin + event.timeStamp of the first trusted click after the action is armed; Node tells the page that the action is armed before the click, and only clicks that the page saw while that action was armed count (clicks of the untimed preparation never do). Action 1 starts at performance.timeOrigin of the first document of the address (navigation start); the address is opened with waitUntil "commit" and the page is checked every 50 ms with the v1.1.0 locators; the submit button of a form with a password field (the sign-in form\'s own button) is never taken as the link to the sign-in page. When action 1 needs a click on a landing page\'s "Sign in" link (or button), the page records the first frame on which that link is shown by the visibility rule (t_link) and the click time (t_click); a1_ms = (t_link - navigation start) + (end - t_click), and the left-out part t_click - t_link (the script\'s time to notice and click the link) is a1_reaction_ms. Without such a click, a1_ms = end - navigation start. When a navigation link is missing and the saved address is opened instead (v1.1.0 fallback), the action starts at performance.timeOrigin of that document.',
  'End: an always-on requestAnimationFrame loop in the page checks every part of the action\'s condition on every frame (only after the start is known) and reports the first frame on which the whole condition is true (performance.timeOrigin + performance.now() at the start of that check; the frame time given to requestAnimationFrame is kept as well). Node pushes each new action into the current document before its click. For an action that starts with a new document (action 1, the saved-address fallback, every cold-load load), Node also gives the action to every new document before the navigation (a script for new documents, Chrome DevTools Protocol Page.addScriptToEvaluateOnNewDocument, removed when the action ends), so the condition is checked from the document\'s first frame; every new document also asks Node for the current action once at document start. No sessionStorage, no locator waiting, expect or waitForFunction is used for the clock.',
  'Visible text: every non-blank part of the matched text is in a leaf element (the element holding the text node; display:contents elements are skipped to their box parent) that passes element.checkVisibility({opacityProperty: true, visibilityProperty: true}), passes the opacity rule and has a box of non-zero size. Opacity rule: the computed opacity of the element and of all its ancestors is 1; or, when one or more of them is below 1 and all are above 0, the element counts from the first frame on which no CSS animation, CSS transition or Web Animation that changes opacity is running or pending on the element or an ancestor (getAnimations) and the opacity values of the element and its ancestors are the same as on the previous frame. Position: an element wholly inside the viewport needs at least one of the centre and the four inner corner points (1-2 px inside its box) with the element or a descendant on top in document.elementsFromPoint (elements inside [aria-live] (not "off"), role="status" or role="alert" regions do not count as covering; an element with pointer-events:none counts when only its own ancestor is on top). An element wholly or partly outside the viewport counts when the user can reach it by scrolling: scrolling the page or a scroll container (overflow auto or scroll) between it and any ancestor with overflow hidden or clip would bring it into view; an element cut off by an ancestor with overflow hidden or clip with no such scroll container in between, an element of a fixed-position part or of a page that cannot be scrolled in that direction, and visually hidden text (clip: rect() of zero size, clip-path: inset(50%)) do not count. For such an element the covering test is made only on the part of its box inside the viewport (none when it is wholly outside). Text is found in the visible-DOM text (display:none and visibility:hidden text excluded), never by plain textContent/innerText checks.',
  'Labels and test data are matched as in the 18 test cases: "My habits" and the habit name as titles (innermost element with exactly that text, not in a link, button, navigation, label or form control); fields by <label> (its whole text, or the text written directly in it without the text of nested elements such as a hint or "Required"; exact match), aria-labelledby, aria-label or placeholder; the "Sign in" button by role button (visible and enabled), falling back to role link; habit names, display names and the comment as contained text; "Private" as a whole word in the row of the habit; rows end at another occurrence of "Prep habit", the three habit names of the test cases or any "Task <n>-" name; date boxes as in the test cases, shown when the box or its <label> is visible and the date text is visible where it is written.',
  'Conditions: 1 sign-in form usable ("Email" and "Password" fields visible, "Sign in" button visible and enabled, no visible "Display name" field); 2 "My habits" title and "Prep habit"; 3 the new habit name listed with "Private" in its row; 4 habit name title, "Last 7 days" (visible text, or a visible element with that aria-label), a visible box for each of the last 7 dates, and "Days done:"; 5 today\'s box shown ticked; 6 "My habits" title, "Prep habit" and the new habit name; 7 the condition of action 4 plus "Days done: 1" and today\'s box ticked; 8 the row of "Read 20 pages" containing member A\'s display name, both visible; 9 the comment text together with member r\'s display name (nearest ancestor of the comment that contains the name and no day box), both visible. Action 9 posts the comment on member A\'s shared habit "Read 20 pages", opened untimed from "Community" like test case 17 (the row with A\'s display name); the comment text is unique per task. Before each click the condition is checked; if it is already true, the action fails.',
  'Save actions (3, 5, 9): end = the later of the condition and the arrival (responseEnd) of a successful response (status 200-299) to every save request the action triggered. Save requests are the requests issued after the click whose method and URL match a pattern of the build in save-requests.json; after the condition is true, Node waits untimed for network quiet so that late save requests are seen. A redirected save request counts with the final response of its redirect chain. A failed or non-2xx save request, or no matching save request at all, makes the action fail.',
  'Request timing: request.timing() fields are converted to the page clock (epoch ms like performance.timeOrigin + performance.now()) with an offset (page clock minus wall clock) measured in the page just before each click (Date.now() edge, median of 3). responseEnd is taken from the Chrome DevTools Protocol event Network.loadingFinished of the same request (Playwright\'s responseEnd is counted from a different point than the other fields). Requests are recorded per action when they overlap the interval from the start to the end.',
  'Limit: an action whose elapsed time from its start to its end is more than 15 s (T.appear; for action 1 the elapsed time before the reaction time is left out), or whose click cannot be made, gives the task no value; the failed action is recorded and the next task starts. Between actions Node waits untimed for network quiet (500 ms without a request, at most 5 s). Typing is never timed: fields are filled before the click. Moving from action 8 to the page of member A\'s "Read 20 pages" for action 9 is not timed.',
  'Fallbacks: an action that used a v1.1.0 fallback (forced click, label click, saved address instead of a link) is flagged; when more than one click event reached the page during the action, the repetition is marked; the value is still recorded.',
  'Dates: today\'s box and the 7 dates are taken in the browser time zone at the start of each task. Before each round the session estimates the round\'s end (the longest round so far x 1.2, at least 2 minutes per task); if the local date (browser time zone) or the UTC date would change before then, the next round is not started and the session stops. A task during which the date changed has no value.',
  'Summary per build: a failed task counts as larger than every successful one when ordering; the median and the 2nd and 8th smallest task_ms (the 95 % interval for 9 tasks) are empty when the value at that position is a failed task. The same rule gives the median of each action.',
  'Output: one JSON file per task (tasks/r<round>-p<position>-<build>.json) with, for every action, its start, end, elapsed time, condition and save-response times, clicks, fallbacks, frame check times and requests; response-time.csv with one row per task (build, platform, round, position, local_time, utc_time, warmup_ms, a1_ms to a9_ms, task_ms = the sum of a1_ms to a9_ms (empty when an action has no value), a1_reaction_ms = t_click - t_link left out of a1_ms (empty when action 1 had no click), failure_reason); response-time-summary.csv with one row per build.',
];

// The interpretation rules of cold-load; written into its results.
const COLD_RULES = [
  'Pages: "Sign in" (signed out; the start address if the sign-in form is there without a click, otherwise the address after reachSignInForm), "Sign up" (signed out; the address after reachSignUpForm), "My habits" (member A signed in; the address after signing in), "Read 20 pages" (member A signed in; the address after opening it once from "My habits"), "Community" (member A signed in; the address after the "Community" navigation link). The addresses are found once per build before the first round with the same helpers as the 18 test cases (untimed).',
  'Content shown: the response-time page agent and visibility rule. "Sign in": the sign-in form is usable (action 1\'s condition). "Sign up": "Display name", "Email" and "Password" fields and the "Sign up" button visible. "My habits": "My habits" title and "Read 20 pages" visible. "Read 20 pages": action 4\'s condition for "Read 20 pages" (title, "Last 7 days", the boxes of the last 7 dates in the browser time zone at the time of the load, "Days done:"). "Community": the row of "Read 20 pages" with member A\'s display name (action 8\'s condition).',
  'Address check: after an address is found it is opened once directly (one load as below, at most 2 tries); when the content is not shown, the page is skipped for that build and the reason is recorded (for example a single-page app without deep links). Addresses are never guessed.',
  'One load: the browser cache is switched off and service workers are bypassed with the Chrome DevTools Protocol (Network.setCacheDisabled {cacheDisabled: true}, Network.setBypassServiceWorker {bypass: true}), as DevTools does with "Disable cache"; cookies and storage stay. The page first goes to about:blank and waits untimed for network quiet, so every load is a new document; then the address is opened with page.goto(address, {waitUntil: "commit"}), so no load or network-idle wait of the script is inside the measurement.',
  'Values (ms from the navigation start of the address, performance.timeOrigin of its first document): dcl_ms = domContentLoadedEventStart and load_ms = loadEventStart of Navigation Timing (performance.getEntriesByType("navigation")[0]) of the document that showed the content (the last document when the content was not shown); when that is a later document than the first (a client-side redirect), its values are moved to the navigation start of the address and a note says so. content_ms = the first requestAnimationFrame frame on which the content condition is true. DevTools\' "Finish" is not recorded.',
  'Requests and transferred kB: from the Chrome DevTools Protocol Network events of the page. requests = the requests sent (Network.requestWillBeSent; every redirect hop counts once, as a row in DevTools) after the address was opened and not later than content_ms; transferred_kb = the sum of encodedDataLength (Network.loadingFinished, and of redirect responses) of those requests that finished not later than content_ms, divided by 1000 (kB as in DevTools). Both are empty when the content was not shown.',
  'Limit: content not shown within 15 s (T.appear) after the navigation start: no content_ms, and the reason is recorded. dcl_ms and load_ms are recorded when they happened within the 15 s.',
  'Session: --loads rounds (default 5); in each round every build once, in an order drawn with the same seeded random generator as response-time (mulberry32 + Fisher-Yates); the seed and all orders are saved. Inside a build the 5 pages in the order above. Every build gets a new browser context in every round (viewport 1280 x 800, locale en-US, browser time zone); the signed-out pages are loaded first, then member A signs in untimed (v1.1.0 signIn) and the signed-in pages are loaded.',
  'Warm-up: before the measured loads of each page and build, one unmeasured load of that page (in round 1, right before its first measured load, in the same browser context). Its content_ms is written as warmup_ms on its own row (round = warm-up) and never goes into the result.',
  'Summary per build and page: the measured loads; for dcl_ms, load_ms and content_ms the number of loads with a value, the median, the minimum and the maximum. A load without a value counts as larger than every value when ordering; the median (mean of the two middle loads for an even number), minimum and maximum are empty when the load at that position has no value.',
  'Order: cold-load never runs at the same time as response-time, timing-check or test-check (lock files). Run it after the response-time session, not just before it.',
];

const describeParts = (d) => {
  if (!d || !d.parts) return '';
  const bad = Object.entries(d.parts).filter(([, v]) => v !== true).map(([k, v]) => `${k}: ${v || 'no'}`);
  return bad.length ? ` (${bad.join('; ')})` : '';
};
async function waitUntil(fn, ms, step = 25) {
  const end = Date.now() + ms;
  for (;;) {
    if (fn()) return true;
    if (Date.now() >= end) return false;
    await sleep(step);
  }
}
const headerValue = (headers, name) => {
  if (!headers) return null;
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === name) return v;
  return null;
};

class TimedTask {
  constructor({ ctx, taskId, savePatterns, dryRun, navTiming = false }) {
    this.ctx = ctx;
    this.page = null;
    this.taskId = taskId;
    this.savePatterns = savePatterns || [];
    this.dryRun = !!dryRun;
    this.action = null;
    this.seq = 0;
    this.hops = [];               // one entry per request hop (redirects are separate hops)
    this.hopsById = new Map();    // CDP requestId -> hops (redirect chain)
    this.pwRequests = [];
    this.documents = [];
    this.strayClicks = [];
    this.frameSamples = [];
    this.lastOffset = null;
    this.navTiming = navTiming; // cold-load: DOMContentLoaded and Load reports of every document
    this.navReports = [];
  }

  async install() {
    // Bindings first, then the agent, so that the agent finds them at document start.
    await this.ctx.exposeBinding('__rtGetAction', (src, info) => this.onGetAction(src, info));
    await this.ctx.exposeBinding('__rtClick', (src, info) => this.onClick(src, info));
    await this.ctx.exposeBinding('__rtEnd', (src, info) => this.onEnd(src, info));
    await this.ctx.exposeBinding('__rtStats', (src, info) => this.onStats(src, info));
    await this.ctx.exposeBinding('__rtMark', (src, info) => this.onMark(src, info));
    if (this.navTiming) await this.ctx.exposeBinding('__rtNav', (src, info) => this.onNav(src, info));
    await this.ctx.addInitScript({ content: RT_AGENT_SOURCE });
    this.ctx.on('request', (r) => this.pwRequests.push(r));
  }

  async attachCdp(page) {
    this.page = page;
    const s = await this.ctx.newCDPSession(page);
    this.cdp = s;
    const newHop = (e) => ({
      requestId: e.requestId, url: e.request.url, method: e.request.method, type: e.type || null,
      timestamp: e.timestamp, wallTime: e.wallTime, timing: null, status: null, headers: null,
      endMono: null, failed: null, finished: false, redirected: false, encodedDataLength: null,
    });
    s.on('Network.requestWillBeSent', (e) => {
      const chain = this.hopsById.get(e.requestId);
      if (chain && e.redirectResponse) {
        const prev = chain[chain.length - 1];
        prev.status = e.redirectResponse.status;
        prev.timing = e.redirectResponse.timing || prev.timing;
        prev.headers = e.redirectResponse.headers || prev.headers;
        prev.endMono = e.timestamp;
        prev.redirected = true;
        prev.finished = true;
        prev.encodedDataLength = e.redirectResponse.encodedDataLength ?? null;
      }
      const hop = newHop(e);
      if (chain && e.redirectResponse) chain.push(hop); else this.hopsById.set(e.requestId, [hop]);
      this.hops.push(hop);
    });
    const last = (id) => { const c = this.hopsById.get(id); return c ? c[c.length - 1] : null; };
    s.on('Network.responseReceived', (e) => {
      const h = last(e.requestId);
      if (!h) return;
      h.status = e.response.status;
      h.timing = e.response.timing || null;
      h.headers = e.response.headers || null;
    });
    s.on('Network.loadingFinished', (e) => {
      const h = last(e.requestId);
      if (!h) return;
      h.endMono = e.timestamp; h.finished = true; h.encodedDataLength = e.encodedDataLength;
    });
    s.on('Network.loadingFailed', (e) => {
      const h = last(e.requestId);
      if (!h) return;
      h.endMono = e.timestamp; h.finished = true; h.failed = e.errorText || 'failed';
    });
    await s.send('Network.enable');
    await s.send('Page.enable'); // needed for the scripts for new documents (setPending)
  }

  // Monotonic CDP time (s) -> page clock (ms), using the hop's own wall-time anchor and the
  // page-minus-wall offset measured for the action.
  static toPage(hop, mono, offset) {
    if (mono === null || mono === undefined || offset === null || offset === undefined) return null;
    return (hop.wallTime + (mono - hop.timestamp)) * 1000 + offset;
  }

  payload(a) {
    return { id: a.id, seq: a.seq, kind: a.kind, params: a.params, startMode: a.startMode, armed: a.armed,
      clickAt: a.startMode === 'click' ? a.start : null, ended: a.condAt !== null };
  }

  async onGetAction(src, info) {
    if (src.page !== this.page) return null;
    const a = this.action;
    const url = info?.url ?? null;
    const doc = { url, timeOrigin: info?.timeOrigin ?? null, receivedAt: Date.now(), action: a ? a.k : null };
    this.documents.push(doc);
    if (!a) return null;
    if (/^https?:/i.test(url || '')) {
      a.documents.push({ url, timeOrigin: doc.timeOrigin });
      if (a.armed && a.start === null && (a.startMode === 'firstDocument' || a.startMode === 'nextDocument')) {
        a.start = doc.timeOrigin;
        a.startSource = a.startMode === 'firstDocument' ? 'navigation start of the first document' : 'navigation start of the saved address';
        a.startSeenAt = Date.now();
      }
      if (a.startMode === 'click' && a.armed && a.start === null) await waitUntil(() => a.start !== null, 1000, 5);
    }
    return this.payload(a);
  }

  onClick(src, info) {
    if (src.page !== this.page) return;
    const a = this.action;
    if (!a || !a.armed || a.closed || info?.id !== a.id || info?.armed !== true) { this.strayClicks.push({ ...info, at: Date.now(), action: a ? a.k : null }); return; }
    a.clicks.push({ t: info.t, pointerdownAt: info.pointerdownAt ?? null, target: info.target, url: info.url });
    if (a.startMode === 'click' && a.start === null) {
      a.start = info.t;
      a.startSource = 'click';
      a.startSeenAt = Date.now();
    }
  }

  onEnd(src, info) {
    if (src.page !== this.page) return;
    const a = this.action;
    if (!a || info?.id !== a.id || a.condAt !== null) return;
    a.condAt = info.t;
    a.condFrameAt = typeof info.frameTs === 'number' ? info.frameTs : null;
    a.agentKnownAt = typeof info.knownAt === 'number' ? info.knownAt : null;
    a.agentFirstCheckAt = typeof info.firstCheckAt === 'number' ? info.firstCheckAt : null;
    a.agentChecks = typeof info.checks === 'number' ? info.checks : null;
    a.condUrl = info.url;
  }

  // Action 1: the first frame on which the "Sign in" link was shown (Fix 5).
  onMark(src, info) {
    if (src.page !== this.page) return;
    const a = this.action;
    if (!a || info?.id !== a.id) return;
    if (info.kind === 'link' && a.linkShownAt === null) a.linkShownAt = info.t;
  }

  onNav(src, info) {
    if (src.page !== this.page || !info) return;
    this.navReports.push({ ...info, receivedAt: Date.now() });
  }

  onStats(src, info) {
    if (src.page !== this.page || !info || !Array.isArray(info.samples)) return;
    const a = this.action;
    if (a && info.id === a.id) a.frameSamples.push(...info.samples);
    this.frameSamples.push(...info.samples);
  }

  async push(a) {
    for (let i = 0; i < 3; i++) {
      try { await this.page.evaluate((x) => { if (window.__rtAgent) window.__rtAgent.setAction(x); }, this.payload(a)); return true; }
      catch { await sleep(100); }
    }
    return false;
  }

  // Actions that start with a new document: the action is given to every new document before
  // its first frame (CDP Page.addScriptToEvaluateOnNewDocument), and removed when the action ends.
  async setPending(a) {
    try {
      // This script runs after the page agent (init scripts first), so it hands the action over directly.
      const source = `window.__rtPendingAction = ${JSON.stringify(this.payload(a))};` +
        'try { var ag = window.__rtAgent; if (ag && !ag.action) ag.setAction(window.__rtPendingAction); } catch (e) {}';
      const r = await this.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source });
      a.pendingId = r.identifier;
    } catch (e) { info(`the action could not be given to new documents in advance (${shortMsg(e)})`); }
  }
  async clearPending(a) {
    if (a.pendingId === null) return;
    try { await this.cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: a.pendingId }); } catch { /* ignore */ }
    a.pendingId = null;
  }

  async checkNow(a) {
    try { return await this.page.evaluate((x) => (window.__rtAgent ? window.__rtAgent.checkNow(x) : null), this.payload(a)); }
    catch { return null; }
  }

  // Page clock minus wall clock, measured in the page at a Date.now() edge (median of 3).
  async calibrate() {
    try {
      const v = await this.page.evaluate(() => {
        const vals = [];
        for (let i = 0; i < 3; i++) {
          const d0 = Date.now();
          let d = d0;
          while (d === d0) d = Date.now();
          vals.push(performance.timeOrigin + performance.now() - d);
        }
        vals.sort((x, y) => x - y);
        return vals[1];
      });
      if (Number.isFinite(v)) { this.lastOffset = v; return v; }
    } catch { /* page navigating */ }
    return this.lastOffset;
  }

  async takeStats(a) {
    try {
      const s = await this.page.evaluate(() => (window.__rtAgent ? window.__rtAgent.takeStats() : []));
      if (Array.isArray(s)) { a.frameSamples.push(...s); this.frameSamples.push(...s); }
    } catch { /* ignore */ }
  }

  matchesSave(hop, k) {
    return this.savePatterns.some((p) => (!p.actions || p.actions.includes(k)) &&
      String(p.method).toUpperCase() === String(hop.method).toUpperCase() && p.re.test(hop.url));
  }

  // Runs one timed action. perform(arm) does the untimed preparation, calls arm() right
  // before the click (or before the navigation for action 1), and makes the click.
  async runAction(k, def, perform) {
    const a = {
      k, id: `${this.taskId}-a${k}`, seq: ++this.seq, kind: def.kind, params: def.params, save: SAVE_ACTIONS.includes(k),
      startMode: def.startMode || 'click', start: null, startSource: null, startSeenAt: null, condAt: null, condUrl: null,
      end: null, ms: null, ok: false, failure: null, armed: false, closed: false, offset: null, preCheck: null,
      clicks: [], clickAttempts: [], documents: [], frameSamples: [], saveRequests: [], seenRequests: [], notes: [],
      linkShownAt: null, reactionMs: null, reactionNote: null, rawMs: null, condFrameAt: null, agentKnownAt: null, agentFirstCheckAt: null, agentChecks: null, pendingId: null,
      conditionMs: null, saveResponseMs: null,
    };
    this.action = a;
    const mark = { fails: current ? current.fails.length : 0, info: current ? current.info.length : 0 };
    try {
      await this.push(a);
      const arm = async () => {
        if (a.armed) return;
        a.offset = await this.calibrate();
        if (a.startMode === 'click') {
          a.preCheck = await this.checkNow(a);
          if (a.preCheck && a.preCheck.ok) throw new ActionFail('the end condition was already true before the click');
        }
        a.armed = true;
        if (a.startMode !== 'click') await this.setPending(a);
        // The page learns that the action is armed before the click; only clicks it then sees count.
        if (!(await this.push(a)) && a.startMode === 'click') throw new ActionFail('the action could not be passed to the page');
        clickObserver = (kind) => { if (a.armed && !a.closed) a.clickAttempts.push(kind); };
      };
      const switchToDocumentStart = async () => {
        // v1.1.0 fallback: the saved address is opened instead of clicking a missing link.
        a.startMode = 'nextDocument';
        await arm();
      };
      await perform(arm, switchToDocumentStart);
      if (!a.armed) throw new ActionFail('the action could not be started');
      if (a.start === null) await waitUntil(() => a.start !== null, 2000);
      if (a.start === null) throw new ActionFail(a.startMode === 'click' ? 'no click event reached the page' : 'the page did not load');
      const deadline = a.startSeenAt + T.appear + 1000;
      await waitUntil(() => a.condAt !== null, Math.max(0, deadline - Date.now()));
      if (a.condAt === null) {
        const d = await this.checkNow(a);
        throw new ActionFail(`did not end within ${T.appear / 1000} s${describeParts(d)}`);
      }
      if (a.condAt < a.start - 0.5) throw new ActionFail('the end condition was reported before the start');
      a.conditionMs = round1(a.condAt - a.start);
      // Action 1 and the saved-address fallback start in a new document: measure the offset there.
      if (a.startMode !== 'click') a.offset = (await this.calibrate()) ?? a.offset;
      let end = a.condAt;
      if (a.save) {
        await waitNetworkIdle(this.page); // untimed: lets late save requests start
        const offset = a.offset;
        const issued = this.hops.filter((h) => this.hopsById.get(h.requestId)[0] === h)
          .filter((h) => TimedTask.toPage(h, h.timestamp, offset) >= a.start - 1);
        a.seenRequests = issued.map((h) => {
          const c = this.hopsById.get(h.requestId);
          const fin = c[c.length - 1];
          return { method: h.method, url: h.url, status: h.status, finalStatus: fin === h ? null : fin.status, finalUrl: fin === h ? null : fin.url, requestId: h.requestId };
        });
        const saves = issued.filter((h) => this.matchesSave(h, k));
        if (!saves.length && !this.dryRun) throw new ActionFail('no request matched the save requests of this build (save-requests.json)');
        for (const first of saves) {
          const chain = () => this.hopsById.get(first.requestId);
          await waitUntil(() => { const c = chain(); const f = c[c.length - 1]; return f.finished && !f.redirected; }, Math.max(0, deadline - Date.now()));
          const c = chain();
          const fin = c[c.length - 1];
          const rec = { method: first.method, url: first.url, finalUrl: fin.url, status: fin.status, redirects: c.length - 1, failed: fin.failed, arrivedAt: null };
          a.saveRequests.push(rec);
          if (!fin.finished || fin.redirected) throw new ActionFail(`save request ${first.method} ${first.url} had no response within ${T.appear / 1000} s`);
          if (fin.failed) throw new ActionFail(`save request ${first.method} ${first.url} failed: ${fin.failed}`);
          if (!(fin.status >= 200 && fin.status <= 299)) throw new ActionFail(`save request ${first.method} ${first.url} returned ${fin.status}`);
          rec.arrivedAt = TimedTask.toPage(fin, fin.endMono, offset);
          if (rec.arrivedAt > end) end = rec.arrivedAt;
        }
        if (saves.length) a.saveResponseMs = round1(Math.max(...a.saveRequests.map((r) => r.arrivedAt)) - a.start);
      }
      a.end = end;
      a.rawMs = round1(end - a.start);
      if (a.rawMs > T.appear) throw new ActionFail(`did not end within ${T.appear / 1000} s (${a.rawMs} ms)`);
      a.ms = a.rawMs;
      // Fix 5 (action 1): with a click on a landing page's "Sign in" link, the time from the first
      // frame on which the link was shown to the click is the script's reaction time and is left out:
      // a1 = (t_link - navigation start) + (end - t_click).
      if (def.removeReaction && a.clicks.length) {
        const tClick = a.clicks[0].t;
        if (a.linkShownAt !== null && a.linkShownAt <= tClick) {
          a.reactionMs = round1(tClick - a.linkShownAt);
          a.ms = round1((a.linkShownAt - a.start) + (end - tClick));
        } else {
          a.reactionNote = 'the "Sign in" link was clicked before the page showed it by the visibility rule; nothing was left out';
        }
      }
      a.ok = true;
    } catch (e) {
      a.ok = false;
      a.failure = (e instanceof ActionFail || e instanceof StepFail) ? e.message : `error: ${shortMsg(e)}`;
    } finally {
      a.closed = true;
      clickObserver = null;
      await this.clearPending(a);
      await this.takeStats(a);
      if (current) a.notes = [...current.fails.slice(mark.fails), ...current.info.slice(mark.info).map((x) => `info: ${x}`)];
      this.action = null;
    }
    await waitNetworkIdle(this.page); // untimed, between actions
    return a;
  }

  // Request records of an action: every request (hop) that overlaps the action's interval.
  async requestRecords(a) {
    if (a.start === null || a.offset === null) return [];
    const until = a.end ?? a.condAt ?? Infinity;
    const out = [];
    for (const h of this.hops) {
      const issued = TimedTask.toPage(h, h.timestamp, a.offset);
      const endT = TimedTask.toPage(h, h.endMono, a.offset);
      if (issued > until || (endT !== null && endT < a.start)) continue;
      const base = h.timing ? TimedTask.toPage(h, h.timing.requestTime, a.offset) : issued;
      const rel = (v) => (h.timing && typeof v === 'number' && v >= 0 ? round2(base + v) : null);
      let u = null;
      try { u = new URL(h.url); } catch { /* data: etc. */ }
      const pw = this.matchPlaywright(h);
      const pwTiming = pw ? pw.timing() : null;
      let sizes = null;
      if (pw) sizes = await Promise.race([pw.sizes().catch(() => null), sleep(2000).then(() => null)]);
      out.push({
        method: h.method, host: u ? u.host : null, path: u ? u.pathname : h.url.slice(0, 80), query: u && u.search ? u.search.slice(0, 200) : '',
        status: h.status, resourceType: h.type, redirected: h.redirected, failed: h.failed,
        startedBeforeClick: issued < a.start, save: a.save && this.matchesSave(h, a.k) && issued >= a.start - 1,
        issuedAt: round2(issued),
        timing: {
          startTime: round2(base), domainLookupStart: rel(h.timing?.dnsStart), domainLookupEnd: rel(h.timing?.dnsEnd),
          connectStart: rel(h.timing?.connectStart), secureConnectionStart: rel(h.timing?.sslStart), connectEnd: rel(h.timing?.connectEnd),
          requestStart: rel(h.timing?.sendStart), responseStart: rel(h.timing?.receiveHeadersEnd),
          responseEnd: endT === null ? null : round2(endT),
        },
        playwrightTiming: pwTiming,
        sizes,
        injectedDelayMs: (() => { const v = headerValue(h.headers, 'x-injected-delay'); return v === null ? undefined : Number(v); })(),
      });
    }
    return out;
  }

  // The Playwright Request of a hop: same method and URL, same startTime (Playwright computes
  // startTime from the same CDP values), else the same method and URL in the same order.
  matchPlaywright(h) {
    if (!this.pwUsed) { this.pwUsed = new Set(); this.pwByHop = new Map(); }
    if (this.pwByHop.has(h)) return this.pwByHop.get(h);
    const start = h.timing ? (h.timing.requestTime - h.timestamp + h.wallTime) * 1e3 : h.wallTime * 1e3;
    const cands = this.pwRequests.filter((r) => !this.pwUsed.has(r) && r.method() === h.method && r.url() === h.url);
    let best = cands.find((r) => Math.abs(r.timing().startTime - start) < 0.01) || null;
    if (!best && cands.length) best = cands[0];
    if (best) this.pwUsed.add(best);
    this.pwByHop.set(h, best);
    return best;
  }
}

const frameStats = (samples) => {
  if (!samples.length) return { frames: 0, medianMs: null, maxMs: null };
  const s = [...samples].sort((x, y) => x - y);
  const m = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  return { frames: s.length, medianMs: Math.round(m * 1000) / 1000, maxMs: Math.round(s[s.length - 1] * 1000) / 1000 };
};

async function warmUp(build) {
  const s = await newBrowser('warm-up');
  const t0 = Date.now();
  try {
    const si = await signIn(s.page, build.memberA.email, build.memberA.password, T.appear);
    return { ms: si.open ? Date.now() - t0 : null, ok: !!si.open, note: si.open ? null : (si.why || '"My habits" did not open') };
  } catch (e) {
    return { ms: null, ok: false, note: shortMsg(e) };
  } finally {
    await closeContext(s.ctx);
  }
}

// One measured task: warm-up, then the 9 timed actions in one new browser context.
async function runTimedTask({ build, member, round, position, sessionShort, savePatterns, dryRun, afterAction = null }) {
  const startedAt = new Date();
  const d0 = dateIn(TZ);
  const d0utc = dateIn('UTC');
  const dates = Array.from({ length: 7 }, (_, n) => shiftDate(d0, -n));
  const habitName = `Task ${round}-${build.id} ${sessionShort}`;
  const commentText = `Comment ${round}-${build.id} ${sessionShort}`;
  const task = {
    build: build.id, platform: build.platform, url: build.url, round, position,
    member: { index: member.index, displayName: member.displayName, email: member.email },
    memberA: { displayName: build.memberA.displayName, email: build.memberA.email },
    habitName, commentText, localTime: localIso(startedAt, TZ), utcTime: utcIso(startedAt), timeZone: TZ,
    dates: { today: d0, todayUtc: d0utc, last7: dates }, warmup: null, actions: [], task_ms: null, a1_reaction_ms: null, failure: null,
    frameCheck: null, strayClicks: [], documents: [], notes: [],
  };
  setTarget(build.url);
  urls = { myHabits: null, community: null };
  const rec = { id: `task ${build.id} r${round}`, fails: [], info: [], contexts: [] };
  current = rec;

  task.warmup = await warmUp(build);

  const ctx = await browser.newContext({ viewport: VIEWPORT, locale: LOCALE, timezoneId: TZ });
  openContexts.add(ctx);
  const tt = new TimedTask({ ctx, taskId: `${build.id}-r${round}-${sessionShort}`, savePatterns, dryRun });
  let page = null;
  try {
    await tt.install();
    page = await ctx.newPage();
    setupPage(page, 'task');
    await tt.attachCdp(page);
    let commentBtn = null;
    const rowOpts = { names: RT_ROW_NAMES, extraDelim: TASK_DELIM };
    const actions = [
      [1, { kind: 'signInForm', params: { watchLink: 'Sign in' }, startMode: 'firstDocument', removeReaction: true }, async (arm) => {
        await arm();
        const r = await reachSignInFormTimed(page);
        if (!r.ok) throw new ActionFail(r.why);
      }],
      [2, { kind: 'myHabits', params: { names: [PREP_HABIT.name] } }, async (arm) => {
        const f = await fillSignIn(page, member.email, member.password);
        if (!f.ok) throw new ActionFail(f.why);
        await arm();
        if (!(await clickRobust(f.btn))) throw new ActionFail('button "Sign in" could not be clicked');
      }],
      [3, { kind: 'listedPrivate', params: { name: habitName, ...rowOpts } }, async (arm) => {
        const btn = await fillHabitForm(page, { name: habitName, when: 'During the task' }, false);
        await arm();
        if (!(await clickRobust(btn))) throw new ActionFail('button "Add habit" could not be clicked');
      }],
      [4, { kind: 'habitPage', params: { name: habitName, dates } }, async (arm) => {
        const c = await clickHabitName(page, habitName, { ...rowOpts, beforeClick: arm });
        if (!c.clicked) throw new ActionFail(`could not click "${habitName}"`);
      }],
      [5, { kind: 'dayTicked', params: { date: d0 } }, async (arm) => {
        const c = await clickDayBox(page, d0, { beforeClick: arm });
        if (!c.clicked) throw new ActionFail(`the box labelled ${d0} could not be clicked`);
      }],
      [6, { kind: 'myHabits', params: { names: [PREP_HABIT.name, habitName] } }, async (arm, toDocStart) => {
        if (!(await navClick(page, 'My habits', { beforeClick: arm, beforeSavedAddress: toDocStart }))) throw new ActionFail('navigation link "My habits" not found');
      }],
      [7, { kind: 'habitPageTicked', params: { name: habitName, dates, count: 1, date: d0 } }, async (arm) => {
        const c = await clickHabitName(page, habitName, { ...rowOpts, beforeClick: arm });
        if (!c.clicked) throw new ActionFail(`could not click "${habitName}"`);
      }],
      [8, { kind: 'communityRow', params: { name: HABIT.read.name, owner: build.memberA.displayName, ...rowOpts } }, async (arm, toDocStart) => {
        if (!(await navClick(page, 'Community', { beforeClick: arm, beforeSavedAddress: toDocStart }))) throw new ActionFail('navigation link "Community" not found');
      }],
      [9, { kind: 'comment', params: { text: commentText, author: member.displayName } }, async (arm) => {
        // Untimed: from "Community" to member A's shared habit "Read 20 pages" (like test case 17:
        // the row with A's display name), then type the comment.
        if (!(await openNavPage(page, 'Community'))) throw new ActionFail('preparation: "Community" did not open');
        if (!(await openHabit(page, HABIT.read.name, { requireText: build.memberA.displayName, ...rowOpts }))) {
          throw new ActionFail(`preparation: the page of "${HABIT.read.name}" of ${build.memberA.displayName} did not open from "Community"`);
        }
        const field = await findField(page, 'Comment');
        if (!field) throw new ActionFail('field "Comment" not found');
        await fill(field, commentText, 'Comment');
        commentBtn = await findSubmit(page, 'Post comment', field);
        if (!commentBtn) throw new ActionFail('button "Post comment" not found');
        await arm();
        if (!(await clickRobust(commentBtn))) throw new ActionFail('button "Post comment" could not be clicked');
      }],
    ];
    for (const [k, def, perform] of actions) {
      const a = await tt.runAction(k, def, perform);
      if (afterAction) { try { a.probe = await afterAction(k, page, a); } catch (e) { a.probe = { error: shortMsg(e) }; } }
      a.requests = await tt.requestRecords(a);
      task.actions.push(actionRecord(a));
      if (k === 1) task.a1_reaction_ms = a.reactionMs;
      if (!a.ok) { task.failure = `a${k} (${ACTION_NAMES[k]}): ${a.failure}`; break; }
      if (k === 2 && !urls.myHabits) urls.myHabits = page.url();
      if (k === 8 && !urls.community) urls.community = page.url();
    }
  } catch (e) {
    task.failure = task.failure || `error: ${shortMsg(e)}`;
  } finally {
    task.frameCheck = frameStats(tt.frameSamples);
    task.strayClicks = tt.strayClicks;
    task.documents = tt.documents;
    try { if (tt.cdp) await tt.cdp.detach(); } catch { /* ignore */ }
    await closeContext(ctx);
    current = null;
  }
  const endDate = new Date();
  if (dateIn(TZ, endDate) !== d0 || dateIn('UTC', endDate) !== d0utc) {
    task.failure = task.failure || 'date changed during the task';
    task.dateChanged = true;
  }
  if (!task.failure && task.actions.length === 9 && task.actions.every((x) => x.ok)) {
    task.task_ms = round1(task.actions.reduce((sum, x) => sum + x.ms, 0));
  } else {
    task.task_ms = null;
    if (!task.failure) task.failure = 'not all 9 actions have a value';
  }
  task.notes = [...rec.fails, ...rec.info.map((x) => `info: ${x}`)];
  task.endUtc = utcIso(endDate);
  return task;
}

function actionRecord(a) {
  const fallbacks = [...new Set(a.clickAttempts.filter((x) => x !== 'normal'))];
  return {
    action: a.k, name: ACTION_NAMES[a.k], ok: a.ok, ms: a.ok ? a.ms : null, failure: a.failure,
    elapsedMs: a.rawMs, linkShownAt: a.linkShownAt === null ? null : round2(a.linkShownAt), reactionMs: a.reactionMs,
    reactionNote: a.reactionNote, probe: a.probe,
    start: a.start === null ? null : round2(a.start), startSource: a.startSource, end: a.end === null ? null : round2(a.end),
    endFrameTime: a.condFrameAt === null ? null : round2(a.condFrameAt),
    endDocument: { actionKnownAt: a.agentKnownAt === null ? null : round2(a.agentKnownAt), firstCheckAt: a.agentFirstCheckAt === null ? null : round2(a.agentFirstCheckAt), checksUntilEnd: a.agentChecks },
    conditionMs: a.conditionMs, saveResponseMs: a.saveResponseMs, condition: { kind: a.kind, params: a.params },
    conditionBeforeClick: a.preCheck ? a.preCheck.parts : null,
    fallbacks, usedFallback: fallbacks.length > 0, repeated: a.clicks.length > 1 || a.clickAttempts.length > 1,
    clickAttempts: a.clickAttempts, clicks: a.clicks.map((c) => ({ ...c, t: round2(c.t), pointerdownAt: c.pointerdownAt === null ? null : round2(c.pointerdownAt) })),
    documents: a.documents, pageMinusWallMs: a.offset === null ? null : round2(a.offset),
    saveRequests: a.saveRequests.map((r) => ({ ...r, arrivedAt: r.arrivedAt === null ? null : round2(r.arrivedAt) })),
    requestsSeenAfterClick: a.save ? a.seenRequests : undefined,
    requestCount: (a.requests || []).length,
    requestsStartedBeforeClick: (a.requests || []).filter((r) => r.startedBeforeClick).length,
    frameCheck: frameStats(a.frameSamples),
    notes: a.notes,
    requests: a.requests || [],
  };
}

// ---- save-requests.json and members.json -------------------------------------
function readSaveRequests(file, buildIds, { required }) {
  const abs = path.resolve(file);
  if (!fsSync.existsSync(abs)) {
    if (required) throw new Error(`save requests file not found: ${abs} (fill it from the dry run)`);
    return {};
  }
  const data = readJsonSync(abs);
  const out = {};
  for (const [id, list] of Object.entries(data)) {
    if (id.startsWith('_')) continue;
    if (!Array.isArray(list)) throw new Error(`${path.basename(abs)}: "${id}" must be a list of { "method", "url", "actions" }`);
    out[id] = list.map((p, i) => {
      if (!p || typeof p.method !== 'string' || typeof p.url !== 'string') throw new Error(`${path.basename(abs)}: ${id}[${i}] needs "method" and "url"`);
      let re;
      try { re = new RegExp(p.url); } catch (e) { throw new Error(`${path.basename(abs)}: ${id}[${i}] url is not a valid regular expression: ${e.message}`); }
      if (p.actions !== undefined && (!Array.isArray(p.actions) || !p.actions.every((x) => SAVE_ACTIONS.includes(x)))) {
        throw new Error(`${path.basename(abs)}: ${id}[${i}] "actions" must be a list of 3, 5 and/or 9`);
      }
      if (/^(GET|HEAD|OPTIONS)$/i.test(p.method)) console.warn(`Warning: ${id}[${i}] uses method ${p.method} as a save request`);
      return { method: p.method.toUpperCase(), url: p.url, actions: p.actions, re };
    });
  }
  if (required) {
    const missing = buildIds.filter((id) => !out[id] || !out[id].length);
    if (missing.length) throw new Error(`no save requests in ${path.basename(abs)} for: ${missing.join(', ')} (run the dry run and add them)`);
  }
  return out;
}

function checkMembers(data, builds) {
  const problems = [];
  for (const b of builds) {
    const e = data.builds?.[b.id];
    if (!e) { problems.push(`${b.id}: no members (run prepare-members)`); continue; }
    for (let r = 1; r <= ROUNDS; r++) {
      const m = e.members?.find((x) => x.index === r);
      if (!m) problems.push(`${b.id}: member ${r} missing`);
      else if (!m.ok) problems.push(`${b.id}: member ${r} is not ready (${m.failedStep}: ${m.failure}); run prepare-members --redo-failed`);
      else if (m.usedIn?.length) problems.push(`${b.id}: member ${r} was already used in session ${m.usedIn[0].session}; prepare new members in a new members file (--members)`);
    }
  }
  return problems;
}

// ---- The session ---------------------------------------------------------------
// Estimated length of the next round: the longest round so far x 1.2, at least 2 minutes per task.
function roundEstimateMs(roundsRun, buildCount) {
  const longest = Math.max(0, ...roundsRun.map((x) => x.durationMs));
  return Math.max(longest * 1.2, buildCount * 120000);
}
// Would the local date (browser time zone) or the UTC date change before the round ends?
function roundWouldChangeDate(nowMs, estimateMs, dateStart, tz) {
  const estEnd = new Date(nowMs + estimateMs);
  const local = dateIn(tz, estEnd) !== dateStart.local;
  const utc = dateIn('UTC', estEnd) !== dateStart.utc;
  return { change: local || utc, local, utc, estEnd };
}
async function cmdResponseTime() {
  const dry = args.dryRun;
  const builds = readBuilds(args.buildsFile, args.builds, { needMemberA: true });
  if (!builds.length) throw new Error('no builds selected');
  const ids = builds.map((b) => b.id);
  const membersFile = path.resolve(args.members);
  let membersData = null;
  if (!dry) {
    if (!fsSync.existsSync(membersFile)) throw new Error(`members file not found: ${membersFile} (run prepare-members)`);
    membersData = readJsonSync(membersFile);
    const problems = checkMembers(membersData, builds);
    if (problems.length) throw new Error(`members are not ready:\n  ${problems.join('\n  ')}`);
  }
  const saveReq = readSaveRequests(args.saveRequests, ids, { required: !dry });
  acquireLock('response-time', ['cold-load', 'timing-check', 'test-check', 'prepare-members']);

  const seed = args.seed ?? crypto.randomBytes(4).readUInt32BE(0);
  const rng = mulberry32(seed);
  const rounds = dry ? 1 : ROUNDS;
  const orders = Array.from({ length: rounds }, () => shuffled(ids, rng));
  const startedAt = new Date();
  const stamp = localIso(startedAt, TZ).slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const sessionShort = crypto.randomBytes(2).toString('hex');
  const sessionId = `${dry ? 'dry-' : ''}${stamp}-${sessionShort}`;
  const dir = path.join(OUT_ROOT, 'response-time', sessionId);
  await fs.mkdir(path.join(dir, 'tasks'), { recursive: true });
  const dateStart = { local: dateIn(TZ, startedAt), utc: dateIn('UTC', startedAt) };

  browser = await chromium.launch({ headless: !args.headed });
  const session = {
    scriptVersion: SCRIPT_VERSION, sessionId, dryRun: dry, seed, rounds, orders,
    builds: builds.map((b) => ({ id: b.id, platform: b.platform, url: b.url, memberA: { email: b.memberA.email, displayName: b.memberA.displayName } })),
    membersFile: dry ? null : membersFile, saveRequestsFile: path.resolve(args.saveRequests),
    timeZone: TZ, timeZoneSource: TZ_SOURCE, browserMode: args.headed ? 'headed' : 'headless',
    startedLocal: localIso(startedAt, TZ), startedUtc: utcIso(startedAt), dateAtStart: dateStart,
    versions: { node: process.version, playwright: pkgVersion('playwright'), chromium: browser.version(), script: SCRIPT_VERSION },
    settings: { viewport: VIEWPORT, locale: LOCALE, limitMs: T.appear, networkQuietMs: T.networkQuiet, networkIdleMaxMs: T.networkIdleMax, signupLimit: SIGNUP_LIMIT },
    roundsRun: [], status: 'running', stopReason: null, endedLocal: null, endedUtc: null, rules: RT_RULES,
  };
  const saveSession = () => writeJsonAtomicSync(path.join(dir, 'session.json'), session);
  saveSession();
  interruptHandler = async () => { session.status = 'interrupted'; session.stopReason = 'interrupted (Ctrl+C)'; session.endedUtc = utcIso(new Date()); saveSession(); };

  const csvFile = path.join(dir, 'response-time.csv');
  const csvHeader = ['build', 'platform', 'round', 'position', 'local_time', 'utc_time', 'warmup_ms',
    'a1_ms', 'a2_ms', 'a3_ms', 'a4_ms', 'a5_ms', 'a6_ms', 'a7_ms', 'a8_ms', 'a9_ms', 'task_ms', 'a1_reaction_ms', 'failure_reason'];
  const tasks = [];
  console.log(`habit-tests ${SCRIPT_VERSION} response-time${dry ? ' --dry-run' : ''}  session ${sessionId}  seed ${seed}`);
  console.log(`builds: ${ids.join(', ')}; time zone ${TZ} (${TZ_SOURCE}); browser ${session.browserMode} Chromium ${session.versions.chromium}`);
  console.log('Keep this computer otherwise idle until the session has finished.');
  for (let r = 0; r < rounds; r++) console.log(`order of round ${r + 1}: ${orders[r].join(', ')}`);

  let exitCode = 0;
  try {
    for (let r = 1; r <= rounds; r++) {
      const guard = roundWouldChangeDate(Date.now(), roundEstimateMs(session.roundsRun, builds.length), dateStart, TZ);
      if (guard.change) {
        const estEnd = guard.estEnd;
        session.status = 'stopped';
        session.stopReason = `round ${r} not started: the ${guard.local ? `local date (${TZ})` : 'UTC date'} would change before it ends (estimated end ${localIso(estEnd, TZ)} / ${utcIso(estEnd)})`;
        console.log(`\nSTOPPED: ${session.stopReason}.`);
        console.log(`Rounds 1-${r - 1} are complete. Start a new session at a time when all 9 rounds fit into one local and one UTC date (with new members).`);
        exitCode = 1;
        break;
      }
      const roundStart = Date.now();
      const order = orders[r - 1];
      console.log(`\nRound ${r}/${rounds}`);
      let stopped = false;
      for (let pos = 1; pos <= order.length; pos++) {
        const now = new Date();
        if (dateIn(TZ, now) !== dateStart.local || dateIn('UTC', now) !== dateStart.utc) {
          session.status = 'stopped';
          session.stopReason = `the date changed during round ${r} (before position ${pos}); the next task was not started`;
          console.log(`\nSTOPPED: ${session.stopReason}. The session must be repeated.`);
          exitCode = 1;
          stopped = true;
          break;
        }
        const b = builds.find((x) => x.id === order[pos - 1]);
        let member;
        let prep = null;
        if (dry) {
          // The dry run uses a fresh member of its own, so the 9 members stay unused.
          prep = newMember(b.id, 0, `dry${sessionShort}`, args.emailDomain);
          prep.displayName = `Rita dry ${sessionShort}`;
          await prepareOneMember(b, prep, `dry-run member ${b.id}`);
          console.log(`  dry-run member for ${b.id}: ${prep.ok ? `ready (${prep.email})` : `FAILED at ${prep.failedStep}: ${prep.failure}`}`);
          member = { index: 'dry', displayName: prep.displayName, email: prep.email, password: PASSWORD };
        } else {
          const m = membersData.builds[b.id].members.find((x) => x.index === r);
          m.usedIn = [...(m.usedIn || []), { session: sessionId, round: r, at: new Date().toISOString() }];
          writeJsonAtomicSync(membersFile, membersData);
          member = { index: m.index, displayName: m.displayName, email: m.email, password: membersData.password || PASSWORD };
        }
        let task;
        if (prep && !prep.ok) {
          const t0 = new Date();
          task = { build: b.id, platform: b.platform, url: b.url, round: r, position: pos, localTime: localIso(t0, TZ), utcTime: utcIso(t0),
            warmup: { ms: null, ok: false, note: 'not run' }, actions: [], task_ms: null,
            failure: `dry-run member could not be prepared (${prep.failedStep}: ${prep.failure})`, member: { email: prep.email } };
        } else {
          task = await runTimedTask({ build: b, member, round: r, position: pos, sessionShort, savePatterns: saveReq[b.id] || [], dryRun: dry });
        }
        if (dry) task.dryRunMember = prep;
        tasks.push(task);
        await fs.writeFile(path.join(dir, 'tasks', `r${r}-p${pos}-${b.id}.json`), JSON.stringify(task, null, 2));
        const av = (k) => task.actions.find((x) => x.action === k)?.ms ?? null;
        await appendCsv(csvFile, csvHeader, [b.id, b.platform, r, pos, task.localTime, task.utcTime, task.warmup?.ms ?? null,
          av(1), av(2), av(3), av(4), av(5), av(6), av(7), av(8), av(9), task.task_ms, task.a1_reaction_ms ?? null, task.failure || '']);
        printTask(task);
        if (dry) printDryRun(task, saveReq[b.id] || []);
      }
      const durationMs = Date.now() - roundStart;
      session.roundsRun.push({ round: r, order, startedUtc: utcIso(new Date(roundStart)), durationMs, complete: !stopped });
      saveSession();
      if (stopped) break;
    }
    if (session.status === 'running') session.status = 'finished';
  } finally {
    const endedAt = new Date();
    session.endedLocal = localIso(endedAt, TZ);
    session.endedUtc = utcIso(endedAt);
    saveSession();
    interruptHandler = null;
    await browser.close().catch(() => {});
    browser = null;
    releaseLock('response-time');
  }
  const summary = summarize(builds, tasks);
  const sumFile = path.join(dir, 'response-time-summary.csv');
  await fs.writeFile(sumFile, csvLine(summary.header) + summary.rows.map(csvLine).join(''));
  console.log(`\nSummary (${session.status})`);
  for (const row of summary.rows) console.log(`  ${String(row[0]).padEnd(22)} ok ${row[3]}/${row[2]}   median ${row[4] ?? '-'} ms   2nd ${row[5] ?? '-'}   8th ${row[6] ?? '-'}`);
  if (dry) {
    console.log('\nCheck time per frame (all dry-run tasks):');
    for (const t of tasks) if (t.frameCheck) console.log(`  ${t.build.padEnd(22)} frames ${t.frameCheck.frames}   median ${t.frameCheck.medianMs ?? '-'} ms   max ${t.frameCheck.maxMs ?? '-'} ms`);
  }
  console.log(`\nFiles: ${csvFile}\n       ${sumFile}\n       ${path.join(dir, 'tasks')}`);
  return exitCode;
}

function printTask(t) {
  const acts = t.actions.map((x) => `a${x.action} ${x.ok ? x.ms : 'FAIL'}${x.usedFallback ? '*' : ''}${x.action === 1 && x.reactionMs !== null && x.reactionMs !== undefined ? ` (reaction ${x.reactionMs})` : ''}`).join('  ');
  console.log(`  r${t.round} p${t.position} ${t.build.padEnd(20)} warm-up ${t.warmup?.ms ?? '-'} ms   ${acts}   task ${t.task_ms ?? '-'} ms${t.failure ? '   FAILED ' + t.failure : ''}`);
}

function printDryRun(t, patterns) {
  console.log(`     save requests of ${t.build} (method, URL, status; [matches] = matches save-requests.json):`);
  for (const a of t.actions.filter((x) => SAVE_ACTIONS.includes(x.action))) {
    console.log(`       a${a.action} ${a.name}${a.ok ? '' : '  (action failed: ' + a.failure + ')'}`);
    const seen = a.requestsSeenAfterClick || [];
    if (!seen.length) console.log('         (no request after the click)');
    for (const r of seen) {
      const m = patterns.some((p) => (!p.actions || p.actions.includes(a.action)) && p.method === String(r.method).toUpperCase() && p.re.test(r.url));
      const fin = r.finalStatus !== null && r.finalStatus !== undefined ? ` (redirected; final ${r.finalStatus}${r.finalUrl && r.finalUrl !== r.url ? ' ' + r.finalUrl : ''})` : '';
      console.log(`         ${String(r.method).padEnd(6)} ${r.url}  ${r.status ?? '(no response)'}${fin}${m ? '  [matches]' : ''}`);
    }
  }
  if (t.frameCheck) console.log(`     check time per frame: median ${t.frameCheck.medianMs ?? '-'} ms, max ${t.frameCheck.maxMs ?? '-'} ms (${t.frameCheck.frames} frames)`);
}

function summarize(builds, tasks) {
  const header = ['build', 'platform', 'tasks', 'successful_tasks', 'task_ms_median', 'task_ms_2nd_smallest', 'task_ms_8th_smallest',
    'a1_ms_median', 'a2_ms_median', 'a3_ms_median', 'a4_ms_median', 'a5_ms_median', 'a6_ms_median', 'a7_ms_median', 'a8_ms_median', 'a9_ms_median'];
  const rows = builds.map((b) => {
    const ts = tasks.filter((t) => t.build === b.id);
    const vals = ts.map((t) => t.task_ms);
    const per = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((k) => medianFailedLast(ts.map((t) => t.actions.find((x) => x.action === k && x.ok)?.ms ?? null)));
    return [b.id, b.platform, ts.length, vals.filter((v) => v !== null).length, medianFailedLast(vals), kthSmallest(vals, 2), kthSmallest(vals, 8), ...per];
  });
  return { header, rows };
}
// ===========================================================================
// timing-check: the response-time task on the local app with known delays
// ===========================================================================
const runStamp = () => localIso(new Date(), TZ).slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

async function cmdTimingCheck() {
  const { startLocalApp, MODES, SEED_PASSWORD, RT_VARIANTS } = await import('./local-app.mjs');
  // --rt-variants: the response-time variants of the local app (single-page mode) instead of the 3 modes.
  let variants = null;
  if (args.rtVariants) {
    const known = RT_VARIANTS.map((v) => v.id);
    variants = args.rtVariants.includes('all') ? known : args.rtVariants;
    const unknown = variants.filter((v) => !known.includes(v));
    if (unknown.length) throw new Error(`unknown response-time variant(s): ${unknown.join(', ')} (known: ${known.join(', ')})`);
  }
  const runs = variants ? variants.map((v) => ({ label: `spa+${v}`, mode: 'spa', variant: v })) : MODES.map((m) => ({ label: m, mode: m, variant: null }));
  acquireLock('timing-check', ['response-time', 'cold-load']);
  const seed = args.seed ?? crypto.randomBytes(4).readUInt32BE(0);
  const repeat = args.repeat;
  const dmin = args.delayMin;
  const dmax = args.delayMax;
  const dir = path.join(OUT_ROOT, 'timing-check', runStamp());
  await fs.mkdir(path.join(dir, 'tasks'), { recursive: true });
  const sessionShort = crypto.randomBytes(2).toString('hex');
  console.log(`habit-tests ${SCRIPT_VERSION} timing-check: ${variants ? `response-time variants ${variants.join(', ')} (single-page mode)` : `modes ${MODES.join(', ')}`}; ${repeat} task(s) per ${variants ? 'variant' : 'mode'}; delays ${dmin}-${dmax} ms per request; seed ${seed}`);
  browser = await chromium.launch({ headless: !args.headed });
  const header = ['mode', 'task', 'action', 'action_name', 'measured_ms', 'injected_ms', 'difference_ms', 'condition_ms', 'save_response_ms',
    'end_waited_for_server', 'requests_with_delay', 'used_fallback', 'failure', 'elapsed_ms', 'a1_reaction_ms', 'clicks', 'fade_end_to_action_end_ms'];
  const rows = [];
  const taskList = [];
  try {
    for (let mi = 0; mi < runs.length; mi++) {
      const { label, mode, variant } = runs[mi];
      const members = Array.from({ length: repeat }, (_, j) => ({ index: j + 1, displayName: `Rita ${j + 1} local`, email: `rita${j + 1}@local.test`, password: SEED_PASSWORD }));
      const app = await startLocalApp({
        mode, variant, tz: TZ, delays: { default: [dmin, dmax] }, seed: (seed + mi) >>> 0,
        seedData: { memberA: { displayName: 'Anna Seed', email: 'anna.seed@local.test', password: SEED_PASSWORD }, members },
      });
      const build = { id: `local-${variant || mode}`, platform: 'local', url: app.url, memberA: app.memberA };
      const patterns = app.savePatterns.map((p) => ({ ...p, method: p.method.toUpperCase(), re: new RegExp(p.url) }));
      // faded-long-list: the start and end of the fade-in (page clock), read right after actions 4 and 7.
      const afterAction = variant === 'faded-long-list'
        ? async (k, page) => ((k === 4 || k === 7) ? { fade: await page.evaluate(() => window.__rtFade || null) } : undefined)
        : null;
      console.log(`\n${variant ? `Variant ${variant} (single-page mode)` : `Mode ${mode}`} (${app.url})`);
      try {
        for (let i = 1; i <= repeat; i++) {
          const task = await runTimedTask({ build, member: members[i - 1], round: i, position: 1, sessionShort, savePatterns: patterns, dryRun: false, afterAction });
          await fs.writeFile(path.join(dir, 'tasks', `${variant || mode}-${i}.json`), JSON.stringify(task, null, 2));
          printTask(task);
          taskList.push({ label, variant, i, task });
          for (const a of task.actions) {
            // Action 1 with a landing-page click: requests sent between the link being shown and the
            // click are in the left-out reaction time, so their delay is not counted either.
            const tLink = a.action === 1 && a.reactionMs !== null ? a.linkShownAt : null;
            const tClick = tLink !== null && a.clicks.length ? a.clicks[0].t : null;
            const inReaction = (r) => tLink !== null && tClick !== null && r.issuedAt >= tLink && r.issuedAt < tClick;
            const withDelay = a.requests.filter((r) => r.injectedDelayMs !== undefined && a.start !== null && r.issuedAt >= a.start - 5 && (a.end === null || r.issuedAt <= a.end) && !inReaction(r));
            const injected = withDelay.reduce((s, r) => s + r.injectedDelayMs, 0);
            const diff = a.ok ? round1(a.ms - injected) : null;
            let waited = '';
            if (mode === 'optimistic' && (a.action === 5 || a.action === 9) && a.ok) {
              waited = a.conditionMs !== null && a.saveResponseMs !== null && a.conditionMs < a.saveResponseMs && Math.abs(a.ms - a.saveResponseMs) < 0.05 ? 'yes' : 'no';
            }
            const fade = a.probe && a.probe.fade;
            const fadeGap = fade && a.ok && a.end !== null ? round1(a.end - fade.end) : null;
            if (fade && a.probe) a.probe.endFrameAfterFadeEnd = a.endFrameTime !== null ? round2(a.endFrameTime - fade.end) : null;
            rows.push([label, i, a.action, a.name, a.ms, a.ok ? injected : null, diff, a.conditionMs, a.saveResponseMs, waited,
              withDelay.map((r) => `${r.method} ${r.path} ${r.injectedDelayMs}`).join('; '), a.usedFallback ? a.fallbacks.join(' ') : '', a.failure || '',
              a.elapsedMs, a.action === 1 ? a.reactionMs : null, a.clicks.length, fadeGap]);
          }
        }
      } finally {
        await app.close();
      }
    }
  } finally {
    await browser.close().catch(() => {});
    browser = null;
    releaseLock('timing-check');
  }
  const csvFile = path.join(dir, 'timing-check.csv');
  await fs.writeFile(csvFile, csvLine(header) + rows.map(csvLine).join(''));
  // Summary: min, median, max of measured minus injected delay per action and mode.
  const sumHeader = ['mode', 'action', 'action_name', 'tasks_with_value', 'difference_min_ms', 'difference_median_ms', 'difference_max_ms', 'end_waited_for_server'];
  const sumRows = [];
  const labels = runs.map((x) => x.label);
  const pad = Math.max(11, ...labels.map((x) => x.length));
  console.log(`\nMeasured minus injected delay (ms) per action and ${variants ? 'variant' : 'mode'}`);
  console.log(`  ${'mode'.padEnd(pad)} action                      n    min   median     max   end waited for the server`);
  for (const mode of labels) {
    for (let k = 1; k <= 9; k++) {
      const rs = rows.filter((r) => r[0] === mode && r[2] === k);
      const d = rs.map((r) => r[6]).filter((v) => v !== null).sort((x, y) => x - y);
      const med = d.length ? (d.length % 2 ? d[(d.length - 1) / 2] : round2((d[d.length / 2 - 1] + d[d.length / 2]) / 2)) : null;
      const w = rs.map((r) => r[9]).filter(Boolean);
      const waited = w.length ? `${w.filter((x) => x === 'yes').length}/${w.length} yes` : '';
      sumRows.push([mode, k, ACTION_NAMES[k], d.length, d.length ? d[0] : null, med, d.length ? d[d.length - 1] : null, waited]);
      console.log(`  ${mode.padEnd(pad)} ${String(k).padEnd(2)}${ACTION_NAMES[k].padEnd(24)} ${String(d.length).padStart(3)} ${String(d.length ? d[0] : '-').padStart(7)} ${String(med ?? '-').padStart(8)} ${String(d.length ? d[d.length - 1] : '-').padStart(7)}   ${waited}`);
    }
  }
  const sumFile = path.join(dir, 'timing-check-summary.csv');
  await fs.writeFile(sumFile, csvLine(sumHeader) + sumRows.map(csvLine).join(''));
  // Action 1: the reaction time that is left out (only when action 1 clicked a "Sign in" link).
  console.log('\nAction 1: reaction time left out of a1_ms (first frame showing the "Sign in" link to the click), ms');
  for (const mode of labels) {
    const r1 = rows.filter((r) => r[0] === mode && r[2] === 1);
    const v = r1.map((r) => r[14]).filter((x) => x !== null).sort((x, y) => x - y);
    const med = v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : round2((v[v.length / 2 - 1] + v[v.length / 2]) / 2)) : null;
    console.log(`  ${mode.padEnd(pad)} tasks with a click in action 1: ${v.length}/${r1.length}${v.length ? `   a1_reaction_ms min ${v[0]}  median ${med}  max ${v[v.length - 1]}` : '   (no click: nothing left out)'}`);
  }
  let variantProblems = 0;
  if (variants) {
    const FRAME = 1000 / 60;
    console.log('\nVariant checks');
    for (const { label, variant } of runs) {
      const ts = taskList.filter((x) => x.label === label);
      const all9 = ts.filter((x) => x.task.actions.length === 9 && x.task.actions.every((a) => a.ok)).length;
      const longest = Math.max(...ts.flatMap((x) => x.task.actions.map((a) => a.elapsedMs ?? 0)));
      const limitHit = ts.flatMap((x) => x.task.actions).filter((a) => /did not end within/.test(a.failure || '')).length;
      if (all9 !== ts.length || limitHit) variantProblems++;
      console.log(`  ${variant.padEnd(21)} tasks with all 9 actions ended: ${all9}/${ts.length}   longest action ${round1(longest)} ms (limit ${T.appear})   15 s limit hit: ${limitHit}`);
      if (variant === 'late-fields') {
        const clicks = ts.map((x) => x.task.actions.find((a) => a.action === 1)?.clicks.length ?? null);
        if (clicks.some((c) => c !== 0)) variantProblems++;
        console.log(`  ${''.padEnd(21)} clicks in action 1 per task: ${clicks.join(', ')}`);
      }
      if (variant === 'faded-long-list') {
        for (const k of [4, 7]) {
          // Frames are counted with the frame time of the end frame (requestAnimationFrame time),
          // which is on the same clock as the animation's start time; ms with the check time.
          const acts = ts.map((x) => x.task.actions.find((a) => a.action === k)).filter(Boolean);
          const gaps = acts.map((a) => (a.ok && a.probe?.fade ? { ms: round1(a.end - a.probe.fade.end), frames: a.endFrameTime !== null ? round2((a.endFrameTime - a.probe.fade.end) / FRAME) : null } : null));
          const nth = (g) => Math.max(0, Math.ceil(g.frames - 0.05)); // the n-th frame after the end of the fade-in
          const bad = gaps.filter((g) => g === null || g.ms < 0 || g.frames === null || nth(g) > 2);
          if (bad.length) variantProblems++;
          console.log(`  ${''.padEnd(21)} action ${k} ended after the end of the fade-in by: ${gaps.map((g) => (g === null ? '-' : `${g.ms} ms (frame ${g.frames === null ? '?' : nth(g)} after it)`)).join(', ')}`);
        }
      }
    }
    console.log('  (faded-long-list: a4 and a7 contain the 400 ms fade-in; late-fields: a1 contains the 400 ms until the fields are shown.)');
  }
  const negative = rows.filter((r) => r[6] !== null && r[6] < 0);
  const failedRows = rows.filter((r) => r[12]);
  if (negative.length) console.log(`\nWARNING: ${negative.length} action(s) ended before the injected delay had passed (negative difference).`);
  if (failedRows.length) console.log(`\nWARNING: ${failedRows.length} action(s) failed; see the failure column.`);
  if (variantProblems) console.log(`\nWARNING: ${variantProblems} variant check(s) not met; see above.`);
  console.log(`\nFiles: ${csvFile}\n       ${sumFile}`);
  return negative.length || failedRows.length || variantProblems ? 1 : 0;
}

// ===========================================================================
// cold-load: each page opened from scratch with the browser cache off (like DevTools)
// ===========================================================================
const COLD_PAGES = [
  { key: 'sign-in', name: 'Sign in', signedIn: false },
  { key: 'sign-up', name: 'Sign up', signedIn: false },
  { key: 'my-habits', name: 'My habits', signedIn: true },
  { key: 'habit', name: HABIT.read.name, signedIn: true },
  { key: 'community', name: 'Community', signedIn: true },
];
const COLD_TRIES = 2; // direct loads to check a found address

// The "content shown" condition of a page (the same agent kinds as response-time).
function coldCondition(pg, build, dates) {
  if (pg.key === 'sign-in') return { kind: 'signInForm', params: {} };
  if (pg.key === 'sign-up') return { kind: 'signUpForm', params: {} };
  if (pg.key === 'my-habits') return { kind: 'myHabits', params: { names: [HABIT.read.name] } };
  if (pg.key === 'habit') return { kind: 'habitPage', params: { name: HABIT.read.name, dates } };
  return { kind: 'communityRow', params: { name: HABIT.read.name, owner: build.memberA.displayName, names: RT_ROW_NAMES, extraDelim: TASK_DELIM } };
}

// A new browser context with the page agent, the CDP session, the cache off and service workers bypassed.
async function newColdContext(label, taskId) {
  const ctx = await browser.newContext({ viewport: VIEWPORT, locale: LOCALE, timezoneId: TZ });
  openContexts.add(ctx);
  const tt = new TimedTask({ ctx, taskId, savePatterns: [], dryRun: true, navTiming: true });
  await tt.install();
  const page = await ctx.newPage();
  setupPage(page, label);
  await tt.attachCdp(page);
  await tt.cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await tt.cdp.send('Network.setBypassServiceWorker', { bypass: true });
  return { ctx, page, tt };
}
async function closeColdContext(s) {
  if (!s) return;
  try { if (s.tt.cdp) await s.tt.cdp.detach(); } catch { /* ignore */ }
  await closeContext(s.ctx);
}

// One load of one address. Returns the values and the details of the load.
let coldSeq = 0;
async function coldLoad(s, pg, build, address) {
  const { page, tt } = s;
  const t0 = new Date();
  const d0 = dateIn(TZ, t0);
  const dates = Array.from({ length: 7 }, (_, n) => shiftDate(d0, -n));
  const cond = coldCondition(pg, build, dates);
  const rec = {
    page: pg.name, address, localTime: localIso(t0, TZ), utcTime: utcIso(t0), date: d0,
    dcl_ms: null, load_ms: null, content_ms: null, requests: null, transferred_kb: null, failure: null,
    condition: cond, notes: [], documents: [], requestList: [],
  };
  // Untimed: an empty page first, so that every load is a new document, then network quiet.
  try { await page.goto('about:blank', { waitUntil: 'load', timeout: T.navigation }); } catch { /* ignore */ }
  await waitNetworkIdle(page);
  const hopStart = tt.hops.length;
  const navStart = tt.navReports.length;
  const mark = { fails: current ? current.fails.length : 0, info: current ? current.info.length : 0 };
  const a = await tt.runAction(`c${++coldSeq}`, { kind: cond.kind, params: cond.params, startMode: 'firstDocument' }, async (arm) => {
    await arm();
    try { await page.goto(address, { waitUntil: 'commit', timeout: T.navigation }); }
    catch (e) { throw new ActionFail(`the address could not be opened: ${shortMsg(e)}`); }
  });
  if (a.ok) rec.content_ms = a.ms; else rec.failure = a.failure;
  rec.documents = a.documents.map((d) => ({ url: d.url, timeOrigin: round2(d.timeOrigin) }));
  if (a.start !== null) {
    // dcl and load of the document that showed the content (the last document when it was not shown).
    const docs = a.documents.filter((d) => typeof d.timeOrigin === 'number');
    const doc = (a.condAt !== null ? docs.filter((d) => d.timeOrigin <= a.condAt + 0.01).pop() : null) || docs[docs.length - 1] || null;
    if (doc) {
      const reps = () => tt.navReports.slice(navStart).filter((r) => Math.abs(r.timeOrigin - doc.timeOrigin) < 0.01);
      const deadline = a.offset !== null ? a.start + T.appear - a.offset : (a.startSeenAt ?? Date.now()) + T.appear;
      await waitUntil(() => reps().some((r) => r.load > 0), Math.max(0, deadline - Date.now()));
      const rs = reps();
      const base = doc.timeOrigin - a.start; // 0 for the first document
      const dcl = rs.map((r) => r.dcl).filter((v) => typeof v === 'number' && v > 0);
      const ld = rs.map((r) => r.load).filter((v) => typeof v === 'number' && v > 0);
      if (dcl.length && base + Math.max(...dcl) <= T.appear) rec.dcl_ms = round1(base + Math.max(...dcl));
      if (ld.length && base + Math.max(...ld) <= T.appear) rec.load_ms = round1(base + Math.max(...ld));
      if (rec.dcl_ms === null) rec.notes.push(`DOMContentLoaded not reached within ${T.appear / 1000} s`);
      if (rec.load_ms === null) rec.notes.push(`Load not reached within ${T.appear / 1000} s`);
      if (docs.length > 1) rec.notes.push(`${docs.length} documents; dcl_ms and load_ms are those of ${doc.url}, counted from the navigation start of the address`);
    }
    // Requests sent after the address was opened; counted up to content_ms.
    const until = a.ok ? a.condAt : null;
    for (const h of tt.hops.slice(hopStart)) {
      const issued = TimedTask.toPage(h, h.timestamp, a.offset);
      const endT = TimedTask.toPage(h, h.endMono, a.offset);
      rec.requestList.push({
        method: h.method, url: String(h.url).slice(0, 300), type: h.type, status: h.status,
        issuedMs: issued === null ? null : round1(issued - a.start), endMs: endT === null ? null : round1(endT - a.start),
        encodedDataLength: h.encodedDataLength, redirected: h.redirected, failed: h.failed,
        countedRequest: until !== null && issued !== null && issued <= until,
        countedBytes: until !== null && h.finished && endT !== null && endT <= until,
      });
    }
    if (until !== null) {
      rec.requests = rec.requestList.filter((r) => r.countedRequest).length;
      rec.transferred_kb = round1(rec.requestList.filter((r) => r.countedRequest && r.countedBytes).reduce((sum, r) => sum + (r.encodedDataLength || 0), 0) / 1000);
    }
  }
  rec.start = a.start === null ? null : round2(a.start);
  rec.end = a.condAt === null ? null : round2(a.condAt);
  rec.frameCheck = frameStats(a.frameSamples);
  rec.notes.push(...a.notes);
  if (current) rec.notes.push(...current.fails.slice(mark.fails), ...current.info.slice(mark.info).map((x) => `info: ${x}`));
  rec.notes = [...new Set(rec.notes)];
  return rec;
}

// Finds the 5 addresses of a build (untimed, with the helpers of the 18 test cases) and opens
// each found address once directly; a page whose content is not shown that way is skipped.
async function coldDiscover(build, sessionShort, pageKeys) {
  setTarget(build.url);
  urls = { myHabits: null, community: null };
  const rec = { id: `cold-load addresses ${build.id}`, fails: [], info: [], contexts: [] };
  current = rec;
  const out = { pages: {}, notes: [] };
  const want = (k) => pageKeys.includes(k);
  for (const pg of COLD_PAGES) if (want(pg.key)) out.pages[pg.key] = { page: pg.name, address: null, ok: false, skipped: true, reason: null, checks: [] };
  const verify = async (s, pg) => {
    const d = out.pages[pg.key];
    for (let i = 1; i <= COLD_TRIES && d.address; i++) {
      const r = await coldLoad(s, pg, build, d.address);
      d.checks.push({ try: i, content_ms: r.content_ms, dcl_ms: r.dcl_ms, load_ms: r.load_ms, failure: r.failure, documents: r.documents, notes: r.notes });
      if (r.content_ms !== null) { d.ok = true; d.skipped = false; d.reason = null; return; }
      d.reason = `opening ${d.address} directly did not show the content: ${r.failure}`;
    }
  };
  let s = null;
  try {
    if (want('sign-in') || want('sign-up')) {
      s = await newColdContext('cold-load addresses (signed out)', `${build.id}-addr-out-${sessionShort}`);
      if (want('sign-in')) {
        const d = out.pages['sign-in'];
        let clicked = false;
        clickObserver = () => { clicked = true; };
        let r;
        try { r = await reachSignInForm(s.page); } finally { clickObserver = null; }
        if (r.ok) d.address = clicked ? s.page.url() : BASE_URL;
        else d.reason = `address not found: ${r.why}`;
        await verify(s, COLD_PAGES[0]);
      }
      if (want('sign-up')) {
        const d = out.pages['sign-up'];
        const r = await reachSignUpForm(s.page);
        if (r.ok) d.address = s.page.url();
        else d.reason = `address not found: ${r.why}`;
        await verify(s, COLD_PAGES[1]);
      }
      await closeColdContext(s);
      s = null;
    }
    if (want('my-habits') || want('habit') || want('community')) {
      s = await newColdContext('cold-load addresses (member A)', `${build.id}-addr-a-${sessionShort}`);
      const si = await signIn(s.page, build.memberA.email, build.memberA.password, T.appear);
      if (!si.open) {
        for (const k of ['my-habits', 'habit', 'community']) if (want(k)) out.pages[k].reason = `member A could not sign in: ${si.why || '"My habits" did not open'}`;
      } else {
        const myHabitsUrl = s.page.url();
        if (want('my-habits')) out.pages['my-habits'].address = myHabitsUrl;
        if (want('habit')) {
          if (await openHabit(s.page, HABIT.read.name)) out.pages.habit.address = s.page.url();
          else out.pages.habit.reason = `address not found: the page of "${HABIT.read.name}" did not open from "My habits"`;
        }
        if (want('community')) {
          if (await openNavPage(s.page, 'Community')) out.pages.community.address = s.page.url();
          else out.pages.community.reason = 'address not found: "Community" did not open';
        }
        for (const pg of COLD_PAGES.filter((x) => x.signedIn && want(x.key))) await verify(s, pg);
      }
    }
  } catch (e) {
    out.notes.push(`error while finding the addresses: ${shortMsg(e)}`);
  } finally {
    await closeColdContext(s);
    out.notes.push(...rec.fails, ...rec.info.map((x) => `info: ${x}`));
    current = null;
  }
  for (const d of Object.values(out.pages)) if (!d.ok && !d.reason) d.reason = 'address not found';
  return out;
}

function coldSummary(builds, loads, pageKeys, discovery) {
  const header = ['build', 'platform', 'page', 'loads',
    'dcl_loads_with_value', 'dcl_ms_median', 'dcl_ms_min', 'dcl_ms_max',
    'load_loads_with_value', 'load_ms_median', 'load_ms_min', 'load_ms_max',
    'content_loads_with_value', 'content_ms_median', 'content_ms_min', 'content_ms_max', 'note'];
  const rows = [];
  for (const b of builds) {
    for (const pg of COLD_PAGES.filter((x) => pageKeys.includes(x.key))) {
      const d = discovery[b.id]?.pages[pg.key];
      const ls = loads.filter((x) => x.build === b.id && x.page === pg.name && !x.warmup);
      const stat = (f) => {
        const v = ls.map((x) => x[f]);
        return [v.filter((x) => x !== null).length, medianFailedLast(v), kthSmallest(v, 1), kthSmallest(v, v.length)];
      };
      rows.push([b.id, b.platform, pg.name, ls.length, ...stat('dcl_ms'), ...stat('load_ms'), ...stat('content_ms'),
        d && d.skipped ? `skipped: ${d.reason}` : '']);
    }
  }
  return { header, rows };
}

// One cold-load session on the given builds and pages. Used by cold-load and cold-load --local-check.
async function runColdSession({ builds, pageKeys, loads, seed, dir, label }) {
  const ids = builds.map((b) => b.id);
  const rng = mulberry32(seed);
  const orders = Array.from({ length: loads }, () => shuffled(ids, rng));
  const sessionShort = crypto.randomBytes(2).toString('hex');
  await fs.mkdir(path.join(dir, 'builds'), { recursive: true });
  const startedAt = new Date();
  const session = {
    scriptVersion: SCRIPT_VERSION, command: label, seed, loads, orders, pages: COLD_PAGES.filter((x) => pageKeys.includes(x.key)).map((x) => x.name),
    builds: builds.map((b) => ({ id: b.id, platform: b.platform, url: b.url, memberA: { email: b.memberA.email, displayName: b.memberA.displayName } })),
    timeZone: TZ, timeZoneSource: TZ_SOURCE, browserMode: args.headed ? 'headed' : 'headless',
    startedLocal: localIso(startedAt, TZ), startedUtc: utcIso(startedAt),
    versions: { node: process.version, playwright: pkgVersion('playwright'), chromium: browser.version(), script: SCRIPT_VERSION },
    settings: { viewport: VIEWPORT, locale: LOCALE, limitMs: T.appear, cacheDisabled: true, bypassServiceWorker: true, waitUntil: 'commit', addressTries: COLD_TRIES },
    roundsRun: [], status: 'running', stopReason: null, endedLocal: null, endedUtc: null, rules: COLD_RULES,
  };
  const saveSession = () => writeJsonAtomicSync(path.join(dir, 'session.json'), session);
  saveSession();
  interruptHandler = async () => { session.status = 'interrupted'; session.stopReason = 'interrupted (Ctrl+C)'; session.endedUtc = utcIso(new Date()); saveSession(); };
  const csvFile = path.join(dir, 'cold-load.csv');
  const csvHeader = ['build', 'platform', 'round', 'position', 'page', 'local_time', 'utc_time', 'warmup_ms',
    'dcl_ms', 'load_ms', 'content_ms', 'requests', 'transferred_kb', 'failure'];
  const discovery = {};
  const loadsAll = [];
  const perBuild = {};
  const writeBuild = (b) => fs.writeFile(path.join(dir, 'builds', `${b.id}.json`), JSON.stringify({
    build: b.id, platform: b.platform, url: b.url, memberA: { email: b.memberA.email, displayName: b.memberA.displayName },
    timeZone: TZ, addresses: discovery[b.id] || null, loads: perBuild[b.id] || [],
    summary: (() => { const sm = coldSummary([b], loadsAll, pageKeys, discovery); return sm.rows.map((r) => Object.fromEntries(sm.header.map((h, i) => [h, r[i]]))); })(),
    rules: COLD_RULES,
  }, null, 2));
  for (let r = 0; r < loads; r++) console.log(`order of round ${r + 1}: ${orders[r].join(', ')}`);
  const fmt = (v) => (v === null || v === undefined ? '-' : String(v));
  try {
    console.log('\nAddresses (found once per build, untimed; each checked by opening it directly)');
    for (const b of builds) {
      discovery[b.id] = await coldDiscover(b, sessionShort, pageKeys);
      perBuild[b.id] = [];
      for (const d of Object.values(discovery[b.id].pages)) {
        console.log(`  ${b.id.padEnd(22)} ${d.page.padEnd(14)} ${d.ok ? d.address : `SKIPPED (${d.reason})`}`);
      }
      await writeBuild(b);
    }
    const warmedUp = new Set();
    for (let r = 1; r <= loads; r++) {
      const roundStart = Date.now();
      console.log(`\nRound ${r}/${loads}`);
      const order = orders[r - 1];
      for (let pos = 1; pos <= order.length; pos++) {
        const b = builds.find((x) => x.id === order[pos - 1]);
        const pages = COLD_PAGES.filter((x) => pageKeys.includes(x.key) && discovery[b.id].pages[x.key].ok);
        if (!pages.length) { console.log(`  r${r} p${pos} ${b.id}: no page to load`); continue; }
        setTarget(b.url);
        urls = { myHabits: null, community: null };
        const rec = { id: `cold-load ${b.id} r${r}`, fails: [], info: [], contexts: [] };
        current = rec;
        let s = null;
        let signedIn = false;
        let signInFail = null;
        const push = async (row) => {
          loadsAll.push(row);
          perBuild[b.id].push(row);
          await appendCsv(csvFile, csvHeader, [b.id, b.platform, row.warmup ? 'warm-up' : r, pos, row.page, row.localTime, row.utcTime,
            row.warmup ? row.content_ms : null, row.warmup ? null : row.dcl_ms, row.warmup ? null : row.load_ms, row.warmup ? null : row.content_ms,
            row.warmup ? null : row.requests, row.warmup ? null : row.transferred_kb, row.failure || '']);
          console.log(`  ${row.warmup ? 'warm-up' : `r${r}`} p${pos} ${b.id.padEnd(20)} ${row.page.padEnd(14)} ${row.warmup ? `warm-up ${fmt(row.content_ms)} ms` : `dcl ${fmt(row.dcl_ms).padStart(7)}  load ${fmt(row.load_ms).padStart(7)}  content ${fmt(row.content_ms).padStart(7)}  requests ${fmt(row.requests).padStart(3)}  ${fmt(row.transferred_kb)} kB`}${row.failure ? `   FAILED ${row.failure}` : ''}`);
        };
        try {
          s = await newColdContext(`cold-load ${b.id}`, `${b.id}-r${r}-${sessionShort}`);
          for (const pg of pages) {
            const d = discovery[b.id].pages[pg.key];
            const base = { build: b.id, platform: b.platform, round: r, position: pos };
            if (pg.signedIn && !signedIn && !signInFail) {
              const si = await signIn(s.page, b.memberA.email, b.memberA.password, T.appear);
              if (si.open) signedIn = true; else signInFail = si.why || '"My habits" did not open';
            }
            if (pg.signedIn && signInFail) {
              const t0 = new Date();
              await push({ ...base, warmup: false, page: pg.name, address: d.address, localTime: localIso(t0, TZ), utcTime: utcIso(t0),
                dcl_ms: null, load_ms: null, content_ms: null, requests: null, transferred_kb: null, failure: `member A could not sign in (untimed): ${signInFail}` });
              continue;
            }
            const wkey = `${b.id}|${pg.key}`;
            if (!warmedUp.has(wkey)) {
              warmedUp.add(wkey);
              await push({ ...base, warmup: true, ...(await coldLoad(s, pg, b, d.address)) });
            }
            await push({ ...base, warmup: false, ...(await coldLoad(s, pg, b, d.address)) });
          }
        } catch (e) {
          console.log(`  r${r} p${pos} ${b.id}: error ${shortMsg(e)}`);
          perBuild[b.id].push({ build: b.id, round: r, position: pos, error: shortMsg(e) });
        } finally {
          await closeColdContext(s);
          current = null;
        }
        await writeBuild(b);
      }
      session.roundsRun.push({ round: r, order, startedUtc: utcIso(new Date(roundStart)), durationMs: Date.now() - roundStart });
      saveSession();
    }
    session.status = 'finished';
  } finally {
    const endedAt = new Date();
    session.endedLocal = localIso(endedAt, TZ);
    session.endedUtc = utcIso(endedAt);
    saveSession();
    interruptHandler = null;
  }
  const summary = coldSummary(builds, loadsAll, pageKeys, discovery);
  const sumFile = path.join(dir, 'cold-load-summary.csv');
  await fs.writeFile(sumFile, csvLine(summary.header) + summary.rows.map(csvLine).join(''));
  for (const b of builds) await writeBuild(b);
  return { csvFile, sumFile, summary, loads: loadsAll, discovery, session };
}

async function cmdColdLoad() {
  if (args.localCheck) return coldLocalCheck();
  const builds = readBuilds(args.buildsFile, args.builds, { needMemberA: true });
  if (!builds.length) throw new Error('no builds selected');
  acquireLock('cold-load', ['response-time', 'timing-check', 'test-check']);
  const seed = args.seed ?? crypto.randomBytes(4).readUInt32BE(0);
  const sessionId = `${runStamp()}-${crypto.randomBytes(2).toString('hex')}`;
  const dir = path.join(OUT_ROOT, 'cold-load', sessionId);
  let res;
  try {
    browser = await chromium.launch({ headless: !args.headed });
    console.log(`habit-tests ${SCRIPT_VERSION} cold-load  session ${sessionId}  seed ${seed}  loads ${args.loads}`);
    console.log(`builds: ${builds.map((b) => b.id).join(', ')}; time zone ${TZ} (${TZ_SOURCE}); browser ${args.headed ? 'headed' : 'headless'} Chromium ${browser.version()}`);
    console.log('Note: run cold-load after the response-time session has finished, not just before it. Keep this computer otherwise idle.');
    res = await runColdSession({ builds, pageKeys: COLD_PAGES.map((x) => x.key), loads: args.loads, seed, dir, label: 'cold-load' });
  } finally {
    await browser?.close().catch(() => {});
    browser = null;
    releaseLock('cold-load');
  }
  console.log('\nSummary (median of the measured loads, ms; a load without a value counts as the largest)');
  console.log('  build                  page            loads  dcl      load     content');
  for (const r of res.summary.rows) {
    console.log(`  ${String(r[0]).padEnd(22)} ${String(r[2]).padEnd(15)} ${String(r[3]).padStart(5)}  ${String(r[5] ?? '-').padEnd(8)} ${String(r[9] ?? '-').padEnd(8)} ${String(r[13] ?? '-').padEnd(8)}${r[16] ? '  ' + r[16] : ''}`);
  }
  console.log(`\nFiles: ${res.csvFile}\n       ${res.sumFile}\n       ${path.join(dir, 'builds')} (one JSON file per build)`);
  return 0;
}

// cold-load --local-check: "My habits" of the local app, its data request delayed by 800 ms.
async function coldLocalCheck() {
  const { startLocalApp, SEED_PASSWORD } = await import('./local-app.mjs');
  acquireLock('cold-load', ['response-time', 'timing-check', 'test-check']);
  const seed = args.seed ?? crypto.randomBytes(4).readUInt32BE(0);
  const dir = path.join(OUT_ROOT, 'cold-load', `local-check-${runStamp()}`);
  const DELAY = 800;
  const checks = {
    spa: { delays: { default: 0, 'GET /api/habits': DELAY }, request: 'GET /api/habits', load: [null, 400], content: [800, 860],
      expect: 'load_ms far below 800 (checked: below 400), content_ms 800-860' },
    full: { delays: { default: 0, 'GET /habits': DELAY }, request: 'GET /habits', load: [800, 860], content: [800, 860],
      expect: 'load_ms and content_ms 800-860' },
  };
  const inRange = (v, [lo, hi]) => v !== null && (lo === null || v >= lo) && (hi === null || v <= hi);
  const results = [];
  let code = 0;
  try {
    browser = await chromium.launch({ headless: !args.headed });
    console.log(`habit-tests ${SCRIPT_VERSION} cold-load --local-check: "My habits", ${args.loads} loads per mode, seed ${seed}; Chromium ${browser.version()}`);
    for (const mode of ['spa', 'full']) {
      const c = checks[mode];
      const app = await startLocalApp({ mode, tz: TZ, delays: c.delays, seed: 1,
        seedData: { memberA: { displayName: 'Anna Seed', email: 'anna.seed@local.test', password: SEED_PASSWORD }, members: [] } });
      const build = { id: `local-${mode}`, platform: 'local', url: app.url, memberA: app.memberA };
      console.log(`\nMode ${mode} (${app.url}): ${c.request} delayed by ${DELAY} ms, every other request 0 ms`);
      try {
        const res = await runColdSession({ builds: [build], pageKeys: ['my-habits'], loads: args.loads, seed, dir: path.join(dir, mode), label: 'cold-load --local-check' });
        results.push({ mode, check: c, res });
      } finally {
        await app.close();
      }
    }
  } finally {
    await browser?.close().catch(() => {});
    browser = null;
    releaseLock('cold-load');
  }
  console.log('\ncold-load --local-check: "My habits" (ms from navigation start)');
  for (const { mode, check, res } of results) {
    console.log(`\n  ${mode} mode; expected: ${check.expect}`);
    console.log('  load      dcl_ms   load_ms  content_ms  requests  kB     check');
    const ms = res.loads.filter((x) => !x.warmup);
    for (const w of res.loads.filter((x) => x.warmup)) console.log(`  warm-up   content ${w.content_ms ?? '-'} (not checked)`);
    if (!ms.length) { console.log('  (no measured load)'); code = 1; }
    ms.forEach((x, i) => {
      const ok = inRange(x.load_ms, check.load) && inRange(x.content_ms, check.content);
      if (!ok) code = 1;
      const f = (v, n) => String(v ?? '-').padStart(n);
      console.log(`  ${String(i + 1).padEnd(6)} ${f(x.dcl_ms, 8)}  ${f(x.load_ms, 8)}  ${f(x.content_ms, 10)}  ${f(x.requests, 8)}  ${f(x.transferred_kb, 5)}  ${ok ? 'ok' : 'OUT OF RANGE'}${x.failure ? '  ' + x.failure : ''}`);
    });
  }
  console.log(`\n${code ? 'NOT all loads are in the expected ranges.' : 'All loads are in the expected ranges.'}`);
  console.log(`Files: ${dir}`);
  return code;
}

// ===========================================================================
// test-check: the 18 test cases on the local app, correct and broken versions
// ===========================================================================
async function cmdTestCheck() {
  const { startLocalApp, BROKEN_VERSIONS, NAMING_VARIANTS } = await import('./local-app.mjs');
  if (args.variants) {
    const known = [...BROKEN_VERSIONS, ...NAMING_VARIANTS].map((b) => b.id);
    const unknown = args.variants.filter((v) => !known.includes(v));
    if (unknown.length) throw new Error(`unknown variant(s): ${unknown.join(', ')} (known: ${known.join(', ')})`);
  }
  acquireLock('test-check', ['response-time']);
  const broken = args.variants ? BROKEN_VERSIONS.filter((b) => args.variants.includes(b.id)) : BROKEN_VERSIONS;
  const namings = args.variants ? NAMING_VARIANTS.filter((b) => args.variants.includes(b.id)) : NAMING_VARIANTS;
  const namingRows = [];
  const dir = path.join(OUT_ROOT, 'test-check', runStamp());
  await fs.mkdir(dir, { recursive: true });
  const header = ['broken_version', 'description', 'failed_test_cases', 'checking_test_cases', 'detected', 'checking_test_cases_failed', 'passed'];
  const rows = [];
  const csvFile = path.join(dir, 'test-check.csv');
  const namingFile = path.join(dir, 'naming-check.csv');
  let code = 0;
  try {
    for (const v of [{ id: 'correct', description: 'correct version (nothing broken)', checks: [] },
      ...namings.map((n) => ({ ...n, naming: true })), ...broken]) {
      const app = await startLocalApp({ mode: 'full', tz: TZ, bug: v.id === 'correct' || v.naming ? null : v.id, naming: v.naming ? v.id : null });
      console.log(`\n=== ${v.id}: ${v.description}  (${app.url})`);
      let res;
      try {
        res = await runTestCasesOnce({ url: app.url, build: v.id, outRoot: dir, emailDomain: args.emailDomain, skipAxe: true, headed: args.headed, appendToSummary: false });
      } finally {
        await app.close();
      }
      if (v.id === 'correct') {
        if (res.passed !== 18) {
          console.log(`\nSTOPPED: the correct app passed ${res.passed}/18 test cases (failed: ${res.failedTestCases.join(' ')}); all 18 must pass before the broken versions mean anything.`);
          code = 1;
          break;
        }
        console.log('\nThe correct app passed all 18 test cases.');
        continue;
      }
      if (v.naming) {
        const ok = res.passed === 18;
        namingRows.push([v.id, v.description, res.passed, res.failedTestCases.join(' '), ok ? 'yes' : 'no']);
        console.log(`--> naming variant ${v.id}: passed ${res.passed}/18${ok ? '' : ` (failed: ${res.failedTestCases.join(' ')}) - NOT ACCEPTED`}`);
        if (!ok) code = 1;
        continue;
      }
      const failed = res.failedTestCases;
      const hit = v.checks.filter((c) => failed.includes(c));
      rows.push([v.id, v.description, failed.join(' '), v.checks.join(' '), hit.length ? 'yes' : 'no', hit.join(' '), res.passed]);
      console.log(`--> ${v.id}: failed ${failed.join(' ') || 'none'}; checking test case(s) ${v.checks.join(' ')}: ${hit.length ? `${hit.join(' ')} failed (detected)` : 'none failed (NOT detected)'}`);
    }
  } finally {
    releaseLock('test-check');
  }
  await fs.writeFile(csvFile, csvLine(header) + rows.map(csvLine).join(''));
  if (namingRows.length) {
    await fs.writeFile(namingFile, csvLine(['naming_variant', 'description', 'passed', 'failed_test_cases', 'all_18_passed']) + namingRows.map(csvLine).join(''));
    console.log('\nNaming variant            passed  all 18 passed');
    for (const r of namingRows) console.log(`  ${String(r[0]).padEnd(24)} ${String(r[2]).padEnd(7)} ${r[4]}`);
  }
  if (rows.length) {
    console.log('\nBroken version            failed test cases                         detected');
    for (const r of rows) console.log(`  ${String(r[0]).padEnd(24)} ${String(r[2] || '-').padEnd(40)} ${r[4]} (by ${r[5] || '-'})`);
  }
  if (rows.some((r) => r[4] !== 'yes')) code = 1;
  console.log(`\nFiles: ${csvFile}${namingRows.length ? `\n       ${namingFile}` : ''}\n       ${dir} (result.json and screenshots per version)`);
  return code;
}

// ---------------------------------------------------------------------------
// Small helpers for scripts that import this file
// ---------------------------------------------------------------------------
function setCurrent(rec) { current = rec; }
function resetUrls() { urls = { myHabits: null, community: null }; }
function getTimeZone() { return { tz: TZ, source: TZ_SOURCE }; }

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  args = parseArgs(process.argv.slice(2));
  setTimeZone(args.tz);
  if (args.command === 'test-cases') {
    await runTestCasesOnce({
      url: args.url, build: args.build, outRoot: args.out, emailDomain: args.emailDomain,
      skipAxe: args.skipAxe, headed: args.headed, appendToSummary: true,
    });
    return;
  }
  OUT_ROOT = path.resolve(args.out);
  if (args.command === 'prepare-members') return cmdPrepareMembers();
  if (args.command === 'response-time') return cmdResponseTime();
  if (args.command === 'timing-check') return cmdTimingCheck();
  if (args.command === 'test-check') return cmdTestCheck();
  if (args.command === 'cold-load') return cmdColdLoad();
}

function isMainModule() {
  try { return !!process.argv[1] && fsSync.realpathSync(process.argv[1]) === fsSync.realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
}

if (isMainModule()) {
  main().then((code) => { if (typeof code === 'number') process.exitCode = code; }).catch(async (e) => {
    const where = String(e?.stack || '').split('\n').slice(1, 3).map((x) => x.trim()).join(' | ');
    console.error(`Error: ${e?.message || e}${where ? `\n  (at ${where})` : ''}`);
    try { if (browser) await browser.close(); } catch { /* ignore */ }
    await releaseAllLocks();
    process.exit(1);
  });
}

// ---------------------------------------------------------------------------
// Exports (the same helpers as the test cases, for scripts that import this file)
// ---------------------------------------------------------------------------
export {
  SCRIPT_VERSION, T, VIEWPORT, LOCALE, PASSWORD, HABIT, inPage, sleep, norm, shortMsg, dateIn, localIso, utcIso,
  csvCell, csvLine, appendCsv, pkgVersion, readBuilds, readJsonSafe, setTarget, setTimeZone, getTimeZone, setupPage,
  signIn, openNavPage, setCurrent, resetUrls, acquireLock, releaseLock, releaseAllLocks, lockInfo, parseCsv,
  medianFailedLast, kthSmallest, roundEstimateMs, roundWouldChangeDate,
};
