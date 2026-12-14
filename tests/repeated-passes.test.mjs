import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isCurrentTaskProgressLog, manualTaskDailyTarget, passProgress, resizePasses,
  taskCurrentRound, taskRemaining, taskRoundCompleted, taskSuggestion,
  taskTotalTarget, withPassProgress,
} from '../src/planner.ts';

const old = { id: 'swt', target: 79, repeatCount: 3, completed: 154 };
const task = { ...old, passTargets: [79, 79, 79] };

test('legacy progress at a boundary can change the new bank without retroactive changes', () => {
  const start = { ...old, completed: 158 };
  assert.equal(taskCurrentRound(start), 3);
  const resized = resizePasses(start, 75);
  assert.deepEqual(resized.passTargets, [79, 79, 75]);
  assert.equal(taskRoundCompleted(resized), 0);
  assert.equal(taskTotalTarget(resized), 233);
});

test('finish pass two, defer, reload, and continue on the same date', () => {
  assert.equal(taskRoundCompleted(task), 75);
  const waiting = JSON.parse(JSON.stringify(withPassProgress(task, 158)));
  assert.deepEqual(passProgress(waiting), { index: 1, size: 79, done: 79, pending: true });
  const start = resizePasses(waiting, 75);
  assert.deepEqual(passProgress(start), { index: 2, size: 75, done: 0, pending: false });
  assert.equal(taskRemaining(start), 75);
  assert.equal(taskSuggestion(start, { startDate: '2026-12-14', endDate: '2026-12-18' }, '2026-12-14'), 15);
  const next = withPassProgress(start, 164);
  const logs = [{ taskId: 'swt', count: 4 }, { taskId: 'swt', count: 6 }];
  const today = logs.filter(log => isCurrentTaskProgressLog(next, log)).reduce((sum, log) => sum + log.count, 0);
  assert.equal(today, 10);
  assert.equal(manualTaskDailyTarget(next, 10, today), 10);
  assert.equal(taskRoundCompleted(next), 6);
  assert.throws(() => resizePasses(next, 5), RangeError);
  assert.equal(taskRoundCompleted(resizePasses(next, 80)), 6);
  assert.equal(taskRoundCompleted(withPassProgress(next, 233)), 75);
  assert.equal(withPassProgress(next, 233).awaitingNextPass, false);
});

test('unequal sizes survive corrections and updates only affect unfinished passes', () => {
  const second = resizePasses(withPassProgress(task, 79), 70);
  assert.deepEqual(second.passTargets, [79, 70, 70]);
  const third = resizePasses(withPassProgress(second, 149), 81);
  assert.deepEqual(third.passTargets, [79, 70, 81]);
  const corrected = withPassProgress(third, 148);
  assert.equal(corrected.target, 70);
  assert.equal(taskRoundCompleted(corrected), 69);
  assert.equal(taskRemaining(corrected), 82);
  assert.equal(withPassProgress(corrected, 149).awaitingNextPass, true);
});
