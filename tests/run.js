
/* Automated checks for Library Sprint.
   Run:  node tests/run.js
   Covers: keyboard, touch swipes, mouse swipes, collisions, immediate restart, pause,
           catching students, the run timer,
           repeated sound effects + mute, a survival bot (fairness), and embedded iframes. */
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = require('/usr/local/lib/node_modules/playwright')); }
const path = require('path');
const fs = require('fs');
const http = require('http');

const ROOT = path.resolve(__dirname, '..');
function launchOptions() {
  const o = { headless: true };
  const exe = process.env.CHROME || (fs.existsSync('/usr/local/bin/chromium') ? '/usr/local/bin/chromium' : null);
  if (exe) o.executablePath = exe;                                // otherwise Playwright's own browser is used
  return o;
}
const GAME_URL = 'file://' + path.join(ROOT, 'index.html');
const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
let group = '';
function check(name, ok, detail) {
  results.push({ group, name, ok: !!ok, detail: detail === undefined ? '' : String(detail) });
  console.log((ok ? '  ok    ' : '  FAIL  ') + name + (!ok && detail !== undefined ? '   -> ' + detail : ''));
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const snap = (page) => page.evaluate(() => window.__runner.snapshot());
const wf = (page, fn, arg, timeout) => page.waitForFunction(fn, arg, { timeout: timeout || 5000, polling: 'raf' });
const settle = (page) => page.evaluate(() => { const r = window.__runner; r.freeze(true); r.clear(); r.hold(true); });
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, name + '.png') });
async function fresh(page) {                                    // restart into an empty, frozen track in the middle lane
  await page.keyboard.press('r');
  await settle(page);
}
function watch(page, errs, tag) {
  page.on('console', (m) => { if (m.type() === 'error') errs.push(tag + ' console: ' + m.text()); });
  page.on('pageerror', (e) => errs.push(tag + ' pageerror: ' + e.message));
}
async function touchSwipe(cdp, x, y, dx, dy) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
  for (let i = 1; i <= 4; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * i / 4, y: y + dy * i / 4, id: 1 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
async function touchTap(cdp, x, y) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
/* samples the audible output level once per frame */
const SAMPLER_START = () => {
  const s = window.__lv = { max: 0, loud: 0, edges: 0, prev: 0 };
  (function loop() {
    const l = window.__runner.snapshot().level;
    if (l > s.max) s.max = l;
    if (l > 0.003) { s.loud++; if (s.prev <= 0.003) s.edges++; }
    s.prev = l;
    requestAnimationFrame(loop);
  })();
};
const SAMPLER_READ = () => { const s = window.__lv; const o = { max: s.max, loud: s.loud, edges: s.edges }; s.max = 0; s.loud = 0; s.edges = 0; s.prev = 0; return o; };
const startSampler = (target) => target.evaluate(SAMPLER_START);          // page or frame
const readSampler = (target) => target.evaluate(SAMPLER_READ);

/* A simple "perfect player": always heads for the next row's shelf-free lane,
   jumps the book piles, slides under the signs. Used to prove levels are passable. */
const BOT = [
  'window.__bot = function () {',
  '  const v = window.__runner.view();',
  '  const acts = [];',
  '  let cur = null, next = null;',
  '  for (const r of v.rows) { if (v.dist >= r.s0 && v.dist < r.s1) cur = r; else if (r.s0 >= v.dist && !next) next = r; }',
  '  const target = next ? next.safe : cur ? cur.safe : v.lane;',
  '  let busy = false;',
  '  for (const o of v.objs) {',
  '    if (o.lane !== target) continue;',
  '    if (o.ahead > -30 && o.ahead < 60) busy = true;',
  '    if (o.type === "shelf" && o.ahead < 34 && o.ahead + o.len > -18) busy = true;',
  '  }',
  '  if (target !== v.lane && !busy) acts.push(target > v.lane ? "right" : "left");',
  '  for (const o of v.objs) {',
  '    if (o.lane !== v.lane || o.ahead < 0) continue;',
  '    const t = o.ahead / v.speed;',
  '    if (o.type === "books" && t < 0.34 && t > 0.1 && v.y === 0) acts.push("jump");',
  '    if (o.type === "sign" && t < 0.3 && !v.sliding) acts.push("slide");',
  '  }',
  '  return acts;',
  '};'
].join('\n');

/* ------------------------------------------------------------------ standalone */
async function standalone(browser) {
  group = 'standalone';
  const ctx = await browser.newContext({ viewport: { width: 480, height: 800 } });
  const page = await ctx.newPage();
  const errs = [];
  watch(page, errs, '');
  await page.goto(GAME_URL);
  await wf(page, () => window.__runner && window.__runner.state === 'ready');
  await sleep(300);

  console.log('\n[standalone] load + layout');
  let s = await snap(page);
  const box = await page.locator('#game').boundingBox();
  check('wrapper keeps the 400x700 ratio', near(box.width / box.height, 400 / 700, 0.004), box.width + 'x' + box.height);
  check('canvas backing store matches the ratio', near(s.canvas[0] / s.canvas[1], 400 / 700, 0.004), s.canvas.join('x'));
  check('starts on the title screen', s.state === 'ready');
  const titleText = await page.locator('#title').innerText();
  check('brief controls listed (keys + swipes)', /Change lane/i.test(titleText) && /Jump/i.test(titleText) && /Slide/i.test(titleText) && /swipe/i.test(titleText) && /Space/.test(titleText));
  check('title explains the goal', /LIBRARY/i.test(titleText) && /eat/i.test(titleText) && /noise/i.test(titleText), titleText.replace(/\s+/g, ' '));
  check('mute switch is visible', await page.locator('#mute').isVisible());
  await page.keyboard.press('ArrowLeft');
  check('keys are ignored before the run starts', (await snap(page)).state === 'ready');
  await shot(page, 'title');

  console.log('\n[standalone] start');
  await page.keyboard.press('Space');
  s = await snap(page);
  check('Space starts the run', s.state === 'playing');
  check('title overlay hides', !(await page.locator('#title').evaluate((e) => e.classList.contains('show'))));
  check('start jingle fired, audio context running', s.sfx.start === 1 && s.audio === 'running', JSON.stringify(s.sfx) + ' ' + s.audio);
  await settle(page);

  console.log('\n[standalone] keyboard: lanes');
  await page.keyboard.press('ArrowRight');
  check('ArrowRight -> right lane', (await snap(page)).lane === 2);
  await sleep(320);
  s = await snap(page);
  check('runner reaches lane centre', near(s.x, 100, 2), s.x);
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft');
  check('two ArrowLefts -> left lane', (await snap(page)).lane === 0);
  await sleep(320);
  s = await snap(page);
  check('runner reaches lane centre', near(s.x, -100, 2), s.x);
  check('lane sound fired once per change', s.sfx.lane === 3, JSON.stringify(s.sfx));
  await page.keyboard.press('ArrowLeft');
  s = await snap(page);
  check('cannot leave the track (edge bump)', s.lane === 0 && s.sfx.bump === 1, JSON.stringify(s.sfx));
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await sleep(320);

  console.log('\n[standalone] keyboard: jump + slide');
  let before = (await snap(page)).sfx.jump || 0;
  await page.keyboard.press('Space');
  await wf(page, () => window.__runner.snapshot().y > 80);
  await wf(page, () => window.__runner.snapshot().y === 0, null, 1500);
  s = await snap(page);
  check('Space jumps and lands', s.sfx.jump === before + 1 && s.y === 0, JSON.stringify(s.sfx));
  await page.keyboard.press('ArrowUp');
  await wf(page, () => window.__runner.snapshot().y > 80);
  await wf(page, () => window.__runner.snapshot().y === 0, null, 1500);
  check('ArrowUp also jumps', (await snap(page)).sfx.jump === before + 2);
  await page.keyboard.press('Space'); await sleep(60); await page.keyboard.press('Space');
  await wf(page, () => window.__runner.snapshot().y === 0, null, 1500);
  check('no double jump in mid-air', (await snap(page)).sfx.jump === before + 3);
  await page.keyboard.press('Space'); await sleep(540); await page.keyboard.press('Space');
  await wf(page, (n) => window.__runner.snapshot().sfx.jump >= n, before + 5, 1500);
  await wf(page, () => window.__runner.snapshot().y > 20, null, 1500);
  check('jump pressed just before landing is buffered', (await snap(page)).sfx.jump === before + 5);
  await wf(page, () => window.__runner.snapshot().y === 0, null, 1500);

  before = (await snap(page)).sfx.slide || 0;
  await page.keyboard.press('ArrowDown');
  await wf(page, () => window.__runner.snapshot().sliding);
  await sleep(800);
  s = await snap(page);
  check('ArrowDown slides, then stands back up', s.sfx.slide === before + 1 && !s.sliding, JSON.stringify(s.sfx));
  await page.keyboard.press('Space'); await sleep(200); await page.keyboard.press('ArrowDown');
  await wf(page, () => window.__runner.snapshot().sliding, null, 1500);
  check('Down in mid-air dives into a slide', (await snap(page)).sfx.slide === before + 2);
  await sleep(800);
  await page.keyboard.press('ArrowDown'); await sleep(100); await page.keyboard.press('Space');
  await wf(page, () => window.__runner.snapshot().y > 40);
  check('jump cancels a slide', (await snap(page)).sliding === false);
  await wf(page, () => window.__runner.snapshot().y === 0, null, 1500);

  console.log('\n[standalone] collisions');
  await fresh(page);
  await page.evaluate(() => { const r = window.__runner; r.hold(false); r.clear(); r.spawn('books', 1, 420); });
  await wf(page, () => { const o = window.__runner.view().objs[0]; return !o || o.ahead < 115; });
  await page.keyboard.press('Space');
  await sleep(900);
  check('jumping clears a pile of books', (await snap(page)).state === 'playing');
  await page.evaluate(() => { const r = window.__runner; r.clear(); r.spawn('sign', 1, 420); });
  await wf(page, () => { const o = window.__runner.view().objs[0]; return !o || o.ahead < 100; });
  await page.keyboard.press('ArrowDown');
  await sleep(900);
  check('sliding passes under a silence sign', (await snap(page)).state === 'playing');
  await page.evaluate(() => { const r = window.__runner; r.clear(); r.spawn('shelf', 1, 300); });
  await page.keyboard.press('ArrowRight');
  await sleep(1300);
  s = await snap(page);
  check('changing lane dodges a shelf unit', s.state === 'playing' && s.lane === 2);
  await fresh(page);
  await page.evaluate(() => { const r = window.__runner; r.hold(false); r.clear(); r.spawn('shelf', 2, -80, 600); });
  await sleep(60);
  before = (await snap(page)).sfx.bump || 0;
  await page.keyboard.press('ArrowRight');
  s = await snap(page);
  check('a shelf unit alongside blocks the lane change (bump, no death)', s.lane === 1 && s.state === 'playing' && s.sfx.bump === before + 1, JSON.stringify(s.sfx));
  await shot(page, 'shelf-alongside');
  await page.evaluate(() => { const r = window.__runner; r.clear(); });
  await page.evaluate(() => { const r = window.__runner; r.spawn('books', 1, 260); });
  await wf(page, () => window.__runner.state === 'over', null, 3000);
  s = await snap(page);
  check('running into a pile of books crashes', s.state === 'over' && s.sfx.crash === 1, JSON.stringify(s.sfx));
  await shot(page, 'crash');
  check('game-over panel shows distance', (await page.locator('#o-dist').innerText()) === String(s.meters), s.meters);
  check('best score stored', s.best === s.meters && (await page.evaluate(() => localStorage.getItem('skyline-sprint-best'))) === String(s.meters));
  const oTime = await page.locator('#o-time').innerText();
  check('game-over panel shows students caught and run time', (await page.locator('#o-caught').innerText()) === String(s.caught) && /^\d+:\d\d$/.test(oTime), (await page.locator('#o-caught').innerText()) + ' / ' + oTime);
  check('game-over panel visible', await page.locator('#over').evaluate((e) => e.classList.contains('show')));

  console.log('\n[standalone] immediate restart');
  await page.keyboard.press('Space');
  s = await snap(page);
  check('Space restarts instantly', s.state === 'playing' && s.dist < 60 && s.caught === 0, s.state + ' ' + s.dist);
  check('game-over panel hidden right away', !(await page.locator('#over').evaluate((e) => e.classList.contains('show'))));
  await page.keyboard.press('ArrowLeft'); await sleep(250);
  await page.keyboard.press('r');
  s = await snap(page);
  check('R restarts mid-run', s.state === 'playing' && s.dist < 60 && s.lane === 1, s.state + ' ' + s.dist);
  await page.evaluate(() => { const r = window.__runner; r.freeze(true); r.clear(); r.hold(false); r.spawn('shelf', 1, 200); });
  await wf(page, () => window.__runner.state === 'over', null, 3000);
  await page.keyboard.press('Enter');
  check('Enter restarts from game over', (await snap(page)).state === 'playing');
  await sleep(200);
  await page.evaluate(() => { const r = window.__runner; r.freeze(true); r.clear(); r.spawn('shelf', 1, 200); });
  await wf(page, () => window.__runner.state === 'over', null, 3000);
  await page.locator('#game').click({ position: { x: 200, y: 600 } });
  check('a tap/click restarts from game over', (await snap(page)).state === 'playing');
  await sleep(200);
  await page.evaluate(() => { const r = window.__runner; r.freeze(true); r.clear(); r.spawn('shelf', 1, 200); });
  await wf(page, () => window.__runner.state === 'over', null, 3000);
  await page.keyboard.press('ArrowLeft');
  check('arrow keys do not restart', (await snap(page)).state === 'over');
  await page.keyboard.press('Space');

  console.log('\n[standalone] pause');
  await settle(page);
  await page.keyboard.press('p');
  check('P pauses', (await snap(page)).state === 'paused' && (await page.locator('#paused').evaluate((e) => e.classList.contains('show'))));
  await page.keyboard.press('ArrowLeft');
  s = await snap(page);
  check('any key resumes (without also steering)', s.state === 'playing' && s.lane === 1);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  check('losing focus pauses', (await snap(page)).state === 'paused');
  await page.locator('#game').click({ position: { x: 200, y: 600 } });
  check('tap resumes', (await snap(page)).state === 'playing');

  console.log('\n[standalone] mouse swipes');
  await settle(page);
  before = (await snap(page)).sfx.lane || 0;
  await page.mouse.move(240, 500); await page.mouse.down(); await page.mouse.move(300, 505, { steps: 4 }); await page.mouse.up();
  check('mouse drag right -> right lane', (await snap(page)).lane === 2);
  await page.mouse.move(240, 500); await page.mouse.down(); await page.mouse.move(170, 495, { steps: 4 }); await page.mouse.up();
  await page.mouse.move(240, 500); await page.mouse.down(); await page.mouse.move(170, 505, { steps: 4 }); await page.mouse.up();
  check('mouse drags left x2 -> left lane', (await snap(page)).lane === 0);
  await page.mouse.move(240, 500); await page.mouse.down(); await page.mouse.move(244, 420, { steps: 4 }); await page.mouse.up();
  await wf(page, () => window.__runner.snapshot().y > 40);
  check('mouse drag up -> jump', true);
  await wf(page, () => window.__runner.snapshot().y === 0, null, 1500);
  await page.mouse.move(240, 420); await page.mouse.down(); await page.mouse.move(236, 500, { steps: 4 }); await page.mouse.up();
  check('mouse drag down -> slide', (await snap(page)).sliding === true);
  await sleep(800);
  await page.mouse.move(60, 500); await page.mouse.down(); await page.mouse.move(380, 500, { steps: 6 }); await page.mouse.up();
  s = await snap(page);
  check('one long drag = one lane change', s.lane === 1 && s.sfx.lane === before + 4, JSON.stringify(s.sfx));
  await page.mouse.move(240, 500); await page.mouse.down(); await page.mouse.move(246, 503, { steps: 2 }); await page.mouse.up();
  check('a tiny drag does nothing', (await snap(page)).lane === 1);

  console.log('\n[standalone] sound: repeated effects');
  await settle(page);
  await page.evaluate(() => window.__runner.hold(false));
  await startSampler(page);
  before = (await snap(page)).sfx.catch || 0;
  await page.evaluate(() => { const r = window.__runner; r.clear(); for (let i = 0; i < 8; i++) r.spawn('student', 1, 200 + i * 70); });
  await wf(page, () => window.__runner.snapshot().caught >= 8, null, 6000);
  s = await snap(page);
  let lv = await readSampler(page);
  check('8 students caught', s.caught === 8, s.caught);
  check('catch sound fired for every student', s.sfx.catch === before + 8, JSON.stringify(s.sfx));
  check('catch sounds are audible, repeatedly', lv.max > 0.01 && lv.edges >= 4, JSON.stringify(lv));

  console.log('\n[standalone] students and run time');
  await fresh(page);
  const t0 = (await snap(page)).time;
  await page.evaluate(() => { const r = window.__runner; r.hold(false); r.clear(); r.spawn('student', 0, 500, 0, 'eat'); r.spawn('student', 2, 500, 0, 'noise'); });
  const v0 = await page.evaluate(() => window.__runner.view().students.map((q) => q.s));
  await sleep(500);
  const v1 = await page.evaluate(() => window.__runner.view().students.map((q) => q.s));
  s = await snap(page);
  check('students run ahead instead of standing still', v1[0] > v0[0] + 20 && v1[1] > v0[1] + 20, JSON.stringify([v0, v1]));
  check('run time counts up while playing', s.time > t0 + 0.4 && s.time < 1.5, t0 + ' -> ' + s.time);
  await shot(page, 'students');
  await wf(page, () => window.__runner.view().students.length === 0, null, 6000);
  s = await snap(page);
  check('students in other lanes are not caught', s.caught === 0 && s.state === 'playing', s.caught + ' ' + s.state);
  await page.evaluate(() => { const r = window.__runner; r.clear(); r.spawn('student', 1, 400, 0, 'eat'); });
  await wf(page, () => window.__runner.snapshot().caught === 1, null, 6000);
  await sleep(120);
  await shot(page, 'caught');
  s = await snap(page);
  const p0 = await page.evaluate(() => { const q = window.__runner.view().students[0]; return q ? q.s : null; });
  await sleep(250);
  const p1 = await page.evaluate(() => { const q = window.__runner.view().students[0]; return q ? q.s : null; });
  check('a caught student stops and is counted', s.caught === 1 && p0 !== null && p1 !== null && Math.abs(p0 - p1) < 0.01, p0 + ' -> ' + p1);
  await wf(page, () => window.__runner.view().students.length === 0, null, 3000);
  await settle(page);
  await page.evaluate(() => window.__runner.hold(false));
  await page.keyboard.press('p');
  const tPause = (await snap(page)).time;
  await sleep(400);
  const tAfter = (await snap(page)).time;
  check('the run time stops while paused', (await snap(page)).state === 'paused' && tAfter === tPause && tPause > 0, tPause + ' -> ' + tAfter);
  await page.keyboard.press('p');

  await settle(page);
  before = (await snap(page)).sfx.lane || 0;
  for (const k of ['ArrowRight', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'ArrowLeft']) { await page.keyboard.press(k); await sleep(170); }
  s = await snap(page); lv = await readSampler(page);
  check('lane sound fires on every change', s.sfx.lane === before + 6, JSON.stringify(s.sfx));
  check('lane sounds are audible, repeatedly', lv.max > 0.01 && lv.edges >= 4, JSON.stringify(lv));

  before = (await snap(page)).sfx.slide || 0;
  for (let i = 0; i < 3; i++) { await page.keyboard.press('ArrowDown'); await sleep(820); }
  s = await snap(page); lv = await readSampler(page);
  check('slide sound fires every time', s.sfx.slide === before + 3, JSON.stringify(s.sfx));
  check('slide sounds are audible, repeatedly', lv.max > 0.01 && lv.edges >= 3, JSON.stringify(lv));

  before = (await snap(page)).sfx.crash || 0;
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => { const r = window.__runner; r.hold(false); r.clear(); r.spawn('shelf', 1, 200); });
    await wf(page, () => window.__runner.state === 'over', null, 3000);
    await sleep(500);
    if (i === 0) { await shot(page, 'gameover'); await page.keyboard.press('Space'); }
  }
  s = await snap(page); lv = await readSampler(page);
  check('crash sound fires on every collision', s.sfx.crash === before + 2, JSON.stringify(s.sfx));
  check('crash sounds are audible', lv.max > 0.01 && lv.edges >= 2, JSON.stringify(lv));
  await page.keyboard.press('Space');

  console.log('\n[standalone] mute switch');
  await settle(page);
  await page.evaluate(() => window.__runner.hold(false));
  await page.locator('#mute').click();
  s = await snap(page);
  check('clicking the switch mutes', s.muted === true && (await page.locator('#mute').getAttribute('aria-pressed')) === 'true');
  check('mute is remembered', (await page.evaluate(() => localStorage.getItem('skyline-sprint-muted'))) === '1');
  check('mute click did not restart or steer', s.state === 'playing' && s.lane === 1);
  await readSampler(page);
  before = (await snap(page)).sfx.catch || 0;
  await page.evaluate(() => { const r = window.__runner; r.clear(); for (let i = 0; i < 6; i++) r.spawn('student', 1, 200 + i * 70); });
  await wf(page, () => window.__runner.snapshot().caught >= 6, null, 6000);
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowDown'); await sleep(700);
  await page.evaluate(() => { const r = window.__runner; r.clear(); r.spawn('shelf', 1, 200); });
  await wf(page, () => window.__runner.state === 'over', null, 3000);
  await sleep(500);
  s = await snap(page); lv = await readSampler(page);
  check('muted: catches, lanes, slides and crash still happen', s.sfx.catch === before + 6 && s.sfx.crash >= 1);
  check('muted: nothing is audible', lv.max === 0 && lv.loud === 0, JSON.stringify(lv));
  await page.keyboard.press('Space');
  await settle(page);
  await page.keyboard.press('m');
  s = await snap(page);
  check('M key unmutes', s.muted === false && (await page.locator('#mute').getAttribute('aria-pressed')) === 'false');
  await page.evaluate(() => window.__runner.hold(false));
  await readSampler(page);
  await page.evaluate(() => { const r = window.__runner; r.clear(); for (let i = 0; i < 4; i++) r.spawn('student', 1, 200 + i * 70); });
  await wf(page, () => window.__runner.snapshot().caught >= 4, null, 6000);
  lv = await readSampler(page);
  check('unmuted: catches are audible again', lv.max > 0.01 && lv.edges >= 2, JSON.stringify(lv));
  await page.keyboard.press('m');
  check('M key mutes', (await snap(page)).muted === true);
  await page.keyboard.press('m');
  await page.reload();
  await wf(page, () => window.__runner && window.__runner.state === 'ready');
  check('mute state survives a reload', (await snap(page)).muted === false);

  console.log('\n[standalone] survival bot (real time, real key events)');
  await page.keyboard.press('Space');
  await page.evaluate(BOT + '; window.__botOn = true; (function loop() { if (!window.__botOn) return; for (const a of window.__bot()) { const key = a === "jump" ? " " : a === "left" ? "ArrowLeft" : a === "right" ? "ArrowRight" : "ArrowDown"; window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); window.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true })); } requestAnimationFrame(loop); })();');
  await sleep(12000);
  await shot(page, 'bot-run');
  await sleep(18000);
  s = await snap(page);
  await page.evaluate(() => { window.__botOn = false; });
  check('bot survives 30 s of real play', s.state === 'playing' && s.meters > 500, s.state + ' ' + s.meters + 'm');
  check('bot never leans on a shelf unit alongside', (s.sfx.bump || 0) === 0, JSON.stringify(s.sfx));
  console.log('        bot: ' + s.meters + ' m, ' + s.caught + ' caught, sfx ' + JSON.stringify(s.sfx));

  console.log('\n[standalone] survival bot (fast-forward, 5 x 20 km)');
  for (let run = 0; run < 5; run++) {
    const r = await page.evaluate((BOT) => {
      const R = window.__runner;
      R.manual(true);
      if (R.state !== 'ready') { R.act('restart'); }
      R.act('jump');
      eval(BOT);
      let steps = 0, bumps0 = R.snapshot().sfx.bump || 0;
      let bad = 0;
      while (R.state === 'playing' && R.view().dist < 400000 && steps < 300000) {
        for (const a of window.__bot()) R.act(a);
        R.step(1, 1 / 60); steps++;
        const v = R.view();
        for (const st of v.students) for (const o of v.objs) if (o.lane === st.lane && st.s > o.s - 8 && st.s < o.s + o.len + 8) bad++;
      }
      const v = R.view(), s = R.snapshot();
      const o = v.objs.filter((q) => q.ahead < 40 && q.ahead > -40).map((q) => q.type + '@' + q.lane + ':' + Math.round(q.ahead)).join(',');
      return { dist: Math.round(v.dist), meters: s.meters, state: s.state, steps, caught: s.caught, bad, bumps: (s.sfx.bump || 0) - bumps0, lane: v.lane, y: Math.round(v.y), sliding: v.sliding, near: o, speed: Math.round(v.speed) };
    }, BOT);
    check('bot run ' + (run + 1) + ' reaches 20 km', r.state === 'playing' && r.meters >= 20000, JSON.stringify(r));
    check('bot run ' + (run + 1) + ': students get caught along the way', r.caught > 0, r.caught);
    check('bot run ' + (run + 1) + ': no student ever runs through an obstacle', r.bad === 0, r.bad);
    console.log('        ' + JSON.stringify(r));
  }
  await page.evaluate(() => window.__runner.manual(false));

  check('no console errors or exceptions (standalone)', errs.length === 0, errs.join(' | '));
  await ctx.close();

  console.log('\n[standalone] touch swipes + high-DPI');
  const tctx = await browser.newContext({ viewport: { width: 400, height: 700 }, hasTouch: true, deviceScaleFactor: 2 });
  const tp = await tctx.newPage();
  const terrs = [];
  watch(tp, terrs, 'touch');
  await tp.goto(GAME_URL);
  await wf(tp, () => window.__runner && window.__runner.state === 'ready');
  const cdp = await tctx.newCDPSession(tp);
  await touchTap(cdp, 200, 600);
  check('tap starts the run', (await snap(tp)).state === 'playing');
  s = await snap(tp);
  check('high-DPI canvas is 2x', s.canvas[0] === 800 && s.canvas[1] === 1400 && s.size[0] === 400 && s.size[1] === 700, s.canvas.join('x') + ' css ' + s.size.join('x'));
  await settle(tp);
  before = (await snap(tp)).sfx.lane || 0;
  await touchSwipe(cdp, 200, 400, 70, 4);
  check('swipe right -> right lane', (await snap(tp)).lane === 2);
  await touchSwipe(cdp, 200, 400, -70, -4);
  await touchSwipe(cdp, 200, 400, -70, 6);
  check('swipe left x2 -> left lane', (await snap(tp)).lane === 0);
  await touchSwipe(cdp, 200, 400, 3, -75);
  await wf(tp, () => window.__runner.snapshot().y > 40);
  check('swipe up -> jump', true);
  await wf(tp, () => window.__runner.snapshot().y === 0, null, 1500);
  await touchSwipe(cdp, 200, 300, -4, 75);
  check('swipe down -> slide', (await snap(tp)).sliding === true);
  await sleep(800);
  await touchSwipe(cdp, 40, 400, 320, 5);
  s = await snap(tp);
  check('one long swipe = one lane change', s.lane === 1 && s.sfx.lane === before + 4, JSON.stringify(s.sfx));
  await touchSwipe(cdp, 200, 400, 4, 4);
  check('a tiny swipe does nothing', (await snap(tp)).lane === 1);
  await tp.evaluate(() => { const r = window.__runner; r.hold(false); r.clear(); r.spawn('shelf', 1, 200); });
  await wf(tp, () => window.__runner.state === 'over', null, 3000);
  await touchTap(cdp, 200, 560);
  check('tap restarts after a crash', (await snap(tp)).state === 'playing');
  await tp.setViewportSize({ width: 900, height: 500 });
  await sleep(200);
  s = await snap(tp);
  check('resizing keeps the ratio and fits the viewport', near(s.size[0] / s.size[1], 400 / 700, 0.006) && s.size[0] <= 900 && s.size[1] <= 500, s.size.join('x'));
  check('no console errors or exceptions (touch)', terrs.length === 0, terrs.join(' | '));
  await tctx.close();
}

/* ------------------------------------------------------------------ embedded */
function serve(dir) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const u = decodeURIComponent(req.url.split('?')[0]);
      const f = path.join(dir, u === '/' ? 'index.html' : u);
      if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': f.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(fs.readFileSync(f));
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

/* host page on its own port; the game is loaded from a different port (cross-origin) */
function serveHost() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      if (u.pathname !== '/host.html') { res.writeHead(404); res.end('not found'); return; }
      const body = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>host</title><link rel="icon" href="data:,"><style>body{margin:0;background:#222}iframe{display:block;border:0}</style></head><body><iframe id="x" name="x" src="http://127.0.0.1:' + u.searchParams.get('game') + '/index.html" width="400" height="700"></iframe></body></html>';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(body);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

/* drives one embedded copy: start, keys, swipes, restart, sound, mute */
async function driveFrame(page, frame, cdp, box, label, opts) {
  const S = () => frame.evaluate(() => window.__runner.snapshot());
  const V = (fn, arg, timeout) => frame.waitForFunction(fn, arg, { timeout: timeout || 5000, polling: 'raf' });
  const cx = box.x + box.width / 2, cy = box.y + box.height * 0.6;
  let s = await S();
  check(label + ': embedded copy boots to the title', s.state === 'ready');
  if (opts.size) check(label + ': keeps 400x700 inside ' + opts.size, near(s.size[0] / s.size[1], 400 / 700, 0.006) && s.size[0] <= opts.size[0] && s.size[1] <= opts.size[1], s.size.join('x') + ' in ' + opts.size.join('x'));
  if (opts.fit) check(label + ': fills a ' + opts.size.join('x') + ' frame', s.size[0] === opts.fit[0] && s.size[1] === opts.fit[1], s.size.join('x'));

  await touchTap(cdp, cx, cy);
  check(label + ': tap starts the run and focuses the frame', (await S()).state === 'playing');
  await startSampler(frame);
  await frame.evaluate(() => { const r = window.__runner; r.freeze(true); r.clear(); r.hold(true); });
  await page.keyboard.press('ArrowRight');
  check(label + ': ArrowRight -> right lane', (await S()).lane === 2);
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft');
  check(label + ': ArrowLeft x2 -> left lane', (await S()).lane === 0);
  await page.keyboard.press('Space');
  await V(() => window.__runner.snapshot().y > 60);
  await V(() => window.__runner.snapshot().y === 0, null, 1500);
  check(label + ': Space jumps', true);
  await page.keyboard.press('ArrowDown');
  check(label + ': ArrowDown slides', (await S()).sliding === true);
  await sleep(750);
  await page.keyboard.press('ArrowRight');
  await touchSwipe(cdp, cx, cy, -opts.k * 70, 3);
  check(label + ': swipe left -> lane change', (await S()).lane === 0);
  await touchSwipe(cdp, cx, cy, 2, -opts.k * 75);
  await V(() => window.__runner.snapshot().y > 40);
  check(label + ': swipe up -> jump', true);
  await V(() => window.__runner.snapshot().y === 0, null, 1500);
  await touchSwipe(cdp, cx, cy, -2, opts.k * 75);
  check(label + ': swipe down -> slide', (await S()).sliding === true);
  await sleep(750);
  s = await S();
  check(label + ': lane / jump / slide sounds all fired', (s.sfx.lane || 0) >= 3 && (s.sfx.jump || 0) >= 2 && (s.sfx.slide || 0) >= 2, JSON.stringify(s.sfx));
  check(label + ': audio context running', s.audio === 'running', s.audio);

  await frame.evaluate(() => { const r = window.__runner; r.hold(false); r.clear(); for (let i = 0; i < 6; i++) r.spawn('student', 0, 200 + i * 70); });
  const c0 = (await S()).caught;
  await V(() => window.__runner.snapshot().caught >= 6, null, 6000);
  s = await S();
  check(label + ': students caught with a sound each', s.caught - c0 === 6 && (s.sfx.catch || 0) >= 6, JSON.stringify(s.sfx));
  let lv = await readSampler(frame);
  check(label + ': catch sounds are audible, repeatedly', lv.max > 0.01 && lv.edges >= 3, JSON.stringify(lv));

  await frame.evaluate(() => { const r = window.__runner; r.clear(); r.spawn('shelf', 0, 200); });
  await V(() => window.__runner.state === 'over', null, 3000);
  s = await S();
  check(label + ': collision ends the run', s.state === 'over' && (s.sfx.crash || 0) >= 1);
  await page.keyboard.press('Space');
  s = await S();
  check(label + ': Space restarts immediately', s.state === 'playing' && s.dist < 60);
  await frame.evaluate(() => { const r = window.__runner; r.freeze(true); r.clear(); r.spawn('shelf', 1, 200); });
  await V(() => window.__runner.state === 'over', null, 3000);
  await touchTap(cdp, cx, cy);
  check(label + ': tap restarts immediately', (await S()).state === 'playing');

  await frame.locator('#mute').click();
  s = await S();
  check(label + ': mute switch works', s.muted === true && s.state === 'playing');
  await page.keyboard.press('m');
  check(label + ': M key works', (await S()).muted === false);
  await page.keyboard.press('m');
  await sleep(700);                                            // let the un-mute blip and the restart jingle ring out
  await readSampler(frame);
  await frame.evaluate(() => { const r = window.__runner; r.hold(false); r.clear(); for (let i = 0; i < 4; i++) r.spawn('student', 1, 200 + i * 70); });
  await V(() => window.__runner.snapshot().caught >= 4, null, 6000);
  lv = await readSampler(frame);
  check(label + ': muted, nothing is audible', lv.max === 0 && lv.loud === 0, JSON.stringify(lv));
  await page.keyboard.press('m');
}

async function embedded(browser) {
  group = 'embedded';
  console.log('\n[embedded] file:// host page with several iframes');
  const ctx = await browser.newContext({ viewport: { width: 900, height: 900 }, hasTouch: true });
  const page = await ctx.newPage();
  const errs = [];
  watch(page, errs, 'host');
  await page.goto('file://' + path.join(__dirname, 'embed.html'));
  await page.waitForLoadState('load');
  const cdp = await ctx.newCDPSession(page);

  const boxes = {};
  check('host page did not scroll on load', (await page.evaluate(() => window.scrollY)) === 0);
  const scrollTo = async (id) => { await page.locator('#' + id).scrollIntoViewIfNeeded(); await sleep(80); boxes[id] = await page.locator('#' + id).boundingBox(); return page.evaluate(() => window.scrollY); };

  const exact = page.frame({ name: 'exact' });
  await exact.waitForFunction(() => window.__runner && window.__runner.state === 'ready');
  let y0 = await scrollTo('f-exact');
  await exact.evaluate(() => window.__runner.freeze(true));   // keep this copy on the title until driven
  await driveFrame(page, exact, cdp, boxes['f-exact'], 'exact 400x700', { size: [400, 700], fit: [400, 700], k: 1 });
  let y1 = await page.evaluate(() => window.scrollY);
  check('host page does not scroll while swiping in the frame', y0 === y1, y0 + ' -> ' + y1);

  const sandbox = page.frame({ name: 'sandbox' });
  await sandbox.waitForFunction(() => window.__runner && window.__runner.state === 'ready');
  await scrollTo('f-sandbox');
  await sandbox.evaluate(() => window.__runner.freeze(true));
  await driveFrame(page, sandbox, cdp, boxes['f-sandbox'], 'sandboxed (allow-scripts)', { size: [400, 700], k: 1 });

  const small = page.frame({ name: 'small' });
  await small.waitForFunction(() => window.__runner && window.__runner.state === 'ready');
  await scrollTo('f-small');
  await small.evaluate(() => window.__runner.freeze(true));
  await driveFrame(page, small, cdp, boxes['f-small'], 'small 320x560', { size: [320, 560], fit: [320, 560], k: 0.8 });

  const wide = page.frame({ name: 'wide' });
  await scrollTo('f-wide');
  await wide.waitForFunction(() => window.__runner && window.__runner.state === 'ready');
  const ws = await wide.evaluate(() => window.__runner.snapshot());
  check('wide 800x600: letterboxed, ratio kept', ws.size[0] === 342 && ws.size[1] === 599, ws.size.join('x'));
  const tall = page.frame({ name: 'tall' });
  await tall.waitForFunction(() => window.__runner && window.__runner.state === 'ready');
  const ts = await tall.evaluate(() => window.__runner.snapshot());
  check('tall 300x700: letterboxed, ratio kept', ts.size[0] === 300 && ts.size[1] === 525, ts.size.join('x'));
  await wide.locator('#game').click({ position: { x: 171, y: 300 } });
  check('wide frame: click starts a run', (await wide.evaluate(() => window.__runner.state)) === 'playing');
  check('no console errors or exceptions (file:// host)', errs.length === 0, errs.join(' | '));
  await page.locator('#f-exact').scrollIntoViewIfNeeded();
  await page.locator('#f-exact').screenshot({ path: path.join(SHOTS, 'embed-exact.png') });
  await page.locator('#f-wide').scrollIntoViewIfNeeded();
  await page.locator('#f-wide').screenshot({ path: path.join(SHOTS, 'embed-wide.png') });
  await ctx.close();

  console.log('\n[embedded] cross-origin over http');
  const gameSrv = await serve(ROOT), hostSrv = await serveHost();
  const gp = gameSrv.address().port, hp = hostSrv.address().port;
  const hctx = await browser.newContext({ viewport: { width: 500, height: 800 }, hasTouch: true });
  const hp2 = await hctx.newPage();
  const herrs = [];
  watch(hp2, herrs, 'xorigin');
  await hp2.goto('http://127.0.0.1:' + hp + '/host.html?game=' + gp);
  const xf = hp2.frame({ name: 'x' });
  await xf.waitForFunction(() => window.__runner && window.__runner.state === 'ready');
  await xf.evaluate(() => window.__runner.freeze(true));
  const hcdp = await hctx.newCDPSession(hp2);
  const xbox = await hp2.locator('#x').boundingBox();
  await driveFrame(hp2, xf, hcdp, xbox, 'cross-origin', { size: [400, 700], k: 1 });
  await xf.locator('#mute').click();
  await hp2.reload();
  const xf2 = hp2.frame({ name: 'x' });
  await xf2.waitForFunction(() => window.__runner && window.__runner.state === 'ready');
  const persisted = await xf2.evaluate(() => window.__runner.snapshot().muted);
  const storageUsable = await xf2.evaluate(() => { try { localStorage.getItem('skyline-sprint-muted'); return true; } catch (e) { return false; } }).catch(() => false);
  if (storageUsable) check('cross-origin: mute persisted in the frame storage', persisted === true, persisted);
  else console.log('  note  cross-origin: the browser blocks storage for third-party frames; the game ran without it');
  await xf2.evaluate(() => { try { localStorage.removeItem('skyline-sprint-muted'); } catch (e) {} });
  check('no console errors or exceptions (cross-origin)', herrs.length === 0, herrs.join(' | '));
  await hctx.close();
  gameSrv.close(); hostSrv.close();
}

(async () => {
  const browser = await chromium.launch(launchOptions());
  const only = process.argv[2];                                  // node tests/run.js [standalone|embedded]
  try {
    if (!only || only === 'standalone') await standalone(browser);
    if (!only || only === 'embedded') await embedded(browser);
  } catch (e) {
    check('test run completed', false, e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : e);
  } finally {
    await browser.close();
  }
  const failed = results.filter((r) => !r.ok);
  console.log('\n==== ' + (results.length - failed.length) + '/' + results.length + ' checks passed ====');
  if (failed.length) { console.log('FAILED:'); for (const f of failed) console.log('  - [' + f.group + '] ' + f.name + (f.detail ? '  -> ' + f.detail : '')); }
  process.exit(failed.length ? 1 : 0);
})();
