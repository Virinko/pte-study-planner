import assert from 'node:assert/strict';
import test from 'node:test';
import { previewRtsAnswerImport } from '../src/rtsAnswerImport.ts';

test('RTS import preserves answer paragraphs and reports missing fields and each duplicate', () => {
  const source = [
    '标题：请室友降低音量\n猩际: #001\n答案：Hey, could you turn down the music?\n\nI have an exam tomorrow.',
    '标题：已有答案\n多墨：123\n答案：Thanks.',
    '标题：第一次重复\n萤火虫：88\n答案：Thanks.',
    '标题：第二次重复\n萤火虫：#88\n答案：Thank you.',
    '标题：缺少字段\n多墨：\n答案：',
  ].join('\n---\n').replace(/\n/g, '\r\n');
  const existing = [
    { examType: 'RTS', platformRefs: [{ platform: '多墨', questionNumber: '#123' }] },
    { examType: 'DI', platformRefs: [{ platform: '猩际', questionNumber: '001' }] },
  ];
  const [valid, saved, firstDuplicate, secondDuplicate, missing] = previewRtsAnswerImport(source, ['多墨', '萤火虫', '猩际'], existing);
  assert.deepEqual(valid.platformRefs, [{ platform: '猩际', questionNumber: '001' }]);
  assert.equal(valid.answer, 'Hey, could you turn down the music?\n\nI have an exam tomorrow.');
  assert.deepEqual(valid.errors, []);
  assert.deepEqual(saved.errors, ['多墨 #123 已存在于 RTS 答案库。']);
  assert.deepEqual(firstDuplicate.errors, ['萤火虫 #88 在本批次重复。']);
  assert.deepEqual(secondDuplicate.errors, firstDuplicate.errors);
  assert.deepEqual(missing.errors, ['请至少填写一个平台题号。', '缺少答案。']);
});
