import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { parse } from '@vue/compiler-sfc';
import ts from 'typescript';
import * as vue from 'vue';
import * as planner from '../src/planner.ts';
import { createHash } from 'node:crypto';
import { TestD1 } from './test-d1.mjs';
import { onRequestGet, onRequestPost } from '../functions/api/progress.js';
import { IDBFactory } from 'fake-indexeddb';
import * as queueTools from '../src/syncQueue.ts';
import * as outboxTools from '../src/outbox.ts';
import * as manual from '../src/manualProgress.ts';
import * as normalize from '../src/normalize.ts';

const source = readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8');
const script = parse(source).descriptor.scriptSetup.content.replace('import.meta.env.DEV', 'false');
const code = ts.transpileModule(script, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

async function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const storage = new Map([['pte_app_password', 'test']]);
  const requests = [];
  const clock = { today: planner.todayIso() };
  const initial = planner.defaultData();
  initial.tasks = [{ id: 'rs', name: 'RS', target: 150, completed: 50, repeatCount: 1 }];
  const raw = JSON.stringify(initial);
  const env = {
    APP_PASSWORD: 'test', PROGRESS_DB: new TestD1(), PROGRESS_KV: { get: async () => raw },
    MIGRATION_SHA256: createHash('sha256').update(raw).digest('hex'),
  };
  const headers = { 'x-app-password': 'test' };
  const get = (url = '/api/progress') => onRequestGet({ env, request: new Request('https://test.example' + url, { headers }) });
  const post = body => onRequestPost({ env, request: new Request('https://test.example/api/progress', {
    method: 'POST', headers, body: JSON.stringify(body),
  }) });
  const indexedDB = new IDBFactory();
  const alerts = [];
  async function openPage() {
    const api = vm.runInNewContext(code + `
      ({ loadCloudProgress, refreshIdleDevice, tryImmediateCloudSave, handleWindowOffline, navigator, data, isDirty, recoveryDraftAvailable,
         queue, reviewCount, storageError, hasCheckedCloudBaseline, runningTimer, saveRunningTimer, openTimer,
         saveRtsImportToCloud, saveDiAnswerToCloud, pendingImages, saveLocal, runningPomodoro, savePomodoro, pomodoroProgressInput,
         active: () => activeCloudSave,
         changeSettings() { saveLocal({ ...data.value, settings: { ...data.value.settings, deadline: '2030-12-31' } }); },
         click(direction = 1, amount = 10) {
           setManualAmountValue('rs', amount);
           applyManualAmount(data.value.tasks[0], direction);
         } })
    `, {
      exports: {}, indexedDB, crypto, AbortSignal, TextEncoder, window: { setTimeout, clearTimeout, alert: message => alerts.push(message) }, navigator: { onLine: true },
      require(name) {
        if (name === 'vue') return { ...vue, onMounted() {}, onBeforeUnmount() {}, watch() {} };
        if (name === './outbox') return outboxTools;
        if (name === './syncQueue') return queueTools;
        if (name === './manualProgress') return manual;
        if (name === './planner') return { ...planner, todayIso: () => clock.today };
        if (name === './normalize') return normalize;
        return {};
      },
      localStorage: {
        get length() { return storage.size; }, key: i => [...storage.keys()][i],
        getItem: key => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: key => storage.delete(key),
      },
      async fetch(url, options) {
        if (!options.body) {
          if (clock.failRead) throw new Error('read failed');
          return get(url);
        }
        const body = JSON.parse(options.body);
        return new Promise((resolve, reject) => requests.push({
          ...body,
          confirm: () => resolve(post(body)),
          fail: () => reject(new Error('lost reply')),
          commit: () => post(body),
        }));
      },
    });
    await api.loadCloudProgress();
    return { ...api, requests, storage, alerts, clock, get, post, openPage, tick: ms => t.mock.timers.tick(ms) };
  }
  return openPage();
}

test('three clicks update immediately and upload once 800 ms after the last click', async t => {
  const app = await fixture(t);
  for (const total of [60, 70, 80]) {
    app.click();
    assert.equal(app.data.value.tasks[0].completed, total);
    app.tick(799);
    assert.equal(app.requests.length, 0);
  }
  app.tick(1);
  await settle();
  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0].changes, undefined);
  assert.deepEqual(app.requests[0].manualSteps.map(step => step.delta), [10, 10, 10]);
  app.requests[0].confirm();
  await app.active();
  assert.equal(app.data.value.tasks[0].completed, 80);
  assert.equal(app.isDirty.value, false);
});

for (const delay of [100, 1000]) {
  test(`edits during a ${delay} ms upload use the confirmed revision and preserve the latest count`, async t => {
    const app = await fixture(t);
    app.click();
    app.tick(800);
    await settle();
    app.click();
    app.click();
    app.click(-1);
    app.tick(delay);
    assert.equal(app.requests.length, 1);
    app.requests[0].confirm();
    await settle();
    assert.equal(app.data.value.tasks[0].completed, 70);
    if (delay < 800) {
      assert.equal(app.requests.length, 1);
      app.tick(800 - delay);
      await settle();
    }
    assert.equal(app.requests.length, 2);
    assert.equal(app.requests[1].baseRevision, 2);
    assert.notEqual(app.requests[0].mutationId, app.requests[1].mutationId);
    assert.deepEqual(app.requests[1].manualSteps.map(step => step.delta), [10, 10, -10]);
    app.requests[1].confirm();
    await app.active();
    assert.equal(app.isDirty.value, false);
  });
}

async function settle() {
  // Allow IndexedDB request callbacks and the following transaction commits.
  for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
}

test('two devices starting at 50 merge +30 and +10 after reading the new revision', async t => {
  const app = await fixture(t);
  app.click();
  app.click();
  app.click();
  app.tryImmediateCloudSave();
  await settle();
  const first = app.requests[0];
  const other = await app.post({ mutationId: crypto.randomUUID(), baseRevision: 1, manualSteps: first.manualSteps.slice(0, 1) });
  assert.equal(other.status, 200);
  first.confirm();
  await settle();
  assert.equal(app.requests[1].baseRevision, 2);
  assert.equal(app.requests[1].mutationId, first.mutationId);
  app.requests[1].confirm();
  await app.active();
  assert.equal(app.data.value.tasks[0].completed, 90);
  assert.equal(app.data.value.dailyLogs[planner.todayIso()].length, 4);
  assert.equal(app.isDirty.value, false);
});

test('a lost receipt retries the same ID without counting twice', async t => {
  const app = await fixture(t);
  app.click();
  app.tick(800);
  await settle();
  assert.equal((await app.requests[0].commit()).status, 200);
  app.requests[0].fail();
  await settle();
  app.tick(1000);
  await settle();
  assert.equal(app.requests[1].mutationId, app.requests[0].mutationId);
  app.requests[1].confirm();
  await app.active();
  assert.equal(app.data.value.tasks[0].completed, 60);
  assert.equal(app.data.value.dailyLogs[planner.todayIso()].length, 1);
});

test('a restart stops old queued clicks and keeps a draft', async t => {
  const app = await fixture(t);
  app.click();
  app.tryImmediateCloudSave();
  await settle();
  app.click();
  await app.post({ mutationId: crypto.randomUUID(), baseRevision: 1, changes: {
    tasks: [{ ...app.data.value.tasks[0], completed: 0, progressCycle: 1 }],
  } });
  app.requests[0].confirm();
  await settle();
  app.tick(1000);
  assert.equal(app.requests.length, 1);
  assert.equal(app.data.value.tasks[0].completed, 0);
  assert.ok(app.reviewCount.value > 0);
});

test('going offline cancels delayed upload and preserves the draft', async t => {
  const app = await fixture(t);
  app.click();
  app.handleWindowOffline();
  app.tick(1000);
  assert.equal(app.requests.length, 0);
  assert.equal(app.queue.value.length, 1);
});

test('reconnection checks the first receipt and only submits clicks that are still missing', async t => {
  const app = await fixture(t);
  app.click();
  app.tick(800);
  await settle();
  app.click();
  assert.equal((await app.requests[0].commit()).status, 200);
  app.navigator.onLine = false;
  app.handleWindowOffline();
  app.requests[0].fail();
  await app.active();
  app.click();
  assert.equal(app.data.value.tasks[0].completed, 70);
  app.navigator.onLine = true;
  await app.loadCloudProgress();
  await settle();
  assert.equal(app.requests[1].baseRevision, 2);
  assert.equal(app.requests[1].manualSteps.length, 1);
  assert.equal(app.data.value.tasks[0].completed, 70);
  app.requests[1].confirm();
  await app.active();
  assert.equal(app.data.value.tasks[0].completed, 70);
  assert.equal(app.recoveryDraftAvailable.value, false);
});

test('a resumed device updates while idle and ignores a read racing a new click', async t => {
  const app = await fixture(t);
  const step = manual.manualStep(app.data.value.tasks[0], planner.todayIso(), 10);
  const other = baseRevision => app.post({ baseRevision, mutationId: crypto.randomUUID(), manualSteps: [step] });
  await other(1);
  await app.refreshIdleDevice();
  assert.equal(app.data.value.tasks[0].completed, 60);
  await other(2);
  const read = app.refreshIdleDevice();
  app.click(-1);
  await read;
  assert.equal(app.data.value.tasks[0].completed, 50);
  app.tick(800);
  await settle();
  app.requests[0].confirm();
  await settle();
  app.requests[1].confirm();
  await app.active();
  assert.equal(app.data.value.tasks[0].completed, 60);
});

test('invalid steps, oversized additions and excessive undo leave the whole batch untouched', async t => {
  const app = await fixture(t);
  const step = manual.manualStep(app.data.value.tasks[0], planner.todayIso(), 10);
  const send = manualSteps => app.post({ baseRevision: 1, mutationId: crypto.randomUUID(), manualSteps });
  assert.equal((await send([{ ...step, delta: 1.5 }])).status, 426);
  assert.equal((await send([step, { ...step, delta: 100 }])).status, 409);
  assert.equal((await send([step, { ...step, delta: -11 }])).status, 409);
  const latest = await (await app.get()).json();
  assert.equal(latest.syncRevision, 1);
  assert.equal(latest.tasks[0].completed, 50);
});

test('pass boundaries and round logs use the same rules on both sides', () => {
  const date = planner.todayIso();
  const task = normalize.normalizeTask({ id: 'rs', name: 'RS', target: 50, completed: 40, repeatCount: 2 }, 'plan');
  const step = manual.manualStep(task, date, 10);
  const next = manual.applyManualSteps({ tasks: [task], dailyLogs: {} }, [step]);
  assert.equal(next.tasks[0].awaitingNextPass, true);
  assert.equal(manual.applyManualSteps(next, [step]), null);
  const round = normalize.normalizeTask({ ...task, completed: 0, roundModeEnabled: true,
    roundTarget: 40, roundCompleted: 15, roundPracticeTotal: 65, roundCycle: 2, roundStage: 3, roundPass: 1 }, 'plan');
  const add = manual.manualStep(round, date, 5);
  const updated = manual.applyManualSteps({ tasks: [round], dailyLogs: {} }, [add]);
  assert.equal(updated.tasks[0].roundCompleted, 20);
  assert.equal(updated.tasks[0].roundPracticeTotal, 70);
  assert.equal(updated.dailyLogs[date][0].roundStage, 3);
  updated.tasks[0].roundStage = 4;
  assert.equal(manual.applyManualSteps(updated, [add]), null);
});

test('midnight cancels the old date batch and reloads without submitting yesterday’s draft', async t => {
  const app = await fixture(t);
  app.click();
  app.clock.today = planner.addDays(app.clock.today, 1);
  app.tick(800);
  await settle();
  assert.equal(app.requests.length, 0);
  assert.ok(app.reviewCount.value > 0);
  assert.equal(app.data.value.tasks[0].completed, 50);
});

test('a settings change following manual clicks preserves order and sends only the remaining change', async t => {
  const app = await fixture(t);
  app.click();
  app.changeSettings();
  await settle();
  assert.equal(app.requests[0].manualSteps.length, 1);
  app.requests[0].confirm();
  await settle();
  assert.deepEqual(Object.keys(app.requests[1].changes).sort(), ['phases', 'settings']);
  app.requests[1].confirm();
  await app.active();
  assert.equal(app.data.value.settings.deadline, '2030-12-31');
  assert.equal(app.data.value.tasks[0].completed, 60);
  assert.equal(app.isDirty.value, false);
});

function setTimer(app, seconds = 60) {
  app.runningTimer.value = {
    type: 'task', taskId: 'rs', name: 'RS', date: app.clock.today,
    firstStartedAt: Date.now() - seconds * 1000, startedAt: Date.now(),
    accumulatedSeconds: seconds, paused: true,
  };
}

test('10 second timer upload never owns the next timer or reverts later edits', async t => {
  const app = await fixture(t);
  setTimer(app);
  await app.saveRunningTimer();
  assert.equal(app.runningTimer.value, null);
  assert.equal(app.data.value.studyTimeEntries.length, 1);
  app.openTimer('task', 'rs', 'RS');
  app.click();
  app.tick(10000);
  await settle();
  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0].timerEntry.durationSeconds, 60);
  app.requests[0].confirm();
  await settle();
  assert.equal(app.runningTimer.value.taskId, 'rs');
  assert.equal(app.data.value.tasks[0].completed, 60);
  app.requests[1].confirm();
  await app.active();
  assert.equal(app.queue.value.length, 0);
});

test('refresh after lost timer response checks the receipt before resuming another session', async t => {
  const app = await fixture(t);
  setTimer(app, 90);
  await app.saveRunningTimer();
  await settle();
  assert.equal((await app.requests[0].commit()).status, 200);
  setTimer(app, 30);
  await app.saveRunningTimer();
  app.requests[0].fail();
  await settle();
  const page = await app.openPage();
  await settle();
  assert.equal(page.queue.value.length, 1);
  assert.equal(page.requests[1].timerEntry.durationSeconds, 30);
  page.requests[1].confirm();
  await page.active();
  assert.deepEqual(Array.from(page.data.value.studyTimeEntries, entry => entry.durationSeconds).sort(), [30, 90]);
  assert.equal(page.queue.value.length, 0);
});

test('100 rapid clicks survive refresh and overlapping tab batches count once', async t => {
  const app = await fixture(t);
  for (let i = 0; i < 100; i++) app.click(1, 1);
  const tab = await app.openPage();
  await settle();
  assert.equal(tab.data.value.tasks[0].completed, 150);
  assert.equal(app.requests[0].stepIds.length, 100);
  const { stepIds, manualSteps } = app.requests[0];
  const partial = await app.post({ baseRevision: 1, mutationId: stepIds[0], stepIds: stepIds.slice(0, 3), manualSteps: manualSteps.slice(0, 3) });
  assert.equal(partial.status, 200);
  app.requests[0].confirm();
  await settle();
  assert.equal(app.requests[1].stepIds.length, 97);
  app.requests[1].confirm();
  await tab.active();
  app.tick(800);
  await settle();
  app.requests[2].confirm();
  await app.active();
  const latest = await (await app.get()).json();
  assert.equal(latest.tasks[0].completed, 150);
  assert.equal(latest.dailyLogs[app.clock.today].length, 100);
});

test('focus time and progress commit atomically and are deduplicated', async t => {
  const app = await fixture(t);
  app.runningPomodoro.value = { taskId: 'rs', name: 'RS', stage: 'focus', date: app.clock.today,
    durationSeconds: 1500, accumulatedSeconds: 600, firstStartedAt: Date.now() - 600000, paused: true };
  app.pomodoroProgressInput.value = '55';
  app.savePomodoro();
  await settle();
  assert.equal(app.requests[0].focusStep.delta, 5);
  assert.equal((await app.requests[0].commit()).status, 200);
  app.requests[0].confirm();
  await app.active();
  assert.equal(app.data.value.studyTimeEntries.length, 1);
  assert.equal(app.data.value.tasks[0].completed, 55);
});

test('new DI preview and RTS import appear before the first response and persist in order', async t => {
  const app = await fixture(t);
  const answer = { id: crypto.randomUUID(), title: 'Chart', answer: 'Description', examType: 'DI',
    createdAt: new Date().toISOString(), platformRefs: [{ platform: '多墨', questionNumber: '123' }] };
  const image = 'data:image/jpeg;base64,/9j/AAAA';
  assert.equal(await app.saveDiAnswerToCloud(answer, undefined, image, assert.fail), true);
  assert.equal(await app.saveRtsImportToCloud([{ ...answer, id: crypto.randomUUID() }], assert.fail), true);
  assert.equal(app.data.value.answerEntries.length, 2);
  await settle();
  assert.equal(app.pendingImages.value[app.requests[0].mutationId], image);
  app.requests[0].confirm();
  await settle();
  app.requests[1].confirm();
  await app.active();
  assert.equal(app.data.value.answerEntries.length, 2);
  assert.equal(app.queue.value.length, 0);
});

test('same-field conflict is kept for review through reload, with no stale upload', async t => {
  const app = await fixture(t);
  const settings = { ...app.data.value.settings, deadline: '2031-01-01' };
  await app.post({ baseRevision: 1, mutationId: crypto.randomUUID(), changes: { settings } });
  app.changeSettings();
  await settle();
  app.requests[0].confirm();
  await app.active();
  assert.equal(app.reviewCount.value, 1);
  const other = await app.openPage();
  assert.equal(other.data.value.settings.deadline, settings.deadline);
  assert.equal(other.reviewCount.value, 1);
  assert.equal(app.requests.length, 1);
});

test('staging failure keeps the timer available and never displays success', async t => {
  const app = await fixture(t);
  setTimer(app);
  const set = app.storage.set.bind(app.storage);
  app.storage.set = (key, value) => {
    if (key.startsWith('pte-outbox')) throw new Error('quota');
    return set(key, value);
  };
  await app.saveRunningTimer();
  assert.ok(app.runningTimer.value.pendingEntry);
  assert.equal(app.alerts.length, 1);
  assert.equal(app.data.value.studyTimeEntries.length, 0);
  assert.equal(app.requests.length, 0);
});

test('another device changing the same DI answer preserves both versions for review', async t => {
  const app = await fixture(t);
  const entry = { id: crypto.randomUUID(), title: 'Chart', answer: 'Initial', examType: 'DI',
    createdAt: new Date().toISOString(), platformRefs: [{ platform: '多墨', questionNumber: '123' }] };
  await app.saveDiAnswerToCloud(entry, undefined, undefined, assert.fail);
  await settle();
  app.requests[0].confirm();
  await app.active();
  const original = app.data.value.answerEntries[0];
  await app.post({ mutationId: crypto.randomUUID(), baseRevision: 2, diAnswer: { ...entry, answer: 'Other device', edit: true } });
  await app.saveDiAnswerToCloud({ ...original, answer: 'Local edit' }, original, undefined, assert.fail);
  await settle();
  app.requests[1].confirm();
  await app.active();
  assert.equal(app.data.value.answerEntries[0].answer, 'Other device');
  assert.equal(app.queue.value[0].op.entry.answer, 'Local edit');
  assert.equal(app.reviewCount.value, 1);
});

test('a note on another date survives reloading a staged edit', async t => {
  const app = await fixture(t);
  const note = date => ({ id: crypto.randomUUID(), date, time: '12:00', examType: 'RS', content: 'Review', createdAt: new Date().toISOString() });
  const today = app.clock.today, yesterday = planner.addDays(today, -1);
  app.saveLocal({ ...app.data.value, dailyNotes: { [today]: [note(today)] } });
  await settle();
  await app.post({ mutationId: crypto.randomUUID(), baseRevision: 1, changes: { dailyNotes: { [yesterday]: [note(yesterday)] } } });
  const page = await app.openPage();
  await settle();
  assert.equal(page.requests[1].baseRevision, 2);
  page.requests[1].confirm();
  await page.active();
  assert.equal(Object.keys(page.data.value.dailyNotes).length, 2);
  assert.equal(page.queue.value.length, 0);
});

test('automatic retries back off without changing a pending timer ID', async t => {
  const app = await fixture(t);
  setTimer(app);
  await app.saveRunningTimer();
  await settle();
  for (const delay of [1000, 3000, 10000, 30000, 30000]) {
    const count = app.requests.length;
    app.requests.at(-1).fail();
    await settle();
    app.tick(delay - 1);
    await settle();
    assert.equal(app.requests.length, count);
    app.tick(1);
    await settle();
    assert.equal(app.requests.length, count + 1);
    assert.equal(app.requests.at(-1).mutationId, app.requests[0].mutationId);
  }
  app.requests.at(-1).confirm();
  await app.active();
  assert.equal(app.queue.value.length, 0);
});

test('failed cloud reads block new edits and uploads until a fresh baseline succeeds', async t => {
  const app = await fixture(t);
  app.click();
  app.clock.failRead = true;
  await app.loadCloudProgress();
  app.click();
  app.tick(1000);
  await settle();
  assert.equal(app.hasCheckedCloudBaseline.value, false);
  assert.equal(app.requests.length, 0);
  assert.equal(app.queue.value.length, 1);
  app.clock.failRead = false;
  app.tick(3000);
  await settle();
  assert.equal(app.requests.length, 1);
  app.requests[0].confirm();
  await app.active();
  assert.equal(app.data.value.tasks[0].completed, 60);
});

test('a timer that was queued before a task reset is not attached to the restarted task', async t => {
  const app = await fixture(t);
  setTimer(app);
  await app.saveRunningTimer();
  await settle();
  await app.post({ mutationId: crypto.randomUUID(), baseRevision: 1, changes: {
    tasks: [{ ...app.data.value.tasks[0], completed: 0, progressCycle: 1 }],
  } });
  app.requests[0].confirm();
  await app.active();
  assert.equal(app.data.value.studyTimeEntries.length, 0);
  assert.equal(app.reviewCount.value, 1);
  assert.equal(app.requests.length, 1);
});
