import type { AnswerEntry, PlatformQuestionRef, PracticePlatform } from './types';

interface RtsImportRow {
  number: number;
  title: string;
  answer: string;
  platformRefs: PlatformQuestionRef[];
  errors: string[];
}

const numberedSections = new Set(['英文原题', '题目翻译', '英文答案', '答案', '答案翻译', '原题时间提示']);

function questionNumber(value: string) {
  return value.trim().replace(/^(?:#\s*)+/, '');
}

function referenceKey(ref: PlatformQuestionRef) {
  return `${ref.platform}:${questionNumber(ref.questionNumber)}`;
}

function withoutMarkdownHeading(line: string) {
  return line.trimStart().replace(/^#{1,6}[ \t]+/, '');
}

function withoutMarkdownBold(text: string) {
  return text.replace(/^\*\*(.+)\*\*$/, '$1');
}

function withoutMarkdownLineBreak(line: string) {
  return line.replace(/(?<!\\)\\[ \t]*$/, '');
}

function numberedTitle(line: string) {
  const heading = withoutMarkdownBold(withoutMarkdownHeading(withoutMarkdownLineBreak(line)).trimEnd());
  const title = /^(?:\d+[.．、]|第[ \t]*\d+[ \t]*题[ \t]*[:：])[ \t]*(\S.*)$/.exec(heading)?.[1] ?? '';
  return withoutMarkdownBold(title.trim());
}

function readField(line: string, formatted: boolean) {
  const field = /^\s*([^:：]+)[:：](.*)$/.exec(formatted ? withoutMarkdownHeading(line) : line);
  if (!field) return null;
  let label = field[1].trim();
  let value = field[2];
  if (formatted && label.startsWith('**')) {
    label = label.slice(2).trim().replace(/\*\*$/, '').trim();
    if (!field[1].trimEnd().endsWith('**')) value = value.replace(/^\*\*|\*\*$/g, '');
  }
  return { label, value };
}

function splitNumberedBlocks(block: string, platforms: readonly PracticePlatform[]) {
  const lines = block.split('\n');
  if (!numberedTitle(lines[0])) return [block];
  const blocks: string[] = [];
  let start = 0;
  for (let index = 1; index < lines.length; index++) {
    if (!numberedTitle(lines[index])) continue;
    let next = index + 1;
    while (next < lines.length && !withoutMarkdownLineBreak(lines[next]).trim()) next++;
    const field = readField(lines[next] ?? '', true);
    if (!field || (field.label !== '英文原题' && field.label !== '英文答案' && !platforms.some((platform) => platform === field.label))) continue;
    blocks.push(lines.slice(start, index).join('\n'));
    start = index;
  }
  blocks.push(lines.slice(start).join('\n'));
  return blocks;
}

function parseBlock(block: string, number: number, platforms: readonly PracticePlatform[]): RtsImportRow {
  const rawLines = block.split('\n');
  const title = numberedTitle(rawLines[0]);
  const formatted = Boolean(title);
  const lines = formatted ? rawLines.map(withoutMarkdownLineBreak) : rawLines;
  const row: RtsImportRow = { number, title, answer: '', platformRefs: [], errors: [] };
  const seenFields = new Set<string>(formatted ? ['标题'] : []);
  let inOtherSection = false;

  for (let index = formatted ? 1 : 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line.trim()) continue;
    const field = readField(line, formatted);
    if (field?.label === '答案' || (formatted && field?.label === '英文答案')) {
      let end = lines.length;
      if (formatted) {
        for (let next = index + 1; next < lines.length; next++) {
          const nextField = readField(lines[next], true);
          if (nextField && numberedSections.has(nextField.label)) {
            end = next;
            break;
          }
        }
      }
      row.answer = [field.value, ...lines.slice(index + 1, end)].join('\n').trim();
      break;
    }
    if (formatted && field && numberedSections.has(field.label)) inOtherSection = true;
    if (inOtherSection) continue;
    if (!field) {
      row.errors.push('答案前有一行缺少字段名或冒号。');
      continue;
    }
    const { label, value } = field;
    if (seenFields.has(label)) {
      row.errors.push(`「${label}」填写了多次。`);
      continue;
    }
    seenFields.add(label);
    if (label === '标题') {
      row.title = value.trim();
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
    .flatMap((block) => splitNumberedBlocks(block, platforms))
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
