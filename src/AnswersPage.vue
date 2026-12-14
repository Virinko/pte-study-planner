<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { BookOpen, ChevronLeft, ClipboardList, FileDown, GripVertical, PencilLine, Plus, Save, Sparkles, Trash2, X } from '@lucide/vue';
import DiAnswerImage from './DiAnswerImage.vue';
import { localDiImageKey, prepareDiAnswerImage } from './diAnswerImage';
import { previewRtsAnswerImport } from './rtsAnswerImport';
import { examTypeOptions } from './normalize';
import type { AnswerEntry, PlatformQuestionRef, PracticePlatform, StudyData } from './types';

type RtsAnswer = Pick<AnswerEntry, 'id' | 'title' | 'answer' | 'platformRefs'>;
type ReportError = (message: string) => void;

const props = defineProps<{
  active: boolean;
  data: Readonly<StudyData>;
  saveLocal: (next: StudyData) => boolean;
  taskTypeColor: (type: string, index: number) => string;
  appPassword: string;
  isCloudLoading: boolean;
  answerEditorSaving: boolean;
  rtsImportSaving: boolean;
  canSaveDiAnswer: () => boolean;
  isRtsImportBusy: () => boolean;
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
const answerPlatformRefs = ref<PlatformQuestionRef[]>(fixedAnswerPlatformRefs());
const answerTitle = ref('');
const answerQuestion = ref('');
const answerContent = ref('');
const editingAnswerId = ref('');
const editingDiAnswer = ref<AnswerEntry>();
const answerImageDraft = ref<string | null>();
const answerImageVersion = computed(() => answerImageDraft.value === undefined ? editingDiAnswer.value?.imageVersion : undefined);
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
const draggingAnswerId = ref('');
const isExportingAnswersPdf = ref(false);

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
  answerContent.value = '';
  editingAnswerId.value = '';
  editingDiAnswer.value = undefined;
  answerDraftId = '';
  answerImageDraft.value = undefined;
  answerImageJob += 1;
  answerImageBusy.value = false;
  answerImageError.value = '';
  answerEditorError.value = '';
}

function answerTypeStyle(type: string) {
  return { '--answer-accent': props.taskTypeColor(type, answerExamTypeOptions.value.indexOf(type)) };
}

function selectAnswerType(type: string) {
  selectedAnswerType.value = type;
  answerExamType.value = type;
  answerSearch.value = '';
  answerPlatformFilter.value = '全部';
  answerManualSortMode.value = false;
  answerBulkMode.value = false;
  selectedAnswerIds.value = [];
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
  if (props.answerEditorSaving) return;
  answerEditorOpen.value = false;
  resetAnswerDraft(true);
}

async function setAnswerImage(file: File) {
  if (props.answerEditorSaving || !props.canSaveDiAnswer()) return;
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
  if (answerExamType.value !== 'DI') return;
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
    answerImageError.value = '一条 DI 答案只能添加一张图片，请复制单张图片。';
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
  if (props.answerEditorSaving || !props.canSaveDiAnswer()) return;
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
  if (props.rtsImportSaving) return;
  rtsImportOpen.value = false;
  nextTick(() => rtsImportButton.value?.focus());
}

function showRtsImportPreview() {
  rtsImportPreviewed.value = true;
  rtsImportError.value = rtsImportRows.value.length ? '' : '请输入至少一条 RTS 答案。';
}

async function saveRtsImport() {
  if (selectedAnswerType.value !== 'RTS' || !rtsImportOpen.value || props.rtsImportSaving || !validRtsImportRows.value.length) return;
  rtsImportError.value = '';
  if (props.isRtsImportBusy()) {
    rtsImportError.value = '请等当前进度保存完成后再导入。';
    return;
  }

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
  rtsImportNotice.value = `已导入 ${answers.length} 条 RTS 答案${skipped ? `，跳过 ${skipped} 条` : ''}。`;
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
  if (props.answerEditorSaving || answerImageBusy.value) return;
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
  const entry: AnswerEntry = {
    id: editingAnswerId.value || (answerDraftId ||= crypto.randomUUID()),
    examType: answerExamType.value.trim() || 'DI',
    platformRefs,
    title,
    question: answerExamType.value.trim().toUpperCase() === 'WE' ? question : undefined,
    answer,
    createdAt: now,
    updatedAt: now,
    ...(editingAnswerId.value ? {} : { sortOrder: nextAnswerSortOrder(answerExamType.value.trim() || 'DI') }),
  };
  if (entry.examType === 'DI' && !IS_LOCAL_DEV) {
    if (await props.saveDiAnswerToCloud(entry, editingDiAnswer.value, answerImageDraft.value, (message) => {
      answerEditorError.value = message;
    })) closeAnswerEditor();
    return;
  }
  const previousImage = editingDiAnswer.value?.imageVersion;
  const newImage = IS_LOCAL_DEV && typeof answerImageDraft.value === 'string' ? answerImageDraft.value : undefined;
  if (entry.examType === 'DI') {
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
  answerContent.value = entry.answer;
  editingAnswerId.value = entry.id;
  if (entry.examType === 'DI') editingDiAnswer.value = entry;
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

function answerExportFilename(title: string) {
  const safeTitle = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/[. ]+$/g, '')
    .trim();
  return `${safeTitle || 'PTE 答案'}.txt`;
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
      ...(entry.question ? [`题目：${entry.question.replace(/\r\n?/g, '\n')}`] : []),
      '答案：',
      entry.answer.replace(/\r\n?/g, '\n'),
      '',
      '----------------------------------------',
      '',
    ]),
  ].join('\n');
  const blob = new Blob([`\uFEFF${content}`], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = answerExportFilename(exportTitle);
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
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
    <header class="answer-page-header">
      <span class="answer-page-eyebrow">ANSWER LIBRARY</span>
      <div class="answer-page-heading">
        <div>
          <h2>我的答案库</h2>
          <p>{{ selectedAnswerType ? '当前只显示已选择题型的答案。' : '选一个题型，查看它的答案并继续录入。' }}</p>
        </div>
        <span class="answer-total-count">{{ data.answerEntries.length }} 条答案</span>
      </div>
    </header>

    <section v-if="!selectedAnswerType" class="answer-picker" aria-label="选择题型">
      <div class="answer-picker-heading">
        <h3>选择题型</h3>
        <span>按口语、写作、听力和阅读整理</span>
      </div>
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
              :style="answerTypeStyle(type)"
              type="button"
              :aria-label="'查看 ' + type + ' ' + (answerTypeEnglishNames[type] || type) + ' ' + (answerTypeNames[type] || '题型') + ' 答案'"
              @click="selectAnswerType(type)"
            >
              <span class="answer-type-card-icon" :class="{ 'is-fib-rw': type === 'FIB-RW' }">{{ type }}</span>
              <span class="answer-type-card-text">
                <strong class="answer-type-english" :class="{ 'is-long': (answerTypeEnglishNames[type] || type).length > 28 }" :title="answerTypeEnglishNames[type] || type">{{ answerTypeEnglishNames[type] || type }}</strong>
                <span class="answer-type-chinese">{{ answerTypeNames[type] || type }}</span>
                <small>{{ answerCountsByType[type] || 0 }} 条答案</small>
              </span>
            </button>
          </div>
        </section>
      </div>
    </section>

    <section v-else class="answer-detail" :style="answerTypeStyle(selectedAnswerType)">
      <button class="answer-back-button" type="button" @click="returnToAnswerTypes"><ChevronLeft :size="17" />重新选择题型</button>
      <div class="answer-selected-hero">
        <div class="answer-selected-heading">
          <span class="answer-selected-mark">{{ selectedAnswerType }}</span>
          <div>
            <h2>{{ selectedAnswerType }} · {{ answerTypeNames[selectedAnswerType] || selectedAnswerType }}</h2>
            <p>在这里管理当前题型的全部答案</p>
          </div>
        </div>
        <span class="answer-selected-count">{{ selectedAnswerCount }} 条答案</span>
      </div>

      <section class="answer-detail-panel" aria-label="当前题型答案列表">
        <div class="answer-detail-panel-head">
          <div>
            <h3>答案列表</h3>
            <p>仅显示 {{ selectedAnswerType }} 题型的内容</p>
          </div>
          <div class="answer-detail-actions">
            <button type="button" title="打开打印窗口，选择保存为 PDF" :disabled="!selectedAnswerCount || isExportingAnswersPdf" @click="exportAnswersToPdf"><FileDown :size="16" />{{ isExportingAnswersPdf ? '打开中…' : 'PDF' }}</button>
            <button type="button" :disabled="!selectedAnswerCount" @click="exportAnswersToTxt"><FileDown :size="16" />TXT</button>
            <button v-if="selectedAnswerType === 'RTS'" ref="rtsImportButton" type="button" @click="openRtsImport"><ClipboardList :size="16" />批量导入</button>
            <button class="answer-primary-button" type="button" @click="openAnswerEditor"><Plus :size="17" />录入答案</button>
          </div>
        </div>
        <p v-if="selectedAnswerType === 'RTS' && rtsImportNotice" class="answer-mode-hint" role="status">{{ rtsImportNotice }}</p>

        <div class="answer-detail-toolbar">
          <input v-model="answerSearch" :disabled="answerManualSortMode" type="search" aria-label="搜索当前题型答案" placeholder="搜索标题、题号或答案">
          <select v-model="answerPlatformFilter" :disabled="answerManualSortMode" aria-label="筛选平台">
            <option value="全部">全部平台</option>
            <option v-for="option in answerReferencePlatforms" :key="option" :value="option">{{ option }}</option>
          </select>
          <button type="button" :class="{ 'is-active': answerManualSortMode }" @click="toggleAnswerManualSort"><GripVertical :size="16" />{{ answerManualSortMode ? '完成排序' : '调整排序' }}</button>
          <button type="button" :class="{ 'is-active': answerBulkMode }" @click="toggleAnswerBulkMode"><Trash2 :size="15" />{{ answerBulkMode ? '取消批量' : '批量删除' }}</button>
          <button v-if="answerBulkMode" class="answer-bulk-delete-button" type="button" :disabled="!selectedAnswerIds.length" @click="deleteSelectedAnswers">删除选中 ({{ selectedAnswerIds.length }})</button>
        </div>
        <p v-if="answerManualSortMode" class="answer-mode-hint">拖动左侧手柄，或使用上下按钮调整当前题型的顺序。</p>
        <p v-else-if="answerBulkMode" class="answer-mode-hint">勾选要删除的答案，再点击“删除选中”。</p>

        <div v-if="answerRows.length" class="answer-detail-list">
          <article
            v-for="(entry, index) in answerRows"
            :key="entry.id"
            class="answer-detail-row"
            :class="{ 'is-dragging': draggingAnswerId === entry.id, 'is-selected': selectedAnswerIds.includes(entry.id) }"
            @dragover.prevent
            @drop="dropAnswerAt(entry.id)"
          >
            <input
              v-if="answerBulkMode"
              class="answer-row-checkbox"
              type="checkbox"
              :checked="selectedAnswerIds.includes(entry.id)"
              :aria-label="'选择 ' + entry.title"
              @change="toggleAnswerSelection(entry.id)"
            >
            <span v-else-if="answerManualSortMode" class="answer-drag-handle" draggable="true" aria-label="拖动调整顺序" @dragstart="startAnswerDrag(entry.id, $event)" @dragend="finishAnswerDrag"><GripVertical :size="20" /></span>
            <span v-else class="answer-row-number">{{ String(index + 1).padStart(2, '0') }}</span>
            <div class="answer-row-content">
              <div class="answer-row-title-line">
                <h3>{{ entry.title }}</h3>
                <span v-for="ref in entry.platformRefs" :key="ref.platform + '-' + ref.questionNumber" class="answer-row-platform">{{ ref.platform }} #{{ ref.questionNumber }}</span>
              </div>
              <p v-if="entry.question" class="answer-row-question">题目：{{ entry.question }}</p>
              <DiAnswerImage v-if="entry.imageVersion" :title="entry.title" :version="entry.imageVersion" :password="appPassword" />
              <p class="answer-row-preview">{{ entry.answer }}</p>
              <time v-if="entry.updatedAt">更新于 {{ new Date(entry.updatedAt).toLocaleString('zh-CN', { hour12: false }) }}</time>
            </div>
            <div class="answer-row-actions">
              <template v-if="answerManualSortMode">
                <button type="button" :disabled="index === 0" aria-label="上移答案" @click="moveAnswer(entry.id, -1)">↑</button>
                <button type="button" :disabled="index === answerRows.length - 1" aria-label="下移答案" @click="moveAnswer(entry.id, 1)">↓</button>
              </template>
              <button type="button" @click="editAnswer(entry)"><PencilLine :size="15" />编辑</button>
              <button type="button" @click="deleteAnswer(entry.id)"><Trash2 :size="15" />删除</button>
            </div>
          </article>
        </div>
        <div v-else class="answer-detail-empty">
          <span><BookOpen :size="23" /></span>
          <strong>{{ selectedAnswerCount ? '没有符合条件的答案' : '这个题型还没有答案' }}</strong>
          <p>{{ selectedAnswerCount ? '试试其他关键词或平台。' : '点击“录入答案”，建立第一条内容。' }}</p>
        </div>
      </section>
    </section>

    <div v-if="answerEditorOpen" class="answer-editor-overlay" :style="answerTypeStyle(selectedAnswerType)" role="dialog" aria-modal="true" aria-labelledby="answer-editor-title" @click.self="closeAnswerEditor" @keydown.esc="closeAnswerEditor">
      <form class="answer-editor-dialog" @submit.prevent="saveAnswer" @paste="pasteAnswerImage" :aria-busy="answerEditorSaving">
        <div class="answer-editor-heading">
          <div>
            <h2 id="answer-editor-title">{{ editingAnswerId ? '编辑' : '录入' }} {{ selectedAnswerType }} 答案</h2>
            <p>保存后将显示在当前题型的答案列表中。</p>
          </div>
          <button type="button" aria-label="关闭" :disabled="answerEditorSaving" @click="closeAnswerEditor"><X :size="20" /></button>
        </div>
        <label class="answer-editor-field">
          <span>答案标题</span>
          <input ref="answerTitleInput" v-model="answerTitle" type="text" required :disabled="answerEditorSaving" placeholder="例如：城市交通图表">
        </label>
        <div class="answer-editor-ref-grid">
          <label v-for="ref in answerPlatformRefs" :key="ref.platform" class="answer-editor-field">
            <span>{{ ref.platform }}题号</span>
            <input v-model="ref.questionNumber" type="text" :disabled="answerEditorSaving" :placeholder="ref.platform + '题号'">
          </label>
        </div>
        <label v-if="selectedAnswerType === 'WE'" class="answer-editor-field">
          <span>WE 题目</span>
          <textarea v-model="answerQuestion" required placeholder="输入本篇 WE 的题目"></textarea>
        </label>
        <section v-if="selectedAnswerType === 'DI'" class="answer-editor-field di-image-field" aria-labelledby="di-image-label">
          <span id="di-image-label">题目图片（可选）</span>
          <div class="di-image-input" role="group" aria-labelledby="di-image-label" tabindex="0">
            <div class="di-image-controls">
              <p>{{ answerImageBusy ? '正在处理图片…' : '复制图片后，回到这里按 ⌘V 或 Ctrl+V。' }}</p>
              <div>
                <button type="button" :disabled="answerEditorSaving || !canSaveDiAnswer()" @click="diImageFile?.click()">{{ answerImageDraft || answerImageVersion ? '替换图片' : '选择图片' }}</button>
                <input ref="diImageFile" type="file" accept="image/*" aria-label="选择题目图片" hidden @change="pickAnswerImage">
                <button v-if="answerImageDraft || answerImageVersion" type="button" :disabled="answerImageBusy || answerEditorSaving || !canSaveDiAnswer()" @click="removeAnswerImage">移除图片</button>
              </div>
            </div>
            <DiAnswerImage v-if="answerImageDraft || answerImageVersion" :title="answerTitle.trim() || 'DI 题目图片'" :draft="answerImageDraft || undefined" :version="answerImageVersion" :password="appPassword" />
          </div>
          <p v-if="answerImageError" class="rts-import-error" role="alert">{{ answerImageError }}</p>
        </section>
        <label class="answer-editor-field">
          <span>答案内容</span>
          <textarea v-model="answerContent" required :disabled="answerEditorSaving" placeholder="在这里录入完整答案，换行会在导出的 PDF 和 TXT 中保留。"></textarea>
        </label>
        <p v-if="answerEditorError" class="rts-import-error" role="alert">{{ answerEditorError }}</p>
        <div class="answer-editor-footer">
          <button type="button" :disabled="!answerContent.trim() || answerEditorSaving" @click="optimizeAnswerText"><Sparkles :size="16" />文本优化</button>
          <div>
            <button type="button" :disabled="answerEditorSaving" @click="closeAnswerEditor">取消</button>
            <button class="answer-primary-button" type="submit" :disabled="answerImageBusy || answerEditorSaving"><Save :size="16" />{{ answerEditorSaving ? '保存中…' : editingAnswerId ? '更新答案' : '保存答案' }}</button>
          </div>
        </div>
      </form>
    </div>

    <div v-if="rtsImportOpen && selectedAnswerType === 'RTS'" class="answer-editor-overlay" :style="answerTypeStyle('RTS')" role="dialog" aria-modal="true" aria-labelledby="rts-import-title" @click.self="closeRtsImport" @keydown.esc.stop="closeRtsImport">
      <form class="answer-editor-dialog" @submit.prevent="saveRtsImport">
        <div class="answer-editor-heading">
          <div>
            <h2 id="rts-import-title">批量导入 RTS 答案</h2>
            <p id="rts-import-format">可直接粘贴以「第 1 题：」或「1.」开头的完整版，系统会提取标题、平台题号和英文答案。简版可用 --- 分隔。</p>
          </div>
          <button type="button" aria-label="关闭" :disabled="rtsImportSaving" @click="closeRtsImport"><X :size="20" /></button>
        </div>
        <label class="answer-editor-field">
          <span>粘贴答案</span>
          <textarea ref="rtsImportInput" v-model="rtsImportText" :disabled="rtsImportSaving" aria-describedby="rts-import-format" :placeholder="'第 1 题：Don’t Understand the Assignment Either / 我也不明白作业内容\n多墨：11057\n英文答案：\nMaybe we can talk to the tutor together.'" @input="rtsImportPreviewed = false; rtsImportError = ''"></textarea>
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
        <div class="answer-editor-footer">
          <button type="button" :disabled="!rtsImportText.trim() || rtsImportSaving" @click="showRtsImportPreview">预览</button>
          <div>
            <button type="button" :disabled="rtsImportSaving" @click="closeRtsImport">取消</button>
            <button class="answer-primary-button" type="submit" :disabled="!validRtsImportRows.length || rtsImportSaving || isCloudLoading"><Save :size="16" />{{ rtsImportSaving ? '保存中…' : isCloudLoading ? '读取云端中…' : '确认导入' }}</button>
          </div>
        </div>
      </form>
    </div>
  </section>
</template>
