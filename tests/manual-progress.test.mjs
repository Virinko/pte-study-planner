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
  const api = vm.runInNewContext(code + `
    ({ loadCloudProgress, refreshIdleDevice, tryImmediateCloudSave, handleWindowOffline, navigator, data, isDirty, recoveryDraftAvailable,
       active: () => activeCloudSave,
       changeSettings() { saveLocal({ ...data.value, settings: { ...data.value.settings, deadline: '2030-12-31' } }); },
       click(direction = 1) {
         setManualAmountValue('rs', 10);
         applyManualAmount(data.value.tasks[0], direction);
       } })
  `, {
    exports: {}, crypto, AbortSignal, TextEncoder, window: { setTimeout, clearTimeout }, navigator: { onLine: true },
    require(name) {
      if (name === 'vue') return { ...vue, onMounted() {}, onBeforeUnmount() {}, watch() {} };
      if (name === './manualProgress') return manual;
      if (name === './planner') return { ...planner, todayIso: () => clock.today };
      if (name === './normalize') return normalize;
      return {};
    },
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    async fetch(url, options) {
      if (!options.body) return get(url);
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
  return { ...api, requests, clock, get, post, tick: ms => t.mock.timers.tick(ms) };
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
    app.click();
    app.click();
    app.click(-1);
    app.tick(delay);
    assert.equal(app.requests.length, 1);
    app.requests[0].confirm();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.data.value.tasks[0].completed, 70);
    if (delay < 800) {
      assert.equal(app.requests.length, 1);
      app.tick(800 - delay);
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

const settle = () => new Promise(resolve => setImmediate(resolve));

test('two devices starting at 50 merge +30 and +10 after reading the new revision', async t => {
  const app = await fixture(t);
  app.click();
  app.click();
  app.click();
  app.tryImmediateCloudSave();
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
  assert.equal((await app.requests[0].commit()).status, 200);
  app.requests[0].fail();
  await settle();
  app.tick(400);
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
  app.click();
  await app.post({ mutationId: crypto.randomUUID(), baseRevision: 1, changes: {
    tasks: [{ ...app.data.value.tasks[0], completed: 0, progressCycle: 1 }],
  } });
  app.requests[0].confirm();
  await settle();
  app.tick(1000);
  assert.equal(app.requests.length, 1);
  assert.equal(app.data.value.tasks[0].completed, 0);
  assert.equal(app.recoveryDraftAvailable.value, true);
});

test('going offline cancels delayed upload and preserves the draft', async t => {
  const app = await fixture(t);
  app.click();
  app.handleWindowOffline();
  app.tick(1000);
  assert.equal(app.requests.length, 0);
  assert.equal(app.recoveryDraftAvailable.value, true);
});

test('reconnection checks the first receipt and only submits clicks that are still missing', async t => {
  const app = await fixture(t);
  app.click();
  app.tick(800);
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
  assert.equal(app.recoveryDraftAvailable.value, true);
  assert.equal(app.data.value.tasks[0].completed, 50);
});

test('a settings change following manual clicks preserves order and sends only the remaining change', async t => {
  const app = await fixture(t);
  app.click();
  app.changeSettings();
  assert.equal(app.requests[0].manualSteps.length, 1);
  app.requests[0].confirm();
  await settle();
  assert.deepEqual(Object.keys(app.requests[1].changes), ['settings', 'phases']);
  app.requests[1].confirm();
  await app.active();
  assert.equal(app.data.value.settings.deadline, '2030-12-31');
  assert.equal(app.data.value.tasks[0].completed, 60);
  assert.equal(app.isDirty.value, false);
});
