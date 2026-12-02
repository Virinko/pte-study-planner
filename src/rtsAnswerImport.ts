import type { AnswerEntry, PlatformQuestionRef, PracticePlatform } from './types';

interface RtsImportRow {
  number: number;
  title: string;
  answer: string;
  platformRefs: PlatformQuestionRef[];
  errors: string[];
}

function questionNumber(value: string) {
  return value.trim().replace(/^(?:#\s*)+/, '');
}

function referenceKey(ref: PlatformQuestionRef) {
  return `${ref.platform}:${questionNumber(ref.questionNumber)}`;
}

function parseBlock(block: string, number: number, platforms: readonly PracticePlatform[]): RtsImportRow {
  const row: RtsImportRow = { number, title: '', answer: '', platformRefs: [], errors: [] };
  const seenFields = new Set<string>();
  const lines = block.split('\n');

  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    const field = /^\s*([^:：]+)[:：](.*)$/.exec(line);
    if (!field) {
      row.errors.push('答案前有一行缺少字段名或冒号。');
      continue;
    }
    const label = field[1].trim();
    const value = field[2].trim();
    if (label === '答案') {
      row.answer = [field[2], ...lines.slice(index + 1)].join('\n').trim();
      break;
    }
    if (seenFields.has(label)) {
      row.errors.push(`「${label}」填写了多次。`);
      continue;
    }
    seenFields.add(label);
    if (label === '标题') {
      row.title = value;
      continue;
    }
    const platform = platforms.find((option) => option === label);
    if (!platform) {
      row.errors.push(`无法识别字段「${label}」。`);
      continue;
    }
    const refNumber = questionNumber(value);
    if (refNumber) row.platformRefs.push({ platform, questionNumber: refNumber });
  }

  if (!row.title) row.errors.push('缺少标题。');
  if (!row.platformRefs.length) row.errors.push('请至少填写一个平台题号。');
  if (!row.answer) row.errors.push('缺少答案。');
  return row;
}

export function previewRtsAnswerImport(text: string, platforms: readonly PracticePlatform[], entries: readonly AnswerEntry[]) {
  const rows = text.replace(/\r\n?/g, '\n').split(/^[ \t]*---[ \t]*$/m)
    .map((block) => block.trim()).filter(Boolean)
    .map((block, index) => parseBlock(block, index + 1, platforms));
  const existing = new Set(entries.filter((entry) => entry.examType === 'RTS')
    .flatMap((entry) => entry.platformRefs.map(referenceKey)));
  const batchCounts = new Map<string, number>();
  for (const row of rows) {
    for (const ref of row.platformRefs) {
      const key = referenceKey(ref);
      batchCounts.set(key, (batchCounts.get(key) ?? 0) + 1);
    }
  }
  for (const row of rows) {
    for (const ref of row.platformRefs) {
      const key = referenceKey(ref);
      const name = `${ref.platform} #${ref.questionNumber}`;
      if (existing.has(key)) row.errors.push(`${name} 已存在于 RTS 答案库。`);
      if ((batchCounts.get(key) ?? 0) > 1) row.errors.push(`${name} 在本批次重复。`);
    }
  }
  return rows;
}
