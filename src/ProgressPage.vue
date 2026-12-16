<script setup lang="ts">
import { BarChart, GaugeChart, LineChart, PieChart } from 'echarts/charts';
import { GridComponent, LegendComponent, TitleComponent, TooltipComponent } from 'echarts/components';
import { graphic, init, use, type ECharts, type EChartsCoreOption } from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, ClipboardList, Clock, Copy, FileDown, Trash2, TrendingUp, X } from '@lucide/vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, toRefs, watch } from 'vue';
import { reportPuzzle } from './reportPuzzle';
import { buildPracticeReportImageDownload } from './practiceReportImage';
import { entriesToTimeLogs, examTypeOptions, inferStartAt, normalizeTask, taskInitials } from './normalize';
import { addDays, isCurrentTaskProgressLog, daysBetweenInclusive, pct, taskCoverageCompleted, taskCoverageTarget, todayIso } from './planner';
import type { DailyLogEntry, Familiarity, ReviewLogEntry, ReviewPlan, StudyData, StudyTimeEntry, StudyTimeType, Task } from './types';

use([BarChart, GaugeChart, LineChart, PieChart, GridComponent, LegendComponent, TitleComponent, TooltipComponent, CanvasRenderer]);

// Change to 'bar' to restore the original study-time bar chart.
const STUDY_TYPE_CHART_STYLE = 'bar' as 'pie' | 'bar';

type TrendRange = '7' | '30' | 'all';
type StudyTypeTimeRange = 'week' | 'all';
type PracticeReportDetail = { kind: '主任务' | '复习' | ''; text: string; title?: string; dueDate?: string };

type TodayTaskRow = Pick<Task, 'id' | 'trackingMode'> & {
  initials: string;
  todayCompleted: number;
  accent: string;
  softColor: string;
  todayStatus: string;
  todayStatusClass: string;
};

const props = defineProps<{
  active: boolean;
  data: Readonly<StudyData>;
  currentDate: string;
  activePlanTasks: readonly Task[];
  todayTaskRows: readonly TodayTaskRow[];
  todayLogByTask: Readonly<Record<string, number>>;
  todayReviewLogs: readonly ReviewLogEntry[];
  studyTimeEntries: readonly StudyTimeEntry[];
  todayTimeLogs: readonly StudyTimeEntry[];
  studyTimeTypeLabels: Readonly<Record<StudyTimeType, string>>;
  saveLocal: (next: StudyData) => boolean;
  taskWithProgressDelta: (task: Task, delta: number) => Task;
  taskDisplayName: (task: Task) => string;
  reviewPlanForId: (id: string) => ReviewPlan | undefined;
  isItemizedReviewPlan: (plan: ReviewPlan) => boolean;
  studyTimeEntriesFromData: (source: StudyData) => StudyTimeEntry[];
  taskTypeColor: (type: string, index?: number) => string;
  taskTypeSoftColor: (type: string, index?: number) => string;
  formatDuration: (seconds: number) => string;
  formatDurationCompact: (seconds: number) => string;
  formatClockTime: (value: string) => string;
}>();

const {
  data, currentDate, activePlanTasks, todayTaskRows, todayLogByTask, todayReviewLogs, studyTimeEntries, todayTimeLogs,
} = toRefs(props);
const { formatDuration, formatDurationCompact } = props;

const practiceTrendRange = ref<TrendRange>('7');
const timeTrendRange = ref<TrendRange>('7');
const studyTypeTimeRange = ref<StudyTypeTimeRange>('week');
const selectedStudyWeekNumber = ref(0);
const showPlanAverageStudyTime = ref(false);
const practiceReportDate = ref(todayIso());
const selectedTimePointDate = ref('');
const showAllTimeEntries = ref(false);
const manualStudyExamType = ref('RS');
const manualStudyHours = ref('');
const manualStudyMinutes = ref('');
const manualStudySeconds = ref('');
const manualStudyTimeType = ref<StudyTimeType>('main');
const manualStudyNote = ref('');
const copiedCheckInKey = ref('');
const isGeneratingPracticeReportImage = ref(false);

const reviewTrendChartEl = ref<HTMLDivElement | null>(null);
const overallProgressChartEl = ref<HTMLDivElement | null>(null);
const timeTrendChartEl = ref<HTMLDivElement | null>(null);
const studyTypeChartEl = ref<HTMLDivElement | null>(null);
let reviewTrendChartInstance: ECharts | null = null;
let overallProgressChartInstance: ECharts | null = null;
let timeTrendChartInstance: ECharts | null = null;
let studyTypeChartInstance: ECharts | null = null;
let copiedCheckInTimer: number | undefined;

const firstStudyTimeLogDate = computed(() => studyTimeEntries.value
  .map((log) => log.date)
  .filter((date) => date <= todayIso())
  .sort()[0] || todayIso());
const todayCheckInText = computed(() => {
  const totalSeconds = todayTimeLogs.value.reduce((sum, log) => sum + log.durationSeconds, 0);
  return totalSeconds > 0 ? formatTotalCheckInDuration(totalSeconds) : '';
});
const todayTaskSeconds = computed(() => todayTimeLogs.value.filter((log) => log.timeType === 'main').reduce((sum, log) => sum + log.durationSeconds, 0));
const todayReviewSeconds = computed(() => todayTimeLogs.value.filter((log) => log.timeType === 'review').reduce((sum, log) => sum + log.durationSeconds, 0));
const todayStudySeconds = computed(() => todayTimeLogs.value.reduce((sum, log) => sum + log.durationSeconds, 0));
const planAverageStudyDays = computed(() => {
  const today = todayIso();
  const startDate = data.value.settings.startDate;
  if (today < startDate) return 0;
  return daysBetweenInclusive(startDate, today);
});
const planAverageDailyStudySeconds = computed(() => {
  if (planAverageStudyDays.value <= 0) return 0;
  const today = todayIso();
  const startDate = data.value.settings.startDate;
  const totalSeconds = studyTimeEntries.value
    .filter((log) => log.date >= startDate && log.date <= today)
    .reduce((sum, log) => sum + log.durationSeconds, 0);
  return Math.floor(totalSeconds / planAverageStudyDays.value);
});
const allAverageStudyDays = computed(() => studyTimeEntries.value.length > 0
  ? daysBetweenInclusive(firstStudyTimeLogDate.value, todayIso())
  : 0);
const allAverageDailyStudySeconds = computed(() => {
  if (allAverageStudyDays.value <= 0) return 0;
  const totalSeconds = studyTimeEntries.value
    .filter((log) => log.date <= todayIso())
    .reduce((sum, log) => sum + log.durationSeconds, 0);
  return Math.floor(totalSeconds / allAverageStudyDays.value);
});
const displayedAverageStudySeconds = computed(() => showPlanAverageStudyTime.value
  ? planAverageDailyStudySeconds.value
  : allAverageDailyStudySeconds.value);
const todayLogTotal = computed(() => Object.values(todayLogByTask.value).reduce((sum, amount) => sum + Math.max(0, amount), 0));
const todayReviewDone = computed(() => todayReviewLogs.value.reduce((sum, log) => sum + log.amount, 0));

// Overall progress measures unique question-bank coverage; repeatCount only affects
// the task's study workload and should not multiply the plan-level total.
const overallDone = computed(() => activePlanTasks.value.reduce((sum, task) => sum + taskCoverageCompleted(task), 0));
const overallTarget = computed(() => activePlanTasks.value.reduce((sum, task) => sum + taskCoverageTarget(task), 0));
const overallPercent = computed(() => pct(overallDone.value, overallTarget.value));
const totalRemaining = computed(() => Math.max(0, overallTarget.value - overallDone.value));
const daysLeft = computed(() => daysBetweenInclusive(todayIso(), data.value.settings.deadline));

const totalTrackedStudySeconds = computed(() => studyTimeEntries.value.reduce((sum, log) => sum + log.durationSeconds, 0));
const totalMainStudySeconds = computed(() => studyTimeEntries.value.filter((log) => log.timeType === 'main').reduce((sum, log) => sum + log.durationSeconds, 0));
const totalReviewStudySeconds = computed(() => studyTimeEntries.value.filter((log) => log.timeType === 'review').reduce((sum, log) => sum + log.durationSeconds, 0));
const planStudyWeekOptions = computed(() => {
  const planStart = data.value.settings.startDate;
  const planEnd = data.value.settings.deadline;
  const today = todayIso();
  const visibleEnd = today < planStart ? planStart : today > planEnd ? planEnd : today;
  const weekCount = Math.max(1, Math.ceil(daysBetweenInclusive(planStart, visibleEnd) / 7));
  return Array.from({ length: weekCount }, (_, index) => {
    const startDate = addDays(planStart, index * 7);
    const fullWeekEnd = addDays(startDate, 6);
    return {
      number: index + 1,
      startDate,
      endDate: fullWeekEnd > planEnd ? planEnd : fullWeekEnd,
    };
  });
});
const currentPlanStudyWeekNumber = computed(() => {
  const planStart = data.value.settings.startDate;
  const planEnd = data.value.settings.deadline;
  const today = todayIso();
  if (today <= planStart) return 1;
  const effectiveToday = today > planEnd ? planEnd : today;
  return Math.max(1, Math.ceil(daysBetweenInclusive(planStart, effectiveToday) / 7));
});
const selectedStudyWeek = computed(() => planStudyWeekOptions.value.find((week) => week.number === selectedStudyWeekNumber.value)
  || planStudyWeekOptions.value[planStudyWeekOptions.value.length - 1]);
const displayedStudyTypeEntries = computed(() => {
  if (studyTypeTimeRange.value === 'all' || !selectedStudyWeek.value) return studyTimeEntries.value;
  return studyTimeEntries.value.filter((entry) => entry.date >= selectedStudyWeek.value!.startDate && entry.date <= selectedStudyWeek.value!.endDate);
});
const displayedStudyTypeTotalSeconds = computed(() => displayedStudyTypeEntries.value.reduce((sum, entry) => sum + entry.durationSeconds, 0));
const trackedStudyTypeRows = computed(() => {
  const secondsByType = displayedStudyTypeEntries.value.reduce<Record<string, number>>((acc, log) => {
    const type = studyTimeExamType(log);
    acc[type] = (acc[type] || 0) + log.durationSeconds;
    return acc;
  }, {});
  const types = [
    ...examTypeOptions,
    ...Object.keys(secondsByType).filter((type) => !examTypeOptions.includes(type)).sort(),
  ];

  return types.map((type, index) => ({
    type,
    seconds: secondsByType[type] || 0,
    color: props.taskTypeColor(type, index),
    softColor: props.taskTypeSoftColor(type, index),
  }));
});
const studyTypePieRows = computed(() => trackedStudyTypeRows.value
  .filter((row) => row.seconds > 0)
  .sort((a, b) => b.seconds - a.seconds));
const peakStudyDay = computed(() => {
  const rows = Object.entries(studyTimeEntries.value.reduce<Record<string, number>>((acc, log) => {
    acc[log.date] = (acc[log.date] || 0) + log.durationSeconds;
    return acc;
  }, {})).map(([date, seconds]) => ({ date, seconds }));
  return rows.sort((a, b) => b.seconds - a.seconds || b.date.localeCompare(a.date))[0] || { date: '', seconds: 0 };
});
const firstPracticeLogDate = computed(() => [
  ...Object.keys(data.value.dailyLogs),
  ...Object.keys(data.value.reviewLogs),
].filter((date) => date <= todayIso()).sort()[0] || todayIso());
const practiceTrendRows = computed(() => {
  const rows = dateRangeRows(practiceTrendRange.value, firstPracticeLogDate.value).map((date) => {
    const mainTotal = (data.value.dailyLogs[date] || []).reduce((sum, log) => sum + (log.count ?? log.amount ?? 0), 0);
    const reviewTotal = (data.value.reviewLogs[date] || []).reduce((sum, log) => sum + log.amount, 0);
    const practiceTotal = mainTotal + reviewTotal;
    return { date, label: trendLabel(date, practiceTrendRange.value), mainTotal, reviewTotal, practiceTotal };
  });
  const max = Math.max(1, ...rows.map((row) => row.practiceTotal));
  return rows.map((row) => ({ ...row, height: Math.max(8, Math.round((row.practiceTotal / max) * 94)) }));
});
const todayPracticeTotal = computed(() => todayLogTotal.value + todayReviewDone.value);
const todayPracticeTypeCount = computed(() => new Set([
  ...todayTaskRows.value.filter((task) => task.todayCompleted > 0).map((task) => task.initials),
  ...todayReviewLogs.value.map((log) => taskInitials(data.value.tasks.find((task) => task.id === log.taskId)?.name || log.taskName)),
]).size);
const timeTrendRows = computed(() => {
  const rows = dateRangeRows(timeTrendRange.value, firstStudyTimeLogDate.value).map((date) => {
    const totalSeconds = studyTimeEntries.value.filter((log) => log.date === date).reduce((sum, log) => sum + log.durationSeconds, 0);
    return { date, label: trendLabel(date, timeTrendRange.value), totalSeconds };
  });
  const max = Math.max(1, ...rows.map((row) => row.totalSeconds));
  return rows.map((row) => ({ ...row, height: Math.max(8, Math.round((row.totalSeconds / max) * 94)) }));
});
const timeByExamTypeRows = computed(() => {
  const grouped = todayTimeLogs.value
    .reduce<Record<string, number>>((acc, entry) => {
      const type = studyTimeExamType(entry);
      acc[type] = (acc[type] || 0) + entry.durationSeconds;
      return acc;
    }, {});
  return Object.entries(grouped)
    .map(([type, seconds], index) => ({ type, seconds, color: props.taskTypeColor(type, index), softColor: props.taskTypeSoftColor(type, index) }))
    .sort((a, b) => b.seconds - a.seconds);
});
const recentTodayTimeEntries = computed(() => [...todayTimeLogs.value].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
const visibleTodayTimeEntries = computed(() => showAllTimeEntries.value ? recentTodayTimeEntries.value : recentTodayTimeEntries.value.slice(0, 5));
const todayPracticeItems = computed(() => {
  const mainItems = todayTaskRows.value.filter((task) => task.todayCompleted > 0).map((task, index) => {
    const unit = task.trackingMode === 'itemized' ? '篇' : '题';
    return {
      id: `task-${task.id}`,
      type: task.initials,
      countText: `${task.todayCompleted} ${unit}`,
      color: task.accent,
      softColor: task.softColor,
      status: task.todayStatus,
      statusClass: task.todayStatusClass,
      label: '主任务',
      sourceOrder: index,
    };
  });
  const reviewAmountsByPlan = todayReviewLogs.value.reduce<Record<string, { amount: number; log: ReviewLogEntry }>>((acc, log) => {
    const current = acc[log.reviewPlanId];
    acc[log.reviewPlanId] = { amount: (current?.amount || 0) + log.amount, log: current?.log || log };
    return acc;
  }, {});
  const reviewItems = Object.entries(reviewAmountsByPlan).map(([planId, entry], index) => {
    const plan = props.reviewPlanForId(planId);
    const task = data.value.tasks.find((item) => item.id === (plan?.taskId || entry.log.taskId));
    const type = taskInitials(plan?.taskName || entry.log.taskName);
    const unit = plan && props.isItemizedReviewPlan(plan) ? '篇' : '题';
    const completed = Boolean(plan && plan.completed >= plan.target);
    return {
      id: `review-${planId}`,
      type,
      countText: `${entry.amount} ${unit}`,
      color: props.taskTypeColor(type, index),
      softColor: props.taskTypeSoftColor(type, index),
      status: completed ? '已复习' : '待复习',
      statusClass: completed ? 'status-ok' : 'status-warn',
      label: reviewFamiliarity(task),
      sourceOrder: todayTaskRows.value.length + index,
    };
  });
  return [...mainItems, ...reviewItems].sort((a, b) => a.sourceOrder - b.sourceOrder);
});
const practiceReportQuickDates = computed(() => [
  { label: '今天', date: currentDate.value },
  { label: '昨天', date: addDays(currentDate.value, -1) },
]);
const practiceReportDisplayDate = computed(() => practiceReportDate.value.replaceAll('-', '/'));
const practiceReportTimeEntries = computed(() => studyTimeEntries.value
  .filter((log) => log.date === practiceReportDate.value)
  .sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
// Only recover missing labels when records for the same ID agree.
const historicalTaskTypes = computed(() => {
  const types = new Map<string, string>();
  const named = new Set<string>();
  function remember(id?: string, name?: string) {
    if (!id || !name || named.has(id) || name === '复习任务' || name === 'GEN') return;
    const type = taskInitials(name);
    types.set(id, types.has(id) && types.get(id) !== type ? 'GEN' : type);
  }
  // A name saved directly on a practice log takes precedence over indirect evidence.
  for (const log of data.value.dailyLogs[practiceReportDate.value] || []) remember(log.taskId, log.taskName);
  for (const id of types.keys()) named.add(id);
  for (const logs of Object.values(data.value.reviewLogs)) for (const log of logs) remember(log.taskId, log.taskName);
  for (const plans of Object.values(data.value.reviewPlans)) for (const plan of plans) remember(plan.taskId, plan.taskName);
  for (const log of data.value.studyTimeEntries || []) remember(log.taskId, log.examType || log.taskName);
  for (const restart of data.value.progressRestarts || []) for (const task of restart.tasks) remember(task.id, task.name);
  return types;
});

const practiceReportRows = computed(() => {
  const rows = new Map<string, {
    type: string;
    color: string;
    softColor: string;
    mainCount: number;
    reviewCount: number;
    totalSeconds: number;
  }>();
  const ensureRow = (type: string) => {
    const key = (type || 'GEN').toUpperCase();
    if (!rows.has(key)) {
      const index = rows.size;
      rows.set(key, {
        type: key,
        color: props.taskTypeColor(key, index),
        softColor: props.taskTypeSoftColor(key, index),
        mainCount: 0,
        reviewCount: 0,
        totalSeconds: 0,
      });
    }
    return rows.get(key)!;
  };

  const taskById = new Map(data.value.tasks.map((task) => [task.id, task]));
  const mainCountByTask = (data.value.dailyLogs[practiceReportDate.value] || []).reduce<Record<string, number>>((acc, log) => {
    acc[log.taskId] = (acc[log.taskId] || 0) + (log.count ?? log.amount ?? 0);
    return acc;
  }, {});
  Object.entries(mainCountByTask).forEach(([taskId, amount]) => {
    const count = Math.max(0, Math.floor(amount));
    if (count <= 0) return;
    const task = taskById.get(taskId);
    const row = ensureRow(task ? taskInitials(task.name) : historicalTaskTypes.value.get(taskId) || 'GEN');
    row.mainCount += count;
  });

  (data.value.reviewLogs[practiceReportDate.value] || []).forEach((log) => {
    const count = Math.max(0, Math.floor(log.amount));
    if (count <= 0) return;
    const task = taskById.get(log.taskId);
    const row = ensureRow(taskInitials(task?.name || log.taskName));
    row.reviewCount += count;
  });

  practiceReportTimeEntries.value.forEach((log) => {
    const seconds = Math.max(0, Math.floor(log.durationSeconds));
    if (seconds <= 0) return;
    const row = ensureRow(studyTimeExamType(log));
    row.totalSeconds += seconds;
  });

  return [...rows.values()]
    .map((row) => ({
      ...row,
      totalCount: row.mainCount + row.reviewCount,
    }))
    .sort((a, b) => b.totalCount - a.totalCount || b.totalSeconds - a.totalSeconds || a.type.localeCompare(b.type));
});
const practiceReportTotalSeconds = computed(() => practiceReportRows.value.reduce((sum, row) => sum + row.totalSeconds, 0));
const practiceReportDetails = computed(() => {
  type Group = { type: string; seconds: number; mainCount: number; mainDetails: PracticeReportDetail[]; reviewDetails: PracticeReportDetail[] };
  const groups = new Map<string, Group>();
  const ensureGroup = (type: string) => {
    if (!groups.has(type)) groups.set(type, { type, seconds: 0, mainCount: 0, mainDetails: [], reviewDetails: [] });
    return groups.get(type)!;
  };
  practiceReportRows.value.forEach((row) => { ensureGroup(row.type).seconds = row.totalSeconds; });
  const tasks = new Map(data.value.tasks.map((task) => [task.id, task]));
  const mainLogsByTask = new Map<string, DailyLogEntry[]>();
  (data.value.dailyLogs[practiceReportDate.value] || []).forEach((log) => {
    mainLogsByTask.set(log.taskId, [...(mainLogsByTask.get(log.taskId) || []), log]);
  });
  mainLogsByTask.forEach((logs, taskId) => {
    const task = tasks.get(taskId);
    const group = ensureGroup(task ? taskInitials(task.name) : historicalTaskTypes.value.get(taskId) || 'GEN');
    const count = Math.max(0, logs.reduce((sum, log) => sum + (log.count ?? log.amount ?? 0), 0));
    if (task?.trackingMode !== 'itemized') {
      group.mainCount += count;
      return;
    }
    // The same title can be completed again after a restart on the same day.
    const ids = logs.flatMap((log) => log.subItemIds || []);
    ids.forEach((id) => {
      const title = task.subItems.find((item) => item.id === id)?.title;
      group.mainDetails.push({ kind: '主任务', title, text: title ? `《${title}》` : '完成 1 篇（篇目已删除）' });
    });
    if (count > ids.length) group.mainDetails.push({ kind: '主任务', text: `完成 ${count - ids.length} 篇（旧记录未保存篇名）` });
  });

  const plans = new Map(Object.entries(data.value.reviewPlans).flatMap(([dueDate, entries]) =>
    entries.map((plan) => [plan.id, { plan, dueDate }] as const)));
  const countReviews = new Map<string, { type: string; amount: number; dueDate?: string }>();
  (data.value.reviewLogs[practiceReportDate.value] || []).forEach((log) => {
    if (log.amount <= 0) return;
    const assignment = plans.get(log.reviewPlanId);
    const task = tasks.get(assignment?.plan.taskId || log.taskId);
    const type = taskInitials(task?.name || assignment?.plan.taskName || log.taskName);
    const dueDate = assignment?.dueDate;
    const itemized = assignment?.plan ? props.isItemizedReviewPlan(assignment.plan) : task?.trackingMode === 'itemized';
    if (itemized) {
      const onlyItemId = assignment?.plan.subItemIds?.length === 1 ? assignment.plan.subItemIds[0] : undefined;
      const itemId = log.subItemId || onlyItemId;
      const title = log.amount === 1 ? log.subItemTitle || task?.subItems.find((item) => item.id === itemId)?.title : undefined;
      ensureGroup(type).reviewDetails.push({
        kind: '复习', title, text: title ? `《${title}》` : `完成 ${log.amount} 篇（旧记录未保存篇名）`, dueDate,
      });
      return;
    }
    const key = log.reviewPlanId || log.id;
    const previous = countReviews.get(key);
    countReviews.set(key, { type, amount: (previous?.amount || 0) + log.amount, dueDate });
  });
  countReviews.forEach(({ type, amount, dueDate }) => {
    ensureGroup(type).reviewDetails.push({ kind: '复习', text: `完成 ${amount} 题`, dueDate });
  });

  const mockSecondsByExam = new Map<string, { name: string; seconds: number }>();
  practiceReportTimeEntries.value.forEach((log) => {
    if (log.timeType !== 'mock') return;
    const id = log.mockExamId || log.id;
    const saved = mockSecondsByExam.get(id);
    if (saved) saved.seconds += log.durationSeconds;
    else mockSecondsByExam.set(id, { name: log.taskName, seconds: log.durationSeconds });
  });
  const mockDetails: PracticeReportDetail[] = [...mockSecondsByExam.values()].map(({ name, seconds }) => ({
    kind: '', text: `${name} · ${formatDurationCompact(seconds)}`,
  }));

  return [...groups.values()].map((group, index) => ({
    type: group.type,
    color: props.taskTypeColor(group.type, index),
    softColor: props.taskTypeSoftColor(group.type, index),
    seconds: group.seconds,
    details: [
      ...(group.mainCount > 0 ? [{ kind: '主任务' as const, text: `完成 ${group.mainCount} 题` }] : []),
      ...group.mainDetails,
      ...group.reviewDetails.sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || '')),
      ...(group.type === '模考' ? mockDetails : []),
    ],
  }));
});
const practiceReportTileGrid = ref<HTMLElement | null>(null);
const practiceReportTiles = computed(() => practiceReportDetails.value.map((group) => ({
  ...group,
  color: group.type === '模考' ? '#248E88' : group.color,
  softColor: group.type === '模考' ? '#e6f6f4' : group.softColor,
  hasTitle: group.details.some((detail) => detail.title),
})));
const practiceReportTimeSegments = computed(() => practiceReportTiles.value.filter((group) => group.seconds > 0));

watch([practiceReportTileGrid, practiceReportTiles], ([grid], _, onCleanup) => {
  if (!grid) return;
  const cards = [...grid.querySelectorAll<HTMLElement>('.practice-report-detail-group')];
  const contents = cards.map(card => card.querySelector<HTMLElement>('.practice-report-content')!);
  const long = cards.map(card => card.matches('.is-expanded, .has-title'));

  function layout() {
    if (!grid?.clientWidth) return;
    const styles = getComputedStyle(grid);
    const gap = parseFloat(styles.rowGap);
    const unit = parseFloat(styles.getPropertyValue('--report-row-height'));
    // Measure the inner content, never the stretched grid item. Include padding and borders.
    const spans = contents.map((content, index) => {
      if (!long[index]) return 0;
      const style = getComputedStyle(cards[index]);
      const inset = parseFloat(style.paddingBlockStart) + parseFloat(style.paddingBlockEnd)
        + parseFloat(style.borderBlockStartWidth) + parseFloat(style.borderBlockEndWidth);
      return Math.ceil((content.getBoundingClientRect().height + inset + gap) / (unit + gap));
    });
    const { columns, positions } = reportPuzzle(spans);
    grid.style.setProperty('--report-columns', String(columns));
    cards.forEach((card, index) => {
      const { column, width, row, span } = positions[index];
      card.style.gridColumn = column + ' / span ' + width;
      card.style.gridRowStart = String(row);
      card.style.setProperty('--report-row-span', String(span));
    });
  }

  layout();
  if (typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(layout);
  contents.forEach((content, index) => { if (long[index]) observer.observe(content); });
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });

function timeTrendAxisInterval(rowCount: number) {
  if (rowCount <= 8) return 0;
  return Math.max(1, Math.ceil(rowCount / 7) - 1);
}

function buildPracticeTrendChartOption(): EChartsCoreOption {
  const rows = practiceTrendRows.value;
  const max = Math.max(5, ...rows.map((row) => row.practiceTotal));
  const interval = max <= 5 ? 1 : Math.ceil(max / 4);
  const yMax = Math.ceil(max / interval) * interval;
  const barWidth = rows.length > 30 ? 4 : rows.length > 12 ? 8 : 18;
  const barRadius = rows.length > 30 ? 2 : rows.length > 12 ? 4 : 8;

  return {
    animationDuration: 450,
    grid: {
      top: 20,
      right: 16,
      bottom: 16,
      left: 10,
      containLabel: true,
    },
    tooltip: {
      trigger: 'axis',
      confine: true,
      backgroundColor: '#ffffff',
      borderColor: '#edf1f7',
      borderWidth: 1,
      padding: [8, 10],
      textStyle: {
        color: '#617087',
        fontSize: 12,
        fontWeight: 400,
      },
      extraCssText: 'box-shadow: 0 10px 20px rgba(15, 23, 42, .12); border-radius: 10px;',
      formatter(params: unknown) {
        const item = (Array.isArray(params) ? params[0] : params) as { data?: { date?: string; value?: number } } | undefined;
        const data = item?.data;
        if (!data?.date) return '';
        return `<div style="line-height:1.45"><div>${data.date}</div><strong style="color:#7d5df2;font-weight:500">${data.value || 0} 次练习</strong></div>`;
      },
    },
    xAxis: {
      type: 'category',
      data: rows.map((row) => row.label),
      axisLine: { lineStyle: { color: '#e0e7f1' } },
      axisTick: { show: false },
      axisLabel: {
        interval: timeTrendAxisInterval(rows.length),
        color: '#667389',
        fontSize: 12,
        fontWeight: 600,
        margin: 8,
      },
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: yMax,
      interval,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        show: true,
        color: '#667389',
        fontSize: 12,
        fontWeight: 600,
        margin: 10,
      },
      splitLine: {
        lineStyle: {
          color: '#e6ebf4',
          type: 'solid',
        },
      },
    },
    series: [
      {
        type: 'bar',
        barWidth,
        data: rows.map((row) => ({
          value: row.practiceTotal,
          date: row.date,
        })),
        itemStyle: {
          color: '#8b5cf6',
          borderRadius: [barRadius, barRadius, 0, 0],
        },
      },
    ],
  };
}

function buildTimeTrendChartOption(): EChartsCoreOption {
  const rows = timeTrendRows.value;
  const rowByDate = new Map(rows.map((row) => [row.date, row]));
  const maxSeconds = Math.max(1, ...rows.map((row) => row.totalSeconds));
  const maxHours = Math.max(3, Math.ceil(maxSeconds / 3600));
  const intervalHours = maxHours <= 3 ? 1 : Math.ceil(maxHours / 3);
  const yMax = Math.ceil(maxHours / intervalHours) * intervalHours * 3600;
  const yInterval = intervalHours * 3600;

  return {
    animationDuration: 450,
    grid: {
      top: 28,
      right: 18,
      bottom: 58,
      left: 60,
    },
    tooltip: {
      trigger: 'axis',
      triggerOn: 'mousemove|click|mousewheel',
      confine: true,
      backgroundColor: '#ffffff',
      borderColor: '#edf1f7',
      borderWidth: 1,
      padding: [10, 12],
      textStyle: {
        color: '#617087',
        fontSize: 14,
        fontWeight: 400,
      },
      extraCssText: 'box-shadow: 0 12px 22px rgba(15, 23, 42, .14); border-radius: 12px;',
      formatter(params: unknown) {
        const item = (Array.isArray(params) ? params[0] : params) as { data?: { date?: string; tooltipLabel?: string } } | undefined;
        const data = item?.data as { date?: string; tooltipLabel?: string } | undefined;
        if (!data?.date) return '';
        return `<div style="line-height:1.45"><div>${data.date}</div><strong style="color:#ff6b1a;font-weight:500">${data.tooltipLabel}</strong></div>`;
      },
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: rows.map((row) => row.date),
      axisLine: { lineStyle: { color: '#e0e7f1' } },
      axisTick: { show: false },
      axisLabel: {
        interval: timeTrendAxisInterval(rows.length),
        margin: 14,
        color: '#617087',
        fontSize: 15,
        fontWeight: 400,
        lineHeight: 21,
        formatter(value: string) {
          const row = rowByDate.get(value);
          return row?.label || value;
        },
      },
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: yMax,
      interval: yInterval,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: {
        lineStyle: {
          color: '#dfe5ee',
          type: 'dashed',
        },
      },
      axisLabel: {
        color: '#617087',
        fontSize: 15,
        fontWeight: 400,
        formatter(value: number) {
          if (value === 0) return '0';
          return `${Math.round(value / 3600)}小时`;
        },
      },
    },
    series: [
      {
        type: 'line',
        smooth: true,
        symbol: 'circle',
        symbolSize: 6,
        showSymbol: true,
        data: rows.map((row) => ({
          value: row.totalSeconds,
          date: row.date,
          tooltipLabel: formatDurationCompact(row.totalSeconds),
        })),
        lineStyle: {
          color: '#ff6b1a',
          width: 2.5,
        },
        itemStyle: {
          color: '#ffffff',
          borderColor: '#ff6b1a',
          borderWidth: 2,
        },
        areaStyle: {
          color: new graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(251, 146, 60, .30)' },
            { offset: .72, color: 'rgba(251, 146, 60, .10)' },
            { offset: 1, color: 'rgba(251, 146, 60, 0)' },
          ]),
        },
        emphasis: {
          scale: true,
          itemStyle: {
            color: '#fff7ed',
            borderWidth: 2.5,
          },
        },
      },
    ],
  };
}

function buildStudyTypeBarChartOption(): EChartsCoreOption {
  const rows = trackedStudyTypeRows.value;
  const rowByType = new Map(rows.map((row) => [row.type, row]));
  const maxSeconds = Math.max(1, ...rows.map((row) => row.seconds));
  const maxHours = Math.max(1, Math.ceil(maxSeconds / 3600));
  const intervalHours = Math.max(1, Math.ceil(maxHours / 3));
  const yMax = Math.ceil(maxHours / intervalHours) * intervalHours * 3600;

  return {
    animationDuration: 420,
    grid: { top: 12, right: 10, bottom: 12, left: 10, containLabel: true },
    tooltip: {
      trigger: 'item',
      confine: true,
      backgroundColor: 'transparent',
      borderWidth: 0,
      padding: 0,
      textStyle: { color: '#172033', fontSize: 13, fontWeight: 400 },
      extraCssText: 'box-shadow:none; border-radius:999px;',
      formatter(params: unknown) {
        const data = (params as { data?: { type?: string; seconds?: number; color?: string; softColor?: string } }).data;
        if (!data?.type || typeof data.seconds !== 'number') return '';
        return `<div style="display:flex;align-items:center;gap:8px;padding:6px 14px;background:${data.softColor};border-radius:999px;line-height:1.45;white-space:nowrap"><strong style="color:${data.color};font-size:16px;font-weight:600">${data.type}</strong><span style="color:#172033;font-size:14px;font-weight:400">${formatDurationCompact(data.seconds)}</span></div>`;
      },
    },
    xAxis: {
      type: 'category',
      data: rows.map((row) => row.type),
      axisLine: { lineStyle: { color: '#e1e7f0' } },
      axisTick: { show: false },
      axisLabel: {
        interval: 0,
        rotate: 28,
        margin: 14,
        fontSize: 12,
        fontWeight: 600,
        color(value: string) {
          return rowByType.get(value)?.color || '#617087';
        },
      },
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: yMax,
      interval: intervalHours * 3600,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: '#edf1f6', type: 'dashed' } },
      axisLabel: {
        color: '#8a98ac',
        fontSize: 13,
        fontWeight: 500,
        formatter(value: number) {
          return value === 0 ? '0' : `${Math.round(value / 3600)}h`;
        },
      },
    },
    series: [{
      type: 'bar',
      barWidth: 12,
      barMaxWidth: 12,
      data: rows.map((row) => ({
        value: row.seconds,
        type: row.type,
        seconds: row.seconds,
        color: row.color,
        softColor: row.softColor,
        itemStyle: { color: row.color, borderRadius: [7, 7, 0, 0] },
      })),
    }],
  };
}

function buildStudyTypePieChartOption(): EChartsCoreOption {
  const rows = studyTypePieRows.value;
  const compact = (studyTypeChartEl.value?.clientWidth || 600) < 440;
  const dense = rows.length > 8;
  return {
    animationDuration: 650,
    animationEasing: 'cubicOut',
    title: {
      show: !dense,
      text: rows.length ? formatDuration(displayedStudyTypeTotalSeconds.value) : '暂无计时',
      subtext: rows.length ? `${studyTypeTimeRange.value === 'week' ? '本周' : '全部'}时长 · ${rows.length} 个题型` : '记录学习时长后显示分布',
      left: 'center',
      top: '42%',
      textStyle: { color: '#51446f', fontSize: compact ? 15 : 18, fontWeight: 600 },
      subtextStyle: { color: '#9186a6', fontSize: compact ? 10 : 12 },
      itemGap: 8,
    },
    legend: dense ? {
      type: 'plain',
      orient: 'vertical',
      right: '3%',
      top: 'middle',
      width: '60%',
      itemWidth: 8,
      itemHeight: 8,
      itemGap: rows.length > 13 ? 7 : 10,
      selectedMode: false,
      data: rows.map((row) => ({ name: row.type, icon: 'circle', itemStyle: { color: row.color } })),
      formatter(name: string) {
        const row = rows.find((item) => item.type === name);
        return `{topic|${name}}{duration|${row ? `  ${formatDurationCompact(row.seconds)}` : ''}}`;
      },
      textStyle: {
        rich: {
          topic: { width: 66, color: '#51446f', fontSize: 12, fontWeight: 600 },
          duration: { color: '#9186a6', fontSize: 11 },
        },
      },
    } : undefined,
    tooltip: {
      trigger: 'item',
      confine: true,
      backgroundColor: '#ffffff',
      borderColor: '#e9e2f5',
      textStyle: { color: '#51446f', fontSize: 13 },
      extraCssText: 'box-shadow:0 8px 24px rgba(81,68,111,.12);border-radius:12px;',
      formatter(params: unknown) {
        const item = params as { name: string; value: number; percent: number };
        return `${item.name}<br/>${formatDurationCompact(item.value)} · ${item.percent}%`;
      },
    },
    series: [{
      name: '题型学习时长',
      type: 'pie',
      radius: dense ? (compact ? ['34%', '48%'] : ['38%', '53%']) : compact ? ['38%', '55%'] : ['44%', '65%'],
      center: dense ? ['26%', '50%'] : ['50%', '48%'],
      padAngle: dense ? .5 : 2,
      percentPrecision: 1,
      minShowLabelAngle: 0,
      stillShowZeroSum: false,
      avoidLabelOverlap: true,
      emptyCircleStyle: { color: '#ede8f5' },
      itemStyle: { borderRadius: dense ? 3 : 7 },
      label: {
        show: !dense,
        position: 'outside',
        alignTo: 'edge',
        edgeDistance: compact ? 2 : 16,
        distanceToLabelLine: 5,
        formatter: '{name|{b}}',
        rich: {
          name: { fontSize: compact ? 11 : 12, fontWeight: 600, lineHeight: 18 },
        },
      },
      labelLine: { length: compact ? 8 : 15, length2: 8, smooth: .2, lineStyle: { width: 1.3 } },
      labelLayout: { moveOverlap: 'shiftY', hideOverlap: false },
      emphasis: {
        scaleSize: 6,
        itemStyle: { shadowBlur: 16, shadowColor: 'rgba(81,68,111,.18)' },
      },
      data: rows.map((row) => ({
        name: row.type,
        value: row.seconds,
        itemStyle: { color: row.color },
        label: { color: row.color },
      })),
    }],
  };
}

function buildStudyTypeChartOption(): EChartsCoreOption {
  return STUDY_TYPE_CHART_STYLE === 'pie' ? buildStudyTypePieChartOption() : buildStudyTypeBarChartOption();
}

function buildOverallProgressChartOption(): EChartsCoreOption {
  const percent = overallPercent.value;
  return {
    animationDuration: 450,
    title: {
      text: `${percent}%`,
      left: 'center',
      top: 'center',
      textStyle: { color: '#172033', fontSize: 30, fontWeight: 600 },
    },
    tooltip: { show: false },
    series: [{
      type: 'gauge',
      startAngle: 90,
      endAngle: -270,
      min: 0,
      max: 100,
      radius: '100%',
      clockwise: true,
      silent: true,
      axisLine: { lineStyle: { width: 21, color: [[1, '#e9eef7']] } },
      progress: {
        show: percent > 0,
        overlap: true,
        width: 21,
        roundCap: percent > 0 && percent < 100,
        itemStyle: { color: '#6366f1' },
      },
      pointer: { show: false },
      axisTick: { show: false },
      splitLine: { show: false },
      axisLabel: { show: false },
      title: { show: false },
      detail: { show: false },
      data: [{ value: percent }],
    }],
  };
}

async function renderOverallProgressChart() {
  if (!props.active) return;
  await nextTick();
  const el = overallProgressChartEl.value;
  if (!el) return;
  if (!overallProgressChartInstance || overallProgressChartInstance.isDisposed()) {
    overallProgressChartInstance = init(el);
  }
  overallProgressChartInstance.setOption(buildOverallProgressChartOption(), true);
  overallProgressChartInstance.resize();
}

async function renderTimeTrendChart() {
  if (!props.active) return;
  await nextTick();
  const el = timeTrendChartEl.value;
  if (!el) return;
  if (!timeTrendChartInstance || timeTrendChartInstance.isDisposed()) {
    timeTrendChartInstance = init(el);
  }
  const chart = timeTrendChartInstance;
  chart.setOption(buildTimeTrendChartOption(), true);
  chart.off('click');
  chart.on('click', (params) => {
    const data = params.data as { date?: string } | undefined;
    if (!data?.date || typeof params.dataIndex !== 'number') return;
    selectTimePoint(data.date);
    chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: params.dataIndex });
  });
  chart.resize();
}

async function renderStudyTypeChart() {
  if (!props.active) return;
  await nextTick();
  const el = studyTypeChartEl.value;
  if (!el) return;
  if (!studyTypeChartInstance || studyTypeChartInstance.isDisposed()) {
    studyTypeChartInstance = init(el);
  }
  studyTypeChartInstance.setOption(buildStudyTypeChartOption(), true);
  studyTypeChartInstance.resize();
}

async function renderReviewTrendChart() {
  if (!props.active) return;
  await nextTick();
  const el = reviewTrendChartEl.value;
  if (!el) return;
  if (!reviewTrendChartInstance || reviewTrendChartInstance.isDisposed()) {
    reviewTrendChartInstance = init(el);
  }
  reviewTrendChartInstance.setOption(buildPracticeTrendChartOption(), true);
  reviewTrendChartInstance.resize();
}

function renderProgressCharts() {
  void renderOverallProgressChart();
  void renderReviewTrendChart();
  void renderTimeTrendChart();
  void renderStudyTypeChart();
}

function resizeProgressCharts() {
  overallProgressChartInstance?.resize();
  reviewTrendChartInstance?.resize();
  timeTrendChartInstance?.resize();
  studyTypeChartInstance?.resize();
  if (studyTypeChartInstance) studyTypeChartInstance.setOption(buildStudyTypeChartOption(), true);
}

function disposeProgressCharts() {
  overallProgressChartInstance?.dispose();
  overallProgressChartInstance = null;
  reviewTrendChartInstance?.dispose();
  reviewTrendChartInstance = null;
  timeTrendChartInstance?.dispose();
  timeTrendChartInstance = null;
  studyTypeChartInstance?.dispose();
  studyTypeChartInstance = null;
}

onMounted(() => {
  window.addEventListener('resize', resizeProgressCharts);
  renderProgressCharts();
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', resizeProgressCharts);
  if (copiedCheckInTimer) window.clearTimeout(copiedCheckInTimer);
  disposeProgressCharts();
});

watch(() => props.active, (active) => {
  if (active) renderProgressCharts();
  else disposeProgressCharts();
});

watch(practiceTrendRows, () => {
  void renderReviewTrendChart();
}, { deep: true });

watch(timeTrendRows, () => {
  void renderTimeTrendChart();
}, { deep: true });

watch(trackedStudyTypeRows, () => {
  void renderStudyTypeChart();
}, { deep: true });

watch(overallPercent, () => {
  void renderOverallProgressChart();
});

watch([() => data.value.settings.startDate, () => data.value.settings.deadline], () => {
  selectedStudyWeekNumber.value = currentPlanStudyWeekNumber.value;
}, { immediate: true });

function studyTimeExamType(log: StudyTimeEntry) {
  if (log.timeType === 'mock') return '模考';
  const linkedTask = data.value.tasks.find((task) => task.id === log.taskId)
    || data.value.tasks.find((task) => task.id === props.reviewPlanForId(log.reviewPlanId || '')?.taskId);
  return taskInitials(linkedTask?.name || log.examType || log.taskName);
}

function selectTimePoint(date: string) {
  selectedTimePointDate.value = date;
}

function addManualStudyTime() {
  const hours = Number(manualStudyHours.value || 0);
  const minutes = Number(manualStudyMinutes.value || 0);
  const seconds = Number(manualStudySeconds.value || 0);
  const durationSeconds = Math.floor(hours * 3600 + minutes * 60 + seconds);
  if (
    !Number.isFinite(hours)
    || !Number.isFinite(minutes)
    || !Number.isFinite(seconds)
    || hours < 0
    || minutes < 0
    || seconds < 0
    || minutes >= 60
    || seconds >= 60
    || durationSeconds <= 0
  ) {
    alert('请输入有效时长，分钟和秒需小于 60');
    return;
  }
  const examType = manualStudyExamType.value.toUpperCase();
  const date = todayIso();
  const endAt = new Date().toISOString();
  const startAt = inferStartAt(endAt, durationSeconds);
  const entry: StudyTimeEntry = {
    id: crypto.randomUUID(),
    date,
    taskId: '',
    reviewPlanId: '',
    taskName: `${examType} 手动计时`,
    examType,
    durationSeconds,
    timeType: manualStudyTimeType.value,
    source: 'manual',
    note: manualStudyNote.value.trim() || '手动添加',
    startAt,
    endAt,
    createdAt: endAt,
  };
  const studyTimeEntries = [...props.studyTimeEntriesFromData(data.value), entry];
  if (!props.saveLocal({
    ...data.value,
    studyTimeEntries,
    timeLogs: entriesToTimeLogs(studyTimeEntries),
  })) return;
  manualStudyHours.value = '';
  manualStudyMinutes.value = '';
  manualStudySeconds.value = '';
  manualStudyNote.value = '';
}

function deleteTimeLog(date: string, id: string) {
  const studyTimeEntries = props.studyTimeEntriesFromData(data.value).filter((log) => !(log.date === date && log.id === id));
  props.saveLocal({ ...data.value, studyTimeEntries, timeLogs: entriesToTimeLogs(studyTimeEntries) });
}

function parseDurationInput(value: string) {
  const text = value.trim().toLowerCase();
  if (!text) return null;
  if (/^\d+$/.test(text)) {
    if (text.length <= 2) return Math.max(0, Number(text) * 60);
    const minutesText = text.slice(-2);
    const hoursText = text.slice(0, -2);
    const hours = Number(hoursText);
    const minutes = Number(minutesText);
    if (!Number.isFinite(hours) || !Number.isFinite(minutes) || minutes >= 60) return null;
    return Math.max(0, hours * 3600 + minutes * 60);
  }

  const compactTime = text.replace(/\s+/g, '');
  if (/^\d+:\d{1,2}(:\d{1,2})?$/.test(compactTime)) {
    const parts = compactTime.split(':').map((part) => Number(part));
    if (parts.some((part) => !Number.isFinite(part) || part < 0)) return null;
    if (parts.length === 2) return Math.floor(parts[0] * 60 + parts[1]);
    if (parts.length === 3) return Math.floor(parts[0] * 3600 + parts[1] * 60 + parts[2]);
  }

  const spacedParts = text.split(/\s+/).filter(Boolean).map((part) => Number(part));
  if (spacedParts.length === 2 && spacedParts.every((part) => Number.isFinite(part) && part >= 0)) {
    return Math.floor(spacedParts[0] * 3600 + spacedParts[1] * 60);
  }

  const durationPattern = /(\d+(?:\.\d+)?)\s*(小时|时|h|hr|hrs|分钟|分|m|min|mins|秒|s|sec|secs)/g;
  let total = 0;
  let matched = false;
  let match: RegExpExecArray | null;
  while ((match = durationPattern.exec(text)) !== null) {
    matched = true;
    const amount = Number(match[1]);
    const unit = match[2];
    if (!Number.isFinite(amount) || amount < 0) return null;
    if (['小时', '时', 'h', 'hr', 'hrs'].includes(unit)) total += amount * 3600;
    else if (['分钟', '分', 'm', 'min', 'mins'].includes(unit)) total += amount * 60;
    else total += amount;
  }
  if (matched) return Math.floor(total);

  return null;
}

function formatCheckInDuration(seconds: number) {
  const totalMinutes = Math.floor(Math.max(0, seconds) / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${totalMinutes}min`;
  return `${hours}h${minutes}min`;
}

function formatTotalCheckInDuration(seconds: number) {
  const totalMinutes = Math.floor(Math.max(0, seconds) / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours}h${minutes}min` : `${hours}h`;
}

function formatClockRange(log: StudyTimeEntry) {
  const endAt = log.endAt || log.createdAt;
  const startAt = log.startAt || inferStartAt(endAt, log.durationSeconds);
  return `${props.formatClockTime(startAt)}-${props.formatClockTime(endAt)}`;
}

function timeLogDisplayName(log: StudyTimeEntry) {
  const type = studyTimeExamType(log).trim();
  const name = log.taskName.trim();
  if (!type || log.timeType === 'mock') return name;
  return name.replace(new RegExp(`^${type}\\s+`, 'i'), '').trim() || name;
}

function deleteTodayPracticeItem(itemId: string) {
  const date = todayIso();
  if (itemId.startsWith('task-')) {
    const task = data.value.tasks.find((entry) => entry.id === itemId.slice('task-'.length));
    if (!task) return;
    const logs = data.value.dailyLogs[date] || [];
    const isCurrentTaskLog = (entry: DailyLogEntry) => isCurrentTaskProgressLog(task, entry);
    const todayCompleted = logs
      .filter(isCurrentTaskLog)
      .reduce((sum, entry) => sum + (entry.count ?? entry.amount ?? 0), 0);
    if (todayCompleted <= 0) return;
    if (!confirm(`删除「${props.taskDisplayName(task)}」今天的 ${todayCompleted} ${task.trackingMode === 'itemized' ? '篇' : '题'}练习记录？累计总进度也会相应减少。`)) return;

    const nextLogs = logs.filter((entry) => !isCurrentTaskLog(entry));
    const dailyLogs = { ...data.value.dailyLogs };
    if (nextLogs.length > 0) dailyLogs[date] = nextLogs;
    else delete dailyLogs[date];
    if (task.trackingMode === 'itemized') {
      const subItems = task.subItems.map((item) => item.completedDate === date
        ? { ...item, status: 'not_started' as const, completedDate: '' }
        : item);
      const nextTask = normalizeTask({ ...task, subItems }, data.value.phases[0]?.id || '');
      props.saveLocal({ ...data.value, tasks: data.value.tasks.map((entry) => entry.id === task.id ? nextTask : entry), dailyLogs });
    } else {
      props.saveLocal({ ...data.value, tasks: data.value.tasks.map((entry) => entry.id === task.id ? props.taskWithProgressDelta(entry, -todayCompleted) : entry), dailyLogs });
    }
    return;
  }

  if (!itemId.startsWith('review-')) return;
  const reviewPlanId = itemId.slice('review-'.length);
  const logs = data.value.reviewLogs[date] || [];
  const todayCompleted = logs
    .filter((entry) => entry.reviewPlanId === reviewPlanId)
    .reduce((sum, entry) => sum + entry.amount, 0);
  if (todayCompleted <= 0) return;
  const plan = props.reviewPlanForId(reviewPlanId);
  const unit = plan && props.isItemizedReviewPlan(plan) ? '篇' : '题';
  if (!confirm(`删除今天的 ${todayCompleted} ${unit}复习记录？复习计划的累计完成量也会相应减少。`)) return;

  const nextLogs = logs.filter((entry) => entry.reviewPlanId !== reviewPlanId);
  const reviewLogs = { ...data.value.reviewLogs };
  if (nextLogs.length > 0) reviewLogs[date] = nextLogs;
  else delete reviewLogs[date];
  const reviewPlans = Object.entries(data.value.reviewPlans).reduce<StudyData['reviewPlans']>((acc, [dueDate, plans]) => {
    acc[dueDate] = plans.map((entry) => {
      if (entry.id !== reviewPlanId) return entry;
      if (props.isItemizedReviewPlan(entry)) {
        const completedSubItemIds = (entry.completedSubItemIds || []).slice(0, Math.max(0, (entry.completedSubItemIds || []).length - todayCompleted));
        return { ...entry, completedSubItemIds, completed: completedSubItemIds.length };
      }
      return { ...entry, completed: Math.max(0, entry.completed - todayCompleted) };
    });
    return acc;
  }, {});
  props.saveLocal({ ...data.value, reviewPlans, reviewLogs });
}

async function copyCheckInText(text: string, copiedKey: string) {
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
  copiedCheckInKey.value = copiedKey;
  if (copiedCheckInTimer) window.clearTimeout(copiedCheckInTimer);
  copiedCheckInTimer = window.setTimeout(() => { copiedCheckInKey.value = ''; }, 1600);
}

async function copyTodayCheckIn() {
  const text = todayCheckInText.value;
  if (!text) return;
  await copyCheckInText(text, 'all');
}

async function copyExamTypeCheckIn(type: string, seconds: number) {
  await copyCheckInText(`${type}${formatCheckInDuration(seconds)}`, `type:${type}`);
}

async function copyPracticeReport() {
  if (!practiceReportDetails.value.length) return;
  const lines = [`${practiceReportDate.value} 练习日报`, `总学习时长 ${formatDurationCompact(practiceReportTotalSeconds.value)}`];
  practiceReportDetails.value.forEach((group) => {
    lines.push(`${group.type} · 总用时 ${group.seconds > 0 ? formatDurationCompact(group.seconds) : '未记录'}`);
    if (!group.details.length) lines.push('  仅记录学习时长');
    group.details.forEach((detail) => {
      lines.push(`  ${detail.kind}${detail.text}${detail.dueDate ? ` · 原定完成日期 ${detail.dueDate}` : ''}`);
    });
  });
  await copyCheckInText(lines.join('\n'), 'practice-report');
}

async function generatePracticeReportImage() {
  if (isGeneratingPracticeReportImage.value || !practiceReportDetails.value.length) return;
  isGeneratingPracticeReportImage.value = true;
  try {
    const result = await buildPracticeReportImageDownload(
      practiceReportDate.value,
      practiceReportTotalSeconds.value,
      practiceReportDetails.value,
      formatDurationCompact,
    );
    const url = URL.createObjectURL(result.blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = result.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  } catch (error) {
    alert(`生成竖屏图失败：${error instanceof Error ? error.message : '请稍后重试'}`);
  } finally {
    isGeneratingPracticeReportImage.value = false;
  }
}

function formatStudyWeekRangeShort(startDate: string, endDate: string) {
  const formatDate = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
  return `${formatDate(startDate)}–${formatDate(endDate)}`;
}

function shiftStudyWeek(offset: number) {
  const nextNumber = selectedStudyWeekNumber.value + offset;
  if (planStudyWeekOptions.value.some((week) => week.number === nextNumber)) {
    selectedStudyWeekNumber.value = nextNumber;
  }
}

function dateRangeRows(range: TrendRange, allRangeStartDate: string) {
  const today = todayIso();
  const startDate = range === 'all' ? allRangeStartDate : addDays(today, -(Number(range) - 1));
  const days = daysBetweenInclusive(startDate, today);
  return Array.from({ length: days }, (_, index) => addDays(startDate, index));
}

function trendLabel(date: string, range: TrendRange) {
  return range === 'all' || range === '30' ? date.slice(5) : date.slice(5);
}

function reviewFamiliarity(task?: Task) {
  if (!task || task.subItems.length === 0) return '综合';
  const order: Familiarity[] = ['生', '半熟', '熟', '可默写'];
  const counts = task.subItems.reduce<Record<string, number>>((acc, item) => {
    acc[item.familiarity] = (acc[item.familiarity] || 0) + 1;
    return acc;
  }, {});
  return [...order].sort((a, b) => (counts[b] || 0) - (counts[a] || 0))[0] || '综合';
}
</script>

<template>
  <section v-if="active" class="page progress-page">
    <div class="progress-page-head">
      <div>
        <h2>进度总览与数据统计</h2>
        <p>温和复盘每一天的主任务、练习记录和学习时长。</p>
      </div>
      <div class="plan-summary-pills">
        <span>计划周期 <strong>{{ data.settings.startDate }} ~ {{ data.settings.deadline }}</strong></span>
        <span>计划剩余天数 <strong>{{ daysLeft }} 天</strong></span>
      </div>
    </div>

    <div class="progress-layout progress-dashboard">
      <section class="panel hero-progress warm-card">
        <div class="hero-progress-overview">
          <div class="overview-ring-block">
            <div ref="overallProgressChartEl" class="warm-ring overall-progress-chart" role="img" :aria-label="`总进度 ${overallPercent}%`" />
            <div>
              <strong>总进度</strong>
              <span>总体完成率</span>
            </div>
          </div>
          <div class="overview-numbers">
            <span>已完成 / 总任务</span>
            <h2>{{ overallDone }} <small>/ {{ overallTarget }}</small></h2>
            <div>
              <article><small>已完成任务数</small><strong>{{ overallDone }}</strong></article>
              <article><small>剩余任务数</small><strong>{{ totalRemaining }}</strong></article>
              <article><small>总任务数</small><strong>{{ overallTarget }}</strong></article>
            </div>
          </div>
        </div>
        <div class="study-investment-card">
          <div class="study-investment-summary">
            <div class="study-investment-head">
              <span>学习投入总览</span>
              <strong>{{ formatDurationCompact(totalTrackedStudySeconds) }}</strong>
              <small>累计学习</small>
            </div>
            <div class="peak-study-day">
              <span>最高学习日</span>
              <strong>{{ peakStudyDay.date || '--' }}</strong>
              <b>{{ peakStudyDay.seconds > 0 ? formatDurationCompact(peakStudyDay.seconds) : '暂无计时' }}</b>
            </div>
          </div>
        </div>
        <div class="study-type-time-block" :class="{ 'study-type-pie-view': STUDY_TYPE_CHART_STYLE === 'pie' }">
          <div class="study-type-time-head" :class="{ 'study-type-time-head-all': studyTypeTimeRange === 'all' }">
            <div class="study-type-time-title">
              <span>{{ studyTypeTimeRange === 'week' && selectedStudyWeek ? `计划第 ${selectedStudyWeek.number} 周题型计时` : '已学习的题型总计时' }}</span>
              <strong>{{ studyTypeTimeRange === 'week' ? '本周总计' : '总计' }} {{ formatDuration(displayedStudyTypeTotalSeconds) }}</strong>
            </div>
            <div v-if="studyTypeTimeRange === 'week' && selectedStudyWeek" class="study-week-picker">
              <button
                type="button"
                title="上一周"
                aria-label="查看上一周"
                :disabled="selectedStudyWeek.number <= 1"
                @click="shiftStudyWeek(-1)"
              >
                <ChevronLeft :size="18" stroke-width="2.5" aria-hidden="true" />
              </button>
              <label class="study-week-select">
                  <select v-model.number="selectedStudyWeekNumber" aria-label="选择计划周">
                    <option v-for="week in planStudyWeekOptions" :key="week.number" :value="week.number">
                      第{{ week.number }}周 · {{ formatStudyWeekRangeShort(week.startDate, week.endDate) }}
                    </option>
                </select>
                <ChevronDown :size="16" stroke-width="2.4" aria-hidden="true" />
              </label>
              <button
                type="button"
                title="下一周"
                aria-label="查看下一周"
                :disabled="selectedStudyWeek.number >= planStudyWeekOptions.length"
                @click="shiftStudyWeek(1)"
              >
                <ChevronRight :size="18" stroke-width="2.5" aria-hidden="true" />
              </button>
            </div>
            <div class="segmented compact study-type-range-switch">
              <button type="button" :class="{ active: studyTypeTimeRange === 'week' }" @click="studyTypeTimeRange = 'week'">按周</button>
              <button type="button" :class="{ active: studyTypeTimeRange === 'all' }" @click="studyTypeTimeRange = 'all'">全部</button>
            </div>
          </div>
          <div ref="studyTypeChartEl" class="study-type-echarts" :class="{ 'study-type-pie': STUDY_TYPE_CHART_STYLE === 'pie' }" :style="STUDY_TYPE_CHART_STYLE === 'pie' ? { height: `${studyTypePieRows.length > 8 ? Math.max(380, studyTypePieRows.length * 25) : 330}px` } : undefined" role="img" :aria-label="STUDY_TYPE_CHART_STYLE === 'pie' ? '各题型学习时长环形饼图' : '各题型学习时长柱状图'" />
        </div>
      </section>

      <section class="panel progress-module review-progress-card">
        <div class="section-heading">
          <div>
            <h2>练习模块</h2>
            <p class="muted">汇总主任务与复习完成量，覆盖所有题型。</p>
          </div>
          <div class="segmented compact">
            <button type="button" :class="{ active: practiceTrendRange === '7' }" @click="practiceTrendRange = '7'">近 7 天</button>
            <button type="button" :class="{ active: practiceTrendRange === '30' }" @click="practiceTrendRange = '30'">近 30 天</button>
            <button type="button" :class="{ active: practiceTrendRange === 'all' }" @click="practiceTrendRange = 'all'">全部</button>
          </div>
        </div>
        <div class="review-stats soft-stats">
          <article><span>今日主任务</span><strong>{{ todayLogTotal }}</strong></article>
          <article><span>今日复习</span><strong>{{ todayReviewDone }}</strong></article>
          <article><span>今日练习合计</span><strong>{{ todayPracticeTotal }}</strong></article>
          <article><span>已练题型</span><strong>{{ todayPracticeTypeCount }}</strong></article>
        </div>
        <div ref="reviewTrendChartEl" class="review-echarts" role="img" aria-label="练习趋势图" />
        <div class="review-items-block">
          <h3>今日练习条目</h3>
          <div v-if="todayPracticeItems.length" class="review-item-list">
            <article v-for="item in todayPracticeItems" :key="`${item.id}-practice-item`">
              <span class="type-badge" :style="{ color: item.color, background: item.softColor }">{{ item.type }}</span>
              <div>
                <strong>{{ item.countText }}</strong>
              </div>
              <em :class="item.statusClass">{{ item.status }}</em>
              <b>{{ item.label }}</b>
              <button class="practice-item-delete" type="button" title="删除今日练习记录" :aria-label="`删除 ${item.type} 的今日练习记录`" @click="deleteTodayPracticeItem(item.id)">
                <Trash2 :size="16" stroke-width="2.4" aria-hidden="true" />
              </button>
            </article>
          </div>
          <p v-else class="soft-empty">今天还没有练习条目。</p>
        </div>
      </section>

      <section class="panel progress-module time-progress-card">
        <div class="section-heading">
          <div>
            <h2>学习时长</h2>
            <p class="muted">从每次学习时长流水汇总，删除记录后自动重算。</p>
          </div>
          <div class="segmented compact">
            <button type="button" :class="{ active: timeTrendRange === '7' }" @click="timeTrendRange = '7'">近 7 天</button>
            <button type="button" :class="{ active: timeTrendRange === '30' }" @click="timeTrendRange = '30'">近 30 天</button>
            <button type="button" :class="{ active: timeTrendRange === 'all' }" @click="timeTrendRange = 'all'">全部</button>
          </div>
        </div>
        <div class="time-line-chart" :class="{ dense: timeTrendRows.length > 12 }">
          <div class="time-chart-title"><span aria-hidden="true"><TrendingUp :size="18" stroke-width="2.4" /></span><strong>{{ timeTrendRange === '7' ? '近 7 天' : timeTrendRange === '30' ? '近 30 天' : '全部' }}学习时长趋势</strong></div>
          <div ref="timeTrendChartEl" class="time-echarts" role="img" aria-label="学习时长趋势图" />
        </div>
        <div class="time-average-note">
          <span>{{ showPlanAverageStudyTime ? '本计划开始至今' : '全部学习记录' }}，平均每天学习</span>
          <strong>{{ formatDurationCompact(displayedAverageStudySeconds) }}</strong>
          <button class="time-average-toggle" type="button" @click="showPlanAverageStudyTime = !showPlanAverageStudyTime">
            {{ showPlanAverageStudyTime ? '查看全部平均' : '查看本计划平均' }}
          </button>
        </div>
        <div class="review-stats soft-stats time-stats">
          <article><span>今日主任务时长</span><strong>{{ formatDurationCompact(todayTaskSeconds) }}</strong></article>
          <article><span>今日复习时长</span><strong>{{ formatDurationCompact(todayReviewSeconds) }}</strong></article>
          <article><span>今日总计</span><strong>{{ formatDurationCompact(todayStudySeconds) }}</strong></article>
        </div>
        <div class="time-type-grid">
          <article v-for="row in timeByExamTypeRows" :key="row.type" :style="{ '--type-color': row.color, '--type-soft': row.softColor }">
            <span>{{ row.type }}</span>
            <strong>{{ formatDurationCompact(row.seconds) }}</strong>
            <button
              class="copy-time-type-button"
              :class="{ copied: copiedCheckInKey === `type:${row.type}` }"
              type="button"
              :title="copiedCheckInKey === `type:${row.type}` ? '已复制' : `复制 ${row.type} 时长`"
              :aria-label="copiedCheckInKey === `type:${row.type}` ? `${row.type} 时长已复制` : `复制 ${row.type} 时长`"
              @click="copyExamTypeCheckIn(row.type, row.seconds)"
            >
              <Check v-if="copiedCheckInKey === `type:${row.type}`" :size="16" stroke-width="2.6" aria-hidden="true" />
              <Copy v-else :size="16" stroke-width="2.3" aria-hidden="true" />
            </button>
          </article>
          <p v-if="timeByExamTypeRows.length === 0" class="soft-empty">今天还没有学习时长记录。</p>
        </div>
        <div class="time-log-block">
          <div class="chart-head">
            <h3>今日添加记录</h3>
            <button v-if="recentTodayTimeEntries.length > 5" class="text-button expand-button" type="button" @click="showAllTimeEntries = !showAllTimeEntries">
              {{ showAllTimeEntries ? '收起' : '展开全部' }}
            </button>
            <div class="time-checkin-actions">
              <button class="copy-checkin-button" type="button" :disabled="!todayCheckInText" @click="copyTodayCheckIn">
                <ClipboardList :size="15" stroke-width="2.4" aria-hidden="true" />
                {{ copiedCheckInKey === 'all' ? '已复制' : '复制打卡' }}
              </button>
            </div>
            <form class="manual-time-form" @submit.prevent="addManualStudyTime">
              <label class="select-control">
                <select v-model="manualStudyExamType" aria-label="题型">
                  <option v-for="type in examTypeOptions" :key="type" :value="type">{{ type }}</option>
                </select>
                <ChevronDown class="select-control-icon" :size="16" stroke-width="2.4" aria-hidden="true" />
              </label>
              <div class="duration-split-input" aria-label="学习时长">
                <input v-model="manualStudyHours" aria-label="小时" type="number" inputmode="numeric" min="0" placeholder="时">
                <input v-model="manualStudyMinutes" aria-label="分钟" type="number" inputmode="numeric" min="0" max="59" placeholder="分">
                <input v-model="manualStudySeconds" aria-label="秒" type="number" inputmode="numeric" min="0" max="59" placeholder="秒">
              </div>
              <label class="select-control">
                <select v-model="manualStudyTimeType" aria-label="类型">
                  <option value="main">主任务</option>
                  <option value="review">复习</option>
                </select>
                <ChevronDown class="select-control-icon" :size="16" stroke-width="2.4" aria-hidden="true" />
              </label>
              <button type="submit">添加</button>
            </form>
          </div>
          <div v-if="visibleTodayTimeEntries.length" class="time-log-list rich-time-log-list">
            <article v-for="log in visibleTodayTimeEntries" :key="log.id">
              <span class="type-badge time-log-type" :style="{ color: taskTypeColor(studyTimeExamType(log)), background: taskTypeSoftColor(studyTimeExamType(log)) }">{{ studyTimeExamType(log) }}</span>
              <strong class="time-log-title">{{ timeLogDisplayName(log) }}</strong>
              <time class="time-log-range">{{ formatClockRange(log) }}</time>
              <span class="time-log-duration">{{ formatDurationCompact(log.durationSeconds) }}</span>
              <small class="time-log-kind">{{ studyTimeTypeLabels[log.timeType] }}</small>
              <button class="trash-button" type="button" title="删除记录" @click="deleteTimeLog(log.date, log.id)">
                <X :size="17" stroke-width="3" aria-hidden="true" />
              </button>
            </article>
          </div>
          <p v-else class="soft-empty">今天还没有添加学习时长记录。</p>
        </div>
      </section>

      <section class="panel progress-module practice-report-card">
        <div class="practice-report-top">
          <div class="practice-report-title">
            <span class="practice-report-title-icon">
              <ClipboardList :size="24" stroke-width="2.4" aria-hidden="true" />
            </span>
            <div>
              <h2>练习日报</h2>
              <p>查看当天的主任务、复习、模考和总用时。</p>
            </div>
          </div>
          <div class="practice-report-controls">
            <div class="segmented compact report-day-tabs">
              <button
                v-for="item in practiceReportQuickDates"
                :key="item.label"
                type="button"
                :class="{ active: practiceReportDate === item.date }"
                @click="practiceReportDate = item.date"
              >
                {{ item.label }}
              </button>
            </div>
            <label class="report-date-picker">
              <CalendarDays :size="17" stroke-width="2.4" aria-hidden="true" />
              <span>{{ practiceReportDisplayDate }}</span>
              <input v-model="practiceReportDate" type="date" aria-label="选择练习日报日期">
              <ChevronDown :size="15" stroke-width="2.5" aria-hidden="true" />
            </label>
            <button class="practice-report-copy" type="button" :disabled="!practiceReportDetails.length" @click="copyPracticeReport">
              <Copy :size="16" aria-hidden="true" />
              {{ copiedCheckInKey === 'practice-report' ? '已复制' : '复制当日清单' }}
            </button>
            <button class="practice-report-image" type="button" :disabled="!practiceReportDetails.length || isGeneratingPracticeReportImage" @click="generatePracticeReportImage">
              <FileDown :size="16" aria-hidden="true" />
              {{ isGeneratingPracticeReportImage ? '生成中…' : '生成竖屏图' }}
            </button>
          </div>
        </div>

        <div v-if="practiceReportDetails.length" class="practice-report-detail-list">
          <div class="practice-report-meta">
            <span class="practice-report-meta-date">
              <CalendarDays :size="17" aria-hidden="true" />
              {{ practiceReportDate }}
            </span>
            <span class="practice-report-meta-duration">
              <Clock :size="17" aria-hidden="true" />
              <span>总学习时长</span>
              <strong>{{ formatDurationCompact(practiceReportTotalSeconds) }}</strong>
            </span>
          </div>
          <div v-if="practiceReportTimeSegments.length" class="practice-report-distribution">
            <div class="practice-report-distribution-bar" aria-hidden="true">
              <span
                v-for="segment in practiceReportTimeSegments"
                :key="segment.type"
                :style="{ backgroundColor: segment.color, flexGrow: segment.seconds }"
              />
            </div>
            <ul class="practice-report-distribution-legend" aria-label="学习时长分布">
              <li v-for="segment in practiceReportTimeSegments" :key="segment.type">
                <span class="practice-report-distribution-dot" :style="{ backgroundColor: segment.color }" aria-hidden="true" />
                <span>{{ segment.type }}</span>
                <span class="practice-report-distribution-time">{{ formatDurationCompact(segment.seconds) }}</span>
              </li>
            </ul>
          </div>
          <div ref="practiceReportTileGrid" class="practice-report-type-cards">
            <section
              v-for="group in practiceReportTiles"
              :key="group.type"
              class="practice-report-detail-group"
              :class="{ 'is-expanded': group.details.length > 1, 'has-title': group.hasTitle }"
              :style="{ '--type-color': group.color, '--type-soft': group.softColor }"
            >
              <div class="practice-report-content">
                <div class="practice-report-group-head">
                  <strong class="practice-report-type-badge">{{ group.type }}</strong>
                  <span class="practice-report-group-time"><Clock :size="13" aria-hidden="true" />{{ group.seconds > 0 ? formatDurationCompact(group.seconds) : '未记录用时' }}</span>
                </div>
                <div v-if="group.details.length" class="practice-report-entries">
                  <div v-for="(detail, index) in group.details" :key="`${group.type}-${index}`" class="practice-report-entry">
                    <span v-if="detail.kind" :class="{ 'is-review': detail.kind === '复习' }">{{ detail.kind }}</span>
                    <div class="practice-report-entry-copy">
                      <strong>{{ detail.title || detail.text }}</strong>
                      <small v-if="detail.dueDate">原定完成日期 {{ detail.dueDate }}</small>
                    </div>
                  </div>
                </div>
                <p v-else class="practice-report-time-only">仅记录学习时长</p>
              </div>
            </section>
          </div>
        </div>
        <p v-else class="soft-empty">这一天还没有练习量或学习时长记录。</p>

      </section>
    </div>
  </section>
</template>
