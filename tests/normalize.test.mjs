import assert from 'node:assert/strict';
import test from 'node:test';
import {
  estimateRemainingFocusMinutes,
  estimateTaskFocusMinutes,
  formatEstimateMinutes,
  normalizeData,
  pomodoroBreakSecondsForDuration,
  pomodoroMinutesForExamType,
} from '../src/normalize.ts';
import { captureEdit, project } from '../src/syncQueue.ts';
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

test('per-exam-type pomodoro durations normalize, resolve defaults, and project cleanly through syncQueue', () => {
  const data = normalizeData({
    settings: {
      startDate: date,
      deadline: later,
      pomodoroDurations: {
        we: 30,
        RS: 15,
        WFD: 120,
        DI: 4,
        RL: 121,
        SST: 25.5,
        '': 20,
      },
    },
  });
  assert.deepEqual(data.settings.pomodoroDurations, { WE: 30, RS: 15, WFD: 120 });
  assert.equal(pomodoroMinutesForExamType(data.settings, 'WE'), 30);
  assert.equal(pomodoroMinutesForExamType(data.settings, 'WE 月预测'), 30);
  assert.equal(pomodoroMinutesForExamType(data.settings, 'RS'), 15);
  assert.equal(pomodoroMinutesForExamType(data.settings, 'DI'), 25);
  assert.equal(pomodoroBreakSecondsForDuration(15 * 60), 5 * 60);
  assert.equal(pomodoroBreakSecondsForDuration(25 * 60), 5 * 60);
  assert.equal(pomodoroBreakSecondsForDuration(30 * 60), 10 * 60);
  assert.equal(pomodoroBreakSecondsForDuration(45 * 60), 10 * 60);
  assert.equal(pomodoroBreakSecondsForDuration(5), 5);
  assert.deepEqual(normalizeData(data), data);

  // Sync queue captures only settings.pomodoroDurations and projects safely onto cloud baseline
  const updated = normalizeData({
    ...data,
    settings: { ...data.settings, pomodoroDurations: { ...data.settings.pomodoroDurations, DI: 20 } },
  });
  const op = captureEdit(data, updated);
  assert.equal(op.kind, 'edit');
  const projected = project(data, {
    id: 'pomo-setting-1',
    date,
    created: Date.now(),
    revision: 1,
    label: '计划设置',
    op,
    attempts: 0,
  });
  assert.deepEqual(projected?.settings.pomodoroDurations, { WE: 30, RS: 15, WFD: 120, DI: 20 });

  // Cloud conflict on settings.pomodoroDurations must reject unsafe overwrite
  const conflictedCloud = normalizeData({
    ...data,
    settings: { ...data.settings, pomodoroDurations: { WE: 40 } },
  });
  assert.equal(project(conflictedCloud, {
    id: 'pomo-setting-1',
    date,
    created: Date.now(),
    revision: 1,
    label: '计划设置',
    op,
    attempts: 0,
  }), null);
});

test('daily pomodoro time estimates normalize, calculate rounds and per-item totals, handle remaining time, and sync safely', () => {
  const data = normalizeData({
    settings: {
      startDate: date,
      deadline: later,
      pomodoroDurations: { 'FIB-RW': 40, WE: 30 },
      pomodoroEstimates: {
        'fib-rw': { mode: 'rounds', value: 1 },
        we: { mode: 'per_items', value: 1 },
        RS: { mode: 'bad', value: 2 },
        DI: { mode: 'rounds', value: 0 },
        WFD: { mode: 'per_items', value: 201 },
        '': { mode: 'rounds', value: 2 },
      },
    },
  });
  assert.deepEqual(data.settings.pomodoroEstimates, {
    'FIB-RW': { mode: 'rounds', value: 1 },
    WE: { mode: 'per_items', value: 1 },
  });

  const fib = estimateTaskFocusMinutes(data.settings, 'FIB-RW', 20, '题');
  const we = estimateTaskFocusMinutes(data.settings, 'WE', 2, '篇');
  const weWeekend = estimateTaskFocusMinutes(data.settings, 'WE', 3, '篇');
  const unconfigured = estimateTaskFocusMinutes(data.settings, 'RS', 30, '题');
  assert.equal(fib.minutes, 40);
  assert.equal(fib.formula, '40分 × 1次');
  assert.equal(fib.isDefault, false);
  assert.equal(we.minutes, 60);
  assert.equal(we.formula, '30分 × 2篇');
  assert.equal(weWeekend.minutes, 90);
  assert.equal(formatEstimateMinutes(fib.minutes + we.minutes), '1小时40分');
  assert.equal(formatEstimateMinutes(60), '1小时');
  assert.equal(unconfigured.minutes, 25);
  assert.equal(unconfigured.isDefault, true);

  // Fractional per-item estimate scales smoothly across weekday, weekend, and final wrap-up day
  const scaledSettings = {
    pomodoroDurations: { 'FIB-RW': 40 },
    pomodoroEstimates: { 'FIB-RW': { mode: 'per_items', value: 20 } },
  };
  assert.equal(estimateTaskFocusMinutes(scaledSettings, 'FIB-RW', 20, '题').minutes, 40);
  assert.equal(estimateTaskFocusMinutes(scaledSettings, 'FIB-RW', 40, '题').minutes, 80);
  assert.equal(estimateTaskFocusMinutes(scaledSettings, 'FIB-RW', 10, '题').minutes, 20);

  // Remaining focus minutes scale with progress and drop to 0 once target is achieved
  assert.equal(estimateRemainingFocusMinutes(60, 2, 0), 60);
  assert.equal(estimateRemainingFocusMinutes(60, 2, 1), 30);
  assert.equal(estimateRemainingFocusMinutes(60, 2, 2), 0);
  assert.equal(estimateRemainingFocusMinutes(60, 2, 3), 0);
  assert.equal(estimateRemainingFocusMinutes(40, 20, 10), 20);

  // Sync queue projects pomodoroEstimates edits cleanly and rejects cloud conflicts
  const updated = normalizeData({
    ...data,
    settings: {
      ...data.settings,
      pomodoroEstimates: { ...data.settings.pomodoroEstimates, 'FIB-RW': { mode: 'per_items', value: 20 } },
    },
  });
  const op = captureEdit(data, updated);
  assert.equal(op.kind, 'edit');
  const projected = project(data, {
    id: 'pomo-est-1',
    date,
    created: Date.now(),
    revision: 1,
    label: '计划设置',
    op,
    attempts: 0,
  });
  assert.deepEqual(projected?.settings.pomodoroEstimates?.['FIB-RW'], { mode: 'per_items', value: 20 });
  const conflicted = normalizeData({
    ...data,
    settings: { ...data.settings, pomodoroEstimates: { 'FIB-RW': { mode: 'rounds', value: 2 } } },
  });
  assert.equal(project(conflicted, {
    id: 'pomo-est-1',
    date,
    created: Date.now(),
    revision: 1,
    label: '计划设置',
    op,
    attempts: 0,
  }), null);
});

test('custom review plans normalize cleanly and support unlinked or typed review timer sync', () => {
  const data = normalizeData({
    reviewPlans: {
      [date]: [
        { id: 'cr-1', taskId: '', customContent: ' 复习听力生词 ', examType: 'fib-l', target: 5, completed: 0, sourceDate: date },
        { id: 'cr-2', taskId: '', customContent: '过一遍错题本', completed: 2, sourceDate: date },
      ],
    },
  });
  const [first, second] = data.reviewPlans[date];
  assert.equal(first.customContent, '复习听力生词');
  assert.equal(first.examType, 'FIB-L');
  assert.equal(first.taskName, 'FIB-L · 复习听力生词');
  assert.equal(first.target, 1);
  assert.equal(first.completed, 0);
  assert.equal(second.customContent, '过一遍错题本');
  assert.equal(second.examType, undefined);
  assert.equal(second.target, 1);
  assert.equal(second.completed, 1);
  assert.deepEqual(normalizeData(data), data);

  // Free review Pomodoro (no taskId / no reviewPlanId) and custom review Pomodoro both project safely
  const freeEntry = {
    id: 'rev-free-1',
    date,
    taskId: '',
    reviewPlanId: '',
    taskName: '自由复习（生词/错题）',
    examType: '复习',
    durationSeconds: 900,
    timeType: 'review',
    source: 'timer',
    note: '复习番茄钟 · 15 分钟',
    startAt: `${date}T09:00:00.000Z`,
    endAt: `${date}T09:15:00.000Z`,
    createdAt: `${date}T09:15:00.000Z`,
  };
  const customEntry = {
    ...freeEntry,
    id: 'rev-custom-1',
    reviewPlanId: 'cr-1',
    taskName: 'FIB-L · 复习听力生词',
    examType: 'FIB-L',
  };
  const opFree = captureEdit(data, normalizeData({ ...data, studyTimeEntries: [freeEntry] }));
  assert.equal(opFree.kind, 'timer');
  assert.ok(opFree.scope);
  const afterFree = project(data, { id: freeEntry.id, date, created: Date.now(), revision: 1, label: '复习', op: opFree, attempts: 0 });
  assert.equal(afterFree?.studyTimeEntries.length, 1);

  const opCustom = captureEdit(afterFree, normalizeData({ ...afterFree, studyTimeEntries: [freeEntry, customEntry] }));
  assert.equal(opCustom.kind, 'timer');
  assert.ok(opCustom.scope);
  const afterCustom = project(afterFree, { id: customEntry.id, date, created: Date.now(), revision: 2, label: '复习', op: opCustom, attempts: 0 });
  assert.equal(afterCustom?.studyTimeEntries.length, 2);
});
