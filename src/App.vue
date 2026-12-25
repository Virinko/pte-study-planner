<script setup lang="ts">
import { BookOpen, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, ClipboardList, Clock, Copy, Ellipsis, ChartColumn, Headphones, NotebookPen, Library, PenLine, Hourglass, Minus, Pause, Play, Plus, RotateCcw, Save, Sparkles, Trash2, X } from '@lucide/vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import RecallPage from './RecallPage.vue';
import ShadowingPage, { type ShadowingTarget } from './ShadowingPage.vue';
import FamiliarityPill from './FamiliarityPill.vue';
import FloatingTimer from './FloatingTimer.vue';
import ProgressPage from './ProgressPage.vue';
import SettingsPage from './SettingsPage.vue';
import NotesPage from './NotesPage.vue';
import AnswersPage from './AnswersPage.vue';
import {
  DEFAULT_POMODORO_MINUTES, entriesToTimeLogs, estimateRemainingFocusMinutes, estimateTaskFocusMinutes,
  examTypeFromName, examTypeOptions, formatEstimateMinutes, formatTaskFrequencies, formatTaskFrequencyList, frequencyTypes,
  inferStartAt, isFamiliarity, MAX_POMODORO_MINUTES, MIN_POMODORO_MINUTES, normalizeData, normalizeStudyTimeEntries,
  normalizeSubItem, normalizeTask, parseDailyAmount, POMODORO_PRESET_MINUTES,
  pomodoroBreakSecondsForDuration, pomodoroExamTypeKey, pomodoroMinutesForExamType,
  practicePlatforms, speakingExamTypes, taskFrequencyTypes, taskInitials,
  taskPriorityOptions, timerTypeLabels, toggleTaskFrequencyType,
} from './normalize';
import { createOutbox } from './outbox';
import { describe, captureEdit, project, sameDiAnswerContent, timerScope, uploadBody, type Operation, type Pending } from './syncQueue';
import { manualStep, roundLogMetadata, taskWithProgressDelta, type ManualStep } from './manualProgress';
import { resizePasses, buildSchedule, completeRoundTask, countScheduledDays, currentPhase, effectiveDayType, isCurrentTaskProgressLog, isTaskManualDailyAmount, naturalDayType, restartTaskProgress, daysBetweenInclusive, defaultData, manualTaskDailyTarget, pct, taskCoverageCompleted, taskCoverageTarget, taskCurrentRound, taskPlannedAmounts, taskProgressCompleted, taskRemaining, taskRoundCompleted, taskRoundDeadlines, taskRoundStageEndDate, taskScheduleForecast, taskScheduleScope, taskSuggestion, taskTargetForDate, taskTotalTarget, todayIso, weekdayLabel } from './planner';
import type { ActiveFrequencyType, AnswerEntry, DailyLogEntry, DayScheduleType, Familiarity, FrequencyType, PhaseSchedule, PracticePlatform, RecallReviewTarget, ReviewLogEntry, ReviewPlan, StudyData, StudyTimeEntry, StudyTimeType, SubItem, SubItemStatus, Task, TaskRoundStage, TaskScheduleScope, TimeLogType } from './types';

const KEY = 'pte_progress_backup';
const LEGACY_KEY = 'pte-study-planner-data';
const TIMER_KEY = 'pte-study-planner-running-timer';
const POMODORO_KEY = 'pte-study-planner-running-pomodoro';
const POMODORO_AUTO_PIP_KEY = 'pte-study-planner-pomodoro-auto-pip';
const POMODORO_REVIEW_MINUTES_KEY = 'pte-study-planner-review-pomodoro-minutes';
const FREE_REVIEW_POMODORO_NAME = '自由复习（生词/错题）';
const APP_PASSWORD_KEY = 'pte_app_password';
const UNSAVED_DRAFT_KEY = 'pte-unsaved-progress-draft';
const UNSAVED_DRAFT_REVISION_KEY = 'pte-unsaved-progress-base-revision';
const UNSAVED_DRAFT_MUTATION_KEY = 'pte-unsaved-progress-mutation-id';
const IS_LOCAL_DEV = import.meta.env.DEV;
const taskPriorityByName = new Map(taskPriorityOptions.map((item) => [item.name, item]));
const taskPriorityRankByName = new Map(taskPriorityOptions.map((item, index) => [item.name, index]));
const subItemStatusOptions: { value: SubItemStatus; label: string }[] = [
  { value: 'not_started', label: '未开始' },
  { value: 'doing', label: '进行中' },
  { value: 'done', label: '已完成' },
];
const tabs = [
  ['today', '今日任务'],
  ['progress', '整体进度'],
  ['settings', '计划设置'],
  ['notes', '每日备注'],
  ['answers', '答案库'],
  ['recall', '默写检查'],
  ['shadowing', '跟读练习'],
] as const;
const sidebarItems: { key: (typeof tabs)[number][0]; label: string; icon: typeof CalendarDays }[] = [
  { key: 'today', label: '今日任务', icon: ClipboardList },
  { key: 'settings', label: '计划设置', icon: CalendarDays },
  { key: 'progress', label: '进度统计', icon: ChartColumn },
  { key: 'notes', label: '每日备注', icon: NotebookPen },
  { key: 'answers', label: '答案库', icon: Library },
  { key: 'recall', label: '默写检查', icon: PenLine },
  { key: 'shadowing', label: '跟读练习', icon: Headphones },
];
type PomodoroStage = 'focus' | 'break';

interface RunningTimer {
  entryId?: string;
  type: TimeLogType;
  taskId?: string;
  reviewPlanId?: string;
  mockExamId?: string;
  name: string;
  date: string;
  firstStartedAt?: number;
  startedAt: number;
  accumulatedSeconds: number;
  paused: boolean;
  pendingEntry?: StudyTimeEntry;
}

interface RunningPomodoro {
  entryId?: string;
  timeType?: 'main' | 'review';
  taskId: string;
  reviewPlanId?: string;
  name: string;
  date: string;
  stage: PomodoroStage;
  durationSeconds: number;
  roundCount?: number;
  focusCompletedAt?: number;
  focusSaved: boolean;
  firstStartedAt?: number;
  startedAt: number;
  accumulatedSeconds: number;
  paused: boolean;
}

interface LastPomodoroTarget {
  timeType: 'main' | 'review';
  taskId: string;
  reviewPlanId?: string;
  name: string;
  durationSeconds: number;
}

type ReviewPlanRow = ReviewPlan & { dueDate: string; overdue: boolean };
const studyTimeTypeLabels: Record<StudyTimeType, string> = { main: '主任务', review: '复习', mock: '模考' };
const pomodoroDurationOptions = [
  { seconds: 5, value: 5, unit: '秒测试' },
  ...POMODORO_PRESET_MINUTES.map((minutes) => ({ seconds: minutes * 60, value: minutes, unit: '分钟' })),
] as const;
const showPomodoroTestDuration = false;
const visiblePomodoroDurationOptions = pomodoroDurationOptions.filter((option) => showPomodoroTestDuration || option.seconds !== 5);

function isValidPomodoroDurationSeconds(seconds: number) {
  if (seconds === 5) return true;
  return Number.isInteger(seconds)
    && seconds % 60 === 0
    && seconds >= MIN_POMODORO_MINUTES * 60
    && seconds <= MAX_POMODORO_MINUTES * 60;
}

function pomodoroBreakSeconds(durationSeconds: number) {
  return pomodoroBreakSecondsForDuration(durationSeconds);
}

function pomodoroBreakDurationLabel(durationSeconds: number) {
  if (durationSeconds === 5) return '5 秒';
  return `${Math.round(pomodoroBreakSeconds(durationSeconds) / 60)} 分钟`;
}

function taskSummaryTarget(task: Task) {
  return task.roundModeEnabled ? taskTotalTarget(task) : taskCoverageTarget(task);
}

function taskSummaryCompleted(task: Task) {
  return task.roundModeEnabled
    ? Math.min(taskProgressCompleted(task), taskTotalTarget(task))
    : task.repeatCount > 1 ? taskRoundCompleted(task) : taskCoverageCompleted(task);
}

function taskSummaryRemaining(task: Task) {
  return task.roundModeEnabled
    ? taskRemaining(task)
    : Math.max(0, taskSummaryTarget(task) - taskSummaryCompleted(task));
}

function answerPlatformTagClass(platform: PracticePlatform) {
  return {
    '多墨': 'is-duomo',
    '猩际': 'is-xingji',
    '萤火虫': 'is-yinghuochong',
    '影子三千': 'is-yingzi',
  }[platform];
}

function readStoredPassword() {
  try {
    return localStorage.getItem(APP_PASSWORD_KEY) || '';
  } catch {
    return '';
  }
}

function load(): StudyData {
  if (!IS_LOCAL_DEV) return defaultData();
  try {
    const raw = localStorage.getItem(KEY) || localStorage.getItem(LEGACY_KEY);
    const source = raw ? JSON.parse(raw) as Partial<StudyData> : undefined;
    const normalized = normalizeData(source);
    if (source && Number(source.version || 0) < normalized.version) {
      try {
        localStorage.setItem(KEY, JSON.stringify(normalized));
        localStorage.setItem(LEGACY_KEY, JSON.stringify(normalized));
      } catch {
        // Keep the migrated in-memory data if the browser cannot update its backup.
      }
    }
    return normalized;
  } catch {
    return defaultData();
  }
}

function loadRunningTimer(): RunningTimer | null {
  try {
    const raw = localStorage.getItem(TIMER_KEY);
    if (!raw) return null;
    const timer = JSON.parse(raw) as Partial<RunningTimer> & { mode?: string };
    if (timer.type !== 'task' && timer.type !== 'review' && (timer.type !== 'mock' || !timer.mockExamId)) return null;
    if (timer.mode === 'pomodoro') return null;
    const startedAt = Number(timer.startedAt || Date.now());
    const accumulatedSeconds = Math.max(0, Math.floor(Number(timer.accumulatedSeconds || 0)));
    const paused = Boolean(timer.paused);
    const firstStartedAt = Number(timer.firstStartedAt || ((accumulatedSeconds > 0 || !paused) ? startedAt : 0));
    return {
      entryId: timer.entryId,
      type: timer.type,
      taskId: timer.taskId || '',
      reviewPlanId: timer.reviewPlanId || '',
      ...(timer.type === 'mock' ? { mockExamId: timer.mockExamId } : {}),
      name: timer.name || timerTypeLabels[timer.type],
      date: timer.date || todayIso(),
      firstStartedAt: firstStartedAt || undefined,
      startedAt,
      accumulatedSeconds,
      paused,
      pendingEntry: timer.pendingEntry,
    };
  } catch {
    return null;
  }
}

function loadRunningPomodoro(): RunningPomodoro | null {
  try {
    const stored = localStorage.getItem(POMODORO_KEY);
    const legacy = stored ? null : localStorage.getItem(TIMER_KEY);
    const raw = stored || legacy;
    if (!raw) return null;
    const source = JSON.parse(raw) as Partial<RunningPomodoro> & { durationMinutes?: number; mode?: string; plannedSeconds?: number };
    if (!stored && source.mode !== 'pomodoro') return null;
    if (!source.taskId && source.timeType !== 'review') return null;
    const requestedSeconds = Number(source.durationSeconds || source.plannedSeconds || Number(source.durationMinutes || DEFAULT_POMODORO_MINUTES) * 60);
    const durationSeconds = isValidPomodoroDurationSeconds(requestedSeconds)
      ? requestedSeconds
      : DEFAULT_POMODORO_MINUTES * 60;
    const stage: PomodoroStage = source.stage === 'break' ? 'break' : 'focus';
    const plannedSeconds = stage === 'break' ? pomodoroBreakSeconds(durationSeconds) : durationSeconds;
    const startedAt = Number(source.startedAt || Date.now());
    const accumulatedSeconds = Math.min(plannedSeconds, Math.max(0, Math.floor(Number(source.accumulatedSeconds || 0))));
    const paused = Boolean(source.paused);
    const firstStartedAt = Number(source.firstStartedAt || ((accumulatedSeconds > 0 || !paused) ? startedAt : 0));
    const roundCount = Number.isInteger(source.roundCount) && (source.roundCount as number) >= 1 ? (source.roundCount as number) : 1;
    const pomodoro: RunningPomodoro = {
      entryId: source.entryId,
      timeType: source.timeType === 'review' ? 'review' : 'main',
      taskId: source.taskId || '',
      ...(source.reviewPlanId ? { reviewPlanId: source.reviewPlanId } : {}),
      name: source.name || '番茄钟',
      date: source.date || todayIso(),
      stage,
      durationSeconds,
      roundCount,
      focusCompletedAt: Number(source.focusCompletedAt || 0) || undefined,
      focusSaved: Boolean(source.focusSaved),
      firstStartedAt: firstStartedAt || undefined,
      startedAt,
      accumulatedSeconds,
      paused,
    };
    if (!stored || source.durationSeconds !== durationSeconds || source.stage !== stage || source.focusSaved === undefined) {
      localStorage.setItem(POMODORO_KEY, JSON.stringify(pomodoro));
    }
    if (!stored) {
      localStorage.removeItem(TIMER_KEY);
    }
    return pomodoro;
  } catch {
    return null;
  }
}

const data = ref<StudyData>(load());
const tab = ref<(typeof tabs)[number][0]>('today');
const recallReviewTarget = ref<RecallReviewTarget | null>(null);
const shadowingTarget = ref<ShadowingTarget | null>(null);

function openShadowingFromAnswers(payload: { examType: string; answerId?: string }) {
  shadowingTarget.value = {
    requestId: crypto.randomUUID(),
    examType: payload.examType,
    answerId: payload.answerId,
  };
  tab.value = 'shadowing';
}
const manualAmounts = ref<Record<string, number>>({});
const reviewAmounts = ref<Record<string, number>>({});
const selectedReviewSubItems = ref<Record<string, string[]>>({});
const reviewCalendarTaskId = ref('');
const reviewCalendarMonth = ref('');
const reviewCalendarSelectedDates = ref<string[]>([]);
const reviewCalendarCloseButton = ref<HTMLButtonElement | null>(null);
const reviewAddMode = ref<'custom' | 'count'>('custom');
const reviewCustomExamType = ref('');
const reviewCustomContent = ref('');
const reviewAddTaskId = ref('');
const reviewAddDate = ref<'today' | 'tomorrow'>('today');
const reviewAddTargetInput = ref(5);
// A key exists only while its drawer is open. Its value fixes the sorting section.
const pinnedExpandedSinkState = ref<Record<string, boolean>>({});
const expandedSubItemLists = ref<Record<string, boolean>>({});
const selectedProgressPhaseId = ref('');
const showAllTaskProgress = ref(false);
const importTaskId = ref('');
const importText = ref('');
const dailyAmountDialog = ref<HTMLDialogElement | null>(null);
const dailyAmountTaskId = ref('');
const dailyAmountScope = ref<TaskScheduleScope>('all');
const dailyAmountMode = ref<'auto' | 'manual'>('auto');
const dailyAmountInput = ref<number | string>('');
const dailyWeekdayInput = ref<number | string>('');
const dailyWeekendInput = ref<number | string>('');
const dailyAmountError = ref('');
const correctionTaskId = ref('');
const correctionAmountInput = ref('');
const correctionError = ref('');
const correctionField = ref<HTMLInputElement | null>(null);
const roundSetupTaskId = ref('');
const roundSetupStage = ref<TaskRoundStage>(1);
const roundSetupTargetInput = ref('');
const roundSetupCurrentTargetInput = ref('');
const roundSetupError = ref('');
const roundTargetDialog = ref<HTMLDialogElement | null>(null);
const roundTargetDraftTask = ref<Task>();
const roundTargetInput = ref<number | string>('');
const roundTargetError = ref('');
const passDialogId = ref('');
const nextBankSize = ref(0);
const pendingPassTask = computed(() => data.value.tasks.find(task => task.id === passDialogId.value && task.awaitingNextPass));

function openPassDialog(task: Task) {
  nextBankSize.value = task.passTargets?.[taskCurrentRound(task)] ?? task.target;
  passDialogId.value = task.id;
}

function startNextPass() {
  const task = pendingPassTask.value;
  if (!task || !Number.isSafeInteger(nextBankSize.value) || nextBankSize.value < 1) return;
  const next = resizePasses(task, nextBankSize.value);
  if (saveLocal({ ...data.value, tasks: data.value.tasks.map(item => item.id === task.id ? next : item) })) {
    passDialogId.value = '';
  }
}

const roundAdvanceTaskId = ref('');
const roundAdvanceMode = ref<'continue' | 'finish'>('continue');
const roundFinishCreateNext = ref(true);
const roundRemainingInput = ref('');
const roundAdvanceError = ref('');
const platformSwitchTaskId = ref('');
const platformSwitchTarget = ref<PracticePlatform>('猩际');
const platformSwitchFrequencies = ref<FrequencyType[]>(['月预测']);
const platformSwitchTargetCount = ref(0);
const platformSwitchPhaseId = ref('');
const platformSwitchError = ref('');
const restoreTaskId = ref('');
const restorePhaseId = ref('');
const showShelvedProgress = ref(false);
const runningTimer = ref<RunningTimer | null>(loadRunningTimer());
const runningPomodoro = ref<RunningPomodoro | null>(loadRunningPomodoro());
const appPassword = ref(readStoredPassword());
const passwordInput = ref('');
const passwordError = ref('');
const isDirty = ref(false);
const isCloudLoading = ref(false);
const isCloudSaving = ref(false);
const cloudLoadError = ref(false);
const lastCloudSyncedAt = ref('');
const hasCheckedCloudBaseline = ref(IS_LOCAL_DEV);
const recoveryDraftAvailable = ref(!IS_LOCAL_DEV && Boolean(localStorage.getItem(UNSAVED_DRAFT_KEY)));
const recoveryDraftCanRetry = computed(() => {
  const baseRevision = Number(localStorage.getItem(UNSAVED_DRAFT_REVISION_KEY));
  return recoveryDraftAvailable.value && hasCheckedCloudBaseline.value
    && Number.isSafeInteger(baseRevision) && baseRevision > 0 && baseRevision === cloudRevision;
});
const recoveryDraftMessage = computed(() => {
  if (!hasCheckedCloudBaseline.value) return '这次修改尚未确认保存。请先读取云端最新进度。';
  if (recoveryDraftCanRetry.value) return '这次修改尚未确认保存，云端版本未变化，可以重试。';
  return '这次修改尚未确认保存，云端已有变化。请先留存备份并人工核对。';
});
let cloudRevision = 0;
let cloudBaseline: StudyData | null = null;
let cloudLoadedDate = '';
let editRevision = 0;
let connectionVersion = 0;
let manualSaveTimer: number | undefined;
let activeCloudSave: Promise<boolean> | undefined;
const showTimerModal = ref(false);
const settingsPageRef = ref<InstanceType<typeof SettingsPage> | null>(null);
const todayEstimateExpanded = ref(false);
const floatingTimer = ref<InstanceType<typeof FloatingTimer> | null>(null);
const floatingMode = ref<'stopwatch' | 'pomodoro'>('stopwatch');
const timerSaveMessage = ref('');
const lastTimerName = ref('');
const lastTimerSeconds = ref(0);
const lastPomodoroName = ref('');
const lastPomodoroSeconds = ref(0);
const lastPomodoroSaved = ref(false);
const lastPomodoroSubtitle = ref('');
const lastPomodoroTarget = ref<LastPomodoroTarget | null>(null);
const reviewPomodoroSwitcherOpen = ref(false);
const showPomodoroModal = ref(false);
const pomodoroSaveMessage = ref('');
const pomodoroCustomMinutesInput = ref(String(runningPomodoro.value ? Math.round(runningPomodoro.value.durationSeconds / 60) : DEFAULT_POMODORO_MINUTES));
const pomodoroAutoPip = ref((() => {
  try {
    const stored = localStorage.getItem(POMODORO_AUTO_PIP_KEY);
    return stored === null ? true : stored === '1';
  } catch {
    return true;
  }
})());
const reviewPomodoroMinutes = ref((() => {
  try {
    const stored = Number(localStorage.getItem(POMODORO_REVIEW_MINUTES_KEY));
    return Number.isInteger(stored) && stored >= MIN_POMODORO_MINUTES && stored <= MAX_POMODORO_MINUTES ? stored : 15;
  } catch {
    return 15;
  }
})());
watch(pomodoroAutoPip, (enabled) => {
  try {
    localStorage.setItem(POMODORO_AUTO_PIP_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage quota issues for local-only UI preference.
  }
});
watch(reviewPomodoroMinutes, (minutes) => {
  try {
    localStorage.setItem(POMODORO_REVIEW_MINUTES_KEY, String(minutes));
  } catch {
    // Ignore storage quota issues for local-only UI preference.
  }
});
const timerEditHours = ref('');
const timerEditMinutes = ref('');
const timerEditSeconds = ref('');
const timerEditDirty = ref(false);
const pomodoroProgressInput = ref('');
const pomodoroProgressError = ref('');
const nowMs = ref(Date.now());
const currentDate = computed(() => { nowMs.value; return todayIso(); });
const todayWeekdayLabel = computed(() => weekdayLabel(currentDate.value));
const naturalTodayDayType = computed(() => naturalDayType(currentDate.value));
const effectiveTodayDayType = computed(() => effectiveDayType(currentDate.value, data.value.settings.dayTypeOverrides));
const hasTodayDayTypeOverride = computed(() => effectiveTodayDayType.value !== naturalTodayDayType.value);
watch(tab, (value) => {
  if (value !== 'recall') recallReviewTarget.value = null;
});
const reviewCalendarTask = computed(() => data.value.tasks.find((task) => task.id === reviewCalendarTaskId.value));
const reviewCalendarDays = computed(() => {
  if (!reviewCalendarMonth.value) return [];
  const first = new Date(`${reviewCalendarMonth.value}T00:00:00`);
  const leadingDays = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const cellCount = Math.ceil((leadingDays + daysInMonth) / 7) * 7;
  return Array.from({ length: cellCount }, (_, index) => {
    const date = addDays(reviewCalendarMonth.value, index - leadingDays);
    return { date, day: Number(date.slice(8)), inMonth: date.slice(0, 7) === reviewCalendarMonth.value.slice(0, 7) };
  });
});
const dailyMottos = ['先开始，进度会自己出现。', '慢一点没关系，别停下来。'] as const;
const todayMotto = computed(() => {
  const now = new Date(nowMs.value);
  const localMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return dailyMottos[Math.floor(localMidnight / 86400000) % dailyMottos.length];
});
let timerInterval: number | undefined;
let pomodoroAudioContext: AudioContext | null = null;
let pomodoroTitleFlashTimer: number | undefined;
let pomodoroOriginalTitle = '';

const activePlanTasks = computed(() => data.value.tasks.filter((task) => task.planStatus === 'active'));
const schedule = computed(() => buildSchedule(data.value));
const phase = computed(() => currentPhase(schedule.value, currentDate.value));
const todayMockExams = computed(() => schedule.value.flatMap((scheduledPhase) => {
  const sourcePhase = data.value.phases.find((item) => item.id === scheduledPhase.id);
  return (sourcePhase?.mockExams || [])
    .filter((exam) => exam.date === currentDate.value)
    .map((exam) => ({ ...exam, phaseId: scheduledPhase.id, phaseName: scheduledPhase.name }));
}));
const detachedMockTimer = computed(() => {
  const timer = runningTimer.value;
  return timer?.type === 'mock' && timer.mockExamId && (timer.firstStartedAt || timer.pendingEntry)
    && !todayMockExams.value.some((exam) => exam.id === timer.mockExamId) ? timer : null;
});
const detachedPomodoro = computed(() => {
  const pomodoro = runningPomodoro.value;
  if (!pomodoro?.firstStartedAt) return null;
  if (pomodoro.timeType === 'review') return null;
  return !scheduledVisibleTodayCards.value.some((task) => task.id === pomodoro.taskId)
    ? pomodoro
    : null;
});
const todayTasks = computed(() => {
  const active = phase.value;
  if (!active) return [];
  const date = currentDate.value;
  return data.value.tasks.filter((task) => {
    if (task.planStatus !== 'active') return false;
    if (task.phaseId !== active.id) return false;
    return date >= (task.startDate || active.startDate);
  });
});
const todayLogs = computed(() => data.value.dailyLogs[currentDate.value] || []);
const studyTimeEntries = computed(() => data.value.studyTimeEntries || []);
const todayTimeLogs = computed(() => studyTimeEntries.value.filter((log) => log.date === currentDate.value));
const todayReviewLogs = computed(() => data.value.reviewLogs[currentDate.value] || []);
const todayReviewedPlanIds = computed(() => new Set(todayReviewLogs.value.map((log) => log.reviewPlanId)));
const runningTimerSeconds = computed(() => currentTimerSeconds());
const pomodoroElapsedSeconds = computed(() => currentPomodoroSeconds());
const pomodoroRemainingSeconds = computed(() => Math.max(0, pomodoroPlannedSeconds() - pomodoroElapsedSeconds.value));
const pomodoroTask = computed(() => data.value.tasks.find((task) => task.id === runningPomodoro.value?.taskId));
const isReviewPomodoro = computed(() => runningPomodoro.value?.timeType === 'review');
const pomodoroReviewPlan = computed(() => {
  if (!isReviewPomodoro.value || !runningPomodoro.value?.reviewPlanId) return undefined;
  return todayReviewPlans.value.find((plan) => plan.id === runningPomodoro.value?.reviewPlanId)
    || reviewPlanForId(runningPomodoro.value.reviewPlanId);
});
const pomodoroReviewPlans = computed(() => {
  const list = [...todayReviewPlans.value].sort((a, b) => Number(a.completed >= a.target) - Number(b.completed >= b.target));
  const currentId = runningPomodoro.value?.reviewPlanId;
  if (isReviewPomodoro.value && currentId && !list.some((plan) => plan.id === currentId)) {
    const found = reviewPlanForId(currentId);
    if (found) list.unshift({ ...found, dueDate: currentDate.value, overdue: false });
  }
  return list;
});
const pomodoroSelectedExamType = computed(() => {
  if (pomodoroTask.value) return pomodoroExamTypeKey(pomodoroTask.value.name);
  if (runningPomodoro.value?.name) return pomodoroExamTypeKey(runningPomodoro.value.name);
  return '';
});
const pomodoroSelectedDefaultMinutes = computed(() => {
  if (pomodoroTask.value) return pomodoroDefaultMinutesForTask(pomodoroTask.value);
  if (runningPomodoro.value?.name) return pomodoroMinutesForExamType(data.value.settings, runningPomodoro.value.name);
  return DEFAULT_POMODORO_MINUTES;
});
const pomodoroModalHeading = computed(() => {
  const pomodoro = runningPomodoro.value;
  if (!pomodoro) return '';
  if (pomodoro.timeType === 'review') return `复习 · ${pomodoro.name}`;
  return pomodoroTask.value ? `${pomodoroTask.value.platform} · ${pomodoro.name}` : pomodoro.name;
});
const pomodoroCurrentMinutes = computed(() => {
  const seconds = runningPomodoro.value?.durationSeconds ?? DEFAULT_POMODORO_MINUTES * 60;
  return seconds === 5 ? 0 : Math.round(seconds / 60);
});
const pomodoroMatchesExamDefault = computed(() => pomodoroCurrentMinutes.value === pomodoroSelectedDefaultMinutes.value);
const pomodoroFloatingProgressPercent = computed(() => {
  const pomodoro = runningPomodoro.value;
  if (!pomodoro) return 100;
  const planned = pomodoroPlannedSeconds();
  if (planned <= 0) return 100;
  if (pomodoro.stage === 'break') return pct(pomodoroElapsedSeconds.value, planned);
  return pct(pomodoroRemainingSeconds.value, planned);
});
const pomodoroFloatingSubtitle = computed(() => {
  const pomodoro = runningPomodoro.value;
  if (!pomodoro) return lastPomodoroSubtitle.value;
  const focusLabel = pomodoroDurationLabel(pomodoro.durationSeconds);
  const breakLabel = pomodoroBreakDurationLabel(pomodoro.durationSeconds);
  if (pomodoro.stage === 'break') {
    if (isPomodoroComplete()) {
      return pomodoro.focusSaved ? `已保存 ${focusLabel} · 休息已结束` : `专注已满 ${focusLabel} · 休息已结束`;
    }
    return pomodoro.focusSaved ? `已保存 ${focusLabel} · 休息倒计时` : `专注已满 ${focusLabel} · 休息倒计时`;
  }
  if (pomodoro.paused && pomodoro.firstStartedAt) {
    return `已专注 ${Math.floor(pomodoroElapsedSeconds.value / 60)} 分钟 · 已暂停`;
  }
  return `专注 ${focusLabel} · 结束后休 ${breakLabel}`;
});
const pomodoroProgressPercent = computed(() => {
  const task = pomodoroTask.value;
  return task ? pct(taskQuestionProgress(task), taskSummaryTarget(task)) : 0;
});
const pomodoroProgressPreview = computed(() => {
  const task = pomodoroTask.value;
  const raw = pomodoroProgressInput.value.trim();
  if (!task || task.trackingMode !== 'count_only' || !raw) return '';
  const endpoint = Number(raw);
  const current = taskQuestionProgress(task);
  if (!Number.isInteger(endpoint) || endpoint <= current || endpoint > taskSummaryTarget(task)) return '';
  const delta = endpoint - current;
  return `将新增 ${delta} 题：今日进度 +${delta}，${task.roundModeEnabled ? '本轮' : '总'}进度更新为 ${taskProgressCompleted(task) + delta} / ${taskTotalTarget(task)}`;
});
const todayLogByTask = computed(() => {
  const result = todayLogs.value.reduce<Record<string, number>>((acc, log) => {
    const task = data.value.tasks.find((item) => item.id === log.taskId);
    if (task && !isCurrentTaskProgressLog(task, log)) return acc;
    acc[log.taskId] = (acc[log.taskId] || 0) + (log.count ?? log.amount ?? 0);
    return acc;
  }, {});
  for (const task of data.value.tasks) {
    if (task.trackingMode === 'itemized') result[task.id] = todayDoneItems(task).length;
    else result[task.id] = Math.min(Math.max(0, result[task.id] || 0), taskProgressCompleted(task));
  }
  return result;
});
const todayReviewPlans = computed<ReviewPlanRow[]>(() => {
  const today = todayIso();
  return Object.entries(data.value.reviewPlans || {})
    .filter(([date]) => date <= today)
    .flatMap(([date, plans]) => (plans || [])
      .filter((plan) => data.value.tasks.find((task) => task.id === plan.taskId)?.planStatus !== 'shelved')
      .filter((plan) => date === today || plan.completed < plan.target || todayReviewedPlanIds.value.has(plan.id))
      .map((plan) => ({ ...plan, dueDate: date, overdue: date < today })))
    .sort((a, b) => Number(a.overdue) - Number(b.overdue) || a.dueDate.localeCompare(b.dueDate) || a.taskName.localeCompare(b.taskName));
});
const tomorrowReviewPlans = computed(() => (data.value.reviewPlans[addDays(todayIso(), 1)] || [])
  .filter((plan) => data.value.tasks.find((task) => task.id === plan.taskId)?.planStatus !== 'shelved'));
const futureReviewPlans = computed(() => Object.entries(data.value.reviewPlans)
  .filter(([date]) => date > addDays(todayIso(), 1))
  .flatMap(([date, plans]) => plans
    .filter((plan) => data.value.tasks.find((task) => task.id === plan.taskId)?.planStatus !== 'shelved')
    .map((plan) => ({ ...plan, dueDate: date })))
  .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.taskName.localeCompare(b.taskName)));
const reviewEnabledTasks = computed(() => activePlanTasks.value.filter((task) => task.reviewEnabled));
const countReviewEnabledTasks = computed(() => reviewEnabledTasks.value.filter((task) => task.trackingMode !== 'itemized'));
const todayReviewTarget = computed(() => todayReviewPlans.value.reduce((sum, plan) => sum + plan.target, 0));
const todayReviewPlanDone = computed(() => todayReviewPlans.value.reduce((sum, plan) => sum + plan.completed, 0));
const tomorrowReviewTarget = computed(() => tomorrowReviewPlans.value.reduce((sum, plan) => sum + plan.target, 0));
const saveStatusText = computed(() => {
  if (IS_LOCAL_DEV) return '本地测试模式';
  if (!appPassword.value) return '请输入访问密码';
  if (passwordError.value) return passwordError.value;
  if (isCloudLoading.value) return '正在检查云端最新进度...';
  if (!online.value) return '网络已断开';
  if (storageError.value) return '本机存储异常';
  if (reviewCount.value) return reviewCount.value + ' 条记录需要处理';
  if (isCloudSaving.value) return '正在同步';
  if (queue.value.length) return queue.value.length + ' 条记录待同步';
  if (recoveryDraftAvailable.value) return '有未保存的本机记录';
  if (cloudLoadError.value) return '读取失败，请重试';
  return hasCheckedCloudBaseline.value ? '已同步' : '等待加载云端数据';
});
const saveStatusClass = computed(() => ({
  saving: !IS_LOCAL_DEV && (isCloudLoading.value || isCloudSaving.value),
  pending: !IS_LOCAL_DEV && isDirty.value && !isCloudLoading.value && !isCloudSaving.value,
  offline: !online.value,
  error: !IS_LOCAL_DEV && (Boolean(reviewCount.value || storageError.value || passwordError.value) || cloudLoadError.value || recoveryDraftAvailable.value),
  saved: IS_LOCAL_DEV || (!isDirty.value && !isCloudLoading.value && !isCloudSaving.value && !passwordError.value && !reviewCount.value && !storageError.value && !cloudLoadError.value && !recoveryDraftAvailable.value),
}));
const syncStatusDetail = computed(() => {
  if (IS_LOCAL_DEV) return '仅保存到本机浏览器，不读写云端';
  if (storageError.value) return '点击查看并重试';
  if (cloudLoadError.value && online.value) return '正在重试读取云端';
  if (reviewCount.value) return '请打开详情核对记录';
  if (!online.value) return '联网后将核对云端记录';
  if (queue.value.some(row => !row.review && row.error)) return '已暂存，正在自动重试';
  if (queue.value.length) return '已暂存 · 点击查看详情';
  if (isCloudLoading.value) return '正在获取云端最新数据';
  if (recoveryDraftAvailable.value) return recoveryDraftMessage.value;
  if (cloudLoadError.value) return '连接恢复后请重新读取云端数据';
  return lastCloudSyncedAt.value ? new Date(lastCloudSyncedAt.value).toLocaleString('zh-CN', { hour12: false }) : '尚未同步';
});
const todayDynamicTargetByTask = computed(() => buildTodayTargetSnapshot());
const todayFrozenTargetByTask = computed(() => data.value.dailyTargets?.[currentDate.value] || {});
const todayTargetSnapshotKeys = computed(() => JSON.stringify([
  ...todayTasks.value.map((task) => [task.id, todayDynamicTargetByTask.value[task.id], todayLogByTask.value[task.id] || 0]),
  ...Object.keys(data.value.dailyTargets?.[currentDate.value] || {}),
]));
const todayTaskRows = computed(() => todayTasks.value.map((task, index) => {
  const taskPhase = schedule.value.find((item) => item.id === task.phaseId);
  const todayCompleted = currentTaskCompletedToday(task);
  const dailyTarget = currentTaskDailyTarget(task);
  const todayCompletionUndoAmount = todayTargetCompletionUndoAmount(task);
  const remainingToday = Math.max(0, dailyTarget - todayCompleted);
  const progressCompleted = taskProgressCompleted(task);
  const completedOverall = isTaskCompletedOverall(task);
  const scheduleScope = taskScheduleScope(task);
  const plannedAmounts = taskPlannedAmounts(task, taskPhase, currentDate.value, data.value.settings.dayTypeOverrides);
  const isRestingToday = !completedOverall && taskRemaining(task) > 0 && dailyTarget === 0 && scheduleScope !== 'all';
  const scheduleChipLabel = scheduleScope === 'weekday'
    ? '仅工作日'
    : scheduleScope === 'weekend'
      ? '仅周末'
      : scheduleScope === 'split'
        ? `工${plannedAmounts.weekday}·末${plannedAmounts.weekend}`
        : '';
  const doneToday = isRestingToday ? false : (dailyTarget > 0 ? todayCompleted >= dailyTarget : completedOverall);
  const todayPercent = pct(todayCompleted, dailyTarget);
  const overdue = taskIsOverdue(task);
  const todayStatus = completedOverall
    ? task.roundModeEnabled ? '已清零' : '已完成'
    : isRestingToday
      ? todayCompleted > 0 ? '提前加练' : '今日休息'
      : overdue
        ? '已超时'
        : todayCompleted > dailyTarget
          ? '超额完成'
          : doneToday
            ? '已完成'
            : '待完成';
  return {
    ...task,
    accent: taskAccentByName(task.name, index),
    initials: taskInitials(task.name),
    softColor: taskSoftColor(task.name, index),
    totalTarget: taskTotalTarget(task),
    progressCompleted,
    summaryTarget: taskSummaryTarget(task),
    summaryCompleted: taskSummaryCompleted(task),
    summaryPercent: pct(taskSummaryCompleted(task), taskSummaryTarget(task)),
    summaryRemaining: taskSummaryRemaining(task),
    completedDate: taskCompletionDate(task),
    percent: pct(progressCompleted, taskTotalTarget(task)),
    remaining: taskRemaining(task),
    currentRound: taskCurrentRound(task),
    roundCompleted: taskRoundCompleted(task),
    scheduleScope,
    scheduleChipLabel,
    scheduleWeekdayAmount: plannedAmounts.weekday,
    scheduleWeekendAmount: plannedAmounts.weekend,
    isRestingToday,
    todayCompleted,
    dailyTarget,
    todayPercent,
    todayStatus,
    todayStatusClass: todayStatus === '已超时'
      ? 'status-overdue'
      : todayStatus === '超额完成' || todayStatus === '提前加练'
        ? 'status-extra'
        : todayStatus === '今日休息'
          ? 'status-rest'
          : todayStatus === '已完成' || todayStatus === '已清零'
            ? 'status-ok'
            : 'status-warn',
    remainingToday,
    doneToday,
    todayCompletionUndoAmount,
    canUndoTodayCompletion: todayCompletionUndoAmount > 0,
    priorityScore: taskPriorityScore(task.name),
    priorityRank: taskPriorityRank(task.name),
    sourceIndex: index,
  };
}).sort((a, b) => b.priorityScore - a.priorityScore || a.priorityRank - b.priorityRank || a.sourceIndex - b.sourceIndex));
// Defer moving a finished card into the archive until its drawer closes.
const completedOverallTaskRows = computed(() => todayTaskRows.value.filter((task) =>
  isTaskCompletedOverall(task) && !task.canUndoTodayCompletion && !isItemizedExpanded(task.id)));
const activeTodayTaskRows = computed(() => todayTaskRows.value.filter((task) => !isTaskCompletedOverall(task) || task.canUndoTodayCompletion));
const scheduledTodayTaskRows = computed(() => activeTodayTaskRows.value.filter((task) => !task.isRestingToday));
const visibleTodayCards = computed(() => {
  const archived = new Set(completedOverallTaskRows.value);
  return todayTaskRows.value.filter(task => !archived.has(task));
});
const scheduledVisibleTodayCards = computed(() => visibleTodayCards.value.filter((task) => !task.isRestingToday));
const restingTodayCards = computed(() => visibleTodayCards.value.filter((task) => task.isRestingToday));

function isSunk(task: { id: string; doneToday: boolean }) {
  return pinnedExpandedSinkState.value[task.id] ?? task.doneToday;
}

const todayTaskGroups = computed(() => [
  { key: 'other', title: '非口语题型', rows: scheduledVisibleTodayCards.value.filter((task) => !speakingExamTypes.has(task.initials)) },
  { key: 'speaking', title: '口语题型', rows: scheduledVisibleTodayCards.value.filter((task) => speakingExamTypes.has(task.initials)) },
].map((group) => ({
  ...group,
  rows: [...group.rows.filter(task => !isSunk(task)), ...group.rows.filter(isSunk)],
  target: group.rows.reduce((sum, task) => sum + task.dailyTarget, 0),
  completed: group.rows.reduce((sum, task) => sum + Math.max(0, task.todayCompleted), 0),
  completedTasks: group.rows.filter((task) => task.doneToday).length,
})));
const todayPomodoroTasks = computed(() => activeTodayTaskRows.value.filter((task) => task.target > 0));
const pomodoroChipTasks = computed(() => {
  const list = [...todayPomodoroTasks.value].sort((a, b) => Number(a.doneToday) - Number(b.doneToday));
  const selectedId = runningPomodoro.value?.taskId;
  if (selectedId && !list.some((task) => task.id === selectedId)) {
    const resting = todayTaskRows.value.find((task) => task.id === selectedId);
    if (resting) list.unshift(resting);
  }
  return list;
});
const activeTodayLogTotal = computed(() => scheduledTodayTaskRows.value.reduce((sum, task) => sum + Math.max(0, task.todayCompleted), 0));
const todayTarget = computed(() => scheduledTodayTaskRows.value.reduce((sum, task) => sum + task.dailyTarget, 0));
const todayPercent = computed(() => pct(activeTodayLogTotal.value, todayTarget.value));
const todayTaskRemaining = computed(() => Math.max(0, todayTarget.value - activeTodayLogTotal.value));
const todayEstimateSummary = computed(() => {
  const rows = scheduledVisibleTodayCards.value
    .filter((task) => task.dailyTarget > 0)
    .map((task) => {
      const unit = task.trackingMode === 'itemized' ? '篇' : '题';
      const estimate = estimateTaskFocusMinutes(data.value.settings, task.name, task.dailyTarget, unit);
      const remainingMinutes = estimateRemainingFocusMinutes(estimate.minutes, task.dailyTarget, task.todayCompleted);
      const actualSeconds = savedTimeSeconds('task', task.id);
      const actualMinutes = Math.round(actualSeconds / 60);
      const expectedSoFarMinutes = Math.max(0, estimate.minutes - remainingMinutes);
      const paceDiffMinutes = actualMinutes > 0 && expectedSoFarMinutes > 0
        ? actualMinutes - expectedSoFarMinutes
        : null;
      return {
        task,
        unit,
        estimate,
        remainingMinutes,
        actualSeconds,
        actualMinutes,
        expectedSoFarMinutes,
        paceDiffMinutes,
      };
    });
  const totalMinutes = rows.reduce((sum, row) => sum + row.estimate.minutes, 0);
  const totalBreakMinutes = rows.reduce((sum, row) => sum + row.estimate.breakMinutes, 0);
  const totalRemainingMinutes = rows.reduce((sum, row) => sum + row.remainingMinutes, 0);
  const totalMainActualSeconds = rows.reduce((sum, row) => sum + row.actualSeconds, 0);
  const totalReviewActualSeconds = todayTimeLogs.value
    .filter((log) => log.timeType === 'review')
    .reduce((sum, log) => sum + log.durationSeconds, 0);
  const totalActualSeconds = totalMainActualSeconds + totalReviewActualSeconds;
  const totalMainActualMinutes = Math.round(totalMainActualSeconds / 60);
  const totalReviewActualMinutes = Math.round(totalReviewActualSeconds / 60);
  const totalActualMinutes = Math.round(totalActualSeconds / 60);
  let nonSpeakingMinutes = 0;
  let nonSpeakingRemainingMinutes = 0;
  let nonSpeakingCount = 0;
  let speakingMinutes = 0;
  let speakingRemainingMinutes = 0;
  let speakingCount = 0;
  for (const row of rows) {
    if (speakingExamTypes.has(row.task.initials)) {
      speakingMinutes += row.estimate.minutes;
      speakingRemainingMinutes += row.remainingMinutes;
      speakingCount += 1;
    } else {
      nonSpeakingMinutes += row.estimate.minutes;
      nonSpeakingRemainingMinutes += row.remainingMinutes;
      nonSpeakingCount += 1;
    }
  }
  const completedPortionMinutes = Math.max(0, totalMinutes - totalRemainingMinutes);
  const paceDiffMinutes = totalMainActualMinutes > 0 && completedPortionMinutes > 0
    ? totalMainActualMinutes - completedPortionMinutes
    : null;
  const donePercent = totalMinutes > 0 ? pct(completedPortionMinutes, totalMinutes) : 0;
  return {
    rows,
    totalMinutes,
    totalBreakMinutes,
    totalRemainingMinutes,
    totalActualSeconds,
    totalActualMinutes,
    totalMainActualMinutes,
    totalReviewActualMinutes,
    nonSpeakingMinutes,
    nonSpeakingRemainingMinutes,
    nonSpeakingCount,
    speakingMinutes,
    speakingRemainingMinutes,
    speakingCount,
    paceDiffMinutes,
    donePercent,
  };
});

function openEstimateSettingsForTask(task: Task) {
  tab.value = 'settings';
  void nextTick(() => {
    settingsPageRef.value?.openPomodoroDurationDialog(task);
  });
}
const completedTodayTaskRows = computed(() => todayTaskRows.value.filter((task) => task.doneToday));

function taskCompletionDate(task: Task) {
  const totalTarget = taskTotalTarget(task);
  if (!isTaskCompletedOverall(task)) return '';
  if (task.roundModeEnabled) {
    return task.roundHistory[task.roundHistory.length - 1]?.completedAt.slice(0, 10) || '';
  }
  if (task.trackingMode === 'itemized') {
    const completedDates = task.subItems
      .filter((item) => item.status === 'done' && item.completedDate)
      .map((item) => item.completedDate || '')
      .sort((a, b) => a.localeCompare(b));
    return completedDates[completedDates.length - 1] || '';
  }

  let cumulative = 0;
  let latestProgressDate = '';
  for (const [date, logs] of Object.entries(data.value.dailyLogs).sort(([a], [b]) => a.localeCompare(b))) {
    const count = (logs || [])
      .filter((log) => isCurrentTaskProgressLog(task, log))
      .reduce((sum, log) => sum + (log.count ?? log.amount ?? 0), 0);
    if (count <= 0) continue;
    cumulative += count;
    latestProgressDate = date;
    if (cumulative >= totalTarget) return date;
  }
  return latestProgressDate;
}

function taskEffectiveEndDate(task: Task) {
  const phase = schedule.value.find((item) => item.id === task.phaseId);
  return task.endDate || phase?.endDate || data.value.settings.deadline;
}

function taskIsOverdue(task: Task, date = todayIso()) {
  if (task.planStatus === 'shelved') return false;
  const totalTarget = taskTotalTarget(task);
  return totalTarget > 0 && !isTaskCompletedOverall(task) && date > taskEffectiveEndDate(task);
}

const phaseProgress = computed(() => schedule.value.map((item, index) => {
  const tasks = activePlanTasks.value.filter((task) => task.phaseId === item.id);
  const done = tasks.reduce((sum, task) => sum + taskCoverageCompleted(task), 0);
  const target = tasks.reduce((sum, task) => sum + taskCoverageTarget(task), 0);
  const today = todayIso();
  const allTasksCompleted = tasks.length > 0 && tasks.every((task) => isTaskCompletedOverall(task));
  const status = allTasksCompleted ? '已完成' : today < item.startDate ? '未开始' : today > item.endDate ? '已结束' : '进行中';
  const remainingDays = today < item.startDate ? item.days : today > item.endDate ? 0 : daysBetweenInclusive(today, item.endDate);
  const timingSummary = today < item.startDate
    ? `共 ${item.days} 天，剩余 ${remainingDays} 天（未开始）`
    : today > item.endDate
      ? `共 ${item.days} 天，已结束`
      : `共 ${item.days} 天，剩余 ${remainingDays} 天（含今天）`;
  return { ...item, done, target, percent: pct(done, target), accent: phaseAccent(index), status, remainingDays, timingSummary };
}));
const previousCompletedPlan = computed(() => {
  const restarts = data.value.progressRestarts || [];
  const restart = [...restarts].reverse().find((entry) => entry.taskId === undefined);
  if (!restart?.planStartDate || !restart.planEndDate || (restart.restartDate || restart.restartedAt.slice(0, 10)) < restart.planEndDate) return null;
  const tasks = restart.tasks.filter((task) => task.planStatus === 'active');
  if (!tasks.length || !tasks.every(isTaskCompletedOverall)) return null;
  const done = tasks.reduce((sum, task) => sum + taskCoverageCompleted(task), 0);
  const target = tasks.reduce((sum, task) => sum + taskCoverageTarget(task), 0);
  if (!target || done < target) return null;
  return {
    id: `previous-${restart.id}`,
    name: '上一轮计划',
    startDate: restart.planStartDate,
    endDate: restart.planEndDate,
    done,
    target,
    percent: pct(done, target),
    accent: '#9ca3ad',
    status: '已完成',
    remainingDays: 0,
    isPreviousCycle: true,
  };
});
const overviewMockExams = computed(() => phaseProgress.value
  .flatMap((item) => (item.mockExams || []).map((exam) => ({ ...exam, phaseId: item.id })))
  .sort((a, b) => a.date.localeCompare(b.date)));
const featuredMockExam = computed(() => {
  return overviewMockExams.value.find((exam) => !exam.completed && exam.date >= currentDate.value);
});

const dailyAmountTask = computed(() => data.value.tasks.find((task) => task.id === dailyAmountTaskId.value && task.planStatus === 'active'));
const dailyAmountPhase = computed(() => schedule.value.find((item) => item.id === dailyAmountTask.value?.phaseId));
const parsedDailyAmount = computed(() => parseDailyAmount(dailyAmountInput.value));
const parsedDailyWeekday = computed(() => parseDailyAmount(dailyWeekdayInput.value));
const parsedDailyWeekend = computed(() => parseDailyAmount(dailyWeekendInput.value));
const dailyAmountFormValid = computed(() => {
  if (dailyAmountScope.value === 'split') {
    return parsedDailyWeekday.value !== undefined && parsedDailyWeekend.value !== undefined;
  }
  return dailyAmountMode.value === 'auto' || parsedDailyAmount.value !== undefined;
});
const dailyAmountPreviewAmounts = computed(() => {
  const task = dailyAmountTask.value;
  const targetPhase = dailyAmountPhase.value;
  if (!task || !targetPhase) return;
  const scope = dailyAmountScope.value;
  if (scope === 'split') {
    if (parsedDailyWeekday.value === undefined || parsedDailyWeekend.value === undefined) return;
    return { weekday: parsedDailyWeekday.value, weekend: parsedDailyWeekend.value };
  }
  if (dailyAmountMode.value === 'manual') {
    const amount = parsedDailyAmount.value;
    if (amount === undefined) return;
    if (scope === 'weekday') return { weekday: amount, weekend: 0 };
    if (scope === 'weekend') return { weekday: 0, weekend: amount };
    return { weekday: amount, weekend: amount };
  }
  const previewTask: Task = {
    ...task,
    scheduleScope: scope === 'all' ? undefined : scope,
    manualDailyAmount: undefined,
    manualWeekdayAmount: undefined,
    manualWeekendAmount: undefined,
  };
  return taskPlannedAmounts(previewTask, targetPhase, currentDate.value, data.value.settings.dayTypeOverrides);
});
const dailyAmountPreview = computed(() => {
  const task = dailyAmountTask.value;
  const targetPhase = dailyAmountPhase.value;
  const amounts = dailyAmountPreviewAmounts.value;
  if (!task || !targetPhase || !amounts) return;
  return taskScheduleForecast(task, targetPhase, amounts, currentDate.value, manualTaskCompletedToday(task), data.value.settings.dayTypeOverrides);
});
const dailyAmountRemainingScheduledDays = computed(() => {
  const task = dailyAmountTask.value;
  const targetPhase = dailyAmountPhase.value;
  if (!task || !targetPhase) return 0;
  const startDate = task.startDate || targetPhase.startDate;
  const endDate = task.roundModeEnabled
    ? taskRoundDeadlines(task, targetPhase).find((entry) => entry.current)?.date || (task.endDate || targetPhase.endDate)
    : (task.endDate || targetPhase.endDate);
  const effectiveStart = currentDate.value < startDate ? startDate : currentDate.value;
  const effectiveEnd = endDate < effectiveStart ? effectiveStart : endDate;
  return countScheduledDays(effectiveStart, effectiveEnd, dailyAmountScope.value, data.value.settings.dayTypeOverrides);
});
const dailyAmountWeekBars = computed(() => {
  const amounts = dailyAmountPreviewAmounts.value;
  const weekday = amounts?.weekday ?? 0;
  const weekend = amounts?.weekend ?? 0;
  const max = Math.max(1, weekday, weekend);
  return (['一', '二', '三', '四', '五', '六', '日'] as const).map((label, index) => {
    const isWeekend = index >= 5;
    const amount = isWeekend ? weekend : weekday;
    return {
      label,
      isWeekend,
      amount,
      heightPercent: amount > 0 ? Math.max(18, Math.round((amount / max) * 100)) : 0,
    };
  });
});
const correctionTask = computed(() => data.value.tasks.find((task) => task.id === correctionTaskId.value));
const roundSetupTask = computed(() => data.value.tasks.find((task) => task.id === roundSetupTaskId.value));
const parsedRoundTarget = computed(() => {
  const task = roundTargetDraftTask.value;
  const target = parseDailyAmount(roundTargetInput.value);
  if (task && target !== undefined && target >= task.roundCompleted && target <= task.target) return target;
});
const roundAdvanceTask = computed(() => data.value.tasks.find((task) => task.id === roundAdvanceTaskId.value));
const isEndingRoundAdvance = computed(() =>
  roundAdvanceMode.value === 'finish'
  || (roundRemainingInput.value !== '' && Number(roundRemainingInput.value) === 0));
const platformSwitchTask = computed(() => data.value.tasks.find((task) => task.id === platformSwitchTaskId.value));
const platformSwitchExistingTask = computed(() => {
  const source = platformSwitchTask.value;
  if (!source) return undefined;
  const targetKey = formatTaskFrequencyList(platformSwitchFrequencies.value);
  return data.value.tasks.find((task) => task.id !== source.id
    && task.name === source.name
    && task.platform === platformSwitchTarget.value
    && formatTaskFrequencies(task) === targetKey);
});
const restoreTask = computed(() => data.value.tasks.find((task) => task.id === restoreTaskId.value));
const restoreConflictTask = computed(() => {
  const source = restoreTask.value;
  if (!source) return undefined;
  return data.value.tasks.find((task) => task.id !== source.id
    && task.planStatus === 'active'
    && task.name === source.name
    && !isTaskCompletedOverall(task));
});

const taskProgressRows = computed(() => data.value.tasks.map((task, index) => {
  const overdue = taskIsOverdue(task);
  const progressCompleted = taskProgressCompleted(task);
  const completed = isTaskCompletedOverall(task);
  return {
    ...task,
    accent: taskAccentByName(task.name, index),
    initials: taskInitials(task.name),
    softColor: taskSoftColor(task.name, index),
    totalTarget: taskTotalTarget(task),
    progressCompleted,
    summaryTarget: taskSummaryTarget(task),
    summaryCompleted: taskSummaryCompleted(task),
    summaryPercent: pct(taskSummaryCompleted(task), taskSummaryTarget(task)),
    summaryRemaining: taskSummaryRemaining(task),
    percent: pct(progressCompleted, taskTotalTarget(task)),
    remaining: taskRemaining(task),
    currentRound: taskCurrentRound(task),
    roundCompleted: taskRoundCompleted(task),
    totalStudySeconds: totalStudySecondsForTask(task),
    priorityScore: taskPriorityScore(task.name),
    priorityRank: taskPriorityRank(task.name),
    sourceIndex: index,
    status: task.planStatus === 'shelved' ? '暂不安排' : completed ? '已结束' : overdue ? '已超时' : '进行中',
    statusClass: task.planStatus === 'shelved' ? 'is-shelved' : completed ? 'is-ended' : overdue ? 'status-overdue' : 'is-active',
  };
}).sort((a, b) => b.priorityScore - a.priorityScore || a.priorityRank - b.priorityRank || a.sourceIndex - b.sourceIndex));
const visibleTaskProgressRows = computed(() => showAllTaskProgress.value ? taskProgressRows.value : taskProgressRows.value.slice(0, 6));
const selectedProgressPhase = computed(() => phaseProgress.value.find((item) => item.id === selectedProgressPhaseId.value) || activePhaseProgress.value || phaseProgress.value[0]);
const filteredTaskProgressRows = computed(() => taskProgressRows.value.filter((task) => {
  if (!showShelvedProgress.value && task.planStatus === 'shelved') return false;
  return !selectedProgressPhase.value || task.phaseId === selectedProgressPhase.value.id;
}));

const activePhaseProgress = computed(() => phaseProgress.value.find((item) => item.id === phase.value?.id) || phaseProgress.value[0]);
function daysUntil(date: string) {
  return Math.max(0, daysBetweenInclusive(todayIso(), date) - 1);
}

const badgeInk: Record<string, string> = {
  RA: '#991B1B', RS: '#9D174D', WE: '#9F4215', SWT: '#9A4A0E', WFD: '#8A6208',
  SGD: '#3F6212', RL: '#166534', FIB: '#115E59', 'FIB-L': '#115E59',
  'FIB-R': '#115E59', 'FIB-RW': '#075985', HIW: '#1E40AF', ASQ: '#3730A3',
  RP: '#5B21B6', DI: '#6B21A8', RTS: '#9D174D', SST: '#9F1239',
};

function taskCardTitle(task: Task & { initials: string }) {
  const name = taskDisplayName(task);
  const prefix = task.initials + ' ';
  return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

function taskTimerLabel(id: string) {
  if (isTimerRunning('task', id)) return '计时中';
  if (isTimerPaused('task', id)) return runningTimer.value?.pendingEntry ? '待保存' : '已暂停';
  const seconds = savedTimeSeconds('task', id);
  return seconds ? formatDurationCompact(seconds) : '计时';
}

onMounted(() => {
  timerInterval = window.setInterval(() => {
    if (!IS_LOCAL_DEV && hasCheckedCloudBaseline.value && cloudLoadedDate && todayIso() !== cloudLoadedDate) {
      hasCheckedCloudBaseline.value = false;
      void loadCloudProgress();
    }
    nowMs.value = Date.now();
    finishPomodoroIfNeeded();
  }, 1000);
  window.addEventListener('online', handleWindowOnline);
  window.addEventListener('offline', handleWindowOffline);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  window.addEventListener('pagehide', handlePageHide);
  window.addEventListener('pageshow', handlePageShow);
  window.addEventListener('beforeunload', handleBeforeUnload);
  if (!IS_LOCAL_DEV) void loadCloudProgress();
});

onBeforeUnmount(() => {
  cancelRetry();
  cancelManualSaveTimer();
  if (timerInterval) window.clearInterval(timerInterval);
  if (pomodoroAudioContext) void pomodoroAudioContext.close();
  stopPomodoroTitleFlash();
  window.removeEventListener('online', handleWindowOnline);
  window.removeEventListener('offline', handleWindowOffline);
  document.removeEventListener('visibilitychange', handleVisibilityChange);
  window.removeEventListener('pagehide', handlePageHide);
  window.removeEventListener('pageshow', handlePageShow);
  window.removeEventListener('beforeunload', handleBeforeUnload);
});

watch([phaseProgress, phase], () => {
  if (!selectedProgressPhaseId.value && phase.value) selectedProgressPhaseId.value = phase.value.id;
}, { immediate: true });

watch([todayTargetSnapshotKeys, () => hasCheckedCloudBaseline.value && !isCloudLoading.value], () => {
  if (hasCheckedCloudBaseline.value && !isCloudLoading.value) ensureTodayTargetSnapshot();
}, { immediate: true });

watch(dailyAmountTask, (task) => {
  if (!task) dailyAmountDialog.value?.close();
});

function persistProgressBackup(next: StudyData) {
  if (!IS_LOCAL_DEV) return;
  localStorage.setItem(KEY, JSON.stringify(next));
  localStorage.setItem(LEGACY_KEY, JSON.stringify(next));
}

function persistDirty(value: boolean) {
  isDirty.value = value;
}

function clearUnsavedDraft() {
  localStorage.removeItem(UNSAVED_DRAFT_KEY);
  localStorage.removeItem(UNSAVED_DRAFT_REVISION_KEY);
  localStorage.removeItem(UNSAVED_DRAFT_MUTATION_KEY);
  recoveryDraftAvailable.value = false;
}

function sameProgressContent(a: StudyData, b: StudyData) {
  const first = normalizeData(a);
  const second = normalizeData(b);
  return (Object.keys(first) as (keyof StudyData)[])
    .filter((key) => key !== 'updatedAt')
    .every((key) => JSON.stringify(first[key]) === JSON.stringify(second[key]));
}

function checkUnsavedDraftAgainstCloud(remote: StudyData) {
  const raw = localStorage.getItem(UNSAVED_DRAFT_KEY);
  if (!raw) {
    recoveryDraftAvailable.value = false;
    return;
  }
  try {
    if (sameProgressContent(JSON.parse(raw) as StudyData, remote)) {
      clearUnsavedDraft();
      return;
    }
  } catch {
    // Keep an unreadable draft available for download instead of deleting it.
  }
  recoveryDraftAvailable.value = true;
}

function downloadUnsavedDraft() {
  const raw = localStorage.getItem(UNSAVED_DRAFT_KEY);
  if (!raw) return;
  const url = URL.createObjectURL(new Blob([raw], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `pte-unsaved-progress-${todayIso()}.json`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function dismissUnsavedDraft() {
  if (!window.confirm('确定放弃这份未保存的本机记录，继续使用云端进度吗？如需留存，请先下载备份。')) return;
  clearUnsavedDraft();
  tryImmediateCloudSave();
}

function retryUnsavedDraft() {
  if (!recoveryDraftCanRetry.value || !navigator.onLine) return;
  const raw = localStorage.getItem(UNSAVED_DRAFT_KEY);
  if (!raw) return;
  try {
    const progress = normalizeData(JSON.parse(raw) as StudyData);
    const mutationId = localStorage.getItem(UNSAVED_DRAFT_MUTATION_KEY) || crypto.randomUUID();
    recoveryDraftAvailable.value = false;
    if (saveLocal(progress, { mutationId })) clearUnsavedDraft();
    else recoveryDraftAvailable.value = true;
  } catch {
    recoveryDraftAvailable.value = true;
  }
}

const outbox = IS_LOCAL_DEV ? null : createOutbox(localStorage, indexedDB);
const queue = ref<Pending[]>([]);
const pendingWrites = new Map<string, Promise<void>>();
const pendingImages = computed(() => Object.fromEntries(queue.value.flatMap(row =>
  row.op.kind === 'di' && row.op.image && !row.review ? [[row.id, row.op.image]] : [])));
const syncDialog = ref<HTMLDialogElement | null>(null);
const reviewCount = computed(() => queue.value.filter(row => row.review).length);
const online = ref(navigator.onLine);
const storageError = ref('');
let lastCreated = 0;
let retryTimer: number | undefined;
let readFailures = 0;
let drainRequested = false;

function retryDelay(attempt: number) {
  return [1000, 3000, 10000, 30000][Math.min(3, attempt - 1)];
}

function readFailed() {
  hasCheckedCloudBaseline.value = false;
  cloudLoadError.value = true;
  if (navigator.onLine && appPassword.value && !storageError.value) {
    cancelRetry();
    retryTimer = window.setTimeout(() => void loadCloudProgress(), retryDelay(++readFailures));
  }
}

function storageFailure() {
  storageError.value = '本机待同步记录写入失败，请检查网站存储空间。已暂存的记录会保留。';
}

function canEditCloud() {
  return navigator.onLine && !!appPassword.value && hasCheckedCloudBaseline.value && !!cloudBaseline
    && !isCloudLoading.value && !recoveryDraftAvailable.value && cloudLoadedDate === todayIso();
}

function saveLocal(next: StudyData, options: { markDirty?: boolean; scheduleSync?: boolean; mutationId?: string; step?: ManualStep; op?: Operation } = {}) {
  if (!IS_LOCAL_DEV && !canEditCloud()) {
    if (!navigator.onLine) handleWindowOffline();
    else if (cloudLoadedDate !== todayIso()) void loadCloudProgress();
    return false;
  }
  const normalized = normalizeData(next);
  const pending = normalized.tasks.find(task => task.awaitingNextPass &&
    !data.value.tasks.find(previous => previous.id === task.id)?.awaitingNextPass);
  if (!IS_LOCAL_DEV && options.markDirty !== false) {
    const op: Operation = options.op ?? (options.step ? { kind: 'step', step: options.step }
      : captureEdit(data.value, normalized));
    if (op.kind === 'edit' && !op.edits.length) return true;
    const id = options.mutationId ?? (op.kind === 'timer' ? op.entry.id : crypto.randomUUID());
    if (queue.value.some(item => item.id === id)) return true;
    if (op.kind === 'timer' && !op.scope) {
      window.alert('关联的任务或复习计划已变化，请先核对计时记录。');
      return false;
    }
    const row: Pending = { id, op, label: describe(op), created: Math.max(Date.now(), lastCreated + 1),
      date: todayIso(), revision: cloudRevision, attempts: 0 };
    lastCreated = row.created;
    try {
      const write = outbox!.stage(row).catch(storageFailure).finally(() => pendingWrites.delete(id));
      pendingWrites.set(id, write);
    } catch {
      storageFailure();
      window.alert('本机无法暂存这次操作，未提交。请检查浏览器存储空间后重试。');
      return false;
    }
    queue.value.push(JSON.parse(JSON.stringify(row)));
    editRevision++;
    persistDirty(true);
  }
  data.value = normalized;
  if (pending) openPassDialog(pending);
  persistProgressBackup(normalized);
  if (!IS_LOCAL_DEV && options.scheduleSync !== false) {
    cancelManualSaveTimer();
    if (options.step) manualSaveTimer = window.setTimeout(() => void syncCloudProgress(), 800);
    else void syncCloudProgress();
  }
  return true;
}

function enqueue(op: Operation, id: string) {
  const row: Pending = { op, id, label: '', date: todayIso(), created: Date.now(), revision: cloudRevision, attempts: 0 };
  const next = project(data.value, row);
  return !!next && saveLocal(next, { op, mutationId: id });
}

function applyRemoteProgress(remote: StudyData) {
  const normalized = normalizeData(remote);
  data.value = normalized;
  persistProgressBackup(normalized);
  persistDirty(false);
  cloudLoadError.value = false;
  lastCloudSyncedAt.value = normalized.updatedAt || lastCloudSyncedAt.value || '';
  if (!selectedProgressPhaseId.value && normalized.phases[0]) selectedProgressPhaseId.value = normalized.phases[0].id;
}

function clearAppPassword() {
  appPassword.value = '';
  passwordInput.value = '';
  localStorage.removeItem(APP_PASSWORD_KEY);
}

function handleUnauthorized() {
  hasCheckedCloudBaseline.value = false;
  clearAppPassword();
  passwordError.value = '访问密码错误，请重新输入';
  cloudLoadError.value = false;
}

function submitPassword() {
  if (IS_LOCAL_DEV) return;
  const nextPassword = passwordInput.value.trim();
  if (!nextPassword) {
    passwordError.value = '访问密码错误，请重新输入';
    return;
  }
  appPassword.value = nextPassword;
  localStorage.setItem(APP_PASSWORD_KEY, nextPassword);
  passwordInput.value = '';
  passwordError.value = '';
  void loadCloudProgress();
}

async function fetchCloudProgress(checkId?: string) {
  if (IS_LOCAL_DEV) return null;
  const connection = connectionVersion;
  const url = checkId ? '/api/progress?checkMutation=' + encodeURIComponent(checkId) : '/api/progress';
  const res = await fetch(url, {
    signal: AbortSignal.timeout(12000),
    headers: { 'x-app-password': appPassword.value },
    cache: 'no-store',
  });
  if (res.status === 401) {
    handleUnauthorized();
    return null;
  }
  if (!res.ok) throw new Error(`Cloudflare 读取失败：HTTP ${res.status}`);
  const { confirmedIds, mutationConfirmed, syncRevision, ...source } = await res.json() as Partial<StudyData> & { syncRevision?: number; mutationConfirmed?: boolean; confirmedIds?: string[] };
  if (connection !== connectionVersion || !navigator.onLine) throw new Error('网络连接已变化');
  if (!Number.isSafeInteger(syncRevision) || !syncRevision || syncRevision < 1) throw new Error('云端进度版本缺失');
  if (checkId && !Array.isArray(confirmedIds)) throw new Error('无法核对待同步记录');
  return { progress: normalizeData(source), revision: syncRevision, confirmedIds: confirmedIds ?? [] };
}

function cancelManualSaveTimer() {
  if (manualSaveTimer !== undefined) window.clearTimeout(manualSaveTimer);
  manualSaveTimer = undefined;
}

function cancelRetry() {
  if (retryTimer !== undefined) window.clearTimeout(retryTimer);
  retryTimer = undefined;
}

function remember(row: Pending) {
  void outbox!.update(row).catch(storageFailure);
}

function requireReview(row: Pending, message: string) {
  row.review = message;
  remember(row);
}

// Rebuild the preview from the acknowledged cloud version and only compatible
// outstanding operations. A late receipt cannot revert a newer click.
function rebuildPreview() {
  if (!cloudBaseline) return;
  let preview = cloudBaseline;
  for (const row of queue.value) {
    if (row.review) continue;
    if (row.date !== todayIso()) {
      requireReview(row, '跨日期记录，请核对后手动补录');
      continue;
    }
    const next = project(preview, row);
    if (!next) {
      requireReview(row, '云端内容、任务或轮次已变化，请核对');
      continue;
    }
    preview = next;
  }
  data.value = normalizeData(preview);
  persistDirty(queue.value.some(row => !row.review));
  lastCloudSyncedAt.value = cloudBaseline.updatedAt;
}

async function acknowledge(ids: string[]) {
  if (!ids.length) return;
  await outbox!.remove(ids);
  const done = new Set(ids);
  queue.value = queue.value.filter(row => !done.has(row.id));
}

// Read receipts and progress at the same revision. Repeat the read if a
// concurrent commit occurred between query chunks.
async function readConfirmedQueue(rows: Pending[], retries = 2): Promise<{ progress: StudyData; revision: number; receipts: Set<string> } | null> {
  const ids = rows.map(row => row.id);
  const receipts = new Set<string>();
  let latest;
  for (let i = 0; i < Math.max(ids.length, 1); i += 150) {
    const result = await fetchCloudProgress(ids.slice(i, i + 150).join(','));
    if (!result) return null;
    if (latest && latest.revision !== result.revision) {
      if (retries) return readConfirmedQueue(rows, retries - 1);
      throw new Error('同步期间版本发生变化，请重新读取');
    }
    latest = result;
    for (const id of result.confirmedIds) receipts.add(id);
  }
  if (!latest) return null;
  return { ...latest, receipts };
}

async function loadCloudProgress() {
  if (IS_LOCAL_DEV || !appPassword.value || isCloudLoading.value) return;
  cancelManualSaveTimer();
  cancelRetry();
  isCloudLoading.value = true;
  hasCheckedCloudBaseline.value = false;
  cloudLoadError.value = false;
  const connection = connectionVersion;
  try {
    await activeCloudSave;
    await Promise.all(pendingWrites.values());
    const rows = await outbox!.all().catch(error => {
      storageFailure();
      throw error;
    });
    const result = await readConfirmedQueue(rows);
    if (!result || connection !== connectionVersion || !navigator.onLine) return;
    await outbox!.remove([...result.receipts]);
    if (connection !== connectionVersion || !navigator.onLine) return;
    queue.value = rows.filter(row => !result.receipts.has(row.id));
    lastCreated = queue.value.at(-1)?.created ?? 0;
    cloudRevision = result.revision;
    cloudBaseline = result.progress;
    cloudLoadedDate = todayIso();
    applyRemoteProgress(result.progress);
    checkUnsavedDraftAgainstCloud(result.progress);
    rebuildPreview();
    storageError.value = '';
    readFailures = 0;
    const focusId = runningPomodoro.value?.entryId;
    if (focusId && runningPomodoro.value && (rows.some(row => row.id === focusId) || result.progress.studyTimeEntries.some(entry => entry.id === focusId))) {
      runningPomodoro.value.focusSaved = true;
      persistRunningPomodoro();
    }
    const ended = runningTimer.value?.pendingEntry;
    if (ended && (rows.some(row => row.id === ended.id) || result.progress.studyTimeEntries.some(entry => entry.id === ended.id))) {
      finishSavedTimer('计时已记录', ended);
    }
    await nextTick();
    hasCheckedCloudBaseline.value = connection === connectionVersion && navigator.onLine;
  } catch {
    readFailed();
  } finally {
    isCloudLoading.value = false;
    if (connection !== connectionVersion && navigator.onLine) void loadCloudProgress();
    else if (canEditCloud() && isDirty.value) void syncCloudProgress();
  }
}

function scheduleRetry(row: Pending) {
  row.error = '未收到云端确认';
  row.attempts++;
  remember(row);
  cancelRetry();
  if (navigator.onLine && hasCheckedCloudBaseline.value) {
    retryTimer = window.setTimeout(() => {
      retryTimer = undefined;
      void syncCloudProgress();
    }, retryDelay(row.attempts));
  }
}

async function sendPending(batch: Pending[]) {
  const first = batch[0];
  await Promise.all(batch.map(row => pendingWrites.get(row.id)));
  if (!canEditCloud() || !cloudBaseline || storageError.value) return false;
  if (batch.some(row => row.date !== todayIso()) || !project(cloudBaseline, first)) {
    rebuildPreview();
    return true;
  }
  const connection = connectionVersion;
  const base = cloudRevision;
  const body = JSON.stringify(uploadBody(cloudBaseline, batch, base));
  let response: Response;
  let receipt: { ok: boolean; revision: number; confirmedIds: string[]; progress: StudyData; error?: string };
  try {
    response = await fetch('/api/progress', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-app-password': appPassword.value },
      body, keepalive: new TextEncoder().encode(body).length < 60000, signal: AbortSignal.timeout(15000),
    });
    if (response.status === 401) { handleUnauthorized(); return false; }
    if (response.status >= 500 || [408, 429].includes(response.status)) throw new Error();
    receipt = await response.json();
    if (response.ok && (receipt.ok !== true || !Number.isSafeInteger(receipt.revision) || receipt.revision < base
      || !receipt.progress || !Array.isArray(receipt.confirmedIds)
      || !batch.every(row => receipt.confirmedIds.includes(row.id)))) throw new Error('回执不完整');
  } catch {
    if (connection === connectionVersion) scheduleRetry(first);
    return false;
  }
  if (connection !== connectionVersion || !canEditCloud()) return false;
  if (response.status === 409) {
    hasCheckedCloudBaseline.value = false;
    let fresh;
    try {
      fresh = await readConfirmedQueue(queue.value);
    } catch {
      readFailed();
      return false;
    }
    if (!fresh || connection !== connectionVersion || isCloudLoading.value) return false;
    if (cloudLoadedDate !== todayIso()) {
      void loadCloudProgress();
      return false;
    }
    await acknowledge([...fresh.receipts]);
    cloudBaseline = fresh.progress;
    cloudRevision = fresh.revision;
    if (fresh.revision === base && !fresh.receipts.size) requireReview(first, receipt.error || '内容冲突，请核对');
    rebuildPreview();
    hasCheckedCloudBaseline.value = connection === connectionVersion && navigator.onLine && !isCloudLoading.value;
    return true;
  }
  if (!response.ok) {
    requireReview(first, receipt.error || '云端未接受操作，请核对');
  } else {
    const progress = normalizeData(receipt.progress);
    const op = first.op;
    if (op.kind === 'timer' && !progress.studyTimeEntries.some(entry => entry.id === first.id)) {
      requireReview(first, '云端未返回计时记录，请核对');
    } else if (op.kind === 'rts' && op.answers.some(answer => !progress.answerEntries.some(entry => entry.id === answer.id))) {
      requireReview(first, '部分导入记录已变化，请核对答案库');
    } else if (op.kind === 'di' && !sameDiAnswerContent(progress.answerEntries.find(entry => entry.id === op.entry.id), op.entry)) {
      requireReview(first, '云端答案已变化，请核对');
    } else {
      await acknowledge(batch.map(row => row.id));
    }
    cloudBaseline = progress;
    cloudRevision = receipt.revision;
  }
  rebuildPreview();
  return true;
}

async function drainQueue() {
  isCloudSaving.value = true;
  try {
    while (canEditCloud() && isDirty.value && manualSaveTimer === undefined && !storageError.value) {
      const ready = queue.value.filter(row => !row.review);
      if (!ready.length) break;
      const batch = [ready[0]];
      if (ready[0].op.kind === 'step') {
        for (const row of ready.slice(1, 150)) {
          if (row.op.kind !== 'step') break;
          batch.push(row);
        }
      }
      if (!await sendPending(batch)) return false;
    }
    return !isDirty.value;
  } catch {
    storageFailure();
    return false;
  } finally {
    isCloudSaving.value = false;
  }
}

function syncCloudProgress(): Promise<boolean> {
  cancelManualSaveTimer();
  if (activeCloudSave) {
    drainRequested = true;
    return activeCloudSave;
  }
  if (cloudLoadedDate && cloudLoadedDate !== todayIso()) {
    void loadCloudProgress();
    return Promise.resolve(false);
  }
  if (!canEditCloud() || retryTimer !== undefined) return Promise.resolve(false);
  activeCloudSave = (navigator.locks
    ? navigator.locks.request('pte-progress-sync', drainQueue) : drainQueue()
  ).finally(() => {
    activeCloudSave = undefined;
    const resume = drainRequested && canEditCloud() && isDirty.value && manualSaveTimer === undefined && !storageError.value;
    drainRequested = false;
    if (resume) void syncCloudProgress();
  });
  return activeCloudSave;
}

async function retryQueue() {
  cancelRetry();
  await loadCloudProgress();
}

function downloadPending(row: Pending) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(row, null, 2)], { type: 'application/json' }));
  link.download = 'pte-' + row.date + '-' + row.id + '.json';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function dismissPending(row: Pending) {
  if (!row.review || !window.confirm('确认已核对或补录这条记录？移除后本机将不再保留它。')) return;
  try {
    await acknowledge([row.id]);
    rebuildPreview();
  } catch { storageFailure(); }
}

function tryImmediateCloudSave() {
  if (IS_LOCAL_DEV || !isDirty.value || !appPassword.value) return;
  void syncCloudProgress();
}

// A resumed device may have missed edits. Never replace work started while
// this optional read was in flight, or disturb the independent running timer.
async function refreshIdleDevice() {
  const idle = () => !IS_LOCAL_DEV && navigator.onLine && appPassword.value && hasCheckedCloudBaseline.value
    && !isCloudLoading.value && !activeCloudSave && !isDirty.value && !recoveryDraftAvailable.value
    && cloudLoadedDate === todayIso();
  if (!idle()) return;
  const revision = cloudRevision;
  const connection = connectionVersion;
  const edits = editRevision;
  try {
    const remote = await fetchCloudProgress();
    if (!remote || !idle() || revision !== cloudRevision || edits !== editRevision || remote.revision <= revision) return;
    cloudRevision = remote.revision;
    cloudBaseline = remote.progress;
    applyRemoteProgress(remote.progress);
  } catch {
    if (!idle() || connectionVersion !== connection || revision !== cloudRevision || edits !== editRevision) return;
    hasCheckedCloudBaseline.value = false;
    void loadCloudProgress();
  }
}

function handleVisibilityChange() {
  if (!IS_LOCAL_DEV && document.visibilityState === 'visible' && cloudLoadedDate && todayIso() !== cloudLoadedDate) {
    hasCheckedCloudBaseline.value = false;
    void loadCloudProgress();
  }
  nowMs.value = Date.now();
  finishPomodoroIfNeeded();
  if (document.visibilityState === 'visible') {
    stopPomodoroTitleFlash();
    void refreshIdleDevice();
  } else {
    tryImmediateCloudSave();
  }
}

function handleWindowOnline() {
  online.value = true;
  if (IS_LOCAL_DEV) return;
  connectionVersion++;
  hasCheckedCloudBaseline.value = false;
  void loadCloudProgress();
}

function handleWindowOffline() {
  online.value = false;
  cancelRetry();
  connectionVersion++;
  cancelManualSaveTimer();
  hasCheckedCloudBaseline.value = false;
  cloudLoadError.value = true;
}

function handlePageHide() {
  tryImmediateCloudSave();
  if (activeCloudSave) {
    void activeCloudSave.finally(() => {
      if (document.visibilityState !== 'visible') hasCheckedCloudBaseline.value = IS_LOCAL_DEV;
    });
  } else {
    hasCheckedCloudBaseline.value = IS_LOCAL_DEV;
  }
}

function handlePageShow(event: PageTransitionEvent) {
  if (event.persisted) void loadCloudProgress();
}

function handleBeforeUnload() {
  if (document.visibilityState !== 'visible') return;
  tryImmediateCloudSave();
}

function restartSingleTask(task: Task) {
  const progress = `${taskProgressCompleted(task)}/${taskTotalTarget(task)}`;
  const effect = task.roundModeEnabled
    ? `本轮进度 ${progress} 将归零，从第一大轮第 1 轮重新开始。`
    : `总进度将从 ${progress} 变为 0/${task.target * task.repeatCount}。`;
  const details = task.trackingMode === 'itemized' ? '所有篇目恢复为未完成，保留熟悉度。' : '';
  if (!window.confirm(`确定重新开始「${task.platform} · ${taskDisplayName(task)}」吗？\n\n${effect}${details}今日进度归零，重新计算今日目标。\n保留历史练习、学习时长和复习安排，其他题型不受影响。`)) return;
  if (!IS_LOCAL_DEV && cloudLoadedDate !== todayIso()) {
    void loadCloudProgress();
    alert('请等云端进度读取完成，再重新开始。');
    return;
  }
  if (!saveLocal(restartTaskProgress(data.value, new Date().toISOString(), task.id))) {
    alert('暂时无法重新开始，请检查同步状态后重试。');
    return;
  }
  clearReviewSubItemSelection(task.id);
}

function restartStudyPlan() {
  if (!data.value.tasks.length) return;
  const confirmed = window.confirm('确定将所有题型的当前进度归零并重新开始吗？轮刷将从第一大轮第 1 轮开始，之前的练习记录、学习时长、复习和备注都会保留。');
  if (!confirmed) return;
  saveLocal(restartTaskProgress(data.value));
  refreshTodayTargets();
}

function timerIdentity(type: TimeLogType, id: string) {
  return `${type}:${id}`;
}

function runningTimerIdentity(timer: RunningTimer | null) {
  if (!timer) return '';
  if (timer.type === 'mock') return timerIdentity(timer.type, timer.mockExamId || '');
  return timerIdentity(timer.type, timer.type === 'review' ? timer.reviewPlanId || '' : timer.taskId || '');
}

function persistRunningTimer() {
  try {
    if (runningTimer.value) localStorage.setItem(TIMER_KEY, JSON.stringify(runningTimer.value));
    else localStorage.removeItem(TIMER_KEY);
  } catch {
    timerSaveMessage.value = '浏览器无法暂存计时，请检查本机存储空间。';
  }
}

function currentTimerSeconds() {
  const timer = runningTimer.value;
  if (!timer) return 0;
  const liveSeconds = timer.paused ? 0 : Math.floor((nowMs.value - timer.startedAt) / 1000);
  return Math.max(0, timer.accumulatedSeconds + liveSeconds);
}

function timerSeconds(type: TimeLogType, id: string) {
  return runningTimerIdentity(runningTimer.value) === timerIdentity(type, id) ? runningTimerSeconds.value : 0;
}

function isTimerRunning(type: TimeLogType, id: string) {
  return runningTimerIdentity(runningTimer.value) === timerIdentity(type, id)
    && Boolean(runningTimer.value?.firstStartedAt)
    && !runningTimer.value?.paused;
}

function isTimerPaused(type: TimeLogType, id: string) {
  const timer = runningTimer.value;
  return Boolean(timer?.firstStartedAt && timer.paused && runningTimerIdentity(timer) === timerIdentity(type, id));
}

function timerEntryLabel(type: TimeLogType, id: string) {
  const timer = runningTimer.value;
  const idleLabel = type === 'mock' ? '模考计时' : '计时';
  if (!timer || runningTimerIdentity(timer) !== timerIdentity(type, id)) return idleLabel;
  if (type === 'mock' && timer.pendingEntry) return '模考待保存';
  if (!timer.firstStartedAt) return idleLabel;
  const seconds = timerSeconds(type, id);
  return `${timer.paused ? '已暂停' : '计时中'} ${formatDuration(seconds)}`;
}

function savedTimeSeconds(type: 'task' | 'review', id: string) {
  return todayTimeLogs.value
    .filter((log) => log.timeType === (type === 'review' ? 'review' : 'main') && (type === 'review' ? log.reviewPlanId === id : log.taskId === id))
    .reduce((sum, log) => sum + log.durationSeconds, 0);
}

function totalStudySecondsForTask(task: Task) {
  return studyTimeEntries.value
    .filter((log) => log.taskId === task.id || (!log.taskId && log.timeType === 'review' && reviewPlanForId(log.reviewPlanId || '')?.taskId === task.id))
    .reduce((sum, log) => sum + log.durationSeconds, 0);
}

function timerActionLabel() {
  if (!runningTimer.value) return '开始计时';
  if (!runningTimer.value.paused) return '暂停计时';
  return runningTimer.value.firstStartedAt ? '继续计时' : '开始计时';
}

function openTimer(type: TimeLogType, id: string, name: string, linkedTaskId = '') {
  const identity = timerIdentity(type, id);
  if (runningTimerIdentity(runningTimer.value) === identity) {
    nowMs.value = Date.now();
    showTimerModal.value = true;
    timerEditDirty.value = false;
    return;
  }
  if (runningTimer.value && (runningTimer.value.firstStartedAt || runningTimer.value.pendingEntry)) {
    showTimerModal.value = true;
    alert('请先保存或取消当前计时，再开始另一项计时。');
    return;
  }
  const timestamp = Date.now();
  nowMs.value = timestamp;
  timerSaveMessage.value = '';
  runningTimer.value = {
    entryId: crypto.randomUUID(),
    type,
    taskId: type === 'task' ? id : linkedTaskId,
    reviewPlanId: type === 'review' ? id : '',
    ...(type === 'mock' ? { mockExamId: id } : {}),
    name,
    date: todayIso(),
    startedAt: timestamp,
    accumulatedSeconds: 0,
    paused: true,
  };
  showTimerModal.value = true;
  clearTimerEditDraft();
  timerEditDirty.value = false;
  persistRunningTimer();
}

function toggleActiveTimer() {
  const timer = runningTimer.value;
  if (!timer || timer.pendingEntry) return;
  if (timer.type === 'mock' && !timer.firstStartedAt) {
    const date = todayIso();
    if (!IS_LOCAL_DEV && (!navigator.onLine || !hasCheckedCloudBaseline.value || cloudLoadedDate !== date
      || isCloudLoading.value || recoveryDraftAvailable.value)) {
      timerSaveMessage.value = '请先读取云端最新进度，再开始模考计时。';
      return;
    }
    if (timer.date !== date || !todayMockExams.value.some((exam) => exam.id === timer.mockExamId)) {
      timerSaveMessage.value = '请在模考安排当天开始计时。';
      return;
    }
    timerSaveMessage.value = '';
  }
  const timestamp = Date.now();
  nowMs.value = timestamp;
  const seconds = currentTimerSeconds();
  const nextPaused = !timer.paused;
  runningTimer.value = {
    ...timer,
    firstStartedAt: timer.firstStartedAt || (nextPaused ? timer.startedAt : timestamp),
    accumulatedSeconds: seconds,
    startedAt: timestamp,
    paused: nextPaused,
  };
  persistRunningTimer();
}

function resetTimer() {
  if (!runningTimer.value || runningTimer.value.pendingEntry) return;
  timerSaveMessage.value = '';
  const timestamp = Date.now();
  nowMs.value = timestamp;
  runningTimer.value = {
    ...runningTimer.value,
    firstStartedAt: undefined,
    accumulatedSeconds: 0,
    startedAt: timestamp,
    paused: true,
  };
  clearTimerEditDraft();
  timerEditDirty.value = false;
  persistRunningTimer();
}

function closeTimerModal() {
  showTimerModal.value = false;
  if (runningTimer.value && !runningTimer.value.firstStartedAt && !runningTimer.value.pendingEntry) {
    runningTimer.value = null;
  }
  clearTimerEditDraft();
  timerEditDirty.value = false;
  persistRunningTimer();
}

function discardRunningTimer() {
  if (!runningTimer.value || runningTimer.value.pendingEntry) return;
  if (currentTimerSeconds() > 0 && !window.confirm('确定取消本次计时吗？不会保存任何学习时长。')) return;
  cancelRunningTimer();
}

function cancelRunningTimer() {
  if (!runningTimer.value || runningTimer.value.pendingEntry) return;
  finishSavedTimer('本次计时已取消，未保存记录。');
}

function clearTimerEditDraft() {
  timerEditHours.value = '';
  timerEditMinutes.value = '';
  timerEditSeconds.value = '';
}

function taskQuestionProgress(task: Task) {
  if (task.roundModeEnabled) return taskProgressCompleted(task);
  return task.repeatCount > 1 ? taskRoundCompleted(task) : Math.min(task.completed, task.target);
}

function durationParts(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  return {
    hours: Math.floor(total / 3600),
    minutes: Math.floor((total % 3600) / 60),
    seconds: total % 60,
  };
}

function syncTimerEditDraft(seconds: number) {
  const parts = durationParts(seconds);
  timerEditHours.value = String(parts.hours);
  timerEditMinutes.value = String(parts.minutes);
  timerEditSeconds.value = String(parts.seconds);
}

function ensureTimerEditDraft() {
  if (timerEditDirty.value) return;
  syncTimerEditDraft(currentTimerSeconds());
}

function updateTimerEditPart(part: 'hours' | 'minutes' | 'seconds', value: string) {
  ensureTimerEditDraft();
  if (part === 'hours') timerEditHours.value = value;
  if (part === 'minutes') timerEditMinutes.value = value;
  if (part === 'seconds') timerEditSeconds.value = value;
  timerEditDirty.value = true;
}

function timerEditPartValue(part: 'hours' | 'minutes' | 'seconds') {
  if (timerEditDirty.value) {
    if (part === 'hours') return timerEditHours.value;
    if (part === 'minutes') return timerEditMinutes.value;
    return timerEditSeconds.value;
  }
  const parts = durationParts(currentTimerSeconds());
  return String(parts[part]);
}

function timerEditDurationSeconds() {
  if (!timerEditDirty.value) return currentTimerSeconds();
  const hours = Number(timerEditHours.value || 0);
  const minutes = Number(timerEditMinutes.value || 0);
  const seconds = Number(timerEditSeconds.value || 0);
  if (
    !Number.isFinite(hours)
    || !Number.isFinite(minutes)
    || !Number.isFinite(seconds)
    || hours < 0
    || minutes < 0
    || seconds < 0
    || minutes >= 60
    || seconds >= 60
  ) {
    return null;
  }
  return Math.floor(hours * 3600 + minutes * 60 + seconds);
}

function finishSavedTimer(message: string, entry?: StudyTimeEntry) {
  lastTimerName.value = entry?.taskName || runningTimer.value?.name || '';
  lastTimerSeconds.value = entry?.durationSeconds || 0;
  timerSaveMessage.value = message;
  runningTimer.value = null;
  showTimerModal.value = false;
  clearTimerEditDraft();
  timerEditDirty.value = false;
  persistRunningTimer();
}

async function saveRunningTimer() {
  const timer = runningTimer.value;
  if (!timer) return;
  if (timer.type === 'mock' && !timer.firstStartedAt && !timer.pendingEntry) {
    timerSaveMessage.value = '请先开始模考计时。';
    return;
  }
  const saveTimestamp = Date.now();
  nowMs.value = saveTimestamp;
  const durationSeconds = timer.pendingEntry?.durationSeconds ?? timerEditDurationSeconds();
  if (durationSeconds === null) {
    timerSaveMessage.value = '请输入有效时长，分钟和秒需小于 60。';
    return;
  }
  const endAt = new Date(saveTimestamp).toISOString();
  const startAt = timer.firstStartedAt
    ? new Date(timer.firstStartedAt).toISOString()
    : inferStartAt(endAt, durationSeconds);
  if (durationSeconds <= 0) {
    finishSavedTimer('本次用时为 0，未新增记录。');
    return;
  }
  const date = timer.date || todayIso();
  const linkedTaskId = timer.taskId || (timer.type === 'review' ? reviewPlanForId(timer.reviewPlanId || '')?.taskId || '' : '');
  const linkedTask = data.value.tasks.find((task) => task.id === linkedTaskId);
  const timeType = timer.type === 'task' ? 'main' : timer.type;
  const entry: StudyTimeEntry = timer.pendingEntry || {
    id: timer.entryId || crypto.randomUUID(),
    date,
    taskId: linkedTaskId,
    reviewPlanId: timer.reviewPlanId || '',
    ...(timer.mockExamId ? { mockExamId: timer.mockExamId } : {}),
    taskName: timer.name,
    examType: timeType === 'mock' ? '模考' : linkedTask ? taskInitials(linkedTask.name) : examTypeFromName(timer.name),
    durationSeconds,
    timeType,
    source: 'timer',
    note: `${studyTimeTypeLabels[timeType]}计时`,
    startAt,
    endAt,
    createdAt: endAt,
  };
  // Freeze the ended session and its ID before making a request. A lost reply can
  // then be retried after a refresh without recording the same practice twice.
  runningTimer.value = { ...timer, accumulatedSeconds: entry.durationSeconds, startedAt: saveTimestamp, paused: true, pendingEntry: entry };
  persistRunningTimer();
  if (IS_LOCAL_DEV) {
    const studyTimeEntries = [...studyTimeEntriesFromData(data.value), entry];
    if (saveLocal({ ...data.value, studyTimeEntries, timeLogs: entriesToTimeLogs(studyTimeEntries) })) {
      finishSavedTimer('已保存在本机预览中。', entry);
    }
    return;
  }
  if (enqueue({ kind: 'timer', entry, scope: timerScope(data.value, entry) }, entry.id)) {
    finishSavedTimer('计时已暂存，将在后台同步。', entry);
  } else {
    timerSaveMessage.value = '未能提交，本次计时已保留，请核对任务和同步状态。';
  }
}

function persistRunningPomodoro() {
  if (runningPomodoro.value) localStorage.setItem(POMODORO_KEY, JSON.stringify(runningPomodoro.value));
  else localStorage.removeItem(POMODORO_KEY);
}

function pomodoroPlannedSeconds() {
  const pomodoro = runningPomodoro.value;
  if (!pomodoro) return 1500;
  return pomodoro.stage === 'break' ? pomodoroBreakSeconds(pomodoro.durationSeconds) : pomodoro.durationSeconds;
}

function rawPomodoroElapsedSeconds(pomodoro: RunningPomodoro) {
  const liveSeconds = pomodoro.paused ? 0 : Math.floor((nowMs.value - pomodoro.startedAt) / 1000);
  return Math.max(0, pomodoro.accumulatedSeconds + liveSeconds);
}

function currentPomodoroSeconds() {
  const pomodoro = runningPomodoro.value;
  if (!pomodoro) return 0;
  return Math.min(pomodoroPlannedSeconds(), rawPomodoroElapsedSeconds(pomodoro));
}

function pomodoroDurationLabel(durationSeconds: number) {
  return durationSeconds < 60 ? `${durationSeconds} 秒` : `${Math.round(durationSeconds / 60)} 分钟`;
}

function formatPomodoroClock(seconds: number) {
  const parts = durationParts(seconds);
  if (parts.hours > 0) {
    return `${String(parts.hours).padStart(2, '0')}:${String(parts.minutes).padStart(2, '0')}:${String(parts.seconds).padStart(2, '0')}`;
  }
  return `${String(parts.minutes).padStart(2, '0')}:${String(parts.seconds).padStart(2, '0')}`;
}

function pomodoroDefaultMinutesForTask(task?: Pick<Task, 'name'>) {
  return task ? pomodoroMinutesForExamType(data.value.settings, task.name) : DEFAULT_POMODORO_MINUTES;
}

function isPomodoroActiveForTask(taskId: string) {
  return Boolean(runningPomodoro.value?.firstStartedAt && runningPomodoro.value.timeType !== 'review' && runningPomodoro.value.taskId === taskId);
}

function isReviewPomodoroActive() {
  return Boolean(runningPomodoro.value?.firstStartedAt && runningPomodoro.value.timeType === 'review');
}

function isReviewPomodoroRunning() {
  return Boolean(isReviewPomodoroActive() && !runningPomodoro.value?.paused && runningPomodoro.value?.stage === 'focus' && !isPomodoroComplete());
}

function isReviewPomodoroBreak() {
  return Boolean(isReviewPomodoroActive() && runningPomodoro.value?.stage === 'break');
}

function isReviewPomodoroPaused() {
  return Boolean(isReviewPomodoroActive() && runningPomodoro.value?.paused && !isPomodoroComplete());
}

function reviewPomodoroBadgeLabel() {
  const pomodoro = runningPomodoro.value;
  if (!pomodoro?.firstStartedAt || pomodoro.timeType !== 'review') return '';
  const remaining = formatPomodoroClock(pomodoroRemainingSeconds.value);
  if (pomodoro.stage === 'break') {
    if (isPomodoroComplete()) return '休完';
    return `休 ${remaining}`;
  }
  if (isPomodoroComplete()) return '完成';
  return remaining;
}

function reviewPomodoroTooltip() {
  if (isReviewPomodoroActive()) return `复习番茄钟进行中（${runningPomodoro.value?.name || ''}），点击查看`;
  return '开启复习番茄钟（支持待复习项或自由复盘生词）';
}

function isPomodoroRunningForTask(taskId: string) {
  return Boolean(isPomodoroActiveForTask(taskId) && !runningPomodoro.value?.paused && runningPomodoro.value?.stage === 'focus' && !isPomodoroComplete());
}

function isPomodoroBreakForTask(taskId: string) {
  return Boolean(isPomodoroActiveForTask(taskId) && runningPomodoro.value?.stage === 'break');
}

function isPomodoroPausedForTask(taskId: string) {
  return Boolean(isPomodoroActiveForTask(taskId) && runningPomodoro.value?.paused && !isPomodoroComplete());
}

function pomodoroCardBadgeLabel(taskId: string) {
  const pomodoro = runningPomodoro.value;
  if (!pomodoro?.firstStartedAt || pomodoro.taskId !== taskId) return '';
  const remaining = formatPomodoroClock(pomodoroRemainingSeconds.value);
  if (pomodoro.stage === 'break') {
    if (isPomodoroComplete()) return '休完';
    return `休 ${remaining}`;
  }
  if (isPomodoroComplete()) return '完成';
  return remaining;
}

function pomodoroCardTooltip(task: Pick<Task, 'id' | 'name'>) {
  if (isPomodoroActiveForTask(task.id)) {
    return `${pomodoroExamTypeKey(task.name)} 番茄钟进行中，点击查看`;
  }
  return `开启 ${pomodoroExamTypeKey(task.name)} 番茄钟（默认 ${pomodoroDefaultMinutesForTask(task)} 分钟）`;
}

function preparePomodoroCompletionAlert() {
  if ('Notification' in window && Notification.permission === 'default') {
    void Notification.requestPermission().catch(() => undefined);
  }
  try {
    pomodoroAudioContext ||= new AudioContext();
    if (pomodoroAudioContext.state === 'suspended') void pomodoroAudioContext.resume();
  } catch {
    pomodoroAudioContext = null;
  }
}

function playPomodoroCompletionSound() {
  try {
    pomodoroAudioContext ||= new AudioContext();
    const audioContext = pomodoroAudioContext;
    void audioContext.resume().then(() => {
      const firstBeepAt = audioContext.currentTime + .04;
      [0, .72, 1.44].forEach((delay) => {
        const startsAt = firstBeepAt + delay;
        [1046.5, 2093].forEach((frequency, index) => {
          const oscillator = audioContext.createOscillator();
          const gain = audioContext.createGain();
          oscillator.type = index === 0 ? 'triangle' : 'sine';
          oscillator.frequency.setValueAtTime(frequency, startsAt);
          gain.gain.setValueAtTime(.0001, startsAt);
          gain.gain.exponentialRampToValueAtTime(index === 0 ? .2 : .045, startsAt + .012);
          gain.gain.exponentialRampToValueAtTime(.0001, startsAt + .48);
          oscillator.connect(gain);
          gain.connect(audioContext.destination);
          oscillator.start(startsAt);
          oscillator.stop(startsAt + .5);
        });
      });
    }).catch(() => undefined);
  } catch {
    // The system notification still works when browser audio is unavailable.
  }
}

function playPomodoroBreakCompletionSound() {
  try {
    pomodoroAudioContext ||= new AudioContext();
    const audioContext = pomodoroAudioContext;
    void audioContext.resume().then(() => {
      const firstChimeAt = audioContext.currentTime + .04;
      [
        { delay: 0, frequency: 987.8 },
        { delay: .32, frequency: 659.3 },
        { delay: 1, frequency: 987.8 },
        { delay: 1.32, frequency: 659.3 },
      ].forEach(({ delay, frequency }) => {
        const startsAt = firstChimeAt + delay;
        const oscillator = audioContext.createOscillator();
        const gain = audioContext.createGain();
        oscillator.type = 'sine';
        oscillator.frequency.setValueAtTime(frequency, startsAt);
        gain.gain.setValueAtTime(.0001, startsAt);
        gain.gain.exponentialRampToValueAtTime(.18, startsAt + .012);
        gain.gain.exponentialRampToValueAtTime(.0001, startsAt + .42);
        oscillator.connect(gain);
        gain.connect(audioContext.destination);
        oscillator.start(startsAt);
        oscillator.stop(startsAt + .44);
      });
    }).catch(() => undefined);
  } catch {
    // The system notification still works when browser audio is unavailable.
  }
}

function stopPomodoroTitleFlash() {
  if (pomodoroTitleFlashTimer) window.clearInterval(pomodoroTitleFlashTimer);
  pomodoroTitleFlashTimer = undefined;
  if (pomodoroOriginalTitle) document.title = pomodoroOriginalTitle;
  pomodoroOriginalTitle = '';
}

function startPomodoroTitleFlash(alertTitle = '🍅 番茄钟结束') {
  stopPomodoroTitleFlash();
  pomodoroOriginalTitle = document.title;
  let showCompleteTitle = true;
  const updateTitle = () => {
    document.title = showCompleteTitle ? alertTitle : pomodoroOriginalTitle;
    showCompleteTitle = !showCompleteTitle;
  };
  updateTitle();
  pomodoroTitleFlashTimer = window.setInterval(updateTitle, 600);
}

function alertPomodoroComplete(pomodoro: RunningPomodoro) {
  playPomodoroCompletionSound();
  startPomodoroTitleFlash();
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    new Notification('🍅 番茄钟结束', {
      body: `${pomodoro.name} · ${pomodoroDurationLabel(pomodoro.durationSeconds)}专注已完成，${pomodoroBreakDurationLabel(pomodoro.durationSeconds)}休息已自动开始。`,
      tag: 'pomodoro-complete',
      silent: true,
    });
  } catch {
    // Some browsers expose Notification but do not allow constructing one here.
  }
}

function alertPomodoroBreakComplete(pomodoro: RunningPomodoro) {
  playPomodoroBreakCompletionSound();
  startPomodoroTitleFlash('☕ 休息结束');
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    new Notification('☕ 休息结束', {
      body: `${pomodoroBreakDurationLabel(pomodoro.durationSeconds)}休息已结束，准备好后手动开始下一轮番茄钟。`,
      tag: 'pomodoro-break-complete',
      silent: true,
    });
  } catch {
    // Some browsers expose Notification but do not allow constructing one here.
  }
}

function finishPomodoroIfNeeded() {
  const pomodoro = runningPomodoro.value;
  if (!pomodoro || pomodoro.paused) return;
  const breakSeconds = pomodoroBreakSeconds(pomodoro.durationSeconds);
  const plannedSeconds = pomodoro.stage === 'break' ? breakSeconds : pomodoro.durationSeconds;
  const elapsedSeconds = rawPomodoroElapsedSeconds(pomodoro);
  if (elapsedSeconds < plannedSeconds) return;
  const timestamp = Date.now();
  nowMs.value = timestamp;
  if (pomodoro.stage === 'focus') {
    const breakElapsedSeconds = Math.max(0, elapsedSeconds - pomodoro.durationSeconds);
    const breakComplete = breakElapsedSeconds >= breakSeconds;
    runningPomodoro.value = {
      ...pomodoro,
      stage: 'break',
      focusCompletedAt: timestamp - breakElapsedSeconds * 1000,
      focusSaved: false,
      accumulatedSeconds: Math.min(breakSeconds, breakElapsedSeconds),
      startedAt: timestamp,
      paused: breakComplete,
    };
    persistRunningPomodoro();
    if (breakComplete) alertPomodoroBreakComplete(pomodoro);
    else alertPomodoroComplete(pomodoro);
    return;
  }
  runningPomodoro.value = {
    ...pomodoro,
    accumulatedSeconds: breakSeconds,
    startedAt: timestamp,
    paused: true,
  };
  persistRunningPomodoro();
  alertPomodoroBreakComplete(pomodoro);
}

function isPomodoroComplete() {
  const pomodoro = runningPomodoro.value;
  return Boolean(pomodoro && currentPomodoroSeconds() >= pomodoroPlannedSeconds());
}

function pomodoroActionLabel() {
  const pomodoro = runningPomodoro.value;
  if (!pomodoro) return '开始专注';
  if (pomodoro.stage === 'break') {
    if (isPomodoroComplete()) return '休息已结束';
    return pomodoro.paused ? '继续休息' : '暂停休息';
  }
  if (isPomodoroComplete()) return '本轮已完成';
  if (!pomodoro.paused) return '暂停番茄钟';
  return currentPomodoroSeconds() > 0 ? '继续专注' : '开始专注';
}

function pomodoroStatusMessage() {
  const pomodoro = runningPomodoro.value;
  if (!pomodoro) return '';
  if (pomodoro.stage === 'break') {
    if (isPomodoroComplete()) return '休息已结束，可直接继续下一轮或填写进度后保存。';
    if (pomodoro.paused) return '休息已暂停，可以随时继续。';
    return `休息一下，${pomodoroBreakDurationLabel(pomodoro.durationSeconds)}后提醒你。`;
  }
  if (isPomodoroComplete()) return '本轮专注已完成，可以填写进度后保存。';
  if (pomodoro.firstStartedAt && pomodoro.paused) return '番茄钟已暂停，可以随时继续。';
  const mins = Math.round(pomodoro.durationSeconds / 60);
  const breakLabel = pomodoroBreakDurationLabel(pomodoro.durationSeconds);
  const examCode = pomodoroSelectedExamType.value;
  if (pomodoro.durationSeconds === 5) return '测试模式：5 秒专注后休息 5 秒。';
  return pomodoroMatchesExamDefault.value && examCode
    ? `已载入 ${examCode} 预设时长（${mins} 分钟）· 结束后休息 ${breakLabel}`
    : `本次专注 ${mins} 分钟 · 结束后自动休息 ${breakLabel}`;
}

function initIdlePomodoroForTask(task: Task) {
  const timestamp = Date.now();
  const durationMinutes = pomodoroDefaultMinutesForTask(task);
  nowMs.value = timestamp;
  pomodoroSaveMessage.value = '';
  reviewPomodoroSwitcherOpen.value = false;
  pomodoroCustomMinutesInput.value = String(durationMinutes);
  runningPomodoro.value = {
    entryId: crypto.randomUUID(),
    timeType: 'main',
    taskId: task.id,
    name: taskDisplayName(task),
    date: todayIso(),
    stage: 'focus',
    durationSeconds: durationMinutes * 60,
    roundCount: 1,
    focusSaved: false,
    startedAt: timestamp,
    accumulatedSeconds: 0,
    paused: true,
  };
  clearPomodoroProgressDraft();
  persistRunningPomodoro();
}

function initIdlePomodoroForReviewPlan(plan: ReviewPlan) {
  const timestamp = Date.now();
  const displayName = reviewPlanTaskName(plan);
  const durationMinutes = reviewPomodoroMinutes.value;
  nowMs.value = timestamp;
  pomodoroSaveMessage.value = '';
  reviewPomodoroSwitcherOpen.value = false;
  pomodoroCustomMinutesInput.value = String(durationMinutes);
  runningPomodoro.value = {
    entryId: crypto.randomUUID(),
    timeType: 'review',
    taskId: plan.taskId,
    reviewPlanId: plan.id,
    name: displayName,
    date: todayIso(),
    stage: 'focus',
    durationSeconds: durationMinutes * 60,
    roundCount: 1,
    focusSaved: false,
    startedAt: timestamp,
    accumulatedSeconds: 0,
    paused: true,
  };
  clearPomodoroProgressDraft();
  persistRunningPomodoro();
}

function initIdleFreeReviewPomodoro() {
  const timestamp = Date.now();
  const durationMinutes = reviewPomodoroMinutes.value;
  nowMs.value = timestamp;
  pomodoroSaveMessage.value = '';
  reviewPomodoroSwitcherOpen.value = false;
  pomodoroCustomMinutesInput.value = String(durationMinutes);
  runningPomodoro.value = {
    entryId: crypto.randomUUID(),
    timeType: 'review',
    taskId: '',
    name: FREE_REVIEW_POMODORO_NAME,
    date: todayIso(),
    stage: 'focus',
    durationSeconds: durationMinutes * 60,
    roundCount: 1,
    focusSaved: false,
    startedAt: timestamp,
    accumulatedSeconds: 0,
    paused: true,
  };
  clearPomodoroProgressDraft();
  persistRunningPomodoro();
}

function openReviewPomodoro() {
  stopPomodoroTitleFlash();
  pomodoroSaveMessage.value = '';
  reviewPomodoroSwitcherOpen.value = false;
  const current = runningPomodoro.value;
  if (current?.firstStartedAt) {
    nowMs.value = Date.now();
    pomodoroCustomMinutesInput.value = String(current.durationSeconds === 5 ? DEFAULT_POMODORO_MINUTES : Math.round(current.durationSeconds / 60));
    showPomodoroModal.value = true;
    if (current.timeType !== 'review') {
      alert(`请先保存或取消当前「${current.name}」番茄钟，再开启复习番茄钟。`);
    }
    return;
  }
  const targetPlan = pomodoroReviewPlans.value[0];
  if (targetPlan) initIdlePomodoroForReviewPlan(targetPlan);
  else initIdleFreeReviewPomodoro();
  showPomodoroModal.value = true;
}

function changeReviewPomodoroPlan(planId: string) {
  const pomodoro = runningPomodoro.value;
  if (!pomodoro || pomodoro.firstStartedAt) return;
  if (planId === '__free__') {
    initIdleFreeReviewPomodoro();
    return;
  }
  const plan = pomodoroReviewPlans.value.find((item) => item.id === planId);
  if (!plan) return;
  initIdlePomodoroForReviewPlan(plan);
}

function openPomodoro(targetTask?: Task) {
  stopPomodoroTitleFlash();
  pomodoroSaveMessage.value = '';
  reviewPomodoroSwitcherOpen.value = false;
  const current = runningPomodoro.value;
  if (targetTask) {
    if (current?.firstStartedAt && (current.timeType === 'review' || current.taskId !== targetTask.id)) {
      nowMs.value = Date.now();
      showPomodoroModal.value = true;
      alert(`请先保存或取消当前「${current.name}」番茄钟，再切换其他题型。`);
      return;
    }
    if (current && current.timeType !== 'review' && current.taskId === targetTask.id) {
      nowMs.value = Date.now();
      pomodoroCustomMinutesInput.value = String(current.durationSeconds === 5 ? DEFAULT_POMODORO_MINUTES : Math.round(current.durationSeconds / 60));
      showPomodoroModal.value = true;
      return;
    }
    initIdlePomodoroForTask(targetTask);
    showPomodoroModal.value = true;
    return;
  }
  if (current) {
    nowMs.value = Date.now();
    pomodoroCustomMinutesInput.value = String(current.durationSeconds === 5 ? DEFAULT_POMODORO_MINUTES : Math.round(current.durationSeconds / 60));
    showPomodoroModal.value = true;
    return;
  }
  const task = pomodoroChipTasks.value[0] || todayPomodoroTasks.value[0];
  if (!task) {
    alert('今天还没有可选择的任务，请先在计划设置中添加任务。');
    return;
  }
  initIdlePomodoroForTask(task);
  showPomodoroModal.value = true;
}

function setPomodoroDuration(durationSeconds: number) {
  const pomodoro = runningPomodoro.value;
  if (!pomodoro || pomodoro.firstStartedAt || !isValidPomodoroDurationSeconds(durationSeconds)) return;
  pomodoroSaveMessage.value = '';
  runningPomodoro.value = { ...pomodoro, durationSeconds };
  if (durationSeconds >= 60) {
    const minutes = Math.round(durationSeconds / 60);
    pomodoroCustomMinutesInput.value = String(minutes);
    if (pomodoro.timeType === 'review') reviewPomodoroMinutes.value = minutes;
  }
  persistRunningPomodoro();
}

function handlePomodoroCustomMinutesInput(raw: string) {
  pomodoroCustomMinutesInput.value = raw;
  const minutes = Number(raw);
  if (Number.isInteger(minutes) && minutes >= MIN_POMODORO_MINUTES && minutes <= MAX_POMODORO_MINUTES) {
    setPomodoroDuration(minutes * 60);
  }
}

function saveCurrentPomodoroAsExamDefault() {
  const pomodoro = runningPomodoro.value;
  const key = pomodoroSelectedExamType.value;
  if (!pomodoro || !key || pomodoro.durationSeconds < MIN_POMODORO_MINUTES * 60) return;
  const minutes = Math.round(pomodoro.durationSeconds / 60);
  if (minutes < MIN_POMODORO_MINUTES || minutes > MAX_POMODORO_MINUTES) return;
  const nextDurations = { ...(data.value.settings.pomodoroDurations || {}) };
  if (minutes === DEFAULT_POMODORO_MINUTES) delete nextDurations[key];
  else nextDurations[key] = minutes;
  const nextSettings: StudyData['settings'] = {
    startDate: data.value.settings.startDate,
    deadline: data.value.settings.deadline,
    ...(data.value.settings.dayTypeOverrides ? { dayTypeOverrides: data.value.settings.dayTypeOverrides } : {}),
    ...(Object.keys(nextDurations).length ? { pomodoroDurations: nextDurations } : {}),
    ...(data.value.settings.pomodoroEstimates ? { pomodoroEstimates: data.value.settings.pomodoroEstimates } : {}),
  };
  saveLocal({ ...data.value, settings: nextSettings });
}

function openStopwatchFloating() {
  floatingMode.value = 'stopwatch';
  void floatingTimer.value?.open('stopwatch');
}

async function openPomodoroFloating() {
  if (!runningPomodoro.value) return false;
  floatingMode.value = 'pomodoro';
  await floatingTimer.value?.open('pomodoro');
  return Boolean(floatingTimer.value?.isOpen);
}

function handleFloatingTick() {
  nowMs.value = Date.now();
  finishPomodoroIfNeeded();
}

function handleFloatingToggle() {
  if (floatingMode.value === 'pomodoro') togglePomodoro();
  else toggleActiveTimer();
}

function handleFloatingSave() {
  if (floatingMode.value === 'pomodoro') savePomodoro({ fromFloating: true });
  else saveRunningTimer();
}

function handleFloatingCancel() {
  if (floatingMode.value === 'pomodoro') cancelPomodoro(true);
  else cancelRunningTimer();
}

function openPomodoroMainFromFloating() {
  stopPomodoroTitleFlash();
  if (runningPomodoro.value) {
    nowMs.value = Date.now();
    showPomodoroModal.value = true;
  }
}

function togglePomodoro() {
  const pomodoro = runningPomodoro.value;
  if (!pomodoro || isPomodoroComplete()) return;
  const seconds = currentPomodoroSeconds();
  const timestamp = Date.now();
  const nextPaused = !pomodoro.paused;
  const startingFocusFromModal = !nextPaused && pomodoro.stage === 'focus' && showPomodoroModal.value;
  if (!nextPaused) preparePomodoroCompletionAlert();
  pomodoroSaveMessage.value = '';
  nowMs.value = timestamp;
  runningPomodoro.value = {
    ...pomodoro,
    firstStartedAt: pomodoro.firstStartedAt || (nextPaused ? pomodoro.startedAt : timestamp),
    accumulatedSeconds: seconds,
    startedAt: timestamp,
    paused: nextPaused,
  };
  persistRunningPomodoro();
  if (startingFocusFromModal && pomodoroAutoPip.value && floatingTimer.value?.supported) {
    void openPomodoroFloating().then((opened) => {
      if (opened) showPomodoroModal.value = false;
    });
  }
}

function resetPomodoro() {
  const pomodoro = runningPomodoro.value;
  if (!pomodoro) return;
  stopPomodoroTitleFlash();
  pomodoroSaveMessage.value = '';
  const timestamp = Date.now();
  nowMs.value = timestamp;
  runningPomodoro.value = {
    ...pomodoro,
    entryId: crypto.randomUUID(),
    stage: 'focus',
    roundCount: 1,
    focusCompletedAt: undefined,
    focusSaved: false,
    firstStartedAt: undefined,
    accumulatedSeconds: 0,
    startedAt: timestamp,
    paused: true,
  };
  clearPomodoroProgressDraft();
  persistRunningPomodoro();
}

function closePomodoroModal() {
  showPomodoroModal.value = false;
  if (runningPomodoro.value && !runningPomodoro.value.firstStartedAt) {
    runningPomodoro.value = null;
    clearPomodoroProgressDraft();
  }
  persistRunningPomodoro();
}

function cancelPomodoro(skipConfirm = false) {
  if (!runningPomodoro.value) return;
  const pomodoro = runningPomodoro.value;
  const confirmMessage = pomodoro.focusSaved
    ? '确定结束当前休息吗？已保存的专注记录不会受影响。'
    : '确定取消本次番茄钟吗？不会保存专注时长和进度。';
  if (!skipConfirm && pomodoro.firstStartedAt && !window.confirm(confirmMessage)) return;
  stopPomodoroTitleFlash();
  lastPomodoroName.value = pomodoro.name;
  lastPomodoroSeconds.value = pomodoro.focusSaved ? pomodoro.durationSeconds : 0;
  lastPomodoroSaved.value = pomodoro.focusSaved;
  lastPomodoroSubtitle.value = pomodoro.focusSaved
    ? `已保存本次专注（${pomodoroDurationLabel(pomodoro.durationSeconds)}预设）`
    : '本次番茄钟已取消，未保存记录';
  lastPomodoroTarget.value = {
    timeType: pomodoro.timeType === 'review' ? 'review' : 'main',
    taskId: pomodoro.taskId,
    reviewPlanId: pomodoro.reviewPlanId,
    name: pomodoro.name,
    durationSeconds: pomodoro.durationSeconds,
  };
  pomodoroSaveMessage.value = '';
  runningPomodoro.value = null;
  showPomodoroModal.value = false;
  reviewPomodoroSwitcherOpen.value = false;
  clearPomodoroProgressDraft();
  persistRunningPomodoro();
}

function finishPomodoroBreak() {
  const pomodoro = runningPomodoro.value;
  if (!pomodoro) return;
  if (!pomodoro.focusSaved) {
    savePomodoro({ fromFloating: true, finishAfterSave: true });
    return;
  }
  stopPomodoroTitleFlash();
  lastPomodoroName.value = pomodoro.name;
  lastPomodoroSeconds.value = pomodoro.durationSeconds;
  lastPomodoroSaved.value = true;
  lastPomodoroSubtitle.value = `已保存本次专注（${pomodoroDurationLabel(pomodoro.durationSeconds)}预设）`;
  lastPomodoroTarget.value = {
    timeType: pomodoro.timeType === 'review' ? 'review' : 'main',
    taskId: pomodoro.taskId,
    reviewPlanId: pomodoro.reviewPlanId,
    name: pomodoro.name,
    durationSeconds: pomodoro.durationSeconds,
  };
  pomodoroSaveMessage.value = '';
  runningPomodoro.value = null;
  showPomodoroModal.value = false;
  reviewPomodoroSwitcherOpen.value = false;
  clearPomodoroProgressDraft();
  persistRunningPomodoro();
}

function restartLastPomodoroFromFloating() {
  const target = lastPomodoroTarget.value;
  if (!target) return;
  if (target.timeType === 'review') {
    if (target.reviewPlanId && !reviewPlanForId(target.reviewPlanId)) {
      pomodoroSaveMessage.value = '该复习计划已不存在，请回主窗重新选择。';
      return;
    }
  } else {
    const task = data.value.tasks.find((item) => item.id === target.taskId && item.planStatus === 'active');
    if (!task) {
      pomodoroSaveMessage.value = '该任务已不在计划中，请回主窗重新选择。';
      return;
    }
  }
  const timestamp = Date.now();
  stopPomodoroTitleFlash();
  preparePomodoroCompletionAlert();
  pomodoroSaveMessage.value = '';
  nowMs.value = timestamp;
  runningPomodoro.value = {
    entryId: crypto.randomUUID(),
    timeType: target.timeType,
    taskId: target.taskId,
    ...(target.reviewPlanId ? { reviewPlanId: target.reviewPlanId } : {}),
    name: target.name,
    date: todayIso(),
    stage: 'focus',
    durationSeconds: target.durationSeconds,
    roundCount: 1,
    focusSaved: false,
    firstStartedAt: timestamp,
    startedAt: timestamp,
    accumulatedSeconds: 0,
    paused: false,
  };
  clearPomodoroProgressDraft();
  persistRunningPomodoro();
}

function clearPomodoroProgressDraft() {
  pomodoroProgressInput.value = '';
  pomodoroProgressError.value = '';
}

function updatePomodoroProgressInput(value: string) {
  pomodoroProgressInput.value = value;
  pomodoroProgressError.value = '';
}

function commitPomodoroFocusRecord(pomodoro: RunningPomodoro, options: { progressDelta?: number; saveTimestamp: number }) {
  const isReview = pomodoro.timeType === 'review';
  const task = data.value.tasks.find((item) => item.id === pomodoro.taskId);
  const progressDelta = isReview ? 0 : (options.progressDelta ?? 0);
  const durationSeconds = pomodoro.stage === 'break' ? pomodoro.durationSeconds : currentPomodoroSeconds();
  const saveFocusTime = durationSeconds > 0 && !pomodoro.focusSaved;
  if (!saveFocusTime && progressDelta <= 0) return { ok: true, savedSeconds: 0 };
  const endAt = new Date(pomodoro.focusCompletedAt || options.saveTimestamp).toISOString();
  const startAt = pomodoro.firstStartedAt
    ? new Date(pomodoro.firstStartedAt).toISOString()
    : inferStartAt(endAt, durationSeconds);
  const progressDate = todayIso();
  const nextTasks = progressDelta > 0 && task
    ? data.value.tasks.map((item) => item.id === task.id ? taskWithProgressDelta(item, progressDelta) : item)
    : data.value.tasks;
  const nextDailyLogs = progressDelta > 0 && task
    ? { ...data.value.dailyLogs, [progressDate]: [...(data.value.dailyLogs[progressDate] || []), { taskId: task.id, count: progressDelta, ...roundLogMetadata(task) }] }
    : data.value.dailyLogs;
  const entryTimeType: StudyTimeType = isReview ? 'review' : 'main';
  const reviewPlan = isReview && pomodoro.reviewPlanId ? reviewPlanForId(pomodoro.reviewPlanId) : undefined;
  const resolvedExamType = task
    ? taskInitials(task.name)
    : (reviewPlan?.examType || (isReview && !pomodoro.reviewPlanId ? '复习' : examTypeFromName(pomodoro.name)));
  const studyTimeEntries = saveFocusTime
    ? [...studyTimeEntriesFromData(data.value), {
      id: pomodoro.entryId || crypto.randomUUID(),
      date: pomodoro.date || todayIso(),
      taskId: pomodoro.taskId,
      reviewPlanId: isReview ? (pomodoro.reviewPlanId || '') : '',
      taskName: pomodoro.name,
      examType: resolvedExamType,
      durationSeconds,
      timeType: entryTimeType,
      source: 'timer' as const,
      note: `${isReview ? '复习番茄钟' : '番茄钟'} · ${pomodoroDurationLabel(pomodoro.durationSeconds)}`,
      startAt,
      endAt,
      createdAt: endAt,
    }]
    : studyTimeEntriesFromData(data.value);
  const ok = saveLocal({
    ...data.value,
    tasks: nextTasks,
    dailyLogs: nextDailyLogs,
    studyTimeEntries,
    timeLogs: entriesToTimeLogs(studyTimeEntries),
  }, {
    op: saveFocusTime ? {
      kind: 'timer', entry: studyTimeEntries[studyTimeEntries.length - 1],
      scope: timerScope(data.value, studyTimeEntries[studyTimeEntries.length - 1]),
      step: progressDelta && task ? manualStep(task, progressDate, progressDelta) : undefined,
    } : undefined,
    step: !saveFocusTime && progressDelta && task ? manualStep(task, progressDate, progressDelta) : undefined,
  });
  return { ok, savedSeconds: saveFocusTime ? durationSeconds : 0 };
}

function savePomodoro(options: { fromFloating?: boolean; finishAfterSave?: boolean } = {}) {
  const pomodoro = runningPomodoro.value;
  if (!pomodoro) return;
  const isReview = pomodoro.timeType === 'review';
  const task = data.value.tasks.find((item) => item.id === pomodoro.taskId);
  let progressDelta = 0;
  if (!isReview && !options.fromFloating && task?.trackingMode === 'count_only' && pomodoroProgressInput.value.trim()) {
    const endpoint = Number(pomodoroProgressInput.value);
    const currentQuestion = taskQuestionProgress(task);
    if (!Number.isInteger(endpoint) || endpoint < currentQuestion || endpoint > taskSummaryTarget(task)) {
      pomodoroProgressError.value = `请输入 ${currentQuestion} 到 ${taskSummaryTarget(task)} 之间的整数；如需回退请使用“修正进度”。`;
      return;
    }
    progressDelta = endpoint - currentQuestion;
  }

  const saveTimestamp = Date.now();
  stopPomodoroTitleFlash();
  pomodoroSaveMessage.value = '';
  nowMs.value = saveTimestamp;
  const keepBreakRunning = !options.finishAfterSave && pomodoro.stage === 'break' && !isPomodoroComplete();
  const result = commitPomodoroFocusRecord(pomodoro, { progressDelta, saveTimestamp });
  if (!result.ok) {
    pomodoroSaveMessage.value = '暂未能提交保存，本次专注记录已保留，请核对同步状态。';
    return;
  }
  const totalSavedSeconds = result.savedSeconds || (pomodoro.focusSaved ? pomodoro.durationSeconds : 0);
  lastPomodoroName.value = pomodoro.name;
  lastPomodoroSeconds.value = totalSavedSeconds;
  lastPomodoroSaved.value = totalSavedSeconds > 0;
  lastPomodoroSubtitle.value = totalSavedSeconds > 0
    ? `已保存本次专注（${pomodoroDurationLabel(pomodoro.durationSeconds)}预设）`
    : '本次专注时长为 0，未新增记录';
  lastPomodoroTarget.value = {
    timeType: isReview ? 'review' : 'main',
    taskId: pomodoro.taskId,
    reviewPlanId: pomodoro.reviewPlanId,
    name: pomodoro.name,
    durationSeconds: pomodoro.durationSeconds,
  };
  runningPomodoro.value = keepBreakRunning ? { ...pomodoro, focusSaved: true } : null;
  if (!options.fromFloating) showPomodoroModal.value = false;
  reviewPomodoroSwitcherOpen.value = false;
  clearPomodoroProgressDraft();
  persistRunningPomodoro();
}

function continueNextPomodoroRound() {
  const pomodoro = runningPomodoro.value;
  if (!pomodoro) return;
  if (pomodoro.stage !== 'break' && !isPomodoroComplete()) return;
  const isReview = pomodoro.timeType === 'review';
  const task = data.value.tasks.find((item) => item.id === pomodoro.taskId);
  let progressDelta = 0;
  if (!isReview && showPomodoroModal.value && task?.trackingMode === 'count_only' && pomodoroProgressInput.value.trim()) {
    const endpoint = Number(pomodoroProgressInput.value);
    const currentQuestion = taskQuestionProgress(task);
    if (!Number.isInteger(endpoint) || endpoint < currentQuestion || endpoint > taskSummaryTarget(task)) {
      pomodoroProgressError.value = `请输入 ${currentQuestion} 到 ${taskSummaryTarget(task)} 之间的整数；如需回退请使用“修正进度”。`;
      return;
    }
    progressDelta = endpoint - currentQuestion;
  }
  const timestamp = Date.now();
  stopPomodoroTitleFlash();
  pomodoroSaveMessage.value = '';
  nowMs.value = timestamp;
  if (!pomodoro.focusSaved || progressDelta > 0) {
    const result = commitPomodoroFocusRecord(pomodoro, { progressDelta, saveTimestamp: timestamp });
    if (!result.ok) {
      pomodoroSaveMessage.value = '上一轮暂未能保存，记录已保留，请先核对云端同步状态。';
      return;
    }
  }
  preparePomodoroCompletionAlert();
  runningPomodoro.value = {
    entryId: crypto.randomUUID(),
    timeType: pomodoro.timeType === 'review' ? 'review' : 'main',
    taskId: pomodoro.taskId,
    ...(pomodoro.reviewPlanId ? { reviewPlanId: pomodoro.reviewPlanId } : {}),
    name: pomodoro.name,
    date: todayIso(),
    stage: 'focus',
    durationSeconds: pomodoro.durationSeconds,
    roundCount: (pomodoro.roundCount || 1) + 1,
    focusCompletedAt: undefined,
    focusSaved: false,
    firstStartedAt: timestamp,
    startedAt: timestamp,
    accumulatedSeconds: 0,
    paused: false,
  };
  clearPomodoroProgressDraft();
  persistRunningPomodoro();
}

function timerEndAtIso() {
  return new Date(nowMs.value).toISOString();
}

function timerPreviewStartAt(timer: RunningTimer) {
  if (!timer.firstStartedAt) return '';
  return new Date(timer.firstStartedAt).toISOString();
}

function timerPreviewRange(timer: RunningTimer) {
  const startAt = timerPreviewStartAt(timer);
  if (!startAt) return '--:-- - --:--';
  return `${formatClockTime(startAt)}-${formatClockTime(timerEndAtIso())}`;
}

function formatTimerDisplay(seconds: number) {
  const parts = durationParts(seconds);
  return `${String(parts.hours).padStart(2, '0')}:${String(parts.minutes).padStart(2, '0')}:${String(parts.seconds).padStart(2, '0')}`;
}

function formatDuration(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return `${minutes}:${String(secs).padStart(2, '0')}`;
}

function formatDurationText(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  if (total <= 0) return '0 秒';
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) return `${hours} 小时 ${minutes} 分 ${secs} 秒`;
  if (minutes > 0) return `${minutes} 分 ${secs} 秒`;
  if (total < 60) return `${total} 秒`;
  return `${total} 秒`;
}

function formatDurationCompact(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) return `${hours}小时${String(minutes).padStart(2, '0')}分${String(secs).padStart(2, '0')}秒`;
  return `${minutes}分${String(secs).padStart(2, '0')}秒`;
}

function formatClockTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '--:--';
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function toggleMockExam(phaseId: string, examId: string) {
  saveLocal({ ...data.value, phases: data.value.phases.map((phase) => phase.id === phaseId
    ? { ...phase, mockExams: (phase.mockExams || []).map((exam) => exam.id === examId ? { ...exam, completed: !exam.completed } : exam) }
    : phase) });
}

function resetRoundStageEndDate(task: Task, targetSchedule = schedule.value, planningStartDate = todayIso()): Task {
  if (!task.roundModeEnabled || task.roundCleared) return { ...task, roundStageEndDate: undefined };
  const targetPhase = targetSchedule.find((item) => item.id === task.phaseId) || targetSchedule[0];
  return targetPhase
    ? { ...task, roundStageEndDate: taskRoundStageEndDate(task, targetPhase, planningStartDate) }
    : task;
}

function roundStageLabel(task: Task) {
  if (!task.roundModeEnabled) return '未开启轮刷';
  if (task.roundCleared) return `第 ${task.roundCycle} 个大轮次已清零`;
  if (task.roundStage === 4 && task.roundPass > 1) return `第 ${task.roundCycle} 个大轮次 · 错题缓冲第 ${task.roundPass - 1} 遍`;
  return `第 ${task.roundCycle} 个大轮次 · 第 ${task.roundStage} 轮`;
}

function currentTaskRoundDeadline(task: Task) {
  if (!task.roundModeEnabled) return task.endDate ? `任务截止 ${task.endDate}` : '';
  if (task.roundCleared) return '';
  const phase = schedule.value.find((item) => item.id === task.phaseId) || schedule.value[0];
  const deadline = phase ? taskRoundDeadlines(task, phase).find((item) => item.current) : undefined;
  if (deadline) return `${deadline.label} ${deadline.date}`;
  if (!task.roundStageEndDate) return '';
  const label = task.roundStage === 4 && task.roundPass > 1 ? '错题缓冲截止' : `第 ${task.roundStage} 轮截止`;
  return `${label} ${task.roundStageEndDate}`;
}

function roundStageClass(task: Task) {
  if (!task.roundModeEnabled) return '';
  return task.roundCleared ? 'round-stage-cleared' : `round-stage-${task.roundStage}`;
}

function openRoundSetup(task: Task) {
  if (task.trackingMode !== 'count_only') return;
  roundSetupTaskId.value = task.id;
  roundSetupStage.value = 1;
  roundSetupTargetInput.value = String(Math.max(0, task.target || 0));
  roundSetupCurrentTargetInput.value = '';
  roundSetupError.value = '';
}

function closeRoundSetup() {
  roundSetupTaskId.value = '';
  roundSetupStage.value = 1;
  roundSetupTargetInput.value = '';
  roundSetupCurrentTargetInput.value = '';
  roundSetupError.value = '';
}

function selectRoundSetupStage(stage: TaskRoundStage) {
  roundSetupStage.value = stage;
  roundSetupError.value = '';
}

function submitRoundSetup() {
  const task = roundSetupTask.value;
  if (!task || task.trackingMode !== 'count_only') return;
  const target = Math.floor(Number(roundSetupTargetInput.value));
  if (!Number.isFinite(target) || target <= 0) {
    roundSetupError.value = '请输入大于 0 的题库总量。';
    return;
  }
  const currentTarget = roundSetupStage.value === 1
    ? target
    : Math.floor(Number(roundSetupCurrentTargetInput.value));
  if (!Number.isFinite(currentTarget) || currentTarget <= 0 || currentTarget > target) {
    roundSetupError.value = `当前轮题量需为 1 到 ${target} 之间的整数。`;
    return;
  }
  const cycle = Math.max(1, task.roundCycle || 1);
  const startingRoundCompleted = roundSetupStage.value === 1
    ? Math.min(currentTarget, taskRoundCompleted(task))
    : 0;
  const normalizedNextTask = normalizeTask({
    ...task,
    target,
    repeatCount: 1,
    roundModeEnabled: true,
    roundCycle: cycle,
    roundStage: roundSetupStage.value,
    roundPass: 1,
    roundTarget: currentTarget,
    roundCompleted: startingRoundCompleted,
    roundPracticeTotal: Math.max(task.roundPracticeTotal || 0, task.completed || 0),
    roundCleared: false,
    completionArchived: true,
  }, data.value.phases[0]?.id || '');
  const targetPhase = schedule.value.find((item) => item.id === normalizedNextTask.phaseId) || schedule.value[0];
  const nextTask = targetPhase
    ? { ...normalizedNextTask, roundStageEndDate: taskRoundStageEndDate(normalizedNextTask, targetPhase, todayIso()) }
    : normalizedNextTask;
  saveLocal({ ...data.value, tasks: data.value.tasks.map((item) => item.id === task.id ? nextTask : item) });
  closeRoundSetup();
}

function openRoundTargetDialog(task: Task) {
  roundTargetDraftTask.value = task;
  roundTargetInput.value = task.roundTarget;
  roundTargetError.value = '';
  void nextTick(() => roundTargetDialog.value?.showModal());
}

function saveRoundTarget() {
  const draft = roundTargetDraftTask.value;
  if (!draft) return;
  const target = parsedRoundTarget.value;
  if (target === undefined) {
    roundTargetError.value = `请输入 ${Math.max(1, draft.roundCompleted)} 到 ${draft.target} 之间的整数。`;
    return;
  }
  if (target === draft.roundTarget) {
    roundTargetDialog.value?.close();
    return;
  }
  if (!IS_LOCAL_DEV && cloudLoadedDate !== todayIso()) {
    void loadCloudProgress();
    roundTargetError.value = '请等云端最新进度读取完成，再保存本轮题量。';
    return;
  }
  const task = data.value.tasks.find((item) => item.id === draft.id);
  if (!task || task.planStatus !== 'active' || !task.roundModeEnabled || task.roundCleared
    || task.progressCycle !== draft.progressCycle || task.roundCycle !== draft.roundCycle
    || task.roundStage !== draft.roundStage || task.roundPass !== draft.roundPass
    || task.target !== draft.target || task.roundTarget !== draft.roundTarget || task.roundCompleted !== draft.roundCompleted) {
    roundTargetError.value = '任务或轮次进度已变化，请关闭后重新打开。';
    return;
  }
  const tasks = data.value.tasks.map((item) => item.id === task.id ? { ...item, roundTarget: target } : item);
  if (saveLocal({ ...data.value, tasks })) roundTargetDialog.value?.close();
  else roundTargetError.value = '进度暂时无法保存，请查看页面上的同步状态后重试。';
}

function openRoundAdvance(task: Task) {
  if (!task.roundModeEnabled || task.roundCleared || task.roundCompleted < task.roundTarget) return;
  if (task.roundStage === 3) {
    advanceRoundTask(task);
    return;
  }
  roundAdvanceTaskId.value = task.id;
  roundAdvanceMode.value = 'continue';
  roundFinishCreateNext.value = true;
  roundRemainingInput.value = '';
  roundAdvanceError.value = '';
}

function closeRoundAdvance() {
  roundAdvanceTaskId.value = '';
  roundAdvanceMode.value = 'continue';
  roundFinishCreateNext.value = true;
  roundRemainingInput.value = '';
  roundAdvanceError.value = '';
}

function selectRoundAdvanceMode(mode: 'continue' | 'finish') {
  roundAdvanceMode.value = mode;
  roundAdvanceError.value = '';
  if (mode === 'finish') roundFinishCreateNext.value = true;
}

function handleRoundRemainingInput() {
  roundAdvanceError.value = '';
  if (roundRemainingInput.value !== '' && Number(roundRemainingInput.value) === 0) {
    roundFinishCreateNext.value = false;
  }
}

function submitRoundAdvance() {
  const task = roundAdvanceTask.value;
  if (!task) return;
  if (roundAdvanceMode.value === 'finish') {
    const result = advanceRoundTask(task, { endTask: true, createFollowUp: roundFinishCreateNext.value });
    if (!result) return;
    closeRoundAdvance();
    if (result.createdTaskId) {
      tab.value = 'settings';
      void nextTick(() => settingsPageRef.value?.focusTaskRow(result.createdTaskId!));
    }
    return;
  }
  if (roundRemainingInput.value === '') {
    roundAdvanceError.value = `请输入 0 到 ${task.roundTarget} 之间的整数，或选择「直接结束本任务」。`;
    return;
  }
  const remaining = Math.floor(Number(roundRemainingInput.value));
  if (!Number.isFinite(remaining) || remaining < 0 || remaining > task.roundTarget) {
    roundAdvanceError.value = `请输入 0 到 ${task.roundTarget} 之间的整数。`;
    return;
  }
  const result = advanceRoundTask(task, {
    remainingMarked: remaining,
    ...(remaining === 0 ? { endTask: true, createFollowUp: roundFinishCreateNext.value } : {}),
  });
  if (!result) return;
  closeRoundAdvance();
  if (result.createdTaskId) {
    tab.value = 'settings';
    void nextTick(() => settingsPageRef.value?.focusTaskRow(result.createdTaskId!));
  }
}

function advanceRoundTask(
  task: Task,
  options: { remainingMarked?: number; endTask?: boolean; createFollowUp?: boolean } = {},
) {
  const result = completeRoundTask(data.value, task.id, options);
  if (!result) return null;
  if (!saveLocal(result.data)) {
    roundAdvanceError.value = '进度暂时无法保存，请查看页面上的同步状态后重试。';
    return null;
  }
  return result;
}

function restartRoundCycle(task: Task) {
  if (!task.roundModeEnabled || !task.roundCleared) return;
  const nextTask = resetRoundStageEndDate(normalizeTask({
    ...task,
    roundCycle: task.roundCycle + 1,
    roundStage: 1,
    roundPass: 1,
    roundTarget: task.target,
    roundCompleted: 0,
    roundCleared: false,
    completionArchived: true,
  }, data.value.phases[0]?.id || ''));
  saveLocal({ ...data.value, tasks: data.value.tasks.map((item) => item.id === task.id ? nextTask : item) });
}

function openPlatformSwitchModal(task: Task, nextPlatform: PracticePlatform) {
  platformSwitchTaskId.value = task.id;
  platformSwitchTarget.value = nextPlatform;
  platformSwitchFrequencies.value = nextPlatform === '猩际' && task.name === 'DI' ? ['月预测'] : taskFrequencyTypes(task);
  platformSwitchTargetCount.value = 0;
  platformSwitchPhaseId.value = task.phaseId || phase.value?.id || schedule.value[0]?.id || '';
  platformSwitchError.value = '';
}

function togglePlatformSwitchFrequency(option: ActiveFrequencyType) {
  platformSwitchFrequencies.value = toggleTaskFrequencyType(platformSwitchFrequencies.value, option);
  platformSwitchError.value = '';
}

function closePlatformSwitchModal() {
  platformSwitchTaskId.value = '';
  platformSwitchTargetCount.value = 0;
  platformSwitchError.value = '';
}

function submitPlatformSwitch() {
  const source = platformSwitchTask.value;
  if (!source) return;
  if (platformSwitchTarget.value === source.platform) {
    platformSwitchError.value = '请选择与当前任务不同的平台。';
    return;
  }
  const existing = platformSwitchExistingTask.value;
  if (existing?.planStatus === 'active') {
    platformSwitchError.value = `当前计划中已存在“${existing.platform} ${taskDisplayName(existing)}”，请直接使用该任务。`;
    return;
  }
  const target = Math.max(0, Math.floor(Number(platformSwitchTargetCount.value) || 0));
  if (!existing && target <= 0) {
    platformSwitchError.value = '请输入新平台的题库量。';
    return;
  }

  const now = new Date().toISOString();
  const tasks = data.value.tasks.map((task) => {
    if (task.id === source.id) return { ...task, planStatus: 'shelved' as const, shelvedAt: now };
    if (existing && task.id === existing.id) {
      return {
        ...task,
        phaseId: platformSwitchPhaseId.value,
        planStatus: 'active' as const,
        shelvedAt: undefined,
        startDate: undefined,
        endDate: undefined,
      };
    }
    return task;
  });

  if (!existing) {
    const nextFrequencies = platformSwitchFrequencies.value.length ? platformSwitchFrequencies.value : (['全题库'] as FrequencyType[]);
    tasks.push({
      id: crypto.randomUUID(),
      phaseId: platformSwitchPhaseId.value,
      planStatus: 'active',
      shelvedAt: undefined,
      name: source.name,
      platform: platformSwitchTarget.value,
      frequencyType: nextFrequencies[0],
      ...(nextFrequencies.length > 1 ? { frequencyTypes: nextFrequencies } : {}),
      trackingMode: source.trackingMode,
      reviewEnabled: source.reviewEnabled,
      startDate: undefined,
      endDate: undefined,
      subItems: [],
      target,
      repeatCount: source.trackingMode === 'itemized' ? 1 : source.repeatCount,
      completed: 0,
      roundModeEnabled: false,
      roundCycle: 1,
      roundStage: 1,
      roundPass: 1,
      roundTarget: 0,
      roundCompleted: 0,
      roundPracticeTotal: 0,
      roundCleared: false,
      roundHistory: [],
    });
  }

  saveLocal({ ...data.value, tasks });
  closePlatformSwitchModal();
}

function openRestoreTaskModal(task: Task) {
  restoreTaskId.value = task.id;
  restorePhaseId.value = phase.value?.id || schedule.value[0]?.id || '';
}

function closeRestoreTaskModal() {
  restoreTaskId.value = '';
  restorePhaseId.value = '';
}

function submitRestoreTask() {
  const task = restoreTask.value;
  if (!task || !restorePhaseId.value || restoreConflictTask.value) return;
  saveLocal({
    ...data.value,
    tasks: data.value.tasks.map((item) => item.id === task.id ? {
      ...item,
      phaseId: restorePhaseId.value,
      planStatus: 'active',
      shelvedAt: undefined,
      startDate: undefined,
      endDate: undefined,
    } : item),
  });
  closeRestoreTaskModal();
}

function openCorrectionModal(task: Task) {
  correctionTaskId.value = task.id;
  correctionAmountInput.value = String(Math.min(taskProgressCompleted(task), taskTotalTarget(task)));
  correctionError.value = '';
  void nextTick(() => correctionField.value?.focus());
}

function closeCorrectionModal() {
  correctionTaskId.value = '';
  correctionAmountInput.value = '';
  correctionError.value = '';
}

function applyTaskProgressCorrectionToDailyLogs(task: Task, delta: number) {
  const nextLogs = Object.entries(data.value.dailyLogs).reduce<StudyData['dailyLogs']>((acc, [date, logs]) => {
    acc[date] = logs.map((log) => ({ ...log }));
    return acc;
  }, {});

  if (delta > 0) {
    const date = todayIso();
    nextLogs[date] = [...(nextLogs[date] || []), { taskId: task.id, count: delta, ...roundLogMetadata(task) }];
    return nextLogs;
  }

  let remaining = Math.abs(delta);
  Object.keys(nextLogs).sort((a, b) => b.localeCompare(a)).forEach((date) => {
    if (remaining <= 0) return;
    const logs = nextLogs[date];
    for (let index = logs.length - 1; index >= 0 && remaining > 0; index -= 1) {
      const log = logs[index];
      if (!isCurrentTaskProgressLog(task, log)) continue;
      const count = log.count ?? log.amount ?? 0;
      if (count <= 0) continue;
      const removed = Math.min(count, remaining);
      const nextCount = count - removed;
      remaining -= removed;
      if (nextCount <= 0) {
        logs.splice(index, 1);
      } else if (typeof log.count === 'number') {
        log.count = nextCount;
      } else {
        log.amount = nextCount;
      }
    }
    if (logs.length === 0) delete nextLogs[date];
  });
  return nextLogs;
}

function submitCorrection() {
  const task = correctionTask.value;
  if (!task) return;
  const totalTarget = taskTotalTarget(task);
  if (totalTarget <= 0) return;
  const nextCompleted = Math.floor(Number(correctionAmountInput.value));
  if (!Number.isFinite(nextCompleted) || nextCompleted < 0 || nextCompleted > totalTarget) {
    correctionError.value = `请输入 0 到 ${totalTarget} 之间的整数。`;
    return;
  }

  if (task.trackingMode === 'itemized' && task.subItems.length > 0) {
    const doneEntries = task.subItems
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => item.status === 'done')
      .sort((a, b) => (a.item.completedDate || '').localeCompare(b.item.completedDate || '') || a.index - b.index);
    const keepIds = new Set(doneEntries.slice(0, nextCompleted).map(({ item }) => item.id));
    const nextSubItems = task.subItems.map((item) => item.status === 'done' && !keepIds.has(item.id)
      ? { ...item, status: 'not_started' as const, completedDate: '' }
      : item);
    const affectedDates = new Set(task.subItems.map((item) => item.completedDate).filter((date): date is string => Boolean(date)));
    const dailyLogs = { ...data.value.dailyLogs };
    affectedDates.forEach((date) => {
      const logs = dailyLogs[date] || [];
      const selectedIds = nextSubItems.filter((item) => item.completedDate === date).map((item) => item.id);
      const otherLogs = logs.filter((entry) => !isCurrentTaskProgressLog(task, entry));
      dailyLogs[date] = selectedIds.length > 0 ? [...otherLogs, { taskId: task.id, count: selectedIds.length, subItemIds: selectedIds, ...roundLogMetadata(task) }] : otherLogs;
    });
    saveLocal({
      ...data.value,
      tasks: data.value.tasks.map((item) => item.id === task.id ? normalizeTask({ ...task, subItems: nextSubItems }, data.value.phases[0]?.id || '') : item),
      dailyLogs,
    });
    closeCorrectionModal();
    return;
  }

  const currentCompleted = taskProgressCompleted(task);
  const correctionDelta = nextCompleted - currentCompleted;
  saveLocal({
    ...data.value,
    tasks: data.value.tasks.map((item) => item.id === task.id ? taskWithProgressDelta(item, correctionDelta) : item),
    dailyLogs: correctionDelta === 0
      ? data.value.dailyLogs
      : applyTaskProgressCorrectionToDailyLogs(task, correctionDelta),
  });
  closeCorrectionModal();
}

function taskPriorityScore(name: string) {
  return taskPriorityByName.get(taskInitials(name))?.score || 0;
}

function taskPriorityRank(name: string) {
  return taskPriorityRankByName.get(taskInitials(name)) ?? Number.MAX_SAFE_INTEGER;
}

function updateTaskSubItems(taskId: string, updater: (items: SubItem[]) => SubItem[]) {
  saveLocal({
    ...data.value,
    tasks: data.value.tasks.map((task) => {
      if (task.id !== taskId) return task;
      const subItems = updater(task.subItems || []).map(normalizeSubItem);
      return normalizeTask({ ...task, subItems, target: Math.max(task.target, subItems.length) }, data.value.phases[0]?.id || '');
    }),
  });
}

function addAmount(task: Task, amount: number, quickAction?: DailyLogEntry['quickAction']) {
  const date = todayIso();
  const log = data.value.dailyLogs[date] || [];
  const todayCompleted = log.filter((entry) => isCurrentTaskProgressLog(task, entry)).reduce((sum, entry) => sum + (entry.count ?? entry.amount ?? 0), 0);
  const progressCompleted = taskProgressCompleted(task);
  if (amount > 0 && task.awaitingNextPass) return openPassDialog(task);
  const available = task.passTargets ? taskSummaryRemaining(task) : taskRemaining(task);
  if (task.passTargets && amount > available && available < taskRemaining(task)
    && !confirm(`本遍还剩 ${available} 题。先记录这 ${available} 题，确认下一遍题量后再登记其余题目？`)) return;
  const delta = amount < 0
    ? -Math.min(Math.abs(amount), progressCompleted, Math.max(0, todayCompleted))
    : Math.min(Math.max(0, amount), available);
  if (delta === 0) return;
  saveLocal({
    ...data.value,
    tasks: data.value.tasks.map((item) => item.id === task.id ? taskWithProgressDelta(item, delta) : item),
    dailyLogs: {
      ...data.value.dailyLogs,
      [date]: [...log, { taskId: task.id, count: delta, ...(quickAction && delta === amount ? { quickAction } : {}), ...roundLogMetadata(task) }],
    },
  }, { step: quickAction ? undefined : manualStep(task, date, delta) });
}

function manualAmount(id: string) {
  return manualAmounts.value[id] ?? 5;
}

function setManualAmount(id: string, value: string) {
  manualAmounts.value[id] = Math.max(0, Math.floor(Number(value) || 0));
}

function setManualAmountValue(id: string, value: number) {
  manualAmounts.value[id] = Math.max(0, Math.floor(Number(value) || 0));
}

function applyManualAmount(task: Task, direction: 1 | -1) {
  addAmount(task, manualAmount(task.id) * direction);
}

function completeTodayTarget(task: Task) {
  addAmount(task, Math.max(0, currentTaskDailyTarget(task) - currentTaskCompletedToday(task)), 'complete_today_target');
}

function todayTargetCompletionLogIndex(task: Task) {
  const logs = data.value.dailyLogs[todayIso()] || [];
  for (let index = logs.length - 1; index >= 0; index -= 1) {
    const entry = logs[index];
    const belongsToTask = isCurrentTaskProgressLog(task, entry);
    if (!belongsToTask) continue;
    return entry.quickAction === 'complete_today_target' && (entry.count ?? entry.amount ?? 0) > 0 ? index : -1;
  }
  return -1;
}

function todayTargetCompletionUndoAmount(task: Task) {
  const logs = data.value.dailyLogs[todayIso()] || [];
  const index = todayTargetCompletionLogIndex(task);
  return index < 0 ? 0 : Math.max(0, logs[index].count ?? logs[index].amount ?? 0);
}

function undoTodayTargetCompletion(task: Task) {
  const date = todayIso();
  const logs = data.value.dailyLogs[date] || [];
  const index = todayTargetCompletionLogIndex(task);
  if (index < 0) return;
  const undoAmount = Math.max(0, logs[index].count ?? logs[index].amount ?? 0);
  if (undoAmount <= 0) return;
  const nextLogs = logs.filter((_, logIndex) => logIndex !== index);
  const dailyLogs = { ...data.value.dailyLogs };
  if (nextLogs.length > 0) dailyLogs[date] = nextLogs;
  else delete dailyLogs[date];
  saveLocal({
    ...data.value,
    tasks: data.value.tasks.map((item) => item.id === task.id ? taskWithProgressDelta(item, -undoAmount) : item),
    dailyLogs,
  });
}

function reviewAmount(id: string) {
  return reviewAmounts.value[id] ?? 5;
}

function setReviewAmount(id: string, value: string) {
  reviewAmounts.value[id] = Math.max(0, Math.floor(Number(value) || 0));
}

function setTomorrowReview(task: Task) {
  const target = reviewAmount(task.id);
  const date = addDays(todayIso(), 1);
  const plans = data.value.reviewPlans[date] || [];
  const existing = plans.find((plan) => plan.taskId === task.id && plan.sourceDate === todayIso());
  const nextPlans = target > 0
    ? [
        ...plans.filter((plan) => plan.id !== existing?.id),
        {
          id: existing?.id || crypto.randomUUID(),
          taskId: task.id,
          taskName: task.name,
          sourceDate: todayIso(),
          target,
          completed: Math.min(existing?.completed || 0, target),
        },
      ]
    : plans.filter((plan) => plan.id !== existing?.id);
  saveLocal({ ...data.value, reviewPlans: { ...data.value.reviewPlans, [date]: nextPlans } });
}

function isTaskCompletedOverall(task: Task) {
  if (task.roundModeEnabled) return task.roundCleared;
  const totalTarget = taskTotalTarget(task);
  return totalTarget > 0 && task.completed >= totalTarget;
}

function isTomorrowReviewRegistrationSkipped(task: Task) {
  return (data.value.skippedReviewRegistrations[todayIso()] || []).includes(task.id);
}

function shouldShowTomorrowReviewRegister(task: Task & { doneToday: boolean; completedDate?: string }) {
  const completedOverall = isTaskCompletedOverall(task);
  return task.reviewEnabled
    && task.doneToday
    && (!completedOverall || task.completedDate === todayIso())
    && task.trackingMode !== 'itemized'
    && tomorrowReviewTargetForTask(task.id) === 0
    && !isTomorrowReviewRegistrationSkipped(task);
}

function reviewSelectionKey(taskId: string) {
  return `${todayIso()}-${taskId}`;
}

function selectedReviewItemIds(taskId: string) {
  return selectedReviewSubItems.value[reviewSelectionKey(taskId)] || [];
}

function isReviewSubItemSelected(taskId: string, itemId: string) {
  return selectedReviewItemIds(taskId).includes(itemId);
}

function toggleReviewSubItem(taskId: string, itemId: string, checked: boolean) {
  const key = reviewSelectionKey(taskId);
  const current = selectedReviewSubItems.value[key] || [];
  selectedReviewSubItems.value[key] = checked
    ? [...new Set([...current, itemId])]
    : current.filter((id) => id !== itemId);
}

function completedSubItems(task: Task) {
  return task.subItems.filter((item) => item.status === 'done');
}

function clearReviewSubItemSelection(taskId: string) {
  selectedReviewSubItems.value[reviewSelectionKey(taskId)] = [];
}

function openReviewCalendar(task: Task) {
  if (!selectedReviewItemIds(task.id).length) return;
  reviewCalendarTaskId.value = task.id;
  reviewCalendarMonth.value = `${todayIso().slice(0, 7)}-01`;
  reviewCalendarSelectedDates.value = [];
  nextTick(() => reviewCalendarCloseButton.value?.focus());
}

function closeReviewCalendar() {
  reviewCalendarTaskId.value = '';
  reviewCalendarSelectedDates.value = [];
}

function shiftReviewCalendarMonth(offset: number) {
  const first = new Date(`${reviewCalendarMonth.value}T00:00:00`);
  first.setMonth(first.getMonth() + offset);
  const month = `${first.getFullYear()}-${String(first.getMonth() + 1).padStart(2, '0')}-01`;
  if (month >= `${todayIso().slice(0, 7)}-01`) reviewCalendarMonth.value = month;
}

function toggleReviewCalendarDate(date: string) {
  if (date < todayIso()) return;
  reviewCalendarSelectedDates.value = reviewCalendarSelectedDates.value.includes(date)
    ? reviewCalendarSelectedDates.value.filter((selected) => selected !== date)
    : [...reviewCalendarSelectedDates.value, date].sort();
}

function addSelectedSubItemsToReviewDates() {
  const task = reviewCalendarTask.value;
  if (!task) return;
  const selectedIds = selectedReviewItemIds(task.id).filter((id) => task.subItems.some((item) => item.id === id && item.status === 'done'));
  const dates = reviewCalendarSelectedDates.value.filter((date) => date >= todayIso());
  if (!selectedIds.length || !dates.length) return;
  const sourceDate = todayIso();
  const reviewPlans = { ...data.value.reviewPlans };
  for (const date of dates) {
    const plans = reviewPlans[date] || [];
    const existing = plans.find((plan) => plan.taskId === task.id && plan.sourceDate === sourceDate && isItemizedReviewPlan(plan));
    const subItemIds = [...new Set([...(existing?.subItemIds || []), ...selectedIds])];
    const completedSubItemIds = (existing?.completedSubItemIds || []).filter((id) => subItemIds.includes(id));
    const nextPlan: ReviewPlan = {
      id: existing?.id || crypto.randomUUID(),
      taskId: task.id,
      taskName: task.name,
      sourceDate,
      target: subItemIds.length,
      completed: completedSubItemIds.length,
      subItemIds,
      completedSubItemIds,
    };
    reviewPlans[date] = [...plans.filter((plan) => plan.id !== existing?.id), nextPlan];
  }
  saveLocal({ ...data.value, reviewPlans });
  clearReviewSubItemSelection(task.id);
  closeReviewCalendar();
}

function cancelTomorrowReviewRegistration(task: Task) {
  const date = todayIso();
  const skippedToday = data.value.skippedReviewRegistrations[date] || [];
  const nextSkipped = skippedToday.includes(task.id) ? skippedToday : [...skippedToday, task.id];
  saveLocal({
    ...data.value,
    skippedReviewRegistrations: {
      ...data.value.skippedReviewRegistrations,
      [date]: nextSkipped,
    },
  });
}

function addReviewPlan() {
  const task = countReviewEnabledTasks.value.find((item) => item.id === reviewAddTaskId.value) || countReviewEnabledTasks.value[0];
  const target = Math.max(0, Math.floor(reviewAddTargetInput.value || 0));
  if (!task || target <= 0) return;
  const date = reviewAddDate.value === 'tomorrow' ? addDays(todayIso(), 1) : todayIso();
  const plans = data.value.reviewPlans[date] || [];
  const existing = plans.find((plan) => plan.taskId === task.id && !plan.customContent && !(plan.subItemIds?.length));
  const nextPlans = existing
    ? plans.map((plan) => plan.id === existing.id ? { ...plan, target: plan.target + target } : plan)
    : [
        ...plans,
        {
          id: crypto.randomUUID(),
          taskId: task.id,
          taskName: task.name,
          sourceDate: todayIso(),
          target,
          completed: 0,
        },
      ];
  saveLocal({ ...data.value, reviewPlans: { ...data.value.reviewPlans, [date]: nextPlans } });
}

function addCustomReviewPlan() {
  const content = reviewCustomContent.value.trim();
  if (!content) return;
  const examType = reviewCustomExamType.value ? pomodoroExamTypeKey(reviewCustomExamType.value) : '';
  const matchedTask = examType
    ? activePlanTasks.value.find((task) => pomodoroExamTypeKey(task.name) === examType)
    : undefined;
  const date = reviewAddDate.value === 'tomorrow' ? addDays(todayIso(), 1) : todayIso();
  const plans = data.value.reviewPlans[date] || [];
  const nextPlan: ReviewPlan = {
    id: crypto.randomUUID(),
    taskId: matchedTask?.id || '',
    taskName: examType ? `${examType} · ${content}` : content,
    sourceDate: todayIso(),
    target: 1,
    completed: 0,
    customContent: content,
    ...(examType ? { examType } : {}),
  };
  if (saveLocal({ ...data.value, reviewPlans: { ...data.value.reviewPlans, [date]: [nextPlan, ...plans] } })) {
    reviewCustomContent.value = '';
  }
}

function isCustomReviewPlan(plan: ReviewPlan) {
  return Boolean(plan.customContent?.trim());
}

function toggleCustomReviewPlan(date: string, plan: ReviewPlan, checked: boolean) {
  updateReviewPlan(date, plan.id, { completed: checked ? 1 : 0 });
}

function setReviewTarget(date: string, plan: ReviewPlan, value: string) {
  if (value.trim() === '') return;
  const target = Math.floor(Number(value) || 0);
  if (target <= 0) return;
  updateReviewPlan(date, plan.id, { target });
}

function tomorrowReviewTargetForTask(taskId: string) {
  const date = addDays(todayIso(), 1);
  return (data.value.reviewPlans[date] || [])
    .filter((plan) => plan.taskId === taskId && plan.sourceDate === todayIso())
    .reduce((sum, plan) => sum + plan.target, 0);
}

function reviewPlanForId(planId: string) {
  return Object.values(data.value.reviewPlans).flat().find((plan) => plan.id === planId);
}

function reviewPlanDate(plan: ReviewPlan & { dueDate?: string }) {
  return plan.dueDate || todayIso();
}

function reviewPlanTaskName(plan: ReviewPlan) {
  if (plan.customContent?.trim()) {
    return plan.examType ? `${plan.examType} · ${plan.customContent.trim()}` : plan.customContent.trim();
  }
  const task = data.value.tasks.find((item) => item.id === plan.taskId);
  return task ? taskDisplayName(task) : plan.taskName;
}

function reviewPlanExamType(plan: ReviewPlan) {
  if (plan.examType) return plan.examType;
  const task = data.value.tasks.find((item) => item.id === plan.taskId);
  return taskInitials(task?.name || plan.taskName);
}

function reviewPlanSubtitle(plan: ReviewPlan) {
  const fullName = reviewPlanTaskName(plan);
  const examType = reviewPlanExamType(plan);
  const prefix = `${examType} `;
  if (fullName.startsWith(prefix)) return fullName.slice(prefix.length);
  return fullName === examType ? '' : fullName;
}

function isItemizedReviewPlan(plan: ReviewPlan) {
  return (plan.subItemIds?.length || 0) > 0;
}

function reviewPlanTask(plan: ReviewPlan) {
  return data.value.tasks.find((item) => item.id === plan.taskId);
}

function reviewPlanSubItems(plan: ReviewPlan) {
  const task = reviewPlanTask(plan);
  const ids = plan.subItemIds || [];
  return ids
    .map((id) => task?.subItems.find((item) => item.id === id))
    .filter((item): item is SubItem => Boolean(item));
}

function isRecallReviewPlan(plan: ReviewPlan) {
  const task = reviewPlanTask(plan);
  const examType = task?.name.trim().split(/\s+/)[0].toUpperCase();
  return task?.trackingMode === 'itemized' && (examType === 'WE' || examType === 'SST') && isItemizedReviewPlan(plan);
}

function canRecallReviewPlan(plan: ReviewPlan) {
  const task = reviewPlanTask(plan);
  return isRecallReviewPlan(plan)
    && (plan.subItemIds || []).some((id) => !(plan.completedSubItemIds || []).includes(id) && task?.subItems.some((item) => item.id === id));
}

function openRecallForReview(plan: ReviewPlan & { dueDate?: string }) {
  const task = reviewPlanTask(plan);
  const subItemId = (plan.subItemIds || []).find((id) => !(plan.completedSubItemIds || []).includes(id) && task?.subItems.some((item) => item.id === id));
  if (!subItemId || !canRecallReviewPlan(plan)) return;
  recallReviewTarget.value = { requestId: crypto.randomUUID(), date: reviewPlanDate(plan), planId: plan.id, taskId: plan.taskId, subItemId };
  tab.value = 'recall';
}

function advanceRecallReview() {
  const target = recallReviewTarget.value;
  const plan = (data.value.reviewPlans[target?.date || ''] || []).find((item) => item.id === target?.planId);
  if (plan && canRecallReviewPlan(plan)) openRecallForReview({ ...plan, dueDate: target!.date });
  else tab.value = 'today';
}

function isReviewPlanSubItemDone(plan: ReviewPlan, itemId: string) {
  return (plan.completedSubItemIds || []).includes(itemId);
}

function toggleReviewPlanSubItem(date: string, plan: ReviewPlan, itemId: string, checked: boolean) {
  const current = plan.completedSubItemIds || [];
  const completedSubItemIds = checked
    ? [...new Set([...current, itemId])]
    : current.filter((id) => id !== itemId);
  updateReviewPlan(date, plan.id, { completedSubItemIds }, itemId);
}

function updateReviewSubItemFamiliarity(taskId: string, itemId: string, familiarity: Familiarity) {
  if (!isFamiliarity(familiarity)) return;
  const nextTasks = data.value.tasks.map((task) => {
    if (task.id !== taskId) return task;
    const nextSubItems = task.subItems.map((item) => item.id === itemId ? { ...item, familiarity } : item);
    return normalizeTask({ ...task, subItems: nextSubItems }, data.value.phases[0]?.id || '');
  });
  saveLocal({ ...data.value, tasks: nextTasks });
}

function applyReviewProgressDelta(reviewLogs: StudyData['reviewLogs'], plan: ReviewPlan, delta: number, subItemId?: string): StudyData['reviewLogs'] {
  const next = Object.entries(reviewLogs || {}).reduce<StudyData['reviewLogs']>((acc, [date, logs]) => {
    acc[date] = logs.map((log) => ({ ...log }));
    return acc;
  }, {});

  if (delta > 0) {
    const date = todayIso();
    const entry: ReviewLogEntry = {
      id: crypto.randomUUID(),
      reviewPlanId: plan.id,
      taskId: plan.taskId,
      taskName: plan.taskName,
      amount: delta,
      ...(subItemId ? { subItemId, subItemTitle: reviewPlanTask(plan)?.subItems.find((item) => item.id === subItemId)?.title || '' } : {}),
      createdAt: new Date().toISOString(),
    };
    next[date] = [...(next[date] || []), entry];
    return next;
  }

  let remaining = Math.abs(delta);
  const dates = Object.keys(next).sort((a, b) => b.localeCompare(a));
  for (const matchId of subItemId ? [subItemId, ''] : ['*']) {
    for (const date of dates) {
      if (remaining <= 0) break;
      if (!next[date]) continue;
      const logs = next[date];
      for (let index = logs.length - 1; index >= 0 && remaining > 0; index -= 1) {
        const log = logs[index];
        if (log.reviewPlanId !== plan.id || (matchId !== '*' && (log.subItemId || '') !== matchId)) continue;
        const removed = Math.min(log.amount, remaining);
        log.amount -= removed;
        remaining -= removed;
        if (log.amount <= 0) logs.splice(index, 1);
      }
      if (logs.length === 0) delete next[date];
    }
  }
  return next;
}

function updateReviewPlan(date: string, planId: string, patch: Partial<ReviewPlan>, completedSubItemId?: string) {
  const plans = data.value.reviewPlans[date] || [];
  const previousPlan = plans.find((plan) => plan.id === planId);
  let updatedPlan: ReviewPlan | undefined;
  const nextPlans = plans.map((plan) => {
    if (plan.id !== planId) return plan;
    const nextSubItemIds = patch.subItemIds ?? plan.subItemIds ?? [];
    if (nextSubItemIds.length > 0) {
      const completedSubItemIds = [...new Set(patch.completedSubItemIds ?? plan.completedSubItemIds ?? [])].filter((id) => nextSubItemIds.includes(id));
      updatedPlan = { ...plan, ...patch, subItemIds: nextSubItemIds, completedSubItemIds, target: nextSubItemIds.length, completed: completedSubItemIds.length };
      return updatedPlan;
    }
    const target = Math.max(0, Number(patch.target ?? plan.target));
    const completed = Math.min(target, Math.max(0, Number(patch.completed ?? plan.completed)));
    updatedPlan = { ...plan, ...patch, target, completed, subItemIds: [], completedSubItemIds: [] };
    return updatedPlan;
  }).filter((plan) => plan.target > 0 || plan.completed > 0 || (plan.subItemIds?.length || 0) > 0);
  const delta = previousPlan && updatedPlan ? updatedPlan.completed - previousPlan.completed : 0;
  const reviewLogs = delta !== 0 && updatedPlan
    ? applyReviewProgressDelta(data.value.reviewLogs, updatedPlan, delta, completedSubItemId)
    : data.value.reviewLogs;
  saveLocal({ ...data.value, reviewPlans: { ...data.value.reviewPlans, [date]: nextPlans }, reviewLogs });
}

function addReviewProgress(date: string, plan: ReviewPlan, amount: number) {
  const delta = amount < 0
    ? -Math.min(Math.abs(amount), Math.max(0, plan.completed))
    : Math.min(amount, Math.max(0, plan.target - plan.completed));
  if (delta === 0) return;
  updateReviewPlan(date, plan.id, { completed: plan.completed + delta });
}

const reviewMenu = ref<{ id: string; trigger: HTMLButtonElement } | null>(null);

function toggleReviewMenu(id: string, event: MouseEvent) {
  reviewMenu.value = reviewMenu.value?.id === id ? null : { id, trigger: event.currentTarget as HTMLButtonElement };
}

function closeReviewMenu() {
  reviewMenu.value?.trigger.focus({ preventScroll: true });
  reviewMenu.value = null;
}

watch(tab, () => { reviewMenu.value = null; });
watch(reviewMenu, (menu, _, onCleanup) => {
  if (!menu) return;
  const container = menu.trigger.parentElement;
  const dismissOutside = (event: Event) => {
    if (!container?.contains(event.target as Node)) reviewMenu.value = null;
  };
  document.addEventListener('pointerdown', dismissOutside);
  document.addEventListener('focusin', dismissOutside);
  onCleanup(() => {
    document.removeEventListener('pointerdown', dismissOutside);
    document.removeEventListener('focusin', dismissOutside);
  });
});

function deleteReviewPlan(date: string, planId: string) {
  const plans = (data.value.reviewPlans[date] || []).filter((plan) => plan.id !== planId);
  const reviewLogs = Object.entries(data.value.reviewLogs).reduce<StudyData['reviewLogs']>((acc, [logDate, logs]) => {
    const nextLogs = logs.filter((log) => log.reviewPlanId !== planId);
    if (nextLogs.length) acc[logDate] = nextLogs;
    return acc;
  }, {});
  saveLocal({ ...data.value, reviewPlans: { ...data.value.reviewPlans, [date]: plans }, reviewLogs });
}

function isItemizedExpanded(taskId: string) {
  return taskId in pinnedExpandedSinkState.value;
}

function toggleItemizedDetails(taskId: string) {
  if (isItemizedExpanded(taskId)) {
    delete pinnedExpandedSinkState.value[taskId];
    return;
  }
  const task = todayTaskRows.value.find(item => item.id === taskId);
  pinnedExpandedSinkState.value[taskId] = Boolean(task?.doneToday);
}

function visibleSubItems(task: Task) {
  const items = pendingSubItems(task);
  return expandedSubItemLists.value[task.id] ? items : items.slice(0, 10);
}

function toggleSubItemList(taskId: string) {
  expandedSubItemLists.value[taskId] = !expandedSubItemLists.value[taskId];
}

function toggleTodaySubItem(task: Task, itemId: string, checked: boolean) {
  const date = todayIso();
  setSubItemCompletion(task, itemId, checked, date);
}

function setSubItemCompletion(task: Task, itemId: string, checked: boolean, date = todayIso()) {
  const logs = data.value.dailyLogs[date] || [];
  const nextSubItems = task.subItems.map((item) => {
    if (item.id !== itemId) return item;
    return checked
      ? { ...item, status: 'done' as const, completedDate: date, round: Math.max(1, item.round || 0) }
      : { ...item, status: 'not_started' as const, completedDate: '' };
  });
  const nextTask = normalizeTask({ ...task, subItems: nextSubItems }, data.value.phases[0]?.id || '');
  const selectedIds = nextSubItems.filter((item) => item.completedDate === date).map((item) => item.id);
  const otherLogs = logs.filter((entry) => !isCurrentTaskProgressLog(task, entry));
  const taskLogs = selectedIds.length > 0 ? [{ taskId: task.id, count: selectedIds.length, subItemIds: selectedIds, ...roundLogMetadata(task) }] : [];
  saveLocal({
    ...data.value,
    tasks: data.value.tasks.map((entry) => entry.id === task.id ? nextTask : entry),
    dailyLogs: {
      ...data.value.dailyLogs,
      [date]: [...otherLogs, ...taskLogs],
    },
  });
}

function undoSubItemCompletion(task: Task, item: SubItem) {
  if (item.completedDate && item.completedDate !== todayIso() && !confirm('确定取消此前已完成的篇目吗？这会同步调整历史完成记录。')) return;
  setSubItemCompletion(task, item.id, false, item.completedDate || todayIso());
}

function updateTodaySubItemFamiliarity(task: Task, itemId: string, familiarity: Familiarity) {
  const date = todayIso();
  const logs = data.value.dailyLogs[date] || [];
  const nextSubItems = task.subItems.map((item) => item.id === itemId ? {
    ...item,
    familiarity,
    status: item.completedDate === date ? 'done' as const : item.status,
  } : item);
  const nextTask = normalizeTask({ ...task, subItems: nextSubItems }, data.value.phases[0]?.id || '');
  saveLocal({
    ...data.value,
    tasks: data.value.tasks.map((entry) => entry.id === task.id ? nextTask : entry),
    dailyLogs: { ...data.value.dailyLogs, [date]: logs },
  });
}

function historicalDoneCount(task: Task) {
  const today = todayIso();
  return task.subItems.filter((item) => item.status === 'done' && item.completedDate !== today).length;
}

function pendingSubItems(task: Task) {
  return task.subItems.filter((item) => item.status !== 'done');
}

function historicalDoneGroups(task: Task) {
  const today = todayIso();
  const groups = task.subItems
    .filter((item) => item.status === 'done' && item.completedDate && item.completedDate !== today)
    .reduce<Record<string, SubItem[]>>((acc, item) => {
      const date = item.completedDate || '';
      acc[date] = [...(acc[date] || []), item];
      return acc;
    }, {});
  return Object.entries(groups)
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([date, items]) => ({ date, items }));
}

function canSaveDiAnswer() {
  return IS_LOCAL_DEV || canEditCloud();
}

async function saveRtsImportToCloud(
  answers: Pick<AnswerEntry, 'id' | 'title' | 'answer' | 'platformRefs'>[],
  reportError: (message: string) => void,
) {
  const ok = enqueue({ kind: 'rts', answers }, crypto.randomUUID());
  if (!ok) reportError('未能暂存，请检查同步状态后重试。');
  return ok;
}

async function saveDiAnswerToCloud(
  entry: AnswerEntry,
  original: AnswerEntry | undefined,
  image: string | null | undefined,
  reportError: (message: string) => void,
) {
  const id = crypto.randomUUID();
  const imageVersion = image ? id : image === null ? undefined : original?.imageVersion;
  const ok = enqueue({ kind: 'di', entry: { ...entry, imageVersion }, original, image }, id);
  if (!ok) reportError('答案可能已变化或无法暂存，请核对当前内容与同步状态。');
  return ok;
}

function openImportModal(taskId: string) {
  importTaskId.value = taskId;
  importText.value = '';
}

function closeImportModal() {
  importTaskId.value = '';
  importText.value = '';
}

function applyImportSubItems() {
  const taskId = importTaskId.value;
  const titles = importText.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!taskId || titles.length === 0) {
    closeImportModal();
    return;
  }
  updateTaskSubItems(taskId, (items) => [
    ...items,
    ...titles.map((title) => normalizeSubItem({ title, status: 'not_started', familiarity: '生', round: 0 })),
  ]);
  closeImportModal();
}

function buildTodayTargetSnapshot(overrides = data.value.settings.dayTypeOverrides) {
  const date = currentDate.value;
  return todayTasks.value.reduce<Record<string, number>>((acc, task) => {
    const targetPhase = schedule.value.find((item) => item.id === task.phaseId);
    acc[task.id] = taskTargetForDate(task, targetPhase, date, manualTaskCompletedToday(task), overrides);
    return acc;
  }, {});
}

function sameTargetSnapshot(a: Record<string, number> = {}, b: Record<string, number> = {}) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((key) => Number(a[key] || 0) === Number(b[key] || 0));
}

function refreshTodayTargets(options: { markDirty?: boolean; scheduleSync?: boolean } = {}) {
  const date = todayIso();
  const nextTargets = buildTodayTargetSnapshot();
  const currentTargets = data.value.dailyTargets?.[date] || {};
  if (sameTargetSnapshot(currentTargets, nextTargets)) return;
  saveLocal({
    ...data.value,
    dailyTargets: {
      ...(data.value.dailyTargets || {}),
      [date]: nextTargets,
    },
  }, options);
}

function ensureTodayTargetSnapshot() {
  const date = todayIso();
  const currentTargets = data.value.dailyTargets?.[date];
  const latestTargets = buildTodayTargetSnapshot();
  const nextTargets = { ...currentTargets };
  let changed = !currentTargets;
  for (const task of todayTasks.value) {
    const hasSavedTarget = Object.prototype.hasOwnProperty.call(nextTargets, task.id);
    if (!hasSavedTarget || currentTaskCompletedToday(task) <= 0) {
      const latestTarget = latestTargets[task.id] || 0;
      if (!hasSavedTarget || nextTargets[task.id] !== latestTarget) {
        nextTargets[task.id] = latestTarget;
        changed = true;
      }
    }
  }
  if (!changed) return;
  saveLocal({
    ...data.value,
    dailyTargets: {
      ...(data.value.dailyTargets || {}),
      [date]: nextTargets,
    },
  });
}

function plannedDailyTarget(task: Task, targetPhase?: PhaseSchedule) {
  if (!targetPhase) return 0;
  const taskStart = task.startDate || targetPhase.startDate;
  const startDate = todayIso() > taskStart ? todayIso() : taskStart;
  return taskSuggestion(task, targetPhase, startDate, data.value.settings.dayTypeOverrides);
}

function manualTaskCompletedToday(task: Task) {
  const completed = todayLogByTask.value[task.id] || 0;
  if (!task.roundModeEnabled) return completed;
  const earlierRounds = todayLogs.value.reduce((sum, log) => {
    if (log.taskId !== task.id || (log.progressCycle || 0) !== (task.progressCycle || 0)
      || log.roundCycle !== task.roundCycle || isCurrentTaskProgressLog(task, log)) return sum;
    return sum + (log.count ?? log.amount ?? 0);
  }, 0);
  return completed + Math.max(0, earlierRounds);
}

function currentTaskCompletedToday(task: Task) {
  return isTaskManualDailyAmount(task) ? manualTaskCompletedToday(task) : todayLogByTask.value[task.id] || 0;
}

function currentTaskDailyTarget(task: Task) {
  const targetPhase = schedule.value.find((item) => item.id === task.phaseId);
  if (isTaskManualDailyAmount(task)) {
    return taskTargetForDate(task, targetPhase, currentDate.value, manualTaskCompletedToday(task), data.value.settings.dayTypeOverrides);
  }
  const scope = taskScheduleScope(task);
  if ((scope === 'weekday' || scope === 'weekend') && effectiveTodayDayType.value !== scope) {
    return 0;
  }
  return todayFrozenTargetByTask.value[task.id] ?? todayDynamicTargetByTask.value[task.id] ?? 0;
}

function toggleTodayDayTypeOverride() {
  const date = currentDate.value;
  if (!IS_LOCAL_DEV && cloudLoadedDate !== date) {
    void loadCloudProgress();
    return;
  }
  const nextOverrides: Record<string, DayScheduleType> = { ...(data.value.settings.dayTypeOverrides || {}) };
  if (hasTodayDayTypeOverride.value) {
    delete nextOverrides[date];
  } else {
    nextOverrides[date] = naturalTodayDayType.value === 'weekend' ? 'weekday' : 'weekend';
  }
  const normalizedOverrides = Object.keys(nextOverrides).length ? nextOverrides : undefined;
  const nextSettings = {
    ...data.value.settings,
    ...(normalizedOverrides ? { dayTypeOverrides: normalizedOverrides } : { dayTypeOverrides: undefined }),
  };
  if (!normalizedOverrides) delete nextSettings.dayTypeOverrides;
  const nextTargets = buildTodayTargetSnapshot(normalizedOverrides);
  saveLocal({
    ...data.value,
    settings: nextSettings,
    dailyTargets: {
      ...(data.value.dailyTargets || {}),
      [date]: nextTargets,
    },
  });
}

function selectDailyAmountScope(scope: TaskScheduleScope) {
  if (dailyAmountTask.value?.roundModeEnabled && scope === 'weekend') return;
  dailyAmountScope.value = scope;
  if (scope === 'split') {
    dailyAmountMode.value = 'manual';
    if (dailyWeekdayInput.value === '' && parsedDailyAmount.value !== undefined) {
      dailyWeekdayInput.value = parsedDailyAmount.value;
    }
    if (dailyWeekendInput.value === '' && parsedDailyAmount.value !== undefined) {
      dailyWeekendInput.value = parsedDailyAmount.value;
    }
  }
}

function openDailyAmountDialog(task: Task) {
  const scope = taskScheduleScope(task);
  dailyAmountTaskId.value = task.id;
  dailyAmountScope.value = scope;
  dailyAmountMode.value = scope === 'split' || isTaskManualDailyAmount(task) ? 'manual' : 'auto';
  dailyAmountInput.value = task.manualDailyAmount ?? '';
  dailyWeekdayInput.value = task.manualWeekdayAmount ?? task.manualDailyAmount ?? '';
  dailyWeekendInput.value = task.manualWeekendAmount ?? task.manualDailyAmount ?? '';
  dailyAmountError.value = '';
  void nextTick(() => dailyAmountDialog.value?.showModal());
}

function saveDailyAmount() {
  const task = dailyAmountTask.value;
  const targetPhase = dailyAmountPhase.value;
  if (!task || !targetPhase || !dailyAmountFormValid.value) return;
  const scope: TaskScheduleScope = task.roundModeEnabled && dailyAmountScope.value === 'weekend' ? 'all' : dailyAmountScope.value;
  const nextScope: TaskScheduleScope | undefined = scope === 'all' ? undefined : scope;
  const nextManualDaily = scope !== 'split' && dailyAmountMode.value === 'manual' ? parsedDailyAmount.value : undefined;
  const nextWeekday = scope === 'split' ? parsedDailyWeekday.value : undefined;
  const nextWeekend = scope === 'split' ? parsedDailyWeekend.value : undefined;
  if (
    nextScope === (taskScheduleScope(task) === 'all' ? undefined : taskScheduleScope(task))
    && nextManualDaily === task.manualDailyAmount
    && nextWeekday === task.manualWeekdayAmount
    && nextWeekend === task.manualWeekendAmount
  ) {
    dailyAmountDialog.value?.close();
    return;
  }
  const date = todayIso();
  if (!IS_LOCAL_DEV && cloudLoadedDate !== date) {
    void loadCloudProgress();
    dailyAmountError.value = '请等云端进度读取完成，再保存每日题量。';
    return;
  }
  const updatedTask: Task = {
    ...task,
    scheduleScope: nextScope,
    manualDailyAmount: nextManualDaily,
    manualWeekdayAmount: nextWeekday,
    manualWeekendAmount: nextWeekend,
  };
  if (!updatedTask.scheduleScope) delete updatedTask.scheduleScope;
  if (updatedTask.manualWeekdayAmount === undefined) delete updatedTask.manualWeekdayAmount;
  if (updatedTask.manualWeekendAmount === undefined) delete updatedTask.manualWeekendAmount;

  const dailyTargets = { ...data.value.dailyTargets };
  if (todayTasks.value.some((item) => item.id === task.id)) {
    const target = taskTargetForDate(updatedTask, targetPhase, date, manualTaskCompletedToday(updatedTask), data.value.settings.dayTypeOverrides);
    dailyTargets[date] = { ...dailyTargets[date], [task.id]: target };
  }
  const tasks = data.value.tasks.map((item) => item.id === task.id ? updatedTask : item);
  if (saveLocal({ ...data.value, tasks, dailyTargets })) dailyAmountDialog.value?.close();
  else dailyAmountError.value = '进度暂时无法保存，请查看页面上的同步状态后重试。';
}

function formatForecastDate(date: string, full = false) {
  const [year, month, day] = date.split('-');
  const showYear = full || year !== currentDate.value.slice(0, 4);
  return `${showYear ? `${year}年` : ''}${Number(month)}月${Number(day)}日`;
}

function addDays(iso: string, days: number) {
  const date = new Date(`${iso}T00:00:00`);
  date.setDate(date.getDate() + days);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function studyTimeEntriesFromData(source: StudyData) {
  return normalizeStudyTimeEntries(source.studyTimeEntries, source.timeLogs);
}

function taskTypeColor(type: string, fallbackIndex = 0) {
  const key = type.toUpperCase();
  const colors: Record<string, string> = {
    RA: '#D65C62',
    RS: '#D95F87',
    WE: '#D87945',
    SWT: '#E0913A',
    WFD: '#D5A42F',
    SGD: '#A8A43C',
    RL: '#4AA66D',
    FIB: '#33A88A',
    'FIB-L': '#38AA86',
    'FIB-R': '#279E9A',
    'FIB-RW': '#2A93B8',
    HIW: '#3C82C4',
    ASQ: '#5C6FD3',
    RP: '#7D63C8',
    DI: '#A965C8',
    RTS: '#C65D9E',
    SST: '#CF5F79',
  };
  return colors[key] || ['#D65C62', '#D87945', '#D5A42F', '#4AA66D', '#279E9A', '#3C82C4', '#7D63C8', '#C65D9E'][fallbackIndex % 8];
}

function taskTypeSoftColor(type: string, fallbackIndex = 0) {
  const key = type.toUpperCase();
  const colors: Record<string, string> = {
    RA: '#fff0f0',
    RS: '#fff0f5',
    WE: '#fff2e8',
    SWT: '#fff4df',
    WFD: '#fff8dc',
    SGD: '#f8f7dd',
    RL: '#ecf8ef',
    FIB: '#e9f8f3',
    'FIB-L': '#e9f8f2',
    'FIB-R': '#e6f8f6',
    'FIB-RW': '#e7f5fa',
    HIW: '#eaf3fb',
    ASQ: '#eef1ff',
    RP: '#f2effb',
    DI: '#f7effb',
    RTS: '#fff0f8',
    SST: '#fff0f3',
  };
  return colors[key] || ['#fff0f0', '#fff2e8', '#fff8dc', '#ecf8ef', '#e6f8f6', '#eaf3fb', '#f2effb', '#fff0f8'][fallbackIndex % 8];
}

function taskAccentByName(name: string, fallbackIndex = 0) {
  return taskTypeColor(taskInitials(name), fallbackIndex);
}

function taskSoftColor(name: string, fallbackIndex = 0) {
  return taskTypeSoftColor(taskInitials(name), fallbackIndex);
}

function taskAccent(index: number) {
  return ['#7A77B9', '#EA7186', '#F2C76E', '#BD9DEA', '#8d8386'][index % 5];
}

function phaseAccent(index: number) {
  return ['#7A77B9', '#EA7186', '#F2C76E', '#BD9DEA'][index % 4];
}

function subItemStatusLabel(status: SubItemStatus) {
  return subItemStatusOptions.find((item) => item.value === status)?.label || '未开始';
}

function itemizedDoneCount(task: Task) {
  return task.subItems.filter((item) => item.status === 'done').length;
}

function todayDoneItems(task: Task) {
  const today = todayIso();
  return task.subItems.filter((item) => item.status === 'done' && item.completedDate === today);
}

function selectedItemTitles(task: Task) {
  const items = todayDoneItems(task);
  return items.length ? items.map((item) => item.title.split(' - ')[0]).join('、') : '暂无';
}

function taskDisplayName(task: Task) {
  const frequencyLabel = formatTaskFrequencies(task);
  return task.name.includes(frequencyLabel) ? task.name : `${task.name} ${frequencyLabel}`;
}

const settingsCallbacks = {
  saveLocal, toggleMockExam, refreshTodayTargets, restartSingleTask, restartStudyPlan, restartRoundCycle,
  openRoundSetup, openRoundAdvance, openRoundTargetDialog, openDailyAmountDialog, openPassDialog,
  openPlatformSwitchModal, openRestoreTaskModal, openImportModal, updateTaskSubItems,
  isTaskCompletedOverall, taskCompletionDate, taskSummaryTarget, taskSummaryCompleted, taskDisplayName,
  taskPriorityScore, taskPriorityRank, roundStageClass, roundStageLabel, manualTaskCompletedToday,
  plannedDailyTarget, formatForecastDate,
};
</script>

<template>
  <main>
    <FloatingTimer
      ref="floatingTimer"
      :mode="floatingMode"
      :accent="floatingMode === 'pomodoro'
        ? taskAccentByName(runningPomodoro?.name || lastPomodoroName)
        : (runningTimer?.type === 'mock' ? '#C23B5B' : taskAccentByName(runningTimer?.name || lastTimerName))"
      :name="floatingMode === 'pomodoro'
        ? (runningPomodoro?.name || lastPomodoroName)
        : (runningTimer?.name || lastTimerName)"
      :seconds="floatingMode === 'pomodoro'
        ? formatPomodoroClock(runningPomodoro ? pomodoroRemainingSeconds : lastPomodoroSeconds)
        : formatTimerDisplay(runningTimer?.pendingEntry?.durationSeconds ?? (runningTimer ? currentTimerSeconds() : lastTimerSeconds))"
      :paused="floatingMode === 'pomodoro' ? (runningPomodoro?.paused ?? true) : (runningTimer?.paused ?? true)"
      :active="floatingMode === 'pomodoro' ? Boolean(runningPomodoro) : Boolean(runningTimer)"
      :pending="floatingMode === 'pomodoro' ? false : Boolean(runningTimer?.pendingEntry)"
      :saving="false"
      :message="floatingMode === 'pomodoro' ? pomodoroSaveMessage : timerSaveMessage"
      :stage="runningPomodoro?.stage"
      :complete="floatingMode === 'pomodoro' ? isPomodoroComplete() : false"
      :focus-saved="runningPomodoro?.focusSaved ?? false"
      :progress-percent="pomodoroFloatingProgressPercent"
      :subtitle="pomodoroFloatingSubtitle"
      :round-count="runningPomodoro?.roundCount ?? 1"
      :saved-result="lastPomodoroSaved"
      :can-restart="Boolean(lastPomodoroTarget)"
      @tick="handleFloatingTick"
      @toggle="handleFloatingToggle"
      @save="handleFloatingSave"
      @cancel="handleFloatingCancel"
      @continue-next="continueNextPomodoroRound"
      @restart-last="restartLastPomodoroFromFloating"
      @open-main="openPomodoroMainFromFloating"
      @finish-break="finishPomodoroBreak"
    />
    <header class="topbar">
      <div class="brand">
        <span class="brand-mark"><img src="/favicon.svg" alt="" /></span>
        <div>
          <h1>计划进度</h1>
          <p>备考计划管理器</p>
        </div>
      </div>
      <nav>
        <button
          v-for="item in sidebarItems"
          :key="item.label"
          :class="{ active: tab === item.key }"
          type="button"
          @click="tab = item.key"
        >
          <component :is="item.icon" :size="17" :stroke-width="2" aria-hidden="true" />
          <span>{{ item.label }}</span>
        </button>
      </nav>
      <button type="button" class="cloud-save-status" :class="saveStatusClass" @click="syncDialog?.showModal()" aria-haspopup="dialog">
        <span class="cloud-save-dot" aria-hidden="true"></span>
        <div>
          <strong>{{ saveStatusText }}</strong>
          <p>{{ syncStatusDetail }}</p>
        </div>
      </button>
      <div class="sidebar-note">
        <strong>今日格言</strong>
        <p>{{ todayMotto }}</p>
      </div>
    </header>

    <div v-if="!IS_LOCAL_DEV && appPassword && (!hasCheckedCloudBaseline || isCloudLoading || recoveryDraftAvailable)" class="cloud-refresh-guard" role="status" aria-live="polite">
      <div>
        <span v-if="isCloudLoading" class="cloud-refresh-spinner" aria-hidden="true"></span>
        <strong>{{ !online ? '网络已断开' : isCloudLoading ? '正在加载最新进度' : recoveryDraftAvailable ? '有未保存的本机记录' : cloudLoadError ? '读取失败' : '正在加载最新进度' }}</strong>
        <p>{{ !online ? '联网后会先核对云端进度，再继续同步。' : storageError || (recoveryDraftAvailable ? recoveryDraftMessage : '从云端读取最新数据后即可编辑。') }}</p>
        <button v-if="queue.length" type="button" @click="syncDialog?.showModal()">查看待同步记录</button>
        <button v-if="recoveryDraftCanRetry" type="button" @click="retryUnsavedDraft">重试保存本机记录</button>
        <button v-if="recoveryDraftAvailable" type="button" @click="downloadUnsavedDraft">下载备份</button>
        <button v-if="recoveryDraftAvailable" type="button" @click="dismissUnsavedDraft">放弃本机记录，使用云端进度</button>
        <button v-if="!hasCheckedCloudBaseline && !isCloudLoading && (cloudLoadError || recoveryDraftAvailable)" type="button" @click="loadCloudProgress">重新读取云端</button>
      </div>
    </div>

    <dialog ref="syncDialog" class="sync-details" aria-label="同步详情" @click.self="syncDialog?.close()">
      <section>
        <header><h2>同步详情</h2><button type="button" aria-label="关闭" @click="syncDialog?.close()"><X :size="18" /></button></header>
        <p>{{ storageError || syncStatusDetail }}</p>
        <p v-if="!queue.length && !storageError">当前没有待同步记录</p>
        <article v-for="row in queue" :key="row.id">
          <strong>{{ row.label }}</strong>
          <small>{{ new Date(row.created).toLocaleString('zh-CN', { hour12: false }) }} · {{ row.review || (row.error ? row.error + '，已尝试 ' + row.attempts + ' 次' : '待确认') }}</small>
          <details v-if="row.review">
            <summary>查看本机操作</summary>
            <pre>{{ JSON.stringify(row.op, (key, value) => key === 'image' && value ? '图片已随记录保存' : value, 2) }}</pre>
          </details>
          <div>
            <button type="button" @click="downloadPending(row)">下载记录</button>
            <button v-if="row.review" type="button" @click="dismissPending(row)">已核对，移除</button>
          </div>
        </article>
        <button v-if="isDirty || storageError" class="primary" type="button" :disabled="!online || isCloudLoading || isCloudSaving" @click="retryQueue">重新核对并同步</button>
      </section>
    </dialog>
    <RecallPage v-show="tab === 'recall'" :data="data" :active="tab === 'recall'" :today-task-ids="activeTodayTaskRows.map(task => task.id)" :save-progress="saveLocal" :review-target="recallReviewTarget" @advance-review="advanceRecallReview" @return-review="tab = 'today'" />
    <ShadowingPage
      v-show="tab === 'shadowing'"
      :active="tab === 'shadowing'"
      :data="data"
      :today-task-ids="activeTodayTaskRows.map(task => task.id)"
      :save-progress="saveLocal"
      :app-password="appPassword"
      :pending-images="pendingImages"
      :target="shadowingTarget"
    />

    <section v-if="tab === 'today'" class="page dashboard-page">
      <section class="dashboard-card today-card">
        <div class="dashboard-title">
          <div>
            <h2>今日任务</h2>
            <p class="today-schedule-subtitle">
              <span>{{ currentDate }} · {{ todayWeekdayLabel }}（{{ effectiveTodayDayType === 'weekend' ? '周末节奏' : '工作日节奏' }}{{ hasTodayDayTypeOverride ? ' · 已临时切换' : '' }}）</span>
              <button
                class="today-day-override-button"
                :class="{ 'is-overridden': hasTodayDayTypeOverride }"
                type="button"
                @click="toggleTodayDayTypeOverride"
              >
                {{ hasTodayDayTypeOverride
                  ? `恢复默认（${naturalTodayDayType === 'weekend' ? '周末' : '工作日'}）`
                  : `放假/调休：今天按${naturalTodayDayType === 'weekend' ? '工作日' : '周末'}练` }}
              </button>
            </p>
          </div>
          <div class="dashboard-title-actions">
            <button class="soft-button" type="button" @click="tab = 'settings'">修改计划</button>
            <button class="primary-action" type="button" @click="tab = 'settings'">更新完成进度</button>
          </div>
        </div>

        <div class="today-overview">
          <article v-if="activePhaseProgress" class="plan-summary">
            <div class="plan-metrics">
              <div class="plan-caption">
                <strong>{{ activePhaseProgress.name }}</strong><span>{{ activePhaseProgress.status }}</span>
                <small>{{ data.settings.startDate }} ~ {{ data.settings.deadline }}</small>
              </div>
              <div class="task-numbers"><span>总题量 <strong>{{ activePhaseProgress.done }} / {{ activePhaseProgress.target }}</strong></span><b>{{ activePhaseProgress.percent }}%</b></div>
              <div class="task-line"><i :style="{ width: activePhaseProgress.percent + '%' }" /></div>
              <small v-if="previousCompletedPlan">上一轮计划 {{ previousCompletedPlan.startDate }} ~ {{ previousCompletedPlan.endDate }} · 已完成 {{ previousCompletedPlan.done }} 题</small>
            </div>
            <div class="exam-countdown">
              <Hourglass :size="40" />
              <div>
                <span>{{ todayIso() > data.settings.deadline ? '考试日期已过' : '距考试还有' }}</span>
                <div><strong>{{ daysUntil(data.settings.deadline) }}</strong> 天</div>
                <span>已学 {{ activePhaseProgress.days - activePhaseProgress.remainingDays }} / {{ activePhaseProgress.days }} 天</span>
              </div>
            </div>
          </article>
          <article class="mock-summary">
            <template v-if="featuredMockExam">
              <time :datetime="featuredMockExam.date">{{ Number(featuredMockExam.date.slice(5, 7)) }}月<strong>{{ featuredMockExam.date.slice(8) }}</strong></time>
              <div>
                最近一次模考 <span>{{ daysUntil(featuredMockExam.date) ? '还有 ' + daysUntil(featuredMockExam.date) + ' 天' : '今天' }}</span>
                <strong :title="featuredMockExam.name">{{ featuredMockExam.name }}</strong>
                <small>{{ featuredMockExam.date }} · 已排期共 {{ overviewMockExams.length }} 场</small>
              </div>
            </template>
            <template v-else>
              <CalendarDays :size="26" />
              <div><strong>{{ overviewMockExams.length ? '暂无待考模考' : '尚未安排模考' }}</strong><small>前往计划设置添加模考日期</small></div>
            </template>
            <button type="button" @click="tab = 'settings'">管理</button>
          </article>
        </div>

        <section v-if="todayMockExams.length" class="mock-day-panel">
          <div><span>今日模考安排</span><h3>{{ todayMockExams.map((exam) => exam.name).join('、') }}</h3><p>模考与常规学习可以并行安排，完成状态不会影响今日任务量。</p></div>
          <div class="mock-day-actions">
            <template v-for="exam in todayMockExams" :key="exam.id">
              <button class="timer-entry-button" :class="{ 'is-running': isTimerRunning('mock', exam.id), 'is-paused': isTimerPaused('mock', exam.id) }" type="button" @click="openTimer('mock', exam.id, exam.name)">{{ timerEntryLabel('mock', exam.id) }}</button>
              <button class="mock-complete-button" :class="{ completed: exam.completed }" type="button" @click="toggleMockExam(exam.phaseId, exam.id)"><Sparkles :size="17" />{{ exam.completed ? '模考已完成' : '标记模考完成' }}</button>
            </template>
          </div>
        </section>
        <section v-if="detachedMockTimer" class="mock-day-panel">
          <div><span>未保存的模考计时</span><h3>{{ detachedMockTimer.name }}</h3></div>
          <div class="mock-day-actions">
            <button class="timer-entry-button" type="button" @click="showTimerModal = true">查看计时</button>
          </div>
        </section>
        <section v-if="detachedPomodoro" class="mock-day-panel">
          <div><span>进行中的番茄钟</span><h3>🍅 {{ detachedPomodoro.name }} · {{ formatPomodoroClock(pomodoroRemainingSeconds) }}</h3></div>
          <div class="mock-day-actions">
            <button class="timer-entry-button" type="button" @click="openPomodoro()">查看番茄钟</button>
          </div>
        </section>

        <section v-if="todayEstimateSummary.rows.length" class="today-estimate-card" aria-label="今日预计专注时长">
          <div class="today-estimate-bar">
            <div class="today-estimate-metrics">
              <div class="today-estimate-primary">
                <span class="today-estimate-icon" aria-hidden="true">🍅</span>
                <div>
                  <span class="today-estimate-label">今日预计专注</span>
                  <strong class="today-estimate-value">约 {{ formatEstimateMinutes(todayEstimateSummary.totalMinutes) }}</strong>
                </div>
              </div>
              <span class="today-estimate-sep" aria-hidden="true" />
              <div
                class="today-estimate-stat"
                :title="todayEstimateSummary.totalReviewActualMinutes > 0
                  ? `主任务 ${formatEstimateMinutes(todayEstimateSummary.totalMainActualMinutes)} + 复习 ${formatEstimateMinutes(todayEstimateSummary.totalReviewActualMinutes)}`
                  : `今日主任务已计时 ${formatEstimateMinutes(todayEstimateSummary.totalMainActualMinutes)}`"
              >
                <span class="today-estimate-label">今日已计时</span>
                <div class="today-estimate-stat-row">
                  <strong class="today-estimate-actual">{{ formatEstimateMinutes(todayEstimateSummary.totalActualMinutes) }}</strong>
                  <span
                    v-if="todayEstimateSummary.totalReviewActualMinutes > 0"
                    class="today-estimate-review-chip"
                  >含复习 {{ formatEstimateMinutes(todayEstimateSummary.totalReviewActualMinutes) }}</span>
                  <span
                    v-if="todayEstimateSummary.paceDiffMinutes !== null"
                    class="today-estimate-pace"
                    :class="todayEstimateSummary.paceDiffMinutes < 0 ? 'is-early' : todayEstimateSummary.paceDiffMinutes > 0 ? 'is-overtime' : 'is-ontrack'"
                  >
                    {{ todayEstimateSummary.paceDiffMinutes < 0
                      ? `提前 ${formatEstimateMinutes(-todayEstimateSummary.paceDiffMinutes)}`
                      : todayEstimateSummary.paceDiffMinutes > 0
                        ? `超时 +${formatEstimateMinutes(todayEstimateSummary.paceDiffMinutes)}`
                        : '刚好按预估' }}
                  </span>
                </div>
              </div>
              <span class="today-estimate-sep" aria-hidden="true" />
              <div class="today-estimate-stat">
                <span class="today-estimate-label">预计还剩</span>
                <strong class="today-estimate-remain" :class="{ 'is-done': todayEstimateSummary.totalRemainingMinutes === 0 }">
                  {{ todayEstimateSummary.totalRemainingMinutes === 0 ? '已全部达成' : `约 ${formatEstimateMinutes(todayEstimateSummary.totalRemainingMinutes)}` }}
                </strong>
              </div>
              <span class="today-estimate-sep" aria-hidden="true" />
              <div
                class="today-estimate-stat"
                :title="`非口语 ${todayEstimateSummary.nonSpeakingCount} 项 · 剩余约 ${formatEstimateMinutes(todayEstimateSummary.nonSpeakingRemainingMinutes)}`"
              >
                <span class="today-estimate-label today-estimate-label-with-dot">
                  <i class="today-estimate-dot is-other" aria-hidden="true" />非口语预计
                </span>
                <strong class="today-estimate-group-value is-other">
                  {{ todayEstimateSummary.nonSpeakingMinutes > 0 ? `约 ${formatEstimateMinutes(todayEstimateSummary.nonSpeakingMinutes)}` : '0分' }}
                </strong>
              </div>
              <span class="today-estimate-sep" aria-hidden="true" />
              <div
                class="today-estimate-stat"
                :title="`口语 ${todayEstimateSummary.speakingCount} 项 · 剩余约 ${formatEstimateMinutes(todayEstimateSummary.speakingRemainingMinutes)}`"
              >
                <span class="today-estimate-label today-estimate-label-with-dot">
                  <i class="today-estimate-dot is-speaking" aria-hidden="true" />口语预计
                </span>
                <strong class="today-estimate-group-value is-speaking">
                  {{ todayEstimateSummary.speakingMinutes > 0 ? `约 ${formatEstimateMinutes(todayEstimateSummary.speakingMinutes)}` : '0分' }}
                </strong>
              </div>
            </div>

            <div class="today-estimate-right">
              <div class="today-estimate-progress">
                <div class="today-estimate-progress-top">
                  <span>覆盖 {{ todayEstimateSummary.rows.length }} 项任务</span>
                  <strong>{{ todayEstimateSummary.donePercent }}%</strong>
                </div>
                <div class="today-estimate-track" aria-hidden="true">
                  <i :class="{ 'is-done': todayEstimateSummary.donePercent >= 100 }" :style="{ width: `${todayEstimateSummary.donePercent}%` }" />
                </div>
              </div>
              <button
                type="button"
                class="today-estimate-toggle"
                :aria-expanded="todayEstimateExpanded"
                @click="todayEstimateExpanded = !todayEstimateExpanded"
              >
                <span>{{ todayEstimateExpanded ? '收起明细' : '查看明细' }}</span>
                <ChevronDown class="today-estimate-chevron" :class="{ 'is-open': todayEstimateExpanded }" :size="14" :stroke-width="2.2" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div v-if="todayEstimateExpanded" class="today-estimate-details">
            <div class="today-estimate-rows">
              <div
                v-for="row in todayEstimateSummary.rows"
                :key="row.task.id"
                class="today-estimate-row"
                :class="{ 'is-done': row.task.doneToday }"
              >
                <div class="today-estimate-row-left">
                  <b class="today-estimate-code" :style="{ background: row.task.accent }">{{ row.task.initials }}</b>
                  <span class="today-estimate-formula">{{ row.estimate.formula }}</span>
                  <span v-if="row.estimate.isDefault" class="today-estimate-default-chip">默认估算</span>
                  <strong class="today-estimate-eq">= {{ formatEstimateMinutes(row.estimate.minutes) }}</strong>
                </div>
                <div class="today-estimate-row-right">
                  <span class="today-estimate-row-progress">进度 {{ row.task.todayCompleted }}/{{ row.task.dailyTarget }}{{ row.unit }}</span>
                  <span class="today-estimate-row-actual">实记 {{ formatEstimateMinutes(row.actualMinutes) }}</span>
                  <span
                    v-if="row.paceDiffMinutes !== null && row.paceDiffMinutes !== 0"
                    class="today-estimate-mini-pace"
                    :class="row.paceDiffMinutes < 0 ? 'is-early' : 'is-overtime'"
                  >
                    {{ row.paceDiffMinutes < 0 ? `省 ${formatEstimateMinutes(-row.paceDiffMinutes)}` : `+${formatEstimateMinutes(row.paceDiffMinutes)}` }}
                  </span>
                  <span class="today-estimate-row-remain" :class="{ 'is-done': row.task.doneToday }">
                    {{ row.task.doneToday ? '✓ 已达标' : `剩约 ${formatEstimateMinutes(row.remainingMinutes)}` }}
                  </span>
                  <button type="button" class="today-estimate-edit-link" @click="openEstimateSettingsForTask(row.task)">修改</button>
                </div>
              </div>
            </div>
            <div class="today-estimate-foot">
              <span>纯专注预估合计约 {{ formatEstimateMinutes(todayEstimateSummary.totalMinutes) }}（不含番茄间休息；含休息约 {{ formatEstimateMinutes(todayEstimateSummary.totalMinutes + todayEstimateSummary.totalBreakMinutes) }}）</span>
              <button type="button" class="today-estimate-settings-link" @click="tab = 'settings'">去计划设置调整预估 →</button>
            </div>
          </div>
        </section>

        <section v-for="group in todayTaskGroups" :key="group.key" class="today-task-group" :class="`today-task-group-${group.key}`" :aria-labelledby="`today-task-group-${group.key}-title`">
          <div class="today-task-group-heading">
            <div>
              <h3 :id="`today-task-group-${group.key}-title`">{{ group.title }}</h3>
              <p>{{ group.rows.length }} 项任务</p>
            </div>
            <div v-if="group.rows.length" class="today-task-group-summary">
              <span>今日进度 {{ group.completed }} / {{ group.target }} 题/篇</span>
              <div class="today-task-group-completion">
                <span class="task-completion-segments" role="img" :aria-label="`已完成 ${group.completedTasks} / ${group.rows.length} 项`">
                  <i v-for="task in group.rows" :key="task.id" :class="{ 'is-complete': task.doneToday }" />
                </span>
                <span>已完成 {{ group.completedTasks }} / {{ group.rows.length }} 项</span>
              </div>
            </div>
          </div>
          <div v-if="group.rows.length" class="task-stream">
            <article v-for="task in group.rows" :key="task.id" class="study-task"
              :class="{
                achieved: task.doneToday && task.todayStatus !== '超额完成',
                extra: task.todayStatus === '超额完成',
                overdue: !task.doneToday && task.todayStatus === '已超时'
              }"
              :style="{ '--accent': task.accent }">
              <div class="task-grid">
                <span class="task-accent-bar" aria-hidden="true" />
                <div class="task-identity">
                  <div>
                    <b :style="{ color: '#ffffff', background: task.accent }">{{ task.initials }}</b>
                    <strong :title="taskDisplayName(task)">{{ taskCardTitle(task) }}</strong>
                    <span v-if="task.scheduleChipLabel" class="schedule-chip" :class="`is-${task.scheduleScope}`">
                      <template v-if="task.scheduleScope === 'split'">
                        <span class="schedule-weekday-part">工{{ task.scheduleWeekdayAmount }}</span>
                        <span class="schedule-split-dot" aria-hidden="true">·</span>
                        <span class="schedule-weekend-part">末{{ task.scheduleWeekendAmount }}</span>
                      </template>
                      <template v-else>{{ task.scheduleChipLabel }}</template>
                    </span>
                  </div>
                  <small>
                    <span class="today-platform-tag" :class="answerPlatformTagClass(task.platform)">{{ task.platform }}</span>
                    <b v-if="task.roundModeEnabled" class="round-chip" :class="roundStageClass(task)">{{ roundStageLabel(task) }}</b>
                    <b v-else-if="task.repeatCount > 1" class="round-chip">第 {{ task.currentRound }} / {{ task.repeatCount }} 遍</b>
                    <b v-if="task.trackingMode === 'itemized'" class="itemized-tag"><BookOpen :size="11" :stroke-width="2.2" aria-hidden="true" />背诵型</b>
                  </small>
                </div>
                <div class="task-status-col">
                  <span v-if="task.todayStatus === '超额完成'" class="task-status-badge is-extra">
                    <Sparkles :size="13" :stroke-width="2.2" aria-hidden="true" />超额完成
                  </span>
                  <span v-else-if="!task.doneToday && task.todayStatus === '已超时'" class="task-status-badge is-overdue">
                    <CircleAlert :size="13" :stroke-width="2.2" aria-hidden="true" />已超时
                  </span>
                  <span v-else-if="task.doneToday" class="task-status-badge is-done">
                    <Check :size="13" :stroke-width="2.6" aria-hidden="true" />达成
                  </span>
                  <span v-else class="task-status-badge is-todo"><i aria-hidden="true" />待完成</span>
                </div>
                <div class="task-timer-group">
                  <button class="task-clock" type="button" :class="{ running: isTimerRunning('task', task.id), recorded: savedTimeSeconds('task', task.id) > 0, paused: isTimerPaused('task', task.id) }"
                    :title="timerEntryLabel('task', task.id) + ' · 今日已保存 ' + formatDurationText(savedTimeSeconds('task', task.id))" @click="openTimer('task', task.id, taskDisplayName(task))">
                    <i v-if="isTimerRunning('task', task.id)" /><Play v-else :size="11" fill="currentColor" />{{ taskTimerLabel(task.id) }}
                  </button>
                  <button
                    class="task-pomodoro-btn"
                    type="button"
                    :class="{
                      'is-active': isPomodoroActiveForTask(task.id),
                      'is-running': isPomodoroRunningForTask(task.id),
                      'is-break': isPomodoroBreakForTask(task.id),
                      'is-paused': isPomodoroPausedForTask(task.id),
                    }"
                    :title="pomodoroCardTooltip(task)"
                    :aria-label="pomodoroCardTooltip(task)"
                    @click="openPomodoro(task)"
                  >
                    <span class="task-pomodoro-icon" aria-hidden="true">🍅</span>
                    <span v-if="isPomodoroActiveForTask(task.id)" class="task-pomodoro-time">{{ pomodoroCardBadgeLabel(task.id) }}</span>
                  </button>
                </div>
                <div class="task-daily">
                  <div class="task-ring">
                    <svg viewBox="0 0 40 40" width="40" height="40" fill="none" stroke-width="3.6" aria-hidden="true">
                      <circle cx="20" cy="20" r="16" stroke="#EFEBF5" />
                      <circle cx="20" cy="20" r="16" pathLength="100" :stroke-dasharray="Math.min(100, task.todayPercent) + ' 100'" stroke="currentColor" stroke-linecap="round" transform="rotate(-90 20 20)" v-if="task.todayPercent > 0" />
                    </svg>
                    <Check v-if="task.doneToday" :size="18" /><b v-else>{{ task.todayPercent }}%</b>
                  </div>
                  <div>
                    <strong>{{ task.todayCompleted }}</strong> / {{ task.dailyTarget }} {{ task.trackingMode === 'itemized' ? '篇' : '题' }}
                    <small v-if="task.todayStatus === '超额完成'">超出目标 +{{ task.todayCompleted - task.dailyTarget }} {{ task.trackingMode === 'itemized' ? '篇' : '题' }}</small>
                    <small v-else>{{ task.doneToday ? '今日目标已完成' : '剩余 ' + task.remainingToday + (task.trackingMode === 'itemized' ? ' 篇' : ' 题') }}</small>
                  </div>
                </div>
                <div class="task-total">
                  <div class="task-numbers"><span>{{ task.summaryCompleted }} / {{ task.summaryTarget }} {{ task.trackingMode === 'itemized' ? '篇' : '题' }}</span><b>{{ task.summaryPercent }}%</b></div>
                  <div class="task-line"><i :style="{ width: task.summaryPercent + '%' }" /></div>
                  <small :class="task.roundModeEnabled && task.todayStatus !== '已超时' ? ['round-deadline-text', roundStageClass(task)] : ''">{{ currentTaskRoundDeadline(task) }}</small>
                </div>
                <div class="task-controls">
                  <button v-if="task.trackingMode === 'itemized'" class="itemized-open" :aria-expanded="isItemizedExpanded(task.id)" type="button" @click="toggleItemizedDetails(task.id)">
                    {{ isItemizedExpanded(task.id) ? '收起篇目' : '展开篇目 (' + task.todayCompleted + '/' + task.dailyTarget + ')' }}
                    <ChevronDown :size="15" stroke-width="2.2" aria-hidden="true" />
                  </button>
                  <span v-else-if="task.awaitingNextPass" class="pass-actions">
                    <button type="button" class="round-complete-button" @click="openPassDialog(task)">开始第 {{ task.currentRound + 1 }} 遍</button>
                    <button v-if="task.canUndoTodayCompletion" type="button" title="撤销一键完成" @click="undoTodayTargetCompletion(task)">
                      <RotateCcw :size="15" aria-hidden="true" />
                    </button>
                  </span>
                  <span v-else class="task-dock">
                    <span class="dock-main">
                      <span class="dock-stepper">
                        <button type="button" aria-label="减少进度" @click="applyManualAmount(task, -1)">
                          <Minus :size="16" stroke-width="2.6" aria-hidden="true" />
                        </button>
                        <input aria-label="调整步长" type="number" min="0" :value="manualAmount(task.id)" @input="setManualAmount(task.id, ($event.target as HTMLInputElement).value)">
                        <button type="button" aria-label="增加进度" @click="applyManualAmount(task, 1)">
                          <Plus :size="16" stroke-width="2.6" aria-hidden="true" />
                        </button>
                      </span>
                      <button
                        class="complete-today-button"
                        :class="{ 'is-undo': task.canUndoTodayCompletion }"
                        type="button"
                        :disabled="!task.canUndoTodayCompletion && (task.doneToday || task.dailyTarget <= 0)"
                        :title="task.canUndoTodayCompletion ? `恢复到一键完成前（撤销 ${task.todayCompletionUndoAmount}）` : task.doneToday ? '今日目标已完成' : `一键完成今日目标（补 ${task.remainingToday}）`"
                        :aria-label="task.canUndoTodayCompletion ? `恢复到一键完成前，撤销 ${task.todayCompletionUndoAmount}` : task.doneToday ? '今日目标已完成' : `一键完成今日目标，还需完成 ${task.remainingToday}`"
                        @click="task.canUndoTodayCompletion ? undoTodayTargetCompletion(task) : completeTodayTarget(task)"
                      >
                        <RotateCcw v-if="task.canUndoTodayCompletion" :size="15" stroke-width="2.7" aria-hidden="true" />
                        <Check v-else :size="15" stroke-width="2.8" aria-hidden="true" />
                      </button>
                    </span>
                    <span class="dock-steps">
                      <button v-for="step in [1, 2, 5, 10, 20]" :key="step" type="button" :aria-pressed="manualAmount(task.id) === step" @click="setManualAmountValue(task.id, step)">{{ step }}</button>
                    </span>
                  </span>
                </div>
              </div>
              <button v-if="task.trackingMode !== 'itemized' && !task.awaitingNextPass && task.roundModeEnabled && task.roundCompleted >= task.roundTarget" class="round-complete-button" type="button" @click="openRoundAdvance(task)">{{ task.roundStage === 3 ? '进入第 4 轮' : '完成本轮' }}</button>
              <div v-if="task.trackingMode === 'itemized' && isItemizedExpanded(task.id)" class="today-itemized-panel">
                <section>
                  <h3>完成详情</h3>
                  <div class="done-section-title">
                    <strong>今日完成</strong>
                    <span>{{ todayDoneItems(task).length }} 篇</span>
                  </div>
                  <div v-if="todayDoneItems(task).length" class="today-done-items">
                    <article v-for="item in todayDoneItems(task)" :key="item.id">
                      <button type="button" title="取消完成" @click="undoSubItemCompletion(task, item)">✓</button>
                      <strong>{{ item.title }}</strong>
                      <FamiliarityPill :value="item.familiarity" />
                      <label class="done-review-picker">
                        <input
                          type="checkbox"
                          :checked="isReviewSubItemSelected(task.id, item.id)"
                          @change="toggleReviewSubItem(task.id, item.id, ($event.target as HTMLInputElement).checked)"
                        >
                        复习
                      </label>
                    </article>
                  </div>
                  <p v-else class="muted">今天还没有选择完成篇目。</p>
                  <details v-if="historicalDoneCount(task) > 0" class="history-done">
                    <summary>
                      <ChevronRight class="summary-icon" :size="16" stroke-width="2.6" aria-hidden="true" />
                      <span>此前已完成 {{ historicalDoneCount(task) }} 篇</span>
                    </summary>
                    <div v-for="group in historicalDoneGroups(task)" :key="group.date" class="history-done-group">
                      <time>{{ group.date }}</time>
                      <div class="today-done-items compact">
                        <article v-for="item in group.items" :key="item.id">
                          <button type="button" title="取消完成" @click="undoSubItemCompletion(task, item)">✓</button>
                          <strong>{{ item.title }}</strong>
                          <FamiliarityPill :value="item.familiarity" />
                          <label class="done-review-picker">
                            <input
                              type="checkbox"
                              :checked="isReviewSubItemSelected(task.id, item.id)"
                              @change="toggleReviewSubItem(task.id, item.id, ($event.target as HTMLInputElement).checked)"
                            >
                            复习
                          </label>
                        </article>
                      </div>
                    </div>
                  </details>
                  <div v-if="completedSubItems(task).length" class="itemized-review-actions review-register-actions">
                    <span>已选 {{ selectedReviewItemIds(task.id).length }} 篇{{ selectedReviewItemIds(task.id).length ? '' : '，请勾选上方篇目' }}</span>
                    <button class="review-register-cancel" type="button" @click="clearReviewSubItemSelection(task.id)">清空</button>
                    <button class="review-register-save" type="button" :disabled="selectedReviewItemIds(task.id).length === 0" @click="openReviewCalendar(task)"><CalendarDays :size="16" aria-hidden="true" />安排复习日期</button>
                  </div>
                </section>
                <section>
                  <h3>快速选择（可多选）</h3>
                  <div v-if="pendingSubItems(task).length > 0" class="quick-subitems">
                    <div v-for="item in visibleSubItems(task)" :key="item.id" class="quick-subitem">
                      <label>
                        <input
                          type="checkbox"
                          :checked="false"
                          @change="toggleTodaySubItem(task, item.id, ($event.target as HTMLInputElement).checked)"
                        >
                        {{ item.title }}
                      </label>
                      <FamiliarityPill :value="item.familiarity" :edit-label="item.title + '的熟练度'" @change="updateTodaySubItemFamiliarity(task, item.id, $event)" />
                    </div>
                  </div>
                  <p v-else-if="task.subItems.length === 0" class="muted">请先在计划设置中新增或批量导入篇目。</p>
                  <p v-else class="muted">所有篇目都已完成，可在左侧完成详情中查看或取消。</p>
                  <button v-if="pendingSubItems(task).length > 10" class="text-button" type="button" @click="toggleSubItemList(task.id)">
                    {{ expandedSubItemLists[task.id] ? '收起' : `展开未完成（${pendingSubItems(task).length}）` }}
                    <ChevronDown v-if="!expandedSubItemLists[task.id]" :size="15" stroke-width="2.4" aria-hidden="true" />
                    <ChevronRight v-else :size="15" stroke-width="2.4" aria-hidden="true" />
                  </button>
                </section>
              </div>
              <div v-if="shouldShowTomorrowReviewRegister(task)" class="review-register-panel">
                <div>
                  <strong>登记明日复习量</strong>
                  <span v-if="tomorrowReviewTargetForTask(task.id) > 0">已登记 {{ tomorrowReviewTargetForTask(task.id) }} 题</span>
                  <span v-else>填入明天需要复习的错题量，不计入主任务进度。</span>
                </div>
                <div class="review-register-actions">
                  <input type="number" min="0" :value="reviewAmount(task.id)" @input="setReviewAmount(task.id, ($event.target as HTMLInputElement).value)">
                  <button class="review-register-cancel" type="button" @click="cancelTomorrowReviewRegistration(task)">取消</button>
                  <button class="review-register-save" type="button" @click="setTomorrowReview(task)">保存</button>
                </div>
              </div>
            </article>
          </div>
          <p v-else class="empty-row">{{ restingTodayCards.length ? `今天没有排期的${group.title}，其余任务已收纳在下方休息区。` : '暂无待完成任务。' }}</p>
        </section>

        <div class="today-footer">
          <span>今日总任务量：{{ todayTarget }} 题/篇</span>
          <span>今日完成率：{{ todayPercent }}%</span>
          <span v-if="restingTodayCards.length" class="today-footer-resting">已折叠 {{ restingTodayCards.length }} 项今日休息任务</span>
        </div>

        <details v-if="restingTodayCards.length" class="resting-task-module">
          <summary class="resting-task-summary">
            <div>
              <h3>今日未安排（休息中）</h3>
              <p>不计入今日未完成项和总进度；有空想提前加练可随时展开记录。</p>
            </div>
            <span class="resting-task-summary-meta">
              <strong>{{ restingTodayCards.length }} 项</strong>
              <ChevronDown class="resting-task-chevron" :size="16" stroke-width="2.4" aria-hidden="true" />
            </span>
          </summary>
          <div class="task-stream resting-task-stream">
            <article v-for="task in restingTodayCards" :key="`resting-${task.id}`" class="study-task is-resting"
              :class="{ extra: task.todayCompleted > 0 }"
              :style="{ '--accent': task.accent }">
              <div class="task-grid">
                <span class="task-accent-bar" aria-hidden="true" />
                <div class="task-identity">
                  <div>
                    <b :style="{ color: '#ffffff', background: task.accent }">{{ task.initials }}</b>
                    <strong :title="taskDisplayName(task)">{{ taskCardTitle(task) }}</strong>
                    <span v-if="task.scheduleChipLabel" class="schedule-chip" :class="`is-${task.scheduleScope}`">
                      <template v-if="task.scheduleScope === 'split'">
                        <span class="schedule-weekday-part">工{{ task.scheduleWeekdayAmount }}</span>
                        <span class="schedule-split-dot" aria-hidden="true">·</span>
                        <span class="schedule-weekend-part">末{{ task.scheduleWeekendAmount }}</span>
                      </template>
                      <template v-else>{{ task.scheduleChipLabel }}</template>
                    </span>
                  </div>
                  <small>
                    <span class="today-platform-tag" :class="answerPlatformTagClass(task.platform)">{{ task.platform }}</span>
                    <b v-if="task.roundModeEnabled" class="round-chip" :class="roundStageClass(task)">{{ roundStageLabel(task) }}</b>
                    <b v-else-if="task.repeatCount > 1" class="round-chip">第 {{ task.currentRound }} / {{ task.repeatCount }} 遍</b>
                    <b v-if="task.trackingMode === 'itemized'" class="itemized-tag"><BookOpen :size="11" :stroke-width="2.2" aria-hidden="true" />背诵型</b>
                  </small>
                </div>
                <div class="task-status-col">
                  <span v-if="task.todayCompleted > 0" class="task-status-badge is-extra">
                    <Sparkles :size="13" :stroke-width="2.2" aria-hidden="true" />提前加练
                  </span>
                  <span v-else class="task-status-badge is-rest">今日休息</span>
                </div>
                <div class="task-timer-group">
                  <button class="task-clock" type="button" :class="{ running: isTimerRunning('task', task.id), recorded: savedTimeSeconds('task', task.id) > 0, paused: isTimerPaused('task', task.id) }"
                    :title="timerEntryLabel('task', task.id) + ' · 今日已保存 ' + formatDurationText(savedTimeSeconds('task', task.id))" @click="openTimer('task', task.id, taskDisplayName(task))">
                    <i v-if="isTimerRunning('task', task.id)" /><Play v-else :size="11" fill="currentColor" />{{ taskTimerLabel(task.id) }}
                  </button>
                  <button
                    class="task-pomodoro-btn"
                    type="button"
                    :class="{
                      'is-active': isPomodoroActiveForTask(task.id),
                      'is-running': isPomodoroRunningForTask(task.id),
                      'is-break': isPomodoroBreakForTask(task.id),
                      'is-paused': isPomodoroPausedForTask(task.id),
                    }"
                    :title="pomodoroCardTooltip(task)"
                    :aria-label="pomodoroCardTooltip(task)"
                    @click="openPomodoro(task)"
                  >
                    <span class="task-pomodoro-icon" aria-hidden="true">🍅</span>
                    <span v-if="isPomodoroActiveForTask(task.id)" class="task-pomodoro-time">{{ pomodoroCardBadgeLabel(task.id) }}</span>
                  </button>
                </div>
                <div class="task-daily">
                  <div class="task-ring">
                    <svg viewBox="0 0 40 40" width="40" height="40" fill="none" stroke-width="3.6" aria-hidden="true">
                      <circle cx="20" cy="20" r="16" stroke="#EFEBF5" />
                      <circle v-if="task.todayCompleted > 0" cx="20" cy="20" r="16" pathLength="100" stroke-dasharray="100 100" stroke="currentColor" stroke-linecap="round" transform="rotate(-90 20 20)" />
                    </svg>
                    <Check v-if="task.todayCompleted > 0" :size="18" /><b v-else>休</b>
                  </div>
                  <div>
                    <strong>{{ task.todayCompleted }}</strong> {{ task.trackingMode === 'itemized' ? '篇' : '题' }}
                    <small>{{ task.todayCompleted > 0 ? '今日提前加练' : '今日未安排' }}</small>
                  </div>
                </div>
                <div class="task-total">
                  <div class="task-numbers"><span>{{ task.summaryCompleted }} / {{ task.summaryTarget }} {{ task.trackingMode === 'itemized' ? '篇' : '题' }}</span><b>{{ task.summaryPercent }}%</b></div>
                  <div class="task-line"><i :style="{ width: task.summaryPercent + '%' }" /></div>
                  <small :class="task.roundModeEnabled && task.todayStatus !== '已超时' ? ['round-deadline-text', roundStageClass(task)] : ''">{{ currentTaskRoundDeadline(task) }}</small>
                </div>
                <div class="task-controls">
                  <button v-if="task.trackingMode === 'itemized'" class="itemized-open" :aria-expanded="isItemizedExpanded(task.id)" type="button" @click="toggleItemizedDetails(task.id)">
                    {{ isItemizedExpanded(task.id) ? '收起篇目' : '展开篇目 (' + task.todayCompleted + ')' }}
                    <ChevronDown :size="15" stroke-width="2.2" aria-hidden="true" />
                  </button>
                  <span v-else-if="task.awaitingNextPass" class="pass-actions">
                    <button type="button" class="round-complete-button" @click="openPassDialog(task)">开始第 {{ task.currentRound + 1 }} 遍</button>
                  </span>
                  <span v-else class="task-dock">
                    <span class="dock-main">
                      <span class="dock-stepper">
                        <button type="button" aria-label="减少进度" @click="applyManualAmount(task, -1)">
                          <Minus :size="16" stroke-width="2.6" aria-hidden="true" />
                        </button>
                        <input aria-label="调整步长" type="number" min="0" :value="manualAmount(task.id)" @input="setManualAmount(task.id, ($event.target as HTMLInputElement).value)">
                        <button type="button" aria-label="增加进度" @click="applyManualAmount(task, 1)">
                          <Plus :size="16" stroke-width="2.6" aria-hidden="true" />
                        </button>
                      </span>
                      <button
                        class="complete-today-button"
                        type="button"
                        disabled
                        title="今日未安排目标，可用步进器提前加练"
                        aria-label="今日未安排目标"
                      >
                        <Check :size="15" stroke-width="2.8" aria-hidden="true" />
                      </button>
                    </span>
                    <span class="dock-steps">
                      <button v-for="step in [1, 2, 5, 10, 20]" :key="step" type="button" :aria-pressed="manualAmount(task.id) === step" @click="setManualAmountValue(task.id, step)">{{ step }}</button>
                    </span>
                  </span>
                </div>
              </div>
              <button v-if="task.trackingMode !== 'itemized' && !task.awaitingNextPass && task.roundModeEnabled && task.roundCompleted >= task.roundTarget" class="round-complete-button" type="button" @click="openRoundAdvance(task)">{{ task.roundStage === 3 ? '进入第 4 轮' : '完成本轮' }}</button>
              <div v-if="task.trackingMode === 'itemized' && isItemizedExpanded(task.id)" class="today-itemized-panel">
                <section>
                  <h3>完成详情</h3>
                  <div class="done-section-title">
                    <strong>今日完成</strong>
                    <span>{{ todayDoneItems(task).length }} 篇</span>
                  </div>
                  <div v-if="todayDoneItems(task).length" class="today-done-items">
                    <article v-for="item in todayDoneItems(task)" :key="item.id">
                      <button type="button" title="取消完成" @click="undoSubItemCompletion(task, item)">✓</button>
                      <strong>{{ item.title }}</strong>
                      <FamiliarityPill :value="item.familiarity" />
                      <label class="done-review-picker">
                        <input
                          type="checkbox"
                          :checked="isReviewSubItemSelected(task.id, item.id)"
                          @change="toggleReviewSubItem(task.id, item.id, ($event.target as HTMLInputElement).checked)"
                        >
                        复习
                      </label>
                    </article>
                  </div>
                  <p v-else class="muted">今天还没有选择完成篇目。</p>
                  <details v-if="historicalDoneCount(task) > 0" class="history-done">
                    <summary>
                      <ChevronRight class="summary-icon" :size="16" stroke-width="2.6" aria-hidden="true" />
                      <span>此前已完成 {{ historicalDoneCount(task) }} 篇</span>
                    </summary>
                    <div v-for="group in historicalDoneGroups(task)" :key="group.date" class="history-done-group">
                      <time>{{ group.date }}</time>
                      <div class="today-done-items compact">
                        <article v-for="item in group.items" :key="item.id">
                          <button type="button" title="取消完成" @click="undoSubItemCompletion(task, item)">✓</button>
                          <strong>{{ item.title }}</strong>
                          <FamiliarityPill :value="item.familiarity" />
                          <label class="done-review-picker">
                            <input
                              type="checkbox"
                              :checked="isReviewSubItemSelected(task.id, item.id)"
                              @change="toggleReviewSubItem(task.id, item.id, ($event.target as HTMLInputElement).checked)"
                            >
                            复习
                          </label>
                        </article>
                      </div>
                    </div>
                  </details>
                  <div v-if="completedSubItems(task).length" class="itemized-review-actions review-register-actions">
                    <span>已选 {{ selectedReviewItemIds(task.id).length }} 篇{{ selectedReviewItemIds(task.id).length ? '' : '，请勾选上方篇目' }}</span>
                    <button class="review-register-cancel" type="button" @click="clearReviewSubItemSelection(task.id)">清空</button>
                    <button class="review-register-save" type="button" :disabled="selectedReviewItemIds(task.id).length === 0" @click="openReviewCalendar(task)"><CalendarDays :size="16" aria-hidden="true" />安排复习日期</button>
                  </div>
                </section>
                <section>
                  <h3>快速选择（可多选）</h3>
                  <div v-if="pendingSubItems(task).length > 0" class="quick-subitems">
                    <div v-for="item in visibleSubItems(task)" :key="item.id" class="quick-subitem">
                      <label>
                        <input
                          type="checkbox"
                          :checked="false"
                          @change="toggleTodaySubItem(task, item.id, ($event.target as HTMLInputElement).checked)"
                        >
                        {{ item.title }}
                      </label>
                      <FamiliarityPill :value="item.familiarity" :edit-label="item.title + '的熟练度'" @change="updateTodaySubItemFamiliarity(task, item.id, $event)" />
                    </div>
                  </div>
                  <p v-else-if="task.subItems.length === 0" class="muted">请先在计划设置中新增或批量导入篇目。</p>
                  <p v-else class="muted">所有篇目都已完成，可在左侧完成详情中查看或取消。</p>
                  <button v-if="pendingSubItems(task).length > 10" class="text-button" type="button" @click="toggleSubItemList(task.id)">
                    {{ expandedSubItemLists[task.id] ? '收起' : `展开未完成（${pendingSubItems(task).length}）` }}
                    <ChevronDown v-if="!expandedSubItemLists[task.id]" :size="15" stroke-width="2.4" aria-hidden="true" />
                    <ChevronRight v-else :size="15" stroke-width="2.4" aria-hidden="true" />
                  </button>
                </section>
              </div>
              <div v-if="shouldShowTomorrowReviewRegister(task)" class="review-register-panel">
                <div>
                  <strong>登记明日复习量</strong>
                  <span v-if="tomorrowReviewTargetForTask(task.id) > 0">已登记 {{ tomorrowReviewTargetForTask(task.id) }} 题</span>
                  <span v-else>填入明天需要复习的错题量，不计入主任务进度。</span>
                </div>
                <div class="review-register-actions">
                  <input type="number" min="0" :value="reviewAmount(task.id)" @input="setReviewAmount(task.id, ($event.target as HTMLInputElement).value)">
                  <button class="review-register-cancel" type="button" @click="cancelTomorrowReviewRegistration(task)">取消</button>
                  <button class="review-register-save" type="button" @click="setTomorrowReview(task)">保存</button>
                </div>
              </div>
            </article>
          </div>
        </details>

        <section v-if="completedOverallTaskRows.length" class="completed-task-module">
          <div class="completed-task-heading">
            <div>
              <h3>已完成与已清零</h3>
              <p>普通任务完成或轮刷清零后会收纳在这里，等待你决定下一步。</p>
            </div>
            <strong>{{ completedOverallTaskRows.length }} 项</strong>
          </div>
          <div class="completed-task-list">
            <div v-for="task in completedOverallTaskRows" :key="`completed-${task.id}`" class="completed-task-item" :style="{ '--task-accent': task.accent }">
              <article class="completed-task-row">
                <strong class="task-name-cell">
                  <span class="task-name-line">{{ taskDisplayName(task) }}<b v-if="task.trackingMode === 'itemized'">背诵型</b></span>
                  <small><span class="today-platform-tag" :class="answerPlatformTagClass(task.platform)">{{ task.platform }}</span><b v-if="task.roundModeEnabled" class="round-chip" :class="roundStageClass(task)">{{ roundStageLabel(task) }}</b><b v-else-if="task.repeatCount > 1" class="round-chip">第 {{ task.currentRound }} / {{ task.repeatCount }} 遍</b></small>
                </strong>
                <span class="completed-task-metrics">
                  <span class="today-progress-cell overall-progress-cell">
                    <span class="progress-meta">
                      <strong v-if="task.roundModeEnabled">累计练习 {{ task.roundPracticeTotal }} 题</strong>
                      <strong v-else>{{ task.summaryCompleted }} / {{ task.summaryTarget }} {{ task.trackingMode === 'itemized' ? '篇' : '题' }}</strong>
                      <b>{{ task.summaryPercent }}%</b>
                    </span>
                    <span class="progress-track"><i :style="{ width: `${task.summaryPercent}%`, background: task.accent }" /></span>
                    <span v-if="task.todayCompleted > 0" class="completed-task-today">
                      <small>今日完成</small>
                      <strong>{{ task.todayCompleted }} {{ task.trackingMode === 'itemized' ? '篇' : '题' }}</strong>
                    </span>
                    <span v-else-if="task.completedDate" class="completed-task-today">
                      <small>完成于</small>
                      <strong>{{ task.completedDate }}</strong>
                    </span>
                  </span>
                  <span class="completed-task-state">
                    <em class="completed-task-status status-ok">{{ task.roundModeEnabled ? '本轮已清零' : '已结束' }}</em>
                    <button v-if="task.roundModeEnabled" class="completed-task-restore" type="button" title="重新全量开始" @click="restartRoundCycle(task)">
                      <RotateCcw :size="15" stroke-width="2.5" aria-hidden="true" />
                      <span>重新全量</span>
                    </button>
                    <button v-else class="completed-task-restore" type="button" title="修正完成数量" @click="openCorrectionModal(task)">
                      <RotateCcw :size="15" stroke-width="2.5" aria-hidden="true" />
                      <span>恢复</span>
                    </button>
                  </span>
                </span>
              </article>
              <div v-if="shouldShowTomorrowReviewRegister(task)" class="review-register-panel completed-review-register">
                <div>
                  <strong>登记明日复习量</strong>
                  <span v-if="tomorrowReviewTargetForTask(task.id) > 0">已登记 {{ tomorrowReviewTargetForTask(task.id) }} 题</span>
                  <span v-else>填入明天需要复习的错题量，不计入主任务进度。</span>
                </div>
                <div class="review-register-actions">
                  <input type="number" min="0" :value="reviewAmount(task.id)" @input="setReviewAmount(task.id, ($event.target as HTMLInputElement).value)">
                  <button class="review-register-cancel" type="button" @click="cancelTomorrowReviewRegistration(task)">取消</button>
                  <button class="review-register-save" type="button" @click="setTomorrowReview(task)">保存</button>
                </div>
              </div>
            </div>
          </div>
        </section>
      </section>

      <section class="dashboard-card review-today-card">
        <div class="dashboard-title">
          <div>
            <h2>复习任务</h2>
            <p>复习量独立记录，不计入主任务完成率。</p>
          </div>
          <div class="review-title-metrics">
            <button
              class="task-pomodoro-btn review-pomodoro-btn"
              type="button"
              :class="{
                'is-active': isReviewPomodoroActive(),
                'is-running': isReviewPomodoroRunning(),
                'is-break': isReviewPomodoroBreak(),
                'is-paused': isReviewPomodoroPaused(),
              }"
              :title="reviewPomodoroTooltip()"
              :aria-label="reviewPomodoroTooltip()"
              @click="openReviewPomodoro"
            >
              <span class="task-pomodoro-icon" aria-hidden="true">🍅</span>
              <span v-if="isReviewPomodoroActive()" class="task-pomodoro-time">{{ reviewPomodoroBadgeLabel() }}</span>
            </button>
            <span>今日待复习 <strong>{{ todayReviewPlanDone }} / {{ todayReviewTarget }}</strong></span>
            <span>明日待复习 <strong>{{ tomorrowReviewTarget }}</strong></span>
          </div>
        </div>
        <div class="review-columns">
          <div class="review-add-panel">
            <div class="review-add-head">
              <div class="review-add-title-row">
                <strong>新增复习</strong>
                <div class="review-add-mode-tabs" role="tablist" aria-label="复习添加方式">
                  <button type="button" :aria-selected="reviewAddMode === 'custom'" :class="{ active: reviewAddMode === 'custom' }" @click="reviewAddMode = 'custom'">自定义内容</button>
                  <button type="button" :aria-selected="reviewAddMode === 'count'" :class="{ active: reviewAddMode === 'count' }" @click="reviewAddMode = 'count'">按题量复习</button>
                </div>
              </div>
              <span class="review-add-hint">背诵型篇目复习请到对应题型详情里勾选已完成篇目。</span>
            </div>
            <form v-if="reviewAddMode === 'custom'" class="review-add-form is-custom" @submit.prevent="addCustomReviewPlan">
              <label class="select-control">
                <select v-model="reviewAddDate" aria-label="复习日期">
                  <option value="today">今日复习</option>
                  <option value="tomorrow">明日复习</option>
                </select>
                <ChevronDown class="select-control-icon" :size="16" stroke-width="2.4" aria-hidden="true" />
              </label>
              <label class="select-control">
                <select v-model="reviewCustomExamType" aria-label="关联题型">
                  <option value="">不限题型</option>
                  <option v-for="type in examTypeOptions" :key="type" :value="type">{{ type }}</option>
                </select>
                <ChevronDown class="select-control-icon" :size="16" stroke-width="2.4" aria-hidden="true" />
              </label>
              <input
                v-model="reviewCustomContent"
                class="review-custom-input"
                type="text"
                maxlength="80"
                placeholder="输入复习内容，如：复习刚做的生词、易错拼写"
                aria-label="复习内容"
              >
              <button type="submit" :disabled="!reviewCustomContent.trim()">添加</button>
            </form>
            <div v-else class="review-add-form">
              <label class="select-control">
                <select v-model="reviewAddDate" aria-label="复习日期">
                  <option value="today">今日复习</option>
                  <option value="tomorrow">明日复习</option>
                </select>
                <ChevronDown class="select-control-icon" :size="16" stroke-width="2.4" aria-hidden="true" />
              </label>
              <label class="select-control">
                <select v-model="reviewAddTaskId" aria-label="选择任务">
                  <option value="">选择任务</option>
                  <option v-for="task in countReviewEnabledTasks" :key="task.id" :value="task.id">{{ taskDisplayName(task) }}</option>
                </select>
                <ChevronDown class="select-control-icon" :size="16" stroke-width="2.4" aria-hidden="true" />
              </label>
              <input v-model.number="reviewAddTargetInput" type="number" min="0" aria-label="复习题量">
              <button type="button" @click="addReviewPlan">添加</button>
            </div>
          </div>
          <section>
            <div class="review-section-head">
              <h3>今日待复习</h3>
            </div>
            <div v-if="todayReviewPlans.length" class="review-list">
              <article v-for="plan in todayReviewPlans" :key="plan.id" class="review-task-card" :class="{ 'itemized-review-card': isItemizedReviewPlan(plan), 'custom-review-card': isCustomReviewPlan(plan), 'count-review-card': !isItemizedReviewPlan(plan) && !isCustomReviewPlan(plan), 'is-done': !isItemizedReviewPlan(plan) && plan.target > 0 && plan.completed >= plan.target }">
                <div v-if="isCustomReviewPlan(plan)" class="custom-review-row">
                  <label class="custom-review-check">
                    <input
                      type="checkbox"
                      :checked="plan.completed >= plan.target"
                      @change="toggleCustomReviewPlan(reviewPlanDate(plan), plan, ($event.target as HTMLInputElement).checked)"
                    >
                    <b v-if="plan.examType" class="custom-review-badge" :style="{ background: taskTypeColor(plan.examType) }">{{ plan.examType }}</b>
                    <span class="custom-review-text" :class="{ 'is-done': plan.completed >= plan.target }">{{ plan.customContent }}</span>
                    <span v-if="plan.completed >= plan.target" class="review-status status-ok">已完成</span>
                    <span v-else-if="plan.overdue" class="review-status status-overdue">已逾期</span>
                  </label>
                  <div class="custom-review-actions">
                    <small v-if="savedTimeSeconds('review', plan.id) > 0" class="review-saved-time">{{ formatDurationText(savedTimeSeconds('review', plan.id)) }}</small>
                    <button class="timer-entry-button compact" :class="{ 'is-running': isTimerRunning('review', plan.id), 'is-paused': isTimerPaused('review', plan.id) }" type="button" @click="openTimer('review', plan.id, reviewPlanTaskName(plan), plan.taskId)">{{ timerEntryLabel('review', plan.id) }}</button>
                    <div class="review-more" @keydown.esc="closeReviewMenu">
                      <button type="button" class="review-more-trigger" :aria-label="`${reviewPlanTaskName(plan)}的更多操作`"
                        :aria-expanded="reviewMenu?.id === plan.id" @click="toggleReviewMenu(plan.id, $event)">
                        <Ellipsis :size="19" aria-hidden="true" />
                      </button>
                      <button v-if="reviewMenu?.id === plan.id" type="button" class="review-delete-plan"
                        @click="closeReviewMenu(); deleteReviewPlan(reviewPlanDate(plan), plan.id)">
                        <Trash2 :size="15" aria-hidden="true" />删除计划及关联复习记录
                      </button>
                    </div>
                  </div>
                </div>
                <header v-else-if="isItemizedReviewPlan(plan)" class="review-itemized-head">
                  <div class="review-card-titleline">
                    <strong>{{ reviewPlanTaskName(plan) }}</strong>
                    <span class="review-status" :class="plan.completed >= plan.target ? 'status-ok' : plan.overdue ? 'status-overdue' : 'status-warn'">{{ plan.completed >= plan.target ? '已完成' : plan.overdue ? '已逾期' : '待完成' }}</span>
                  </div>
                  <div class="review-itemized-dates">
                    <time :datetime="plan.sourceDate">{{ formatForecastDate(plan.sourceDate) }}登记</time>
                    ·
                    <time :datetime="plan.dueDate">{{ formatForecastDate(plan.dueDate, plan.sourceDate.slice(0, 4) !== plan.dueDate.slice(0, 4)) }}应完成</time>
                  </div>
                  <div class="review-itemized-tools">
                    <button class="timer-entry-button compact" :class="{ 'is-running': isTimerRunning('review', plan.id), 'is-paused': isTimerPaused('review', plan.id) }" type="button" @click="openTimer('review', plan.id, reviewPlanTaskName(plan), plan.taskId)">{{ timerEntryLabel('review', plan.id) }}</button>
                    <button v-if="isRecallReviewPlan(plan)" class="review-recall-button" type="button" :disabled="!canRecallReviewPlan(plan)" :title="canRecallReviewPlan(plan) ? '默写未完成的复习篇目' : '复习已完成，或计划篇目已不存在'" @click="openRecallForReview(plan)">去默写</button>
                    <div class="review-more" @keydown.esc="closeReviewMenu">
                      <button type="button" class="review-more-trigger" :aria-label="`${reviewPlanTaskName(plan)}的更多操作`"
                        :aria-expanded="reviewMenu?.id === plan.id" @click="toggleReviewMenu(plan.id, $event)">
                        <Ellipsis :size="19" aria-hidden="true" />
                      </button>
                      <button v-if="reviewMenu?.id === plan.id" type="button" class="review-delete-plan"
                        @click="closeReviewMenu(); deleteReviewPlan(reviewPlanDate(plan), plan.id)">
                        <Trash2 :size="15" aria-hidden="true" />删除计划及关联复习记录
                      </button>
                    </div>
                  </div>
                  <small v-if="savedTimeSeconds('review', plan.id) > 0" class="review-saved-time">{{ formatDurationText(savedTimeSeconds('review', plan.id)) }}</small>
                </header>
                <header v-else class="review-count-head">
                  <div class="review-card-titleline">
                    <span class="review-exam-badge" :style="{ background: taskTypeColor(reviewPlanExamType(plan)) }">{{ reviewPlanExamType(plan) }}</span>
                    <strong v-if="reviewPlanSubtitle(plan)">{{ reviewPlanSubtitle(plan) }}</strong>
                    <span class="review-status" :class="plan.completed >= plan.target ? 'status-ok' : plan.overdue ? 'status-overdue' : 'status-warn'">{{ plan.completed >= plan.target ? '已完成' : plan.overdue ? '已逾期' : '待完成' }}</span>
                  </div>
                  <div class="review-itemized-dates">
                    <time :datetime="plan.sourceDate">{{ formatForecastDate(plan.sourceDate) }}登记</time>
                    ·
                    <time :datetime="plan.dueDate">{{ formatForecastDate(plan.dueDate, plan.sourceDate.slice(0, 4) !== plan.dueDate.slice(0, 4)) }}应完成</time>
                    <small v-if="savedTimeSeconds('review', plan.id) > 0" class="review-saved-time">· {{ formatDurationText(savedTimeSeconds('review', plan.id)) }}</small>
                  </div>
                  <div class="review-itemized-tools">
                    <button class="timer-entry-button compact" :class="{ 'is-running': isTimerRunning('review', plan.id), 'is-paused': isTimerPaused('review', plan.id) }" type="button" @click="openTimer('review', plan.id, reviewPlanTaskName(plan), plan.taskId)">{{ timerEntryLabel('review', plan.id) }}</button>
                    <div class="review-more" @keydown.esc="closeReviewMenu">
                      <button type="button" class="review-more-trigger" :aria-label="`${reviewPlanTaskName(plan)}的更多操作`"
                        :aria-expanded="reviewMenu?.id === plan.id" @click="toggleReviewMenu(plan.id, $event)">
                        <Ellipsis :size="19" aria-hidden="true" />
                      </button>
                      <button v-if="reviewMenu?.id === plan.id" type="button" class="review-delete-plan"
                        @click="closeReviewMenu(); deleteReviewPlan(reviewPlanDate(plan), plan.id)">
                        <Trash2 :size="15" aria-hidden="true" />删除计划及关联复习记录
                      </button>
                    </div>
                  </div>
                </header>
                <div v-if="isItemizedReviewPlan(plan)" class="review-card-body itemized-review-card-body">
                  <div class="review-itemized-progress">
                    <strong>{{ plan.completed }} / {{ plan.target }} 篇</strong>
                    <span class="progress-track"><i :style="{ width: `${pct(plan.completed, plan.target)}%`, background: '#7a3ed2' }" /></span>
                    <b>{{ pct(plan.completed, plan.target) }}%</b>
                  </div>
                  <div class="review-subitem-list">
                    <div v-for="item in reviewPlanSubItems(plan)" :key="item.id" class="review-subitem-row">
                      <input
                        type="checkbox"
                        :aria-label="`完成复习：${item.title}`"
                        :checked="isReviewPlanSubItemDone(plan, item.id)"
                        @change="toggleReviewPlanSubItem(reviewPlanDate(plan), plan, item.id, ($event.target as HTMLInputElement).checked)"
                      >
                      <span>{{ item.title }}</span>
                      <FamiliarityPill :value="item.familiarity" :edit-label="item.title + '的熟练度'" @change="updateReviewSubItemFamiliarity(plan.taskId, item.id, $event)" />
                    </div>
                  </div>
                </div>
                <div v-else-if="!isCustomReviewPlan(plan)" class="review-card-body count-review-card-body">
                  <div class="review-itemized-progress">
                    <strong>{{ plan.completed }} / {{ plan.target }} 题</strong>
                    <span class="progress-track"><i :style="{ width: `${pct(plan.completed, plan.target)}%`, background: plan.target > 0 && plan.completed >= plan.target ? '#10994b' : '#7a3ed2' }" /></span>
                    <b>{{ pct(plan.completed, plan.target) }}%</b>
                  </div>
                  <div class="review-card-controls-row">
                    <label class="review-target-input">
                      <span>计划</span>
                      <input type="number" min="0" :value="plan.target" @input="setReviewTarget(reviewPlanDate(plan), plan, ($event.target as HTMLInputElement).value)">
                      <span>题</span>
                    </label>
                    <div class="review-count-actions">
                      <div class="review-stepper">
                        <button type="button" aria-label="减少复习进度" @click="addReviewProgress(reviewPlanDate(plan), plan, -reviewAmount(plan.id))">
                          <Minus :size="15" stroke-width="2.5" aria-hidden="true" />
                        </button>
                        <input aria-label="调整步长" type="number" min="0" :value="reviewAmount(plan.id)" @input="setReviewAmount(plan.id, ($event.target as HTMLInputElement).value)">
                        <button type="button" aria-label="增加复习进度" @click="addReviewProgress(reviewPlanDate(plan), plan, reviewAmount(plan.id))">
                          <Plus :size="15" stroke-width="2.5" aria-hidden="true" />
                        </button>
                      </div>
                      <button
                        class="review-quick-complete"
                        type="button"
                        :disabled="plan.target <= 0 || plan.completed >= plan.target"
                        @click="addReviewProgress(reviewPlanDate(plan), plan, Math.max(0, plan.target - plan.completed))"
                      >
                        <Check :size="14" stroke-width="2.6" aria-hidden="true" />
                        <span>{{ plan.target > 0 && plan.completed >= plan.target ? '已完成' : '一键完成' }}</span>
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            </div>
            <p v-else class="muted">今天没有待复习任务。可以手动添加，或使用昨天登记的明日复习。</p>
          </section>
          <div class="review-upcoming-column">
            <section>
              <h3>明日复习计划</h3>
              <div v-if="tomorrowReviewPlans.length" class="review-list compact">
                <article v-for="plan in tomorrowReviewPlans" :key="plan.id" :class="{ 'tomorrow-itemized-review-row': isItemizedReviewPlan(plan) }">
                  <div>
                    <strong>{{ reviewPlanTaskName(plan) }}</strong>
                    <small>{{ plan.sourceDate === todayIso() ? '今日登记给明天' : `${plan.sourceDate} 登记` }}</small>
                  </div>
                  <div v-if="isItemizedReviewPlan(plan)" class="tomorrow-review-items">
                    <span v-for="item in reviewPlanSubItems(plan)" :key="item.id">{{ item.title }}</span>
                  </div>
                  <span v-if="isCustomReviewPlan(plan)" class="review-itemized-count">自定义</span>
                  <label v-else-if="!isItemizedReviewPlan(plan)" class="review-target-input">计划
                    <input type="number" min="0" :value="plan.target" @input="setReviewTarget(addDays(todayIso(), 1), plan, ($event.target as HTMLInputElement).value)">
                  </label>
                  <span v-else class="review-itemized-count">{{ plan.target }} 篇</span>
                  <button class="icon-button" type="button" @click="deleteReviewPlan(addDays(todayIso(), 1), plan.id)">删除</button>
                </article>
              </div>
              <p v-else class="muted">还没有登记明日复习量。完成主任务后可在任务下方登记。</p>
            </section>
            <section v-if="futureReviewPlans.length">
              <h3>后续复习计划</h3>
              <div class="review-list compact">
                <article v-for="plan in futureReviewPlans" :key="plan.id" :class="{ 'tomorrow-itemized-review-row': isItemizedReviewPlan(plan) }">
                  <div>
                    <strong>{{ reviewPlanTaskName(plan) }}</strong>
                    <small>{{ plan.dueDate }}</small>
                  </div>
                  <div v-if="isItemizedReviewPlan(plan)" class="tomorrow-review-items">
                    <span v-for="item in reviewPlanSubItems(plan)" :key="item.id">{{ item.title }}</span>
                  </div>
                  <span class="review-itemized-count">{{ isCustomReviewPlan(plan) ? '自定义' : `${plan.target} ${isItemizedReviewPlan(plan) ? '篇' : '题'}` }}</span>
                  <button class="icon-button" type="button" @click="deleteReviewPlan(plan.dueDate, plan.id)">删除</button>
                </article>
              </div>
            </section>
          </div>
        </div>
      </section>

      <section class="dashboard-card">
        <div class="dashboard-title">
          <h2>总进度详情</h2>
          <div class="progress-detail-filters">
            <label class="shelved-progress-toggle">
              <input v-model="showShelvedProgress" type="checkbox">
              包含暂不安排
            </label>
          </div>
        </div>
        <div class="dashboard-table detail-table">
          <div class="dashboard-table-head">
            <span>任务名称</span><span>权重</span><span>频率类型</span><span>轮次</span><span>已完成 / 目标</span><span>进度</span><span>总练习时长</span><span>剩余</span><span>状态</span>
          </div>
          <div v-for="task in filteredTaskProgressRows" :key="task.id" class="dashboard-table-row">
            <strong>{{ task.name }}</strong>
            <span>{{ task.priorityScore ? `${task.priorityScore}%` : '-' }}</span>
            <span>{{ formatTaskFrequencies(task) }}</span>
            <span v-if="task.roundModeEnabled" class="round-summary-label" :class="roundStageClass(task)">{{ roundStageLabel(task) }}</span>
            <span v-else>{{ task.repeatCount > 1 ? `第 ${task.currentRound} / ${task.repeatCount} 遍` : '-' }}</span>
            <span>{{ task.summaryCompleted }} / {{ task.summaryTarget }}</span>
            <span class="inline-progress"><span class="progress-track"><i :style="{ width: `${task.summaryPercent}%`, background: task.accent }" /></span><b>{{ task.summaryPercent }}%</b></span>
            <span>{{ formatDurationCompact(task.totalStudySeconds) }}</span>
            <span>{{ task.summaryRemaining }} 题</span>
            <em class="detail-progress-status" :class="task.statusClass">{{ task.status }}</em>
          </div>
          <details v-for="task in filteredTaskProgressRows.filter((item) => item.trackingMode === 'itemized' && item.subItems.length > 0)" :key="`${task.id}-detail`" class="subitem-progress">
            <summary>{{ task.name }} 篇目明细：已完成 {{ itemizedDoneCount(task) }} / {{ task.subItems.length }}</summary>
            <div class="subitem-progress-head">
              <span>篇目</span><span>状态</span><span>熟悉度</span><span>完成日期</span>
            </div>
            <div v-for="item in task.subItems" :key="item.id" class="subitem-progress-row">
              <strong>{{ item.title }}</strong>
              <span>{{ subItemStatusLabel(item.status) }}</span>
              <FamiliarityPill :value="item.familiarity" />
              <span>{{ item.completedDate || '-' }}</span>
            </div>
          </details>
          <div v-if="filteredTaskProgressRows.length === 0" class="empty-row">暂无任务。</div>
        </div>
      </section>
    </section>
    <ProgressPage
      :active="tab === 'progress'"
      :data="data"
      :current-date="currentDate"
      :active-plan-tasks="activePlanTasks"
      :today-task-rows="todayTaskRows"
      :today-log-by-task="todayLogByTask"
      :today-review-logs="todayReviewLogs"
      :study-time-entries="studyTimeEntries"
      :today-time-logs="todayTimeLogs"
      :study-time-type-labels="studyTimeTypeLabels"
      :save-local="saveLocal"
      :task-with-progress-delta="taskWithProgressDelta"
      :task-display-name="taskDisplayName"
      :review-plan-for-id="reviewPlanForId"
      :is-itemized-review-plan="isItemizedReviewPlan"
      :study-time-entries-from-data="studyTimeEntriesFromData"
      :task-type-color="taskTypeColor"
      :task-type-soft-color="taskTypeSoftColor"
      :format-duration="formatDuration"
      :format-duration-compact="formatDurationCompact"
      :format-clock-time="formatClockTime"
    />

    <SettingsPage
      ref="settingsPageRef"
      :task-type-color="taskTypeColor"
      :task-type-soft-color="taskTypeSoftColor"
      :badge-ink="badgeInk"
      :active="tab === 'settings'"
      :data="data"
      :current-date="currentDate"
      :phase="phase"
      :schedule="schedule"
      :phase-progress="phaseProgress"
      :active-plan-tasks="activePlanTasks"
      :today-tasks="todayTasks"
      :today-frozen-target-by-task="todayFrozenTargetByTask"
      :today-dynamic-target-by-task="todayDynamicTargetByTask"
      :today-log-by-task="todayLogByTask"
      v-bind="settingsCallbacks"
    />

    <NotesPage :active="tab === 'notes'" :data="data" :save-local="saveLocal" :task-type-color="taskTypeColor" />
    <AnswersPage
      :active="tab === 'answers'"
      :data="data"
      :save-local="saveLocal"
      :task-type-color="taskTypeColor"
      :task-type-soft-color="taskTypeSoftColor"
      :badge-ink="badgeInk"
      :app-password="appPassword"
      :is-cloud-loading="isCloudLoading"
      :can-save-di-answer="canSaveDiAnswer"
      :pending-images="pendingImages"
      :save-di-answer-to-cloud="saveDiAnswerToCloud"
      :save-rts-import-to-cloud="saveRtsImportToCloud"
      @open-shadowing="openShadowingFromAnswers"
    />

    <div v-if="reviewCalendarTask" class="modal review-calendar-modal" role="dialog" aria-modal="true" aria-labelledby="review-calendar-title" @click.self="closeReviewCalendar" @keydown.esc="closeReviewCalendar">
      <form class="modal-box review-calendar-box" @submit.prevent="addSelectedSubItemsToReviewDates">
        <button ref="reviewCalendarCloseButton" class="modal-close-button" type="button" aria-label="关闭复习日期日历" @click="closeReviewCalendar">×</button>
        <div>
          <h3 id="review-calendar-title">选择复习日期</h3>
          <p>为 {{ reviewCalendarTask.name }} 已选的 {{ selectedReviewItemIds(reviewCalendarTask.id).length }} 篇安排复习，可选择多个日期。</p>
        </div>
        <div class="review-calendar-heading">
          <button type="button" aria-label="上个月" :disabled="reviewCalendarMonth.slice(0, 7) <= currentDate.slice(0, 7)" @click="shiftReviewCalendarMonth(-1)"><ChevronLeft :size="20" aria-hidden="true" /></button>
          <strong>{{ reviewCalendarMonth.slice(0, 4) }} 年 {{ Number(reviewCalendarMonth.slice(5, 7)) }} 月</strong>
          <button type="button" aria-label="下个月" @click="shiftReviewCalendarMonth(1)"><ChevronRight :size="20" aria-hidden="true" /></button>
        </div>
        <div class="review-calendar-grid">
          <span v-for="weekday in ['一', '二', '三', '四', '五', '六', '日']" :key="weekday" class="review-calendar-weekday">{{ weekday }}</span>
          <button
            v-for="day in reviewCalendarDays"
            :key="day.date"
            type="button"
            :class="{ 'is-other-month': !day.inMonth, 'is-today': day.date === currentDate, 'is-selected': reviewCalendarSelectedDates.includes(day.date) }"
            :disabled="day.date < currentDate"
            :aria-label="`${day.date}${reviewCalendarSelectedDates.includes(day.date) ? '，已选中' : ''}`"
            :aria-pressed="reviewCalendarSelectedDates.includes(day.date)"
            @click="toggleReviewCalendarDate(day.date)"
          >{{ day.day }}</button>
        </div>
        <div class="review-calendar-selection">
          <strong>已选 {{ reviewCalendarSelectedDates.length }} 天</strong>
          <p v-if="reviewCalendarSelectedDates.length === 0">点击日历中的日期进行选择。再次点击可取消。</p>
          <div v-else class="review-calendar-selected-dates">
            <button v-for="date in reviewCalendarSelectedDates" :key="date" type="button" :aria-label="`取消 ${date}`" @click="toggleReviewCalendarDate(date)">{{ date }} ×</button>
          </div>
        </div>
        <div class="review-calendar-actions">
          <button type="button" @click="closeReviewCalendar">取消</button>
          <button class="review-register-save" type="submit" :disabled="reviewCalendarSelectedDates.length === 0 || selectedReviewItemIds(reviewCalendarTask.id).length === 0">安排复习</button>
        </div>
      </form>
    </div>

    <div v-if="showTimerModal && runningTimer" class="modal timer-modal">
      <section class="modal-box timer-modal-box">
        <button class="modal-close-button" type="button" title="关闭计时弹窗" @click="closeTimerModal">
          <X :size="30" stroke-width="3" aria-hidden="true" />
        </button>
        <div class="timer-hero">
          <span class="timer-type"><Clock :size="19" stroke-width="2.6" aria-hidden="true" />{{ timerTypeLabels[runningTimer.type] }}</span>
          <h3>{{ runningTimer.name }}</h3>
          <strong class="timer-display">{{ formatTimerDisplay(currentTimerSeconds()) }}</strong>
          <p v-if="runningTimer.pendingEntry">计时已结束，用时已保留，等待确认保存。</p>
          <p v-else-if="!runningTimer.firstStartedAt">尚未开始，点击开始后会记录起点。</p>
          <p v-else-if="runningTimer.paused">已暂停，可以继续计时或修改保存时长。</p>
          <p v-else-if="runningTimer.type === 'mock'">计时中，保存后会写入 {{ runningTimer.date }} 的练习日报。</p>
          <p v-else>计时中，保存后会写入今天的学习时长。</p>
          <button v-if="floatingTimer?.supported" class="timer-floating-button" type="button" :disabled="!runningTimer.firstStartedAt || floatingTimer.opening" @click="openStopwatchFloating">
            <Copy :size="14" aria-hidden="true" />{{ floatingTimer.isOpen && floatingMode === 'stopwatch' ? '查看悬浮窗' : '悬浮计时' }}
          </button>
          <p v-else class="timer-floating-note">当前浏览器不支持悬浮计时，请使用电脑端新版 Chrome。</p>
          <p v-if="floatingTimer?.openError" role="status">{{ floatingTimer.openError }}</p>
          <p v-if="timerSaveMessage" role="status">{{ timerSaveMessage }}</p>
        </div>
        <div class="timer-body">
          <div class="timer-time-range">
            <span><Clock :size="22" stroke-width="2.6" aria-hidden="true" />计时时段</span>
            <strong>{{ timerPreviewRange(runningTimer) }}</strong>
            <ChevronRight :size="26" stroke-width="2.4" aria-hidden="true" />
          </div>
          <div class="timer-edit-field">
            <span class="timer-edit-title"><i aria-hidden="true"></i>保存时长</span>
            <div class="timer-duration-inputs">
              <label class="timer-duration-card timer-duration-card-hours">
                <span class="timer-duration-icon"><Clock :size="23" stroke-width="2.4" aria-hidden="true" /></span>
                <input
                  type="number"
                  inputmode="numeric"
                  min="0"
                  :value="timerEditPartValue('hours')"
                  aria-label="小时"
                  :disabled="Boolean(runningTimer.pendingEntry)"
                  @input="updateTimerEditPart('hours', ($event.target as HTMLInputElement).value)"
                >
                <small>时</small>
              </label>
              <span class="timer-duration-separator" aria-hidden="true">:</span>
              <label class="timer-duration-card timer-duration-card-minutes">
                <span class="timer-duration-icon"><Clock :size="23" stroke-width="2.4" aria-hidden="true" /></span>
                <input
                  type="number"
                  inputmode="numeric"
                  min="0"
                  max="59"
                  :value="timerEditPartValue('minutes')"
                  aria-label="分钟"
                  :disabled="Boolean(runningTimer.pendingEntry)"
                  @input="updateTimerEditPart('minutes', ($event.target as HTMLInputElement).value)"
                >
                <small>分</small>
              </label>
              <span class="timer-duration-separator" aria-hidden="true">:</span>
              <label class="timer-duration-card timer-duration-card-seconds">
                <span class="timer-duration-icon"><Clock :size="23" stroke-width="2.4" aria-hidden="true" /></span>
                <input
                  type="number"
                  inputmode="numeric"
                  min="0"
                  max="59"
                  :value="timerEditPartValue('seconds')"
                  aria-label="秒"
                  :disabled="Boolean(runningTimer.pendingEntry)"
                  @input="updateTimerEditPart('seconds', ($event.target as HTMLInputElement).value)"
                >
                <small>秒</small>
              </label>
            </div>
          </div>
          <div class="timer-control-row">
            <button class="timer-start-button" type="button" :disabled="Boolean(runningTimer.pendingEntry)" @click="toggleActiveTimer">
              <span class="timer-start-icon">
                <Pause v-if="!runningTimer.paused" :size="25" fill="currentColor" stroke-width="0" aria-hidden="true" />
                <Play v-else :size="25" fill="currentColor" stroke-width="0" aria-hidden="true" />
              </span>
              <span>{{ timerActionLabel() }}</span>
              <small v-if="!runningTimer.firstStartedAt">（点击开始后记录起点）</small>
            </button>
            <button class="timer-restart-button" type="button" :disabled="Boolean(runningTimer.pendingEntry)" @click="resetTimer">
              <RotateCcw :size="25" stroke-width="2.5" aria-hidden="true" />
              <span>重新计时</span>
              <small>清零并重新开始</small>
            </button>
          </div>
        </div>
        <div class="timer-footer-actions">
          <button class="timer-discard-button" type="button" :disabled="Boolean(runningTimer.pendingEntry)" @click="discardRunningTimer">
            <span class="timer-footer-title">
              <Trash2 :size="26" stroke-width="2.4" aria-hidden="true" />
              <span>取消计时</span>
            </span>
            <small>放弃此次计时，不保存记录</small>
          </button>
          <button class="timer-save-button primary" type="button" @click="saveRunningTimer">
            <span class="timer-footer-title">
              <Save :size="27" stroke-width="2.4" aria-hidden="true" />
              <span>{{ runningTimer.pendingEntry ? '重试保存' : '保存时长' }}</span>
            </span>
            <small>保存当前时长记录</small>
          </button>
        </div>
      </section>
    </div>

    <div v-if="showPomodoroModal && runningPomodoro" class="modal pomodoro-modal">
      <section class="modal-box pomodoro-modal-box">
        <button class="modal-close-button" type="button" title="关闭番茄钟弹窗" @click="closePomodoroModal">
          <X :size="28" stroke-width="3" aria-hidden="true" />
        </button>
        <div class="pomodoro-hero" :class="{ 'is-break': runningPomodoro.stage === 'break' }">
          <span class="pomodoro-type">
            <span aria-hidden="true">{{ runningPomodoro.stage === 'break' ? '☕' : '🍅' }}</span>
            {{ runningPomodoro.stage === 'break'
              ? '休息时间'
              : ((runningPomodoro.roundCount ?? 1) > 1
                ? `${isReviewPomodoro ? '复习番茄钟' : '番茄钟'} · 第 ${runningPomodoro.roundCount} 轮`
                : (isReviewPomodoro ? '复习番茄钟' : '题型番茄钟')) }}
          </span>
          <h3>{{ pomodoroModalHeading }}</h3>
          <strong class="pomodoro-display" :class="{ 'is-complete': isPomodoroComplete() }">{{ formatPomodoroClock(pomodoroRemainingSeconds) }}</strong>
          <p>{{ pomodoroStatusMessage() }}</p>
          <button
            v-if="floatingTimer?.supported"
            class="pomodoro-floating-button"
            type="button"
            :disabled="floatingTimer.opening"
            @click="openPomodoroFloating"
          >
            <Copy :size="14" aria-hidden="true" />{{ floatingTimer.isOpen && floatingMode === 'pomodoro' ? '查看悬浮窗' : '弹出悬浮窗' }}
          </button>
          <p v-else class="pomodoro-floating-note">当前浏览器不支持悬浮计时，请使用电脑端新版 Chrome。</p>
          <p v-if="floatingTimer?.openError" class="pomodoro-floating-status" role="status">{{ floatingTimer.openError }}</p>
          <p v-if="pomodoroSaveMessage" class="pomodoro-floating-status" role="status">{{ pomodoroSaveMessage }}</p>
        </div>

        <div class="pomodoro-body">
          <section v-if="isReviewPomodoro" class="pomodoro-setting-block pomodoro-review-switcher">
            <div class="pomodoro-review-switcher-row">
              <div class="pomodoro-review-current">
                <span class="pomodoro-review-label">当前复习</span>
                <span class="pomodoro-chip-dot" :style="{ background: taskAccentByName(runningPomodoro.name) }" aria-hidden="true" />
                <strong>{{ runningPomodoro.name }}</strong>
                <span v-if="pomodoroReviewPlan" class="pomodoro-review-progress">{{ pomodoroReviewPlan.completed }}/{{ pomodoroReviewPlan.target }}</span>
              </div>
              <button
                v-if="pomodoroReviewPlans.length > 0"
                type="button"
                class="pomodoro-review-toggle"
                :disabled="Boolean(runningPomodoro.firstStartedAt)"
                :aria-expanded="reviewPomodoroSwitcherOpen"
                @click="reviewPomodoroSwitcherOpen = !reviewPomodoroSwitcherOpen"
              >
                <span>{{ reviewPomodoroSwitcherOpen ? '收起' : '切换复习' }}</span>
                <ChevronDown class="pomodoro-review-chevron" :class="{ 'is-open': reviewPomodoroSwitcherOpen }" :size="13" :stroke-width="2.4" aria-hidden="true" />
              </button>
            </div>
            <div v-if="reviewPomodoroSwitcherOpen && !runningPomodoro.firstStartedAt" class="pomodoro-review-grid" role="group" aria-label="选择今日待复习任务">
              <button
                v-for="plan in pomodoroReviewPlans"
                :key="plan.id"
                type="button"
                class="pomodoro-review-grid-item"
                :class="{
                  active: runningPomodoro.reviewPlanId === plan.id,
                  'is-done': plan.completed >= plan.target,
                }"
                :title="`${reviewPlanTaskName(plan)} · ${isCustomReviewPlan(plan) ? (plan.completed >= plan.target ? '已完成' : '待复习') : `${plan.completed}/${plan.target}`}`"
                @click="changeReviewPomodoroPlan(plan.id)"
              >
                <span class="pomodoro-review-grid-name">
                  <span class="pomodoro-chip-dot" :style="{ background: plan.examType ? taskTypeColor(plan.examType) : taskAccentByName(reviewPlanTaskName(plan)) }" aria-hidden="true" />
                  <span>{{ reviewPlanTaskName(plan) }}</span>
                </span>
                <span class="pomodoro-review-grid-meta">
                  {{ isCustomReviewPlan(plan) ? (plan.completed >= plan.target ? '✓' : '自定义') : `${plan.completed}/${plan.target}` }}
                </span>
              </button>
              <button
                type="button"
                class="pomodoro-review-grid-item"
                :class="{ active: !runningPomodoro.reviewPlanId }"
                :title="FREE_REVIEW_POMODORO_NAME"
                @click="changeReviewPomodoroPlan('__free__')"
              >
                <span class="pomodoro-review-grid-name">
                  <span class="pomodoro-chip-dot" style="background: #654ec8" aria-hidden="true" />
                  <span>{{ FREE_REVIEW_POMODORO_NAME }}</span>
                </span>
                <span class="pomodoro-review-grid-meta">随时开</span>
              </button>
            </div>
          </section>

          <section class="pomodoro-setting-block">
            <div class="pomodoro-setting-heading">
              <span class="pomodoro-setting-title">专注时长</span>
              <span v-if="pomodoroSelectedExamType" class="pomodoro-default-badge">{{ pomodoroSelectedExamType }} 预设：{{ pomodoroSelectedDefaultMinutes }} 分钟</span>
            </div>
            <div class="pomodoro-duration-options">
              <button
                v-for="option in visiblePomodoroDurationOptions"
                :key="option.seconds"
                type="button"
                :class="{ active: runningPomodoro.durationSeconds === option.seconds }"
                :disabled="Boolean(runningPomodoro.firstStartedAt)"
                @click="setPomodoroDuration(option.seconds)"
              >
                <strong>{{ option.value }}</strong>
                <small>{{ option.unit }}</small>
                <span v-if="runningPomodoro.durationSeconds === option.seconds" class="pomodoro-duration-check"><Check :size="12" stroke-width="3.2" aria-hidden="true" /></span>
              </button>
            </div>
            <div class="pomodoro-duration-custom-bar">
              <label class="pomodoro-custom-inline">
                <span>自定义</span>
                <input
                  type="number"
                  inputmode="numeric"
                  :min="MIN_POMODORO_MINUTES"
                  :max="MAX_POMODORO_MINUTES"
                  step="1"
                  :value="pomodoroCustomMinutesInput"
                  :disabled="Boolean(runningPomodoro.firstStartedAt)"
                  aria-label="自定义专注分钟数"
                  @input="handlePomodoroCustomMinutesInput(($event.target as HTMLInputElement).value)"
                >
                <span>分钟</span>
                <small>（休 {{ pomodoroBreakDurationLabel(runningPomodoro.durationSeconds) }}）</small>
              </label>
              <button
                v-if="pomodoroSelectedExamType && runningPomodoro.durationSeconds >= MIN_POMODORO_MINUTES * 60"
                type="button"
                class="pomodoro-save-default-btn"
                :class="{ 'is-saved': pomodoroMatchesExamDefault }"
                :disabled="pomodoroMatchesExamDefault"
                @click="saveCurrentPomodoroAsExamDefault"
              >
                <Check v-if="pomodoroMatchesExamDefault" :size="13" :stroke-width="2.5" aria-hidden="true" />
                {{ pomodoroMatchesExamDefault ? `已是 ${pomodoroSelectedExamType} 预设` : `设为 ${pomodoroSelectedExamType} 预设（${pomodoroCurrentMinutes}分）` }}
              </button>
            </div>
          </section>

          <label v-if="floatingTimer?.supported" class="pomodoro-auto-pip-bar">
            <input v-model="pomodoroAutoPip" type="checkbox">
            <span>开始专注时自动弹出悬浮窗</span>
            <small>本机偏好</small>
          </label>

          <section v-if="isReviewPomodoro" class="pomodoro-setting-block pomodoro-itemized-note">
            <strong>复习番茄钟</strong>
            <p>本次专注将记入今日复习时长；复习完成量请在下方复习卡片中登记。</p>
          </section>
          <section v-else-if="pomodoroTask?.trackingMode === 'count_only'" class="pomodoro-setting-block pomodoro-progress-field">
            <span class="pomodoro-setting-title">本次进度（可不填）</span>
            <div class="pomodoro-progress-layout">
              <div class="pomodoro-progress-main">
                <div class="pomodoro-progress-input-row">
                  <div>
                    <span>当前这一遍</span>
                    <strong>{{ taskQuestionProgress(pomodoroTask) }} / {{ taskSummaryTarget(pomodoroTask) }}</strong>
                  </div>
                  <label>
                    <span>学到第</span>
                    <input
                      type="number"
                      inputmode="numeric"
                      :min="taskQuestionProgress(pomodoroTask)"
                      :max="taskSummaryTarget(pomodoroTask)"
                      :placeholder="String(taskQuestionProgress(pomodoroTask))"
                      :value="pomodoroProgressInput"
                      @input="updatePomodoroProgressInput(($event.target as HTMLInputElement).value)"
                    >
                    <span>题</span>
                  </label>
                </div>
                <p v-if="pomodoroProgressError" class="pomodoro-progress-message error">{{ pomodoroProgressError }}</p>
                <p v-else-if="pomodoroProgressPreview" class="pomodoro-progress-message">{{ pomodoroProgressPreview }}</p>
                <p v-else class="pomodoro-progress-message muted">留空只保存番茄时长；填写后自动更新今日和{{ pomodoroTask.roundModeEnabled ? '当前轮' : '总' }}进度。</p>
              </div>
              <div class="pomodoro-progress-overview" :style="{ '--pomodoro-progress-angle': `${pomodoroProgressPercent * 3.6}deg` }">
                <span>今日进度</span>
                <strong>{{ pomodoroProgressPercent }}%</strong>
                <small>{{ pomodoroTask.roundModeEnabled ? '当前轮' : '当前遍' }} {{ taskQuestionProgress(pomodoroTask) }}/{{ taskSummaryTarget(pomodoroTask) }}</small>
              </div>
            </div>
          </section>
          <section v-else-if="pomodoroTask" class="pomodoro-setting-block pomodoro-itemized-note">
            <strong>该任务按篇目记录</strong>
            <p>可以保存番茄时长；完成篇目请回到今日任务中勾选。</p>
          </section>

          <div class="pomodoro-control-row">
            <button
              v-if="runningPomodoro.stage === 'break'"
              class="pomodoro-start-button is-continue-next"
              type="button"
              @click="continueNextPomodoroRound"
            >
              <span class="pomodoro-start-icon">
                <Play :size="20" fill="currentColor" stroke-width="0" aria-hidden="true" />
              </span>
              {{ runningPomodoro.focusSaved ? '继续下一轮' : '存并继续下一轮' }}
            </button>
            <button v-else class="pomodoro-start-button" type="button" :disabled="isPomodoroComplete()" @click="togglePomodoro">
              <span class="pomodoro-start-icon">
                <Pause v-if="!runningPomodoro.paused" :size="23" fill="currentColor" stroke-width="0" aria-hidden="true" />
                <Play v-else :size="23" fill="currentColor" stroke-width="0" aria-hidden="true" />
              </span>
              {{ pomodoroActionLabel() }}
            </button>
            <button class="pomodoro-reset-button" type="button" @click="resetPomodoro">
              <RotateCcw :size="21" stroke-width="2.5" aria-hidden="true" />
              重置番茄钟
            </button>
          </div>
        </div>

        <div class="pomodoro-footer-actions">
          <button class="pomodoro-cancel-button" type="button" @click="cancelPomodoro()">
            <Trash2 :size="21" stroke-width="2.4" aria-hidden="true" />
            <span><strong>{{ runningPomodoro.focusSaved ? '结束休息' : '取消番茄钟' }}</strong><small>{{ runningPomodoro.focusSaved ? '专注已保存，结束当前休息' : '不保存本次记录' }}</small></span>
          </button>
          <button class="pomodoro-save-button" type="button" @click="savePomodoro()">
            <Save :size="22" stroke-width="2.4" aria-hidden="true" />
            <span>
              <strong>{{ runningPomodoro.focusSaved ? '关闭弹窗' : '保存番茄钟' }}</strong>
              <small>{{ runningPomodoro.focusSaved ? '专注已保存，休息继续计时' : (!isReviewPomodoro && pomodoroTask?.trackingMode === 'count_only') ? '保存时长和可选进度' : '保存本次专注时长' }}</small>
            </span>
          </button>
        </div>
      </section>
    </div>

    <dialog ref="dailyAmountDialog" class="modal-box settings-dialog daily-amount-dialog" aria-labelledby="daily-amount-title" @close="dailyAmountTaskId = ''">
      <form v-if="dailyAmountTask" @submit.prevent="saveDailyAmount">
        <header>
          <button class="modal-close-button" type="button" aria-label="关闭弹窗" @click="dailyAmountDialog?.close()">×</button>
          <span class="settings-eyebrow">计划设置 · 练题节奏</span>
          <h3 id="daily-amount-title">设置每日题量与排期</h3>
          <p>{{ dailyAmountTask.platform }} · {{ taskDisplayName(dailyAmountTask) }}</p>
        </header>
        <div class="settings-dialog-body">
          <div class="schedule-scope-picker">
            <div class="schedule-scope-picker-head">
              <span>练题排期（自由指定）</span>
              <small v-if="dailyAmountTask.roundModeEnabled" class="schedule-scope-hint">轮刷不含仅周末，避免短轮次无周末可练</small>
            </div>
            <div class="schedule-scope-grid" :class="{ 'is-three': dailyAmountTask.roundModeEnabled }" role="group" aria-label="练题排期">
              <button type="button" :aria-pressed="dailyAmountScope === 'all'" @click="selectDailyAmountScope('all')">
                <strong>全周均等</strong>
                <small>周一～周日相同</small>
              </button>
              <button type="button" :aria-pressed="dailyAmountScope === 'weekday'" @click="selectDailyAmountScope('weekday')">
                <strong>仅工作日</strong>
                <small>周一～周五，周末休</small>
              </button>
              <button v-if="!dailyAmountTask.roundModeEnabled" type="button" :aria-pressed="dailyAmountScope === 'weekend'" @click="selectDailyAmountScope('weekend')">
                <strong>仅周末</strong>
                <small>周六～周日，平时休</small>
              </button>
              <button type="button" :aria-pressed="dailyAmountScope === 'split'" @click="selectDailyAmountScope('split')">
                <strong>工作日/周末分设</strong>
                <small>手动分别填题量</small>
              </button>
            </div>
          </div>

          <div v-if="dailyAmountScope !== 'split'" class="amount-mode" role="group" aria-label="题量模式">
            <button type="button" autofocus :aria-pressed="dailyAmountMode === 'auto'" @click="dailyAmountMode = 'auto'">自动均摊</button>
            <button type="button" :aria-pressed="dailyAmountMode === 'manual'" @click="dailyAmountMode = 'manual'">手动设置</button>
          </div>

          <div v-if="dailyAmountScope === 'split'" class="daily-split-fields">
            <label class="daily-amount-field">
              <span>工作日每天（{{ dailyAmountTask.trackingMode === 'itemized' ? '篇' : '题' }}）</span>
              <input v-model="dailyWeekdayInput" type="number" min="1" step="1" inputmode="numeric" placeholder="例如 3" required>
            </label>
            <label class="daily-amount-field">
              <span>周末每天（{{ dailyAmountTask.trackingMode === 'itemized' ? '篇' : '题' }}）</span>
              <input v-model="dailyWeekendInput" type="number" min="1" step="1" inputmode="numeric" placeholder="例如 12" required>
            </label>
          </div>
          <label v-else-if="dailyAmountMode === 'manual'" class="daily-amount-field">
            <span>{{ dailyAmountScope === 'weekday' ? '工作日每天做多少' : dailyAmountScope === 'weekend' ? '周末每天做多少' : '每天做多少' }}{{ dailyAmountTask.trackingMode === 'itemized' ? '篇' : '题' }}</span>
            <input v-model="dailyAmountInput" type="number" min="1" step="1" inputmode="numeric" placeholder="例如 7" required>
          </label>
          <p v-else class="daily-amount-auto-hint">
            <template v-if="dailyAmountScope === 'weekday'">
              仅按剩余 {{ dailyAmountRemainingScheduledDays }} 个工作日自动均摊，周末休息。当前建议工作日每天 {{ dailyAmountPreviewAmounts?.weekday ?? 0 }}{{ dailyAmountTask.trackingMode === 'itemized' ? '篇' : '题' }}。
            </template>
            <template v-else-if="dailyAmountScope === 'weekend'">
              仅按剩余 {{ dailyAmountRemainingScheduledDays }} 个周末自动均摊，工作日休息。当前建议周末每天 {{ dailyAmountPreviewAmounts?.weekend ?? 0 }}{{ dailyAmountTask.trackingMode === 'itemized' ? '篇' : '题' }}。
            </template>
            <template v-else>
              根据剩余{{ dailyAmountTask.trackingMode === 'itemized' ? '篇目' : '题量' }}和计划截止日计算。当前建议每天 {{ dailyAmountPreviewAmounts?.weekday ?? 0 }}{{ dailyAmountTask.trackingMode === 'itemized' ? '篇' : '题' }}。
            </template>
          </p>

          <div class="daily-amount-preview" aria-live="polite">
            <template v-if="dailyAmountPreview">
              <div class="daily-amount-preview-head">
                <div>
                  <span>{{ dailyAmountTask.roundModeEnabled ? '预计本轮完成日期' : '预计完成日期' }}</span>
                  <strong>{{ formatForecastDate(dailyAmountPreview.finishDate, true) }}（{{ weekdayLabel(dailyAmountPreview.finishDate) }}）</strong>
                </div>
                <span v-if="dailyAmountPreview.daysLate" class="daily-amount-late">比截止日晚 {{ dailyAmountPreview.daysLate }} 天</span>
                <span v-else-if="dailyAmountPreview.daysEarly" class="daily-amount-ontime">提前 {{ dailyAmountPreview.daysEarly }} 天</span>
                <span v-else class="daily-amount-ontime">刚好按期</span>
              </div>
              <span>还剩 {{ dailyAmountPreview.remaining }}{{ dailyAmountTask.trackingMode === 'itemized' ? '篇' : '题' }} · 每周合计 {{ dailyAmountPreview.weeklyTotal }}{{ dailyAmountTask.trackingMode === 'itemized' ? '篇' : '题' }} · 最后一天做 {{ dailyAmountPreview.finishDayAmount }}{{ dailyAmountTask.trackingMode === 'itemized' ? '篇' : '题' }}</span>
              <span>共需 {{ dailyAmountPreview.studyDays }} 个练题日（含 {{ dailyAmountPreview.weekdayStudyDays }} 个工作日 + {{ dailyAmountPreview.weekendStudyDays }} 个周末）</span>
              <div class="daily-week-bars" aria-hidden="true">
                <div v-for="bar in dailyAmountWeekBars" :key="bar.label" class="daily-week-bar-col" :class="{ 'is-weekend': bar.isWeekend, 'is-rest': bar.amount === 0 }">
                  <span>{{ bar.amount > 0 ? bar.amount : '休' }}</span>
                  <div class="daily-week-bar-track"><i :style="{ height: `${bar.heightPercent}%` }" /></div>
                  <small>{{ bar.label }}</small>
                </div>
              </div>
            </template>
            <span v-else-if="!dailyAmountFormValid">填写正整数后实时估算完成日期。</span>
            <span v-else-if="taskTotalTarget(dailyAmountTask) === 0 && !dailyAmountTask.roundCleared">设置题库量后可估算日期。</span>
            <span v-else>{{ dailyAmountTask.roundModeEnabled && !dailyAmountTask.roundCleared ? '本轮题量已完成。' : '任务已完成。' }}</span>
            <small>按真实周一～周五与周六～周日历估算。{{ dailyAmountTask.roundModeEnabled ? '下轮题量确定后会重新估算。' : '' }}</small>
          </div>
          <p v-if="dailyAmountError" class="correction-error" role="alert">{{ dailyAmountError }}</p>
        </div>
        <div class="settings-actions">
          <button class="ghost" type="button" @click="dailyAmountDialog?.close()">取消</button>
          <button class="primary" type="submit" :disabled="!dailyAmountFormValid">保存</button>
        </div>
      </form>
    </dialog>

    <div v-if="roundSetupTask" class="modal settings-overlay">
      <form class="modal-box settings-dialog round-flow-modal" @submit.prevent="submitRoundSetup">
        <header>
          <button class="modal-close-button" type="button" title="关闭弹窗" @click="closeRoundSetup">×</button>
          <span class="settings-eyebrow">手动开启错题轮刷</span>
          <h3>{{ roundSetupTask.platform }} · {{ taskDisplayName(roundSetupTask) }}</h3>
          <p>选择你当前要开始的轮次。系统只记录每轮题量，不记录颜色或具体题目。</p>
        </header>
        <div class="settings-dialog-body">
          <div class="round-stage-picker">
            <span>从第几轮开始</span>
            <div>
              <button v-for="stage in ([1, 2, 3, 4] as TaskRoundStage[])" :key="stage" type="button" :class="[`round-stage-${stage}`, { active: roundSetupStage === stage }]" @click="selectRoundSetupStage(stage)">第 {{ stage }} 轮</button>
            </div>
          </div>
          <div class="round-amounts">
            <label class="round-flow-field">
              <span>完整题库总量</span>
              <input v-model="roundSetupTargetInput" type="number" min="1" inputmode="numeric" placeholder="例如 200" @input="roundSetupError = ''">
            </label>
            <label v-if="roundSetupStage > 1" class="round-flow-field">
              <span>第 {{ roundSetupStage }} 轮当前题量</span>
              <input v-model="roundSetupCurrentTargetInput" type="number" min="1" :max="roundSetupTargetInput || undefined" inputmode="numeric" placeholder="填写平台当前标记数" @input="roundSetupError = ''">
            </label>
          </div>
          <div class="round-flow-explainer">
            <span><b>第 1 轮 · 30%</b>完整题库</span>
            <span><b>第 2 轮 · 20%</b>第一轮标记数</span>
            <span><b>第 3、4 轮 · 各 15%</b>第二轮标记数</span>
            <span><b>最后 20%</b>错题缓冲</span>
          </div>
          <p v-if="roundSetupTask.completed > 0 && roundSetupStage === 1" class="round-flow-note">现有进度会继承到第 1 轮，开启后从 {{ Math.min(Math.max(0, Number(roundSetupTargetInput) || 0), taskRoundCompleted(roundSetupTask)) }} / {{ Math.max(0, Number(roundSetupTargetInput) || 0) }} 继续。</p>
          <p v-else-if="roundSetupTask.completed > 0" class="round-flow-note">现有 {{ roundSetupTask.completed }} 题进度会保留在累计练习量中，第 {{ roundSetupStage }} 轮从 0 开始。</p>
          <p v-if="roundSetupStage > 1" class="round-flow-note">完整题库总量用于以后重新全量开始；本次进度按第 {{ roundSetupStage }} 轮当前题量计算。</p>
          <p v-if="roundSetupError" class="correction-error">{{ roundSetupError }}</p>
        </div>
        <div class="settings-actions">
          <button class="ghost" type="button" @click="closeRoundSetup">取消</button>
          <button class="primary" type="submit">开启第 {{ roundSetupStage }} 轮</button>
        </div>
      </form>
    </div>

    <dialog ref="roundTargetDialog" class="modal-box settings-dialog round-target-dialog" aria-labelledby="round-target-title" @close="roundTargetDraftTask = undefined">
      <form v-if="roundTargetDraftTask" novalidate @submit.prevent="saveRoundTarget">
        <header>
          <button class="modal-close-button" type="button" aria-label="关闭弹窗" @click="roundTargetDialog?.close()">×</button>
          <span class="settings-eyebrow">错题轮刷</span>
          <h3 id="round-target-title">修改本轮题量</h3>
          <p>{{ roundTargetDraftTask.platform }} · {{ taskDisplayName(roundTargetDraftTask) }}</p>
          <p>{{ roundStageLabel(roundTargetDraftTask) }}</p>
        </header>
        <div class="settings-dialog-body">
          <label class="daily-amount-field">
            <span>本轮总题量（含已完成）</span>
            <input v-model="roundTargetInput" type="number" :min="Math.max(1, roundTargetDraftTask.roundCompleted)" :max="roundTargetDraftTask.target" step="1" inputmode="numeric" required autofocus @input="roundTargetError = ''">
          </label>
          <div class="daily-amount-preview" aria-live="polite">
            <span>本轮进度</span>
            <strong>{{ roundTargetDraftTask.roundCompleted }} / {{ roundTargetDraftTask.roundTarget }}<template v-if="parsedRoundTarget !== undefined && parsedRoundTarget !== roundTargetDraftTask.roundTarget"> → {{ roundTargetDraftTask.roundCompleted }} / {{ parsedRoundTarget }}</template></strong>
          </div>
          <p v-if="roundTargetError" class="correction-error" role="alert">{{ roundTargetError }}</p>
        </div>
        <div class="settings-actions">
          <button class="ghost" type="button" @click="roundTargetDialog?.close()">取消</button>
          <button class="primary" type="submit">保存</button>
        </div>
      </form>
    </dialog>

    <div v-if="pendingPassTask" class="modal settings-overlay">
      <form class="modal-box settings-dialog round-flow-modal" @submit.prevent="startNextPass" @keydown.esc="passDialogId = ''">
        <header>
          <button type="button" class="modal-close-button" title="稍后开始" @click="passDialogId = ''">×</button>
          <span class="settings-eyebrow">第 {{ taskCurrentRound(pendingPassTask) }} 遍已完成</span>
          <h3>{{ pendingPassTask.platform }} · {{ taskDisplayName(pendingPassTask) }}</h3>
          <p v-for="(size, index) in pendingPassTask.passTargets?.slice(0, taskCurrentRound(pendingPassTask))" :key="index">第 {{ index + 1 }} 遍　{{ size }} / {{ size }} 题</p>
        </header>
        <div class="settings-dialog-body">
          <label class="round-flow-field">
            <span>下一遍题库总数</span>
            <input v-model.number="nextBankSize" type="number" required min="1" step="1" inputmode="numeric">
          </label>
          <p class="round-flow-note">题库有变化时可直接修改。下一遍从 0 开始，今天已刷的题仍计入今日进度。</p>
        </div>
        <div class="settings-actions">
          <button type="button" class="ghost" @click="passDialogId = ''">取消</button>
          <button type="submit" class="primary">开始第 {{ taskCurrentRound(pendingPassTask) + 1 }} 遍</button>
        </div>
      </form>
    </div>

    <div v-if="roundAdvanceTask" class="modal settings-overlay" @keydown.esc="closeRoundAdvance">
      <form class="modal-box settings-dialog round-flow-modal" @submit.prevent="submitRoundAdvance">
        <header>
          <button class="modal-close-button" type="button" title="关闭弹窗" @click="closeRoundAdvance">×</button>
          <span class="settings-eyebrow">完成{{ roundAdvanceTask.roundStage === 4 ? '本遍巩固' : `第 ${roundAdvanceTask.roundStage} 轮` }}</span>
          <h3>{{ roundAdvanceTask.platform }} · {{ taskDisplayName(roundAdvanceTask) }}</h3>
          <p>本轮 {{ roundAdvanceTask.roundCompleted }} / {{ roundAdvanceTask.roundTarget }} 已完成，请选择继续刷还是直接结束本任务。</p>
        </header>
        <div class="settings-dialog-body">
          <div class="round-advance-mode-grid" role="group" aria-label="本轮完成后的处理方式">
            <button
              type="button"
              :aria-pressed="roundAdvanceMode === 'continue'"
              @click="selectRoundAdvanceMode('continue')"
            >
              <strong>{{ roundAdvanceTask.roundStage === 4 ? '继续刷错题' : '继续下一轮' }}</strong>
              <small>填写平台剩余标记数</small>
            </button>
            <button
              type="button"
              :aria-pressed="roundAdvanceMode === 'finish'"
              @click="selectRoundAdvanceMode('finish')"
            >
              <strong>直接结束本任务</strong>
              <small>彻底结束并归档到已完成</small>
            </button>
          </div>
          <template v-if="roundAdvanceMode === 'continue'">
            <label class="round-flow-field">
              <span>平台剩余标记数</span>
              <input v-model="roundRemainingInput" type="number" min="0" :max="roundAdvanceTask.roundTarget" inputmode="numeric" placeholder="输入剩余标记题数（0 表示清零）" @input="handleRoundRemainingInput">
            </label>
            <p class="round-flow-note">{{ roundAdvanceTask.roundStage === 4 ? '大于 0 将进入错题缓冲，每天建议刷剩余题量的一半；若剩余天数不足，会提高推荐量。' : '系统会把这个数字作为下一轮的目标题量。' }}</p>
          </template>
          <div v-if="isEndingRoundAdvance" class="round-finish-followup">
            <p class="round-finish-summary">当前「{{ roundAdvanceTask.platform }} · {{ taskDisplayName(roundAdvanceTask) }}」将彻底结束并收纳到「已完成」，历史轮刷与今日练习记录全部保留。</p>
            <div class="round-finish-question">之后还需要继续练习 {{ roundAdvanceTask.name }} 吗？</div>
            <div class="round-finish-options" role="group" aria-label="是否继续练习该题型">
              <button
                type="button"
                :aria-pressed="roundFinishCreateNext"
                @click="roundFinishCreateNext = true; roundAdvanceError = ''"
              >
                <span class="round-finish-option-head">
                  <strong>需要，新建 {{ roundAdvanceTask.name }} 任务去设置</strong>
                  <em>前往计划设置</em>
                </span>
                <small>自动创建新的 {{ roundAdvanceTask.name }} 任务，跳转到计划设置页填写题库类型、题库量等配置。</small>
              </button>
              <button
                type="button"
                :aria-pressed="!roundFinishCreateNext"
                @click="roundFinishCreateNext = false; roundAdvanceError = ''"
              >
                <strong>不需要，仅结束当前任务</strong>
                <small>归档到已完成即可，不再新增任务。</small>
              </button>
            </div>
          </div>
          <p v-if="roundAdvanceError" class="correction-error">{{ roundAdvanceError }}</p>
        </div>
        <div class="settings-actions">
          <button class="ghost" type="button" @click="closeRoundAdvance">取消</button>
          <button class="primary" type="submit">{{ isEndingRoundAdvance ? (roundFinishCreateNext ? '结束并去计划设置' : '确认结束任务') : (roundAdvanceTask.roundStage === 4 ? '进入下一遍' : '进入下一轮') }}</button>
        </div>
      </form>
    </div>

    <div v-if="importTaskId" class="modal settings-overlay">
      <form class="modal-box settings-dialog import-modal" @submit.prevent="applyImportSubItems">
        <header>
          <button class="modal-close-button" type="button" aria-label="关闭弹窗" @click="closeImportModal">×</button>
          <span class="settings-eyebrow">篇目管理</span>
          <h3>批量导入篇目</h3>
          <p>每行一个篇目名称，保存后会追加到当前任务的子项目列表。</p>
        </header>
        <div class="settings-dialog-body">
          <textarea v-model="importText" rows="10" placeholder="WE01 - Education&#10;WE02 - Technology&#10;WE03 - Environment"></textarea>
        </div>
        <div class="settings-actions">
          <button class="ghost" type="button" @click="closeImportModal">取消</button>
          <button class="primary" type="submit">导入</button>
        </div>
      </form>
    </div>

    <div v-if="correctionTask" class="modal settings-overlay">
      <form class="modal-box settings-dialog correction-modal" @submit.prevent="submitCorrection">
        <header>
          <button class="modal-close-button" type="button" title="关闭弹窗" @click="closeCorrectionModal">×</button>
          <span class="settings-eyebrow">修正{{ correctionTask.roundModeEnabled ? '当前轮' : '总' }}进度</span>
          <h3>{{ taskDisplayName(correctionTask) }}</h3>
          <p>请输入截至今天{{ correctionTask.roundModeEnabled ? '当前轮' : '总' }}进度的真实完成数量，不是今天新增完成量。</p>
        </header>
        <div class="settings-dialog-body">
          <div class="correction-summary">
            <span>当前记录</span>
            <strong>{{ taskProgressCompleted(correctionTask) }} / {{ taskTotalTarget(correctionTask) }} {{ correctionTask.trackingMode === 'itemized' ? '篇' : '题' }}</strong>
          </div>
          <label class="correction-field">
            <span>截至今天{{ correctionTask.roundModeEnabled ? '当前轮' : '总' }}进度的真实完成数量</span>
            <input
              ref="correctionField"
              v-model="correctionAmountInput"
              type="number"
              inputmode="numeric"
              min="0"
              :max="taskTotalTarget(correctionTask)"
              :aria-label="`${taskDisplayName(correctionTask)} 截至今天进度的真实完成数量`"
              @input="correctionError = ''"
            >
          </label>
          <p v-if="correctionError" class="correction-error">{{ correctionError }}</p>
        </div>
        <div class="settings-actions">
          <button class="ghost" type="button" @click="closeCorrectionModal">取消</button>
          <button class="primary" type="submit">保存修正</button>
        </div>
      </form>
    </div>

    <div v-if="platformSwitchTask" class="modal settings-overlay">
      <form class="modal-box settings-dialog platform-switch-modal" @submit.prevent="submitPlatformSwitch">
        <header>
          <button class="modal-close-button" type="button" title="关闭弹窗" @click="closePlatformSwitchModal">×</button>
          <span class="settings-eyebrow">切换学习平台</span>
          <h3>切换 {{ platformSwitchTask.name }} 学习平台</h3>
          <p>原任务会进入“暂不安排”，已有进度和学习记录不会被覆盖。</p>
        </header>
        <div class="settings-dialog-body">
          <div class="platform-switch-source">
            <div>
              <span>当前任务</span>
              <strong>{{ platformSwitchTask.platform }} · {{ formatTaskFrequencies(platformSwitchTask) }}</strong>
            </div>
            <b>{{ platformSwitchTask.completed }} / {{ taskTotalTarget(platformSwitchTask) }}</b>
          </div>
          <div class="platform-switch-fields">
            <label>切换到
              <span class="select-control">
                <select v-model="platformSwitchTarget" @change="platformSwitchError = ''">
                  <option v-for="platform in practicePlatforms" :key="platform" :value="platform" :disabled="platform === platformSwitchTask.platform">{{ platform }}</option>
                </select>
                <ChevronDown class="select-control-icon" :size="16" stroke-width="2.4" aria-hidden="true" />
              </span>
            </label>
            <label v-if="!platformSwitchExistingTask">题库量
              <input v-model.number="platformSwitchTargetCount" type="number" min="1" inputmode="numeric" placeholder="请输入题库数量" @input="platformSwitchError = ''">
            </label>
          </div>
          <div class="platform-switch-frequency-field">
            <div class="platform-switch-frequency-head">
              <span>题库频率（可多选）</span>
              <small>{{ formatTaskFrequencyList(platformSwitchFrequencies) }}</small>
            </div>
            <div class="platform-switch-frequency-grid" role="group" aria-label="选择题库频率">
              <button
                v-for="option in frequencyTypes"
                :key="option"
                type="button"
                class="frequency-option-item"
                :class="{ 'is-full': option === '全题库' }"
                :aria-pressed="platformSwitchFrequencies.includes(option)"
                @click="togglePlatformSwitchFrequency(option)"
              >
                <span class="frequency-option-check" aria-hidden="true">
                  <Check v-if="platformSwitchFrequencies.includes(option)" :size="11" stroke-width="3" />
                </span>
                <span>{{ option }}</span>
              </button>
            </div>
          </div>
          <div v-if="platformSwitchExistingTask" class="platform-switch-existing" :class="{ active: platformSwitchExistingTask.planStatus === 'active' }">
            <strong>{{ platformSwitchExistingTask.planStatus === 'shelved' ? '找到之前暂不安排的任务' : '当前计划已存在相同任务' }}</strong>
            <p>{{ platformSwitchExistingTask.platform }} · {{ taskDisplayName(platformSwitchExistingTask) }}，已完成 {{ platformSwitchExistingTask.completed }} / {{ taskTotalTarget(platformSwitchExistingTask) }}。</p>
            <span v-if="platformSwitchExistingTask.planStatus === 'shelved'">确认后会继续这项已有任务，不会重复创建。</span>
          </div>
          <div class="platform-switch-impact">
            <p><Check :size="15" />{{ platformSwitchTask.platform }}进度保留为 {{ platformSwitchTask.completed }} / {{ taskTotalTarget(platformSwitchTask) }}</p>
            <p><Check :size="15" />原任务不再生成每日学习量，也不会计算逾期</p>
          </div>
          <p v-if="platformSwitchError" class="correction-error">{{ platformSwitchError }}</p>
        </div>
        <div class="settings-actions">
          <button class="ghost" type="button" @click="closePlatformSwitchModal">取消</button>
          <button class="primary" type="submit">{{ platformSwitchExistingTask?.planStatus === 'shelved' ? `暂不安排${platformSwitchTask.platform}，继续${platformSwitchTarget}` : `暂不安排${platformSwitchTask.platform}，开始${platformSwitchTarget}` }}</button>
        </div>
      </form>
    </div>

    <div v-if="restoreTask" class="modal settings-overlay">
      <form class="modal-box settings-dialog restore-task-modal" @submit.prevent="submitRestoreTask">
        <header>
          <button class="modal-close-button" type="button" title="关闭弹窗" @click="closeRestoreTaskModal">×</button>
          <span class="settings-eyebrow">重新纳入计划</span>
          <h3>{{ restoreTask.platform }} · {{ taskDisplayName(restoreTask) }}</h3>
          <p>已有进度 {{ restoreTask.completed }} / {{ taskTotalTarget(restoreTask) }}，重新安排后将从现有进度继续。</p>
        </header>
        <div class="settings-dialog-body">
          <div v-if="restoreConflictTask" class="restore-conflict-warning">
            <strong>{{ restoreConflictTask.platform }} · {{ taskDisplayName(restoreConflictTask) }} 仍在进行中</strong>
            <p>同一题型一次只安排一个未完成的平台任务。请先完成或暂不安排当前 {{ restoreConflictTask.name }} 任务。</p>
          </div>
          <p class="restore-task-note">任务日期将重新跟随总计划，今日建议量会按剩余数量重新计算。</p>
        </div>
        <div class="settings-actions">
          <button class="ghost" type="button" @click="closeRestoreTaskModal">取消</button>
          <button class="primary" type="submit" :disabled="Boolean(restoreConflictTask)">加入计划</button>
        </div>
      </form>
    </div>

    <div v-if="!IS_LOCAL_DEV && !appPassword" class="modal password-modal">
      <form class="modal-box password-modal-box" @submit.prevent="submitPassword">
        <h3>输入访问密码</h3>
        <p>密码会保存在本机浏览器，用于读取和保存 Cloudflare D1 中的学习进度。</p>
        <input v-model="passwordInput" name="app-password" type="password" autocomplete="current-password" placeholder="访问密码">
        <p v-if="passwordError" class="password-error">{{ passwordError }}</p>
        <div class="actions">
          <button type="submit">进入</button>
        </div>
      </form>
    </div>

  </main>
</template>
