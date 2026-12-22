import assert from 'node:assert/strict';
import test from 'node:test';
import { extractTemplateSlots, splitAnswerParagraphs, splitTemplateParagraphs } from '../src/recallTemplate.ts';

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

test('splitAnswerParagraphs splits on single or blank lines and ignores empty lines', () => {
  assert.deepEqual(
    splitAnswerParagraphs('  Para one.\n\nPara two.\r\nPara three.  \n\n'),
    ['Para one.', 'Para two.', 'Para three.'],
  );
  assert.deepEqual(splitAnswerParagraphs('Single paragraph.'), ['Single paragraph.']);
});

test('splitTemplateParagraphs maps literals and global slot indices to each paragraph', () => {
  const template = 'Intro 【a】.\n\nBody one 【b】 and 【c】.\n\nFixed closing sentence.\n\nEnd 【d】.';
  const answer = 'Intro topic.\n\nBody one cause and effect.\n\nFixed closing sentence.\n\nEnd summary.';
  const match = extractTemplateSlots(template, answer);
  const split = splitTemplateParagraphs(match, answer);

  assert.equal(split.error, '');
  assert.equal(split.paragraphs.length, 4);
  assert.deepEqual(split.paragraphs[0], {
    index: 0,
    answer: 'Intro topic.',
    literals: ['Intro ', '.'],
    slots: [{ globalIndex: 0, label: 'a', reference: 'topic' }],
  });
  assert.deepEqual(split.paragraphs[1], {
    index: 1,
    answer: 'Body one cause and effect.',
    literals: ['Body one ', ' and ', '.'],
    slots: [
      { globalIndex: 1, label: 'b', reference: 'cause' },
      { globalIndex: 2, label: 'c', reference: 'effect' },
    ],
  });
  assert.deepEqual(split.paragraphs[2], {
    index: 2,
    answer: 'Fixed closing sentence.',
    literals: ['Fixed closing sentence.'],
    slots: [],
  });
  assert.deepEqual(split.paragraphs[3], {
    index: 3,
    answer: 'End summary.',
    literals: ['End ', '.'],
    slots: [{ globalIndex: 3, label: 'd', reference: 'summary' }],
  });
});

test('splitTemplateParagraphs rejects cross-paragraph slots or mismatched paragraph counts', () => {
  const crossTemplate = 'Start 【span】 end.';
  const crossAnswer = 'Start line one\n\nline two end.';
  const crossMatch = extractTemplateSlots(crossTemplate, crossAnswer);
  assert.equal(crossMatch.error, '');
  const crossSplit = splitTemplateParagraphs(crossMatch, crossAnswer);
  assert.notEqual(crossSplit.error, '');
  assert.deepEqual(crossSplit.paragraphs, []);

  const flatTemplate = 'Para one 【a】. Para two 【b】.';
  const multiAnswer = 'Para one x.\n\nPara two y.';
  const flatMatch = extractTemplateSlots(flatTemplate, multiAnswer);
  assert.equal(flatMatch.error, '');
  const flatSplit = splitTemplateParagraphs(flatMatch, multiAnswer);
  assert.notEqual(flatSplit.error, '');
  assert.deepEqual(flatSplit.paragraphs, []);
});
