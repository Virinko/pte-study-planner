import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeData } from '../src/normalize.ts';
import { defaultData } from '../src/planner.ts';

const date = '2026-12-14';
const later = '2026-12-16';
const createdAt = later + 'T12:00:00.000Z';

test('missing and empty data produce one plan and empty progress', () => {
  for (const source of [undefined, {}, { phases: [] }]) {
    const data = normalizeData(source);
    assert.equal(data.version, defaultData().version);
    assert.equal(data.phases.length, 1);
    assert.ok(data.phases[0].id);
    assert.equal(data.phases[0].startDate, data.settings.startDate);
    assert.equal(data.phases[0].endDate, data.settings.deadline);
    assert.deepEqual(data.tasks, []);
    assert.deepEqual(data.reviewLogs, {});
    assert.deepEqual(data.studyTimeEntries, []);
    assert.deepEqual(data.timeLogs, {});
  }
});

test('legacy phases, mock days, notes and platform references migrate without mutating input', () => {
  const source = {
    version: 5,
    phases: [
      { id: 'second', order: 2, mockExams: [{ id: 'm2', date: later }] },
      { id: 'first', order: 1 },
      { id: 'm1', kind: 'mock', startDate: date, mockCompleted: true },
    ],
    tasks: [{ phaseId: 'second', name: 'SST 非超高频', completed: 9, subItems: [{ status: 'done' }, {}] }],
    dailyNotes: { [date]: '旧备注', [later]: ' ' },
    answerEntries: [{ platform: '多墨', questionNumber: ' 12 ' }],
  };
  const original = structuredClone(source);
  const data = normalizeData(source);
  assert.deepEqual(source, original);
  assert.equal(data.phases.length, 1);
  assert.deepEqual(data.phases[0].mockExams.map(m => [m.id, m.completed]), [['m1', true], ['m2', false]]);
  const [task] = data.tasks;
  assert.equal(task.phaseId, 'first');
  assert.equal(task.trackingMode, 'itemized');
  assert.equal(task.frequencyType, '非超高频');
  assert.equal(task.completed, 1);
  assert.equal(data.dailyNotes[date][0].content, '旧备注');
  assert.equal(data.dailyNotes[later], undefined);
  assert.deepEqual(data.answerEntries[0].platformRefs, [{ platform: '多墨', questionNumber: '12' }]);
});

test('round progress restores only on the initial pass and stays within the target', () => {
  const task = { name: 'RS', roundModeEnabled: true, target: 10, completed: 23, roundStageEndDate: later };
  const { tasks } = normalizeData({ version: 7, tasks: [
    task, { ...task, completed: 20 }, { ...task, roundStage: 2 },
    { ...task, roundHistory: [{ target: 2, completed: 4 }] },
    { ...task, roundTarget: 4, roundCompleted: 9 },
  ] });
  assert.deepEqual(tasks.map(t => t.roundCompleted), [3, 10, 0, 0, 4]);
  assert.equal(tasks[3].roundHistory[0].completed, 2);
  assert.equal(tasks[0].roundStageEndDate, later);
  const legacy = normalizeData({ version: 5, settings: { startDate: date, deadline: date }, tasks: [{ ...task, roundStageEndDate: '2000-01-01' }] });
  assert.ok(legacy.tasks[0].roundStageEndDate >= date);
});

test('only missing review logs are reconstructed using the latest review activity', () => {
  const source = {
    reviewPlans: { [date]: [{ id: 'p', taskId: 'rs', target: 4, completed: 2 }] },
    studyTimeEntries: [
      { date: later, timeType: 'review', reviewPlanId: 'p', durationSeconds: 60, createdAt },
      { date, timeType: 'review', reviewPlanId: 'p', durationSeconds: 30, createdAt: date + 'T10:00:00Z' },
    ],
  };
  const { reviewLogs } = normalizeData(source);
  assert.deepEqual(Object.keys(reviewLogs), [later]);
  assert.equal(reviewLogs[later][0].amount, 2);
  assert.equal(reviewLogs[later][0].reviewPlanId, 'p');
  assert.deepEqual(normalizeData({ ...source, reviewLogs: {} }).reviewLogs, {});
  const explicit = normalizeData({ ...source, reviewLogs: { [date]: [{ amount: -1 }, { amount: 3.8 }] } });
  assert.deepEqual(explicit.reviewLogs[date].map(log => log.amount), [3]);
});

test('legacy time logs populate empty entries and round-trip task, review and mock fields', () => {
  const logs = [
    { id: 'a', type: 'task', taskId: 'rs', name: 'RS', durationSeconds: 60.8, createdAt },
    { id: 'b', type: 'review', reviewPlanId: 'p', durationSeconds: 10, createdAt },
    { id: 'c', type: 'mock', mockExamId: 'm', durationSeconds: 20, createdAt },
    { id: 'd', durationSeconds: 0 },
  ];
  const data = normalizeData({ studyTimeEntries: [], timeLogs: { [later]: logs } });
  assert.deepEqual(data.studyTimeEntries.map(e => e.timeType), ['main', 'review', 'mock']);
  assert.equal(data.studyTimeEntries[0].startAt, later + 'T11:59:00.000Z');
  assert.deepEqual(data.timeLogs[later].map(l => l.type), ['task', 'review', 'mock']);
  assert.equal(data.timeLogs[later][0].durationSeconds, 60);
  assert.equal(data.timeLogs[later][1].reviewPlanId, 'p');
  assert.equal(data.timeLogs[later][2].mockExamId, 'm');
  assert.deepEqual(normalizeData(data), data);
});

test('nonempty entries take precedence over legacy logs before filtering and sorting', () => {
  const timeLogs = { [date]: [{ durationSeconds: 100 }] };
  const entry = { date: later, durationSeconds: 12, createdAt, source: 'manual' };
  const data = normalizeData({ timeLogs, studyTimeEntries: [
    { ...entry, id: 'second' }, { ...entry, id: 'first', createdAt: later + 'T09:00:00Z' },
  ] });
  assert.deepEqual(Object.keys(data.timeLogs), [later]);
  assert.deepEqual(data.timeLogs[later].map(log => log.id), ['first', 'second']);
  assert.equal(data.studyTimeEntries[0].source, 'manual');
  assert.deepEqual(normalizeData({ timeLogs, studyTimeEntries: [{ durationSeconds: -1 }] }).timeLogs, {});
});

test('weekday/weekend schedule fields and day-type overrides normalize safely and round-trip', () => {
  const data = normalizeData({
    settings: {
      startDate: date,
      deadline: later,
      dayTypeOverrides: { [date]: 'weekend', 'bad-date': 'weekday', [later]: 'invalid' },
    },
    tasks: [
      { id: 't1', name: 'WFD', scheduleScope: 'weekday', manualDailyAmount: 15, manualWeekdayAmount: 9 },
      { id: 't2', name: 'DI', scheduleScope: 'split', manualWeekdayAmount: 3, manualWeekendAmount: 12, manualDailyAmount: 8 },
      { id: 't3', name: 'RS', scheduleScope: 'split', manualWeekdayAmount: 3 },
      { id: 't4', name: 'RA', scheduleScope: 'all', manualDailyAmount: 5 },
      { id: 't5', name: 'RS', roundModeEnabled: true, target: 100, scheduleScope: 'weekend', manualDailyAmount: 10 },
      { id: 't6', name: 'DI', roundModeEnabled: true, target: 100, scheduleScope: 'split', manualWeekdayAmount: 3, manualWeekendAmount: 12 },
    ],
  });
  assert.deepEqual(data.settings.dayTypeOverrides, { [date]: 'weekend' });
  assert.equal(data.tasks[0].scheduleScope, 'weekday');
  assert.equal(data.tasks[0].manualDailyAmount, 15);
  assert.equal(data.tasks[0].manualWeekdayAmount, undefined);

  assert.equal(data.tasks[1].scheduleScope, 'split');
  assert.equal(data.tasks[1].manualDailyAmount, undefined);
  assert.equal(data.tasks[1].manualWeekdayAmount, 3);
  assert.equal(data.tasks[1].manualWeekendAmount, 12);

  // Incomplete split configuration falls back safely to all-week mode
  assert.equal(data.tasks[2].scheduleScope, undefined);
  assert.equal(data.tasks[2].manualWeekdayAmount, undefined);

  assert.equal(data.tasks[3].scheduleScope, undefined);
  assert.equal(data.tasks[3].manualDailyAmount, 5);

  // Round mode disallows weekend-only scheduling, falling back to all-week while keeping weekday/split
  assert.equal(data.tasks[4].scheduleScope, undefined);
  assert.equal(data.tasks[4].manualDailyAmount, 10);
  assert.equal(data.tasks[5].scheduleScope, 'split');
  assert.equal(data.tasks[5].manualWeekdayAmount, 3);
  assert.equal(data.tasks[5].manualWeekendAmount, 12);

  assert.deepEqual(normalizeData(data), data);
});


test('answer entries preserve shadowing fields and multi-type image versions', () => {
  const data = normalizeData({
    answerEntries: [
      {
        id: 'rl-1',
        examType: 'RL',
        title: 'Monkey and Typewriter / 猴子打字',
        platformRefs: [{ platform: '萤火虫', questionNumber: '041011' }],
        answer: 'This lecture provides information about **chance**.',
        phrases: [['the monkey', '猴子'], { en: 'run the numbers', zh: '计算一下' }, { en: ' ', zh: '空' }],
        logicZh: ['第一步', '  ', '第二步'],
        metaTags: ['原音频', '原音频'],
        notes: ['备注一'],
        imageVersion: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        createdAt,
      },
      {
        id: 'rts-1',
        examType: 'RTS',
        title: 'Ask for Help / 向同事寻求帮助',
        platformRefs: [{ platform: '多墨', questionNumber: '11129' }],
        question: 'English prompt',
        questionZh: '中文题干',
        answer: 'English answer',
        answerZh: '中文答案',
        metaTags: ['求助 / 借物'],
        speakerTarget: 'Colleague（同事）',
        createdAt,
      },
    ],
  });
  const [rl, rts] = data.answerEntries;
  assert.equal(rl.imageVersion, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  assert.deepEqual(rl.phrases, [
    { en: 'the monkey', zh: '猴子' },
    { en: 'run the numbers', zh: '计算一下' },
  ]);
  assert.deepEqual(rl.logicZh, ['第一步', '第二步']);
  assert.deepEqual(rl.metaTags, ['原音频']);
  assert.deepEqual(rl.notes, ['备注一']);
  assert.equal(rts.questionZh, '中文题干');
  assert.equal(rts.answerZh, '中文答案');
  assert.deepEqual(rts.metaTags, ['求助 / 借物']);
  assert.equal(rts.speakerTarget, 'Colleague（同事）');
  assert.deepEqual(normalizeData(data), data);
});
