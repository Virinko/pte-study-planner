import assert from 'node:assert/strict';
import test from 'node:test';
import { manualTaskDailyTarget, taskCompletionForecast } from '../src/planner.ts';

const today = '2026-12-02';
const phase = { startDate: today, endDate: '2026-12-12' };
const task = { target: 100, completed: 0 };

test('the first day counts toward the forecast and the final day only needs the remainder', () => {
  assert.deepEqual(taskCompletionForecast(task, phase, 7, today, 0), {
    remaining: 100,
    finishDate: '2026-12-16',
    studyDays: 15,
    finishDayAmount: 2,
    daysLate: 4,
  });
  assert.equal(manualTaskDailyTarget({ ...task, completed: 98 }, 7, 0), 2);
  assert.equal(manualTaskDailyTarget({ ...task, completed: 99 }, 7, 1), 2);
  assert.equal(manualTaskDailyTarget({ ...task, completed: 100 }, 7, 2), 2);
});

test('the forecast counts only the unused portion of today and recalculates after a missed day', () => {
  const partlyDone = { ...task, completed: 3 };
  assert.equal(manualTaskDailyTarget(partlyDone, 7, 3), 7);
  assert.equal(taskCompletionForecast(partlyDone, phase, 7, today, 3).finishDate, '2026-12-16');
  assert.equal(taskCompletionForecast(partlyDone, phase, 7, '2026-12-03', 0).finishDate, '2026-12-16');
  assert.equal(taskCompletionForecast(task, phase, 7, '2026-12-03', 0).finishDate, '2026-12-17');

  const dailyAmountAlreadyMet = { ...task, completed: 99 };
  assert.equal(taskCompletionForecast(dailyAmountAlreadyMet, phase, 7, today, 7).finishDate, '2026-12-03');
});

test('a repeated task forecasts all remaining work and respects a future start date', () => {
  const repeated = { ...task, repeatCount: 2, completed: 120, startDate: '2026-12-04' };
  const forecast = taskCompletionForecast(repeated, phase, 7, today, 0);
  assert.equal(forecast.remaining, 80);
  assert.equal(forecast.finishDate, '2026-12-15');
  assert.equal(forecast.finishDayAmount, 3);
});

test('wrong-answer rounds use their own work and deadline', () => {
  const round = {
    ...task,
    roundModeEnabled: true,
    roundStage: 2,
    roundPass: 1,
    roundTarget: 22,
    roundCompleted: 3,
    roundStageEndDate: '2026-12-03',
  };
  const forecast = taskCompletionForecast(round, phase, 7, today, 3);
  assert.equal(forecast.remaining, 19);
  assert.equal(forecast.finishDate, '2026-12-05');
  assert.equal(forecast.daysLate, 2);
  assert.equal(taskCompletionForecast({ ...round, roundCompleted: 22 }, phase, 7, today, 0), undefined);
});
