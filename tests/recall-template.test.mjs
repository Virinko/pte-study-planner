import assert from 'node:assert/strict';
import test from 'node:test';
import { extractTemplateSlots } from '../src/recallTemplate.ts';

test('extractTemplateSlots returns ordered literals alongside extracted slots and preserves paragraphs', () => {
  const template = 'Nowadays, 【topic】 has become common.\n\nIn conclusion, 【summary】.';
  const answer = 'Nowadays, working overtime has become common.\n\nIn conclusion, balance matters.';
  const result = extractTemplateSlots(template, answer);

  assert.equal(result.error, '');
  assert.deepEqual(result.literals, [
    'Nowadays, ',
    ' has become common.\n\nIn conclusion, ',
    '.',
  ]);
  assert.deepEqual(result.slots, [
    { label: 'topic', reference: 'working overtime' },
    { label: 'summary', reference: 'balance matters' },
  ]);
  assert.equal(result.literals.length, result.slots.length + 1);
});

test('extractTemplateSlots handles templates starting or ending with placeholders', () => {
  const template = '【】 is important, and 【】';
  const answer = 'Health is important, and family matters too.';
  const result = extractTemplateSlots(template, answer);

  assert.equal(result.error, '');
  assert.deepEqual(result.literals, ['', ' is important, and ', '']);
  assert.deepEqual(result.slots, [
    { label: '空位 1', reference: 'Health' },
    { label: '空位 2', reference: 'family matters too.' },
  ]);
});

test('extractTemplateSlots returns empty literals and slots on mismatch or invalid template', () => {
  const mismatched = extractTemplateSlots('Fixed 【】 end.', 'Different text.');
  assert.notEqual(mismatched.error, '');
  assert.deepEqual(mismatched.literals, []);
  assert.deepEqual(mismatched.slots, []);

  const missingPlaceholder = extractTemplateSlots('Fixed text only.', 'Fixed text only.');
  assert.notEqual(missingPlaceholder.error, '');
  assert.deepEqual(missingPlaceholder.literals, []);
  assert.deepEqual(missingPlaceholder.slots, []);
});
