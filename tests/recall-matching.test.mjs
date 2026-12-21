import assert from 'node:assert/strict';
import test from 'node:test';
import { matchRecallEntries, matchesRecallSearch } from '../src/recallMatching.ts';

const title = '兼顾工作和私人生活（普遍性与后果）';
const plan = { key: 'task:1', examType: 'WE', platform: '多墨', title: title + ' #101126' };
const ref = { platform: '多墨', questionNumber: '101126' };
const answer = { key: 'library:1', examType: 'WE', title, platformRefs: [ref] };
const legacy = { ...answer, key: 'own:1', platformRefs: [] };

test('review and plan linking use the separate platform tag even after a title change', () => {
  for (const entry of [answer, { ...answer, title: '工作与生活的平衡' }]) {
    const other = { ...plan, key: 'task:2', title: entry.title };
    const matches = matchRecallEntries([legacy, entry], [plan, other]);
    assert.deepEqual(matches.answersByItem.get(plan.key), [entry]);
    assert.deepEqual(matches.itemsFor(entry.key), [plan]);
    assert.deepEqual(matches.itemsFor(legacy.key), other.title === legacy.title ? [other] : []);
  }
});

test('a matching title cannot override platform, number, leading zeros or exam type', () => {
  for (const entry of [
    { ...answer, platformRefs: [{ ...ref, platform: '猩际' }] },
    { ...answer, platformRefs: [{ ...ref, questionNumber: '0101126' }] },
    { ...answer, title: plan.title, platformRefs: [{ ...ref, questionNumber: '123' }, { ...ref, platform: '猩际' }] },
    { ...answer, examType: 'SST' },
    { ...legacy, title: title + ' #999' },
  ]) {
    const matches = matchRecallEntries([entry], [plan]);
    assert.deepEqual(matches.answersByItem.get(plan.key), []);
    assert.deepEqual(matches.itemsFor(entry.key), []);
  }
});

test('SST handles multiple platform tags, full-width digits and duplicate tags without duplicate candidates', () => {
  const entry = { ...answer, examType: 'SST', platformRefs: [
    { platform: '猩际', questionNumber: '82' }, { ...ref, questionNumber: '# 101126' }, ref,
  ] };
  const item = { ...plan, examType: 'SST', title: '＃１０１１２６ 另一标题' };
  const matches = matchRecallEntries([entry], [item]);
  assert.deepEqual(matches.answersByItem.get(item.key), [entry]);
  assert.deepEqual(matches.itemsFor(entry.key), [item]);
});

test('legacy answers and unnumbered plans still match normalized titles', () => {
  const old = { ...legacy, title: title.replace('（', '(').replace('）', ')') };
  for (const entry of [old, { ...legacy, title: plan.title }]) {
    assert.deepEqual(matchRecallEntries([entry], [plan]).answersByItem.get(plan.key), [entry]);
  }
  const item = { ...plan, title: '  Work   Life ' };
  const entry = { ...answer, title: 'work life' };
  assert.deepEqual(matchRecallEntries([entry], [item]).itemsFor(entry.key), [item]);
});

test('ambiguous candidates are retained in both directions for manual choice', () => {
  const entries = [answer, { ...answer, key: 'library:2', title: '另一个版本' }];
  const items = [plan, { ...plan, key: 'task:2' }];
  const matches = matchRecallEntries(entries, items);
  assert.deepEqual(matches.answersByItem.get(plan.key), entries);
  assert.deepEqual(matches.itemsFor(answer.key), items);
  const unnumbered = { ...plan, title };
  assert.deepEqual(matchRecallEntries([answer, legacy], [unnumbered]).answersByItem.get(plan.key), [answer, legacy]);
});

test('recall search accepts tagged or bare numbers alongside title, prompt and answer', () => {
  const entry = { ...answer, question: 'Prompt', answer: 'My essay' };
  for (const query of ['101126', '#101126', '＃ １０１１２６', '兼顾', 'prompt', 'ESSAY', '']) {
    assert.equal(matchesRecallSearch(entry, query), true);
  }
  assert.equal(matchesRecallSearch(entry, '#999'), false);
});
