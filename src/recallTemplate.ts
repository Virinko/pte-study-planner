export type TemplateSlot = { label: string; reference: string };
export type TemplateMatch = { literals: string[]; slots: TemplateSlot[]; error: string };
export type TemplateParagraphSlot = TemplateSlot & { globalIndex: number };
export type TemplateParagraph = {
  index: number;
  answer: string;
  literals: string[];
  slots: TemplateParagraphSlot[];
};
export type TemplateParagraphMatch = { paragraphs: TemplateParagraph[]; error: string };

export function splitAnswerParagraphs(answer: string): string[] {
  return answer
    .replace(/\r\n?/g, '\n')
    .split(/\n+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function escapeRegex(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function literalPattern(text: string) {
  return text.split(/(\s+)/).map((part) => /^\s+$/.test(part) ? '\\s+' : escapeRegex(part)).join('');
}

export function extractTemplateSlots(template: string, answer: string): TemplateMatch {
  const source = template.trim().replace(/\*\*(【[^【】]*】)\*\*/g, '$1');
  const placeholders = [...source.matchAll(/\{\{([^{}]*)\}\}|【([^【】]*)】/g)];
  if (!placeholders.length) return { literals: [], slots: [], error: '请录入完整模板，并用 【】 标出需要默写的部分。' };
  const remainder = source.replace(/\{\{[^{}]*\}\}|【[^【】]*】/g, '');
  if (placeholders.some((item) => item[0].startsWith('{{') && !item[1].trim()) || /\{\{|\}\}|【|】/.test(remainder)) {
    return { literals: [], slots: [], error: '占位符格式不正确，请使用 【】 标出需要默写的部分。' };
  }

  const literals: string[] = [];
  let position = 0;
  for (const placeholder of placeholders) {
    literals.push(source.slice(position, placeholder.index));
    position = placeholder.index + placeholder[0].length;
  }
  literals.push(source.slice(position));
  if (!literals.some((part) => part.trim()) || literals.slice(1, -1).some((part) => !part.trim())) {
    return { literals: [], slots: [], error: '每两个占位符之间需要有固定的模板文字，才能确定各空位的范围。' };
  }

  const pattern = literals.map(literalPattern).join('([\\s\\S]*?)');
  const matched = new RegExp(`^${pattern}$`, 'iu').exec(answer.trim());
  if (!matched) return { literals: [], slots: [], error: '这份模板与本篇标准答案不匹配。请保留完整固定文字，只把变化的部分改为 【】。' };
  const slots = placeholders.map((item, index) => ({ label: item[1]?.trim() || item[2]?.trim() || `空位 ${index + 1}`, reference: matched[index + 1].trim() }));
  if (slots.some((slot) => !slot.reference)) return { literals: [], slots: [], error: '有占位符在标准答案中没有对应内容，请调整模板。' };
  return { literals, slots, error: '' };
}

export function splitTemplateParagraphs(match: TemplateMatch, answer: string): TemplateParagraphMatch {
  if (match.error) return { paragraphs: [], error: match.error };
  const answerParagraphs = splitAnswerParagraphs(answer);
  if (!answerParagraphs.length) return { paragraphs: [], error: '' };
  if (match.slots.some((slot) => /[\r\n]/.test(slot.reference))) {
    return { paragraphs: [], error: '模板中有空位横跨多个段落，暂不支持在非模板模式下按段练习。' };
  }

  const rawParagraphs: Array<{ literals: string[]; slots: TemplateParagraphSlot[] }> = [
    { literals: [''], slots: [] },
  ];

  match.literals.forEach((literal, index) => {
    const chunks = literal.replace(/\r\n?/g, '\n').split(/\n+/);
    const current = rawParagraphs[rawParagraphs.length - 1];
    current.literals[current.literals.length - 1] += chunks.length > 1 ? chunks[0].replace(/[ \t]+$/, '') : chunks[0];

    for (let i = 1; i < chunks.length; i++) {
      const isLastChunk = i === chunks.length - 1;
      const piece = isLastChunk ? chunks[i].replace(/^[ \t]+/, '') : chunks[i].trim();
      rawParagraphs.push({ literals: [piece], slots: [] });
    }

    const slot = match.slots[index];
    if (slot) {
      const target = rawParagraphs[rawParagraphs.length - 1];
      target.slots.push({ ...slot, globalIndex: index });
      target.literals.push('');
    }
  });

  if (rawParagraphs.length !== answerParagraphs.length) {
    return { paragraphs: [], error: '当前模板的分段方式与标准答案不一致，暂不支持在非模板模式下按段练习。' };
  }

  return {
    paragraphs: rawParagraphs.map((para, index) => ({
      index,
      answer: answerParagraphs[index],
      literals: para.literals,
      slots: para.slots,
    })),
    error: '',
  };
}
