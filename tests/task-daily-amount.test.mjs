import assert from 'node:assert/strict';
import test from 'node:test';
import {
  countScheduledDays,
  manualTaskDailyTarget,
  taskCompletionForecast,
  taskPlannedAmounts,
  taskScheduleForecast,
  taskSuggestion,
  taskTargetForDate,
} from '../src/planner.ts';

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

test('weekday-only and weekend-only schedules spread across matching days and rest on off days', () => {
  // 2026-12-22 (Tue) to 2027-01-04 (Mon): 14 calendar days = 10 weekdays + 4 weekends
  const windowPhase = { startDate: '2026-12-22', endDate: '2027-01-04' };
  assert.equal(countScheduledDays('2026-12-22', '2027-01-04', 'weekday'), 10);
  assert.equal(countScheduledDays('2026-12-22', '2027-01-04', 'weekend'), 4);

  const weekdayAuto = { target: 100, completed: 0, planStatus: 'active', scheduleScope: 'weekday' };
  assert.deepEqual(taskPlannedAmounts(weekdayAuto, windowPhase, '2026-12-22'), { weekday: 10, weekend: 0 });
  assert.equal(taskSuggestion(weekdayAuto, windowPhase, '2026-12-22'), 10);
  assert.equal(taskSuggestion(weekdayAuto, windowPhase, '2026-12-26'), 0);
  assert.equal(taskTargetForDate(weekdayAuto, windowPhase, '2026-12-26', 0), 0);

  const weekendAuto = { target: 20, completed: 0, planStatus: 'active', scheduleScope: 'weekend' };
  assert.deepEqual(taskPlannedAmounts(weekendAuto, windowPhase, '2026-12-22'), { weekday: 0, weekend: 5 });
  assert.equal(taskTargetForDate(weekendAuto, windowPhase, '2026-12-22', 0), 0);
  assert.equal(taskTargetForDate(weekendAuto, windowPhase, '2026-12-26', 0), 5);
});

test('split weekday/weekend manual schedule forecasts exact calendar completion date and day breakdown', () => {
  const splitPhase = { startDate: '2026-12-22', endDate: '2027-01-20' };
  const speakingTask = {
    target: 150,
    completed: 30,
    planStatus: 'active',
    scheduleScope: 'split',
    manualWeekdayAmount: 3,
    manualWeekendAmount: 12,
  };
  assert.deepEqual(taskPlannedAmounts(speakingTask, splitPhase, '2026-12-22'), { weekday: 3, weekend: 12 });
  assert.equal(taskTargetForDate(speakingTask, splitPhase, '2026-12-22', 0), 3);
  assert.equal(taskTargetForDate(speakingTask, splitPhase, '2026-12-26', 0), 12);

  // Remaining 120, today (Tue 2026-12-22) already completed 3 => starts consuming on Wed 2026-12-23
  // Weekly total = 3*5 + 12*2 = 39. 3 full weeks = 117 -> lands on Tue 2027-01-12, final 3 on Wed 2027-01-13
  const forecast = taskScheduleForecast(speakingTask, splitPhase, { weekday: 3, weekend: 12 }, '2026-12-22', 3);
  assert.deepEqual(forecast, {
    remaining: 120,
    finishDate: '2027-01-13',
    studyDays: 22,
    weekdayStudyDays: 16,
    weekendStudyDays: 6,
    weeklyTotal: 39,
    finishDayAmount: 3,
    daysLate: 0,
    daysEarly: 7,
  });

  // Bonus practice on a rest day for a weekend-only task skips weekdays cleanly
  const weekendTask = { target: 20, completed: 10, planStatus: 'active', scheduleScope: 'weekend', manualDailyAmount: 4 };
  const weekendForecast = taskScheduleForecast(weekendTask, splitPhase, { weekday: 0, weekend: 4 }, '2026-12-22', 2);
  assert.equal(weekendForecast.finishDate, '2027-01-02');
  assert.equal(weekendForecast.weekdayStudyDays, 0);
  assert.equal(weekendForecast.weekendStudyDays, 3);
  assert.equal(weekendForecast.finishDayAmount, 2);
});

test('temporary day-type override applies only to the overridden date', () => {
  const windowPhase = { startDate: '2026-12-22', endDate: '2027-01-04' };
  const overrides = { '2026-12-22': 'weekend' }; // Treat Tuesday as a holiday weekend
  assert.equal(countScheduledDays('2026-12-22', '2027-01-04', 'weekday', overrides), 9);
  assert.equal(countScheduledDays('2026-12-22', '2027-01-04', 'weekend', overrides), 5);

  const speakingTask = {
    target: 50,
    completed: 0,
    planStatus: 'active',
    scheduleScope: 'split',
    manualWeekdayAmount: 3,
    manualWeekendAmount: 12,
  };
  assert.equal(taskTargetForDate(speakingTask, windowPhase, '2026-12-22', 0, overrides), 12);
  assert.equal(taskTargetForDate(speakingTask, windowPhase, '2026-12-23', 0, overrides), 3);

  const weekdayOnly = { target: 50, completed: 0, planStatus: 'active', scheduleScope: 'weekday', manualDailyAmount: 10 };
  assert.equal(taskTargetForDate(weekdayOnly, windowPhase, '2026-12-22', 0, overrides), 0);
  assert.equal(taskTargetForDate(weekdayOnly, windowPhase, '2026-12-23', 0, overrides), 10);

  // Round-mode tasks ignore weekend-only scope and fall back to all-week schedule
  const roundWeekendFallback = {
    target: 50,
    completed: 0,
    planStatus: 'active',
    roundModeEnabled: true,
    roundStage: 1,
    roundPass: 1,
    roundTarget: 50,
    roundCompleted: 0,
    scheduleScope: 'weekend',
    manualDailyAmount: 8,
  };
  assert.deepEqual(taskPlannedAmounts(roundWeekendFallback, windowPhase, '2026-12-22'), { weekday: 8, weekend: 8 });
  assert.equal(taskTargetForDate(roundWeekendFallback, windowPhase, '2026-12-22', 0), 8);
});
