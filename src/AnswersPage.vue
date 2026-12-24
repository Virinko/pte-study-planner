<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { BookOpen, ChevronLeft, ClipboardList, FileDown, GripVertical, Headphones, PencilLine, Plus, Save, Sparkles, Trash2, X } from '@lucide/vue';
import DiAnswerImage from './DiAnswerImage.vue';
import { localDiImageKey, prepareDiAnswerImage } from './diAnswerImage';
import { previewRtsAnswerImport } from './rtsAnswerImport';
import { examTypeOptions } from './normalize';
import type { AnswerEntry, AnswerPhrase, PlatformQuestionRef, PracticePlatform, StudyData } from './types';

type RtsAnswer = Pick<AnswerEntry, 'id' | 'title' | 'answer' | 'platformRefs'>;
type ReportError = (message: string) => void;

const emit = defineEmits<{ 'open-shadowing': [payload: { examType: string; answerId?: string }] }>();

const props = defineProps<{
  active: boolean;
  data: Readonly<StudyData>;
  saveLocal: (next: StudyData) => boolean;
  taskTypeColor: (type: string, index: number) => string;
  taskTypeSoftColor?: (type: string, index?: number) => string;
  badgeInk?: Readonly<Record<string, string>>;
  appPassword: string;
  isCloudLoading: boolean;
  canSaveDiAnswer: () => boolean;
  pendingImages: Record<string, string>;
  saveDiAnswerToCloud: (entry: AnswerEntry, original: AnswerEntry | undefined, draft: string | null | undefined, reportError: ReportError) => Promise<boolean>;
  saveRtsImportToCloud: (answers: RtsAnswer[], reportError: ReportError) => Promise<boolean>;
}>();

const IS_LOCAL_DEV = import.meta.env.DEV;
const answerReferencePlatforms: PracticePlatform[] = ['多墨', '萤火虫', '猩际'];
const answerTypeGroups = [
  { name: '口语', color: '#A965C8', types: ['DI', 'RS', 'RA', 'RL', 'SGD', 'RTS', 'ASQ'] },
  { name: '写作', color: '#D87945', types: ['WE', 'SWT'] },
  { name: '听力', color: '#38AA86', types: ['SST', 'WFD', 'FIB-L', 'HIW'] },
  { name: '阅读', color: '#2A93B8', types: ['FIB-R', 'FIB-RW', 'RP'] },
];
const answerTypeNames: Record<string, string> = {
  DI: '描述图片', RS: '复述句子', RA: '朗读文本', RL: '复述讲座', SGD: '小组讨论',
  RTS: '回应情境', ASQ: '简答题', WE: '议论文写作', SWT: '总结文本',
  SST: '总结讲座', WFD: '听写句子', 'FIB-L': '听力填空', HIW: '标错词',
  'FIB-R': '阅读填空', 'FIB-RW': '读写填空', RP: '段落排序',
};
const answerTypeEnglishNames: Record<string, string> = {
  DI: 'Describe Image', RS: 'Repeat Sentence', RA: 'Read Aloud', RL: 'Retell Lecture',
  SGD: 'Summarize Group Discussion', RTS: 'Respond to a Situation', ASQ: 'Answer Short Question',
  WE: 'Write Essay', SWT: 'Summarize Written Text', SST: 'Summarize Spoken Text',
  WFD: 'Write from Dictation', 'FIB-L': 'Listening: Fill in the Blanks',
  HIW: 'Highlight Incorrect Words', 'FIB-R': 'Reading: Fill in the Blanks',
  'FIB-RW': 'Reading & Writing: Fill in the Blanks', RP: 'Reorder Paragraph',
};

function fixedAnswerPlatformRefs(source: PlatformQuestionRef[] = []): PlatformQuestionRef[] {
  return answerReferencePlatforms.map((platform) => ({
    platform,
    questionNumber: source.find((ref) => ref.platform === platform)?.questionNumber || '',
  }));
}

const answerExamType = ref('DI');
const supportsAnswerImage = computed(() => answerExamType.value === 'DI' || answerExamType.value === 'RL');
const answerPlatformRefs = ref<PlatformQuestionRef[]>(fixedAnswerPlatformRefs());
const answerTitle = ref('');
const answerQuestion = ref('');
const answerQuestionZh = ref('');
const answerContent = ref('');
const answerContentZh = ref('');
const answerPhrasesText = ref('');
const answerLogicZhText = ref('');
const editingAnswerId = ref('');
const editingOriginal = ref<AnswerEntry>();
const answerImageDraft = ref<string | null>();
const answerImageVersion = computed(() => answerImageDraft.value === undefined ? editingOriginal.value?.imageVersion : undefined);
const diImageFile = ref<HTMLInputElement | null>(null);
const answerImageBusy = ref(false);
const answerImageError = ref('');
const answerEditorError = ref('');
let answerDraftId = '';
let answerImageJob = 0;
const selectedAnswerType = ref('');
const answerEditorOpen = ref(false);
const answerTitleInput = ref<HTMLInputElement | null>(null);
const rtsImportOpen = ref(false);
const rtsImportText = ref('');
const rtsImportPreviewed = ref(false);
const rtsImportError = ref('');
const rtsImportNotice = ref('');
const rtsImportInput = ref<HTMLTextAreaElement | null>(null);
const rtsImportButton = ref<HTMLButtonElement | null>(null);
const rtsImportRows = computed(() => rtsImportPreviewed.value
  ? previewRtsAnswerImport(rtsImportText.value, answerReferencePlatforms, props.data.answerEntries)
  : []);
const validRtsImportRows = computed(() => rtsImportRows.value.filter((row) => !row.errors.length));
const answerSearch = ref('');
const answerPlatformFilter = ref<'全部' | PracticePlatform>('全部');
const answerManualSortMode = ref(false);
const answerBulkMode = ref(false);
const selectedAnswerIds = ref<string[]>([]);
const expandedQuestionIds = ref<string[]>([]);
const draggingAnswerId = ref('');
const isExportingAnswersPdf = ref(false);
const isFibReadingType = computed(() => selectedAnswerType.value === 'FIB-R' || selectedAnswerType.value === 'FIB-RW');

function compareAnswerOrder(a: AnswerEntry, b: AnswerEntry) {
  const aOrder = a.sortOrder ?? Number.MAX_SAFE_INTEGER;
  const bOrder = b.sortOrder ?? Number.MAX_SAFE_INTEGER;
  return aOrder - bOrder || b.createdAt.localeCompare(a.createdAt);
}

const answerRows = computed(() => {
  const keyword = answerSearch.value.trim().toLocaleLowerCase();
  const rows = [...(props.data.answerEntries || [])]
    .filter((entry) => entry.examType === selectedAnswerType.value)
    .filter((entry) => answerPlatformFilter.value === '全部' || entry.platformRefs.some((ref) => ref.platform === answerPlatformFilter.value))
    .filter((entry) => !keyword || [...entry.platformRefs.map((ref) => ref.questionNumber), entry.title, entry.question || '', entry.answer].some((value) => value.toLocaleLowerCase().includes(keyword)));
  return rows.sort(compareAnswerOrder);
});
const answerExamTypeOptions = computed(() => [...new Set(['DI', 'RS', ...examTypeOptions, ...props.data.answerEntries.map((entry) => entry.examType)])]);
const answerTypeGroupsWithExtras = computed(() => {
  const grouped = new Set(answerTypeGroups.flatMap((group) => group.types));
  const extras = answerExamTypeOptions.value.filter((type) => !grouped.has(type));
  return extras.length ? [...answerTypeGroups, { name: '其他', color: '#7D63C8', types: extras }] : answerTypeGroups;
});
const answerCountsByType = computed(() => props.data.answerEntries.reduce<Record<string, number>>((counts, entry) => {
  counts[entry.examType] = (counts[entry.examType] || 0) + 1;
  return counts;
}, {}));
const selectedAnswerCount = computed(() => answerCountsByType.value[selectedAnswerType.value] || 0);
const exportAnswerRows = computed(() => {
  const rows = [...props.data.answerEntries].filter((entry) => entry.examType === selectedAnswerType.value);
  return rows.sort(compareAnswerOrder);
});
watch([answerSearch, answerPlatformFilter], () => {
  if (answerBulkMode.value) selectedAnswerIds.value = [];
});

watch(() => props.active, (active) => {
  if (!active) returnToAnswerTypes();
});

function resetAnswerDraft(preserveExamType = false) {
  if (!preserveExamType) answerExamType.value = 'DI';
  answerPlatformRefs.value = fixedAnswerPlatformRefs();
  answerTitle.value = '';
  answerQuestion.value = '';
  answerQuestionZh.value = '';
  answerContent.value = '';
  answerContentZh.value = '';
  answerPhrasesText.value = '';
  answerLogicZhText.value = '';
  editingAnswerId.value = '';
  editingOriginal.value = undefined;
  answerDraftId = '';
  answerImageDraft.value = undefined;
  answerImageJob += 1;
  answerImageBusy.value = false;
  answerImageError.value = '';
  answerEditorError.value = '';
}

function formatPhrasesForEditor(phrases?: AnswerPhrase[]) {
  if (!phrases?.length) return '';
  return phrases.map((item) => item.zh ? `${item.en} | ${item.zh}` : item.en).join('\n');
}

function parsePhrasesFromEditor(text: string): AnswerPhrase[] | undefined {
  const phrases = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(/\s*[|｜]\s*/);
      return { en: (parts[0] || '').trim(), zh: parts.slice(1).join(' | ').trim() };
    })
    .filter((item) => item.en);
  return phrases.length ? phrases : undefined;
}

function parseLinesFromEditor(text: string): string[] | undefined {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((line) => line.trim()).filter(Boolean);
  return lines.length ? lines : undefined;
}

function answerTypeStyle(type: string) {
  const index = Math.max(0, answerExamTypeOptions.value.indexOf(type));
  const accent = props.taskTypeColor(type, index);
  const soft = type === 'SGD'
    ? '#ECFCCB'
    : props.taskTypeSoftColor?.(type, index) || `color-mix(in srgb, ${accent} 14%, #ffffff)`;
  const ink = props.badgeInk?.[type] || accent;
  return {
    '--answer-accent': accent,
    '--answer-soft': soft,
    '--answer-ink-accent': ink,
  };
}

function answerPlatformClass(platform: PracticePlatform) {
  if (platform === '多墨') return 'is-duomo';
  if (platform === '萤火虫') return 'is-yinghuochong';
  if (platform === '猩际') return 'is-xingji';
  if (platform === '影子三千') return 'is-yingzi';
  return '';
}

function selectAnswerType(type: string) {
  selectedAnswerType.value = type;
  answerExamType.value = type;
  answerSearch.value = '';
  answerPlatformFilter.value = '全部';
  answerManualSortMode.value = false;
  answerBulkMode.value = false;
  selectedAnswerIds.value = [];
  expandedQuestionIds.value = [];
  draggingAnswerId.value = '';
  answerEditorOpen.value = false;
  resetAnswerDraft(true);
}

function returnToAnswerTypes() {
  selectedAnswerType.value = '';
  answerEditorOpen.value = false;
  answerManualSortMode.value = false;
  answerBulkMode.value = false;
  selectedAnswerIds.value = [];
  expandedQuestionIds.value = [];
  draggingAnswerId.value = '';
  resetAnswerDraft();
}

function openAnswerEditor() {
  if (!selectedAnswerType.value) return;
  resetAnswerDraft(true);
  answerExamType.value = selectedAnswerType.value;
  answerEditorOpen.value = true;
  nextTick(() => answerTitleInput.value?.focus());
}

function closeAnswerEditor() {
  answerEditorOpen.value = false;
  resetAnswerDraft(true);
}

async function setAnswerImage(file: File) {
  if (!props.canSaveDiAnswer()) return;
  const job = ++answerImageJob;
  answerImageError.value = '';
  answerImageBusy.value = true;
  try {
    const image = await prepareDiAnswerImage(file);
    if (job === answerImageJob && props.canSaveDiAnswer()) answerImageDraft.value = image;
  } catch (error) {
    if (job === answerImageJob) {
      answerImageError.value = error instanceof Error && !(error instanceof DOMException)
        ? error.message : '无法打开这张图片，请换一张图片试试。';
    }
  } finally {
    if (job === answerImageJob) answerImageBusy.value = false;
  }
}

function pasteAnswerImage(event: ClipboardEvent) {
  if (!supportsAnswerImage.value) return;
  const files = Array.from(event.clipboardData?.items || [])
    .filter((item) => item.kind === 'file' && item.type.startsWith('image/'));
  if (!files.length) {
    if (event.target instanceof Element && event.target.closest('.di-image-field')) {
      answerImageError.value = '剪贴板里没有图片。请复制图片、粘贴截图，或选择本地文件。';
    }
    return;
  }
  event.preventDefault();
  if (files.length > 1) {
    answerImageError.value = `一条 ${answerExamType.value} 答案只能添加一张图片，请复制单张图片。`;
    return;
  }
  const file = files[0].getAsFile();
  if (file) void setAnswerImage(file);
}

function pickAnswerImage(event: Event) {
  const input = event.currentTarget as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) void setAnswerImage(file);
}

function removeAnswerImage() {
  if (!props.canSaveDiAnswer()) return;
  answerImageDraft.value = null;
  answerImageError.value = '';
}

function nextAnswerSortOrder(examType: string) {
  const orders = props.data.answerEntries
    .filter((entry) => entry.examType === examType && typeof entry.sortOrder === 'number')
    .map((entry) => entry.sortOrder as number);
  return orders.length ? Math.min(...orders) - 1 : -1;
}

function openRtsImport() {
  rtsImportText.value = '';
  rtsImportPreviewed.value = false;
  rtsImportError.value = '';
  rtsImportNotice.value = '';
  rtsImportOpen.value = true;
  nextTick(() => rtsImportInput.value?.focus());
}

function closeRtsImport() {
  rtsImportOpen.value = false;
  nextTick(() => rtsImportButton.value?.focus());
}

function showRtsImportPreview() {
  rtsImportPreviewed.value = true;
  rtsImportError.value = rtsImportRows.value.length ? '' : '请输入至少一条 RTS 答案。';
}

async function saveRtsImport() {
  if (selectedAnswerType.value !== 'RTS' || !rtsImportOpen.value || !validRtsImportRows.value.length) return;
  rtsImportError.value = '';
  const rows = validRtsImportRows.value;
  const skipped = rtsImportRows.value.length - rows.length;
  const answers = rows.map(({ title, answer, platformRefs }) => ({ id: crypto.randomUUID(), title, answer, platformRefs }));
  if (IS_LOCAL_DEV) {
    const now = new Date().toISOString();
    const firstOrder = nextAnswerSortOrder('RTS') - answers.length + 1;
    const entries = answers.map((answer, index) => ({ ...answer, examType: 'RTS', createdAt: now, updatedAt: now, sortOrder: firstOrder + index }));
    if (!props.saveLocal({ ...props.data, answerEntries: [...entries, ...props.data.answerEntries] })) return;
  } else if (!await props.saveRtsImportToCloud(answers, (message) => {
    rtsImportError.value = message;
  })) {
    return;
  }
  rtsImportNotice.value = `已暂存 ${answers.length} 条 RTS 答案${skipped ? `，跳过 ${skipped} 条` : ''}。`;
  closeRtsImport();
}

function toggleAnswerManualSort() {
  if (answerManualSortMode.value) {
    answerManualSortMode.value = false;
    draggingAnswerId.value = '';
    return;
  }
  if (!selectedAnswerType.value) return;
  answerSearch.value = '';
  answerPlatformFilter.value = '全部';
  answerBulkMode.value = false;
  selectedAnswerIds.value = [];
  answerManualSortMode.value = true;
}

function toggleAnswerBulkMode() {
  answerBulkMode.value = !answerBulkMode.value;
  selectedAnswerIds.value = [];
  answerManualSortMode.value = false;
  draggingAnswerId.value = '';
}

function toggleAnswerSelection(id: string) {
  selectedAnswerIds.value = selectedAnswerIds.value.includes(id)
    ? selectedAnswerIds.value.filter((selectedId) => selectedId !== id)
    : [...selectedAnswerIds.value, id];
}

function toggleQuestionExpand(id: string) {
  expandedQuestionIds.value = expandedQuestionIds.value.includes(id)
    ? expandedQuestionIds.value.filter((expandedId) => expandedId !== id)
    : [...expandedQuestionIds.value, id];
}

function deleteSelectedAnswers() {
  const ids = new Set(selectedAnswerIds.value);
  const selected = props.data.answerEntries.filter((entry) => entry.examType === selectedAnswerType.value && ids.has(entry.id));
  if (!selected.length || !confirm('确定删除选中的 ' + selected.length + ' 条答案吗？此操作无法撤销。')) return;
  const selectedIds = new Set(selected.map((entry) => entry.id));
  if (!props.saveLocal({ ...props.data, answerEntries: props.data.answerEntries.filter((entry) => !selectedIds.has(entry.id)) })) return;
  if (IS_LOCAL_DEV) selected.forEach((entry) => {
    if (entry.imageVersion) localStorage.removeItem(localDiImageKey(entry.imageVersion));
  });
  if (selectedIds.has(editingAnswerId.value)) closeAnswerEditor();
  selectedAnswerIds.value = [];
  answerBulkMode.value = false;
}

function startAnswerDrag(id: string, event: DragEvent) {
  if (!answerManualSortMode.value) return;
  event.dataTransfer?.setData('text/plain', id);
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    const row = (event.currentTarget as HTMLElement).closest('.answer-detail-row');
    if (row) event.dataTransfer.setDragImage(row, 36, 36);
  }
  draggingAnswerId.value = id;
}

function finishAnswerDrag() {
  draggingAnswerId.value = '';
}

function dropAnswerAt(targetId: string) {
  const sourceId = draggingAnswerId.value;
  if (!answerManualSortMode.value || !sourceId || sourceId === targetId) return;
  const ordered = [...answerRows.value];
  const sourceIndex = ordered.findIndex((entry) => entry.id === sourceId);
  const targetIndex = ordered.findIndex((entry) => entry.id === targetId);
  if (sourceIndex < 0 || targetIndex < 0) return;

  const [source] = ordered.splice(sourceIndex, 1);
  ordered.splice(targetIndex, 0, source);
  const sortOrderById = new Map(ordered.map((entry, index) => [entry.id, index]));
  props.saveLocal({
    ...props.data,
    answerEntries: props.data.answerEntries.map((entry) => sortOrderById.has(entry.id)
      ? { ...entry, sortOrder: sortOrderById.get(entry.id) }
      : entry),
  });
  draggingAnswerId.value = '';
}

function moveAnswer(id: string, direction: -1 | 1) {
  if (!answerManualSortMode.value) return;
  const ordered = [...answerRows.value];
  const index = ordered.findIndex((entry) => entry.id === id);
  const targetIndex = index + direction;
  if (index < 0 || targetIndex < 0 || targetIndex >= ordered.length) return;
  [ordered[index], ordered[targetIndex]] = [ordered[targetIndex], ordered[index]];
  const sortOrderById = new Map(ordered.map((entry, order) => [entry.id, order]));
  props.saveLocal({
    ...props.data,
    answerEntries: props.data.answerEntries.map((entry) => sortOrderById.has(entry.id)
      ? { ...entry, sortOrder: sortOrderById.get(entry.id) }
      : entry),
  });
}

function optimizeAnswerText() {
  const normalizeLine = (line: string) => {
    const text = line.trim().replace(/\s+([,.;:!?])/g, '$1');
    if (!text) return '';
    const capitalized = text
      .replace(/(^|[.!?]\s+)([a-z])/g, (_, prefix: string, letter: string) => `${prefix}${letter.toUpperCase()}`)
      .replace(/\bi\b/g, 'I');
    if (/[.!?。！？…:：]$/.test(capitalized)) return capitalized;
    return `${capitalized}${/[A-Za-z]/.test(capitalized) ? '.' : '。'}`;
  };

  answerContent.value = answerContent.value
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')
    .split('\n')
    .map(normalizeLine)
    .filter(Boolean)
    .join('\n')
    .trim();
}

async function saveAnswer() {
  if (answerImageBusy.value) return;
  const platformRefs = answerPlatformRefs.value
    .map((ref) => ({ platform: ref.platform, questionNumber: ref.questionNumber.trim() }))
    .filter((ref) => ref.questionNumber);
  const title = answerTitle.value.trim();
  const question = answerQuestion.value.trim();
  const answer = answerContent.value.trim();
  if (!platformRefs.length || !title || !answer || (answerExamType.value.trim().toUpperCase() === 'WE' && !question)) {
    alert(answerExamType.value.trim().toUpperCase() === 'WE'
      ? '请填写WE题目、至少一个平台题号、答案标题和答案内容。'
      : '请至少填写一个平台题号、答案标题和答案内容。');
    return;
  }
  const now = new Date().toISOString();
  const examType = answerExamType.value.trim() || 'DI';
  const questionZh = answerQuestionZh.value.trim() || undefined;
  const answerZh = answerContentZh.value.trim() || undefined;
  const phrases = parsePhrasesFromEditor(answerPhrasesText.value);
  const logicZh = parseLinesFromEditor(answerLogicZhText.value);
  const entry: AnswerEntry = {
    id: editingAnswerId.value || (answerDraftId ||= crypto.randomUUID()),
    examType,
    platformRefs,
    title,
    question: question || undefined,
    questionZh,
    answer,
    answerZh,
    phrases,
    logicZh,
    metaTags: editingOriginal.value?.metaTags,
    speakerTarget: editingOriginal.value?.speakerTarget,
    notes: editingOriginal.value?.notes,
    createdAt: now,
    updatedAt: now,
    ...(editingAnswerId.value ? {} : { sortOrder: nextAnswerSortOrder(examType) }),
  };
  if (supportsAnswerImage.value && !IS_LOCAL_DEV) {
    if (await props.saveDiAnswerToCloud(entry, editingOriginal.value, answerImageDraft.value, (message) => {
      answerEditorError.value = message;
    })) closeAnswerEditor();
    return;
  }
  if (editingOriginal.value) {
    const latest = props.data.answerEntries.find(item => item.id === entry.id);
    const original = editingOriginal.value;
    if (!latest || latest.answer !== original.answer || latest.title !== original.title || latest.question !== original.question
      || latest.questionZh !== original.questionZh || latest.answerZh !== original.answerZh
      || JSON.stringify(latest.phrases) !== JSON.stringify(original.phrases)
      || JSON.stringify(latest.logicZh) !== JSON.stringify(original.logicZh)
      || JSON.stringify(latest.platformRefs) !== JSON.stringify(original.platformRefs)) {
      answerEditorError.value = '这条答案已变化，请保留输入内容并核对最新答案。';
      return;
    }
  }
  const previousImage = editingOriginal.value?.imageVersion;
  const newImage = IS_LOCAL_DEV && typeof answerImageDraft.value === 'string' ? answerImageDraft.value : undefined;
  if (supportsAnswerImage.value) {
    entry.imageVersion = newImage ? crypto.randomUUID() : answerImageDraft.value === null ? undefined : previousImage;
  }
  const answerEntries = editingAnswerId.value
    ? props.data.answerEntries.map((item) => item.id === editingAnswerId.value ? { ...item, ...entry, createdAt: item.createdAt, updatedAt: now } : item)
    : [entry, ...props.data.answerEntries];
  try {
    if (newImage && entry.imageVersion) localStorage.setItem(localDiImageKey(entry.imageVersion), newImage);
  } catch {
    answerEditorError.value = '浏览器本地空间不足，请选择更小的图片。';
    return;
  }
  if (!props.saveLocal({ ...props.data, answerEntries })) {
    if (newImage && entry.imageVersion) localStorage.removeItem(localDiImageKey(entry.imageVersion));
    return;
  }
  if (IS_LOCAL_DEV && previousImage && previousImage !== entry.imageVersion) localStorage.removeItem(localDiImageKey(previousImage));
  closeAnswerEditor();
}

function editAnswer(entry: AnswerEntry) {
  resetAnswerDraft();
  answerExamType.value = entry.examType;
  answerPlatformRefs.value = fixedAnswerPlatformRefs(entry.platformRefs);
  answerTitle.value = entry.title;
  answerQuestion.value = entry.question || '';
  answerQuestionZh.value = entry.questionZh || '';
  answerContent.value = entry.answer;
  answerContentZh.value = entry.answerZh || '';
  answerPhrasesText.value = formatPhrasesForEditor(entry.phrases);
  answerLogicZhText.value = (entry.logicZh || []).join('\n');
  editingAnswerId.value = entry.id;
  editingOriginal.value = entry;
  answerEditorOpen.value = true;
  nextTick(() => answerTitleInput.value?.focus());
}

function deleteAnswer(id: string) {
  const entry = props.data.answerEntries.find((item) => item.id === id);
  if (!entry || !confirm(`确定删除「${entry.title}」吗？`)) return;
  if (!props.saveLocal({ ...props.data, answerEntries: props.data.answerEntries.filter((item) => item.id !== id) })) return;
  if (IS_LOCAL_DEV && entry.imageVersion) localStorage.removeItem(localDiImageKey(entry.imageVersion));
  selectedAnswerIds.value = selectedAnswerIds.value.filter((selectedId) => selectedId !== id);
  if (editingAnswerId.value === id) closeAnswerEditor();
}

function escapePrintHtml(value: string) {
  return value.replace(/[&<>\"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[character] || character));
}

function answerPrintHtml(value: string) {
  const normalized = value
    .replace(/\r\n?/g, '\n')
    .replace(/[\t \u00a0]+/g, ' ')
    .replace(/(\d)\s*[‐‑‒–—−]\s*(\d)/g, '$1-$2')
    .replace(/\n{3,}/g, '\n\n');
  return normalized
    .split('\n')
    .map((line) => line ? `<p>${escapePrintHtml(line)}</p>` : '<p class="body-gap" aria-hidden="true"></p>')
    .join('');
}

function answerExportFilename(title: string, ext = 'txt') {
  const safeTitle = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/[. ]+$/g, '')
    .trim();
  return `${safeTitle || 'PTE 答案'}.${ext}`;
}

function downloadTextFile(content: string, filename: string, mimeType: string) {
  const blob = new Blob([`\uFEFF${content}`], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportAnswersForAi(entriesInput?: AnswerEntry[]) {
  const entries = entriesInput ?? answerRows.value;
  if (!entries.length) {
    alert(`还没有可导出的 ${selectedAnswerType.value} 答案。`);
    return;
  }

  const type = selectedAnswerType.value;
  const typeLabel = answerTypeNames[type] || type;
  const now = new Date();
  const dateStamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const generatedAt = now.toLocaleString('zh-CN', { hour12: false });
  const promptHint = type === 'FIB-R' || type === 'FIB-RW'
    ? `请根据以下我的 PTE ${type} 错题原句与记录，帮我按「固定搭配 / 词义辨析 / 语法词性 / 逻辑衔接 / 高频生词」归类总结高频失分点，提炼易混词对比表，并给出针对性复习建议。`
    : `请根据以下我的 PTE ${type}（${typeLabel}）答案与记录，帮我总结高频考点、易错表达和可复用的提分模板。`;

  const sections = entries.map((entry, index) => {
    const refs = entry.platformRefs.map((ref) => `${ref.platform} #${ref.questionNumber}`).join('；') || '未填写';
    const timeText = entry.updatedAt
      ? new Date(entry.updatedAt).toLocaleString('zh-CN', { hour12: false })
      : entry.createdAt
        ? new Date(entry.createdAt).toLocaleString('zh-CN', { hour12: false })
        : '';
    const lines = [
      `## ${index + 1}. ${entry.title}`,
      '',
      `- **平台题号**：${refs}`,
      ...(timeText ? [`- **更新时间**：${timeText}`] : []),
      ...(entry.metaTags?.length ? [`- **标签**：${entry.metaTags.join('、')}`] : []),
    ];
    if (entry.question) {
      const quoted = entry.question
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => (line.trim() ? `> ${line}` : '>'))
        .join('\n');
      lines.push('', type === 'FIB-R' || type === 'FIB-RW' ? '**原句 / 原文**' : '**题目**', quoted);
    }
    lines.push(
      '',
      type === 'FIB-R' || type === 'FIB-RW' ? '**我的记录**' : '**答案内容**',
      entry.answer.replace(/\r\n?/g, '\n'),
    );
    if (entry.phrases?.length) {
      lines.push(
        '',
        '**词组 / 搭配**',
        ...entry.phrases.map((phrase) => phrase.zh ? `- \`${phrase.en}\`：${phrase.zh}` : `- \`${phrase.en}\``),
      );
    }
    if (entry.notes?.length) {
      lines.push('', '**补充备注**', ...entry.notes.map((note) => `- ${note}`));
    }
    return lines.join('\n');
  });

  const content = [
    `# PTE ${type} AI 分析素材`,
    '',
    `- 题型：${type}（${typeLabel}）`,
    `- 条目数：${entries.length} 题`,
    `- 导出时间：${generatedAt}`,
    '',
    `> 可直接附给 AI 的分析指令参考：${promptHint}`,
    '',
    '---',
    '',
    sections.join('\n\n---\n\n'),
    '',
  ].join('\n');

  const suffix = entriesInput ? `_已选${entries.length}题` : '';
  downloadTextFile(
    content,
    answerExportFilename(`${type} AI分析素材_${dateStamp}${suffix}`, 'md'),
    'text/markdown;charset=utf-8',
  );
}

function exportSelectedAnswersForAi() {
  const ids = new Set(selectedAnswerIds.value);
  const selected = answerRows.value.filter((entry) => ids.has(entry.id));
  if (!selected.length) return;
  exportAnswersForAi(selected);
}

function exportAnswersToTxt() {
  const entries = exportAnswerRows.value;
  if (!entries.length) {
    alert(`还没有 ${selectedAnswerType.value} 题型的答案可导出。`);
    return;
  }

  const exportTitle = `${selectedAnswerType.value} 答案`;
  const generatedAt = new Date().toLocaleString('zh-CN', { hour12: false });
  const content = [
    `${exportTitle}（共 ${entries.length} 条）`,
    `导出时间：${generatedAt}`,
    '',
    ...entries.flatMap((entry, index) => [
      `【${index + 1}】${entry.examType}｜${entry.title}`,
      `平台题号：${entry.platformRefs.map((ref) => `${ref.platform} #${ref.questionNumber}`).join('；')}`,
      ...(entry.question ? [`${selectedAnswerType.value === 'FIB-R' || selectedAnswerType.value === 'FIB-RW' ? '原句' : '题目'}：${entry.question.replace(/\r\n?/g, '\n')}`] : []),
      '答案：',
      entry.answer.replace(/\r\n?/g, '\n'),
      '',
      '----------------------------------------',
      '',
    ]),
  ].join('\n');
  downloadTextFile(content, answerExportFilename(exportTitle, 'txt'), 'text/plain;charset=utf-8');
}

async function exportAnswersToPdf() {
  const entries = exportAnswerRows.value;
  if (!entries.length) {
    alert(`还没有 ${selectedAnswerType.value} 题型的答案可导出。`);
    return;
  }
  if (isExportingAnswersPdf.value) return;

  const exportTitle = `${selectedAnswerType.value} 答案`;
  const generatedAt = new Date().toLocaleString('zh-CN', { hour12: false });
  const printWindow = window.open('', '_blank');
  if (!printWindow) {
    alert('请允许打开新窗口，然后重试 PDF 导出。');
    return;
  }

  const content = entries.map((entry, index) => `
    <article class="answer">
      <div class="answer-heading">
        <div class="answer-meta">${escapePrintHtml(entry.examType)}${entry.platformRefs.map((ref) => ` · ${escapePrintHtml(ref.platform)} #${escapePrintHtml(ref.questionNumber)}`).join('')}</div>
        <span class="number">${String(index + 1).padStart(2, '0')}</span>
      </div>
      <h2>${escapePrintHtml(entry.title)}</h2>
      ${entry.question ? `<div class="prompt"><strong>题目：</strong>${escapePrintHtml(entry.question)}</div>` : ''}
      <div class="body">${answerPrintHtml(entry.answer)}</div>
    </article>`).join('');

  isExportingAnswersPdf.value = true;
  try {
    printWindow.document.open();
    printWindow.document.write(`<!doctype html>
      <html lang="zh-CN"><head><meta charset="utf-8"><title>${escapePrintHtml(exportTitle)}</title>
      <style>
        @page { size: A4; margin: 17mm; }
        * { box-sizing: border-box; }
        html { font-family: Arial, "PingFang SC", "Microsoft YaHei", sans-serif; color: #222; font-weight: 400; }
        body { max-width: 176mm; margin: 0 auto; background: #fff; }
        .print-action { padding: 12px 0; color: #333; font-size: 13px; }
        .print-action button { margin-right: 10px; padding: 7px 14px; font: inherit; font-weight: 500; cursor: pointer; }
        .cover { padding: 19px 22px; border: 1px solid #d9e2ff; border-radius: 12px; background: linear-gradient(112deg, #fbfdff, #f0efff); break-inside: avoid; }
        .cover-brand { color: #4d66bc; font-size: 10pt; font-weight: 600; letter-spacing: .08em; }
        h1 { margin: 17px 0 15px; color: #192c59; font-size: 26pt; font-weight: 600; line-height: 1.2; }
        .cover-meta { padding-top: 11px; border-top: 1px solid #dce4f4; color: #4e5f84; font-size: 9pt; line-height: 1.6; }
        .answers { margin-top: 10mm; }
        .answer { margin: 0 0 10mm; padding-top: 6mm; border-top: 1px solid #d9dfe9; }
        .answer:first-child { padding-top: 0; border-top: 0; }
        .answer-heading { display: flex; justify-content: space-between; gap: 12px; break-after: avoid; }
        .answer-meta, .number { color: #4564b5; font-size: 9pt; font-weight: 500; }
        h2 { margin: 7px 0 11px; color: #222; font-size: 15pt; font-weight: 600; line-height: 1.4; break-after: avoid; }
        .prompt { margin-bottom: 10px; color: #333; font-size: 10.5pt; line-height: 1.6; white-space: pre-wrap; }
        strong { font-weight: 600; }
        .body { color: #222; font-size: 11.5pt; font-weight: 400; line-height: 1.7; }
        .body p { margin: 0; orphans: 2; widows: 2; }
        .body-gap { min-height: 1.7em; }
        .document-footer { margin-top: 12mm; color: #666; font-size: 8pt; text-align: center; }
        @media screen { body { padding: 0 16px 24px; } }
        @media print { .print-action { display: none; } .cover { print-color-adjust: exact; -webkit-print-color-adjust: exact; } }
      </style></head><body>
      <div class="print-action"><button type="button" id="print-button">打印 / 保存为 PDF</button>在打印窗口中选择“保存为 PDF”</div>
      <header class="cover"><div class="cover-brand">PTE STUDY · ANSWER COLLECTION</div><h1>${escapePrintHtml(exportTitle)}</h1><div class="cover-meta">共 ${entries.length} 条答案　·　导出于 ${generatedAt}　·　按平台题号整理</div></header>
      <main class="answers">${content}</main>
      <footer class="document-footer">PTE Study Planner · ${escapePrintHtml(exportTitle)}</footer>
      </body></html>`);
    printWindow.document.close();
    printWindow.document.getElementById('print-button')?.addEventListener('click', () => printWindow.print());
    await printWindow.document.fonts.ready;
    await new Promise<void>((resolve) => printWindow.requestAnimationFrame(() => printWindow.requestAnimationFrame(() => resolve())));
    if (!printWindow.closed) {
      printWindow.focus();
      printWindow.print();
    }
  } catch (error) {
    console.error('Failed to open answers print view', error);
    alert('无法打开打印窗口，请稍后重试。');
  } finally {
    isExportingAnswersPdf.value = false;
  }
}
</script>

<template>
  <section v-if="active" class="page answers-page">
    <header v-if="!selectedAnswerType" class="answer-page-header">
      <div class="answer-page-heading">
        <div>
          <h2>我的答案库</h2>
          <p>按口语、写作、听力和阅读 4 科整理，点击任意题型查看并维护答案。</p>
        </div>
        <span class="answer-total-count">共 {{ data.answerEntries.length }} 条答案</span>
      </div>
    </header>

    <section v-if="!selectedAnswerType" class="answer-picker" aria-label="选择题型">
      <div class="answer-type-groups">
        <section v-for="group in answerTypeGroupsWithExtras" :key="group.name" class="answer-type-group" :style="{ '--answer-group-accent': group.color }">
          <div class="answer-type-group-heading">
            <span class="answer-group-dot" aria-hidden="true"></span>
            <h3>{{ group.name }}</h3>
            <small>{{ group.types.length }} 个题型</small>
          </div>
          <div class="answer-type-grid">
            <button
              v-for="type in group.types"
              :key="type"
              class="answer-type-card"
              :class="{ 'has-items': (answerCountsByType[type] || 0) > 0, 'is-empty': !(answerCountsByType[type] || 0) }"
              :style="answerTypeStyle(type)"
              type="button"
              :aria-label="'查看 ' + type + ' ' + (answerTypeEnglishNames[type] || type) + ' ' + (answerTypeNames[type] || '题型') + ' 答案'"
              @click="selectAnswerType(type)"
            >
              <span class="answer-type-card-icon" :class="{ 'is-fib-rw': type === 'FIB-RW' }">{{ type }}</span>
              <span class="answer-type-card-text">
                <strong class="answer-type-chinese">{{ answerTypeNames[type] || type }}</strong>
                <span class="answer-type-english" :title="answerTypeEnglishNames[type] || type">{{ answerTypeEnglishNames[type] || type }}</span>
                <small>{{ answerCountsByType[type] ? `${answerCountsByType[type]} 条答案 →` : '0 条答案' }}</small>
              </span>
            </button>
          </div>
        </section>
      </div>
    </section>

    <section v-else class="answer-detail" :style="answerTypeStyle(selectedAnswerType)">
      <div class="answer-back-bar">
        <button class="answer-back-button" type="button" @click="returnToAnswerTypes"><ChevronLeft :size="16" />重新选择题型</button>
        <span class="answer-selected-count">共 {{ selectedAnswerCount }} 条答案</span>
      </div>

      <div class="answer-selected-hero">
        <div class="answer-selected-heading">
          <span class="answer-selected-mark" :class="{ 'is-fib-rw': selectedAnswerType === 'FIB-RW' }">{{ selectedAnswerType }}</span>
          <div>
            <h2>{{ selectedAnswerType }} · {{ answerTypeNames[selectedAnswerType] || selectedAnswerType }}</h2>
            <p>管理当前题型的全部答案，支持 PDF / TXT 导出、排序与批量操作</p>
          </div>
        </div>
        <div class="answer-detail-actions">
          <button type="button" :disabled="!selectedAnswerCount" @click="emit('open-shadowing', { examType: selectedAnswerType })"><Headphones :size="15" />去跟读</button>
          <button type="button" title="导出结构化 Markdown 文件，方便直接发给 AI 分析" :disabled="!answerRows.length" @click="exportAnswersForAi()"><Sparkles :size="15" />导出给 AI</button>
          <button type="button" title="打开打印窗口，选择保存为 PDF" :disabled="!selectedAnswerCount || isExportingAnswersPdf" @click="exportAnswersToPdf"><FileDown :size="15" />{{ isExportingAnswersPdf ? '打开中…' : 'PDF' }}</button>
          <button type="button" :disabled="!selectedAnswerCount" @click="exportAnswersToTxt"><FileDown :size="15" />TXT</button>
          <button v-if="selectedAnswerType === 'RTS'" ref="rtsImportButton" type="button" @click="openRtsImport"><ClipboardList :size="15" />批量导入</button>
          <button class="answer-primary-button" type="button" @click="openAnswerEditor"><Plus :size="16" />录入答案</button>
        </div>
      </div>

      <section class="answer-detail-panel" aria-label="当前题型答案列表">
        <p v-if="selectedAnswerType === 'RTS' && rtsImportNotice" class="answer-mode-hint" role="status">{{ rtsImportNotice }}</p>

        <div class="answer-detail-toolbar">
          <input v-model="answerSearch" :disabled="answerManualSortMode" type="search" aria-label="搜索当前题型答案" placeholder="搜索标题、平台题号或答案正文...">
          <select v-model="answerPlatformFilter" :disabled="answerManualSortMode" aria-label="筛选平台">
            <option value="全部">全部平台</option>
            <option v-for="option in answerReferencePlatforms" :key="option" :value="option">{{ option }}</option>
          </select>
          <button type="button" :class="{ 'is-active': answerManualSortMode }" @click="toggleAnswerManualSort"><GripVertical :size="15" />{{ answerManualSortMode ? '完成排序' : '调整排序' }}</button>
          <button type="button" :class="{ 'is-active': answerBulkMode }" @click="toggleAnswerBulkMode"><ClipboardList :size="14" />{{ answerBulkMode ? '取消批量' : '批量操作' }}</button>
          <button v-if="answerBulkMode" class="answer-bulk-export-button" type="button" :disabled="!selectedAnswerIds.length" @click="exportSelectedAnswersForAi"><Sparkles :size="14" />导出给 AI ({{ selectedAnswerIds.length }})</button>
          <button v-if="answerBulkMode" class="answer-bulk-delete-button" type="button" :disabled="!selectedAnswerIds.length" @click="deleteSelectedAnswers">删除选中 ({{ selectedAnswerIds.length }})</button>
        </div>
        <p v-if="answerManualSortMode" class="answer-mode-hint">拖动左侧手柄，或使用上下按钮调整当前题型的顺序。</p>
        <p v-else-if="answerBulkMode" class="answer-mode-hint">勾选条目后，可批量导出为 AI 分析文件（.md）或删除选中项。</p>

        <div v-if="answerRows.length" class="answer-detail-list" :class="{ 'is-sorting': answerManualSortMode }">
          <article
            v-for="(entry, index) in answerRows"
            :key="entry.id"
            class="answer-detail-row"
            :class="{ 'is-dragging': draggingAnswerId === entry.id, 'is-selected': selectedAnswerIds.includes(entry.id) }"
            @dragover.prevent
            @drop="dropAnswerAt(entry.id)"
          >
            <div class="answer-row-top">
              <div class="answer-row-title-line">
                <input
                  v-if="answerBulkMode"
                  class="answer-row-checkbox"
                  type="checkbox"
                  :checked="selectedAnswerIds.includes(entry.id)"
                  :aria-label="'选择 ' + entry.title"
                  @change="toggleAnswerSelection(entry.id)"
                >
                <span v-else-if="answerManualSortMode" class="answer-drag-handle" draggable="true" aria-label="拖动调整顺序" @dragstart="startAnswerDrag(entry.id, $event)" @dragend="finishAnswerDrag"><GripVertical :size="18" /></span>
                <span v-else class="answer-row-number">{{ String(index + 1).padStart(2, '0') }}</span>
                <h3 :title="entry.title">{{ entry.title }}</h3>
              </div>
              <div v-if="entry.platformRefs.length" class="answer-row-platforms">
                <span v-for="ref in entry.platformRefs" :key="ref.platform + '-' + ref.questionNumber" class="answer-row-platform" :class="answerPlatformClass(ref.platform)">{{ ref.platform }} #{{ ref.questionNumber }}</span>
              </div>
            </div>

            <div class="answer-row-content">
              <div v-if="entry.metaTags?.length || entry.phrases?.length || entry.logicZh?.length" class="answer-row-badges">
                <span v-for="tag in entry.metaTags || []" :key="tag" class="answer-row-badge is-meta">{{ tag }}</span>
                <span v-if="entry.phrases?.length" class="answer-row-badge">{{ entry.phrases.length }} 条词组</span>
                <span v-if="entry.logicZh?.length" class="answer-row-badge is-logic">含中文逻辑</span>
              </div>
              <p
                v-if="entry.question"
                class="answer-row-question"
                :class="{ 'is-expanded': expandedQuestionIds.includes(entry.id) }"
                :title="expandedQuestionIds.includes(entry.id) ? '点击收起' : '点击展开查看完整内容'"
                role="button"
                tabindex="0"
                @click="toggleQuestionExpand(entry.id)"
                @keydown.enter.prevent="toggleQuestionExpand(entry.id)"
                @keydown.space.prevent="toggleQuestionExpand(entry.id)"
              ><span>{{ isFibReadingType ? '原句：' : '题目：' }}{{ entry.question }}</span></p>
              <DiAnswerImage v-if="entry.imageVersion" :title="entry.title" :version="entry.imageVersion" :draft="pendingImages[entry.imageVersion]" :password="appPassword" />
              <p class="answer-row-preview">{{ entry.answer }}</p>
            </div>

            <div class="answer-row-foot">
              <time v-if="entry.updatedAt">更新于 {{ new Date(entry.updatedAt).toLocaleString('zh-CN', { hour12: false }) }}</time>
              <span v-else class="answer-row-time-empty">已保存</span>
              <div class="answer-row-actions">
                <template v-if="answerManualSortMode">
                  <button type="button" :disabled="index === 0" aria-label="上移答案" @click="moveAnswer(entry.id, -1)">↑</button>
                  <button type="button" :disabled="index === answerRows.length - 1" aria-label="下移答案" @click="moveAnswer(entry.id, 1)">↓</button>
                </template>
                <button type="button" @click="emit('open-shadowing', { examType: entry.examType, answerId: entry.id })"><Headphones :size="14" />跟读</button>
                <button type="button" @click="editAnswer(entry)"><PencilLine :size="14" />编辑</button>
                <button type="button" @click="deleteAnswer(entry.id)"><Trash2 :size="14" />删除</button>
              </div>
            </div>
          </article>
        </div>
        <div v-else class="answer-detail-empty">
          <span><BookOpen :size="22" /></span>
          <strong>{{ selectedAnswerCount ? '没有符合条件的答案' : '这个题型还没有答案' }}</strong>
          <p>{{ selectedAnswerCount ? '试试其他关键词或平台。' : '点击“录入答案”，建立第一条内容。' }}</p>
        </div>
      </section>
    </section>

    <div v-if="answerEditorOpen" class="answer-editor-overlay" :style="answerTypeStyle(selectedAnswerType)" role="dialog" aria-modal="true" aria-labelledby="answer-editor-title" @click.self="closeAnswerEditor" @keydown.esc="closeAnswerEditor">
      <form class="answer-editor-dialog" @submit.prevent="saveAnswer" @paste="pasteAnswerImage">
        <div class="answer-editor-heading">
          <div>
            <span class="answer-editor-eyebrow">答案库</span>
            <h2 id="answer-editor-title">{{ editingAnswerId ? '编辑' : '录入' }} {{ selectedAnswerType }} 答案</h2>
            <p>保存后将显示在当前题型的答案列表中。</p>
          </div>
          <button type="button" aria-label="关闭" @click="closeAnswerEditor"><X :size="16" /></button>
        </div>
        <div class="answer-editor-body">
          <label class="answer-editor-field">
            <span>答案标题</span>
            <input ref="answerTitleInput" v-model="answerTitle" type="text" required placeholder="例如：城市交通图表">
          </label>
          <div class="answer-editor-ref-grid">
            <label v-for="ref in answerPlatformRefs" :key="ref.platform" class="answer-editor-field">
              <span>{{ ref.platform }}题号</span>
              <input v-model="ref.questionNumber" type="text" :placeholder="ref.platform + '题号'">
            </label>
          </div>
          <label v-if="selectedAnswerType === 'WE' || selectedAnswerType === 'RTS' || isFibReadingType || answerQuestion" class="answer-editor-field">
            <span>{{ selectedAnswerType === 'WE' ? 'WE 题目' : isFibReadingType ? '错空原句 / 原文（可选）' : '英文原题（可选）' }}</span>
            <textarea v-model="answerQuestion" :required="selectedAnswerType === 'WE'" :placeholder="selectedAnswerType === 'WE' ? '输入本篇 WE 的题目' : isFibReadingType ? '可保留插件自动抓取的错空原句或手动补充，导出给 AI 分析时会一并附上' : '输入 RTS 英文原题'"></textarea>
          </label>
          <section v-if="supportsAnswerImage" class="answer-editor-field di-image-field" aria-labelledby="di-image-label">
            <span id="di-image-label">题目图片（可选）</span>
            <div class="di-image-input" role="group" aria-labelledby="di-image-label" tabindex="0">
              <div class="di-image-controls">
                <p>{{ answerImageBusy ? '正在处理图片…' : '复制图片后，回到这里按 ⌘V 或 Ctrl+V。' }}</p>
                <div>
                  <button type="button" :disabled="!canSaveDiAnswer()" @click="diImageFile?.click()">{{ answerImageDraft || answerImageVersion ? '替换图片' : '选择图片' }}</button>
                  <input ref="diImageFile" type="file" accept="image/*" aria-label="选择题目图片" hidden @change="pickAnswerImage">
                  <button v-if="answerImageDraft || answerImageVersion" type="button" :disabled="answerImageBusy || !canSaveDiAnswer()" @click="removeAnswerImage">移除图片</button>
                </div>
              </div>
              <DiAnswerImage v-if="answerImageDraft || answerImageVersion" :title="answerTitle.trim() || `${selectedAnswerType} 题目图片`" :draft="answerImageDraft || (answerImageVersion ? pendingImages[answerImageVersion] : undefined)" :version="answerImageVersion" :password="appPassword" />
            </div>
            <p v-if="answerImageError" class="rts-import-error" role="alert">{{ answerImageError }}</p>
          </section>
          <label class="answer-editor-field">
            <span>{{ isFibReadingType ? '错题记录 / 笔记' : '答案内容' }}</span>
            <textarea v-model="answerContent" required :placeholder="isFibReadingType ? '记录错因、固定搭配、易混词辨析等，换行会在列表和导出的 AI 分析文件中保留。' : '在这里录入完整答案，换行会在跟读页和导出的 PDF / TXT 中保留。'"></textarea>
          </label>
          <details v-if="selectedAnswerType === 'DI' || selectedAnswerType === 'RL' || selectedAnswerType === 'RTS' || answerPhrasesText || answerContentZh || answerLogicZhText || answerQuestionZh" class="answer-editor-extras">
            <summary>跟读扩展内容（词组 / 译文 / 中文逻辑）</summary>
            <div class="answer-editor-extras-body">
              <label v-if="selectedAnswerType === 'DI' || selectedAnswerType === 'RL' || answerPhrasesText" class="answer-editor-field">
                <span>跟读词组（每行一条，格式：英文 | 中文）</span>
                <textarea v-model="answerPhrasesText" placeholder="例如：music streaming | 音乐流媒体"></textarea>
              </label>
              <label v-if="selectedAnswerType === 'RL' || answerLogicZhText" class="answer-editor-field">
                <span>原音频中文逻辑梳理（每行一条）</span>
                <textarea v-model="answerLogicZhText" placeholder="原音频题可在此填写中文逻辑要点"></textarea>
              </label>
              <label v-if="selectedAnswerType === 'RTS' || answerQuestionZh" class="answer-editor-field">
                <span>题干中文翻译（可选）</span>
                <textarea v-model="answerQuestionZh" placeholder="输入英文原题对应的中文翻译"></textarea>
              </label>
              <label v-if="selectedAnswerType === 'RTS' || answerContentZh" class="answer-editor-field">
                <span>答案中文翻译（可选）</span>
                <textarea v-model="answerContentZh" placeholder="输入英文答案对应的中文翻译"></textarea>
              </label>
            </div>
          </details>
          <p v-if="answerEditorError" class="rts-import-error" role="alert">{{ answerEditorError }}</p>
        </div>
        <div class="answer-editor-footer">
          <button type="button" :disabled="!answerContent.trim()" @click="optimizeAnswerText"><Sparkles :size="15" />文本优化</button>
          <div>
            <button type="button" @click="closeAnswerEditor">取消</button>
            <button class="answer-primary-button" type="submit" :disabled="answerImageBusy"><Save :size="15" />{{ editingAnswerId ? '更新答案' : '保存答案' }}</button>
          </div>
        </div>
      </form>
    </div>

    <div v-if="rtsImportOpen && selectedAnswerType === 'RTS'" class="answer-editor-overlay" :style="answerTypeStyle('RTS')" role="dialog" aria-modal="true" aria-labelledby="rts-import-title" @click.self="closeRtsImport" @keydown.esc.stop="closeRtsImport">
      <form class="answer-editor-dialog" @submit.prevent="saveRtsImport">
        <div class="answer-editor-heading">
          <div>
            <span class="answer-editor-eyebrow">RTS 批量导入</span>
            <h2 id="rts-import-title">批量导入 RTS 答案</h2>
            <p id="rts-import-format">可直接粘贴以「第 1 题：」或「1.」开头的完整版，系统会提取标题、平台题号和英文答案。简版可用 --- 分隔。</p>
          </div>
          <button type="button" aria-label="关闭" @click="closeRtsImport"><X :size="16" /></button>
        </div>
        <div class="answer-editor-body">
          <label class="answer-editor-field">
            <span>粘贴答案</span>
            <textarea ref="rtsImportInput" v-model="rtsImportText" aria-describedby="rts-import-format" :placeholder="'第 1 题：Don’t Understand the Assignment Either / 我也不明白作业内容\n多墨：11057\n英文答案：\nMaybe we can talk to the tutor together.'" @input="rtsImportPreviewed = false; rtsImportError = ''"></textarea>
          </label>
          <p v-if="rtsImportError" class="rts-import-error" role="alert">{{ rtsImportError }}</p>
          <section v-if="rtsImportRows.length" class="rts-import-preview" aria-label="导入预览">
            <p role="status">共 {{ rtsImportRows.length }} 条，可导入 {{ validRtsImportRows.length }} 条，跳过 {{ rtsImportRows.length - validRtsImportRows.length }} 条。</p>
            <ol>
              <li v-for="row in rtsImportRows" :key="row.number">
                <strong>{{ row.number }}. {{ row.title || '未填写标题' }}</strong>
                <p v-if="row.platformRefs.length" class="rts-import-refs">{{ row.platformRefs.map((ref) => `${ref.platform} #${ref.questionNumber}`).join(' · ') }}</p>
                <p v-if="row.answer" class="rts-import-answer">{{ row.answer }}</p>
                <ul v-if="row.errors.length" class="rts-import-error">
                  <li v-for="(error, index) in row.errors" :key="index">{{ error }}</li>
                </ul>
              </li>
            </ol>
          </section>
        </div>
        <div class="answer-editor-footer">
          <button type="button" :disabled="!rtsImportText.trim()" @click="showRtsImportPreview">预览</button>
          <div>
            <button type="button" @click="closeRtsImport">取消</button>
            <button class="answer-primary-button" type="submit" :disabled="!validRtsImportRows.length || isCloudLoading"><Save :size="15" />{{ isCloudLoading ? '读取云端中…' : '确认导入' }}</button>
          </div>
        </div>
      </form>
    </div>
  </section>
</template>
