import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { TestD1 } from './test-d1.mjs';
import test from 'node:test';
import { onRequestGet, onRequestPost } from '../functions/api/progress.js';

const password = 'test-password';
const raw = JSON.stringify({ version: 7, tasks: [{ id: 'one', done: 1 }], dailyLogs: [], updatedAt: '2026-11-23T10:00:00.000Z' });
const hash = createHash('sha256').update(raw).digest('hex');

function request(method, body) {
  return new Request('https://test.example/api/progress', {
    method,
    headers: { 'x-app-password': password, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

test('verified migration, version check, retry, and old client rejection', async () => {
  const env = {
    APP_PASSWORD: password,
    MIGRATION_SHA256: hash,
    PROGRESS_DB: new TestD1(),
    PROGRESS_KV: { get: async () => raw },
  };
  const first = await onRequestGet({ request: request('GET'), env });
  assert.equal(first.status, 200);
  const source = await first.json();
  assert.equal(source.syncRevision, 1);
  assert.deepEqual(source.tasks, [{ id: 'one', done: 1 }]);

  const old = await onRequestPost({ request: request('POST', source), env });
  assert.equal(old.status, 426);

  const mutationId = '11111111-1111-4111-8111-111111111111';
  const change = { mutationId, baseRevision: 1, changes: { tasks: [{ id: 'one', done: 2 }] } };
  const saved = await onRequestPost({ request: request('POST', change), env });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).revision, 2);

  const duplicate = await onRequestPost({ request: request('POST', change), env });
  assert.equal(duplicate.status, 200);
  assert.equal((await duplicate.json()).revision, 2);

  const stale = await onRequestPost({ request: request('POST', {
    mutationId: '22222222-2222-4222-8222-222222222222',
    baseRevision: 1,
    changes: { tasks: [{ id: 'one', done: 0 }] },
  }), env });
  assert.equal(stale.status, 409);
  const latest = await (await onRequestGet({ request: request('GET'), env })).json();
  assert.deepEqual(latest.tasks, [{ id: 'one', done: 2 }]);
  assert.equal(latest.syncRevision, 2);
});

test('mismatched backup hash keeps D1 empty and read only', async () => {
  const env = {
    APP_PASSWORD: password,
    MIGRATION_SHA256: '0'.repeat(64),
    PROGRESS_DB: new TestD1(),
    PROGRESS_KV: { get: async () => raw },
  };
  const response = await onRequestGet({ request: request('GET'), env });
  assert.equal(response.status, 503);
  assert.equal(env.PROGRESS_DB.db.prepare('SELECT COUNT(*) AS count FROM progress_parts').get().count, 0);
});

test('RTS batch append checks the cloud revision and keeps existing answers on duplicates and retries', async () => {
  const oldRts = { id: 'legacy-rts', examType: 'RTS', title: 'Existing answer', platform: '多墨', questionNumber: '#123', sortOrder: -4 };
  const otherType = { ...oldRts, id: 'old-di', examType: 'DI', questionNumber: '001' };
  const backup = JSON.stringify({ ...JSON.parse(raw), answerEntries: [oldRts, otherType] });
  const env = {
    APP_PASSWORD: password,
    MIGRATION_SHA256: createHash('sha256').update(backup).digest('hex'),
    PROGRESS_DB: new TestD1(),
    PROGRESS_KV: { get: async () => backup },
  };
  await onRequestGet({ request: request('GET'), env });
  const post = (body) => onRequestPost({ request: request('POST', body), env });
  const first = { id: crypto.randomUUID(), title: 'First answer', answer: 'First line.\n\nSecond line.', platformRefs: [{ platform: '多墨', questionNumber: '001' }] };
  const second = { id: crypto.randomUUID(), title: 'Second answer', answer: 'Thanks.', platformRefs: [{ platform: '猩际', questionNumber: '001' }] };
  const batch = { mutationId: crypto.randomUUID(), baseRevision: 1, rtsAnswers: [first, second] };

  for (const rtsAnswers of [[first, { ...second, platformRefs: first.platformRefs }], [{ ...first, platformRefs: [{ platform: '多墨', questionNumber: '123' }] }]]) {
    assert.equal((await post({ ...batch, rtsAnswers })).status, 409);
  }
  assert.equal((await post({ ...batch, changes: { tasks: [] } })).status, 426);
  const saved = await post(batch);
  assert.equal(saved.status, 200);
  const { revision, progress } = await saved.json();
  assert.equal(revision, 2);
  assert.deepEqual(progress.answerEntries.map((entry) => entry.id), [first.id, second.id, oldRts.id, otherType.id]);
  assert.deepEqual(progress.answerEntries.slice(0, 2).map((entry) => entry.sortOrder), [-6, -5]);
  assert.equal(progress.answerEntries[0].answer, first.answer);
  assert.deepEqual(progress.tasks, [{ id: 'one', done: 1 }]);

  assert.equal((await post({ ...batch, mutationId: crypto.randomUUID() })).status, 409);
  const retried = await post(batch);
  assert.equal(retried.status, 200);
  assert.deepEqual((await retried.json()).progress, progress);
});

test('DI images use the answer revision, survive text edits, and are removed with their answer', async () => {
  const env = {
    APP_PASSWORD: password, MIGRATION_SHA256: hash,
    PROGRESS_DB: new TestD1(), PROGRESS_KV: { get: async () => raw },
  };
  const get = () => onRequestGet({ request: request('GET'), env });
  const post = (body) => onRequestPost({ request: request('POST', body), env });
  const getImage = (version, authorized = true) => onRequestGet({
    request: new Request(`https://test.example/api/progress?diImage=${version}`, {
      headers: authorized ? { 'x-app-password': password } : {},
    }), env,
  });
  const answer = {
    id: crypto.randomUUID(), edit: false, title: 'City traffic', answer: 'This chart shows city traffic.',
    platformRefs: [{ platform: '多墨', questionNumber: '17' }], image: '/9j/2Q==',
  };
  const add = { mutationId: crypto.randomUUID(), baseRevision: 1, diAnswer: answer };
  await get();
  assert.equal((await post({ ...add, diAnswer: { ...answer, image: 'data:image/svg+xml;base64,abc' } })).status, 426);
  const [first, retry] = await Promise.all([post(add), post(add)]);
  assert.equal(first.status, 200);
  assert.equal(retry.status, 200);
  const source = await (await get()).json();
  assert.equal(source.syncRevision, 2);
  assert.equal(source.answerEntries.length, 1);
  assert.equal(source.answerEntries[0].imageVersion, add.mutationId);
  assert.equal(source.answerEntries[0].image, undefined);
  assert.equal((await getImage(add.mutationId, false)).status, 401);
  const loaded = await getImage(add.mutationId);
  assert.equal(loaded.headers.get('Content-Type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await loaded.arrayBuffer()), Buffer.from(answer.image, 'base64'));

  const replace = { mutationId: crypto.randomUUID(), baseRevision: 2, diAnswer: { ...answer, edit: true, image: '/9j/AAD/2Q==' } };
  assert.equal((await post({ ...replace, baseRevision: 1 })).status, 409);
  assert.equal((await getImage(replace.mutationId)).status, 404);
  assert.equal((await getImage(add.mutationId)).status, 200);
  assert.equal((await post(replace)).status, 200);
  assert.equal((await getImage(add.mutationId)).status, 404);

  const { imageVersion, ...olderClientEntry } = source.answerEntries[0];
  const edit = {
    mutationId: crypto.randomUUID(), baseRevision: 3,
    changes: { answerEntries: [{ ...olderClientEntry, title: 'New title' }] },
  };
  const edited = await (await post(edit)).json();
  assert.equal(edited.progress.answerEntries[0].title, 'New title');
  assert.equal(edited.progress.answerEntries[0].imageVersion, replace.mutationId);

  const remove = { mutationId: crypto.randomUUID(), baseRevision: 4, diAnswer: { ...answer, edit: true, image: null } };
  const removed = await (await post(remove)).json();
  assert.equal(removed.progress.answerEntries[0].imageVersion, undefined);
  assert.equal((await getImage(replace.mutationId)).status, 404);

  const reattach = { ...replace, mutationId: crypto.randomUUID(), baseRevision: 5 };
  assert.equal((await post(reattach)).status, 200);
  const deleted = await (await post({ mutationId: crypto.randomUUID(), baseRevision: 6, changes: { answerEntries: [] } })).json();
  assert.deepEqual(deleted.progress.answerEntries, []);
  assert.equal((await getImage(reattach.mutationId)).status, 404);
});

test('timer append preserves cloud data, checks revisions and deduplicates retries', async () => {
  const env = {
    APP_PASSWORD: password, MIGRATION_SHA256: hash,
    PROGRESS_DB: new TestD1(), PROGRESS_KV: { get: async () => raw },
  };
  await onRequestGet({ request: request('GET'), env });
  const makeEntry = (id, timeType = 'main') => ({
    id, date: '2026-11-26', taskId: 'one', reviewPlanId: timeType === 'review' ? 'review-one' : '',
    taskName: 'RS 练习', examType: 'RS', durationSeconds: 73, timeType, source: 'timer', note: '计时',
    startAt: '2026-11-26T01:00:00.000Z', endAt: '2026-11-26T01:01:13.000Z', createdAt: '2026-11-26T01:01:13.000Z',
  });
  const entry = makeEntry('33333333-3333-4333-8333-333333333333');
  const append = { mutationId: entry.id, baseRevision: 1, timerEntry: entry };
  const saved = await onRequestPost({ request: request('POST', append), env });
  assert.equal(saved.status, 200);
  const state = await saved.json();
  assert.equal(state.revision, 2);
  assert.deepEqual(state.progress.studyTimeEntries, [entry]);
  assert.equal(state.progress.timeLogs[entry.date][0].durationSeconds, 73);
  assert.deepEqual(state.progress.tasks, [{ id: 'one', done: 1 }]);

  const review = makeEntry('44444444-4444-4444-8444-444444444444', 'review');
  const stale = await onRequestPost({ request: request('POST', { mutationId: review.id, baseRevision: 1, timerEntry: review }), env });
  assert.equal(stale.status, 409);
  const retried = await onRequestPost({ request: request('POST', { mutationId: review.id, baseRevision: 2, timerEntry: review }), env });
  assert.equal(retried.status, 200);
  const duplicate = await onRequestPost({ request: request('POST', append), env });
  assert.equal(duplicate.status, 200);
  const latest = await duplicate.json();
  assert.equal(latest.revision, 3);
  assert.deepEqual(latest.progress.studyTimeEntries, [entry, review]);
  assert.deepEqual(latest.progress.timeLogs[entry.date].map((item) => item.type), ['task', 'review']);

  const badEntry = { ...makeEntry('55555555-5555-4555-8555-555555555555'), durationSeconds: -1 };
  for (const payload of [
    { mutationId: badEntry.id, baseRevision: 3, timerEntry: badEntry },
    { mutationId: badEntry.id, baseRevision: 3, timerEntry: { ...badEntry, durationSeconds: 73 }, changes: { tasks: [] } },
  ]) {
    assert.equal((await onRequestPost({ request: request('POST', payload), env })).status, 426);
  }
  assert.equal((await (await onRequestGet({ request: request('GET'), env })).json()).syncRevision, 3);
});

test('mock timer appends separate sessions while preserving the schedule and legacy time logs', async () => {
  const date = '2026-11-26';
  const mock = { id: 'mock-one', date, name: '全真模考', completed: false };
  const phases = [{ id: 'phase-one', mockExams: [mock] }];
  const legacyLog = {
    id: 'legacy-one', type: 'task', name: 'RS 练习', durationSeconds: 120, createdAt: '2026-11-26T01:00:00.000Z',
  };
  const backup = JSON.stringify({ ...JSON.parse(raw), phases, timeLogs: { [date]: [legacyLog] } });
  const env = {
    APP_PASSWORD: password,
    MIGRATION_SHA256: createHash('sha256').update(backup).digest('hex'),
    PROGRESS_DB: new TestD1(),
    PROGRESS_KV: { get: async () => backup },
  };
  await onRequestGet({ request: request('GET'), env });

  const first = {
    id: '66666666-6666-4666-8666-666666666666',
    date, mockExamId: mock.id, taskName: mock.name, examType: '模考', timeType: 'mock',
    durationSeconds: 300, source: 'timer', note: '模考计时',
    startAt: '2026-11-26T16:00:00.000Z', endAt: '2026-11-26T16:05:00.000Z', createdAt: '2026-11-26T16:05:00.000Z',
  };
  const second = { ...first, id: '77777777-7777-4777-8777-777777777777', durationSeconds: 180 };
  const append = (entry, baseRevision) => onRequestPost({
    request: request('POST', { mutationId: entry.id, baseRevision, timerEntry: entry }), env,
  });
  assert.equal((await append({ ...first, mockExamId: '' }, 1)).status, 426);
  assert.equal((await append(first, 1)).status, 200);
  assert.equal((await append(second, 1)).status, 409);
  assert.equal((await append(second, 2)).status, 200);
  const retried = await append(second, 2);
  assert.equal(retried.status, 200);
  const { revision, progress } = await retried.json();
  assert.equal(revision, 3);
  assert.deepEqual(progress.phases, phases);
  assert.equal(progress.studyTimeEntries[0].timeType, 'main');
  assert.deepEqual(progress.studyTimeEntries.slice(1), [first, second]);
  assert.deepEqual(progress.timeLogs[date].map((log) => log.type), ['task', 'mock', 'mock']);
  assert.deepEqual(progress.timeLogs[date].slice(1).map((log) => log.mockExamId), [mock.id, mock.id]);
});


test('syncAnswers upserts with images, preserves unrelated types, enforces revisions, and deduplicates retries', async () => {
  const existingWe = {
    id: 'we-keep', examType: 'WE', title: 'Keep WE Essay', question: 'Essay prompt',
    answer: 'WE body.', platformRefs: [{ platform: '多墨', questionNumber: '9001' }], sortOrder: 1,
    createdAt: '2026-11-20T00:00:00.000Z',
  };
  const existingRl = {
    id: 'rl-existing', examType: 'RL', title: 'Old RL Title',
    answer: 'Old RL answer.', platformRefs: [{ platform: '萤火虫', questionNumber: '041001' }], sortOrder: 1,
    createdAt: '2026-11-21T00:00:00.000Z',
  };
  const backup = JSON.stringify({ ...JSON.parse(raw), answerEntries: [existingWe, existingRl] });
  const env = {
    APP_PASSWORD: password,
    MIGRATION_SHA256: createHash('sha256').update(backup).digest('hex'),
    PROGRESS_DB: new TestD1(),
    PROGRESS_KV: { get: async () => backup },
  };
  const get = () => onRequestGet({ request: request('GET'), env });
  const post = (body) => onRequestPost({ request: request('POST', body), env });
  const getImage = (version) => onRequestGet({
    request: new Request(`https://test.example/api/progress?diImage=${version}`, {
      headers: { 'x-app-password': password },
    }), env,
  });

  await get();

  // Reject invalid syncAnswers payloads (400 with specific error)
  const emptyEntries = await post({
    mutationId: crypto.randomUUID(), baseRevision: 1,
    syncAnswers: { examType: 'RL', entries: [] },
  });
  assert.equal(emptyEntries.status, 400);
  assert.ok((await emptyEntries.json()).error);
  const dupEntries = await post({
    mutationId: crypto.randomUUID(), baseRevision: 1,
    syncAnswers: {
      examType: 'RL',
      entries: [
        { title: 'A', answer: 'A', platformRefs: [{ platform: '萤火虫', questionNumber: '041001' }] },
        { title: 'B', answer: 'B', platformRefs: [{ platform: '萤火虫', questionNumber: '#041001' }] },
      ],
    },
  });
  assert.equal(dupEntries.status, 400);
  assert.ok((await dupEntries.json()).error);

  // Incremental upsert: updates existing RL (#041001) + adds new RL (#041011) with image & logicZh
  const batch1 = {
    mutationId: crypto.randomUUID(),
    baseRevision: 1,
    syncAnswers: {
      examType: 'RL',
      entries: [
        {
          title: 'Australian Export / 澳大利亚出口',
          platformRefs: [{ platform: '萤火虫', questionNumber: '#041001' }],
          answer: 'Sentence 1.\nSentence 2.',
          phrases: [{ en: 'Australians', zh: '澳大利亚人' }],
          metaTags: ['近似音频'],
          image: '/9j/2Q==',
        },
        {
          title: 'Monkey and Typewriter / 猴子打字',
          platformRefs: [{ platform: '萤火虫', questionNumber: '041011' }],
          answer: 'This lecture provides information about **chance**.',
          phrases: [{ en: 'the monkey', zh: '猴子' }],
          logicZh: ['第一步逻辑', '第二步逻辑'],
          metaTags: ['原音频'],
          notes: ['原词组无误'],
          image: '/9j/AAD/2Q==',
        },
      ],
    },
  };
  const saved1 = await post(batch1);
  assert.equal(saved1.status, 200);
  const res1 = await saved1.json();
  assert.equal(res1.revision, 2);
  // Idempotent retry with same mutationId returns identical revision without duplication
  const retry1 = await post(batch1);
  assert.equal(retry1.status, 200);
  assert.equal((await retry1.json()).revision, 2);

  // Stale baseRevision fails with 409
  assert.equal((await post({ ...batch1, mutationId: crypto.randomUUID(), baseRevision: 1 })).status, 409);

  const rl1 = res1.progress.answerEntries.find((entry) => entry.id === 'rl-existing');
  const rl2 = res1.progress.answerEntries.find((entry) => entry.title.includes('Monkey'));
  const we = res1.progress.answerEntries.find((entry) => entry.id === 'we-keep');
  assert.ok(rl1 && rl2 && we);
  assert.equal(rl1.createdAt, existingRl.createdAt);
  assert.equal(rl1.title, 'Australian Export / 澳大利亚出口');
  assert.deepEqual(rl1.phrases, [{ en: 'Australians', zh: '澳大利亚人' }]);
  assert.ok(rl1.imageVersion);
  assert.ok(rl2.imageVersion);
  assert.notEqual(rl1.imageVersion, rl2.imageVersion);
  assert.deepEqual(rl2.logicZh, ['第一步逻辑', '第二步逻辑']);
  assert.equal((await getImage(rl1.imageVersion)).status, 200);
  assert.equal((await getImage(rl2.imageVersion)).status, 200);
  assert.equal(we.answer, 'WE body.');
  assert.deepEqual(res1.progress.tasks, [{ id: 'one', done: 1 }]);

  // Text-only update preserves existing RL image
  const updateTextOnly = await post({
    mutationId: crypto.randomUUID(),
    baseRevision: 2,
    syncAnswers: {
      examType: 'RL',
      entries: [{
        title: 'Australian Export / 澳大利亚出口',
        platformRefs: [{ platform: '萤火虫', questionNumber: '041001' }],
        answer: 'Updated sentence.',
        phrases: [{ en: 'Australians', zh: '澳大利亚人' }],
      }],
    },
  });
  assert.equal(updateTextOnly.status, 200);
  const res2 = await updateTextOnly.json();
  const rl1After = res2.progress.answerEntries.find((entry) => entry.id === 'rl-existing');
  assert.equal(rl1After.answer, 'Updated sentence.');
  assert.equal(rl1After.imageVersion, rl1.imageVersion);
  assert.equal((await getImage(rl1.imageVersion)).status, 200);

  // replaceExamType: true replaces ONLY RL and cleans up old RL images while keeping WE untouched
  const replaceRl = await post({
    mutationId: crypto.randomUUID(),
    baseRevision: 3,
    syncAnswers: {
      examType: 'RL',
      replaceExamType: true,
      entries: [{
        title: 'Fresh RL',
        platformRefs: [{ platform: '萤火虫', questionNumber: '041099' }],
        answer: 'Fresh RL answer.',
        metaTags: ['求助 / 借物'],
        speakerTarget: 'Colleague（同事）',
      }],
    },
  });
  assert.equal(replaceRl.status, 200);
  const res3 = await replaceRl.json();
  assert.deepEqual(res3.progress.answerEntries.filter((e) => e.examType === 'RL').map((e) => e.title), ['Fresh RL']);
  assert.equal(res3.progress.answerEntries.find((e) => e.examType === 'RL')?.speakerTarget, 'Colleague（同事）');
  assert.equal(res3.progress.answerEntries.find((e) => e.id === 'we-keep')?.answer, 'WE body.');
  assert.equal((await getImage(rl1.imageVersion)).status, 404);
  assert.equal((await getImage(rl2.imageVersion)).status, 404);
});

test('FIB-R and FIB-RW extension sync contract: baseline array, 400 validation, 409 syncRevision, idempotency, and field preservation', async () => {
  const env = {
    APP_PASSWORD: password,
    MIGRATION_SHA256: hash,
    PROGRESS_DB: new TestD1(),
    PROGRESS_KV: { get: async () => raw },
  };
  const get = () => onRequestGet({ request: request('GET'), env });
  const post = (body) => onRequestPost({ request: request('POST', body), env });

  // GET baseline always returns integer syncRevision and answerEntries array
  const baselineRes = await get();
  assert.equal(baselineRes.status, 200);
  const baseline = await baselineRes.json();
  assert.equal(baseline.syncRevision, 1);
  assert.deepEqual(baseline.answerEntries, []);

  // Validation errors return 400 with readable error message
  const tooManyEntries = Array.from({ length: 31 }, (_, i) => ({
    title: `Title ${i + 1}`,
    answer: `Note ${i + 1}`,
    platformRefs: [{ platform: '多墨', questionNumber: String(1000 + i) }],
  }));
  const invalidPayloads = [
    { mutationId: 'not-a-uuid', baseRevision: 1, syncAnswers: { examType: 'FIB-RW', replaceExamType: false, entries: [tooManyEntries[0]] } },
    { mutationId: crypto.randomUUID(), baseRevision: 0, syncAnswers: { examType: 'FIB-RW', replaceExamType: false, entries: [tooManyEntries[0]] } },
    { mutationId: crypto.randomUUID(), baseRevision: 1, syncAnswers: { examType: 'FIB-RW', replaceExamType: true, entries: [tooManyEntries[0]] } },
    { mutationId: crypto.randomUUID(), baseRevision: 1, syncAnswers: { examType: 'FIB-R', replaceExamType: true, entries: [tooManyEntries[0]] } },
    { mutationId: crypto.randomUUID(), baseRevision: 1, syncAnswers: { examType: 'FIB-RW', replaceExamType: false, entries: [] } },
    { mutationId: crypto.randomUUID(), baseRevision: 1, syncAnswers: { examType: 'FIB-RW', replaceExamType: false, entries: tooManyEntries } },
    { mutationId: crypto.randomUUID(), baseRevision: 1, syncAnswers: { examType: 'FIB-RW', replaceExamType: false, entries: [{ title: '   ', answer: 'note', platformRefs: [{ platform: '多墨', questionNumber: '4182' }] }] } },
    { mutationId: crypto.randomUUID(), baseRevision: 1, syncAnswers: { examType: 'FIB-RW', replaceExamType: false, entries: [{ title: 'T', answer: '  ', platformRefs: [{ platform: '多墨', questionNumber: '4182' }] }] } },
    { mutationId: crypto.randomUUID(), baseRevision: 1, syncAnswers: { examType: 'FIB-RW', replaceExamType: false, entries: [{ title: 'T', answer: 'note', platformRefs: [{ platform: '未知平台', questionNumber: '4182' }] }] } },
    {
      mutationId: crypto.randomUUID(),
      baseRevision: 1,
      syncAnswers: {
        examType: 'FIB-RW',
        replaceExamType: false,
        entries: [
          { title: 'A', answer: 'note 1', platformRefs: [{ platform: '多墨', questionNumber: '4182' }] },
          { title: 'B', answer: 'note 2', platformRefs: [{ platform: '多墨', questionNumber: '#4182' }] },
        ],
      },
    },
  ];
  for (const payload of invalidPayloads) {
    const res = await post(payload);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(typeof body.error, 'string');
    assert.ok(body.error.length > 0);
  }

  // First import batch (FIB-RW) returns top-level syncRevision and answerEntries
  const batch1Id = crypto.randomUUID();
  const batch1 = {
    mutationId: batch1Id,
    baseRevision: 1,
    syncAnswers: {
      examType: 'FIB-RW',
      replaceExamType: false,
      entries: [
        {
          title: 'Urban Heat Islands',
          platformRefs: [
            { platform: '多墨', questionNumber: '4182' },
            { platform: '萤火虫', questionNumber: '908' },
          ],
          question: 'Researchers largely [attribute] this warming trend to concrete.',
          answer: '第1空：attribute A to B 固定搭配',
          metaTags: ['固定搭配'],
          phrases: [{ en: 'attribute A to B', zh: '把A归因于B' }],
          notes: ['二刷重点'],
        },
      ],
    },
  };
  const saved1Res = await post(batch1);
  assert.equal(saved1Res.status, 200);
  const saved1 = await saved1Res.json();
  assert.equal(saved1.syncRevision, 2);
  assert.equal(saved1.revision, 2);
  assert.equal(saved1.answerEntries.length, 1);
  const createdEntry = saved1.answerEntries[0];
  assert.ok(createdEntry.id);
  assert.ok(createdEntry.createdAt);
  assert.equal(createdEntry.examType, 'FIB-RW');

  // Idempotent retry returns 200 with top-level syncRevision and answerEntries
  const retryRes = await post(batch1);
  assert.equal(retryRes.status, 200);
  const retried = await retryRes.json();
  assert.equal(retried.syncRevision, 2);
  assert.equal(retried.answerEntries.length, 1);

  // Stale baseRevision returns 409 with syncRevision
  const conflictRes = await post({
    mutationId: crypto.randomUUID(),
    baseRevision: 1,
    syncAnswers: {
      examType: 'FIB-RW',
      replaceExamType: false,
      entries: [{ title: 'Stale', answer: 'stale', platformRefs: [{ platform: '多墨', questionNumber: '9999' }] }],
    },
  });
  assert.equal(conflictRes.status, 409);
  const conflictBody = await conflictRes.json();
  assert.equal(conflictBody.syncRevision, 2);
  assert.equal(conflictBody.revision, 2);
  assert.ok(conflictBody.error);

  // Upsert on existing FIB-RW preserves id, createdAt, metaTags, phrases, notes, other platformRefs, and existing question when omitted
  const upsertRes = await post({
    mutationId: crypto.randomUUID(),
    baseRevision: 2,
    syncAnswers: {
      examType: 'FIB-RW',
      replaceExamType: false,
      entries: [
        {
          title: 'Urban Heat Islands',
          platformRefs: [{ platform: '多墨', questionNumber: '#4182' }],
          answer: '第1空：attribute A to B 固定搭配\n---\n第2空：adopt vs adapt 词义辨析',
        },
      ],
    },
  });
  assert.equal(upsertRes.status, 200);
  const upserted = await upsertRes.json();
  assert.equal(upserted.syncRevision, 3);
  assert.equal(upserted.answerEntries.length, 1);
  const merged = upserted.answerEntries[0];
  assert.equal(merged.id, createdEntry.id);
  assert.equal(merged.createdAt, createdEntry.createdAt);
  assert.equal(merged.question, 'Researchers largely [attribute] this warming trend to concrete.');
  assert.equal(merged.answer, '第1空：attribute A to B 固定搭配\n---\n第2空：adopt vs adapt 词义辨析');
  assert.deepEqual(merged.metaTags, ['固定搭配']);
  assert.deepEqual(merged.phrases, [{ en: 'attribute A to B', zh: '把A归因于B' }]);
  assert.deepEqual(merged.notes, ['二刷重点']);
  assert.deepEqual(merged.platformRefs, [
    { platform: '萤火虫', questionNumber: '908' },
    { platform: '多墨', questionNumber: '4182' },
  ]);

  // Separate FIB-R batch keeps FIB-RW untouched
  const fibRRes = await post({
    mutationId: crypto.randomUUID(),
    baseRevision: 3,
    syncAnswers: {
      examType: 'FIB-R',
      replaceExamType: false,
      entries: [
        {
          title: 'Cognitive Load',
          platformRefs: [{ platform: '猩际', questionNumber: '2741' }],
          question: 'Frequent switching proves [detrimental] to memory.',
          answer: 'detrimental to 固定搭配',
        },
      ],
    },
  });
  assert.equal(fibRRes.status, 200);
  const fibRBody = await fibRRes.json();
  assert.equal(fibRBody.syncRevision, 4);
  assert.equal(fibRBody.answerEntries.length, 2);
  assert.ok(fibRBody.answerEntries.some((entry) => entry.examType === 'FIB-R' && entry.title === 'Cognitive Load'));
  assert.ok(fibRBody.answerEntries.some((entry) => entry.examType === 'FIB-RW' && entry.id === createdEntry.id));
});
