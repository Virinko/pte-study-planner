import { applyManualSteps, type ManualStep } from './manualProgress.ts';
import { entriesToTimeLogs, normalizeData } from './normalize.ts';
import type { AnswerEntry, StudyData, StudyTimeEntry } from './types';

type Part = Exclude<keyof StudyData, 'updatedAt' | 'version'>;
type Edit = { part: Part; key?: string; itemId?: string; index?: number; before?: unknown; after?: unknown };
type Content = Pick<AnswerEntry, 'id' | 'title' | 'answer' | 'platformRefs'>;
export type Operation =
  | { kind: 'edit'; edits: Edit[] }
  | { kind: 'step'; step: ManualStep }
  | { kind: 'timer'; entry: StudyTimeEntry; scope: string; step?: ManualStep; related?: Edit[] }
  | { kind: 'di'; entry: AnswerEntry; original?: AnswerEntry; image?: string | null }
  | { kind: 'rts'; answers: Content[] };

export type Pending = {
  id: string; date: string; created: number; revision: number; label: string;
  op: Operation; attempts: number; error?: string; review?: string;
};

const labels: Record<Part, string> = {
  tasks: '任务与篇目', phases: '计划与模考', settings: '计划设置', dailyLogs: '练习记录',
  dailyNotes: '每日备注', dailyTargets: '今日目标', reviewPlans: '复习安排', reviewLogs: '复习记录',
  answerEntries: '答案库', studyTimeEntries: '学习时长', timeLogs: '计时记录',
  recallTemplates: '默写模板', recallEntryTemplates: '默写内容',
  skippedReviewRegistrations: '复习登记', progressRestarts: '重置进度',
};

export function describe(op: Operation) {
  switch (op.kind) {
    case 'step': return `${JSON.parse(op.step.scope)[1]} ${op.step.delta > 0 ? '+' : ''}${op.step.delta} 题`;
    case 'timer': return `${op.entry.taskName} · ${Math.floor(op.entry.durationSeconds / 60)} 分 ${op.entry.durationSeconds % 60} 秒${op.step ? ' · +' + op.step.delta + ' 题' : ''}`;
    case 'rts': return `导入 ${op.answers.length} 条 RTS 答案`;
    case 'di': return `${op.entry.examType || 'DI'} · ${op.entry.title}`;
    case 'edit': return [...new Set(op.edits.map(item => labels[item.part]))].join('、');
  }
}

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const map = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

type Row = { id: string };
function rows(value: unknown): value is Row[] {
  return Array.isArray(value) && value.every(item => typeof item?.id === 'string')
    && new Set(value.map(item => item.id)).size === value.length;
}

// Keep independent item edits small. A deliberate reorder still requires
// the entire original order to match.
function itemEdits(part: Part, before: Row[], after: Row[]): Edit[] | null {
  const old = new Map(before.map(item => [item.id, item]));
  const current = new Map(after.map(item => [item.id, item]));
  if (!equal([...old.keys()].filter(id => current.has(id)), [...current.keys()].filter(id => old.has(id)))) return null;
  const changes: Edit[] = [];
  for (const item of before) {
    if (!current.has(item.id)) changes.push({ part, itemId: item.id, before: item });
  }
  after.forEach((item, index) => {
    const previous = old.get(item.id);
    if (!equal(item, previous)) changes.push({ part, itemId: item.id, index, before: previous, after: item });
  });
  return changes;
}

// Capture only changed parts, keyed by date/template where possible. Always
// compare their original values before applying to a freshly loaded baseline.
export function editsBetween(previous: StudyData, next: StudyData): Edit[] {
  const edits: Edit[] = [];
  for (const part of Object.keys(labels) as Part[]) {
    const before = previous[part], after = next[part];
    if (equal(before, after)) continue;
    if (rows(before) && rows(after)) {
      const changes = itemEdits(part, before, after);
      if (changes) { edits.push(...changes); continue; }
    }
    if (map(before) && map(after)) {
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (!equal(before[key], after[key])) edits.push({ part, key, before: before[key], after: after[key] });
      }
    } else edits.push({ part, before, after });
  }
  return edits;
}

export function captureEdit(previous: StudyData, next: StudyData): Operation {
  const edits = editsBetween(previous, next);
  const entry = next.studyTimeEntries.at(-1);
  if (entry?.source === 'timer' && next.studyTimeEntries.length === previous.studyTimeEntries.length + 1
    && !previous.studyTimeEntries.some(old => old.id === entry.id)) {
    const related = edits.filter(edit => edit.part !== 'timeLogs' && edit.part !== 'studyTimeEntries');
    return { kind: 'timer', entry, scope: timerScope(previous, entry), related };
  }
  return { kind: 'edit', edits };
}

export function timerScope(data: StudyData, entry: StudyTimeEntry) {
  const task = data.tasks.find(item => item.id === entry.taskId);
  const review = Object.values(data.reviewPlans).flat().find(item => item.id === entry.reviewPlanId);
  const mock = data.phases.flatMap(phase => phase.mockExams || []).find(item => item.id === entry.mockExamId);
  if ((entry.taskId && (!task || task.planStatus === 'shelved')) || (entry.reviewPlanId && !review)
    || (entry.mockExamId && !mock)) return '';
  return JSON.stringify([task?.progressCycle, task?.roundCycle, task?.roundStage, task?.roundPass, task?.platform,
    review?.taskId, review?.sourceDate, mock?.date]);
}

export function sameDiAnswerContent(a: AnswerEntry | undefined, b: AnswerEntry | undefined) {
  return a?.examType === b?.examType
    && a?.title === b?.title
    && a?.question === b?.question
    && a?.questionZh === b?.questionZh
    && a?.answer === b?.answer
    && a?.answerZh === b?.answerZh
    && a?.imageVersion === b?.imageVersion
    && equal(a?.platformRefs, b?.platformRefs)
    && equal(a?.phrases, b?.phrases)
    && equal(a?.logicZh, b?.logicZh)
    && equal(a?.metaTags, b?.metaTags)
    && a?.speakerTarget === b?.speakerTarget
    && equal(a?.notes, b?.notes);
}

export function project(data: StudyData, item: Pending): StudyData | null {
  const { op } = item;
  switch (op.kind) {
    case 'edit': {
      const next = { ...data };
      for (const { part, key, itemId, index, before, after } of op.edits) {
        if (!Object.hasOwn(labels, part)) return null;
        const current = next[part];
        if (itemId !== undefined) {
          const items: unknown[] = Array.isArray(current) ? [...current] : [];
          const position = items.findIndex(value => map(value) && value.id === itemId);
          if (!equal(items[position], before)) return null;
          if (after === undefined) items.splice(position, 1);
          else if (position < 0) items.splice(index ?? items.length, 0, after);
          else items[position] = after;
          Object.assign(next, { [part]: items });
        } else if (key === undefined) {
          if (!equal(current, before)) return null;
          Object.assign(next, { [part]: after });
        } else {
          if (!map(current) || !equal(current[key], before)) return null;
          const updated = { ...current, [key]: after };
          if (after === undefined) delete updated[key];
          Object.assign(next, { [part]: updated });
        }
      }
      return normalizeData(next);
    }
    case 'step': {
      const changes = applyManualSteps(data, [op.step]);
      return changes && { ...data, ...changes };
    }
    case 'timer': {
      if (!op.scope || op.scope !== timerScope(data, op.entry)) return null;
      if (op.related?.length) {
        const linked = project(data, { ...item, op: { kind: 'edit', edits: op.related } });
        if (!linked) return null;
        data = linked;
      }
      const changes = op.step ? applyManualSteps(data, [op.step]) : {};
      if (!changes) return null;
      const entries = [...data.studyTimeEntries.filter(entry => entry.id !== item.id), op.entry];
      return { ...data, ...changes, studyTimeEntries: entries, timeLogs: entriesToTimeLogs(entries) };
    }
    case 'di': {
      const old = data.answerEntries.find(entry => entry.id === op.entry.id);
      if (!sameDiAnswerContent(old, op.original)) return null;
      const entry = old
        ? { ...op.entry, createdAt: old.createdAt, sortOrder: old.sortOrder }
        : op.entry;
      return { ...data, answerEntries: old ? data.answerEntries.map(value => value === old ? entry : value) : [entry, ...data.answerEntries] };
    }
    case 'rts': {
      const timestamp = new Date(item.created).toISOString();
      const first = Math.min(0, ...data.answerEntries.filter(a => a.examType === 'RTS').map(a => a.sortOrder || 0)) - op.answers.length;
      const entries = op.answers.map((a, i) => ({ ...a, examType: 'RTS', sortOrder: first + i, createdAt: timestamp, updatedAt: timestamp }));
      return { ...data, answerEntries: [...entries, ...data.answerEntries] };
    }
  }
}

export function uploadBody(data: StudyData, batch: Pending[], baseRevision: number) {
  const { id: mutationId, op } = batch[0];
  const base = { mutationId, baseRevision };
  switch (op.kind) {
    case 'step': return { ...base, manualSteps: batch.map(row => row.op.kind === 'step' && row.op.step), stepIds: batch.map(row => row.id) };
    case 'timer': {
      const linked = op.related?.length ? project(data, batch[0]) : null;
      if (op.related?.length && !linked) throw new Error('关联记录已变化');
      const relatedChanges = linked && op.related ? Object.fromEntries(op.related.map(({ part }) => [part, linked[part]])) : undefined;
      return { ...base, timerEntry: op.entry, focusStep: op.step, relatedChanges };
    }
    case 'di': {
      const cleared = op.original ? {
        ...(op.original.question && !op.entry.question ? { question: '' } : {}),
        ...(op.original.questionZh && !op.entry.questionZh ? { questionZh: '' } : {}),
        ...(op.original.answerZh && !op.entry.answerZh ? { answerZh: '' } : {}),
        ...(op.original.phrases?.length && !op.entry.phrases?.length ? { phrases: [] } : {}),
        ...(op.original.logicZh?.length && !op.entry.logicZh?.length ? { logicZh: [] } : {}),
      } : {};
      return { ...base, diAnswer: { ...op.entry, ...cleared, edit: !!op.original, image: op.image?.split(',')[1] ?? op.image } };
    }
    case 'rts': return { ...base, rtsAnswers: op.answers };
    case 'edit': {
      const next = project(data, batch[0]);
      if (!next) throw new Error('云端内容已变化');
      return { ...base, changes: Object.fromEntries(op.edits.map(({ part }) => [part, next[part] ?? null])) };
    }
  }
}
