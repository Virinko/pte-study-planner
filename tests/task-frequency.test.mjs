import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatTaskFrequencies,
  frequencyTypes,
  normalizeData,
  normalizeTask,
  taskFrequencyTypes,
  toggleTaskFrequencyType,
} from '../src/normalize.ts';
import { applyManualSteps, manualStep } from '../src/manualProgress.ts';
import { defaultData } from '../src/planner.ts';

test('active frequency options expose the 7 requested choices in order', () => {
  assert.deepEqual(frequencyTypes, ['全题库', '超高频', '高频', '中频', '低频', '月预测', 'C哥预测']);
});

test('multi-select frequency types normalize, sort, format, and preserve legacy values', () => {
  const multi = normalizeTask({
    name: 'FIB-RW',
    frequencyType: '高频',
    frequencyTypes: ['中频', '超高频', '高频', '高频'],
  }, 'p1');
  assert.equal(multi.frequencyType, '超高频');
  assert.deepEqual(multi.frequencyTypes, ['超高频', '高频', '中频']);
  assert.equal(formatTaskFrequencies(multi), '超高频 + 高频 + 中频');

  const single = normalizeTask({
    name: 'FIB-RW',
    frequencyType: '高频',
    frequencyTypes: ['高频'],
  }, 'p1');
  assert.equal(single.frequencyType, '高频');
  assert.equal(single.frequencyTypes, undefined);
  assert.deepEqual(taskFrequencyTypes(single), ['高频']);

  const legacy = normalizeTask({
    name: 'SST',
    frequencyType: '非超高频',
  }, 'p1');
  assert.equal(legacy.frequencyType, '非超高频');
  assert.deepEqual(taskFrequencyTypes(legacy), ['非超高频']);
  assert.equal(formatTaskFrequencies(legacy), '非超高频');
});

test('toggling frequencies handles 全题库 switch, multi-select, legacy upgrade, and non-empty guard', () => {
  assert.deepEqual(toggleTaskFrequencyType(['全题库'], '超高频'), ['超高频']);
  assert.deepEqual(toggleTaskFrequencyType(['超高频'], '高频'), ['超高频', '高频']);
  assert.deepEqual(toggleTaskFrequencyType(['超高频', '高频'], '中频'), ['超高频', '高频', '中频']);
  assert.deepEqual(toggleTaskFrequencyType(['超高频', '高频'], '超高频'), ['高频']);
  // Must keep at least one option
  assert.deepEqual(toggleTaskFrequencyType(['高频'], '高频'), ['高频']);
  // Switching back to 全题库 clears sub-options
  assert.deepEqual(toggleTaskFrequencyType(['超高频', '高频'], '全题库'), ['全题库']);
  // Legacy option cleanly switches to active option
  assert.deepEqual(toggleTaskFrequencyType(['非超高频'], '低频'), ['低频']);
});

test('manualProgress scope detects changes in multi-selected frequencies', () => {
  const base = normalizeData({
    ...defaultData(),
    tasks: [{
      id: 't1',
      name: 'FIB-RW',
      platform: '多墨',
      frequencyType: '超高频',
      target: 100,
      completed: 10,
    }],
  });
  const step = manualStep(base.tasks[0], '2026-12-24', 5);
  assert.ok(applyManualSteps(base, [step]));

  const updated = normalizeData({
    ...base,
    tasks: [{
      ...base.tasks[0],
      frequencyType: '超高频',
      frequencyTypes: ['超高频', '高频'],
    }],
  });
  assert.equal(applyManualSteps(updated, [step]), null);
});
