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

test('RTS import separates numbered study notes and keeps only the English answer', () => {
  const firstAnswer = 'Hi, Tom. I’m sorry I can’t make it to class either.\n\nMaybe we could ask another classmate for their notes.';
  const secondAnswer = 'Would you consider this?\n\n1. Talk to the teacher.\n2. Send an email.';
  const source = [
    '10. 起晚了，公交车坏了',
    '多墨：11002',
    '英文原题：\n\nYour friend Tom can’t attend tomorrow’s class.',
    '题目翻译：\n\n你的朋友 Tom 无法参加明天的课。',
    `英文答案：\n\n${firstAnswer}`,
    '答案翻译：\n\n嗨，Tom。',
    '**原题时间提示：**题干说的是“明天的课”。',
    '## **11. 联系老师**',
    '**萤火虫：** #002',
    '**猩际: 003**',
    '### **英文答案**：',
    secondAnswer,
    '**答案翻译：** 和老师聊聊。',
    '12. **缺少平台题号**',
    '英文答案：Thank you.',
  ].join('\n\n');
  const [first, second, missing] = previewRtsAnswerImport(source, ['多墨', '萤火虫', '猩际'], []);
  assert.equal(first.title, '起晚了，公交车坏了');
  assert.deepEqual(first.platformRefs, [{ platform: '多墨', questionNumber: '11002' }]);
  assert.equal(first.answer, firstAnswer);
  assert.deepEqual(first.errors, []);
  assert.equal(second.title, '联系老师');
  assert.deepEqual(second.platformRefs, [{ platform: '萤火虫', questionNumber: '002' }, { platform: '猩际', questionNumber: '003' }]);
  assert.equal(second.answer, secondAnswer);
  assert.deepEqual(second.errors, []);
  assert.equal(missing.title, '缺少平台题号');
  assert.deepEqual(missing.errors, ['请至少填写一个平台题号。']);
});

test('RTS import accepts 第 N 题 headings and Markdown line breaks from pasted notes', () => {
  const title = 'Don’t Understand the Assignment Either / 我也不明白作业内容';
  const answer = 'Hi, my friend. I have something to discuss with you. The situation is that you asked me for help with an assignment, but I don’t understand it either. I’m going to ask the tutor for help. Maybe we can talk to the tutor together. What do you think?';
  const lines = [
    `第 1 题：${title}`,
    '多墨：11057',
    '',
    '英文原题：',
    'A friend asks you for help with an assignment, but you do not understand it either. So you tell your friend that you are going to ask the tutor for help. What would you say?',
    '',
    '题目翻译：',
    '一位朋友请你帮忙完成一项作业，但你也不明白。于是你告诉朋友，你打算向导师寻求帮助。你会怎么说？',
    '',
    '英文答案：',
    answer,
    '',
    '答案翻译：',
    '嗨，朋友。我有件事想和你商量一下。',
    '',
    '第2题: 联系老师',
    '',
    '猩际：11058',
    '英文答案：Could you help? ',
    '',
    'Thanks for your time.',
  ];

  for (const source of [lines.join('\n'), lines.map((line) => `${line}\\`).join('\r\n')]) {
    const rows = previewRtsAnswerImport(source, ['多墨', '萤火虫', '猩际'], []);
    assert.deepEqual(rows, [
      { number: 1, title, platformRefs: [{ platform: '多墨', questionNumber: '11057' }], answer, errors: [] },
      {
        number: 2, title: '联系老师', platformRefs: [{ platform: '猩际', questionNumber: '11058' }],
        answer: 'Could you help? \n\nThanks for your time.', errors: [],
      },
    ]);
  }
});
