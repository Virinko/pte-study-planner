import type { AnswerEntry, PracticePlatform } from './types';

type Answer = Pick<AnswerEntry, 'examType' | 'title' | 'platformRefs'> & { key: string };
type PlanItem = { key: string; examType: string; platform: PracticePlatform; title: string };

function normalizeNumber(value: string) {
  return value.normalize('NFKC').trim().replace(/^(?:#\s*)+/, '').toLowerCase();
}

function parseTitle(value: string) {
  const title = value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  const tag = /#\s*(\d+)$/.exec(title) || /^#\s*(\d+)(?=\s)/.exec(title);
  if (!tag) return { title };
  return { title: (title.slice(0, tag.index) + title.slice(tag.index + tag[0].length)).trim(), number: tag[1] };
}

function append<T>(groups: Map<string, T[]>, key: string, value: T) {
  const group = groups.get(key);
  if (group) group.push(value);
  else groups.set(key, [value]);
}

export function matchRecallEntries<A extends Answer, P extends PlanItem>(answers: A[], items: P[]) {
  const byNumber = new Map<string, A[]>();
  const byTitle = new Map<string, A[]>();
  const legacyByTitle = new Map<string, A[]>();
  for (const answer of answers) {
    const { title, number } = parseTitle(answer.title);
    const titleKey = answer.examType + ':' + title;
    if (title) append(byTitle, titleKey, answer);
    const refs = new Set<string>();
    for (const ref of answer.platformRefs) {
      const id = normalizeNumber(ref.questionNumber);
      if (id) refs.add(ref.platform + ':' + id);
    }
    for (const ref of refs) append(byNumber, answer.examType + ':' + ref, answer);
    if (!refs.size && title) append(legacyByTitle, titleKey + ':#' + (number ?? ''), answer);
  }

  const answersByItem = new Map<string, A[]>();
  const numberedItems = new Map<string, P[]>();
  const titledItems = new Map<string, P[]>();
  for (const item of items) {
    const { title, number } = parseTitle(item.title);
    const titleKey = item.examType + ':' + title;
    // Never bypass an explicit platform tag by falling back to a similar title.
    const numbered = number ? byNumber.get(item.examType + ':' + item.platform + ':' + number)
      ?? legacyByTitle.get(titleKey + ':#' + number) : undefined;
    const matches = numbered ?? (number ? legacyByTitle.get(titleKey + ':#') : byTitle.get(titleKey)) ?? [];
    answersByItem.set(item.key, matches);
    for (const answer of matches) append(numbered ? numberedItems : titledItems, answer.key, item);
  }
  return {
    answersByItem,
    itemsFor: (key: string) => numberedItems.get(key) ?? titledItems.get(key) ?? [],
  };
}

export function matchesRecallSearch(answer: Pick<AnswerEntry, 'title' | 'question' | 'answer' | 'platformRefs'>, search: string) {
  const keyword = search.trim().toLowerCase();
  if (!keyword || [answer.title, answer.question, answer.answer].some(text => text?.toLowerCase().includes(keyword))) return true;
  const number = normalizeNumber(keyword);
  return !!number && answer.platformRefs.some(ref => normalizeNumber(ref.questionNumber).includes(number));
}
