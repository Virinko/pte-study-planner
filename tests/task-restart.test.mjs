import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultData, isCurrentTaskProgressLog, restartTaskProgress } from '../src/planner.ts';

const date = '2026-12-14';
const at = date + 'T12:00:00';

function fixture() {
  const data = defaultData();
  data.settings = { startDate: date, deadline: '2026-12-23' };
  const common = { phaseId: data.phases[0].id, planStatus: 'active', repeatCount: 1, roundHistory: [] };
  data.tasks = [
    { ...common, id: 'sst', trackingMode: 'itemized', target: 59, completed: 17,
      subItems: Array.from({ length: 59 }, (_, i) => ({
        id: String(i), title: 'SST ' + i, status: i < 17 ? 'done' : 'not_started',
        familiarity: '熟', completedDate: i < 17 ? date : '', round: i < 17 ? 1 : 0,
      })) },
    { ...common, id: 'rs', trackingMode: 'count_only', target: 100, completed: 12, subItems: [] },
  ];
  data.dailyTargets[date] = { sst: 5, rs: 8 };
  data.dailyLogs[date] = [{ taskId: 'sst', count: 17, subItemIds: data.tasks[0].subItems.slice(0, 17).map(item => item.id) }];
  data.reviewPlans[date] = [{ taskId: 'sst', subItemIds: ['0'] }];
  data.studyTimeEntries = [{ taskId: 'sst', durationSeconds: 60 }];
  return data;
}

test('SST restarts from 0/59 without changing other targets, history or familiarity', () => {
  const data = fixture();
  const next = restartTaskProgress(data, at, 'sst');
  const [sst, rs] = next.tasks;
  assert.equal(sst.completed, 0);
  assert.equal(sst.subItems.length, 59);
  assert.ok(sst.subItems.every(item => item.status === 'not_started' && !item.completedDate && item.familiarity === '熟'));
  assert.deepEqual(rs, data.tasks[1]);
  assert.deepEqual(next.dailyTargets[date], { sst: 6, rs: 8 });
  assert.deepEqual(next.progressRestarts[0].tasks, [data.tasks[0]]);
  assert.deepEqual(next.progressRestarts[0].dailyTargets, { sst: 5 });
  assert.equal(next.progressRestarts[0].tasks[0].completed, 17);
  for (const key of ['dailyLogs', 'reviewPlans', 'studyTimeEntries']) assert.deepEqual(next[key], data[key]);
  assert.equal(isCurrentTaskProgressLog(sst, next.dailyLogs[date][0]), false);
  const log = { taskId: 'sst', progressCycle: 1, count: 1 };
  assert.equal(isCurrentTaskProgressLog(sst, log), true);
  assert.equal(isCurrentTaskProgressLog(restartTaskProgress(next, at, 'sst').tasks[0], log), false);
});

test('a round task returns to the full bank with its manual target and history', () => {
  const data = fixture();
  Object.assign(data.tasks[1], { roundModeEnabled: true, roundCycle: 2, roundStage: 3, roundPass: 1,
    roundCompleted: 4, roundTarget: 10, manualDailyAmount: 15, roundHistory: [{ id: 'old' }] });
  const next = restartTaskProgress(data, at, 'rs');
  const rs = next.tasks[1];
  assert.deepEqual([rs.roundCycle, rs.roundStage, rs.roundCompleted, rs.roundTarget], [1, 1, 0, 100]);
  assert.deepEqual(rs.roundHistory, data.tasks[1].roundHistory);
  assert.deepEqual(next.dailyTargets[date], { sst: 5, rs: 15 });
});

test('unknown task is a no-op and a plan-wide restart still covers every task', () => {
  const data = fixture();
  assert.equal(restartTaskProgress(data, at, 'missing'), data);
  const all = restartTaskProgress(data, at);
  assert.ok(all.tasks.every(task => task.completed === 0));
  assert.equal(all.progressRestarts[0].taskId, undefined);
  assert.deepEqual(all.progressRestarts[0].tasks, data.tasks);
  assert.equal(all.dailyTargets[date], undefined);
});
