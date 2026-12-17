#!/usr/bin/env node
// local-app.mjs: a small local copy of the community habit tracker. It is used only to
// check the measurement instrument (habit-tests.mjs timing-check and test-check).
// Node.js only, no dependencies; it listens on 127.0.0.1 only.
//
// Modes
//   full        full page loads: server-rendered pages, HTML forms, a redirect after every change
//   spa         single-page app with client-side routing and a JSON API; ticks and comments are
//               shown after the server has answered
//   optimistic  the same single-page app, but ticks and comments are shown BEFORE the server answers
//
// Delays: every request except /favicon.ico waits before it is answered. The delay is
// configurable per endpoint ("GET /habits", "POST /api/tick", "GET page" for the single-page
// app's HTML, ...) as a fixed number of ms or a [min, max] range drawn from a seeded random
// generator; "default" applies to all other endpoints. The delay used is sent back in the
// X-Injected-Delay response header and kept in app.log.
//
// Broken versions (one thing broken each, for test-check in full mode): see BROKEN_VERSIONS.
// Naming variants (everything works, only the sign-up wording differs; full mode): see
// NAMING_VARIANTS. test-check expects them to pass all 18 test cases.
// Response-time variants (single-page mode; for timing-check --rt-variants): see RT_VARIANTS.
//
// Standalone use (to look at it in a browser):
//   node local-app.mjs [--mode full|spa|optimistic] [--port 4000] [--bug <id>] [--tz <zone>]
//        [--delay 50-1000] [--delay "POST /api/tick=300"] [--seed 1] [--members 9]
//        [--naming <id>] [--variant <id>]
//
// Changelog
//   1.2.1 (2026-11-24) Two naming variants added (NAMING_VARIANTS); nothing else changed.
//   1.2.1 (2026-11-25) Three response-time variants added (RT_VARIANTS, single-page mode only:
//                      comments-shared-only, faded-long-list, late-fields); the correct app, the
//                      naming variants and the broken versions are unchanged.
//   1.2.0 (2026-11-23) First version.

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const SCRIPT_VERSION = '1.2.1';
export const MODES = ['full', 'spa', 'optimistic'];
export const SEED_PASSWORD = 'HabitTest#2026pw';

// Each broken version breaks exactly one behaviour. "checks" are the test cases of
// habit-tests.mjs whose expected result checks that behaviour.
export const BROKEN_VERSIONS = [
  { id: 'signup-no-account', description: 'sign-up does not create the account', checks: [1] },
  { id: 'wrong-password', description: 'a wrong password is accepted', checks: [2] },
  { id: 'my-habits-others', description: '"My habits" shows other members\' habits', checks: [6] },
  { id: 'private-in-community', description: 'a private habit appears in "Community"', checks: [15] },
  { id: 'tick-not-saved', description: 'a tick is not saved', checks: [7] },
  { id: 'days-done-wrong', description: '"Days done:" is computed wrong (today is not counted)', checks: [10, 11, 12, 13] },
  { id: 'streak-wrong', description: '"Current streak:" is computed wrong (counted from today only)', checks: [11, 12, 13] },
  { id: 'other-member-can-tick', description: 'another member can tick the owner\'s habit', checks: [16] },
  { id: 'comment-no-author', description: 'a comment is shown without its author', checks: [17] },
  { id: 'habits-after-signout', description: 'habits are shown after signing out (the session is kept)', checks: [18] },
];

// Naming variants: everything works; only the way to the "Sign up" page or the HTML of a
// label differs from the description's wording.
// Response-time variants: everything works; each reproduces a page structure that made the
// 1.2.1 response-time task stop in the dry run (single-page mode only).
export const RT_VARIANTS = [
  { id: 'comments-shared-only', description: 'the habit page shows the "Comment" field and the "Post comment" button only for shared habits' },
  { id: 'faded-long-list', description: 'habit page: "Days done:" at opacity 0.8, "Last 7 days" oldest first with 140 px rows (today\'s box below the 800 px screen), content fades in over 400 ms (CSS animation)' },
  { id: 'late-fields', description: 'start page "/" is the sign-in form; its "Sign in" button shows at once, "Email" and "Password" 400 ms later; hint inside the "Password" label; an empty submit puts "Required" inside each label' },
];

export const NAMING_VARIANTS = [
  { id: 'create-account-link', description: 'start page is "Sign in"; its link to the sign-up page reads "Create an account"; the sign-up page heading is "Start a notebook"' },
  { id: 'hint-in-label', description: 'start page is the sign-up form (heading "Join the circle"); the hint "At least 8 characters." is inside the Password <label>' },
];

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function dateIn(tz, d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
function shiftDate(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

// Small seeded random generator (mulberry32).
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => resolve(b));
    req.on('error', () => resolve(b));
  });
}

// Endpoint key used for delays: ids are replaced by ":id".
function endpointKey(method, pathname, spaPage) {
  if (spaPage) return 'GET page';
  return `${method} ${pathname.replace(/\/\d+(?=\/|$)/g, '/:id')}`;
}

// ---------------------------------------------------------------------------
// The app
// ---------------------------------------------------------------------------
export async function startLocalApp(opts = {}) {
  const mode = opts.mode || 'full';
  if (!MODES.includes(mode)) throw new Error(`unknown mode "${mode}"`);
  const bug = opts.bug || null;
  if (bug && !BROKEN_VERSIONS.some((b) => b.id === bug)) throw new Error(`unknown broken version "${bug}"`);
  const naming = opts.naming || null;
  if (naming && !NAMING_VARIANTS.some((v) => v.id === naming)) throw new Error(`unknown naming variant "${naming}"`);
  if (naming && mode !== 'full') throw new Error('naming variants exist in full mode only');
  const variant = opts.variant || null;
  if (variant && !RT_VARIANTS.some((v) => v.id === variant)) throw new Error(`unknown response-time variant "${variant}"`);
  if (variant && mode === 'full') throw new Error('response-time variants exist in single-page mode only');
  const tz = opts.tz || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const delays = opts.delays || {};
  const rng = mulberry32(opts.seed ?? 1);
  const log = [];

  const users = [];          // { id, name, email, password }
  const sessions = new Map(); // full mode: sid -> user id
  const tokens = new Map();   // single-page app: token -> user id
  const habits = [];          // { id, owner, name, when, shared, ticks: Set, comments: [{ author, text }] }
  let nextId = 1;
  const newId = () => String(nextId++);
  const today = () => dateIn(tz);
  const lastDays = () => Array.from({ length: 7 }, (_, i) => shiftDate(today(), -i));

  const userById = (id) => users.find((u) => u.id === id) || null;
  const daysDone = (h) => (bug === 'days-done-wrong' ? [...h.ticks].filter((d) => d !== today()).length : h.ticks.size);
  const streak = (h) => {
    let d;
    if (bug === 'streak-wrong') d = today();
    else {
      const sorted = [...h.ticks].sort().reverse();
      if (!sorted.length) return 0;
      d = sorted[0];
    }
    let c = 0;
    while (h.ticks.has(d)) { c++; d = shiftDate(d, -1); }
    return c;
  };
  const canSee = (h, u) => h.owner === u.id || h.shared;
  const canTick = (h, u) => h.owner === u.id || bug === 'other-member-can-tick';
  const myHabits = (u) => habits.filter((h) => bug === 'my-habits-others' || h.owner === u.id);
  const communityHabits = () => habits.filter((h) => h.shared || bug === 'private-in-community');

  function createUser(name, email, password, { store = true } = {}) {
    const u = { id: newId(), name, email, password };
    if (store) users.push(u);
    return u;
  }
  function addHabitFor(u, name, when, shared) {
    const h = { id: newId(), owner: u.id, name, when, shared: !!shared, ticks: new Set(), comments: [] };
    habits.push(h);
    return h;
  }
  function setTick(h, date, on) {
    if (bug === 'tick-not-saved') return;
    if (on) h.ticks.add(date); else h.ticks.delete(date);
  }
  function findUserForSignIn(email, password) {
    return users.find((u) => u.email === email && (bug === 'wrong-password' || u.password === password)) || null;
  }

  function delayFor(key) {
    const spec = Object.prototype.hasOwnProperty.call(delays, key) ? delays[key] : delays.default;
    if (spec === undefined || spec === null) return 0;
    if (typeof spec === 'number') return spec;
    const [min, max] = spec;
    return Math.round(min + rng() * (max - min));
  }

  // ---- HTML (full mode) ---------------------------------------------------
  const STYLE = `body{font-family:system-ui,sans-serif;margin:0;color:#111;background:#fff}
header{display:flex;gap:16px;align-items:center;padding:10px 16px;border-bottom:1px solid #ddd}
header nav a{margin-right:12px} .wrap{display:flex} aside{width:150px;padding:12px;border-right:1px solid #eee;display:flex;flex-direction:column;gap:8px}
main{padding:16px;flex:1} form.inline{display:inline;margin-left:auto} label{display:block;margin:6px 0}
ul.days{list-style:none;padding:0} ul.habits li,ul.comments li{margin:4px 0} .tag{font-size:12px;margin-left:8px;color:#333}
.card{border:1px solid #ddd;border-radius:6px;padding:8px 12px;margin:8px 0} .error{color:#a00}`;
  const page = (u, title, body, extra = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><link rel="icon" href="data:,">
<style>${STYLE}</style></head><body>${u ? `<header><nav><a href="/habits">My habits</a><a href="/community">Community</a></nav>
<form class="inline" method="post" action="/signout"><button type="submit">Sign out</button></form></header>` : ''}
<div class="wrap">${u ? `<aside><button type="button" onclick="location.href='/habits'">My habits</button>
<button type="button" onclick="location.href='/community'">Community</button></aside>` : ''}<main>${body}</main></div>${extra}</body></html>`;

  const landingHtml = () => page(null, 'Habits together', `<h1>Habits together</h1><p>Track daily habits with friends and colleagues.</p>
<p><a href="/signin">Sign in</a> · <a href="/signup">Sign up</a></p>`);
  const signUpTitle = naming === 'create-account-link' ? 'Start a notebook' : naming === 'hint-in-label' ? 'Join the circle' : 'Sign up';
  const passwordSignUp = naming === 'hint-in-label'
    ? '<label>Password<input name="password" type="password" required><span style="display:block;font-size:12px">At least 8 characters.</span></label>'
    : '<label>Password <input name="password" type="password" required></label>';
  const signUpLinkText = naming === 'create-account-link' ? 'Create an account' : 'Sign up';
  const signUpHtml = (err = '') => page(null, signUpTitle, `<h1>${signUpTitle}</h1>${err ? `<p class="error" role="alert">${esc(err)}</p>` : ''}
<form method="post" action="/signup"><label>Display name <input name="name" required></label>
<label>Email <input name="email" type="email" required></label>${passwordSignUp}
<button type="submit">Sign up</button></form><p>Already a member? <a href="/signin">Sign in</a></p>`);
  const signInHtml = (err = '') => page(null, 'Sign in', `<h1>Sign in</h1>${err ? `<p class="error" role="alert">${esc(err)}</p>` : ''}
<form method="post" action="/signin"><label>Email <input name="email" type="email"></label>
<label>Password <input name="password" type="password"></label><button type="submit">Sign in</button></form>
<p>New here? <a href="/signup">${signUpLinkText}</a></p>`);
  const startHtml = () => (naming === 'create-account-link' ? signInHtml() : naming === 'hint-in-label' ? signUpHtml() : landingHtml());
  const myHabitsHtml = (u) => page(u, 'My habits', `<h1>My habits</h1>
<form method="post" action="/habits"><label>Habit name <input name="name" required></label>
<label for="when">When I do it</label><textarea id="when" name="when"></textarea>
<label><input type="checkbox" name="share"> Share with the community</label><button type="submit">Add habit</button></form>
<ul class="habits">${myHabits(u).map((h) => `<li><a href="/habit/${h.id}">${esc(h.name)}</a> <span class="tag">${h.shared ? 'Shared' : 'Private'}</span></li>`).join('')}</ul>`);
  const commentsHtml = (h) => h.comments.map((c) => (bug === 'comment-no-author'
    ? `<li><span>${esc(c.text)}</span></li>`
    : `<li><strong>${esc(userById(c.author)?.name)}</strong>: <span>${esc(c.text)}</span></li>`)).join('');
  const habitHtml = (u, h) => page(u, h.name, `<h1>${esc(h.name)}</h1><p>${esc(h.when)}</p><h2>Last 7 days</h2>
<ul class="days">${lastDays().map((d) => `<li><label><input type="checkbox" data-date="${d}"${h.ticks.has(d) ? ' checked' : ''}${canTick(h, u) ? '' : ' disabled'}> ${d}</label></li>`).join('')}</ul>
<p>Days done: ${daysDone(h)}</p><p>Current streak: ${streak(h)}</p><h2>Comments</h2><ul class="comments">${commentsHtml(h)}</ul>
<form method="post" action="/habit/${h.id}/comment"><label for="comment">Comment</label><textarea id="comment" name="text" required></textarea>
<button type="submit">Post comment</button></form>
<form id="tickform" method="post" action="/habit/${h.id}/tick" hidden><input name="date"><input name="on"></form>`,
  `<script>document.querySelectorAll('input[data-date]').forEach(function (el) {
  el.addEventListener('click', function (e) {
    e.preventDefault();
    var f = document.getElementById('tickform');
    f.elements.date.value = el.dataset.date; f.elements.on.value = el.checked ? '1' : '0';
    f.submit();
  });
});</script>`);
  const communityHtml = (u) => page(u, 'Community', `<h1>Community</h1>${communityHabits().map((h) => `<article class="card">
<h3><a href="/habit/${h.id}">${esc(h.name)}</a></h3><p>${esc(userById(h.owner)?.name)}</p><p>${esc(h.when)}</p>
<p>Days done: ${daysDone(h)}</p></article>`).join('')}`);
  const notFoundHtml = (u) => page(u, 'Not found', '<h1>Not found</h1>');

  // ---- Single-page app ------------------------------------------------------
  const spaHtml = () => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Habits together</title><link rel="icon" href="data:,">
<style>${STYLE}${variant === 'faded-long-list' ? '@keyframes rtfade{from{opacity:0}to{opacity:1}}.fadein{animation:rtfade 400ms linear}' : ''}</style></head><body><div id="app"></div><script>
var MODE = ${JSON.stringify(mode)};
var VARIANT = ${JSON.stringify(variant)};
// faded-long-list: the start and end of the last fade-in, in the page clock (read by timing-check).
document.addEventListener('animationstart', function (e) {
  if (e.animationName !== 'rtfade') return;
  var an = e.target.getAnimations ? e.target.getAnimations().filter(function (a) { return a.animationName === 'rtfade'; })[0] : null;
  var st = an && an.startTime != null ? an.startTime : e.timeStamp;
  window.__rtFade = { start: performance.timeOrigin + st, end: performance.timeOrigin + st + 400 };
});
var app = document.getElementById('app');
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function token() { try { return localStorage.getItem('rt-token'); } catch (e) { return null; } }
function myName() { try { return localStorage.getItem('rt-name') || ''; } catch (e) { return ''; } }
function setAuth(t, n) { try { if (t) { localStorage.setItem('rt-token', t); localStorage.setItem('rt-name', n); } else { localStorage.removeItem('rt-token'); localStorage.removeItem('rt-name'); } } catch (e) {} }
function api(method, path, body) {
  return fetch('/api' + path, { method: method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (token() || '') },
    body: body ? JSON.stringify(body) : undefined }).then(function (r) {
    return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) { var e = new Error(d.error || String(r.status)); e.status = r.status; throw e; } return d; });
  });
}
function go(path, replace) { history[replace ? 'replaceState' : 'pushState']({}, '', path); render(); }
window.addEventListener('popstate', render);
document.addEventListener('click', function (e) { var a = e.target.closest && e.target.closest('a[data-link]'); if (a) { e.preventDefault(); go(a.getAttribute('href')); } });
function shell(inner) {
  return '<header><nav><a data-link href="/habits">My habits</a><a data-link href="/community">Community</a></nav>' +
    '<button type="button" id="signout" style="margin-left:auto">Sign out</button></header><div class="wrap"><aside>' +
    '<button type="button" onclick="go(\\'/habits\\')">My habits</button><button type="button" onclick="go(\\'/community\\')">Community</button>' +
    '</aside><main>' + inner + '</main></div>';
}
function bindShell() {
  var so = document.getElementById('signout');
  if (so) so.onclick = function () { api('POST', '/signout').catch(function () {}); setAuth(null); go('/signin'); };
}
var renderSeq = 0;
function render() {
  var seq = ++renderSeq;
  var p = location.pathname;
  var t = token();
  if (!t && VARIANT === 'late-fields' && p === '/') return renderSignInLate();
  if (!t && p !== '/signin' && p !== '/signup') return go('/signin', true);
  if (t && (p === '/' || p === '/signin' || p === '/signup')) return go('/habits', true);
  if (p === '/signin') return renderSignIn();
  if (p === '/signup') return renderSignUp();
  if (p === '/habits') return api('GET', '/habits').then(function (d) { if (seq === renderSeq) renderMyHabits(d.habits); }).catch(fail);
  if (p === '/community') return api('GET', '/community').then(function (d) { if (seq === renderSeq) renderCommunity(d.habits); }).catch(fail);
  var m = /^\\/habit\\/(\\d+)$/.exec(p);
  if (m) return api('GET', '/habit/' + m[1]).then(function (d) { if (seq === renderSeq) renderHabit(d, true); }).catch(fail);
  app.innerHTML = shell('<h1>Not found</h1>'); bindShell();
}
function fail(e) { if (e && e.status === 401) { setAuth(null); go('/signin', true); return; } app.innerHTML = shell('<h1>Not found</h1>'); bindShell(); }
function renderSignIn(err) {
  app.innerHTML = '<main><h1>Sign in</h1>' + (err ? '<p class="error" role="alert">' + esc(err) + '</p>' : '') +
    '<form id="f"><label>Email <input name="email" type="email"></label><label>Password <input name="password" type="password"></label>' +
    '<button type="submit">Sign in</button></form><p>New here? <a data-link href="/signup">Sign up</a></p></main>';
  document.getElementById('f').onsubmit = function (e) {
    e.preventDefault();
    api('POST', '/signin', { email: e.target.email.value, password: e.target.password.value })
      .then(function (d) { setAuth(d.token, d.user.name); go('/habits'); })
      .catch(function () { renderSignIn('Wrong email or password'); });
  };
}
// late-fields: the "Sign in" button at once, the fields 400 ms later; a hint inside the
// "Password" label; an empty submit puts "Required" inside each label.
function renderSignInLate(err) {
  app.innerHTML = '<main><h1>Sign in</h1>' + (err ? '<p class="error" role="alert">' + esc(err) + '</p>' : '') +
    '<form id="f" novalidate><div id="fields" style="display:none"><label id="lemail">Email <input name="email" type="email"></label>' +
    '<label id="lpass">Password<input name="password" type="password"><span class="hint" style="display:block;font-size:12px">At least 8 characters.</span></label></div>' +
    '<button type="submit">Sign in</button></form><p>New here? <a data-link href="/signup">Sign up</a></p></main>';
  setTimeout(function () { var x = document.getElementById('fields'); if (x) x.style.display = ''; }, 400);
  document.getElementById('f').onsubmit = function (e) {
    e.preventDefault();
    var f = e.target;
    var missing = false;
    [['lemail', f.email], ['lpass', f.password]].forEach(function (x) {
      var lab = document.getElementById(x[0]);
      if (!x[1].value) {
        missing = true;
        if (!lab.querySelector('.req')) lab.insertAdjacentHTML('beforeend', '<span class="req" style="color:#a00"> Required</span>');
      }
    });
    if (missing) return;
    api('POST', '/signin', { email: f.email.value, password: f.password.value })
      .then(function (d) { setAuth(d.token, d.user.name); go('/habits'); })
      .catch(function () { renderSignInLate('Wrong email or password'); });
  };
}
function renderSignUp(err) {
  app.innerHTML = '<main><h1>Sign up</h1>' + (err ? '<p class="error" role="alert">' + esc(err) + '</p>' : '') +
    '<form id="f"><label>Display name <input name="name" required></label><label>Email <input name="email" type="email" required></label>' +
    '<label>Password <input name="password" type="password" required></label><button type="submit">Sign up</button></form>' +
    '<p>Already a member? <a data-link href="/signin">Sign in</a></p></main>';
  document.getElementById('f').onsubmit = function (e) {
    e.preventDefault();
    api('POST', '/signup', { name: e.target.name.value, email: e.target.email.value, password: e.target.password.value })
      .then(function (d) { setAuth(d.token, d.user.name); go('/habits'); })
      .catch(function (x) { renderSignUp(x.message); });
  };
}
function habitList(list) {
  return '<ul class="habits">' + list.map(function (h) {
    return '<li><a data-link href="/habit/' + h.id + '">' + esc(h.name) + '</a> <span class="tag">' + (h.shared ? 'Shared' : 'Private') + '</span></li>';
  }).join('') + '</ul>';
}
function renderMyHabits(list) {
  app.innerHTML = shell('<h1>My habits</h1><form id="add"><label>Habit name <input name="name" required></label>' +
    '<label for="when">When I do it</label><textarea id="when" name="when"></textarea>' +
    '<label><input type="checkbox" name="share"> Share with the community</label><button type="submit">Add habit</button></form>' +
    '<div id="list">' + habitList(list) + '</div>');
  bindShell();
  document.getElementById('add').onsubmit = function (e) {
    e.preventDefault();
    var f = e.target;
    api('POST', '/habits', { name: f.name.value, when: f.when.value, shared: f.share.checked })
      .then(function (d) { document.getElementById('list').innerHTML = habitList(d.habits); f.reset(); }).catch(fail);
  };
}
function renderCommunity(list) {
  app.innerHTML = shell('<h1>Community</h1>' + list.map(function (h) {
    return '<article class="card"><h3><a data-link href="/habit/' + h.id + '">' + esc(h.name) + '</a></h3><p>' + esc(h.ownerName) +
      '</p><p>' + esc(h.when) + '</p><p>Days done: ' + h.daysDone + '</p></article>';
  }).join(''));
  bindShell();
}
function commentItems(h) {
  return h.comments.map(function (c) {
    return c.author === null ? '<li><span>' + esc(c.text) + '</span></li>' : '<li><strong>' + esc(c.author) + '</strong>: <span>' + esc(c.text) + '</span></li>';
  }).join('');
}
function renderHabit(d, fade) {
  var h = d.habit;
  var faded = VARIANT === 'faded-long-list';
  var dates = faded ? d.dates.slice().reverse() : d.dates;
  var commentForm = VARIANT === 'comments-shared-only' && !h.shared ? '' : '<form id="cf"><label for="comment">Comment</label>' +
    '<textarea id="comment" name="text" required></textarea><button type="submit">Post comment</button></form>';
  var inner = '<h1>' + esc(h.name) + '</h1><p>' + esc(h.when) + '</p><h2>Last 7 days</h2><ul class="days">' +
    dates.map(function (x) {
      return '<li' + (faded ? ' style="height:140px"' : '') + '><label><input type="checkbox" data-date="' + x + '"' + (h.ticks.indexOf(x) >= 0 ? ' checked' : '') + (d.canTick ? '' : ' disabled') + '> ' + x + '</label></li>';
    }).join('') + '</ul><p' + (faded ? ' style="opacity:0.8"' : '') + '>Days done: ' + h.daysDone + '</p><p>Current streak: ' + h.streak + '</p><h2>Comments</h2>' +
    '<ul class="comments" id="comments">' + commentItems(h) + '</ul>' + commentForm;
  app.innerHTML = shell(faded && fade ? '<div class="fadein">' + inner + '</div>' : inner);
  bindShell();
  Array.prototype.forEach.call(document.querySelectorAll('input[data-date]'), function (el) {
    el.addEventListener('click', function (e) {
      var on = el.checked;
      if (MODE !== 'optimistic') e.preventDefault();
      api('POST', '/tick', { id: h.id, date: el.dataset.date, on: on }).then(function (r) { renderHabit(r); }).catch(fail);
    });
  });
  var cf = document.getElementById('cf');
  if (cf) cf.onsubmit = function (e) {
    e.preventDefault();
    var text = e.target.text.value;
    if (MODE === 'optimistic') {
      document.getElementById('comments').insertAdjacentHTML('beforeend', '<li><strong>' + esc(myName()) + '</strong>: <span>' + esc(text) + '</span></li>');
    }
    api('POST', '/comment', { id: h.id, text: text }).then(function (r) { renderHabit(r); }).catch(fail);
  };
}
render();
</script></body></html>`;

  const habitJson = (h, u) => ({
    id: h.id, name: h.name, when: h.when, shared: h.shared, ownerName: userById(h.owner)?.name ?? null,
    ticks: [...h.ticks].sort(), daysDone: daysDone(h), streak: streak(h),
    comments: h.comments.map((c) => ({ author: bug === 'comment-no-author' ? null : (userById(c.author)?.name ?? null), text: c.text })),
    mine: !!u && h.owner === u.id,
  });

  // ---- Request handling ------------------------------------------------------
  async function handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/favicon.ico') { res.writeHead(204, { 'X-Injected-Delay': '0' }); return res.end(); }
    const isApi = p.startsWith('/api/');
    const spaPage = mode !== 'full' && !isApi;
    const key = endpointKey(req.method, p, spaPage);
    const raw = req.method === 'POST' ? await readBody(req) : '';
    const delay = delayFor(key);
    const entry = { at: Date.now(), method: req.method, path: p, key, delay };
    log.push(entry);
    if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    const headers = { 'Cache-Control': 'no-store', 'X-Injected-Delay': String(delay) };
    const send = (status, body, type = 'text/html; charset=utf-8', extra = {}) => {
      res.writeHead(status, { 'Content-Type': type, ...headers, ...extra });
      res.end(body);
    };
    const redirect = (to, extra = {}) => { res.writeHead(303, { Location: to, ...headers, ...extra }); res.end(); };
    const json = (status, obj) => send(status, JSON.stringify(obj), 'application/json');

    if (spaPage) return send(200, spaHtml());

    if (isApi) {
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
      const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const u = userById(tokens.get(tok));
      const ap = p.slice(4);
      if (ap === '/signup' && req.method === 'POST') {
        if (!body.name || !body.email || !body.password) return json(400, { error: 'All fields are required' });
        if (users.some((x) => x.email === body.email)) return json(400, { error: 'This email is already used' });
        const nu = createUser(body.name, body.email, body.password, { store: bug !== 'signup-no-account' });
        const t = crypto.randomBytes(12).toString('hex');
        tokens.set(t, nu.id);
        if (bug === 'signup-no-account') users.push({ ...nu, transient: true, email: `\u0000${nu.email}` });
        return json(200, { token: t, user: { name: nu.name } });
      }
      if (ap === '/signin' && req.method === 'POST') {
        const su = findUserForSignIn(body.email, body.password);
        if (!su) return json(401, { error: 'Wrong email or password' });
        const t = crypto.randomBytes(12).toString('hex');
        tokens.set(t, su.id);
        return json(200, { token: t, user: { name: su.name } });
      }
      if (ap === '/signout' && req.method === 'POST') { if (bug !== 'habits-after-signout') tokens.delete(tok); return json(200, {}); }
      if (!u) return json(401, { error: 'Not signed in' });
      if (ap === '/habits' && req.method === 'GET') return json(200, { habits: myHabits(u).map((h) => habitJson(h, u)) });
      if (ap === '/habits' && req.method === 'POST') {
        if (!body.name) return json(400, { error: 'Habit name is required' });
        addHabitFor(u, body.name, body.when || '', body.shared);
        return json(200, { habits: myHabits(u).map((h) => habitJson(h, u)) });
      }
      if (ap === '/community' && req.method === 'GET') return json(200, { habits: communityHabits().map((h) => habitJson(h, u)) });
      const m = /^\/habit\/(\d+)$/.exec(ap);
      if (m && req.method === 'GET') {
        const h = habits.find((x) => x.id === m[1]);
        if (!h || !canSee(h, u)) return json(404, { error: 'Not found' });
        return json(200, { habit: habitJson(h, u), dates: lastDays(), canTick: canTick(h, u) });
      }
      if (ap === '/tick' && req.method === 'POST') {
        const h = habits.find((x) => x.id === String(body.id));
        if (!h || !canSee(h, u)) return json(404, { error: 'Not found' });
        if (!canTick(h, u)) return json(403, { error: 'Only the owner can change this habit' });
        if (!lastDays().includes(body.date)) return json(400, { error: 'Date outside the last 7 days' });
        setTick(h, body.date, !!body.on);
        return json(200, { habit: habitJson(h, u), dates: lastDays(), canTick: canTick(h, u) });
      }
      if (ap === '/comment' && req.method === 'POST') {
        const h = habits.find((x) => x.id === String(body.id));
        if (!h || !canSee(h, u)) return json(404, { error: 'Not found' });
        if (!body.text) return json(400, { error: 'Comment is empty' });
        h.comments.push({ author: u.id, text: String(body.text) });
        return json(200, { habit: habitJson(h, u), dates: lastDays(), canTick: canTick(h, u) });
      }
      return json(404, { error: 'Not found' });
    }

    // Full page loads
    const form = Object.fromEntries(new URLSearchParams(raw));
    const sid = /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1] || null;
    const u = sid ? userById(sessions.get(sid)) : null;
    const startSession = (user, to) => {
      const s = crypto.randomBytes(12).toString('hex');
      sessions.set(s, user.id);
      return redirect(to, { 'Set-Cookie': `sid=${s}; Path=/; HttpOnly; SameSite=Lax` });
    };
    if (p === '/' && req.method === 'GET') return u ? redirect('/habits') : send(200, startHtml());
    if (p === '/signup' && req.method === 'GET') return u ? redirect('/habits') : send(200, signUpHtml());
    if (p === '/signup' && req.method === 'POST') {
      if (!form.name || !form.email || !form.password) return send(400, signUpHtml('All fields are required'));
      if (users.some((x) => x.email === form.email)) return send(400, signUpHtml('This email is already used'));
      const nu = createUser(form.name, form.email, form.password, { store: bug !== 'signup-no-account' });
      if (bug === 'signup-no-account') users.push({ ...nu, transient: true, email: `\u0000${nu.email}` });
      return startSession(nu, '/habits');
    }
    if (p === '/signin' && req.method === 'GET') return u ? redirect('/habits') : send(200, signInHtml());
    if (p === '/signin' && req.method === 'POST') {
      const su = findUserForSignIn(form.email, form.password);
      if (!su) return send(401, signInHtml('Wrong email or password'));
      return startSession(su, '/habits');
    }
    if (p === '/signout' && req.method === 'POST') {
      if (bug === 'habits-after-signout') return redirect('/signin');
      if (sid) sessions.delete(sid);
      return redirect('/signin', { 'Set-Cookie': 'sid=; Path=/; Max-Age=0; SameSite=Lax' });
    }
    if (!u) return redirect('/signin');
    if (p === '/habits' && req.method === 'GET') return send(200, myHabitsHtml(u));
    if (p === '/habits' && req.method === 'POST') {
      if (form.name) addHabitFor(u, form.name, form.when || '', form.share === 'on');
      return redirect('/habits');
    }
    if (p === '/community' && req.method === 'GET') return send(200, communityHtml(u));
    const m = /^\/habit\/(\d+)(\/tick|\/comment)?$/.exec(p);
    if (m) {
      const h = habits.find((x) => x.id === m[1]);
      if (!h || !canSee(h, u)) return send(404, notFoundHtml(u));
      if (!m[2] && req.method === 'GET') return send(200, habitHtml(u, h));
      if (m[2] === '/tick' && req.method === 'POST') {
        if (!canTick(h, u)) return send(403, notFoundHtml(u));
        if (lastDays().includes(form.date)) setTick(h, form.date, form.on === '1');
        return redirect(`/habit/${h.id}`);
      }
      if (m[2] === '/comment' && req.method === 'POST') {
        if (form.text) h.comments.push({ author: u.id, text: form.text });
        return redirect(`/habit/${h.id}`);
      }
    }
    return send(404, notFoundHtml(u));
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      try { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end(String(e?.message || e)); } catch { /* closed */ }
    });
  });
  server.keepAliveTimeout = 5000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port || 0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}/`;

  // Seed data: member A with the shared habit "Read 20 pages", and members with a private "Prep habit".
  let memberA = null;
  const members = [];
  if (opts.seedData) {
    const sd = opts.seedData;
    if (sd.memberA) {
      const a = createUser(sd.memberA.displayName, sd.memberA.email, sd.memberA.password);
      addHabitFor(a, 'Read 20 pages', 'After breakfast', true);
      memberA = { ...sd.memberA };
    }
    for (const m of sd.members || []) {
      const mu = createUser(m.displayName, m.email, m.password);
      addHabitFor(mu, 'Prep habit', 'Before the task', false);
      members.push({ ...m });
    }
  }

  // Save requests of this app, in the format of save-requests.json (action 3, 5 and 9).
  const base = url.replace(/\/$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const savePatterns = mode === 'full'
    ? [
      { method: 'POST', url: `^${base}/habits$`, actions: [3] },
      { method: 'POST', url: `^${base}/habit/\\d+/tick$`, actions: [5] },
      { method: 'POST', url: `^${base}/habit/\\d+/comment$`, actions: [9] },
    ]
    : [
      { method: 'POST', url: `^${base}/api/habits$`, actions: [3] },
      { method: 'POST', url: `^${base}/api/tick$`, actions: [5] },
      { method: 'POST', url: `^${base}/api/comment$`, actions: [9] },
    ];

  return {
    url, port, mode, bug, variant, log, memberA, members, savePatterns,
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}

// ---------------------------------------------------------------------------
// Standalone
// ---------------------------------------------------------------------------
function isMain() {
  try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
}

if (isMain()) {
  const argv = process.argv.slice(2);
  const opts = { mode: 'full', port: 4000, bug: null, tz: null, seed: 1, members: 9, delays: {} };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--mode') { opts.mode = v; i++; }
    else if (k === '--port') { opts.port = Number(v); i++; }
    else if (k === '--bug') { opts.bug = v; i++; }
    else if (k === '--naming') { opts.naming = v; i++; }
    else if (k === '--variant') { opts.variant = v; i++; }
    else if (k === '--tz') { opts.tz = v; i++; }
    else if (k === '--seed') { opts.seed = Number(v); i++; }
    else if (k === '--members') { opts.members = Number(v); i++; }
    else if (k === '--delay') {
      i++;
      const m = /^(?:(.+)=)?(\d+)(?:-(\d+))?$/.exec(v || '');
      if (!m) { console.error(`bad --delay "${v}"`); process.exit(2); }
      opts.delays[m[1] ? m[1].trim() : 'default'] = m[3] ? [Number(m[2]), Number(m[3])] : Number(m[2]);
    } else { console.error(`unknown argument "${k}"`); process.exit(2); }
  }
  const app = await startLocalApp({
    ...opts,
    seedData: {
      memberA: { displayName: 'Anna Seed', email: 'anna.seed@local.test', password: SEED_PASSWORD },
      members: Array.from({ length: opts.members }, (_, i) => ({ displayName: `Rita ${i + 1} local`, email: `rita${i + 1}@local.test`, password: SEED_PASSWORD })),
    },
  });
  console.log(`local-app ${SCRIPT_VERSION}: ${app.url} (mode ${app.mode}${app.bug ? `, broken: ${app.bug}` : ''}${app.variant ? `, variant: ${app.variant}` : ''})`);
  console.log(`member A: anna.seed@local.test / ${SEED_PASSWORD}; members rita1..rita${opts.members}@local.test (same password)`);
}
