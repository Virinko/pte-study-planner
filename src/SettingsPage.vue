<script setup lang="ts">
import { CalendarDays, Check, ChevronDown, ClipboardList, Ellipsis, Flag, Pause, RotateCcw, Trash2 } from '@lucide/vue';
import { computed, nextTick, ref, watch } from 'vue';
import {
  DEFAULT_POMODORO_MINUTES,
  estimateTaskFocusMinutes,
  examTypeOptions,
  formatEstimateMinutes,
  formatTaskFrequencies,
  frequencyTypes,
  MAX_POMODORO_ESTIMATE_VALUE,
  MAX_POMODORO_MINUTES,
  MIN_POMODORO_MINUTES,
  normalizeSubItem,
  normalizeTask,
  POMODORO_PRESET_MINUTES,
  pomodoroBreakSecondsForDuration,
  pomodoroEstimateRuleForExamType,
  pomodoroExamTypeKey,
  pomodoroMinutesForExamType,
  practicePlatforms,
  speakingExamTypes,
  taskFrequencyTypes,
  taskInitials,
  taskPriorityOptions,
  toggleTaskFrequencyType,
} from './normalize';
import { addDays, passProgress, resizePasses, buildSchedule, daysBetweenInclusive, isTaskManualDailyAmount, pct, taskCurrentRound, taskPlannedAmounts, taskProgressCompleted, taskRoundCompleted, taskRoundDeadlines, taskRoundPlanEndDate, taskScheduleForecast, taskScheduleScope, taskTotalTarget } from './planner';
import type { ActiveFrequencyType, Phase, PhaseSchedule, PomodoroEstimateMode, PracticePlatform, StudyData, SubItem, Task, TaskRoundHistoryEntry, TrackingMode } from './types';

type TodayTargetDiffRow = { task: Task; current: number; latest: number };

const props = defineProps<{
  active: boolean;
  data: Readonly<StudyData>;
  currentDate: string;
  phase?: PhaseSchedule;
  schedule: readonly PhaseSchedule[];
  phaseProgress: readonly PhaseSchedule[];
  activePlanTasks: readonly Task[];
  todayTasks: readonly Task[];
  todayFrozenTargetByTask: Readonly<Record<string, number>>;
  todayDynamicTargetByTask: Readonly<Record<string, number>>;
  todayLogByTask: Readonly<Record<string, number>>;
  saveLocal: (next: StudyData) => boolean;
  toggleMockExam: (phaseId: string, examId: string) => void;
  refreshTodayTargets: () => void;
  restartSingleTask: (task: Task) => void;
  restartStudyPlan: () => void;
  restartRoundCycle: (task: Task) => void;
  openRoundSetup: (task: Task) => void;
  openRoundAdvance: (task: Task) => void;
  openRoundTargetDialog: (task: Task) => void;
  openDailyAmountDialog: (task: Task) => void;
  openPassDialog: (task: Task) => void;
  openPlatformSwitchModal: (task: Task, platform: PracticePlatform) => void;
  openRestoreTaskModal: (task: Task) => void;
  openImportModal: (taskId: string) => void;
  updateTaskSubItems: (taskId: string, updater: (items: SubItem[]) => SubItem[]) => void;
  isTaskCompletedOverall: (task: Task) => boolean;
  taskCompletionDate: (task: Task) => string;
  taskSummaryTarget: (task: Task) => number;
  taskSummaryCompleted: (task: Task) => number;
  taskDisplayName: (task: Task) => string;
  taskTypeColor: (type: string) => string;
  taskTypeSoftColor: (type: string) => string;
  badgeInk: Record<string, string>;
  taskPriorityScore: (name: string) => number;
  taskPriorityRank: (name: string) => number;
  roundStageClass: (task: Task) => string;
  roundStageLabel: (task: Task) => string;
  manualTaskCompletedToday: (task: Task) => number;
  plannedDailyTarget: (task: Task, phase: PhaseSchedule) => number;
  formatForecastDate: (date: string) => string;
}>();

const trackingModes: { value: TrackingMode; label: string }[] = [
  { value: 'count_only', label: '只记数量' },
  { value: 'itemized', label: '记录篇目' },
];
const mockExamDateDrafts = ref<Record<string, string>>({});
const mockExamNameDrafts = ref<Record<string, string>>({});

const priorityExpanded = ref(true);
const priorities = computed(() => taskPriorityOptions.map(item => ({
  ...item,
  colors: {
    '--taccent': props.taskTypeColor(item.name),
    '--tsoft': item.name === 'SGD' ? '#ECFCCB' : props.taskTypeSoftColor(item.name),
    '--tink': props.badgeInk[item.name],
  },
})));

const mockSchedules = computed(() => props.phaseProgress.map(phase => {
  const exams = phase.mockExams ?? [];
  const nextDate = exams.filter(exam => !exam.completed && exam.date > props.currentDate)
    .map(exam => exam.date).sort()[0];
  return {
    phase,
    cards: exams.map(exam => {
      // ISO date-only strings parse at UTC midnight, independent of daylight saving.
      const days = (Date.parse(exam.date) - Date.parse(props.currentDate)) / 86400000;
      const status = exam.completed ? 'done' : days === 0 ? 'today' : days < 0 ? 'past'
        : exam.date === nextDate ? 'next' : 'later';
      const label = exam.completed ? '已完成' : days === 0 ? '就是今天' : days < 0 ? '已过日期' : `${days} 天后`;
      return { ...exam, status, label };
    }),
  };
}));

const taskMenu = ref<{ id: string; trigger: HTMLButtonElement; above: boolean } | null>(null);
const frequencyMenu = ref<{ id: string; trigger: HTMLButtonElement; above: boolean } | null>(null);
const frequencySubOptions = frequencyTypes.filter((item): item is Exclude<ActiveFrequencyType, '全题库'> => item !== '全题库');
const highlightedTaskId = ref('');
let highlightTaskTimer: number | undefined;
const pomodoroDurationDialog = ref<HTMLDialogElement | null>(null);
const pomodoroDialogTaskId = ref('');
const pomodoroDialogExamType = ref('');
const pomodoroDialogTaskLabel = ref('');
const pomodoroDialogTaskUnit = ref<'篇' | '题'>('题');
const pomodoroDialogMinutes = ref(String(DEFAULT_POMODORO_MINUTES));
const pomodoroDialogEstimateMode = ref<PomodoroEstimateMode>('rounds');
const pomodoroDialogEstimateValue = ref('1');
const pomodoroDialogError = ref('');

const pomodoroDialogTask = computed(() => props.data.tasks.find((task) => task.id === pomodoroDialogTaskId.value));

const pomodoroDialogParsedMinutes = computed(() => {
  const value = Number(pomodoroDialogMinutes.value);
  return Number.isInteger(value) && value >= MIN_POMODORO_MINUTES && value <= MAX_POMODORO_MINUTES ? value : null;
});

const pomodoroDialogParsedEstimateValue = computed(() => {
  const value = Number(pomodoroDialogEstimateValue.value);
  return Number.isInteger(value) && value >= 1 && value <= MAX_POMODORO_ESTIMATE_VALUE ? value : null;
});

const pomodoroDialogFormValid = computed(() => pomodoroDialogParsedMinutes.value !== null && pomodoroDialogParsedEstimateValue.value !== null);

const pomodoroDialogBreakMinutes = computed(() => {
  const minutes = pomodoroDialogParsedMinutes.value ?? DEFAULT_POMODORO_MINUTES;
  return Math.round(pomodoroBreakSecondsForDuration(minutes * 60) / 60);
});

const pomodoroDialogPreview = computed(() => {
  const task = pomodoroDialogTask.value;
  const key = pomodoroDialogExamType.value;
  const minutes = pomodoroDialogParsedMinutes.value;
  const value = pomodoroDialogParsedEstimateValue.value;
  if (!task || !key || minutes === null || value === null) return null;
  const targetPhase = props.phaseProgress.find((phase) => phase.id === task.phaseId) || props.phaseProgress[0];
  if (!targetPhase) return null;
  const amounts = taskPlannedAmounts(task, targetPhase, props.currentDate, props.data.settings.dayTypeOverrides);
  const draftSettings = {
    pomodoroDurations: { [key]: minutes },
    pomodoroEstimates: { [key]: { mode: pomodoroDialogEstimateMode.value, value } },
  };
  const unit = pomodoroDialogTaskUnit.value;
  return {
    weekdayAmount: amounts.weekday,
    weekendAmount: amounts.weekend,
    weekdayEstimate: estimateTaskFocusMinutes(draftSettings, key, amounts.weekday, unit),
    weekendEstimate: estimateTaskFocusMinutes(draftSettings, key, amounts.weekend, unit),
  };
});

function taskPomodoroMinutes(task: Task) {
  return pomodoroMinutesForExamType(props.data.settings, task.name);
}

function isCustomTaskPomodoro(task: Task) {
  const { hasCustomDuration, hasCustomRule } = pomodoroEstimateRuleForExamType(props.data.settings, task.name);
  return hasCustomDuration || hasCustomRule;
}

function openPomodoroDurationDialog(task: Task) {
  const key = pomodoroExamTypeKey(task.name);
  if (!key) return;
  const { rule } = pomodoroEstimateRuleForExamType(props.data.settings, task.name);
  pomodoroDialogTaskId.value = task.id;
  pomodoroDialogExamType.value = key;
  pomodoroDialogTaskLabel.value = `${task.platform} · ${props.taskDisplayName(task)}`;
  pomodoroDialogTaskUnit.value = task.trackingMode === 'itemized' ? '篇' : '题';
  pomodoroDialogMinutes.value = String(taskPomodoroMinutes(task));
  pomodoroDialogEstimateMode.value = rule.mode;
  pomodoroDialogEstimateValue.value = String(rule.value);
  pomodoroDialogError.value = '';
  void nextTick(() => {
    if (pomodoroDurationDialog.value && !pomodoroDurationDialog.value.open) {
      pomodoroDurationDialog.value.showModal();
    }
  });
}

function selectPomodoroEstimateMode(mode: PomodoroEstimateMode) {
  if (pomodoroDialogEstimateMode.value === mode) return;
  pomodoroDialogEstimateMode.value = mode;
  pomodoroDialogError.value = '';
  if (mode === 'rounds') {
    pomodoroDialogEstimateValue.value = '1';
    return;
  }
  const task = pomodoroDialogTask.value;
  if (task && task.trackingMode !== 'itemized') {
    const targetPhase = props.phaseProgress.find((phase) => phase.id === task.phaseId) || props.phaseProgress[0];
    const amounts = targetPhase
      ? taskPlannedAmounts(task, targetPhase, props.currentDate, props.data.settings.dayTypeOverrides)
      : { weekday: 0, weekend: 0 };
    const suggested = amounts.weekday || amounts.weekend || 10;
    pomodoroDialogEstimateValue.value = String(Math.min(MAX_POMODORO_ESTIMATE_VALUE, Math.max(1, suggested)));
  } else {
    pomodoroDialogEstimateValue.value = '1';
  }
}

function closePomodoroDurationDialog() {
  pomodoroDurationDialog.value?.close();
  pomodoroDialogTaskId.value = '';
  pomodoroDialogExamType.value = '';
  pomodoroDialogError.value = '';
}

function savePomodoroDurationDialog() {
  const key = pomodoroDialogExamType.value;
  if (!key) return;
  const minutes = pomodoroDialogParsedMinutes.value;
  const estimateValue = pomodoroDialogParsedEstimateValue.value;
  if (minutes === null) {
    pomodoroDialogError.value = `单次时长请输入 ${MIN_POMODORO_MINUTES} 到 ${MAX_POMODORO_MINUTES} 之间的整数分钟。`;
    return;
  }
  if (estimateValue === null) {
    pomodoroDialogError.value = `预估数量请输入 1 到 ${MAX_POMODORO_ESTIMATE_VALUE} 之间的整数。`;
    return;
  }
  const nextDurations = { ...(props.data.settings.pomodoroDurations || {}) };
  if (minutes === DEFAULT_POMODORO_MINUTES) delete nextDurations[key];
  else nextDurations[key] = minutes;

  const nextEstimates = { ...(props.data.settings.pomodoroEstimates || {}) };
  if (pomodoroDialogEstimateMode.value === 'rounds' && estimateValue === 1) delete nextEstimates[key];
  else nextEstimates[key] = { mode: pomodoroDialogEstimateMode.value, value: estimateValue };

  const settings: StudyData['settings'] = {
    startDate: props.data.settings.startDate,
    deadline: props.data.settings.deadline,
    ...(props.data.settings.dayTypeOverrides ? { dayTypeOverrides: props.data.settings.dayTypeOverrides } : {}),
    ...(Object.keys(nextDurations).length ? { pomodoroDurations: nextDurations } : {}),
    ...(Object.keys(nextEstimates).length ? { pomodoroEstimates: nextEstimates } : {}),
  };
  if (!props.saveLocal({ ...props.data, settings })) return;
  closePomodoroDurationDialog();
}

function focusTaskRow(taskId: string) {
  highlightedTaskId.value = taskId;
  window.clearTimeout(highlightTaskTimer);
  highlightTaskTimer = window.setTimeout(() => {
    if (highlightedTaskId.value === taskId) highlightedTaskId.value = '';
  }, 6000);
  void nextTick(() => {
    const row = document.querySelector<HTMLElement>(`.settings-task-table .task-table-row[data-task-id="${CSS.escape(taskId)}"]`);
    if (!row) return;
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    row.querySelector<HTMLInputElement>('label[data-label="题库量"] input')?.focus({ preventScroll: true });
  });
}

defineExpose({ openPomodoroDurationDialog, focusTaskRow });

function toggleTaskMenu(id: string, event: MouseEvent) {
  frequencyMenu.value = null;
  const trigger = event.currentTarget as HTMLButtonElement;
  const bounds = trigger.getBoundingClientRect();
  const spaceBelow = window.innerHeight - bounds.bottom;
  taskMenu.value = taskMenu.value?.id === id ? null : {
    id, trigger, above: spaceBelow < 196 && bounds.top > spaceBelow,
  };
}

function closeTaskMenu() {
  taskMenu.value?.trigger.focus({ preventScroll: true });
  taskMenu.value = null;
}

function toggleFrequencyMenu(id: string, event: MouseEvent) {
  taskMenu.value = null;
  const trigger = event.currentTarget as HTMLButtonElement;
  const bounds = trigger.getBoundingClientRect();
  const spaceBelow = window.innerHeight - bounds.bottom;
  frequencyMenu.value = frequencyMenu.value?.id === id ? null : {
    id, trigger, above: spaceBelow < 290 && bounds.top > spaceBelow,
  };
}

function closeFrequencyMenu() {
  frequencyMenu.value?.trigger.focus({ preventScroll: true });
  frequencyMenu.value = null;
}

function handleToggleTaskFrequency(task: Task, option: ActiveFrequencyType) {
  const current = taskFrequencyTypes(task);
  const next = toggleTaskFrequencyType(current, option);
  if (next.length === current.length && next.every((item, index) => item === current[index])) return;
  updateTask(task.id, {
    frequencyType: next[0],
    frequencyTypes: next.length > 1 ? next : undefined,
  });
}

function frequencyPopoverHint(task: Task) {
  const selected = taskFrequencyTypes(task);
  if (selected.some((item) => !frequencyTypes.includes(item as ActiveFrequencyType))) {
    return '当前含旧标签，点选任意项即可更新';
  }
  if (selected.length === 1 && selected[0] === '全题库') return '点下方细分类可直接切换并多选';
  if (selected.length > 1) return `已组合：${selected.join(' + ')}`;
  return '可继续勾选其他频率组合，至少保留 1 项';
}

watch(() => props.active, (isActive) => {
  taskMenu.value = null;
  frequencyMenu.value = null;
  if (!isActive) {
    window.clearTimeout(highlightTaskTimer);
    highlightedTaskId.value = '';
  }
});

watch(frequencyMenu, (menu, _, onCleanup) => {
  if (!menu) return;
  function dismissOutside(event: Event) {
    if (!menu?.trigger.parentElement?.contains(event.target as Node)) frequencyMenu.value = null;
  }
  document.addEventListener('pointerdown', dismissOutside);
  document.addEventListener('focusin', dismissOutside);
  onCleanup(() => {
    document.removeEventListener('pointerdown', dismissOutside);
    document.removeEventListener('focusin', dismissOutside);
  });
});

watch(taskMenu, (menu, _, onCleanup) => {
  if (!menu) return;
  function dismissOutside(event: Event) {
    if (!menu?.trigger.parentElement?.contains(event.target as Node)) taskMenu.value = null;
  }
  document.addEventListener('pointerdown', dismissOutside);
  document.addEventListener('focusin', dismissOutside);
  onCleanup(() => {
    document.removeEventListener('pointerdown', dismissOutside);
    document.removeEventListener('focusin', dismissOutside);
  });
});

function compactForecastDate(date: string) {
  const sameYear = date.slice(0, 4) === props.currentDate.slice(0, 4);
  return (sameYear ? date.slice(5) : date).replaceAll('-', '/');
}

const activeRoundTaskCount = computed(() => props.activePlanTasks.filter((task) => task.roundModeEnabled && !task.roundCleared).length);
const shelvedTasks = computed(() => props.data.tasks
  .filter((task) => task.planStatus === 'shelved')
  .sort((a, b) => (b.shelvedAt || '').localeCompare(a.shelvedAt || '')));

const planTotalDays = computed(() => daysBetweenInclusive(props.data.settings.startDate, props.data.settings.deadline));
const planRemainingDays = computed(() => {
  const today = props.currentDate;
  if (today < props.data.settings.startDate) return planTotalDays.value;
  if (today > props.data.settings.deadline) return 0;
  return daysBetweenInclusive(today, props.data.settings.deadline);
});
const planElapsedDays = computed(() => Math.max(0, planTotalDays.value - planRemainingDays.value));
const planTimePercent = computed(() => pct(planElapsedDays.value, planTotalDays.value));

const todayTargetDiffRows = computed<TodayTargetDiffRow[]>(() => props.todayTasks
  .filter((task) => !isTaskManualDailyAmount(task))
  .map((task) => ({
    task,
    current: props.todayFrozenTargetByTask[task.id] ?? 0,
    latest: props.todayDynamicTargetByTask[task.id] ?? 0,
  }))
  .filter((row) => (props.todayLogByTask[row.task.id] || 0) > 0 && row.current !== row.latest));
const todayTargetDiffRowsByPhase = computed(() => todayTargetDiffRows.value.reduce<Record<string, TodayTargetDiffRow[]>>((acc, row) => {
  const rows = acc[row.task.phaseId] || [];
  rows.push(row);
  acc[row.task.phaseId] = rows;
  return acc;
}, {}));
const hasTodayTargetSnapshot = computed(() => Boolean(props.data.dailyTargets?.[props.currentDate]));
const shouldShowTodayTargetRefresh = computed(() => hasTodayTargetSnapshot.value && todayTargetDiffRows.value.length > 0);

function formatTodayTargetRefreshSummary(rows: TodayTargetDiffRow[]) {
  const changed = rows.length;
  const currentTotal = rows.reduce((sum, row) => sum + row.current, 0);
  const latestTotal = rows.reduce((sum, row) => sum + row.latest, 0);
  return `${changed} 个任务的最新建议已变化：当前合计 ${currentTotal}，最新建议 ${latestTotal}`;
}

function shouldShowTodayTargetRefreshForPhase(phaseId: string) {
  return shouldShowTodayTargetRefresh.value && Boolean(todayTargetDiffRowsByPhase.value[phaseId]?.length);
}

function todayTargetRefreshSummaryForPhase(phaseId: string) {
  return formatTodayTargetRefreshSummary(todayTargetDiffRowsByPhase.value[phaseId] || []);
}

const taskGroups = computed(() => props.phaseProgress.map((phase) => ({
  phase,
  tasks: props.activePlanTasks.filter((task) => task.phaseId === phase.id && (!props.isTaskCompletedOverall(task) || task.completionArchived === false)),
})));
const savedDailyAmountForecasts = computed(() => Object.fromEntries(taskGroups.value.flatMap((group) => group.tasks
  .filter((task) => isTaskManualDailyAmount(task) || taskScheduleScope(task) !== 'all')
  .map((task) => {
    const amounts = taskPlannedAmounts(task, group.phase, props.currentDate, props.data.settings.dayTypeOverrides);
    return [task.id, taskScheduleForecast(task, group.phase, amounts, props.currentDate, props.manualTaskCompletedToday(task), props.data.settings.dayTypeOverrides)];
  }))));

function computePhaseWorkload(group: { phase: PhaseSchedule; tasks: Task[] }) {
  const weekday = { tasks: 0, nonSpeaking: 0, speaking: 0, estimatedMinutes: 0 };
  const weekend = { tasks: 0, nonSpeaking: 0, speaking: 0, estimatedMinutes: 0 };
  for (const task of group.tasks) {
    if (props.isTaskCompletedOverall(task)) continue;
    const amounts = taskPlannedAmounts(task, group.phase, props.currentDate, props.data.settings.dayTypeOverrides);
    const isSpeaking = speakingExamTypes.has(taskInitials(task.name));
    const unit = task.trackingMode === 'itemized' ? '篇' : '题';
    if (amounts.weekday > 0) {
      weekday.tasks += 1;
      weekday.estimatedMinutes += estimateTaskFocusMinutes(props.data.settings, task.name, amounts.weekday, unit).minutes;
      if (isSpeaking) weekday.speaking += amounts.weekday;
      else weekday.nonSpeaking += amounts.weekday;
    }
    if (amounts.weekend > 0) {
      weekend.tasks += 1;
      weekend.estimatedMinutes += estimateTaskFocusMinutes(props.data.settings, task.name, amounts.weekend, unit).minutes;
      if (isSpeaking) weekend.speaking += amounts.weekend;
      else weekend.nonSpeaking += amounts.weekend;
    }
  }
  const weekdayTotal = weekday.nonSpeaking + weekday.speaking;
  const weekendTotal = weekend.nonSpeaking + weekend.speaking;
  return {
    weekday: {
      ...weekday,
      total: weekdayTotal,
      nonSpeakingPercent: weekdayTotal ? pct(weekday.nonSpeaking, weekdayTotal) : 0,
      speakingPercent: weekdayTotal ? 100 - pct(weekday.nonSpeaking, weekdayTotal) : 0,
    },
    weekend: {
      ...weekend,
      total: weekendTotal,
      nonSpeakingPercent: weekendTotal ? pct(weekend.nonSpeaking, weekendTotal) : 0,
      speakingPercent: weekendTotal ? 100 - pct(weekend.nonSpeaking, weekendTotal) : 0,
    },
    weeklyTotal: weekdayTotal * 5 + weekendTotal * 2,
    weeklyEstimatedMinutes: weekday.estimatedMinutes * 5 + weekend.estimatedMinutes * 2,
  };
}

const workloadSummaryByPhase = computed(() => Object.fromEntries(taskGroups.value.map((group) => [group.phase.id, computePhaseWorkload(group)])));

function dailyAmountButtonLabel(task: Task, phase: PhaseSchedule) {
  const unit = task.trackingMode === 'itemized' ? '篇' : '题';
  const scope = taskScheduleScope(task);
  const amounts = taskPlannedAmounts(task, phase, props.currentDate, props.data.settings.dayTypeOverrides);
  const mode = isTaskManualDailyAmount(task) ? '手动' : '自动';
  if (scope === 'split') return `工${amounts.weekday} / 末${amounts.weekend}${unit}`;
  if (scope === 'weekday') return `${mode} · 工${amounts.weekday}${unit}`;
  if (scope === 'weekend') return `${mode} · 末${amounts.weekend}${unit}`;
  return `${mode} · ${amounts.weekday}${unit}`;
}

function dailyAmountButtonTitle(task: Task, phase: PhaseSchedule) {
  const unit = task.trackingMode === 'itemized' ? '篇' : '题';
  const scope = taskScheduleScope(task);
  const amounts = taskPlannedAmounts(task, phase, props.currentDate, props.data.settings.dayTypeOverrides);
  const mode = isTaskManualDailyAmount(task) ? '手动设置' : '自动均摊';
  if (scope === 'split') return `工作日/周末分设 · 工作日 ${amounts.weekday}${unit}，周末 ${amounts.weekend}${unit}`;
  if (scope === 'weekday') return `仅工作日（${mode}）· 工作日 ${amounts.weekday}${unit}，周末休息`;
  if (scope === 'weekend') return `仅周末（${mode}）· 周末 ${amounts.weekend}${unit}，工作日休息`;
  return `全周均等（${mode}）· 每天 ${amounts.weekday}${unit}`;
}

const completedSettingsTasks = computed(() => props.activePlanTasks
  .filter((task) => props.isTaskCompletedOverall(task) && task.completionArchived !== false)
  .map((task) => ({
    ...task,
    phaseName: props.phaseProgress.find((phase) => phase.id === task.phaseId)?.name || '未分配阶段',
    totalTarget: taskTotalTarget(task),
    progressCompleted: taskProgressCompleted(task),
    summaryTarget: props.taskSummaryTarget(task),
    summaryCompleted: props.taskSummaryCompleted(task),
    completedDate: props.taskCompletionDate(task),
  }))
  .sort((a, b) => (b.completedDate || '').localeCompare(a.completedDate || '')));

function updateSettings(patch: Partial<StudyData['settings']>) {
  const settings = { ...props.data.settings, ...patch };
  const phases = syncPhaseBoundaries(props.data.phases, settings);
  props.saveLocal({ ...props.data, settings, phases });
}

function updatePhase(id: string, patch: Partial<Phase>) {
  const sorted = [...props.data.phases].sort((a, b) => a.order - b.order);
  const firstId = sorted[0]?.id;
  const lastId = sorted[sorted.length - 1]?.id;
  const settings = {
    ...props.data.settings,
    ...(id === firstId && patch.startDate ? { startDate: patch.startDate } : {}),
    ...(id === lastId && patch.endDate ? { deadline: patch.endDate } : {}),
  };
  const phases = syncPhaseBoundaries(
    props.data.phases.map((item) => item.id === id ? { ...item, ...patch } : item),
    settings,
  );
  props.saveLocal({ ...props.data, settings, phases });
}

function addMockExam(phase: PhaseSchedule) {
  const date = mockExamDateDrafts.value[phase.id] || '';
  if (!date || date < phase.startDate) {
    alert(`请选择不早于 ${phase.startDate} 的模考日期。`);
    return;
  }
  const source = props.data.phases.find((item) => item.id === phase.id);
  if (!source || source.mockExams?.some((exam) => exam.date === date)) {
    alert('总计划在该日期已经安排了模考。');
    return;
  }
  const name = mockExamNameDrafts.value[phase.id]?.trim() || '模考日';
  const mockExams = [...(source.mockExams || []), { id: crypto.randomUUID(), date, name, completed: false }];
  mockExamDateDrafts.value = { ...mockExamDateDrafts.value, [phase.id]: '' };
  mockExamNameDrafts.value = { ...mockExamNameDrafts.value, [phase.id]: '' };
  props.saveLocal({ ...props.data, phases: props.data.phases.map((item) => item.id === phase.id ? { ...item, mockExams } : item) });
}

function deleteMockExam(phaseId: string, examId: string) {
  props.saveLocal({ ...props.data, phases: props.data.phases.map((phase) => phase.id === phaseId
    ? { ...phase, mockExams: (phase.mockExams || []).filter((exam) => exam.id !== examId) }
    : phase) });
}

function deletePhase(id: string) {
  const phases = syncPhaseBoundaries(props.data.phases.filter((item) => item.id !== id), props.data.settings);
  props.saveLocal({
    ...props.data,
    phases,
    tasks: props.data.tasks.filter((task) => task.phaseId !== id || task.planStatus === 'shelved'),
  });
}

function addPhase() {
  const last = props.schedule[props.schedule.length - 1];
  const startDate = last ? addDays(last.endDate, 1) : props.data.settings.startDate;
  const endDate = startDate > props.data.settings.deadline ? startDate : props.data.settings.deadline;
  props.saveLocal({
    ...props.data,
    phases: syncPhaseBoundaries([...props.data.phases, { id: crypto.randomUUID(), name: '新阶段', order: props.data.phases.length + 1, startDate, endDate }], props.data.settings),
  });
}

function syncPhaseBoundaries(phases: Phase[], settings: StudyData['settings']) {
  const sorted = [...phases].sort((a, b) => a.order - b.order);
  if (sorted.length === 0) return sorted;
  const firstId = sorted[0].id;
  const lastId = sorted[sorted.length - 1].id;
  return phases.map((phase) => {
    if (phase.id === firstId && phase.id === lastId) return { ...phase, startDate: settings.startDate, endDate: settings.deadline };
    if (phase.id === firstId) return { ...phase, startDate: settings.startDate };
    if (phase.id === lastId) return { ...phase, endDate: settings.deadline };
    return phase;
  });
}

function updateTaskTarget(task: Task, event: Event) {
  const input = event.target as HTMLInputElement;
  const target = Math.max(0, Math.floor(Number(input.value) || 0));
  if (task.passTargets) {
    if (task.awaitingNextPass || props.isTaskCompletedOverall(task) || target < Math.max(1, taskRoundCompleted(task))) {
      input.value = String(task.target);
      alert('已完成的遍数已锁定，本遍题量不能小于已完成量或 1。');
      return;
    }
    const next = resizePasses(task, target);
    updateTask(task.id, { target, passTargets: next.passTargets, awaitingNextPass: next.awaitingNextPass });
    return;
  }
  if (!task.roundModeEnabled) {
    updateTask(task.id, { target });
    return;
  }
  const minimumTarget = task.roundStage === 1 ? task.roundCompleted : task.roundTarget;
  if (target < minimumTarget) {
    alert(`题库总数不能小于${task.roundStage === 1 ? '本轮已完成量' : '当前轮题量'} ${minimumTarget}。`);
    input.value = String(task.target);
    return;
  }
  const nextTask = normalizeTask({
    ...task,
    target,
    ...(task.roundStage === 1 ? { roundTarget: target } : {}),
  }, props.data.phases[0]?.id || '');
  props.saveLocal({
    ...props.data,
    tasks: props.data.tasks.map((item) => item.id === task.id ? nextTask : item),
  });
}

function passSummary(task: Task) {
  const pass = passProgress(task);
  return task.passTargets?.map((size, index) => {
    const done = index < pass.index ? size : index === pass.index ? pass.done : 0;
    return `第 ${index + 1} 遍 ${done}/${size}`;
  }).join(' · ');
}

function changeRepeatCount(task: Task, event: Event) {
  const input = event.target as HTMLInputElement;
  const repeatCount = Number(input.value);
  if (!Number.isInteger(repeatCount) || repeatCount < taskCurrentRound(task) || repeatCount > 99) {
    input.value = String(task.repeatCount);
    alert('总遍数不能少于当前遍数，最多 99 遍。');
    return;
  }
  updateTask(task.id, { repeatCount, awaitingNextPass: task.awaitingNextPass || props.isTaskCompletedOverall(task) });
}

function updateTask(id: string, patch: Partial<Task>) {
  const task = props.data.tasks.find((item) => item.id === id);
  if (task && Object.prototype.hasOwnProperty.call(patch, 'completed')) {
    updateTaskCompleted(task, Number(patch.completed ?? 0), patch);
    return;
  }
  const shouldRecalculateRoundPlan = Boolean(task?.roundModeEnabled && !task.roundCleared)
    && (Object.prototype.hasOwnProperty.call(patch, 'startDate') || Object.prototype.hasOwnProperty.call(patch, 'endDate'));
  const targetPhase = shouldRecalculateRoundPlan
    ? props.schedule.find((item) => item.id === task?.phaseId) || props.schedule[0]
    : undefined;
  const tasks = props.data.tasks.map((item) => {
    if (item.id !== id) return item;
    const nextTask = normalizeTask({ ...item, ...patch }, props.data.phases[0]?.id || '');
    return shouldRecalculateRoundPlan && targetPhase
      ? { ...nextTask, roundStageEndDate: taskRoundPlanEndDate(nextTask, targetPhase, nextTask.startDate || targetPhase.startDate) }
      : nextTask;
  });
  props.saveLocal({
    ...props.data,
    tasks,
  });
}

function recalculateRoundPlanDates() {
  const targetSchedule = buildSchedule(props.data);
  const tasks = props.data.tasks.map((task) => {
    if (!task.roundModeEnabled || task.roundCleared) return task;
    const targetPhase = targetSchedule.find((item) => item.id === task.phaseId) || targetSchedule[0];
    return targetPhase
      ? { ...task, roundStageEndDate: taskRoundPlanEndDate(task, targetPhase, task.startDate || targetPhase.startDate) }
      : task;
  });
  props.saveLocal({ ...props.data, tasks });
}

function roundHistoryLabel(entry: TaskRoundHistoryEntry) {
  const stage = entry.stage === 4 && entry.pass > 1 ? `错题缓冲第 ${entry.pass - 1} 遍` : `第 ${entry.stage} 轮`;
  return `大轮次 ${entry.cycle} · ${stage}`;
}

function roundInstruction(task: Task) {
  if (task.roundStage === 1) return '刷全量；完成后填写平台剩余标记数。';
  if (task.roundStage === 2) return '只刷第一轮留下的标记题；完成后填写新的剩余标记数。';
  if (task.roundStage === 3) return '刷第二轮留下的标记题；完成后直接进入题量相同的第四轮。';
  if (task.roundPass === 1) return '按计划完成第四轮；仍有错题时会进入后 20% 的错题缓冲期。';
  return '错题缓冲期：每天至少建议刷剩余题量的一半；若剩余天数不足，会提高推荐量，直到清零。';
}

function disableRoundMode(task: Task) {
  if (!task.roundModeEnabled) return;
  if (!window.confirm('关闭轮刷后，将以当前轮完成量作为普通累计进度；轮刷历史仍会保留。确定关闭吗？')) return;
  const nextTask = normalizeTask({
    ...task,
    roundModeEnabled: false,
    completed: Math.min(task.target, task.roundCompleted),
    repeatCount: 1,
    completionArchived: true,
  }, props.data.phases[0]?.id || '');
  props.saveLocal({ ...props.data, tasks: props.data.tasks.map((item) => item.id === task.id ? nextTask : item) });
}

function handleTaskPlatformChange(task: Task, event: Event) {
  const select = event.target as HTMLSelectElement;
  const nextPlatform = select.value as PracticePlatform;
  if (nextPlatform === task.platform) return;
  if (taskProgressCompleted(task) <= 0 && (!task.roundModeEnabled || task.roundPracticeTotal <= 0)) {
    updateTask(task.id, { platform: nextPlatform });
    return;
  }
  select.value = task.platform;
  props.openPlatformSwitchModal(task, nextPlatform);
}

function shelveTask(task: Task) {
  if (!window.confirm(`将“${task.platform} ${props.taskDisplayName(task)}”移入暂不安排吗？已有进度会完整保留。`)) return;
  const shelvedAt = new Date().toISOString();
  props.saveLocal({
    ...props.data,
    tasks: props.data.tasks.map((item) => item.id === task.id ? { ...item, planStatus: 'shelved', shelvedAt } : item),
  });
}

function updateTaskCompleted(task: Task, completed: number, patch: Partial<Task> = {}) {
  const nextCompleted = Math.max(0, Math.floor(Number(completed) || 0));
  const nextTask = normalizeTask({ ...task, ...patch, completed: nextCompleted, awaitingNextPass: nextCompleted === task.completed ? task.awaitingNextPass : true }, props.data.phases[0]?.id || '');
  if (nextTask.trackingMode === 'itemized' && nextTask.subItems.length > 0) {
    props.saveLocal({ ...props.data, tasks: props.data.tasks.map((item) => item.id === task.id ? nextTask : item) });
    return;
  }
  props.saveLocal({ ...props.data, tasks: props.data.tasks.map((item) => item.id === task.id ? nextTask : item) });
}

function addTask(phaseId?: string, name = '') {
  const targetPhase = props.schedule.find((item) => item.id === phaseId) || props.phase || props.schedule[0];
  props.saveLocal({
    ...props.data,
    tasks: [
      ...props.data.tasks,
      {
        id: crypto.randomUUID(),
        phaseId: phaseId || targetPhase?.id || props.data.phases[0]?.id || '',
        planStatus: 'active',
        shelvedAt: undefined,
        name,
        platform: '多墨',
        frequencyType: '全题库',
        trackingMode: 'count_only',
        reviewEnabled: false,
        startDate: undefined,
        endDate: undefined,
        subItems: [],
        target: 0,
        repeatCount: 1,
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
      },
    ],
  });
}

function sortPhaseTasksByPriority(phaseId: string) {
  const phaseTasks = props.data.tasks
    .filter((task) => task.phaseId === phaseId && task.planStatus === 'active')
    .map((task, index) => ({ task, index }))
    .sort((a, b) => props.taskPriorityScore(b.task.name) - props.taskPriorityScore(a.task.name) || props.taskPriorityRank(a.task.name) - props.taskPriorityRank(b.task.name) || a.index - b.index)
    .map((entry) => entry.task);
  let cursor = 0;
  props.saveLocal({
    ...props.data,
    tasks: props.data.tasks.map((task) => task.phaseId === phaseId && task.planStatus === 'active' ? phaseTasks[cursor++] : task),
  });
}

function deleteTask(id: string) {
  const task = props.data.tasks.find(item => item.id === id);
  if (!task) return;
  const dailyLogs = Object.fromEntries(Object.entries(props.data.dailyLogs).map(([date, logs]) =>
    [date, logs.map(log => log.taskId === id && !log.taskName ? { ...log, taskName: task.name } : log)]));
  props.saveLocal({ ...props.data, dailyLogs, tasks: props.data.tasks.filter(item => item.id !== id) });
}

function examTypeOptionLabel(type: string) {
  const priority = taskPriorityOptions.find((item) => item.name === type);
  return priority ? `${type} ${priority.score}%` : type;
}

function taskPrioritySourceText(sources: { skill: string; percent: number }[]) {
  return sources.map((source) => `${source.skill} ${source.percent}%`).join(' + ');
}

function addSubItem(taskId: string) {
  props.updateTaskSubItems(taskId, (items) => [
    ...items,
    normalizeSubItem({ title: `新篇目 ${items.length + 1}`, status: 'not_started', familiarity: '生', round: 0, note: '' }),
  ]);
}

function updateSubItem(taskId: string, subItemId: string, patch: Partial<SubItem>) {
  props.updateTaskSubItems(taskId, (items) => items.map((item) => item.id === subItemId ? { ...item, ...patch } : item));
}

function deleteSubItem(taskId: string, subItemId: string) {
  props.updateTaskSubItems(taskId, (items) => items.filter((item) => item.id !== subItemId));
}

function generateSubItems(task: Task) {
  const prefix = taskInitials(task.name).slice(0, 3) || 'WE';
  const count = Math.max(1, task.target || 40);
  props.updateTaskSubItems(task.id, () => Array.from({ length: count }, (_, index) => normalizeSubItem({
    title: `${prefix}${String(index + 1).padStart(2, '0')}`,
    status: 'not_started',
    familiarity: '生',
    round: 0,
    note: '',
  })));
}

function restoreCompletedTask(task: Task) {
  updateTask(task.id, { completionArchived: false });
}

async function copySubItems(task: Task) {
  const text = task.subItems.map((item) => item.title.trim()).filter(Boolean).join('\n');
  if (!text) {
    alert('当前任务还没有可复制的子项目。');
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    document.execCommand('copy');
    document.body.removeChild(textarea);
  }
  alert(`已复制 ${task.subItems.length} 个子项目，可直接粘贴到批量导入。`);
}

function deleteAllSubItems(task: Task) {
  if (task.subItems.length === 0) return;
  if (!confirm(`确定删除「${task.name || '当前任务'}」的全部子项目吗？`)) return;
  props.updateTaskSubItems(task.id, () => []);
}

function taskLastStudyDate(task: Task) {
  const dates = [
    ...Object.entries(props.data.dailyLogs)
      .filter(([, logs]) => logs.some((log) => log.taskId === task.id && (log.count ?? log.amount ?? 0) > 0))
      .map(([date]) => date),
    ...task.subItems.map((item) => item.completedDate || '').filter(Boolean),
    ...props.data.studyTimeEntries.filter((entry) => entry.taskId === task.id).map((entry) => entry.date),
  ].sort((a, b) => b.localeCompare(a));
  return dates[0] || '';
}
</script>

<template>
  <section v-if="active" class="page settings-page">
    <section class="settings-planner-panel">
      <div class="settings-hero">
        <span class="settings-hero-icon"><CalendarDays :size="30" stroke-width="2.3" aria-hidden="true" /></span>
        <div>
          <h2>备考计划设置</h2>
          <p>用一个总计划管理备考周期、模考安排和各题型的独立进度。</p>
        </div>
      </div>

      <div class="settings-subheading">
        <CalendarDays :size="18" stroke-width="2.4" aria-hidden="true" />
        <h3>计划周期</h3>
      </div>
      <div class="cycle-shell">
        <div class="cycle-main">
          <div class="cycle-col">
            <div class="cycle-eyebrow">起止日期</div>
            <div class="date-range-row">
              <label class="date-field">
                <span>开始日期</span>
                <input class="clean-date" type="date" :value="data.settings.startDate" @input="updateSettings({ startDate: ($event.target as HTMLInputElement).value })">
              </label>
              <span class="range-arrow">→</span>
              <label class="date-field">
                <span>结束日期</span>
                <input class="clean-date" type="date" :value="data.settings.deadline" @input="updateSettings({ deadline: ($event.target as HTMLInputElement).value })">
              </label>
            </div>
          </div>
          <div class="cycle-col">
            <div class="cycle-eyebrow">时间概览</div>
            <div class="kpi-pair">
              <div class="mini-kpi">
                <span>计划总天数</span>
                <strong>{{ planTotalDays }} <small>天</small></strong>
              </div>
              <div class="mini-kpi accent">
                <span>距离截止还剩</span>
                <strong>{{ planRemainingDays }} <small>天</small></strong>
              </div>
            </div>
          </div>
          <div class="cycle-col">
            <div class="cycle-eyebrow">周期推进</div>
            <div class="prog-box">
              <div class="prog-top">
                <span>时间进度</span>
                <strong>{{ planTimePercent }}%</strong>
              </div>
              <div class="prog-track"><i :style="{ width: planTimePercent + '%' }" /></div>
              <div class="prog-sub">
                <span>已学习 {{ planElapsedDays }} 天</span>
                <span>剩余 {{ planRemainingDays }} 天</span>
              </div>
            </div>
          </div>
        </div>
        <div v-if="activeRoundTaskCount" class="recalc-strip">
          <div class="left">
            <span class="recalc-dot"></span>
            <span><strong>轮刷日期需要手动重算</strong>调整周期后请重算，末尾 20% 留作错题缓冲。</span>
          </div>
          <button class="recalc-btn" type="button" @click="recalculateRoundPlanDates">重新计算轮刷日期</button>
        </div>
      </div>

      <div v-for="{ phase: item, cards } in mockSchedules" :key="item.id" class="mock-block">
        <div class="mock-head">
          <div class="settings-subheading">
            <Flag :size="18" aria-hidden="true" />
            <h3>模考安排</h3>
            <span class="count-chip">已安排 {{ cards.length }} 次</span>
          </div>
          <div class="mock-form">
            <input v-model="mockExamDateDrafts[item.id]" class="clean-date" type="date" :min="item.startDate" aria-label="模考日期">
            <input v-model="mockExamNameDrafts[item.id]" class="mock-name-input" type="text" placeholder="模考名称（可选）" aria-label="模考名称">
            <button class="btn-add-mock" type="button" @click="addMockExam(item)">+ 添加模考</button>
          </div>
        </div>
        <div v-if="cards.length" class="mock-list">
          <article v-for="exam in cards" :key="exam.id" class="mock-card" :class="exam.status">
            <button class="mock-check" type="button" :title="exam.completed ? '标记未完成' : '标记完成'" @click="toggleMockExam(item.id, exam.id)">
              <Check v-if="exam.completed" :size="14" />
            </button>
            <div class="mock-info">
              <div class="top">
                <strong :title="exam.name">{{ exam.name }}</strong>
                <span class="mock-badge">{{ exam.label }}</span>
              </div>
              <time>{{ exam.date }}</time>
            </div>
            <button class="mock-del" type="button" title="删除模考安排" @click="deleteMockExam(item.id, exam.id)"><Trash2 :size="14" /></button>
          </article>
        </div>
      </div>
    </section>

    <section class="panel settings-task-panel">
      <div class="settings-task-title">
        <span class="settings-task-title-icon"><ClipboardList :size="24" stroke-width="2.4" aria-hidden="true" /></span>
        <h2>任务</h2>
      </div>
      <div class="task-priority-panel">
        <div class="task-priority-heading">
          <div>
            <h3>题型优先级</h3>
            <p>按跨科目贡分合并排序，新增任务时会按这个列表选择。</p>
          </div>
          <button class="collapse-btn" type="button" :aria-expanded="priorityExpanded" @click="priorityExpanded = !priorityExpanded">
            {{ priorityExpanded ? '收起矩阵' : '展开 4×4 矩阵' }}
            <ChevronDown :size="14" aria-hidden="true" />
          </button>
        </div>
        <div v-if="priorityExpanded" class="priority-grid-4x4">
          <article v-for="(item, index) in priorities" :key="item.name" class="prio-card"
            :class="{ 'tier-top': index < 4, 'tier-low': index >= priorities.length - 4 }" :style="item.colors">
            <div class="prio-top">
              <b class="prio-rank">{{ index + 1 }}</b>
              <strong class="prio-code">{{ item.name }}</strong>
              <span class="prio-pct">{{ item.score }}%</span>
            </div>
            <small class="prio-sources">{{ taskPrioritySourceText(item.sources) }}</small>
          </article>
        </div>
        <div v-else class="priority-collapsed-bar">
          核心梯队
          <span v-for="(item, index) in priorities.slice(0, 4)" :key="item.name" class="prio-code" :style="item.colors">
            {{ index + 1 }} {{ item.name }} {{ item.score }}%
          </span>
          共 {{ priorities.length }} 个题型，点击右侧展开完整 4×4 矩阵
        </div>
      </div>
      <div v-for="group in taskGroups" :key="group.phase.id" class="phase-task-block">
        <div class="section-heading phase-task-heading">
          <div>
            <h3>题型任务</h3>
            <p>{{ group.phase.startDate }} ~ {{ group.phase.endDate }}，所有题型独立推进</p>
          </div>
          <div class="phase-task-actions">
            <button class="ghost strong weight-sort-button" type="button" :disabled="group.tasks.length < 2" @click="sortPhaseTasksByPriority(group.phase.id)">按权重排序</button>
            <button class="ghost strong purple-soft-button" type="button" @click="addTask(group.phase.id)">+ 新增任务</button>
          </div>
        </div>
        <div v-if="shouldShowTodayTargetRefreshForPhase(group.phase.id)" class="today-target-refresh settings-target-refresh">
          <div>
            <strong>今日目标有新的建议</strong>
            <p>{{ todayTargetRefreshSummaryForPhase(group.phase.id) }}。已有今日进度的任务目标保持不变，需要时可按最新计划手动刷新。</p>
          </div>
          <button type="button" @click="refreshTodayTargets()">刷新今日目标</button>
        </div>
        <div v-if="group.tasks.length && workloadSummaryByPhase[group.phase.id]" class="schedule-load-overview">
          <div class="schedule-load-head">
            <div>
              <strong>工作日 vs 周末 · 每日负荷概览</strong>
              <span>实时汇总进行中题型，方便核对工作日是否过满、周末口语配比是否足够</span>
            </div>
            <div class="schedule-load-weekly-group">
              <span class="schedule-load-weekly">每周合计 {{ workloadSummaryByPhase[group.phase.id].weeklyTotal }} 题/篇</span>
              <span v-if="workloadSummaryByPhase[group.phase.id].weeklyEstimatedMinutes > 0" class="schedule-load-weekly-time">每周预计约 {{ formatEstimateMinutes(workloadSummaryByPhase[group.phase.id].weeklyEstimatedMinutes) }}</span>
            </div>
          </div>
          <div class="schedule-load-grid">
            <article class="schedule-load-card">
              <div class="schedule-load-top">
                <span class="schedule-scope-chip is-weekday">工作日（周一～周五）</span>
                <small>{{ workloadSummaryByPhase[group.phase.id].weekday.tasks }} 项任务</small>
                <strong>每日 {{ workloadSummaryByPhase[group.phase.id].weekday.total }} <small>题/篇</small></strong>
              </div>
              <div v-if="workloadSummaryByPhase[group.phase.id].weekday.estimatedMinutes > 0" class="schedule-load-estimate">
                <span><span aria-hidden="true">🍅</span> 每日预计专注时长</span>
                <strong>约 {{ formatEstimateMinutes(workloadSummaryByPhase[group.phase.id].weekday.estimatedMinutes) }}</strong>
              </div>
              <div class="schedule-load-bar" aria-hidden="true">
                <i class="is-other" :style="{ width: `${workloadSummaryByPhase[group.phase.id].weekday.nonSpeakingPercent}%` }" />
                <i class="is-speaking" :style="{ width: `${workloadSummaryByPhase[group.phase.id].weekday.speakingPercent}%` }" />
              </div>
              <div class="schedule-load-legend">
                <span><i class="is-other" />非口语 {{ workloadSummaryByPhase[group.phase.id].weekday.nonSpeaking }}（{{ workloadSummaryByPhase[group.phase.id].weekday.nonSpeakingPercent }}%）</span>
                <span><i class="is-speaking" />口语 {{ workloadSummaryByPhase[group.phase.id].weekday.speaking }}（{{ workloadSummaryByPhase[group.phase.id].weekday.speakingPercent }}%）</span>
              </div>
            </article>
            <article class="schedule-load-card">
              <div class="schedule-load-top">
                <span class="schedule-scope-chip is-weekend">周末（周六～周日）</span>
                <small>{{ workloadSummaryByPhase[group.phase.id].weekend.tasks }} 项任务</small>
                <strong>每日 {{ workloadSummaryByPhase[group.phase.id].weekend.total }} <small>题/篇</small></strong>
              </div>
              <div v-if="workloadSummaryByPhase[group.phase.id].weekend.estimatedMinutes > 0" class="schedule-load-estimate">
                <span><span aria-hidden="true">🍅</span> 每日预计专注时长</span>
                <strong>约 {{ formatEstimateMinutes(workloadSummaryByPhase[group.phase.id].weekend.estimatedMinutes) }}</strong>
              </div>
              <div class="schedule-load-bar" aria-hidden="true">
                <i class="is-other" :style="{ width: `${workloadSummaryByPhase[group.phase.id].weekend.nonSpeakingPercent}%` }" />
                <i class="is-speaking" :style="{ width: `${workloadSummaryByPhase[group.phase.id].weekend.speakingPercent}%` }" />
              </div>
              <div class="schedule-load-legend">
                <span><i class="is-other" />非口语 {{ workloadSummaryByPhase[group.phase.id].weekend.nonSpeaking }}（{{ workloadSummaryByPhase[group.phase.id].weekend.nonSpeakingPercent }}%）</span>
                <span><i class="is-speaking" />口语 {{ workloadSummaryByPhase[group.phase.id].weekend.speaking }}（{{ workloadSummaryByPhase[group.phase.id].weekend.speakingPercent }}%）</span>
              </div>
            </article>
          </div>
        </div>
        <div class="task-table settings-task-table">
          <div class="task-table-head">
            <span>任务</span><span>平台</span><span>频率</span><span>记录</span><span>任务日期</span><span>复习</span><span>题库量</span><span>重复</span><span>轮刷</span><span>完成</span><span>每日题量</span><span>操作</span>
          </div>
          <div v-for="task in group.tasks" :key="task.id" :data-task-id="task.id" class="task-table-row" :class="{ 'is-completed': isTaskCompletedOverall(task), 'is-highlighted': highlightedTaskId === task.id }">
            <label class="select-control table-select task-type-select table-field" data-label="任务">
              <select :value="task.name" @change="updateTask(task.id, { name: ($event.target as HTMLSelectElement).value })">
                <option v-if="!examTypeOptions.includes(task.name)" :value="task.name">{{ task.name }}</option>
                <option v-for="type in examTypeOptions" :key="type" :value="type">{{ examTypeOptionLabel(type) }}</option>
              </select>
              <ChevronDown class="select-control-icon" :size="15" stroke-width="2.4" aria-hidden="true" />
            </label>
            <label class="select-control table-select table-field" data-label="平台">
              <select
                :value="task.platform"
                :disabled="isTaskCompletedOverall(task)"
                :title="isTaskCompletedOverall(task) ? '已完成任务不能直接切换平台，请新增任务' : '有进度时切换平台会保留原任务并创建新任务'"
                @change="handleTaskPlatformChange(task, $event)"
              >
                <option v-for="platform in practicePlatforms" :key="platform" :value="platform">{{ platform }}</option>
              </select>
              <span class="task-select-value" aria-hidden="true">
                <span>{{ task.platform }}</span>
                <ChevronDown class="select-control-icon" :size="15" stroke-width="2.4" />
              </span>
            </label>
            <div class="frequency-picker table-field" data-label="频率" @keydown.esc="closeFrequencyMenu">
              <button
                class="frequency-picker-trigger"
                type="button"
                :title="formatTaskFrequencies(task)"
                :aria-label="`设置${taskDisplayName(task)}的题库频率`"
                :aria-expanded="frequencyMenu?.id === task.id"
                aria-haspopup="dialog"
                @click="toggleFrequencyMenu(task.id, $event)"
              >
                <span v-if="taskFrequencyTypes(task).length === 1" class="frequency-trigger-single">{{ taskFrequencyTypes(task)[0] }}</span>
                <span v-else-if="taskFrequencyTypes(task).length === 2" class="frequency-trigger-chips">
                  <span class="frequency-trigger-chip">{{ taskFrequencyTypes(task)[0] }}</span>
                  <span class="frequency-trigger-chip">{{ taskFrequencyTypes(task)[1] }}</span>
                </span>
                <span v-else class="frequency-trigger-chips">
                  <span class="frequency-trigger-chip">{{ taskFrequencyTypes(task)[0] }}</span>
                  <span class="frequency-trigger-chip is-count">+{{ taskFrequencyTypes(task).length - 1 }}</span>
                </span>
                <ChevronDown class="frequency-picker-chevron" :size="14" stroke-width="2.4" aria-hidden="true" />
              </button>
              <div v-if="frequencyMenu?.id === task.id" class="frequency-popover" :class="{ above: frequencyMenu.above }" role="dialog" aria-label="选择题库频率">
                <div class="frequency-popover-head">
                  <div>
                    <strong>选择题库频率</strong>
                    <span>可多选组合，至少保留 1 项</span>
                  </div>
                  <span class="frequency-popover-count">已选 {{ taskFrequencyTypes(task).length }} 项</span>
                </div>
                <button
                  type="button"
                  class="frequency-option-item is-full"
                  :aria-pressed="taskFrequencyTypes(task).includes('全题库')"
                  @click="handleToggleTaskFrequency(task, '全题库')"
                >
                  <span class="frequency-option-main">
                    <span class="frequency-option-check" aria-hidden="true">
                      <Check v-if="taskFrequencyTypes(task).includes('全题库')" :size="11" stroke-width="3" />
                    </span>
                    <span>全题库</span>
                  </span>
                  <small>全部题目</small>
                </button>
                <div class="frequency-popover-grid">
                  <button
                    v-for="option in frequencySubOptions"
                    :key="option"
                    type="button"
                    class="frequency-option-item"
                    :aria-pressed="taskFrequencyTypes(task).includes(option)"
                    @click="handleToggleTaskFrequency(task, option)"
                  >
                    <span class="frequency-option-check" aria-hidden="true">
                      <Check v-if="taskFrequencyTypes(task).includes(option)" :size="11" stroke-width="3" />
                    </span>
                    <span>{{ option }}</span>
                  </button>
                </div>
                <div class="frequency-popover-foot">
                  <span>{{ frequencyPopoverHint(task) }}</span>
                  <button type="button" class="frequency-popover-done" @click="closeFrequencyMenu">完成</button>
                </div>
              </div>
            </div>
            <label class="select-control table-select table-field" data-label="记录">
              <select :value="task.trackingMode" :disabled="task.roundModeEnabled" @change="updateTask(task.id, { trackingMode: ($event.target as HTMLSelectElement).value as TrackingMode })">
                <option v-for="mode in trackingModes" :key="mode.value" :value="mode.value">{{ mode.label }}</option>
              </select>
              <span class="task-select-value" aria-hidden="true">
                <span>{{ trackingModes.find(mode => mode.value === task.trackingMode)?.label }}</span>
                <ChevronDown class="select-control-icon" :size="15" stroke-width="2.4" />
              </span>
            </label>
            <div class="task-date-control table-field" data-label="任务日期" :class="{ expanded: task.startDate || task.endDate }">
              <label class="task-date-toggle">
                <input
                  type="checkbox"
                  :checked="Boolean(task.startDate || task.endDate)"
                  @change="($event.target as HTMLInputElement).checked ? updateTask(task.id, { startDate: task.startDate || group.phase.startDate, endDate: task.endDate || group.phase.endDate }) : updateTask(task.id, { startDate: undefined, endDate: undefined })"
                >
                设日期
              </label>
              <div v-if="task.startDate || task.endDate" class="task-date-pair">
                <input type="date" :value="task.startDate || group.phase.startDate" @input="updateTask(task.id, { startDate: ($event.target as HTMLInputElement).value || undefined })">
                <input type="date" :value="task.endDate || group.phase.endDate" @input="updateTask(task.id, { endDate: ($event.target as HTMLInputElement).value || undefined })">
              </div>
              <span v-else>跟随总计划</span>
            </div>
            <label v-if="task.trackingMode !== 'itemized'" class="review-toggle table-field" data-label="复习">
              <input type="checkbox" :checked="task.reviewEnabled" @change="updateTask(task.id, { reviewEnabled: ($event.target as HTMLInputElement).checked })">
              开启
            </label>
            <span v-else class="review-toggle table-field" data-label="复习">按篇目安排</span>
            <label class="table-field number-field" data-label="题库量">
              <input
                type="number"
                min="0"
                :value="task.target || ''"
                :disabled="task.awaitingNextPass || (task.repeatCount > 1 && isTaskCompletedOverall(task))"
                :title="task.roundModeEnabled ? task.roundStage === 1 ? '修改完整题库总数，并同步更新第一轮题量' : '修改完整题库总数；当前错题轮题量保持不变' : task.passTargets ? '修改本遍及后续题量，已完成遍数保持不变' : '修改题库总数'"
                @change="updateTaskTarget(task, $event)"
              >
            </label>
            <label class="table-field number-field" data-label="重复">
              <input
                v-if="task.trackingMode === 'count_only' && !task.roundModeEnabled"
                type="number"
                min="1"
                max="99"
                :value="task.repeatCount"
                title="全题库重复遍数，不进行错题筛选"
                @change="changeRepeatCount(task, $event)"
              >
              <span v-else class="round-mode-unavailable">—</span>
            </label>
            <div class="table-field round-mode-control" data-label="轮刷">
              <span v-if="task.trackingMode === 'itemized'" class="round-mode-unavailable">背诵不适用</span>
              <button v-else-if="!task.roundModeEnabled" class="round-mode-enable" type="button" @click="openRoundSetup(task)">手动开启</button>
              <span v-else class="round-mode-active" :class="roundStageClass(task)"><b>第 {{ task.roundStage }} 轮</b><button type="button" @click="disableRoundMode(task)">关闭</button></span>
            </div>
            <label class="table-field number-field" data-label="完成">
              <input
                v-if="!task.roundModeEnabled"
                type="number"
                :value="task.completed"
                :disabled="task.trackingMode === 'itemized' && task.subItems.length > 0"
                @change="updateTask(task.id, { completed: Number(($event.target as HTMLInputElement).value) })"
              >
              <span v-else class="round-progress-mini" :class="roundStageClass(task)">{{ task.roundCompleted }} / {{ task.roundTarget }}</span>
            </label>
            <div class="daily-amount-cell table-field" data-label="每日题量">
              <button
                class="daily-amount-button"
                :class="{
                  'is-manual': isTaskManualDailyAmount(task),
                  'is-weekday': taskScheduleScope(task) === 'weekday',
                  'is-weekend': taskScheduleScope(task) === 'weekend',
                  'is-split': taskScheduleScope(task) === 'split',
                }"
                type="button"
                :title="dailyAmountButtonTitle(task, group.phase)"
                :aria-label="`设置${taskDisplayName(task)}的每日题量与排期`"
                aria-haspopup="dialog"
                @click="openDailyAmountDialog(task)"
              >
                {{ dailyAmountButtonLabel(task, group.phase) }}
              </button>
              <small v-if="savedDailyAmountForecasts[task.id]" class="task-forecast">
                <time
                  :datetime="savedDailyAmountForecasts[task.id]!.finishDate"
                  :title="formatForecastDate(savedDailyAmountForecasts[task.id]!.finishDate)"
                >{{ task.roundModeEnabled ? '本轮 ' : '' }}{{ compactForecastDate(savedDailyAmountForecasts[task.id]!.finishDate) }}</time>
                <span v-if="savedDailyAmountForecasts[task.id]!.daysLate" class="daily-amount-late">晚{{ savedDailyAmountForecasts[task.id]!.daysLate }}天</span>
              </small>
            </div>
            <div class="action-cell table-field" data-label="操作" @keydown.esc="closeTaskMenu">
              <button
                class="task-menu-trigger"
                type="button"
                :aria-label="`${taskDisplayName(task)}的更多操作`"
                :aria-expanded="taskMenu?.id === task.id"
                @click="toggleTaskMenu(task.id, $event)"
              >
                <Ellipsis :size="20" aria-hidden="true" />
              </button>
              <div v-if="taskMenu?.id === task.id" class="task-action-menu" :class="{ above: taskMenu.above }" @click.capture="closeTaskMenu">
                <button type="button" class="task-action-pomodoro" @click="openPomodoroDurationDialog(task)">
                  <span class="task-action-pomodoro-label"><span aria-hidden="true">🍅</span>番茄钟时长</span>
                  <span class="task-action-pomodoro-pill" :class="{ 'is-custom': isCustomTaskPomodoro(task) }">{{ taskPomodoroMinutes(task) }}分</span>
                </button>
                <button type="button" @click="restartSingleTask(task)"><RotateCcw :size="15" aria-hidden="true" />重新开始</button>
                <button v-if="!isTaskCompletedOverall(task)" type="button" @click="shelveTask(task)"><Pause :size="15" aria-hidden="true" />暂不安排</button>
                <button class="task-delete" type="button" @click="deleteTask(task.id)"><Trash2 :size="15" aria-hidden="true" />删除任务</button>
              </div>
            </div>
          </div>
          <section v-for="task in group.tasks.filter(item => item.passTargets)" :key="`${task.id}-passes`" class="round-plan-detail">
            <div class="round-plan-summary">
              <div class="round-plan-copy">
                <strong>{{ taskDisplayName(task) }} · 第 {{ taskCurrentRound(task) }} / {{ task.repeatCount }} 遍</strong>
                <span>累计 {{ task.completed }} / {{ taskTotalTarget(task) }} 题</span>
              </div>
              <div class="round-plan-copy">
                <span>{{ passSummary(task) }}</span>
                <p>{{ task.awaitingNextPass ? '本遍已完成，开始下一遍时可更新题量。' : '修改题库量只影响本遍和后续遍数。' }}</p>
              </div>
              <div v-if="task.awaitingNextPass" class="round-plan-actions">
                <button type="button" @click="openPassDialog(task)">开始第 {{ taskCurrentRound(task) + 1 }} 遍</button>
              </div>
            </div>
          </section>
          <section v-for="task in group.tasks.filter((item) => item.roundModeEnabled)" :key="`${task.id}-rounds`" class="round-plan-detail" :class="roundStageClass(task)">
            <div class="round-plan-summary">
              <div class="round-plan-copy"><strong>{{ task.name }} · {{ roundStageLabel(task) }}</strong><span>本轮 {{ task.roundCompleted }} / {{ task.roundTarget }} 题 · 累计练习 {{ task.roundPracticeTotal }} 题<template v-if="task.roundStageEndDate"> · 计划 {{ task.roundStageEndDate }} 前完成</template></span><p>{{ roundInstruction(task) }}</p></div>
              <div class="round-deadlines" aria-label="各轮截止日期">
                <div v-for="deadline in taskRoundDeadlines(task, group.phase)" :key="deadline.label" class="round-deadline" :class="{ current: deadline.current }">
                  <span>{{ deadline.label }}<b v-if="deadline.current">当前</b></span>
                  <time
                  :datetime="deadline.date">{{ deadline.date }}</time>
                </div>
              </div>
              <div v-if="!task.roundCleared && (task.roundStage > 1 || task.roundCompleted >= task.roundTarget)" class="round-plan-actions">
                <button v-if="task.roundStage > 1" class="round-plan-edit-button" type="button" @click="openRoundTargetDialog(task)">修改本轮题量</button>
                <button v-if="task.roundCompleted >= task.roundTarget" type="button" @click="openRoundAdvance(task)">{{ task.roundStage === 3 ? '进入第 4 轮' : '完成本轮' }}</button>
              </div>
            </div>
            <details v-if="task.roundHistory.length" class="round-history-list">
              <summary>查看轮刷历史（{{ task.roundHistory.length }}）</summary>
              <div v-for="entry in [...task.roundHistory].reverse()" :key="entry.id">
                <span class="round-history-stage" :class="`round-stage-${entry.stage}`">{{ roundHistoryLabel(entry) }}</span>
                <strong>{{ entry.completed }} / {{ entry.target }}</strong>
                <b>{{ entry.remainingMarked === undefined ? '题量保持' : `剩余标记 ${entry.remainingMarked}` }}</b>
                <time>{{ entry.completedAt.slice(0, 10) }}</time>
              </div>
            </details>
          </section>
          <details v-for="task in group.tasks.filter((item) => item.trackingMode === 'itemized')" :key="`${task.id}-items`" class="subitem-manager">
            <summary class="subitem-manager-summary">
              <span class="subitem-summary-title">
                <strong>{{ task.name }} 子项目</strong>
                <small>{{ task.subItems.length }} 个子项目</small>
              </span>
              <span class="subitem-summary-action">
                编辑子项目
                <ChevronDown :size="18" stroke-width="2.5" aria-hidden="true" />
              </span>
            </summary>
            <div class="subitem-manager-content">
              <div class="subitem-toolbar">
                <button class="purple-soft-button" type="button" @click="addSubItem(task.id)">+ 新增子项目</button>
                <button type="button" @click="openImportModal(task.id)">批量导入</button>
                <button type="button" @click="copySubItems(task)">复制全部</button>
                <button class="danger-light" type="button" @click="deleteAllSubItems(task)">批量删除</button>
              </div>
              <div class="subitem-grid">
                <div v-for="item in task.subItems" :key="item.id" class="subitem-row">
                  <input :value="item.title" @input="updateSubItem(task.id, item.id, { title: ($event.target as HTMLInputElement).value })">
                  <button type="button" @click="deleteSubItem(task.id, item.id)">删除</button>
                </div>
              </div>
              <p v-if="task.subItems.length === 0" class="muted">还没有子项目，可以新增或批量生成。</p>
            </div>
          </details>
          <p v-if="group.tasks.length === 0" class="muted">总计划暂无进行中的任务。新增任务后会只记录每日完成进度，不保存题库内容。</p>
        </div>
      </div>
      <details v-if="completedSettingsTasks.length" class="shelved-task-section completed-settings-section">
        <summary>
          <span><Check :size="18" stroke-width="2.7" aria-hidden="true" />已完成</span>
          <b>{{ completedSettingsTasks.length }}</b>
          <small>普通任务完成或轮刷清零后会收纳在这里</small>
        </summary>
        <div class="shelved-task-list completed-settings-list">
          <article v-for="task in completedSettingsTasks" :key="task.id" class="shelved-task-row completed-settings-row">
            <div class="shelved-task-name">
              <strong>{{ task.name }}</strong>
              <span v-if="task.passTargets">各遍题量 {{ task.passTargets.join(' / ') }} · 累计 {{ task.completed }} 题</span>
              <span>{{ task.platform }} · {{ formatTaskFrequencies(task) }}<template v-if="task.roundModeEnabled"> · <b class="completed-round-label" :class="roundStageClass(task)">{{ roundStageLabel(task) }}</b></template></span>
            </div>
            <div class="shelved-task-progress">
              <span>{{ task.roundModeEnabled ? '累计练习' : '总进度' }}</span>
              <strong>{{ task.roundModeEnabled ? `${task.roundPracticeTotal} 题` : `${task.summaryCompleted} / ${task.summaryTarget}` }}</strong>
              <span class="progress-track"><i style="width: 100%" /></span>
            </div>
            <div class="shelved-task-last-study">
              <span>完成时间</span>
              <strong>{{ task.completedDate || '未记录日期' }}</strong>
            </div>
            <div class="shelved-task-actions">
              <button v-if="task.roundModeEnabled" class="completed-settings-restore-button" type="button" @click="restartRoundCycle(task)">重新全量开始</button>
              <button v-else class="completed-settings-restore-button" type="button" @click="restoreCompletedTask(task)">重新纳入计划</button>
              <button class="delete-shelved-task-button" type="button" @click="deleteTask(task.id)">删除</button>
            </div>
          </article>
        </div>
      </details>
      <details v-if="shelvedTasks.length" class="shelved-task-section">
        <summary>
          <span><Pause :size="18" stroke-width="2.5" aria-hidden="true" />暂不安排</span>
          <b>{{ shelvedTasks.length }}</b>
          <small>不参与每日任务、动态均摊和默认进度统计</small>
        </summary>
        <div class="shelved-task-list">
          <article v-for="task in shelvedTasks" :key="task.id" class="shelved-task-row">
            <div class="shelved-task-name">
              <strong>{{ task.name }}</strong>
              <span>{{ task.platform }} · {{ formatTaskFrequencies(task) }}</span>
            </div>
            <div class="shelved-task-progress">
              <span>已完成</span>
              <strong>{{ taskSummaryCompleted(task) }} / {{ taskSummaryTarget(task) }}</strong>
              <span class="progress-track"><i :style="{ width: `${pct(taskSummaryCompleted(task), taskSummaryTarget(task))}%` }" /></span>
            </div>
            <div class="shelved-task-last-study">
              <span>最近学习</span>
              <strong>{{ taskLastStudyDate(task) || (taskProgressCompleted(task) > 0 ? '未记录日期' : '尚未学习') }}</strong>
            </div>
            <div class="shelved-task-actions">
              <button class="restore-task-button" type="button" @click="openRestoreTaskModal(task)">重新纳入计划</button>
              <button class="delete-shelved-task-button" type="button" @click="deleteTask(task.id)">删除</button>
            </div>
          </article>
        </div>
      </details>
      <p class="hint">提示：普通任务按全部重复遍数的剩余总量均摊；错题轮刷前四轮分别使用 30%、20%、15%、15% 的计划时间，最后 20% 留给错题缓冲。缓冲期每天建议刷剩余题量的一半；时间不足时会提高推荐量，直到清零。</p>
    </section>

    <section class="panel restart-panel">
      <div>
        <h2>重新开始</h2>
        <p>将所有题型的当前进度归零，轮刷从第一大轮第 1 轮开始。保留计划、题型配置、历史练习、复习记录、学习时长和备注，归零前的进度会保存到下方历史中。</p>
        <details v-if="data.progressRestarts?.length" class="restart-history">
          <summary>查看重新开始前的进度（{{ data.progressRestarts.length }}）</summary>
          <details v-for="restart in [...data.progressRestarts].reverse()" :key="restart.id">
            <summary>{{ new Date(restart.restartedAt).toLocaleString('zh-CN') }} · {{ restart.taskId ? restart.tasks[0]?.name : `全部 ${restart.tasks.length} 个题型` }}</summary>
            <div v-for="task in restart.tasks" :key="task.id">
              <span>{{ task.name }} · {{ task.platform }} · {{ formatTaskFrequencies(task) }}</span>
              <strong>{{ taskProgressCompleted(task) }} / {{ taskTotalTarget(task) }} {{ task.trackingMode === 'itemized' ? '篇' : '题' }}</strong>
              <small v-if="task.roundModeEnabled">{{ roundStageLabel(task) }}</small>
            </div>
          </details>
        </details>
      </div>
      <button class="danger-restart-button" type="button" :disabled="!data.tasks.length" @click="restartStudyPlan">进度归零并重新开始</button>
    </section>

    <dialog ref="pomodoroDurationDialog" class="modal-box settings-dialog pomodoro-duration-dialog" aria-labelledby="pomodoro-duration-dialog-title" @close="pomodoroDialogExamType = ''; pomodoroDialogTaskId = ''">
      <form v-if="pomodoroDialogExamType" @submit.prevent="savePomodoroDurationDialog">
        <header>
          <button class="modal-close-button" type="button" aria-label="关闭弹窗" @click="closePomodoroDurationDialog">×</button>
          <span class="settings-eyebrow">计划设置 · 番茄钟与时长预估</span>
          <h3 id="pomodoro-duration-dialog-title">设置 {{ pomodoroDialogExamType }} 番茄钟与预估</h3>
          <p>{{ pomodoroDialogTaskLabel }} · 按题型云端同步</p>
        </header>
        <div class="settings-dialog-body">
          <div class="pomodoro-preset-picker">
            <div class="pomodoro-preset-picker-head">
              <span>1. 单次番茄时长</span>
              <small>完成后自动休息 {{ pomodoroDialogBreakMinutes }} 分钟</small>
            </div>
            <div class="pomodoro-preset-grid" role="group" aria-label="快捷时长">
              <button
                v-for="minutes in POMODORO_PRESET_MINUTES"
                :key="minutes"
                type="button"
                :aria-pressed="pomodoroDialogParsedMinutes === minutes"
                @click="pomodoroDialogMinutes = String(minutes); pomodoroDialogError = ''"
              >
                {{ minutes }}分
              </button>
            </div>
          </div>

          <div class="pomodoro-custom-row">
            <label class="pomodoro-custom-field">
              <span>自定义分钟</span>
              <input
                v-model="pomodoroDialogMinutes"
                type="number"
                inputmode="numeric"
                :min="MIN_POMODORO_MINUTES"
                :max="MAX_POMODORO_MINUTES"
                step="1"
                required
                @input="pomodoroDialogError = ''"
              >
              <span>分钟</span>
            </label>
            <button
              type="button"
              class="pomodoro-default-reset-link"
              @click="pomodoroDialogMinutes = String(DEFAULT_POMODORO_MINUTES); pomodoroDialogError = ''"
            >
              恢复默认 {{ DEFAULT_POMODORO_MINUTES }} 分
            </button>
          </div>

          <div class="pomodoro-estimate-section">
            <div class="pomodoro-preset-picker-head">
              <span>2. 每日总时长预估方式</span>
              <small>用于汇总今日与负荷预估</small>
            </div>
            <div class="pomodoro-estimate-mode-grid" role="group" aria-label="预估方式">
              <button
                type="button"
                :aria-pressed="pomodoroDialogEstimateMode === 'rounds'"
                @click="selectPomodoroEstimateMode('rounds')"
              >
                <strong>按固定次数</strong>
                <small>如 FIB-RW 每天 1 次</small>
              </button>
              <button
                type="button"
                :aria-pressed="pomodoroDialogEstimateMode === 'per_items'"
                @click="selectPomodoroEstimateMode('per_items')"
              >
                <strong>按题量/篇数折算</strong>
                <small>如 WE 每 1 篇 = 1 次</small>
              </button>
            </div>

            <div class="pomodoro-custom-row">
              <label class="pomodoro-custom-field">
                <span>{{ pomodoroDialogEstimateMode === 'rounds' ? '每天预计执行' : '每' }}</span>
                <input
                  v-model="pomodoroDialogEstimateValue"
                  type="number"
                  inputmode="numeric"
                  min="1"
                  :max="MAX_POMODORO_ESTIMATE_VALUE"
                  step="1"
                  required
                  @input="pomodoroDialogError = ''"
                >
                <span>{{ pomodoroDialogEstimateMode === 'rounds' ? '次番茄' : `${pomodoroDialogTaskUnit} ≈ 1 个番茄` }}</span>
              </label>
            </div>

            <div v-if="pomodoroDialogPreview" class="pomodoro-estimate-preview" aria-live="polite">
              <div>
                <span>工作日预计（{{ pomodoroDialogPreview.weekdayAmount > 0 ? `${pomodoroDialogPreview.weekdayAmount} ${pomodoroDialogTaskUnit}` : '休息' }}）</span>
                <strong>{{ pomodoroDialogPreview.weekdayAmount > 0 ? formatEstimateMinutes(pomodoroDialogPreview.weekdayEstimate.minutes) : '不计入' }}</strong>
              </div>
              <div>
                <span>周末预计（{{ pomodoroDialogPreview.weekendAmount > 0 ? `${pomodoroDialogPreview.weekendAmount} ${pomodoroDialogTaskUnit}` : '休息' }}）</span>
                <strong>{{ pomodoroDialogPreview.weekendAmount > 0 ? formatEstimateMinutes(pomodoroDialogPreview.weekendEstimate.minutes) : '不计入' }}</strong>
              </div>
            </div>
          </div>

          <p v-if="pomodoroDialogError" class="correction-error" role="alert">{{ pomodoroDialogError }}</p>
        </div>
        <div class="settings-actions">
          <button class="ghost" type="button" @click="closePomodoroDurationDialog">取消</button>
          <button class="primary" type="submit" :disabled="!pomodoroDialogFormValid">保存预设</button>
        </div>
      </form>
    </dialog>
  </section>
</template>
