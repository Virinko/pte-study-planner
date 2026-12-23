<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { BookOpen, ChevronLeft, ChevronRight, Clock, Eye, EyeOff, Headphones, Pause, Play, RotateCcw, Save, Search } from '@lucide/vue';
import DiAnswerImage from './DiAnswerImage.vue';
import { todayIso } from './planner';
import type { AnswerEntry, PracticePlatform, StudyData, StudyTimeEntry } from './types';

export interface ShadowingTarget {
  requestId: string;
  examType: string;
  answerId?: string;
}

const POSITION_KEY = 'pte_shadowing_position_v1';
const PRIORITY_TYPES = ['DI', 'RL', 'RTS'];
const GROUP_SIZE = 10;

const typeChineseNames: Record<string, string> = {
  DI: '描述图片', RS: '复述句子', RA: '朗读文本', RL: '复述讲座', SGD: '小组讨论',
  RTS: '回应情境', ASQ: '简答题', WE: '议论文写作', SWT: '总结文本',
  SST: '总结讲座', WFD: '听写句子', 'FIB-L': '听力填空', HIW: '标错词',
  'FIB-R': '阅读填空', 'FIB-RW': '读写填空', RP: '段落排序',
};

const props = defineProps<{
  active: boolean;
  data: Readonly<StudyData>;
  todayTaskIds: string[];
  saveProgress: (next: StudyData) => boolean;
  appPassword: string;
  pendingImages: Record<string, string>;
  target?: ShadowingTarget | null;
}>();

function compareAnswerOrder(a: AnswerEntry, b: AnswerEntry) {
  const aOrder = a.sortOrder ?? Number.MAX_SAFE_INTEGER;
  const bOrder = b.sortOrder ?? Number.MAX_SAFE_INTEGER;
  return aOrder - bOrder || b.createdAt.localeCompare(a.createdAt);
}

function readSavedPosition(): { examType?: string; answerId?: string } {
  try {
    const raw = localStorage.getItem(POSITION_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeSavedPosition(examType: string, answerId: string) {
  try {
    localStorage.setItem(POSITION_KEY, JSON.stringify({ examType, answerId }));
  } catch {
    // Ignore storage quota errors for UI-only reading position.
  }
}

const savedPos = readSavedPosition();
const selectedType = ref(savedPos.examType || 'DI');
const selectedAnswerId = ref(savedPos.answerId || '');
const search = ref('');
const selectedTag = ref('全部');
const selectedGroupIndex = ref(0);
const enOnly = ref(false);
const hideImage = ref(false);
const hidePrompt = ref(false);

// Timer state (pure time tracking, never modifies completion or familiarity)
const timerAccumulatedMs = ref(0);
const timerStartedAt = ref<number | null>(null);
const clockNow = ref(Date.now());
const selectedTaskId = ref('');
const timerStatus = ref('');
const timerError = ref(false);
let timerTick: number | undefined;

const availableTypes = computed(() => {
  const counts = new Map<string, number>();
  for (const entry of props.data.answerEntries || []) {
    const type = (entry.examType || '').trim();
    if (!type) continue;
    counts.set(type, (counts.get(type) || 0) + 1);
  }
  const ordered = [
    ...PRIORITY_TYPES.filter((type) => counts.has(type)),
    ...[...counts.keys()].filter((type) => !PRIORITY_TYPES.includes(type)).sort(),
  ];
  return ordered.map((type) => ({
    type,
    name: typeChineseNames[type] || type,
    count: counts.get(type) || 0,
  }));
});

watch(availableTypes, (types) => {
  if (!types.length) return;
  if (!types.some((item) => item.type === selectedType.value)) {
    selectedType.value = types[0].type;
  }
}, { immediate: true });

const typeEntries = computed(() => [...(props.data.answerEntries || [])]
  .filter((entry) => entry.examType === selectedType.value)
  .sort(compareAnswerOrder));

const MAX_SIDEBAR_TAG_PILLS = 6;

const availableTags = computed(() => {
  const tags = new Set<string>();
  for (const entry of typeEntries.value) {
    for (const tag of entry.metaTags || []) {
      if (tag.trim()) tags.add(tag.trim());
    }
  }
  return tags.size > 0 && tags.size <= MAX_SIDEBAR_TAG_PILLS ? ['全部', ...tags] : [];
});

watch(availableTags, (tags) => {
  if (selectedTag.value !== '全部' && !tags.includes(selectedTag.value)) {
    selectedTag.value = '全部';
  }
});

const groups = computed(() => {
  const total = typeEntries.value.length;
  if (total <= GROUP_SIZE) return [];
  const list: { index: number; label: string; start: number; end: number; count: number }[] = [];
  for (let start = 0; start < total; start += GROUP_SIZE) {
    const end = Math.min(total, start + GROUP_SIZE);
    const pad = total >= 100 ? 3 : 2;
    list.push({
      index: list.length,
      label: `第 ${String(start + 1).padStart(pad, '0')}–${String(end).padStart(pad, '0')} 题`,
      start,
      end,
      count: end - start,
    });
  }
  return list;
});

const isFiltering = computed(() => Boolean(search.value.trim()) || selectedTag.value !== '全部');

const visibleEntries = computed(() => {
  const keyword = search.value.trim().toLocaleLowerCase();
  const base = isFiltering.value || !groups.value.length
    ? typeEntries.value
    : typeEntries.value.slice(
        (groups.value[selectedGroupIndex.value]?.start ?? 0),
        (groups.value[selectedGroupIndex.value]?.end ?? typeEntries.value.length),
      );
  return base.filter((entry) => {
    if (selectedTag.value !== '全部' && !(entry.metaTags || []).includes(selectedTag.value)) return false;
    if (!keyword) return true;
    return [
      entry.title,
      entry.question || '',
      entry.answer,
      ...entry.platformRefs.map((ref) => `${ref.platform} #${ref.questionNumber} ${ref.questionNumber}`),
      ...(entry.metaTags || []),
      entry.speakerTarget || '',
      ...(entry.phrases || []).flatMap((phrase) => [phrase.en, phrase.zh]),
    ].some((value) => value.toLocaleLowerCase().includes(keyword));
  });
});

const currentEntry = computed<AnswerEntry | null>(() => {
  if (!visibleEntries.value.length) return null;
  return visibleEntries.value.find((entry) => entry.id === selectedAnswerId.value) || visibleEntries.value[0];
});

const currentIndexInVisible = computed(() => currentEntry.value
  ? visibleEntries.value.findIndex((entry) => entry.id === currentEntry.value!.id)
  : -1);

const currentGlobalNumber = computed(() => {
  if (!currentEntry.value) return '';
  const idx = typeEntries.value.findIndex((entry) => entry.id === currentEntry.value!.id);
  if (idx < 0) return '';
  const pad = typeEntries.value.length >= 100 ? 3 : 2;
  return String(idx + 1).padStart(pad, '0');
});

function splitTitleParts(title: string) {
  const parts = title.split(/\s+\/\s+/);
  if (parts.length >= 2) {
    return { primary: parts[0].trim(), secondary: parts.slice(1).join(' / ').trim() };
  }
  return { primary: title.trim(), secondary: '' };
}

const currentTitleParts = computed(() => splitTitleParts(currentEntry.value?.title || ''));

interface AnswerSegment {
  text: string;
  strong: boolean;
}

function parseSentenceSegments(line: string): AnswerSegment[] {
  const segments: AnswerSegment[] = [];
  const regex = /\*\*(.+?)\*\*/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ text: line.slice(lastIndex, match.index), strong: false });
    }
    segments.push({ text: match[1], strong: true });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < line.length) {
    segments.push({ text: line.slice(lastIndex), strong: false });
  }
  return segments.length ? segments : [{ text: line, strong: false }];
}

const currentAnswerSentences = computed(() => {
  const raw = (currentEntry.value?.answer || '').replace(/\r\n?/g, '\n');
  return raw
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => parseSentenceSegments(line));
});

const currentWordCount = computed(() => {
  const plain = (currentEntry.value?.answer || '').replace(/\*\*/g, '');
  const words = plain.trim().match(/[A-Za-z0-9]+(?:['’.-][A-Za-z0-9]+)*/g);
  return words ? words.length : 0;
});

watch(currentEntry, (entry) => {
  if (!entry) return;
  if (selectedAnswerId.value !== entry.id) selectedAnswerId.value = entry.id;
  writeSavedPosition(entry.examType, entry.id);
}, { immediate: true });

watch(() => props.target, (target) => {
  if (!target) return;
  if (target.examType) {
    selectedType.value = target.examType;
    search.value = '';
    selectedTag.value = '全部';
  }
  if (target.answerId) {
    selectedAnswerId.value = target.answerId;
    const idx = typeEntries.value.findIndex((entry) => entry.id === target.answerId);
    if (idx >= 0) selectedGroupIndex.value = Math.floor(idx / GROUP_SIZE);
  } else {
    selectedGroupIndex.value = 0;
  }
}, { immediate: true });

function selectExamType(type: string) {
  if (selectedType.value === type) return;
  selectedType.value = type;
  search.value = '';
  selectedTag.value = '全部';
  selectedGroupIndex.value = 0;
  selectedAnswerId.value = '';
  timerStatus.value = '';
  timerError.value = false;
}

function selectGroup(index: number) {
  selectedGroupIndex.value = index;
  const first = typeEntries.value[index * GROUP_SIZE];
  if (first) selectedAnswerId.value = first.id;
}

function selectEntry(entry: AnswerEntry) {
  selectedAnswerId.value = entry.id;
  const idx = typeEntries.value.findIndex((item) => item.id === entry.id);
  if (idx >= 0 && groups.value.length) selectedGroupIndex.value = Math.floor(idx / GROUP_SIZE);
}

function stepEntry(delta: -1 | 1) {
  const list = visibleEntries.value;
  const nextIndex = currentIndexInVisible.value + delta;
  if (nextIndex >= 0 && nextIndex < list.length) {
    selectEntry(list[nextIndex]);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  if (!isFiltering.value && groups.value.length) {
    const nextGroup = selectedGroupIndex.value + delta;
    if (nextGroup >= 0 && nextGroup < groups.value.length) {
      selectedGroupIndex.value = nextGroup;
      const slice = typeEntries.value.slice(groups.value[nextGroup].start, groups.value[nextGroup].end);
      const target = delta > 0 ? slice[0] : slice[slice.length - 1];
      if (target) {
        selectedAnswerId.value = target.id;
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }
  }
}

const canStepPrev = computed(() => currentIndexInVisible.value > 0
  || (!isFiltering.value && groups.value.length > 0 && selectedGroupIndex.value > 0));
const canStepNext = computed(() => (currentIndexInVisible.value >= 0 && currentIndexInVisible.value < visibleEntries.value.length - 1)
  || (!isFiltering.value && groups.value.length > 0 && selectedGroupIndex.value < groups.value.length - 1));

function platformClass(platform: PracticePlatform) {
  if (platform === '多墨') return 'is-duomo';
  if (platform === '萤火虫') return 'is-yinghuochong';
  if (platform === '猩际') return 'is-xingji';
  if (platform === '影子三千') return 'is-yingzi';
  return '';
}

function entryNumberLabel(entry: AnswerEntry) {
  const idx = typeEntries.value.findIndex((item) => item.id === entry.id);
  const pad = typeEntries.value.length >= 100 ? 3 : 2;
  return String((idx >= 0 ? idx : 0) + 1).padStart(pad, '0');
}

// Timer logic
const matchingTodayTasks = computed(() => {
  const examType = selectedType.value.toUpperCase();
  return props.data.tasks.filter((task) => props.todayTaskIds.includes(task.id)
    && task.planStatus !== 'shelved'
    && (task.name.trim().toUpperCase() === examType || task.name.trim().toUpperCase().startsWith(`${examType} `)));
});

function taskOptionLabel(task: StudyData['tasks'][number]) {
  const name = task.name.includes(task.frequencyType) ? task.name : `${task.name} ${task.frequencyType}`;
  return `${name} · ${task.platform}`;
}

watch([selectedType, matchingTodayTasks], () => {
  const tasks = matchingTodayTasks.value;
  if (!tasks.length) {
    selectedTaskId.value = '';
  } else if (!tasks.some((task) => task.id === selectedTaskId.value)) {
    selectedTaskId.value = tasks[0].id;
  }
}, { immediate: true });

const isTimerRunning = computed(() => timerStartedAt.value !== null);
const elapsedSeconds = computed(() => {
  const runningMs = timerStartedAt.value === null ? 0 : Math.max(0, clockNow.value - timerStartedAt.value);
  return Math.floor((timerAccumulatedMs.value + runningMs) / 1000);
});

function formatDuration(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return hours
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

function startOrPauseTimer() {
  timerStatus.value = '';
  timerError.value = false;
  if (timerStartedAt.value !== null) {
    timerAccumulatedMs.value += Math.max(0, Date.now() - timerStartedAt.value);
    timerStartedAt.value = null;
    clockNow.value = Date.now();
  } else {
    timerStartedAt.value = Date.now();
    clockNow.value = timerStartedAt.value;
  }
}

function resetTimer() {
  timerAccumulatedMs.value = 0;
  timerStartedAt.value = null;
  clockNow.value = Date.now();
  timerStatus.value = '';
  timerError.value = false;
}

function saveShadowingTime() {
  const runningMs = timerStartedAt.value === null ? 0 : Math.max(0, Date.now() - timerStartedAt.value);
  const seconds = Math.floor((timerAccumulatedMs.value + runningMs) / 1000);
  if (seconds <= 0) {
    timerStatus.value = '计时至少 1 秒后才可保存。';
    timerError.value = true;
    return;
  }
  const savedAt = new Date().toISOString();
  const startAt = new Date(Date.now() - seconds * 1000).toISOString();
  const examType = selectedType.value || currentEntry.value?.examType || 'DI';
  const matchedTask = matchingTodayTasks.value.find((task) => task.id === selectedTaskId.value);
  const entry: StudyTimeEntry = {
    id: crypto.randomUUID(),
    date: todayIso(),
    taskId: matchedTask?.id || '',
    reviewPlanId: '',
    taskName: matchedTask ? taskOptionLabel(matchedTask) : `${examType} 跟读练习`,
    examType,
    durationSeconds: seconds,
    timeType: 'main',
    source: 'timer',
    note: currentEntry.value ? `跟读练习：${currentEntry.value.title}` : `${examType} 跟读练习`,
    startAt,
    endAt: savedAt,
    createdAt: savedAt,
  };
  const ok = props.saveProgress({
    ...props.data,
    studyTimeEntries: [...props.data.studyTimeEntries, entry],
  });
  if (!ok) {
    timerStatus.value = '云端进度尚未就绪或暂存失败，请稍后重试。';
    timerError.value = true;
    return;
  }
  timerAccumulatedMs.value = 0;
  timerStartedAt.value = null;
  clockNow.value = Date.now();
  timerError.value = false;
  timerStatus.value = `已记录 ${formatDuration(seconds)} ${examType} 跟读用时${matchedTask ? `（归属 ${taskOptionLabel(matchedTask)}）` : ''}。`;
}

function onKeydown(event: KeyboardEvent) {
  if (!props.active) return;
  const target = event.target as HTMLElement | null;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === 'ArrowLeft' && canStepPrev.value) {
    event.preventDefault();
    stepEntry(-1);
  } else if (event.key === 'ArrowRight' && canStepNext.value) {
    event.preventDefault();
    stepEntry(1);
  }
}

onMounted(() => {
  timerTick = window.setInterval(() => {
    if (timerStartedAt.value !== null) clockNow.value = Date.now();
  }, 500);
  window.addEventListener('keydown', onKeydown);
});

onBeforeUnmount(() => {
  if (timerTick !== undefined) window.clearInterval(timerTick);
  window.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <section class="page shadowing-page">
    <header class="shadowing-header">
      <div>
        <h2>跟读练习</h2>
        <p>直接读取云端答案库，专为 NaturalReader 插件优化点读、划词与单句复读。</p>
      </div>
      <div v-if="availableTypes.length" class="shadowing-type-strip" role="tablist" aria-label="选择题型">
        <button
          v-for="item in availableTypes"
          :key="item.type"
          type="button"
          role="tab"
          class="shadowing-type-pill"
          :class="{ 'is-active': selectedType === item.type }"
          :aria-selected="selectedType === item.type"
          @click="selectExamType(item.type)"
        >
          <span>{{ item.type }} · {{ item.name }}</span>
          <small>{{ item.count }}</small>
        </button>
      </div>
    </header>

    <div v-if="!availableTypes.length" class="shadowing-empty-state">
      <span><Headphones :size="24" /></span>
      <strong>答案库里还没有可跟读的内容</strong>
      <p>先在「答案库」录入或通过脚本同步 DI、RL、RTS 答案后，这里会自动生成跟读页。</p>
    </div>

    <div v-else class="shadowing-grid">
      <aside class="shadowing-nav-card" aria-label="题目目录">
        <label class="shadowing-search">
          <Search :size="15" aria-hidden="true" />
          <input v-model="search" type="search" placeholder="搜索标题、题号、词组或正文…" aria-label="搜索跟读题目">
        </label>

        <select
          v-if="groups.length && !isFiltering"
          :value="selectedGroupIndex"
          class="shadowing-group-select"
          aria-label="选择题组"
          @change="selectGroup(Number(($event.target as HTMLSelectElement).value))"
        >
          <option v-for="group in groups" :key="group.index" :value="group.index">
            {{ group.label }}（{{ group.count }} 题）
          </option>
        </select>

        <div v-if="availableTags.length" class="shadowing-tag-filters" role="group" aria-label="按标签筛选">
          <button
            v-for="tag in availableTags"
            :key="tag"
            type="button"
            class="shadowing-tag-chip"
            :class="{ 'is-active': selectedTag === tag }"
            :aria-pressed="selectedTag === tag"
            @click="selectedTag = tag"
          >
            {{ tag }}
          </button>
        </div>

        <div v-if="visibleEntries.length" class="shadowing-nav-list">
          <button
            v-for="entry in visibleEntries"
            :key="entry.id"
            type="button"
            class="shadowing-nav-item"
            :class="{ 'is-active': currentEntry?.id === entry.id }"
            @click="selectEntry(entry)"
          >
            <span class="shadowing-nav-num">{{ entryNumberLabel(entry) }}</span>
            <span class="shadowing-nav-title">{{ splitTitleParts(entry.title).primary }}</span>
            <span v-if="entry.imageVersion || entry.phrases?.length" class="shadowing-nav-flags">
              {{ [entry.imageVersion ? '图' : '', entry.phrases?.length ? '词' : ''].filter(Boolean).join('·') }}
            </span>
          </button>
        </div>
        <p v-else class="shadowing-nav-empty">没有符合条件的题目</p>
      </aside>

      <div class="shadowing-main" :class="{ 'is-en-only': enOnly, 'is-hide-image': hideImage, 'is-hide-prompt': hidePrompt }">
        <section class="shadowing-timer-bar" aria-label="跟读计时">
          <div class="shadowing-timer-left">
            <span class="shadowing-timer-tag"><Clock :size="14" />跟读计时</span>
            <span class="shadowing-timer-clock" :class="{ 'is-running': isTimerRunning }">{{ formatDuration(elapsedSeconds) }}</span>
            <div class="shadowing-timer-buttons">
              <button type="button" class="shadowing-primary-btn" @click="startOrPauseTimer">
                <Pause v-if="isTimerRunning" :size="14" />
                <Play v-else :size="14" />
                {{ isTimerRunning ? '暂停计时' : elapsedSeconds > 0 ? '继续计时' : '开始计时' }}
              </button>
              <button type="button" class="shadowing-outline-btn" :disabled="elapsedSeconds === 0 && !isTimerRunning" @click="resetTimer">
                <RotateCcw :size="14" />重置
              </button>
            </div>
          </div>
          <div class="shadowing-timer-right">
            <select v-model="selectedTaskId" class="shadowing-task-select" aria-label="计时归属任务">
              <option v-for="task in matchingTodayTasks" :key="task.id" :value="task.id">
                归属今日任务：{{ taskOptionLabel(task) }}
              </option>
              <option value="">仅计入 {{ selectedType }} 题型学习时长</option>
            </select>
            <button type="button" class="shadowing-outline-btn" :disabled="elapsedSeconds === 0" @click="saveShadowingTime">
              <Save :size="14" />保存本次用时
            </button>
          </div>
          <p v-if="timerStatus" class="shadowing-timer-status" :class="{ 'is-error': timerError }" role="status">{{ timerStatus }}</p>
        </section>

        <template v-if="currentEntry">
          <section class="shadowing-card shadowing-head-card">
            <div class="shadowing-head-row">
              <div class="shadowing-head-text">
                <div class="shadowing-meta-row">
                  <span
                    v-for="ref in currentEntry.platformRefs"
                    :key="ref.platform + '-' + ref.questionNumber"
                    class="answer-row-platform"
                    :class="platformClass(ref.platform)"
                  >
                    {{ ref.platform }} #{{ ref.questionNumber }}
                  </span>
                  <span v-for="tag in currentEntry.metaTags || []" :key="tag" class="shadowing-meta-tag">{{ tag }}</span>
                  <span v-if="currentEntry.speakerTarget" class="shadowing-speaker-tag">对象：{{ currentEntry.speakerTarget }}</span>
                  <span v-if="currentWordCount" class="shadowing-word-count shadowing-zh-only">· {{ currentWordCount }} 词</span>
                </div>
                <h3 class="shadowing-title-en">{{ currentGlobalNumber }} · {{ currentTitleParts.primary }}</h3>
                <p v-if="currentTitleParts.secondary" class="shadowing-title-zh shadowing-zh-only">{{ currentTitleParts.secondary }}</p>
              </div>
              <div class="shadowing-toolbar">
                <button type="button" class="shadowing-outline-btn" :class="{ 'is-active': enOnly }" @click="enOnly = !enOnly">
                  {{ enOnly ? '已开启纯英文模式' : '纯英文模式（防混读中文）' }}
                </button>
                <button v-if="currentEntry.imageVersion" type="button" class="shadowing-outline-btn" :class="{ 'is-active': hideImage }" @click="hideImage = !hideImage">
                  <Eye v-if="hideImage" :size="14" />
                  <EyeOff v-else :size="14" />
                  {{ hideImage ? '显示原图' : '隐藏原图' }}
                </button>
                <button v-if="currentEntry.question" type="button" class="shadowing-outline-btn" :class="{ 'is-active': hidePrompt }" @click="hidePrompt = !hidePrompt">
                  {{ hidePrompt ? '显示题干' : '隐藏题干' }}
                </button>
              </div>
            </div>
          </section>

          <section v-if="currentEntry.imageVersion" class="shadowing-card shadowing-image-card">
            <div class="shadowing-section-eyebrow shadowing-zh-only">
              <span>题目原图</span>
              <span class="shadowing-nr-hint">点击图片可放大查看</span>
            </div>
            <div class="shadowing-image-stage">
              <DiAnswerImage
                :title="currentEntry.title"
                :version="currentEntry.imageVersion"
                :draft="pendingImages[currentEntry.imageVersion]"
                :password="appPassword"
              />
            </div>
          </section>

          <section v-if="currentEntry.question" class="shadowing-card shadowing-prompt-card">
            <div class="shadowing-section-eyebrow shadowing-zh-only">
              <span>英文原题{{ currentEntry.questionZh ? '与中文翻译' : '' }}</span>
              <span class="shadowing-nr-hint">英文原题可直接点读</span>
            </div>
            <p class="shadowing-prompt-en">{{ currentEntry.question }}</p>
            <div v-if="currentEntry.questionZh" class="shadowing-zh-box shadowing-zh-only">{{ currentEntry.questionZh }}</div>
          </section>

          <section v-if="currentEntry.logicZh?.length" class="shadowing-card shadowing-zh-only">
            <div class="shadowing-section-eyebrow">
              <span>原音频中文逻辑梳理</span>
              <span class="shadowing-nr-hint">纯英文模式下自动隐藏</span>
            </div>
            <div class="shadowing-logic-list">
              <p v-for="(line, index) in currentEntry.logicZh" :key="index" class="shadowing-logic-item">{{ line }}</p>
            </div>
          </section>

          <section v-if="currentEntry.phrases?.length" class="shadowing-card">
            <div class="shadowing-section-eyebrow shadowing-zh-only">
              <span>跟读词组（{{ currentEntry.phrases.length }} 条）</span>
              <span class="shadowing-nr-hint">中文释义不进入朗读流 · 词组间自动断句</span>
            </div>
            <div class="shadowing-phrase-list">
              <p v-for="(phrase, index) in currentEntry.phrases" :key="index" class="shadowing-phrase" :data-zh="phrase.zh">
                {{ phrase.en }}<span class="shadowing-tts-dot">.</span>
              </p>
            </div>
          </section>

          <section class="shadowing-card shadowing-answer-card">
            <div class="shadowing-section-eyebrow shadowing-zh-only">
              <span class="shadowing-answer-eyebrow">英文答案（逐句跟读）</span>
              <span class="shadowing-nr-hint">NaturalReader 支持点读 / 划词 / ↑↓ 单句复读 / ⌥+P 暂停</span>
            </div>
            <div class="shadowing-sentence-list">
              <p v-for="(segments, sentenceIndex) in currentAnswerSentences" :key="sentenceIndex" class="shadowing-sentence">
                <template v-for="(segment, segmentIndex) in segments" :key="segmentIndex">
                  <strong v-if="segment.strong">{{ segment.text }}</strong>
                  <template v-else>{{ segment.text }}</template>
                </template>
              </p>
            </div>
          </section>

          <section v-if="currentEntry.answerZh" class="shadowing-card shadowing-zh-only">
            <div class="shadowing-section-eyebrow">
              <span>答案中文翻译</span>
              <span class="shadowing-nr-hint">纯英文模式下自动隐藏</span>
            </div>
            <div class="shadowing-zh-box shadowing-zh-box-flush">{{ currentEntry.answerZh }}</div>
          </section>

          <section v-if="currentEntry.notes?.length" class="shadowing-card shadowing-zh-only">
            <div class="shadowing-section-eyebrow">
              <span>勘误与提示</span>
              <span class="shadowing-nr-hint">纯英文模式下自动隐藏</span>
            </div>
            <ul class="shadowing-notes-list">
              <li v-for="(note, index) in currentEntry.notes" :key="index">{{ note }}</li>
            </ul>
          </section>

          <div class="shadowing-pager">
            <button type="button" class="shadowing-outline-btn" :disabled="!canStepPrev" @click="stepEntry(-1)">
              <ChevronLeft :size="15" />上一题
            </button>
            <span class="shadowing-pager-info">
              当前第 {{ currentGlobalNumber }} / {{ typeEntries.length }} 题
            </span>
            <button type="button" class="shadowing-outline-btn" :disabled="!canStepNext" @click="stepEntry(1)">
              下一题<ChevronRight :size="15" />
            </button>
          </div>
        </template>

        <div v-else class="shadowing-empty-state">
          <span><BookOpen :size="22" /></span>
          <strong>没有匹配的题目</strong>
          <p>清空搜索关键词或切换筛选标签试试。</p>
        </div>
      </div>
    </div>
  </section>
</template>
