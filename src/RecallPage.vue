<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { isCurrentTaskProgressLog, todayIso } from './planner';
import { ArrowLeft, ArrowRight, Clock, Eye, EyeOff, Search } from '@lucide/vue';
import FamiliarityPill from './FamiliarityPill.vue';
import { familiarityOptions as levels, formatTaskFrequencies, isFamiliarity } from './normalize';
import { matchRecallEntries, matchesRecallSearch } from './recallMatching';
import { recommendFamiliarity } from './recallRecommendation';
import { extractTemplateSlots, splitAnswerParagraphs, splitTemplateParagraphs } from './recallTemplate';
import type { AnswerEntry, Familiarity, RecallReviewTarget, RecallTemplates, StudyData, StudyTimeEntry } from './types';

type ExamType = string;
type TemplateType = keyof RecallTemplates;
type View = 'types' | 'choose' | 'write' | 'result';
type Mark = '' | 'missing' | 'wrong' | 'extra';
type SegmentMark = Mark | 'template';
type Detail = { kind: Exclude<Mark, ''>; text: string };
type Token = { text: string; index: number };
type Segment = { text: string; mark: SegmentMark };
type MissingInsertion = { text: string; before: string; after: string };
type ResultPart = { label: string; referenceSegments: Segment[]; writtenSegments: Segment[] };
type LocalAnswer = Pick<AnswerEntry, 'id' | 'examType' | 'title' | 'answer' | 'createdAt'>;
type RecallEntry = { key: string; id: string; source: 'own' | 'library'; examType: ExamType; title: string; question?: string; answer: string; platformRefs: AnswerEntry['platformRefs'] };
type SavedFamiliarity = Record<string, { level: Familiarity; linkedKey?: string; taskId?: string; updatedAt: string }>;

const OWN_KEY = 'pte_recall_answers_v1';
const FAMILIARITY_KEY = 'pte_recall_familiarity_v1';
const TEMPLATE_KEY = 'pte_recall_templates_v1';
const steps = [
  { key: 'types', label: '选择题型' }, { key: 'choose', label: '选择文章' },
  { key: 'write', label: '开始默写' }, { key: 'result', label: '查看对比' },
] as const;
const typeNames = { WE: 'Write Essay · 议论文写作', SST: 'Summarize Spoken Text · 总结讲座' };
const filterLevel = ref<Familiarity | '全部' | '未练'>('全部');
const props = defineProps<{ data: StudyData; active: boolean; todayTaskIds: string[]; saveProgress: (next: StudyData) => boolean; reviewTarget: RecallReviewTarget | null }>();
function saveProgressChecked(next: StudyData) {
  if (!props.saveProgress(next)) throw new Error('无法暂存学习记录');
}

const emit = defineEmits<{ 'advance-review': []; 'return-review': [] }>();

function readJson<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; }
  catch { return fallback; }
}

const storedAnswers = readJson<unknown>(OWN_KEY, []);
const storedFamiliarity = readJson<unknown>(FAMILIARITY_KEY, {});
const storedTemplates = readJson<unknown>(TEMPLATE_KEY, {});
const ownAnswers = ref<LocalAnswer[]>(Array.isArray(storedAnswers) ? storedAnswers : []);
const familiarity = ref<SavedFamiliarity>(storedFamiliarity && typeof storedFamiliarity === 'object' && !Array.isArray(storedFamiliarity) ? storedFamiliarity as SavedFamiliarity : {});
const legacyTemplates = storedTemplates && typeof storedTemplates === 'object' && !Array.isArray(storedTemplates) ? storedTemplates as Record<string, unknown> : {};
const legacyCommon = (examType: TemplateType) => typeof legacyTemplates[`type:${examType}`] === 'string' ? legacyTemplates[`type:${examType}`] as string : '';
const templateDrafts = reactive<RecallTemplates>({
  WE: props.data.recallTemplates?.WE || legacyCommon('WE'),
  SST: props.data.recallTemplates?.SST || legacyCommon('SST'),
});
const templateDirty = reactive<Record<TemplateType, boolean>>({
  WE: !props.data.recallTemplates?.WE && !!legacyCommon('WE'),
  SST: !props.data.recallTemplates?.SST && !!legacyCommon('SST'),
});
const templateEditing = reactive<Record<TemplateType, boolean>>({
  WE: !props.data.recallTemplates?.WE,
  SST: !props.data.recallTemplates?.SST,
});
const templateTouched = reactive<Record<TemplateType, boolean>>({ WE: false, SST: false });
const templateSaveStatus = reactive<Record<TemplateType, string>>({
  WE: templateDirty.WE ? '检测到旧版仅保存在本机的模板，请点击保存模板以同步。' : '',
  SST: templateDirty.SST ? '检测到旧版仅保存在本机的模板，请点击保存模板以同步。' : '',
});
const templateSaveError = reactive<Record<TemplateType, boolean>>({ WE: false, SST: false });
const editingEntryTemplateKey = ref('');
const entryTemplateEditing = ref(false);
const entryTemplateDraft = ref('');
const entryTemplateStatus = ref('');
const entryTemplateError = ref(false);
const type = ref<ExamType>('WE');
const page = ref<HTMLElement | null>(null);
const view = ref<View>('types');
const search = ref('');
const current = ref<RecallEntry | null>(null);
const written = ref('');
const paragraphWritten = ref<Record<number, string>>({});
const selectedParagraphIndices = ref<number[]>([]);
const answerVisible = ref(false);
const answerViewCount = ref(0);
const checkCase = ref(true);
const compareNonTemplate = ref(false);
const resultMode = ref<'full' | 'slots'>('full');
const resultPartial = ref(false);
const resultScopeLabel = ref('全部段落');
const slotValues = ref<string[]>([]);
const slotBlankRefs = ref<(HTMLElement | null)[]>([]);
const slotEditorKey = ref(0);
const submitButtonRef = ref<HTMLButtonElement | null>(null);
const checkTimer = ref(true);
const AUTO_SAVE_MIN_SECONDS = 10;
const timerAccumulated = ref(0);
const timerStartedAt = ref<number | null>(null);
const clock = ref(Date.now());
const durationSeconds = ref(0);
const recordedTimeEntryId = ref('');
const lastRecordedEntry = ref<StudyTimeEntry | null>(null);
const timeSaveState = ref<'idle' | 'saved' | 'revoked' | 'too_short' | 'off' | 'error'>('idle');
const timeSaveMessage = ref('');
const selectedLevel = ref<Familiarity>('生');
const selectedLinkedKey = ref('');
const selectedTaskId = ref('');
const resultReady = ref(false);
const sessionSaved = ref(false);
const saveStatus = ref('');
const saveError = ref(false);
const assignmentDraft = reactive<Record<string, string>>({});
const assignmentStatus = ref('');
const resultParts = ref<ResultPart[]>([]);
const details = ref<Detail[]>([]);
let interval: number | undefined;

const recallTypes: TemplateType[] = ['WE', 'SST'];
const selectedTemplateType = computed<TemplateType | null>(() => type.value === 'WE' || type.value === 'SST' ? type.value : null);
const entries = computed<RecallEntry[]>(() => {
  const convert = (rows: Array<LocalAnswer | AnswerEntry>, source: RecallEntry['source']) => rows
    .filter((entry) => entry && typeof entry.examType === 'string' && recallTypes.some(key => key === entry.examType.toUpperCase()) && typeof entry.answer === 'string' && entry.answer.trim())
    .map((entry) => ({
      key: `${source}:${entry.id}`, id: entry.id, source,
      examType: entry.examType.toUpperCase(),
      title: entry.title || '未命名答案', question: 'question' in entry ? entry.question : undefined, answer: entry.answer,
      platformRefs: 'platformRefs' in entry ? entry.platformRefs : [],
    }));
  return [...convert(ownAnswers.value, 'own'), ...convert(props.data.answerEntries, 'library')];
});
const hasEntryTemplate = (entry: RecallEntry) => Boolean(props.data.recallEntryTemplates?.[entry.key]);
const activeTemplateSource = computed(() => current.value && hasEntryTemplate(current.value) ? '专属模板' : '通用模板');
const activeTemplate = computed(() => current.value?.examType === 'WE' || current.value?.examType === 'SST'
  ? props.data.recallEntryTemplates?.[current.value.key] || props.data.recallTemplates?.[current.value.examType] || '' : '');
const templatePreview = computed(() => {
  let index = 0;
  return activeTemplate.value.replace(/\*\*(【[^【】]*】)\*\*/g, '$1')
    .replace(/\{\{[^{}]*\}\}|【[^【】]*】/g, () => `【${++index}】`);
});
const templateMatch = computed(() => extractTemplateSlots(activeTemplate.value, current.value?.answer || ''));
const answerParagraphs = computed(() => splitAnswerParagraphs(current.value?.answer || ''));
const canSelectParagraphs = computed(() => !reviewAssignment.value && answerParagraphs.value.length > 1);
const isPartialPractice = computed(() =>
  canSelectParagraphs.value
  && selectedParagraphIndices.value.length > 0
  && selectedParagraphIndices.value.length < answerParagraphs.value.length,
);
const activeParagraphSet = computed(() => new Set(
  isPartialPractice.value ? selectedParagraphIndices.value : answerParagraphs.value.map((_, index) => index),
));
const activeParagraphIndices = computed(() =>
  answerParagraphs.value.map((_, index) => index).filter((index) => activeParagraphSet.value.has(index)),
);
const selectedScopeLabel = computed(() =>
  isPartialPractice.value ? `第 ${activeParagraphIndices.value.map((index) => index + 1).join('、')} 段` : '全部段落',
);
const templateParagraphMatch = computed(() => splitTemplateParagraphs(templateMatch.value, current.value?.answer || ''));
const partialTemplateError = computed(() =>
  isPartialPractice.value && compareNonTemplate.value && !templateMatch.value.error
    ? templateParagraphMatch.value.error
    : '',
);
const activeSlotIndices = computed(() => {
  if (templateMatch.value.error) return [];
  if (!isPartialPractice.value) return templateMatch.value.slots.map((_, index) => index);
  if (partialTemplateError.value) return [];
  return templateParagraphMatch.value.paragraphs
    .filter((para) => activeParagraphSet.value.has(para.index))
    .flatMap((para) => para.slots.map((slot) => slot.globalIndex));
});
const noPartialSlotsNotice = computed(() =>
  compareNonTemplate.value
  && isPartialPractice.value
  && !templateMatch.value.error
  && !partialTemplateError.value
  && activeSlotIndices.value.length === 0
    ? `所选${selectedScopeLabel.value}均为固定模板文字，没有需要填写的非模板空位；请多选其他段落或关闭“仅对比非模板部分”。`
    : '',
);
const activeTemplateError = computed(() => templateMatch.value.error || partialTemplateError.value || noPartialSlotsNotice.value);
const slotTextAll = computed(() =>
  activeSlotIndices.value.map((index) => slotValues.value[index] || '').join(' '),
);
const fullTextAll = computed(() =>
  isPartialPractice.value
    ? activeParagraphIndices.value.map((index) => paragraphWritten.value[index] || '').join(' ')
    : written.value,
);
const wordCount = computed(() => (compareNonTemplate.value ? slotTextAll.value : fullTextAll.value).trim().match(/\S+/g)?.length || 0);
const filledSlotCount = computed(() =>
  activeSlotIndices.value.filter((index) => Boolean((slotValues.value[index] || '').trim())).length,
);
const elapsedMs = computed(() => timerAccumulated.value + (timerStartedAt.value === null ? 0 : Math.max(0, clock.value - timerStartedAt.value)));
const timerText = computed(() => checkTimer.value ? formatDuration(Math.floor(elapsedMs.value / 1000)) : '已关闭');
const countByKind = computed(() => ({
  missing: details.value.filter((item) => item.kind === 'missing').length,
  wrong: details.value.filter((item) => item.kind === 'wrong').length,
  extra: details.value.filter((item) => item.kind === 'extra').length,
}));
const planItems = computed(() => props.data.tasks.flatMap(task => {
  const examType = task.name.trim().split(/\s+/)[0].toUpperCase();
  if (!recallTypes.some(type => type === examType)) return [];
  return task.subItems.map(item => ({
    key: `${task.id}:${item.id}`, taskId: task.id, subItemId: item.id,
    examType, platform: task.platform, title: item.title, level: item.familiarity,
    label: `${task.name} · ${task.platform} · ${item.title}`,
  }));
}));
const matches = computed(() => matchRecallEntries(entries.value, planItems.value));
const linkOptions = computed(() => planItems.value.filter(item => item.examType === current.value?.examType));
const reviewAssignment = computed(() => {
  const target = props.reviewTarget;
  if (!target) return null;
  const plan = (props.data.reviewPlans[target.date] || []).find((item) => item.id === target.planId && item.taskId === target.taskId);
  const task = props.data.tasks.find((item) => item.id === target.taskId);
  const item = task?.subItems.find((entry) => entry.id === target.subItemId);
  return plan && task && item && plan.subItemIds?.includes(item.id) ? { plan, task, item } : null;
});
const reviewEntries = computed(() => {
  const review = reviewAssignment.value;
  return review ? matches.value.answersByItem.get(`${review.task.id}:${review.item.id}`) ?? [] : [];
});
const reviewEntryKeys = computed(() => new Set(reviewEntries.value.map(entry => entry.key)));
const entryLevels = computed(() => {
  const ratings = new Map<string, Familiarity>();
  for (const entry of entries.value) {
    const saved = familiarity.value[entry.key];
    const candidates = matches.value.itemsFor(entry.key);
    const linked = candidates.length === 1 ? candidates[0] : candidates.find(item => item.key === saved?.linkedKey);
    const level = reviewEntryKeys.value.has(entry.key)
      ? reviewAssignment.value?.item.familiarity : linked?.level ?? saved?.level;
    if (isFamiliarity(level)) ratings.set(entry.key, level);
  }
  return ratings;
});
const typeSummaries = computed(() => recallTypes.map(key => {
  const rows = entries.value.filter(entry => entry.examType === key);
  const counts = levels.map(level => rows.filter(entry => entryLevels.value.get(entry.key) === level).length);
  return { key, counts, total: rows.length, unrated: rows.length - counts.reduce((sum, n) => sum + n, 0) };
}));
const currentLevel = computed(() => current.value && entryLevels.value.get(current.value.key));
const articles = computed(() => (reviewAssignment.value ? reviewEntries.value : entries.value)
  .filter(entry => entry.examType === type.value)
  .map(entry => ({ ...entry, level: entryLevels.value.get(entry.key) })));
const visibleEntries = computed(() => articles.value
  .filter(entry => filterLevel.value === '全部' || (entry.level || '未练') === filterLevel.value)
  .filter(entry => matchesRecallSearch(entry, search.value)));
function selectType(key: TemplateType) {
  if (type.value !== key) {
    current.value = null;
    resultReady.value = false;
    editingEntryTemplateKey.value = '';
  }
  type.value = key;
  search.value = '';
  filterLevel.value = '全部';
  goTo('choose');
}
const reviewRemainingCount = computed(() => reviewAssignment.value?.plan.subItemIds?.filter((id) => !reviewAssignment.value?.plan.completedSubItemIds?.includes(id)).length || 0);
function todayTasksForType(examType: string) {
  return props.data.tasks.filter((task) => props.todayTaskIds.includes(task.id)
    && (task.name.trim().toUpperCase() === examType
      || task.name.trim().toUpperCase().startsWith(`${examType} `)));
}
const matchingTodayTasks = computed(() => todayTasksForType(current.value?.examType || ''));
const recordedTimeEntry = computed(() =>
  recordedTimeEntryId.value ? props.data.studyTimeEntries.find((entry) => entry.id === recordedTimeEntryId.value) || null : null,
);
const unassignedRecallEntries = computed(() => props.data.studyTimeEntries.filter((entry) =>
  entry.date === todayIso() && !entry.taskId && entry.durationSeconds > 0
  && recallTypes.some(key => key === entry.examType.toUpperCase()) && entry.note.startsWith('默写检查：')));
function taskOptionLabel(task: StudyData['tasks'][number]) {
  const frequencyLabel = formatTaskFrequencies(task);
  const name = task.name.includes(frequencyLabel) ? task.name : `${task.name} ${frequencyLabel}`;
  return `${name} · ${task.platform}`;
}

function formatDuration(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}` : `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}
function pauseTimer() {
  if (timerStartedAt.value !== null) {
    timerAccumulated.value += Date.now() - timerStartedAt.value;
    timerStartedAt.value = null;
  }
  clock.value = Date.now();
}
function resumeTimer() {
  if (props.active && view.value === 'write' && checkTimer.value && timerStartedAt.value === null) {
    timerStartedAt.value = Date.now();
    clock.value = timerStartedAt.value;
  }
}
function goTo(next: View) {
  if (next === 'result' && !resultReady.value) return;
  if (next === 'write' && !current.value) return;
  if (view.value === 'write') pauseTimer();
  view.value = next;
  resumeTimer();
}
function resetSlotInputs() {
  slotValues.value = [];
  slotBlankRefs.value = [];
  slotEditorKey.value += 1;
}
function placeCaretAtEnd(el: HTMLElement, scroll = false) {
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const selection = window.getSelection();
  if (selection) {
    selection.removeAllRanges();
    selection.addRange(range);
  }
  if (scroll) el.scrollIntoView({ block: 'nearest' });
}
function focusFirstUnfilledSlot(scroll = false) {
  const active = activeSlotIndices.value;
  if (!active.length) return;
  const target = active.find((index) => !(slotValues.value[index] || '').trim()) ?? active[active.length - 1];
  const el = slotBlankRefs.value[target];
  if (el) placeCaretAtEnd(el, scroll);
}
async function selectAllParagraphs() {
  selectedParagraphIndices.value = [];
  resultReady.value = false;
  if (compareNonTemplate.value && !activeTemplateError.value) {
    await nextTick();
    focusFirstUnfilledSlot(true);
  }
}
async function toggleParagraph(index: number) {
  if (!canSelectParagraphs.value) return;
  const total = answerParagraphs.value.length;
  if (!isPartialPractice.value) {
    selectedParagraphIndices.value = [index];
  } else if (selectedParagraphIndices.value.includes(index)) {
    selectedParagraphIndices.value = selectedParagraphIndices.value.length === 1
      ? []
      : selectedParagraphIndices.value.filter((item) => item !== index);
  } else {
    const next = [...selectedParagraphIndices.value, index].sort((a, b) => a - b);
    selectedParagraphIndices.value = next.length >= total ? [] : next;
  }
  resultReady.value = false;
  if (compareNonTemplate.value && !activeTemplateError.value) {
    await nextTick();
    focusFirstUnfilledSlot(true);
  }
}
function setSlotBlankRef(index: number, el: unknown) {
  if (el instanceof HTMLElement) {
    slotBlankRefs.value[index] = el;
    const saved = slotValues.value[index] || '';
    if (document.activeElement !== el && el.textContent !== saved) el.textContent = saved;
  } else {
    slotBlankRefs.value[index] = null;
  }
}
function syncSlotValue(index: number, el: HTMLElement) {
  if (!el.textContent && el.innerHTML) el.textContent = '';
  const raw = el.textContent || '';
  const cleaned = raw.replace(/\u200B/g, '').replace(/[\r\n]+/g, ' ');
  if (cleaned !== raw) {
    el.textContent = cleaned;
    placeCaretAtEnd(el);
  }
  slotValues.value[index] = cleaned;
  resultReady.value = false;
}
function onSlotInput(index: number, event: Event) {
  const el = event.currentTarget as HTMLElement | null;
  if (el) syncSlotValue(index, el);
}
function onSlotKeydown(index: number, event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    return;
  }
  if (event.key === 'Tab') {
    const active = activeSlotIndices.value;
    const pos = active.indexOf(index);
    if (pos < 0) return;
    const nextPos = event.shiftKey ? pos - 1 : pos + 1;
    if (nextPos >= 0 && nextPos < active.length) {
      event.preventDefault();
      const target = slotBlankRefs.value[active[nextPos]];
      if (target) placeCaretAtEnd(target, true);
    } else if (!event.shiftKey && nextPos === active.length) {
      event.preventDefault();
      submitButtonRef.value?.focus();
    }
  }
}
function onSlotPaste(index: number, event: ClipboardEvent) {
  event.preventDefault();
  const el = event.currentTarget as HTMLElement | null;
  if (!el) return;
  const text = (event.clipboardData?.getData('text/plain') || '').replace(/[\r\n]+/g, ' ');
  const selection = window.getSelection();
  if (selection && selection.rangeCount > 0 && el.contains(selection.anchorNode)) {
    const range = selection.getRangeAt(0);
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  } else {
    el.textContent = (el.textContent || '') + text;
    placeCaretAtEnd(el);
  }
  syncSlotValue(index, el);
}
function onSlotEditorClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null;
  if (target?.closest('.recall-inline-blank')) return;
  focusFirstUnfilledSlot();
}
function startPractice(entry: RecallEntry, keepPartialSelection = false) {
  if (props.reviewTarget && !reviewEntryKeys.value.has(entry.key)) return;
  const keepMode = keepPartialSelection && current.value?.key === entry.key;
  current.value = entry;
  editingEntryTemplateKey.value = '';
  if (props.reviewTarget) checkTimer.value = true;
  written.value = '';
  paragraphWritten.value = {};
  if (!keepMode) {
    selectedParagraphIndices.value = [];
    compareNonTemplate.value = false;
  }
  answerVisible.value = false;
  answerViewCount.value = 0;
  resetSlotInputs();
  resultReady.value = false;
  resultPartial.value = false;
  resultScopeLabel.value = '全部段落';
  sessionSaved.value = false;
  durationSeconds.value = 0;
  recordedTimeEntryId.value = '';
  lastRecordedEntry.value = null;
  timeSaveState.value = 'idle';
  timeSaveMessage.value = '';
  timerAccumulated.value = 0;
  timerStartedAt.value = null;
  clock.value = Date.now();
  goTo('write');
  if (keepMode && compareNonTemplate.value && !activeTemplateError.value) {
    nextTick().then(() => focusFirstUnfilledSlot(true));
  }
}
function saveTemplate(examType: TemplateType) {
  if (!templateDirty[examType]) return true;
  try {
    saveProgressChecked({ ...props.data, recallTemplates: { ...props.data.recallTemplates, [examType]: templateDrafts[examType] } });
    templateDirty[examType] = false;
    templateTouched[examType] = false;
    templateEditing[examType] = !templateDrafts[examType].trim();
    templateSaveError[examType] = false;
    templateSaveStatus[examType] = '已保存到学习进度；云端同步状态请查看页面顶部。';
    delete legacyTemplates[`type:${examType}`];
    try { localStorage.setItem(TEMPLATE_KEY, JSON.stringify(legacyTemplates)); } catch { /* The synced progress already holds the template. */ }
    return true;
  } catch {
    templateSaveError[examType] = true;
    templateSaveStatus[examType] = '保存失败，请重试。';
    return false;
  }
}
function cancelTemplateEdit(examType: TemplateType) {
  templateDrafts[examType] = props.data.recallTemplates?.[examType] || '';
  templateDirty[examType] = false;
  templateTouched[examType] = false;
  templateEditing[examType] = !templateDrafts[examType].trim();
  templateSaveStatus[examType] = '';
  templateSaveError[examType] = false;
}
function beginTemplateEdit(examType: TemplateType) {
  templateEditing[examType] = true;
  templateSaveStatus[examType] = '';
}
function toggleEntryTemplateEditor(entry: RecallEntry) {
  if (editingEntryTemplateKey.value === entry.key) {
    editingEntryTemplateKey.value = '';
    return;
  }
  editingEntryTemplateKey.value = entry.key;
  entryTemplateDraft.value = props.data.recallEntryTemplates?.[entry.key] || '';
  entryTemplateEditing.value = !hasEntryTemplate(entry);
  entryTemplateStatus.value = '';
  entryTemplateError.value = false;
}
function saveEntryTemplate(entry: RecallEntry) {
  const template = entryTemplateDraft.value.trim();
  const match = extractTemplateSlots(template, entry.answer);
  if (match.error) {
    entryTemplateStatus.value = match.error;
    entryTemplateError.value = true;
    return;
  }
  try {
    saveProgressChecked({ ...props.data, recallEntryTemplates: { ...props.data.recallEntryTemplates, [entry.key]: template } });
    entryTemplateEditing.value = false;
    entryTemplateStatus.value = `已保存，识别到 ${match.slots.length} 处空位；这篇文章将优先使用专属模板。`;
    entryTemplateError.value = false;
  } catch {
    entryTemplateStatus.value = '保存失败，请重试。';
    entryTemplateError.value = true;
  }
}
function clearEntryTemplate(entry: RecallEntry) {
  try {
    const next = { ...props.data.recallEntryTemplates };
    delete next[entry.key];
    saveProgressChecked({ ...props.data, recallEntryTemplates: next });
    entryTemplateDraft.value = '';
    entryTemplateEditing.value = true;
    entryTemplateStatus.value = '已清除专属模板，这篇文章恢复使用通用模板。';
    entryTemplateError.value = false;
  } catch {
    entryTemplateStatus.value = '清除失败，请重试。';
    entryTemplateError.value = true;
  }
}
function cancelEntryTemplateEdit(entry: RecallEntry) {
  entryTemplateDraft.value = props.data.recallEntryTemplates?.[entry.key] || '';
  entryTemplateEditing.value = false;
  entryTemplateStatus.value = '';
  entryTemplateError.value = false;
}
function returnToTemplateEditor() {
  filterLevel.value = '全部';
  search.value = '';
  goTo('choose');
  if (current.value && hasEntryTemplate(current.value)) {
    if (editingEntryTemplateKey.value !== current.value.key) toggleEntryTemplateEditor(current.value);
    entryTemplateEditing.value = true;
  } else if (selectedTemplateType.value) beginTemplateEdit(selectedTemplateType.value);
}
function markTemplateEdited(examType: TemplateType) {
  templateDirty[examType] = true;
  templateTouched[examType] = true;
  templateSaveError[examType] = false;
  templateSaveStatus[examType] = '有未保存的修改，请点击“保存模板”。';
}
function toggleTimer() {
  pauseTimer();
  timerAccumulated.value = 0;
  recordedTimeEntryId.value = '';
  lastRecordedEntry.value = null;
  timeSaveState.value = 'idle';
  timeSaveMessage.value = '';
  resultReady.value = false;
  resumeTimer();
}
function toggleAnswer() {
  answerVisible.value = !answerVisible.value;
  if (answerVisible.value) {
    answerViewCount.value += 1;
    resultReady.value = false;
  }
}
watch(view, () => {
  if (props.active && page.value && page.value.getBoundingClientRect().top < 0) page.value.scrollIntoView();
}, { flush: 'post' });
watch(() => props.active, (active) => { if (active) resumeTimer(); else pauseTimer(); });
watch(() => props.reviewTarget, (target, previous) => {
  filterLevel.value = '全部';
  if (!target) {
    if (previous) { pauseTimer(); current.value = null; resultReady.value = false; view.value = 'types'; search.value = ''; }
    return;
  }
  const assignment = reviewAssignment.value;
  resultReady.value = false;
  if (!assignment) { pauseTimer(); current.value = null; view.value = 'choose'; return; }
  type.value = assignment.task.name.trim().split(/\s+/)[0].toUpperCase();
  search.value = '';
  if (reviewEntries.value.length === 1) startPractice(reviewEntries.value[0]);
  else { pauseTimer(); current.value = null; view.value = 'choose'; }
}, { immediate: true });
watch(() => props.data.recallTemplates, (templates) => {
  for (const examType of ['WE', 'SST'] as const) {
    const synced = templates?.[examType] || '';
    if (templateTouched[examType]) continue;
    if (synced || !templateDirty[examType]) {
      templateDrafts[examType] = synced;
      if (templateDirty[examType]) templateSaveStatus[examType] = '';
      templateDirty[examType] = false;
      templateEditing[examType] = !synced.trim();
    }
  }
}, { immediate: true });
watch(activeTemplate, (value) => {
  resetSlotInputs();
  resultReady.value = false;
  if (!value.trim()) compareNonTemplate.value = false;
});
watch(compareNonTemplate, async (enabled) => {
  if (!enabled || view.value !== 'write' || activeTemplateError.value) return;
  await nextTick();
  focusFirstUnfilledSlot(true);
});
watch(selectedLinkedKey, (key) => {
  const linkedTaskId = linkOptions.value.find((option) => option.key === key)?.taskId;
  if (linkedTaskId && matchingTodayTasks.value.some((task) => task.id === linkedTaskId)) {
    selectedTaskId.value = linkedTaskId;
    if (view.value === 'result' && recordedTimeEntry.value && !reviewAssignment.value) {
      updateRecordedTimeTask();
    }
  }
});
watch([selectedTaskId, selectedLinkedKey], () => {
  if (saveError.value) { saveError.value = false; saveStatus.value = '选择熟练度后，可保存本次练习。'; }
});
onMounted(() => { interval = window.setInterval(() => { if (timerStartedAt.value !== null) clock.value = Date.now(); }, 500); });
onBeforeUnmount(() => {
  pauseTimer();
  if (interval !== undefined) window.clearInterval(interval);
});

function tokenize(text: string): Token[] {
  return [...text.matchAll(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*|[^\s]/gu)]
    .map((match) => ({ text: match[0], index: match.index || 0 }));
}
function compare(reference: string, submitted: string, caseSensitive: boolean) {
  type IndexedDetail = Detail & { referenceIndex?: number };
  const left = tokenize(reference);
  const right = tokenize(submitted);
  if (left.length > 1000 || right.length > 1000) throw new Error('单篇内容过长，请控制在 1000 个词或符号以内。');
  const same = (a: string, b: string) => caseSensitive ? a === b : a.toLocaleLowerCase('en') === b.toLocaleLowerCase('en');
  const rows = Array.from({ length: left.length + 1 }, () => new Uint16Array(right.length + 1));
  for (let i = 0; i <= left.length; i++) rows[i][0] = i;
  for (let j = 0; j <= right.length; j++) rows[0][j] = j;
  for (let i = 1; i <= left.length; i++) for (let j = 1; j <= right.length; j++) {
    rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1,
      rows[i - 1][j - 1] + (same(left[i - 1].text, right[j - 1].text) ? 0 : 1));
  }
  const leftMarks: Mark[] = Array(left.length).fill('');
  const rightMarks: Mark[] = Array(right.length).fill('');
  const missingRanges = new Map<number, { start: number; end: number }>();
  const resultDetails: IndexedDetail[] = [];
  let i = left.length;
  let j = right.length;
  while (i || j) {
    if (i && j && same(left[i - 1].text, right[j - 1].text) && rows[i][j] === rows[i - 1][j - 1]) {
      // Keep repeated sentence marks beside matching words instead of matching the last mark first.
      const skipLaterMark = /[.!?。！？]/u.test(left[i - 1].text) && i > 1 && j > 1
        && !same(left[i - 2].text, right[j - 2].text) && rows[i][j] === rows[i - 1][j] + 1;
      if (!skipLaterMark) { i--; j--; continue; }
    }
    if (i && j && rows[i][j] === rows[i - 1][j - 1] + 1) {
      leftMarks[i - 1] = 'wrong'; rightMarks[j - 1] = 'wrong';
      resultDetails.push({ kind: 'wrong', text: `${right[j - 1].text} → ${left[i - 1].text}` }); i--; j--; continue;
    }
    if (i && rows[i][j] === rows[i - 1][j] + 1) {
      const referenceIndex = i - 1;
      leftMarks[referenceIndex] = 'missing';
      resultDetails.push({ kind: 'missing', text: left[referenceIndex].text, referenceIndex });
      missingRanges.set(j, { start: referenceIndex, end: missingRanges.get(j)?.end ?? referenceIndex });
      i--;
      continue;
    }
    rightMarks[j - 1] = 'extra'; resultDetails.push({ kind: 'extra', text: right[j - 1].text }); j--;
  }
  const groupedDetails: Detail[] = [];
  let missingStart = -1;
  let missingEnd = -1;
  const flushMissing = () => {
    if (missingStart < 0) return;
    const first = left[missingStart];
    const last = left[missingEnd];
    groupedDetails.push({ kind: 'missing', text: reference.slice(first.index, last.index + last.text.length) });
    missingStart = -1;
    missingEnd = -1;
  };
  for (const detail of resultDetails.reverse()) {
    if (detail.kind !== 'missing' || detail.referenceIndex === undefined) {
      flushMissing();
      groupedDetails.push({ kind: detail.kind, text: detail.text });
      continue;
    }
    const nextIndex = detail.referenceIndex;
    const previous = left[missingEnd];
    const between = previous && reference.slice(previous.index + previous.text.length, left[nextIndex].index);
    if (missingEnd >= 0 && (nextIndex !== missingEnd + 1 || (/[.!?。！？]/u.test(previous.text) && /\s/u.test(between)))) flushMissing();
    if (missingStart < 0) missingStart = nextIndex;
    missingEnd = nextIndex;
  }
  flushMissing();
  const missingInsertions = new Map<number, MissingInsertion>();
  for (const [position, { start, end }] of missingRanges) {
    const first = left[start];
    const last = left[end];
    const lastEnd = last.index + last.text.length;
    const previous = left[start - 1];
    const following = left[end + 1];
    missingInsertions.set(position, {
      text: reference.slice(first.index, lastEnd),
      before: previous ? reference.slice(previous.index + previous.text.length, first.index) : '',
      after: following ? reference.slice(lastEnd, following.index) : '',
    });
  }
  return { left, right, leftMarks, rightMarks, missingInsertions, details: groupedDetails, edits: resultDetails.length };
}
function makeSegments(source: string, tokens: Token[], marks: Mark[], insertions?: Map<number, MissingInsertion>): Segment[] {
  if (!tokens.length && !insertions?.size) return [{ text: '（未填写）', mark: '' }];
  const parts: Segment[] = [];
  let position = 0;
  function appendGap(index: number, nextPosition: number) {
    const gap = source.slice(position, nextPosition);
    const insertion = insertions?.get(index);
    if (!insertion) {
      if (gap) parts.push({ text: gap, mark: '' });
      return;
    }
    // Keep the submitted spacing after a missing punctuation mark, or before a missing word.
    const gapBefore = index > 0 && Boolean(insertion.before);
    const before = gapBefore ? gap || insertion.before : '';
    const after = (gapBefore ? '' : gap) || (index < tokens.length ? insertion.after : '');
    if (before) parts.push({ text: before, mark: '' });
    parts.push({ text: insertion.text, mark: 'missing' });
    if (after) parts.push({ text: after, mark: '' });
  }
  tokens.forEach((token, index) => {
    appendGap(index, token.index);
    parts.push({ text: token.text, mark: marks[index] });
    position = token.index + token.text.length;
  });
  appendGap(tokens.length, source.length);
  return parts;
}
function submitPractice() {
  if (!current.value) return;
  const reference = current.value.answer.trim();
  const submitted = written.value.trim();
  let edits = 0;
  let referenceLength = 0;
  function comparePart(expected: string, actual: string) {
    const diff = compare(expected, actual, checkCase.value);
    edits += diff.edits;
    referenceLength += diff.left.length;
    return diff;
  }
  const partial = isPartialPractice.value;
  const scope = selectedScopeLabel.value;
  try {
    if (compareNonTemplate.value) {
      const match = templateMatch.value;
      if (match.error) throw new Error(match.error);
      if (partialTemplateError.value) throw new Error(partialTemplateError.value);
      if (noPartialSlotsNotice.value) throw new Error(noPartialSlotsNotice.value);
      const referenceSegments: Segment[] = [];
      const writtenSegments: Segment[] = [];
      const slotDetails: Detail[] = [];
      if (partial) {
        const selectedParas = templateParagraphMatch.value.paragraphs.filter((para) => activeParagraphSet.value.has(para.index));
        selectedParas.forEach((para, order) => {
          if (order > 0) {
            referenceSegments.push({ text: '\n\n', mark: 'template' });
            writtenSegments.push({ text: '\n\n', mark: 'template' });
          }
          para.literals.forEach((literal, index) => {
            if (literal) {
              referenceSegments.push({ text: literal, mark: 'template' });
              writtenSegments.push({ text: literal, mark: 'template' });
            }
            const slot = para.slots[index];
            if (!slot) return;
            const text = (slotValues.value[slot.globalIndex] || '').trim();
            const result = comparePart(slot.reference, text);
            referenceSegments.push(...makeSegments(slot.reference, result.left, result.leftMarks));
            writtenSegments.push(...makeSegments(text, result.right, result.rightMarks, result.missingInsertions));
            slotDetails.push(...result.details.map((detail) => ({ ...detail, text: `${slot.label}：${detail.text}` })));
          });
        });
      } else {
        match.literals.forEach((literal, index) => {
          if (literal) {
            referenceSegments.push({ text: literal, mark: 'template' });
            writtenSegments.push({ text: literal, mark: 'template' });
          }
          const slot = match.slots[index];
          if (!slot) return;
          const text = (slotValues.value[index] || '').trim();
          const result = comparePart(slot.reference, text);
          referenceSegments.push(...makeSegments(slot.reference, result.left, result.leftMarks));
          writtenSegments.push(...makeSegments(text, result.right, result.rightMarks, result.missingInsertions));
          slotDetails.push(...result.details.map((detail) => ({ ...detail, text: `${slot.label}：${detail.text}` })));
        });
      }
      resultParts.value = [{ label: '', referenceSegments, writtenSegments }];
      details.value = slotDetails;
      resultMode.value = 'slots';
    } else if (partial) {
      const referenceSegments: Segment[] = [];
      const writtenSegments: Segment[] = [];
      const paraDetails: Detail[] = [];
      const indices = activeParagraphIndices.value;
      indices.forEach((pIdx, order) => {
        if (order > 0) {
          referenceSegments.push({ text: '\n\n', mark: '' });
          writtenSegments.push({ text: '\n\n', mark: '' });
        }
        const expected = answerParagraphs.value[pIdx] || '';
        const actual = (paragraphWritten.value[pIdx] || '').trim();
        const result = comparePart(expected, actual);
        referenceSegments.push(...makeSegments(expected, result.left, result.leftMarks));
        writtenSegments.push(...makeSegments(actual, result.right, result.rightMarks, result.missingInsertions));
        const prefix = indices.length > 1 ? `第 ${pIdx + 1} 段：` : '';
        paraDetails.push(...result.details.map((detail) => ({ ...detail, text: `${prefix}${detail.text}` })));
      });
      resultParts.value = [{ label: '', referenceSegments, writtenSegments }];
      details.value = paraDetails;
      resultMode.value = 'full';
    } else {
      const result = comparePart(reference, submitted);
      resultParts.value = [{ label: '', referenceSegments: makeSegments(reference, result.left, result.leftMarks), writtenSegments: makeSegments(submitted, result.right, result.rightMarks, result.missingInsertions) }];
      details.value = result.details;
      resultMode.value = 'full';
    }
  } catch (error) { alert(error instanceof Error ? error.message : '对比失败。'); return; }
  resultPartial.value = partial;
  resultScopeLabel.value = scope;
  answerVisible.value = false;
  pauseTimer();
  const submittedAt = new Date().toISOString();
  const addedSeconds = checkTimer.value ? Math.floor(timerAccumulated.value / 1000) : 0;
  selectedLevel.value = recommendFamiliarity(answerViewCount.value, edits, referenceLength);
  const candidates = matches.value.itemsFor(current.value.key);
  selectedLinkedKey.value = partial
    ? ''
    : reviewAssignment.value
      ? `${reviewAssignment.value.task.id}:${reviewAssignment.value.item.id}`
      : candidates.length === 1 ? candidates[0].key : '';
  const savedTaskId = familiarity.value[current.value.key]?.taskId;
  const linkedTaskId = linkOptions.value.find((option) => option.key === selectedLinkedKey.value)?.taskId;
  const candidateTaskId = candidates.length === 1 ? candidates[0].taskId : '';
  selectedTaskId.value = matchingTodayTasks.value.some((task) => task.id === linkedTaskId)
    ? linkedTaskId! : matchingTodayTasks.value.some((task) => task.id === savedTaskId)
      ? savedTaskId! : matchingTodayTasks.value.some((task) => task.id === candidateTaskId)
        ? candidateTaskId!
        : matchingTodayTasks.value.length === 1 ? matchingTodayTasks.value[0].id : '';
  autoRecordPracticeTime(submittedAt, addedSeconds, partial, scope);
  resultReady.value = true;
  sessionSaved.value = false;
  saveStatus.value = partial
    ? ''
    : reviewAssignment.value
      ? '确认熟练度后，保存以完成当前复习篇目。'
      : '选择熟练度后，可保存本次练习。';
  saveError.value = false;
  goTo('result');
}
function buildTimeEntry(seconds: number, savedAt: string, partial: boolean, scope: string): StudyTimeEntry | null {
  if (!current.value) return null;
  const review = reviewAssignment.value;
  const selectedTask = matchingTodayTasks.value.find((task) => task.id === selectedTaskId.value);
  const linked = review || partial ? null : linkOptions.value.find((item) => item.key === selectedLinkedKey.value);
  const timeTask = review?.task || selectedTask || props.data.tasks.find((task) => task.id === linked?.taskId);
  return {
    id: crypto.randomUUID(),
    date: todayIso(),
    taskId: timeTask?.id || '',
    reviewPlanId: review?.plan.id || '',
    taskName: timeTask ? taskOptionLabel(timeTask) : `${current.value.examType} 默写检查`,
    examType: current.value.examType,
    durationSeconds: seconds,
    timeType: review ? 'review' : 'main',
    source: 'timer',
    note: review
      ? `复习默写：${current.value.title}`
      : partial
        ? `默写检查：${current.value.title}（${scope}）`
        : `默写检查：${current.value.title}`,
    startAt: new Date(new Date(savedAt).getTime() - seconds * 1000).toISOString(),
    endAt: savedAt,
    createdAt: savedAt,
  };
}
function formatSavedTimeMessage(entry: StudyTimeEntry) {
  const base = `已自动记录 ${formatDuration(entry.durationSeconds)} 用时`;
  if (entry.taskId) return `${base}，归属「${entry.taskName}」。`;
  return matchingTodayTasks.value.length > 0
    ? `${base}，暂计入题型统计（可在下方选择归属的今日任务）。`
    : `${base}，已计入题型统计。`;
}
function autoRecordPracticeTime(submittedAt: string, addedSeconds: number, partial: boolean, scope: string) {
  const existing = recordedTimeEntry.value;
  if (!checkTimer.value) {
    if (!existing) {
      durationSeconds.value = 0;
      timeSaveState.value = 'off';
      timeSaveMessage.value = '本次未开启默写计时。';
    }
    return;
  }
  if (existing) {
    if (addedSeconds > 0) {
      const updated: StudyTimeEntry = {
        ...existing,
        durationSeconds: existing.durationSeconds + addedSeconds,
        endAt: submittedAt,
        note: reviewAssignment.value
          ? `复习默写：${current.value?.title || ''}`
          : partial
            ? `默写检查：${current.value?.title || ''}（${scope}）`
            : `默写检查：${current.value?.title || ''}`,
      };
      try {
        saveProgressChecked({
          ...props.data,
          studyTimeEntries: props.data.studyTimeEntries.map((item) => item.id === existing.id ? updated : item),
        });
        timerAccumulated.value = 0;
        durationSeconds.value = updated.durationSeconds;
        lastRecordedEntry.value = updated;
        timeSaveState.value = 'saved';
        timeSaveMessage.value = formatSavedTimeMessage(updated);
      } catch {
        timeSaveState.value = 'error';
        timeSaveMessage.value = '新增用时未能暂存，请稍后重试。';
      }
    } else {
      durationSeconds.value = existing.durationSeconds;
    }
    return;
  }
  if (timeSaveState.value === 'revoked' && addedSeconds <= AUTO_SAVE_MIN_SECONDS) {
    return;
  }
  if (addedSeconds <= AUTO_SAVE_MIN_SECONDS) {
    durationSeconds.value = addedSeconds;
    timeSaveState.value = 'too_short';
    timeSaveMessage.value = addedSeconds > 0
      ? `本次用时 ${formatDuration(addedSeconds)}，未超过 ${AUTO_SAVE_MIN_SECONDS} 秒，未自动记录。`
      : `本次用时未超过 ${AUTO_SAVE_MIN_SECONDS} 秒，未自动记录。`;
    return;
  }
  const entry = buildTimeEntry(addedSeconds, submittedAt, partial, scope);
  if (!entry) return;
  try {
    saveProgressChecked({ ...props.data, studyTimeEntries: [...props.data.studyTimeEntries, entry] });
    recordedTimeEntryId.value = entry.id;
    lastRecordedEntry.value = entry;
    durationSeconds.value = addedSeconds;
    timerAccumulated.value = 0;
    timeSaveState.value = 'saved';
    timeSaveMessage.value = formatSavedTimeMessage(entry);
  } catch {
    lastRecordedEntry.value = entry;
    durationSeconds.value = addedSeconds;
    timeSaveState.value = 'error';
    timeSaveMessage.value = '未能自动暂存本次用时，请确认云端同步就绪后点击重试。';
  }
}
function revokeRecordedTime() {
  const entry = recordedTimeEntry.value;
  if (!entry) return;
  try {
    saveProgressChecked({
      ...props.data,
      studyTimeEntries: props.data.studyTimeEntries.filter((item) => item.id !== entry.id),
    });
    lastRecordedEntry.value = entry;
    recordedTimeEntryId.value = '';
    timeSaveState.value = 'revoked';
    timeSaveMessage.value = `已撤回本次 ${formatDuration(entry.durationSeconds)} 用时。`;
  } catch {
    timeSaveState.value = 'error';
    timeSaveMessage.value = '撤回失败，请检查存储空间或同步状态后重试。';
  }
}
function restoreRecordedTime() {
  const base = lastRecordedEntry.value;
  if (!base || recordedTimeEntry.value) return;
  const review = reviewAssignment.value;
  const selectedTask = matchingTodayTasks.value.find((task) => task.id === selectedTaskId.value);
  const task = review?.task || selectedTask;
  const restored: StudyTimeEntry = {
    ...base,
    id: crypto.randomUUID(),
    taskId: task?.id || '',
    taskName: task ? taskOptionLabel(task) : `${base.examType} 默写检查`,
  };
  try {
    saveProgressChecked({ ...props.data, studyTimeEntries: [...props.data.studyTimeEntries, restored] });
    recordedTimeEntryId.value = restored.id;
    lastRecordedEntry.value = restored;
    durationSeconds.value = restored.durationSeconds;
    timerAccumulated.value = 0;
    timeSaveState.value = 'saved';
    timeSaveMessage.value = formatSavedTimeMessage(restored);
  } catch {
    timeSaveState.value = 'error';
    timeSaveMessage.value = '记录失败，请检查存储空间或同步状态后重试。';
  }
}
function updateRecordedTimeTask() {
  const entry = recordedTimeEntry.value;
  if (!entry || reviewAssignment.value) return;
  const task = matchingTodayTasks.value.find((item) => item.id === selectedTaskId.value);
  if (!task || entry.taskId === task.id) return;
  const updated: StudyTimeEntry = { ...entry, taskId: task.id, taskName: taskOptionLabel(task) };
  try {
    saveProgressChecked({
      ...props.data,
      studyTimeEntries: props.data.studyTimeEntries.map((item) => item.id === entry.id ? updated : item),
    });
    lastRecordedEntry.value = updated;
    timeSaveState.value = 'saved';
    timeSaveMessage.value = `已将 ${formatDuration(updated.durationSeconds)} 用时归属到「${taskOptionLabel(task)}」。`;
  } catch {
    timeSaveState.value = 'error';
    timeSaveMessage.value = '更新用时归属失败，请重试。';
  }
}
function saveSession() {
  if (!current.value || sessionSaved.value || resultPartial.value) return;
  const savedAt = new Date().toISOString();
  const selectedTask = matchingTodayTasks.value.find((task) => task.id === selectedTaskId.value);
  const review = reviewAssignment.value;
  const linked = review ? null : linkOptions.value.find((item) => item.key === selectedLinkedKey.value);
  const level = selectedLevel.value;
  if (props.reviewTarget && !review) {
    saveStatus.value = '这条复习计划或篇目已不存在，请返回今日任务重新选择。';
    saveError.value = true;
    return;
  }
  if (!review && matchingTodayTasks.value.some((task) => task.trackingMode === 'itemized' && task.subItems.length > 0) && !linked) {
    saveStatus.value = '请先选择对应的计划篇目，保存后会同步完成状态和熟练度。';
    saveError.value = true;
    return;
  }
  if (!review && linked && matchingTodayTasks.value.some((task) => task.trackingMode === 'itemized') && !props.todayTaskIds.includes(linked.taskId)) {
    saveStatus.value = '请选择当前今日任务中的篇目，避免把默写结果记到其他任务。';
    saveError.value = true;
    return;
  }
  if (!review && recordedTimeEntry.value && linked && selectedTask && linked.taskId !== selectedTask.id) {
    saveStatus.value = '用时归属任务与计划篇目不一致，请选择对应的今日任务。';
    saveError.value = true;
    return;
  }
  if (review?.plan.completedSubItemIds?.includes(review.item.id)) {
    saveStatus.value = '这篇复习已完成，请返回复习任务选择下一篇。';
    saveError.value = true;
    return;
  }
  try {
    let next: StudyData = props.data;
    if (review) {
      const completedSubItemIds = [...new Set([...(review.plan.completedSubItemIds || []), review.item.id])];
      const updatedPlan = { ...review.plan, completedSubItemIds, completed: completedSubItemIds.length };
      const date = todayIso();
      next = {
        ...next,
        tasks: next.tasks.map((task) => task.id === review.task.id ? {
          ...task, subItems: task.subItems.map((item) => item.id === review.item.id ? { ...item, familiarity: level } : item),
        } : task),
        reviewPlans: { ...next.reviewPlans, [props.reviewTarget!.date]: next.reviewPlans[props.reviewTarget!.date].map((plan) => plan.id === review.plan.id ? updatedPlan : plan) },
        reviewLogs: { ...next.reviewLogs, [date]: [...(next.reviewLogs[date] || []), {
          id: crypto.randomUUID(), reviewPlanId: review.plan.id, taskId: review.task.id, taskName: review.task.name, amount: 1,
          subItemId: review.item.id, subItemTitle: review.item.title, createdAt: savedAt,
        }] },
      };
    } else if (linked) {
      const task = next.tasks.find((item) => item.id === linked.taskId);
      const subItem = task?.subItems.find((item) => item.id === linked.subItemId);
      if (!task || !subItem) throw new Error('关联篇目已不存在');
      const date = todayIso();
      const newlyCompleted = subItem.status !== 'done';
      const subItems = task.subItems.map((item) => item.id === linked.subItemId ? {
        ...item, familiarity: level,
        status: newlyCompleted ? 'done' as const : item.status,
        completedDate: newlyCompleted ? date : item.completedDate,
        round: newlyCompleted ? Math.max(1, item.round || 0) : item.round,
      } : item);
      next = { ...next, tasks: next.tasks.map((item) => item.id === task.id ? { ...task, subItems } : item) };
      if (newlyCompleted) {
        const logs = next.dailyLogs[date] || [];
        const subItemIds = subItems.filter((item) => item.completedDate === date).map((item) => item.id);
        next = { ...next, dailyLogs: { ...next.dailyLogs, [date]: [
          ...logs.filter((entry) => !isCurrentTaskProgressLog(task, entry)),
          { taskId: task.id, count: subItemIds.length, subItemIds, progressCycle: task.progressCycle || 0 },
        ] } };
      }
    }
    const recorded = recordedTimeEntry.value;
    const targetTask = review?.task || selectedTask || (linked ? next.tasks.find((task) => task.id === linked.taskId) : undefined);
    if (recorded && targetTask && recorded.taskId !== targetTask.id) {
      const updatedEntry: StudyTimeEntry = { ...recorded, taskId: targetTask.id, taskName: taskOptionLabel(targetTask) };
      next = {
        ...next,
        studyTimeEntries: next.studyTimeEntries.map((item) => item.id === recorded.id ? updatedEntry : item),
      };
      lastRecordedEntry.value = updatedEntry;
      timeSaveMessage.value = formatSavedTimeMessage(updatedEntry);
    }
    if (next !== props.data) saveProgressChecked(next);
    const updated = { ...familiarity.value, [current.value.key]: {
      level, linkedKey: review ? `${review.task.id}:${review.item.id}` : linked?.key || '',
      taskId: review?.task.id || selectedTask?.id || linked?.taskId || '', updatedAt: savedAt,
    } };
    try { localStorage.setItem(FAMILIARITY_KEY, JSON.stringify(updated)); } catch { /* The study progress already holds the linked familiarity. */ }
    familiarity.value = updated;
    sessionSaved.value = true;
    saveStatus.value = review
      ? '本篇复习已完成并更新熟练度。'
      : linked
        ? `计划篇目已${props.data.tasks.find((task) => task.id === linked.taskId)?.subItems.find((item) => item.id === linked.subItemId)?.status === 'done' ? '更新熟练度' : '标为完成并更新熟练度'}。`
        : '本篇熟练度已保存。';
    saveError.value = false;
  } catch {
    saveStatus.value = '保存失败，请检查浏览器存储空间后重试。';
    saveError.value = true;
  }
}
function assignExistingTime(entry: StudyTimeEntry) {
  const task = todayTasksForType(entry.examType.toUpperCase()).find((item) => item.id === assignmentDraft[entry.id]);
  if (!task) { assignmentStatus.value = '请先选择对应的今日任务。'; return; }
  try {
    saveProgressChecked({
      ...props.data,
      studyTimeEntries: props.data.studyTimeEntries.map((item) => item.id === entry.id
        ? { ...item, taskId: task.id, taskName: taskOptionLabel(task) } : item),
    });
    assignmentStatus.value = `已将用时归属到「${taskOptionLabel(task)}」。`;
  } catch { assignmentStatus.value = '归属失败，请检查浏览器存储空间后重试。'; }
}
</script>

<template>
  <section ref="page" class="page recall-page">
    <div class="recall-header">
      <div><h2>背诵型默写检查</h2><p>从答案库选择一篇答案，遮住原文默写，提交后查看遗漏与错误。</p></div>
      <span class="recall-source">已读取现有答案库</span>
    </div>
    <div v-if="reviewAssignment" class="recall-review-context" role="status">
      <strong>复习默写：{{ reviewAssignment.item.title }}</strong>
      <span>保存后会完成这篇复习、记录复习用时并更新计划篇目的熟练度。</span>
    </div>
    <button v-if="reviewTarget && view !== 'result'" type="button" class="recall-text review-back" @click="emit('return-review')">← 返回今日任务</button>
    <div class="recall-steps" aria-label="默写流程">
      <button v-for="(step, index) in steps" :key="step.key" type="button" :aria-current="view === step.key ? 'step' : undefined"
        :disabled="(step.key === 'types' && !!reviewTarget) || (step.key === 'choose' && view === 'types' && !current) || (step.key === 'write' && !current) || (step.key === 'result' && !resultReady)"
        @click="goTo(step.key)">
        <span>{{ index + 1 }}</span>{{ step.label }}
      </button>
    </div>

    <section v-if="view === 'types'" class="recall-card recall-types">
      <h3>选择要默写的题型</h3>
      <div class="type-grid">
        <button v-for="summary in typeSummaries" :key="summary.key" class="type-card" :class="{ sst: summary.key === 'SST' }" type="button" @click="selectType(summary.key)">
          <span class="type-heading">
            <span class="recall-badge" :class="{ sst: summary.key === 'SST' }">{{ summary.key }}</span>
            <span><strong>{{ typeNames[summary.key] }}</strong>
              <small>共 {{ summary.total }} 篇可默写 · 通用模板{{ data.recallTemplates[summary.key]?.trim() ? '已启用' : '未设置' }}</small>
            </span>
            <span class="type-enter">进入选题 <ArrowRight :size="14" /></span>
          </span>
          <span class="level-bar" aria-hidden="true">
            <i v-for="(count, i) in summary.counts" :key="i" :style="{ flexGrow: count }" />
            <i :style="{ flexGrow: summary.unrated }" />
          </span>
          <span class="type-counts">
            <span v-for="(level, i) in levels" :key="level"><FamiliarityPill :value="level" />{{ summary.counts[i] }}</span>
            <span v-if="summary.unrated">未练 {{ summary.unrated }}</span>
          </span>
        </button>
      </div>
    </section>

    <div v-else-if="view === 'choose'" class="recall-card recall-choose">
      <div class="recall-section-head">
        <button v-if="!reviewTarget" type="button" class="recall-text" @click="goTo('types')"><ArrowLeft :size="15" />换题型</button>
        <span class="recall-badge" :class="{ sst: type === 'SST' }">{{ type }}</span>
        <h3>选择一篇文章</h3><p>答案内容统一在答案库维护，旧版本地答案仍可只读默写。</p>
      </div>
      <div v-if="selectedTemplateType && !templateEditing[selectedTemplateType] && data.recallTemplates[selectedTemplateType]?.trim()" class="template-summary">
        <strong>{{ type }} 通用模板已启用</strong>
        <span :title="data.recallTemplates[selectedTemplateType]">{{ data.recallTemplates[selectedTemplateType] }}</span>
        <button type="button" class="recall-secondary" @click="beginTemplateEdit(selectedTemplateType)">展开编辑</button>
      </div>
      <div v-else-if="selectedTemplateType" class="recall-template-setup">
        <h4>{{ type }} 通用默写模板</h4>
        <p>保留完整的固定文字，把需要默写的内容写成 <code>【】</code>。例如 <code>Nowadays, the topic of 【】 has become a widely discussed issue.</code>。未设置专属模板的 {{ type }} 文章使用此模板；练习时关闭“仅对比非模板部分”即可校验全文。</p>
        <label :for="`recall-template-${type}`">{{ type }} 通用模板</label>
        <textarea :id="`recall-template-${type}`" v-model="templateDrafts[selectedTemplateType]" :placeholder="`粘贴 ${type} 通用模板；不使用模板可留空`" spellcheck="false" @input="markTemplateEdited(selectedTemplateType)"></textarea>
        <div class="recall-template-save-foot">
          <span :class="{ error: templateSaveError[selectedTemplateType], pending: templateDirty[selectedTemplateType] && !templateSaveError[selectedTemplateType] }" role="status">
            {{ templateSaveStatus[selectedTemplateType] || '保存后随学习进度同步。清空内容并保存即可移除模板。' }}
          </span>
          <div class="recall-entry-template-actions">
            <button class="recall-text" type="button" @click="cancelTemplateEdit(selectedTemplateType)">取消编辑</button>
            <button class="recall-secondary" type="button" :disabled="!templateDirty[selectedTemplateType]" @click="saveTemplate(selectedTemplateType)">保存模板</button>
          </div>
        </div>
      </div>
      <div class="recall-toolbar">
        <label><Search :size="16" aria-hidden="true" /><input v-model="search" type="search" placeholder="搜索标题、题号、题目或答案内容" aria-label="搜索答案"></label>
        <div class="level-filters" aria-label="熟练度筛选">
          <button type="button" :aria-pressed="filterLevel === '全部'" @click="filterLevel = '全部'">全部</button>
          <button v-for="level in levels" :key="level" type="button" :aria-pressed="filterLevel === level" @click="filterLevel = level"><FamiliarityPill :value="level" /></button>
          <button v-if="filterLevel === '未练' || articles.some(item => !item.level)" type="button" :aria-pressed="filterLevel === '未练'" @click="filterLevel = '未练'">未练</button>
        </div>
        <span>共 {{ visibleEntries.length }} 篇</span>
      </div>
      <p v-if="reviewEntries.length > 1" role="status">有多篇答案匹配当前复习篇目，请核对题号和内容后选择。</p>
      <div v-if="visibleEntries.length" class="recall-list">
        <article v-for="entry in visibleEntries" :key="entry.key" class="recall-entry">
          <div class="recall-entry-title">
            <strong>{{ entry.title }}</strong>
            <FamiliarityPill v-if="entry.level" :value="entry.level" /><span v-else class="unrated">未练</span>
          </div>
          <p v-if="entry.question" class="recall-preview" :title="entry.question">题目：{{ entry.question }}</p>
          <p class="recall-preview">{{ entry.answer.replace(/\s+/g, ' ').slice(0, 125) }}</p>
          <div class="entry-meta">
            <span v-if="entry.source === 'own'">旧版本地答案 · 只读</span>
            <span v-else-if="!entry.platformRefs.length">答案库</span>
            <span v-for="(source, index) in entry.platformRefs" :key="index">{{ source.platform }}{{ source.questionNumber ? ' #' + source.questionNumber : '' }}</span>
            <span class="recall-template-tag">{{ hasEntryTemplate(entry) ? '专属模板' : selectedTemplateType && data.recallTemplates[selectedTemplateType]?.trim() ? '通用模板' : '未设置模板' }}</span>
          </div>
          <div class="recall-entry-actions"><button v-if="entry.examType === 'WE' || entry.examType === 'SST'" class="recall-secondary" type="button" :aria-expanded="editingEntryTemplateKey === entry.key" @click="toggleEntryTemplateEditor(entry)">{{ hasEntryTemplate(entry) ? '查看专属模板' : '设置专属模板' }}</button><button class="recall-primary" type="button" @click="startPractice(entry)">开始默写</button></div>
          <div v-if="editingEntryTemplateKey === entry.key" class="recall-entry-template-editor">
            <label :for="`recall-entry-template-${entry.key}`">{{ entry.title }} · 专属默写模板</label>
            <p>仅对这篇文章生效。保留与标准答案一致的固定文字，用 <code>【】</code> 标出默写内容；清除后恢复使用 {{ entry.examType }} 通用模板。</p>
            <textarea :id="`recall-entry-template-${entry.key}`" v-model="entryTemplateDraft" :readonly="!entryTemplateEditing" placeholder="粘贴这篇文章的完整模板，并用【】标出空位" spellcheck="false" @input="entryTemplateStatus = ''; entryTemplateError = false"></textarea>
            <div class="recall-template-save-foot"><span :class="{ error: entryTemplateError }" role="status">{{ entryTemplateStatus || (entryTemplateEditing ? '保存前会检查模板与这篇标准答案是否匹配。' : '模板已保存，点击“编辑模板”后可修改。') }}</span><div class="recall-entry-template-actions"><button v-if="hasEntryTemplate(entry)" class="recall-text danger" type="button" @click="clearEntryTemplate(entry)">清除专属模板</button><button v-if="!entryTemplateEditing" class="recall-secondary" type="button" @click="entryTemplateEditing = true; entryTemplateStatus = ''">编辑模板</button><template v-else><button v-if="hasEntryTemplate(entry)" class="recall-text" type="button" @click="cancelEntryTemplateEdit(entry)">取消编辑</button><button class="recall-secondary" type="button" :disabled="!entryTemplateDraft.trim() || entryTemplateDraft.trim() === (data.recallEntryTemplates?.[entry.key] || '')" @click="saveEntryTemplate(entry)">保存专属模板</button></template></div></div>
          </div>
        </article>
      </div>
      <div v-else class="recall-empty">{{ reviewAssignment && !reviewEntries.length ? `未找到匹配的 ${type} 答案，请核对答案库中的${reviewAssignment.task.platform}题号和标题。` : '没有匹配的文章，请调整筛选条件或在答案库录入答案。' }}</div>
      <section v-if="unassignedRecallEntries.length" class="recall-unassigned">
        <h3>待归属的默写用时</h3>
        <p>今天已保存的这些用时还没有对应任务。选择平台后，可补到“今日任务”的相应行。</p>
        <div v-for="entry in unassignedRecallEntries" :key="entry.id" class="recall-unassigned-row">
          <span>{{ entry.examType }} · {{ entry.note.slice('默写检查：'.length) }} · {{ formatDuration(entry.durationSeconds) }}</span>
          <template v-if="todayTasksForType(entry.examType.toUpperCase()).length">
            <select v-model="assignmentDraft[entry.id]" :aria-label="`为${entry.note}选择今日任务`">
              <option value="">请选择今日任务</option>
              <option v-for="task in todayTasksForType(entry.examType.toUpperCase())" :key="task.id" :value="task.id">{{ taskOptionLabel(task) }}</option>
            </select>
            <button class="recall-secondary" type="button" @click="assignExistingTime(entry)">确认归属</button>
          </template>
          <small v-else>今日暂无对应题型任务</small>
        </div>
        <p v-if="assignmentStatus" class="recall-assignment-status" role="status">{{ assignmentStatus }}</p>
      </section>
    </div>

    <div v-else-if="view === 'write' && current" class="recall-practice-grid">
      <div class="recall-card recall-practice">
        <div class="recall-practice-title">
          <span class="recall-badge" :class="{ sst: current.examType === 'SST' }">{{ current.examType }}</span>
          <h3 :title="current.title">{{ current.title }}</h3>
          <FamiliarityPill v-if="currentLevel" :value="currentLevel" /><span v-else class="unrated">未练</span>
          <span class="recall-clock"><Clock :size="14" />{{ timerText }}</span>
          <span>{{ wordCount }} 词</span>
        </div>
        <p v-if="current.question" class="recall-prompt">题目：{{ current.question }}</p>
        <div class="recall-options">
          <label class="recall-switch" :title="activeTemplate.trim() ? '在模板空位中直接填写非模板内容' : '请先在选择文章时设置模板'">
            <input v-model="compareNonTemplate" type="checkbox" role="switch" :disabled="!activeTemplate.trim()" @change="resultReady = false"><span class="track"></span>仅对比非模板部分
          </label>
          <label class="recall-switch" title="关闭后忽略大小写，仍检查单词与标点">
            <input v-model="checkCase" type="checkbox" role="switch" @change="resultReady = false"><span class="track"></span>验证大小写
          </label>
          <label class="recall-switch">
            <input v-model="checkTimer" type="checkbox" role="switch" :disabled="Boolean(reviewAssignment)" @change="toggleTimer"><span class="track"></span>默写计时
          </label>
          <button type="button" aria-controls="recall-answer-preview" :aria-expanded="answerVisible" @click="toggleAnswer">
            <EyeOff v-if="answerVisible" :size="15" /><Eye v-else :size="15" />
            {{ answerVisible ? '收起标准答案' : '偷看标准答案' }} (已查看 {{ answerViewCount }} 次)
          </button>
        </div>
        <div v-if="canSelectParagraphs" class="recall-paragraph-bar" role="group" aria-label="选择练习段落">
          <span class="recall-paragraph-label">练习范围：</span>
          <button type="button" class="recall-para-pill" :aria-pressed="!isPartialPractice" @click="selectAllParagraphs">全部</button>
          <button
            v-for="(_, index) in answerParagraphs"
            :key="index"
            type="button"
            class="recall-para-pill"
            :aria-pressed="isPartialPractice && activeParagraphSet.has(index)"
            @click="toggleParagraph(index)"
          >
            第 {{ index + 1 }} 段
          </button>
          <span v-if="isPartialPractice" class="recall-para-note">局部强化 · 仅记录用时，不更新熟练度</span>
        </div>
        <div v-show="answerVisible" id="recall-answer-preview" class="recall-answer-preview" role="region" aria-label="标准答案">
          <div class="recall-answer-preview-head">
            <strong>标准答案</strong>
            <span v-if="isPartialPractice">已高亮当前练习的{{ selectedScopeLabel }}，其余段落淡化显示</span>
          </div>
          <div v-if="isPartialPractice" class="recall-answer-para-list">
            <div
              v-for="(paragraph, index) in answerParagraphs"
              :key="index"
              class="recall-answer-para-item"
              :class="activeParagraphSet.has(index) ? 'is-highlighted' : 'is-dimmed'"
            >
              <span class="recall-answer-para-badge">{{ activeParagraphSet.has(index) ? `第 ${index + 1} 段 · 练习中` : `第 ${index + 1} 段` }}</span>
              <span>{{ paragraph }}</span>
            </div>
          </div>
          <p v-else>{{ current.answer }}</p>
        </div>
        <template v-if="compareNonTemplate">
          <p class="recall-template-status" :class="{ error: Boolean(activeTemplateError) }" role="status">
            {{
              activeTemplateError
                || (isPartialPractice
                  ? `已选中${selectedScopeLabel}（共 ${activeSlotIndices.length} 处空位）；其余段落已以淡灰只读显示，按 Tab 仅在所选段落空位间切换。`
                  : `已载入${activeTemplateSource}，共 ${templateMatch.slots.length} 处空位；直接点击空白下划线填写，按 Tab 切换到下一处。`)
            }}
          </p>
          <button v-if="templateMatch.error || partialTemplateError" class="recall-secondary" type="button" @click="returnToTemplateEditor">返回第二步修改{{ activeTemplateSource }}</button>
          <div v-if="!activeTemplateError" class="recall-slot-editor">
            <div class="recall-editor-head">
              <span class="recall-inline-heading" @click="focusFirstUnfilledSlot(true)">在模板空白下划线处填写非模板内容</span>
              <span>已填 {{ filledSlotCount }} / {{ activeSlotIndices.length }} 处</span>
            </div>
            <div :key="`${current.key}-${slotEditorKey}`" class="recall-inline-editor" role="group" aria-label="模板填空编辑区" aria-describedby="recall-slot-hint" @click="onSlotEditorClick">
              <template v-if="isPartialPractice">
                <div
                  v-for="para in templateParagraphMatch.paragraphs"
                  :key="para.index"
                  class="recall-inline-para"
                  :class="{ 'is-readonly': !activeParagraphSet.has(para.index) }"
                >
                  <template v-if="!activeParagraphSet.has(para.index)">{{ para.answer }}</template>
                  <template v-else>
                    <template v-for="(literal, idx) in para.literals" :key="idx">
                      <span v-if="literal" class="recall-inline-literal">{{ literal }}</span>
                      <span
                        v-if="idx < para.slots.length"
                        :ref="(el) => setSlotBlankRef(para.slots[idx].globalIndex, el)"
                        class="recall-inline-blank"
                        :class="{ 'is-empty': !(slotValues[para.slots[idx].globalIndex] || '').length }"
                        contenteditable="true"
                        spellcheck="false"
                        role="textbox"
                        :aria-label="`第 ${para.index + 1} 段第 ${idx + 1} 处空位`"
                        @input="onSlotInput(para.slots[idx].globalIndex, $event)"
                        @keydown="onSlotKeydown(para.slots[idx].globalIndex, $event)"
                        @paste="onSlotPaste(para.slots[idx].globalIndex, $event)"
                      ></span>
                    </template>
                  </template>
                </div>
              </template>
              <template v-else>
                <template v-for="(literal, index) in templateMatch.literals" :key="index">
                  <span v-if="literal" class="recall-inline-literal">{{ literal }}</span>
                  <span
                    v-if="index < templateMatch.slots.length"
                    :ref="(el) => setSlotBlankRef(index, el)"
                    class="recall-inline-blank"
                    :class="{ 'is-empty': !(slotValues[index] || '').length }"
                    contenteditable="true"
                    spellcheck="false"
                    role="textbox"
                    :aria-label="`第 ${index + 1} 处空位`"
                    @input="onSlotInput(index, $event)"
                    @keydown="onSlotKeydown(index, $event)"
                    @paste="onSlotPaste(index, $event)"
                  ></span>
                </template>
              </template>
            </div>
            <p id="recall-slot-hint">按 <kbd class="recall-kbd">Tab</kbd> 下一空 · <kbd class="recall-kbd">Shift</kbd>+<kbd class="recall-kbd">Tab</kbd> 上一空 · <kbd class="recall-kbd">Enter</kbd> 已屏蔽，长句会自动折行。</p>
          </div>
        </template>
        <template v-else-if="isPartialPractice">
          <p class="recall-template-status" role="status">当前仅练习{{ selectedScopeLabel }}；其余段落以淡灰只读显示上下文，提交时只对比选中段落。</p>
          <div class="recall-editor-head"><span>在下方输入框中默写{{ selectedScopeLabel }}</span></div>
          <div class="recall-full-mixed">
            <template v-for="(paragraph, index) in answerParagraphs" :key="index">
              <p v-if="!activeParagraphSet.has(index)" class="recall-full-para-readonly">{{ paragraph }}</p>
              <textarea
                v-else
                v-model="paragraphWritten[index]"
                class="recall-full-para-input"
                :aria-label="`默写第 ${index + 1} 段`"
                :placeholder="`默写第 ${index + 1} 段内容…`"
                spellcheck="false"
                @input="resultReady = false"
              ></textarea>
            </template>
          </div>
        </template>
        <template v-else><div class="recall-editor-head"><label for="recall-written">请默写完整答案</label></div><textarea id="recall-written" v-model="written" class="recall-editor" placeholder="从记忆中写出这篇文章；需要提示时可打开上方的查看答案。" spellcheck="false" @input="resultReady = false"></textarea></template>
        <div class="recall-bottom-actions"><button class="recall-text" type="button" @click="goTo('choose')">← 重新选题</button><button ref="submitButtonRef" class="recall-primary" type="button" :disabled="compareNonTemplate && Boolean(activeTemplateError)" @click="submitPractice">提交并对比答案 →</button></div>
      </div>
      <aside class="recall-card recall-help">
        <h3>专注默写提示</h3>
        <p>
          {{
            compareNonTemplate
              ? isPartialPractice
                ? `未练习段落以淡灰只读显示上下文；提交时只对比${selectedScopeLabel}中的非模板内容。`
                : '直接在左侧模板的空白下划线处填写，提交时只对比空位中的非模板内容。'
              : isPartialPractice
                ? `未练习段落以淡灰只读显示上下文；提交时只对比${selectedScopeLabel}。`
                : '提交后会标出遗漏、错写和多写。每次打开标准答案都会计入查看次数。'
          }}
        </p>
        <div v-if="compareNonTemplate && !activeTemplateError" class="recall-inline-tips">
          <strong>快捷操作</strong>
          <p>模板固定文字已锁定，不会误删；按 Tab 跳至下一空，Shift + Tab 返回上一空；输入较长句子会自动随段落折行。</p>
        </div>
        <div v-else-if="activeTemplate.trim()" class="recall-template-preview">
          <strong>当前使用{{ activeTemplateSource }}</strong><p>{{ templatePreview }}</p>
        </div>
        <p v-else>可在「选择文章」中设置通用模板或专属模板。</p>
        <p>
          {{
            isPartialPractice
              ? '提交对比时若用时超过 10 秒将自动记录，不计入时可在结果页一键撤回；局部练习不改动整篇熟练度。'
              : reviewAssignment
                ? '提交对比时若用时超过 10 秒将自动记录复习用时（可撤回）；保存后完成当前复习篇目。'
                : '提交对比时若用时超过 10 秒将自动记录（可撤回）；保存时可更新熟练度并同步完成计划篇目。'
          }}
        </p>
      </aside>
    </div>

    <div v-else-if="view === 'result' && current" class="recall-result">
      <div class="recall-card recall-result-head"><div><h3>{{ current.title }} · 对比结果</h3><p>{{ resultPartial ? (resultMode === 'slots' ? `仅对比${resultScopeLabel}的非模板部分；` : `仅对比${resultScopeLabel}；`) : (resultMode === 'slots' ? '仅对比非模板部分；' : '对比完整答案；') }}忽略空白差异；{{ checkCase ? '验证大小写' : '忽略大小写' }}，标点按原文检查。</p></div><div class="recall-counts"><span class="missing">遗漏 {{ countByKind.missing }}</span><span class="wrong">错误 {{ countByKind.wrong }}</span><span class="extra">多写 {{ countByKind.extra }}</span><span v-if="!details.length" class="correct">{{ resultMode === 'slots' || resultPartial ? '检查部分完全一致' : '完全一致' }}</span></div></div>
      <div v-for="(part, partIndex) in resultParts" :key="partIndex" class="recall-result-part">
        <h3 v-if="part.label">{{ part.label }}</h3>
        <div class="recall-compare">
          <div class="recall-card recall-compare-panel recall-reference">
            <div class="recall-compare-heading">
              <h3>标准答案</h3>
              <p>{{ resultMode === 'slots' ? '浅灰：模板文字　蓝色：正确写法　橙色：漏写内容' : '蓝色：正确写法　橙色：漏写内容' }}</p>
            </div>
            <div class="recall-answer"><span v-for="(segment, index) in part.referenceSegments" :key="index" :class="segment.mark">{{ segment.text }}</span></div>
          </div>
          <div class="recall-card recall-compare-panel recall-submission">
            <div class="recall-compare-heading">
              <h3>我的默写</h3>
              <p>{{ resultMode === 'slots' ? '浅灰：模板文字　橙色虚线：漏写补入　红色：写错　紫色：多写' : '橙色虚线：漏写补入　红色：写错　紫色：多写' }}</p>
            </div>
            <div class="recall-answer"><span v-for="(segment, index) in part.writtenSegments" :key="index" :class="segment.mark" :title="segment.mark === 'missing' ? '漏写 · 由标准答案补入' : undefined">{{ segment.text }}</span></div>
          </div>
        </div>
      </div>
      <div class="recall-card recall-details"><h3>需要回看的地方</h3><div v-if="details.length"><span v-for="(detail, index) in details" :key="index" :class="detail.kind">{{ detail.kind === 'missing' ? '遗漏' : detail.kind === 'wrong' ? '错误' : '多写' }}：{{ detail.text }}</span></div><p v-else>没有发现遗漏或错误。</p></div>
      <div class="recall-card recall-save">
        <div class="recall-save-head">
          <div>
            <h3>{{ resultPartial ? '本次练习计时' : '保存本次练习' }}</h3>
            <p>
              {{
                resultPartial
                  ? '提交对比时已自动处理学习用时；局部强化练习不会改变整篇熟练度或计划完成状态。'
                  : reviewAssignment
                    ? '计时超过 10 秒已在提交时自动记录；确认熟练度后保存以完成当前复习篇目。'
                    : '计时超过 10 秒已在提交时自动记录；下方可更新熟练度并同步完成对应计划篇目。'
              }}
            </p>
          </div>
          <span>查看答案 {{ answerViewCount }} 次 · {{ durationSeconds ? `本次用时 ${formatDuration(durationSeconds)}` : '本次未计时' }}</span>
        </div>
        <div class="recall-time-banner" :class="timeSaveState" role="status">
          <span>{{ timeSaveMessage }}</span>
          <button v-if="recordedTimeEntry" class="recall-text danger" type="button" @click="revokeRecordedTime">撤回此次计时</button>
          <button v-else-if="(timeSaveState === 'revoked' || timeSaveState === 'error') && lastRecordedEntry" class="recall-secondary" type="button" @click="restoreRecordedTime">{{ timeSaveState === 'error' ? '重试记录' : '重新记录' }}</button>
        </div>
        <div v-if="resultPartial" class="recall-partial-save-notice">
          当前练习范围为 <strong>{{ resultScopeLabel }}</strong>（非整篇）：<strong>不会更新整篇熟练度，也不会将计划篇目标为已完成</strong>。如需更新熟练度，请切换为「全部」段落完整默写。
        </div>
        <div v-if="!resultPartial || (recordedTimeEntry && matchingTodayTasks.length)" class="recall-save-grid">
          <div v-if="!resultPartial" class="recall-rating">
            <div class="recall-field-label">选择熟练度
              <button class="level-help" type="button" aria-label="推荐标准" aria-describedby="level-rules">?
                <span id="level-rules" role="tooltip">
                  错误率按遗漏、错写及多写的词和标点总数除以对比范围内的标准词和标点数计算。<br>
                  生疏 · 查看至少 2 次，或错误率超过 30%。<br>
                  模糊 · 查看 1 次或错误率为 10%–30%，生疏条件优先。<br>
                  熟练 · 未查看且错误率低于 10%，未达到通关标准。<br>
                  通关 · 未查看，错误率不超过 2% 且最多错 1 个。
                </span>
              </button>
              <small v-if="!sessionSaved">已按本次对比预选，可手动调整</small>
            </div>
            <div class="recall-levels" role="radiogroup" aria-label="熟练度">
              <label v-for="level in levels" :key="level">
                <input v-model="selectedLevel" type="radio" name="recall-familiarity" :value="level" :disabled="sessionSaved">
                <FamiliarityPill :value="level" />
              </label>
            </div>
          </div>
          <div v-if="recordedTimeEntry && !reviewAssignment" class="recall-task-choice">
            <label v-if="matchingTodayTasks.length" for="recall-today-task">用时归属的今日任务</label>
            <select v-if="matchingTodayTasks.length" id="recall-today-task" v-model="selectedTaskId" @change="updateRecordedTimeTask">
              <option value="" disabled>请选择对应任务</option>
              <option v-for="task in matchingTodayTasks" :key="task.id" :value="task.id">{{ taskOptionLabel(task) }}</option>
            </select>
            <p v-if="matchingTodayTasks.length">切换后会立即更新本次已记录用时的归属任务。</p>
            <p v-else>今日任务没有进行中的 {{ current.examType }} 项；用时已计入题型统计。</p>
          </div>
          <label v-if="linkOptions.length && !reviewAssignment && !resultPartial" class="recall-link">
            <span>同步完成计划篇目</span>
            <select v-model="selectedLinkedKey" :disabled="sessionSaved">
              <option value="">选择对应篇目</option>
              <option v-for="option in linkOptions" :key="option.key" :value="option.key">{{ option.label }}</option>
            </select>
          </label>
        </div>
        <div v-if="!resultPartial" class="recall-save-foot"><span :class="{ error: saveError }" role="status">{{ saveStatus }}</span><button class="recall-primary" type="button" :disabled="sessionSaved" @click="saveSession">{{ sessionSaved ? '已保存' : '保存本次练习' }}</button></div>
      </div>
      <div v-if="reviewAssignment" class="recall-bottom-actions"><button class="recall-text" type="button" @click="emit('return-review')">← 返回今日任务</button><button v-if="sessionSaved && reviewRemainingCount > 0" class="recall-primary" type="button" @click="emit('advance-review')">默写下一篇</button></div>
      <div v-else class="recall-bottom-actions"><button class="recall-text" type="button" @click="goTo('choose')">← 选择其他文章</button><button class="recall-primary" type="button" @click="startPractice(current, resultPartial)">{{ resultPartial ? `继续强化${resultScopeLabel}` : '再默写一次' }}</button></div>
    </div>
  </section>
</template>

<style scoped>
.recall-review-context{display:flex;align-items:center;justify-content:space-between;gap:12px;max-width:1180px;margin:0 auto 18px;padding:12px 16px;border:1px solid #d9c4ff;border-radius:9px;background:#f8f3ff;color:#614396;font-size:13px}
.recall-review-context span{color:#74678d}
.recall-page {
  --ink: #1e2433;
  --muted: #525b6e;
  --line: #ece8f0;
  --rose: #c23b5b;
  --purple: #5b46b8;
  min-width: 0;
  padding: 24px clamp(20px, 2vw, 36px) 48px;
  color: var(--ink);
  background: #f8f6f3;
  overflow-wrap: anywhere;
}
.recall-page > * { max-width: 1320px; margin-inline: auto; }
.recall-page :is(h2,h3,p) { margin: 0; }
.recall-page :is(strong,b,h2,h3,h4) { font-weight: 600; }
.recall-page button { border-radius: 9px; padding: 8px 13px; font-size: 13px; font-weight: 500; }
.recall-page :is(input,textarea,select) { font-family: inherit; font-weight: 400; }
.recall-page button:disabled { cursor: not-allowed; }
.recall-page button:disabled:not(.recall-steps button) { opacity: .55; }
.recall-header, .recall-result-head, .recall-bottom-actions, .recall-save-head, .recall-save-foot,
.recall-section-head, .recall-toolbar, .recall-entry-title, .recall-entry-actions, .recall-practice-title,
.type-heading, .type-counts, .template-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.recall-header { margin-bottom: 18px; }
.recall-header h2 { font-size: 22px; }
.recall-header p, .recall-result-head p, .recall-save-head p { margin-top: 5px; font-size: 13px; line-height: 1.5; color: var(--muted); }
.recall-source, .recall-clock { padding: 6px 12px; border-radius: 99px; color: var(--purple); background: #f2eefd; font-size: 12px; }
.recall-page .review-back { display: block; width: 100%; text-align: left; padding: 0 0 12px; }
.recall-steps { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-bottom: 16px; }
.recall-page .recall-steps button {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border: 1px solid var(--line);
  border-radius: 12px;
  color: #525b6e;
  background: white;
}
.recall-steps button span { display: grid; place-items: center; width: 24px; height: 24px; border-radius: 50%; background: #eceaf2; font-size: 12px; font-weight: 600; }
.recall-page .recall-steps button[aria-current] { color: var(--rose); background: #fdf1f3; border-color: #f4ced7; font-weight: 600; }
.recall-steps [aria-current] span { color: white; background: var(--rose); }
.recall-card { min-width: 0; border: 1px solid var(--line); border-radius: 14px; background: white; box-shadow: 0 2px 10px #1e243308; }
.recall-types, .recall-choose { padding: 22px; }
.recall-types h3, .recall-section-head h3 { font-size: 17px; }
.type-grid, .recall-list { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 14px; }
.type-grid { margin-top: 18px; }
.type-card, .recall-badge { --accent: #d87945; --deep: #9a3412; --soft: #ffe8dc; }
.type-card.sst, .recall-badge.sst { --accent: #cf5f79; --deep: #a32c49; --soft: #fce6ed; }
.recall-page .type-card {
  min-width: 0;
  padding: 20px;
  color: var(--ink);
  text-align: left;
  border: 1px solid color-mix(in srgb,var(--accent) 32%,white);
  background: linear-gradient(135deg,color-mix(in srgb,var(--soft) 48%,white),white 80%);
  border-radius: 16px;
}
.recall-page .type-card:hover { border-color: var(--accent); box-shadow: 0 5px 15px #1e24330c; }
.type-heading { justify-content: flex-start; gap: 8px; }
.type-heading strong { font-size: clamp(13px, 1.05vw, 14px); }
.type-heading small { display: block; margin-top: 6px; color: var(--muted); font-size: 12px; }
.recall-badge, .type-enter { flex: none; padding: 4px 9px; border-radius: 7px; background: var(--soft); color: var(--deep); font-size: 12px; font-weight: 600; }
.type-heading .recall-badge { background: var(--accent); color: white; font-size: 16px; padding: 11px 9px; border-radius: 12px; }
.type-enter, .recall-text, .type-counts > span, .recall-clock { display: inline-flex; align-items: center; gap: 5px; }
.type-enter, .recall-clock { margin-left: auto; }
.level-bar { display: flex; overflow: hidden; margin: 22px 0 12px; height: 8px; border-radius: 8px; background: #eceaf2; }
.level-bar i:nth-child(1) { background: #c23b5b; }
.level-bar i:nth-child(2) { background: #b45309; }
.level-bar i:nth-child(3) { background: #1d4ed8; }
.level-bar i:nth-child(4) { background: #157347; }
.type-counts { justify-content: flex-start; gap: 8px; flex-wrap: wrap; font-size: 12px; color: var(--muted); }
.recall-primary { border: 1px solid transparent; color: white; background: linear-gradient(135deg,#654ec8,#795edd); white-space: nowrap; }
.recall-secondary { border: 1px solid #ddd4f8; color: var(--purple); background: white; }
.recall-text { border: 0; color: var(--purple); background: transparent; }
.recall-text.danger, .recall-save-foot .error { color: var(--rose); }
.recall-primary:hover, .recall-secondary:hover, .recall-text:hover { filter: brightness(.93); }
.recall-section-head { justify-content: flex-start; margin-bottom: 16px; }
.recall-section-head p { color: var(--muted); font-size: 12px; }
.recall-section-head button { padding-left: 0; }
.template-summary { margin-bottom: 16px; padding: 9px 14px; border: 1px solid #e4dcf7; background: #f8f5fe; border-radius: 12px; color: var(--purple); font-size: 13px; }
.template-summary span, .recall-practice-title h3 { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.template-summary span { flex: 1; color: var(--muted); font-size: 12px; }
.recall-toolbar { margin-bottom: 16px; color: var(--muted); font-size: 12px; }
.recall-toolbar label { display: flex; flex: 1; align-items: center; position: relative; }
.recall-toolbar svg { flex: none; }
.recall-toolbar label > svg { position: absolute; left: 12px; }
.recall-toolbar input, .recall-editor { width: 100%; min-width: 0; border: 1px solid #ded7e2; border-radius: 9px; padding: 10px 12px; color: var(--ink); background: #fff; }
.recall-toolbar input { padding-left: 36px; font-size: 13px; }
.level-filters, .entry-meta, .recall-options { display: flex; align-items: center; gap: 6px; }
.level-filters button { display: flex; align-items: center; height: 31px; padding: 3px 6px; font-size: 12px; background: white; color: var(--muted); border: 1px solid var(--line); border-radius: 99px; }
.level-filters [aria-pressed=true], .recall-levels label:has(:checked) { border-color: var(--purple); background: #f2eefd; color: var(--purple); }
.recall-list { align-items: start; }
.recall-entry { min-width: 0; padding: 16px; border: 1px solid var(--line); border-radius: 13px; }
.recall-entry:hover { border-color: #d9c8ef; }
.recall-entry-title strong { font-size: 14px; }
.recall-preview { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--muted); font-size: 12px; margin-top: 8px !important; }
.entry-meta { margin: 12px 0; flex-wrap: wrap; }
.entry-meta span, .unrated { flex: none; max-width: 100%; padding: 3px 7px; color: var(--muted); background: #f4f2f8; font-size: 11px; border-radius: 6px; }
.entry-meta .recall-template-tag { background: #eff6ff; color: #315194; }
.recall-entry-actions { justify-content: flex-end; gap: 8px; }
.recall-entry-template-editor { margin-top: 14px; grid-template-columns: minmax(0,1fr); }
.recall-entry-template-editor .recall-template-save-foot { flex-wrap: wrap; }
.recall-entry-template-editor .recall-entry-template-actions { margin-left: auto; }
.recall-empty { padding: 32px; color: var(--muted); font-size: 13px; text-align: center; }
.recall-practice-grid { display: grid; grid-template-columns: minmax(0,1fr) 250px; gap: 16px; }
.recall-practice { padding: 18px; }
.recall-practice-title { justify-content: flex-start; gap: 9px; color: var(--muted); font-size: 12px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.recall-practice-title h3 { flex: 0 1 auto; font-size: 16px; color: var(--ink); }
.recall-practice-title > :not(h3) { flex: none; }
.recall-practice .recall-prompt { margin-top: 12px; padding: 10px 12px; background: #f8f7fb; font-size: 13px; color: var(--muted); line-height: 1.6; border-radius: 9px; }
.recall-options { margin: 14px 0 18px; padding-block: 11px; border-block: 1px solid var(--line); font-size: 12px; color: var(--muted); white-space: nowrap; }
.recall-options .recall-switch, .recall-options button { min-height: 32px; padding: 5px 8px; border-radius: 99px; gap: 6px; }
.recall-options button { display: inline-flex; align-items: center; margin-left: auto; background: #f2eefd; border: 1px solid #ddd4f8; color: var(--purple); font-size: 12px; }
.recall-options .recall-switch .track { flex-basis: 26px; width: 26px; height: 15px; }
.recall-options .recall-switch .track:after { width: 11px; height: 11px; top: 2px; left: 2px; }
.recall-options .recall-switch input:checked + .track:after { transform: translateX(11px); background: white; }
.recall-options .recall-switch:has(:disabled) { cursor: default; background: #f5f5f6; }
.recall-levels label { display: inline-flex; align-items: center; height: 36px; padding: 5px 7px; border: 1px solid var(--line); border-radius: 99px; }
.recall-levels label:focus-within { outline: 2px solid var(--purple); }
.recall-field-label small { font-size: 11px; color: var(--muted); }
.recall-page .level-help { position: relative; width: 18px; height: 18px; margin: 0 6px; padding: 0; border-radius: 50%; border: 1px solid #ddd4f8; color: var(--purple); background: #f2eefd; font-size: 12px; }
.level-help span { display: none; position: absolute; bottom: calc(100% + 5px); left: -56px; z-index: 2; width: 340px; padding: 12px 14px; font-size: 12px; line-height: 1.8; text-align: left; border-radius: 10px; color: white; background: #30354a; box-shadow: 0 6px 18px #1e243329; }
.level-help:is(:hover,:focus) span { display: block; }
.recall-entry-template-editor{flex:1 0 100%;min-width:0;display:grid;gap:9px;padding-top:15px;border-top:1px solid #ece5e9}.recall-entry-template-editor label{color:#514a59;font-size:12px;font-weight:500}.recall-entry-template-editor p{margin:0;color:var(--muted);font-size:12px;line-height:1.6}.recall-entry-template-editor code{padding:2px 4px;border-radius:4px;background:#f1ecfa;color:#665394}.recall-entry-template-editor textarea{width:100%;min-height:120px;padding:11px 12px;border:1px solid #ded7e2;border-radius:7px;background:#fff;color:var(--ink);font-size:13px;line-height:1.6;resize:vertical}.recall-entry-template-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap}
.recall-entry-template-editor textarea[readonly]{background:#f7f5f8;color:#514a59;cursor:default}
.recall-template-setup{display:grid;gap:9px;margin-bottom:18px;padding:16px 18px;border:1px solid #e9e0ee;border-radius:9px;background:#fbf9fc}.recall-template-setup h4{margin:0;color:#514a59;font-size:14px;font-weight:500}.recall-template-setup p{color:var(--muted);font-size:12px;line-height:1.6}.recall-template-setup code{padding:2px 4px;border-radius:4px;background:#f1ecfa;color:#665394;white-space:normal}.recall-template-setup label{color:#514a59;font-size:12px;font-weight:500}.recall-template-setup textarea{width:100%;min-height:100px;padding:11px 12px;border:1px solid #ded7e2;border-radius:7px;background:#fff;color:var(--ink);font-size:13px;line-height:1.6;resize:vertical}.recall-template-save-foot{display:flex;align-items:center;justify-content:space-between;gap:12px}.recall-template-save-foot span{color:#54846c;font-size:12px}.recall-template-save-foot span.pending{color:#9a6c2d}.recall-template-save-foot span.error{color:#b8566d}
.recall-switch{display:flex;align-items:center;gap:10px;min-height:54px;padding:10px 12px;border:1px solid #e7dfea;border-radius:8px;background:#faf8fc;cursor:pointer}.recall-switch input{position:absolute;width:1px;height:1px;opacity:0}.recall-switch .track{position:relative;flex:0 0 39px;width:39px;height:23px;border-radius:99px;background:#bbc7d8}.recall-switch .track:after{position:absolute;top:3px;left:3px;width:17px;height:17px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(15,35,65,.25);content:'';transition:transform .15s}.recall-switch input:checked + .track{background:#7a77b9}.recall-switch input:checked + .track:after{transform:translateX(16px)}.recall-switch input:focus-visible + .track{outline:2px solid #b99ded;outline-offset:2px}.recall-switch>span:last-child{display:grid;gap:2px}.recall-switch strong{color:#4a4356;font-size:13px}.recall-switch small{color:var(--muted);font-size:11px;font-weight:400}.recall-editor-head{display:flex;justify-content:space-between;gap:12px;margin-bottom:9px;color:#453e50;font-size:13px;font-weight:500}.recall-editor-head span{color:var(--muted)}.recall-editor{display:block;min-height:300px;padding:17px;font-size:15px;line-height:1.8;resize:vertical}.recall-bottom-actions{margin-top:18px}.recall-help{align-self:start;padding:20px;background:#fdfbff}.recall-help h3{font-size:15px}.recall-help p{margin-top:10px;color:var(--muted);font-size:13px;line-height:1.7}.recall-help div{margin-top:17px;padding:12px;border-radius:8px;color:#75649e;background:#f4effa;font-size:12px}
.recall-paragraph-bar{display:flex;flex-wrap:wrap;align-items:center;gap:7px;margin:-8px 0 16px;padding:10px 0 13px;border-bottom:1px solid #f2eef6;font-size:12px;color:var(--muted)}
.recall-paragraph-label{color:var(--muted);font-weight:500;margin-right:2px}
.recall-page .recall-para-pill{display:inline-flex;align-items:center;height:29px;padding:0 11px;border:1px solid #e4dfec;border-radius:99px;background:#fff;color:var(--muted);font-size:12px;font-weight:400;transition:background .14s,border-color .14s,color .14s}
.recall-page .recall-para-pill:hover{border-color:#bfb2e4;color:#4f3d96}
.recall-page .recall-para-pill[aria-pressed=true]{border-color:#7a66cc;background:#f2eefd;color:var(--purple);font-weight:500}
.recall-para-note{margin-left:auto;padding:3px 9px;border-radius:99px;background:#fff6e5;color:#9a5b13;font-size:12px;font-weight:400}
.recall-answer-preview{max-height:280px;overflow-y:auto;margin-bottom:18px;padding:15px 17px;border:1px solid #dcd1eb;border-radius:8px;background:#f9f6fd}.recall-answer-preview strong{color:#665394;font-size:13px}.recall-answer-preview>p{margin-top:9px;white-space:pre-wrap;overflow-wrap:anywhere;color:#453e50;font-size:14px;line-height:1.8}
.recall-answer-preview-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}
.recall-answer-preview-head span{color:#6f6685;font-size:12px}
.recall-answer-para-list{display:grid;gap:8px;margin-top:10px}
.recall-answer-para-item{padding:9px 12px;border-radius:8px;border-left:3px solid transparent;font-size:14px;line-height:1.75;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--ink)}
.recall-answer-para-item.is-dimmed{color:#8c93a4;padding-block:5px}
.recall-answer-para-item.is-highlighted{background:#fff7e0;border-left-color:#d97706;color:var(--ink)}
.recall-answer-para-badge{display:inline-block;margin-right:7px;padding:1px 7px;border-radius:99px;font-size:11px;font-weight:500;vertical-align:1px}
.recall-answer-para-item.is-dimmed .recall-answer-para-badge{background:#efedf4;color:#7c8396}
.recall-answer-para-item.is-highlighted .recall-answer-para-badge{background:#fde7b0;color:#924c07}
.recall-template-status{margin:0 0 17px!important;color:#54846c;font-size:12px;line-height:1.5}.recall-template-status.error{color:#b8566d}.recall-slot-editor p{margin-top:9px;color:var(--muted);font-size:12px;line-height:1.5}
.recall-editor-head .recall-inline-heading{color:#453e50;font-weight:500;cursor:pointer}
.recall-inline-editor{min-height:300px;padding:18px 20px;border:1px solid #ded7e2;border-radius:9px;background:#fff;font-size:15px;line-height:2.25;white-space:pre-wrap;overflow-wrap:anywhere;transition:border-color .15s,box-shadow .15s}
.recall-inline-editor:focus-within{border-color:#c5bcd9;box-shadow:0 0 0 3px rgba(122,119,185,.1)}
.recall-inline-para+.recall-inline-para{margin-top:14px}
.recall-inline-para.is-readonly{color:#8c94a6;font-weight:400;user-select:none}
.recall-full-mixed{display:grid;gap:12px;padding:16px 18px;border:1px solid #ded7e2;border-radius:9px;background:#fff}
.recall-full-para-readonly{margin:0;color:#8c94a6;font-size:15px;font-weight:400;line-height:1.85;white-space:pre-wrap;overflow-wrap:anywhere;user-select:none}
.recall-full-para-input{display:block;width:100%;min-height:92px;padding:11px 13px;border:1px solid #d9d2e4;border-radius:8px;background:#fcfbfe;color:var(--ink);font-size:15px;font-weight:400;line-height:1.85;resize:vertical;transition:border-color .14s,background-color .14s,box-shadow .14s}
.recall-page .recall-full-para-input:focus{outline:none;background:#fff;border-color:#d97706;box-shadow:0 0 0 2px rgba(217,119,6,.18)}
.recall-partial-save-notice{margin-bottom:16px;padding:10px 13px;border:1px solid #f0ddb8;border-radius:9px;background:#fffaf0;color:#8f5714;font-size:12px;line-height:1.6}
.recall-time-banner{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px;padding:10px 14px;border:1px solid #e6e0ef;border-radius:9px;background:#f7f5fa;color:var(--muted);font-size:12.5px;line-height:1.5}
.recall-time-banner.saved{border-color:#cde7d8;background:#f0f9f4;color:#2b6b49}
.recall-time-banner.error{border-color:#f2cdd6;background:#fff5f7;color:#aa4962}
.recall-time-banner button{flex:none;padding:4px 10px;font-size:12px}
.recall-inline-literal{color:var(--ink);font-weight:400;user-select:none}
.recall-inline-blank{display:inline;color:var(--ink);font-weight:400;padding:2px 5px;margin:0 2px;border-bottom:1.5px solid #c9c3d4;border-radius:4px 4px 1px 1px;background:#f9f8fb;outline:none;caret-color:#b45309;box-decoration-break:clone;-webkit-box-decoration-break:clone;transition:background-color .14s,border-color .14s,box-shadow .14s;cursor:text}
.recall-inline-blank.is-empty{padding-left:5px;padding-right:52px;background:#f9f8fb;border-bottom:1.5px solid #c9c3d4}
.recall-inline-blank.is-empty::after{content:"\200B"}
.recall-inline-blank:hover{background:#f2f0f6;border-bottom-color:#9e96b2}
.recall-inline-blank:focus{color:var(--ink);background:#fff3c4;border-bottom:2.5px solid #d97706;border-radius:5px 5px 2px 2px;box-shadow:0 0 0 1.5px rgba(217,119,6,.34),0 2px 6px rgba(217,119,6,.14)}
.recall-inline-blank:not(.is-empty):not(:focus){background:rgba(30,36,51,.03);border-bottom-color:#d6d2df}
.recall-kbd{display:inline-block;padding:1px 6px;margin:0 2px;border:1px solid #d9d2e6;border-radius:5px;background:#faf8fc;color:#4f3d96;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;font-weight:500}
.recall-inline-tips strong{display:block;color:var(--purple);font-size:12px}
.recall-inline-tips p{margin-top:6px;color:#614e94;font-size:12px;line-height:1.7}
.recall-template-preview{margin:0 0 18px;padding:14px 16px;border:1px solid #e9e0ee;border-radius:8px;background:#fbf9fc}.recall-template-preview strong{color:#665394;font-size:12px}.recall-template-preview p{margin-top:7px;white-space:pre-wrap;overflow-wrap:anywhere;color:#514a59;font-size:13px;line-height:1.7}
.recall-result-head{padding:20px 23px;margin-bottom:15px}.recall-result-head h3{font-size:19px}.recall-result-head p{font-size:12px}
.recall-counts,.recall-details>div{display:flex;flex-wrap:wrap;gap:7px}.recall-counts span,.recall-details>div span{padding:8px 10px;border-radius:7px;font-size:12px;font-weight:500}
.recall-counts .missing,.recall-details .missing,.recall-answer .missing{color:#986126;background:#fff2dd}.recall-counts .wrong,.recall-details .wrong,.recall-answer .wrong{color:#aa4962;background:#ffe9ee}.recall-counts .extra,.recall-details .extra,.recall-answer .extra{color:#705caa;background:#f0ebfa}.recall-counts .correct{color:#518362;background:#eaf5ed}
.recall-compare{display:grid;grid-template-columns:1fr 1fr;gap:15px}
.recall-compare-heading{position:sticky;top:0;z-index:1;padding:12px 22px;border-radius:11px 11px 0 0;background:#f4f3f6}
.recall-reference .recall-compare-heading{background:#edf4ff}
.recall-compare-heading h3{font-size:16px}
.recall-compare-heading p{margin-top:5px;color:var(--muted);font-size:12px}
.recall-answer{min-height:85px;padding:14px 22px 22px;white-space:pre-wrap;overflow-wrap:anywhere;font-size:15px;line-height:2}
.recall-answer .template{color:#8c94a6}
.recall-reference .recall-answer .wrong{color:#285694;background:#e9f2ff}
.recall-submission .recall-answer .wrong{text-decoration:underline wavy;text-underline-offset:3px}
.recall-submission .recall-answer .missing{text-decoration:underline dashed;text-underline-offset:3px}
.recall-submission .recall-answer .extra{text-decoration:line-through}
.recall-details{margin-top:15px;padding:20px 22px}.recall-details h3{margin-bottom:12px;font-size:15px}.recall-details p{color:var(--muted);font-size:13px}
.recall-details>div span{max-width:100%;overflow-wrap:anywhere}
.recall-save{margin-top:16px;padding:23px 25px}.recall-save-head{align-items:flex-start;margin-bottom:17px}.recall-save-head h3{font-size:16px}.recall-save-head p{font-size:12px}.recall-save-head>span{padding:8px 12px;border-radius:7px;color:#6f62a0;background:#f1ecfa;font-size:13px;font-weight:500;white-space:nowrap}
.recall-save-time {
  display: inline-flex;
  width: auto;
  min-height: 40px;
  padding: 7px 14px;
  margin-bottom: 16px;
}
.recall-save-grid {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 16px 24px;
  container-type: inline-size;
}
.recall-rating { flex: 0 0 auto; }
.recall-task-choice, .recall-link {
  display: block;
  flex: 0 1 280px;
  min-width: 220px;
  max-width: 320px;
  margin: 0;
}
/* Flex wrapping happens before shrinking. Reserve room for the rating and both gaps. */
.recall-task-choice:has(p:only-child) { flex-basis: 320px; }
@container (width < 928px) {
  .recall-save-grid:has(.recall-task-choice):has(.recall-link) > :is(.recall-task-choice, .recall-link) {
    flex-basis: calc(50cqi - 184px);
  }
}
.recall-field-label, .recall-task-choice label, .recall-link > span {
  display: flex;
  align-items: center;
  min-height: 20px;
  margin-bottom: 8px;
  color: #514a59;
  font-size: 12px;
  font-weight: 500;
}
.recall-levels { display: flex; gap: 7px; }
.recall-levels label { cursor: pointer; }
.recall-levels input { position: absolute; width: 1px; height: 1px; opacity: 0; }
.recall-save-grid select {
  display: block;
  width: 100%;
  min-width: 0;
  height: 36px;
  min-height: 36px;
  padding: 0 10px;
  border: 1px solid #ded7e2;
  border-radius: 9px;
  color: var(--ink);
  background: #fff;
  font-size: 13px;
}
.recall-task-choice p { color: var(--muted); font-size: 11.5px; line-height: 1.5; }
.recall-task-choice select + p { margin-top: 5px; }
.recall-task-choice p:only-child { margin-top: 28px; display: flex; align-items: center; min-height: 36px; }
.recall-save-foot{margin-top:17px}.recall-save-foot>span{color:var(--muted);font-size:12px;line-height:1.5}.recall-save-foot .recall-primary{white-space:nowrap}
.recall-result-part+.recall-result-part{margin-top:18px}.recall-result-part>h3{margin:0 0 9px;color:#665394;font-size:14px}
.recall-unassigned{display:grid;gap:10px;margin-top:22px;padding-top:20px;border-top:1px solid var(--line)}.recall-unassigned h3{font-size:15px}.recall-unassigned>p,.recall-unassigned small{color:var(--muted);font-size:12px;line-height:1.5}.recall-unassigned-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(180px,260px) auto;align-items:center;gap:10px;padding:12px;border:1px solid var(--line);border-radius:8px}.recall-unassigned-row>span{overflow-wrap:anywhere;font-size:13px}.recall-unassigned-row select{min-width:0;min-height:39px;padding:8px 10px;border:1px solid #ded7e2;border-radius:7px;background:#fff;color:var(--ink);font-size:12px}.recall-unassigned .recall-assignment-status{color:#54846c}
.recall-page input:focus,.recall-page textarea:focus,.recall-page select:focus{outline:2px solid rgba(122,119,185,.42);outline-offset:1px}
</style>
