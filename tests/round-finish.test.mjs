import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeData } from '../src/normalize.ts';
import { completeRoundTask, defaultData } from '../src/planner.ts';
import { captureEdit, project } from '../src/syncQueue.ts';

const date = '2026-12-24';
const at = `${date}T13:48:00`;

function fixture() {
  const base = defaultData();
  base.settings = { startDate: '2026-12-01', deadline: '2027-01-03' };
  const phaseId = base.phases[0].id;
  return normalizeData({
    ...base,
    phases: [{ ...base.phases[0], startDate: '2026-12-01', endDate: '2027-01-03' }],
    tasks: [
      {
        id: 'fib-rw-uhf',
        phaseId,
        planStatus: 'active',
        name: 'FIB-RW',
        platform: '多墨',
        frequencyType: '超高频',
        trackingMode: 'count_only',
        reviewEnabled: true,
        scheduleScope: 'weekday',
        target: 122,
        repeatCount: 1,
        completed: 122,
        roundModeEnabled: true,
        roundCycle: 1,
        roundStage: 4,
        roundPass: 2,
        roundTarget: 122,
        roundCompleted: 122,
        roundStageEndDate: '2027-01-03',
        roundPracticeTotal: 468,
        roundCleared: false,
        roundHistory: [
          { id: 'h1', cycle: 1, stage: 1, pass: 1, target: 122, completed: 122, remainingMarked: 90, completedAt: '2026-12-10T10:00:00.000Z' },
        ],
      },
      {
        id: 'rs-main',
        phaseId,
        planStatus: 'active',
        name: 'RS',
        platform: '多墨',
        frequencyType: '全题库',
        trackingMode: 'count_only',
        reviewEnabled: false,
        target: 200,
        repeatCount: 1,
        completed: 50,
        roundModeEnabled: false,
      },
    ],
    dailyLogs: {
      [date]: [{ taskId: 'fib-rw-uhf', count: 21, roundCycle: 1, roundStage: 4, roundPass: 2 }],
    },
    studyTimeEntries: [
      { id: 't1', date, taskId: 'fib-rw-uhf', taskName: 'FIB-RW 超高频', examType: 'FIB-RW', durationSeconds: 1800, timeType: 'main', source: 'timer', note: '', createdAt: at },
    ],
  });
}

test('directly ending a round task archives it as cleared without creating a follow-up task', () => {
  const data = fixture();
  const result = completeRoundTask(data, 'fib-rw-uhf', {
    endTask: true,
    createFollowUp: false,
    completedAt: at,
    historyId: 'h2',
  });
  assert.ok(result);
  assert.equal(result.createdTaskId, undefined);
  assert.equal(result.data.tasks.length, 2);

  const ended = result.data.tasks[0];
  assert.equal(ended.roundCleared, true);
  assert.equal(ended.roundTarget, 0);
  assert.equal(ended.roundCompleted, 0);
  assert.equal(ended.roundStageEndDate, undefined);
  assert.equal(ended.completionArchived, true);
  assert.equal(ended.roundPracticeTotal, 468);
  assert.equal(ended.roundHistory.length, 2);
  assert.deepEqual(ended.roundHistory[1], {
    id: 'h2',
    cycle: 1,
    stage: 4,
    pass: 2,
    target: 122,
    completed: 122,
    remainingMarked: 0,
    completedAt: at,
  });
  assert.deepEqual(result.data.dailyLogs, data.dailyLogs);
  assert.deepEqual(result.data.studyTimeEntries, data.studyTimeEntries);
});

test('directly ending with follow-up archives the old task and inserts a fresh task for settings', () => {
  const data = fixture();
  const result = completeRoundTask(data, 'fib-rw-uhf', {
    endTask: true,
    createFollowUp: true,
    completedAt: at,
    historyId: 'h2',
    followUpTaskId: 'fib-rw-next',
  });
  assert.ok(result);
  assert.equal(result.createdTaskId, 'fib-rw-next');
  assert.equal(result.data.tasks.length, 3);
  assert.deepEqual(result.data.tasks.map((t) => t.id), ['fib-rw-uhf', 'fib-rw-next', 'rs-main']);

  const ended = result.data.tasks[0];
  assert.equal(ended.roundCleared, true);
  assert.equal(ended.frequencyType, '超高频');

  const followUp = result.data.tasks[1];
  assert.equal(followUp.id, 'fib-rw-next');
  assert.equal(followUp.name, 'FIB-RW');
  assert.equal(followUp.platform, '多墨');
  assert.equal(followUp.frequencyType, '全题库');
  assert.equal(followUp.planStatus, 'active');
  assert.equal(followUp.target, 0);
  assert.equal(followUp.completed, 0);
  assert.equal(followUp.roundModeEnabled, false);
  assert.equal(followUp.reviewEnabled, true);
});

test('continuing the buffer round advances pass and keeps task active without follow-up', () => {
  const data = fixture();
  const result = completeRoundTask(data, 'fib-rw-uhf', {
    remainingMarked: 35,
    completedAt: at,
    historyId: 'h2',
  });
  assert.ok(result);
  assert.equal(result.createdTaskId, undefined);
  const continued = result.data.tasks[0];
  assert.equal(continued.roundCleared, false);
  assert.equal(continued.roundStage, 4);
  assert.equal(continued.roundPass, 3);
  assert.equal(continued.roundTarget, 35);
  assert.equal(continued.roundCompleted, 0);
  assert.equal(continued.roundHistory.length, 2);
  assert.equal(continued.roundHistory[1].remainingMarked, 35);
});

test('ending and creating a follow-up task merges cleanly in syncQueue alongside edits to another task', () => {
  const base = fixture();
  const result = completeRoundTask(base, 'fib-rw-uhf', {
    endTask: true,
    createFollowUp: true,
    completedAt: at,
    historyId: 'h2',
    followUpTaskId: 'fib-rw-next',
  });
  assert.ok(result);
  const normalizedNext = normalizeData(result.data);
  const op = captureEdit(base, normalizedNext);
  assert.equal(op.kind, 'edit');

  // Another device concurrently updated an unrelated task (rs-main).
  const remote = normalizeData({
    ...base,
    tasks: base.tasks.map((task) => task.id === 'rs-main' ? { ...task, completed: 65 } : task),
  });
  const merged = project(remote, {
    id: 'op-1',
    date,
    created: 1,
    revision: 1,
    label: '任务与篇目',
    op,
    attempts: 0,
  });
  assert.ok(merged);
  assert.equal(merged.tasks.find((task) => task.id === 'fib-rw-uhf')?.roundCleared, true);
  assert.equal(merged.tasks.find((task) => task.id === 'fib-rw-next')?.frequencyType, '全题库');
  assert.equal(merged.tasks.find((task) => task.id === 'rs-main')?.completed, 65);
});
