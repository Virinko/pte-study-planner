import type { DailyLogEntry, DayScheduleType, Phase, PhaseSchedule, StudyData, Task, TaskRoundHistoryEntry, TaskRoundStage, TaskScheduleScope } from './types';

const formatLocalDate = (date: Date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};
export const todayIso = () => formatLocalDate(new Date());
export const addDays = (iso: string, days: number) => { const d = new Date(`${iso}T00:00:00`); d.setDate(d.getDate() + days); return formatLocalDate(d); };
export const daysBetweenInclusive = (start: string, end: string) => Math.max(0, Math.floor((new Date(`${end}T00:00:00`).getTime() - new Date(`${start}T00:00:00`).getTime()) / 86400000) + 1);
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
export const isWeekendDate = (iso: string) => {
  const day = new Date(`${iso}T00:00:00`).getDay();
  return day === 0 || day === 6;
};
export const naturalDayType = (iso: string): DayScheduleType => (isWeekendDate(iso) ? 'weekend' : 'weekday');
export const effectiveDayType = (iso: string, overrides?: Record<string, DayScheduleType>): DayScheduleType => {
  const override = overrides?.[iso];
  return override === 'weekday' || override === 'weekend' ? override : naturalDayType(iso);
};
export const weekdayLabel = (iso: string) => {
  const names = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
  return names[new Date(`${iso}T00:00:00`).getDay()] || '';
};
export const taskScheduleScope = (task: Pick<Task, 'scheduleScope'> & Partial<Pick<Task, 'roundModeEnabled'>>): TaskScheduleScope => {
  if (task.roundModeEnabled && task.scheduleScope === 'weekend') return 'all';
  return task.scheduleScope === 'weekday' || task.scheduleScope === 'weekend' || task.scheduleScope === 'split'
    ? task.scheduleScope
    : 'all';
};
export const isTaskManualDailyAmount = (
  task: Pick<Task, 'scheduleScope' | 'manualDailyAmount' | 'manualWeekdayAmount' | 'manualWeekendAmount'>,
) => {
  const scope = taskScheduleScope(task);
  if (scope === 'split') return Boolean(task.manualWeekdayAmount && task.manualWeekendAmount);
  return task.manualDailyAmount !== undefined;
};
export function countScheduledDays(
  start: string,
  end: string,
  scope: TaskScheduleScope = 'all',
  overrides?: Record<string, DayScheduleType>,
) {
  if (end < start) return 0;
  const total = daysBetweenInclusive(start, end);
  if (scope === 'all' || scope === 'split') return total;
  const fullWeeks = Math.floor(total / 7);
  const remainder = total % 7;
  let count = fullWeeks * (scope === 'weekday' ? 5 : 2);
  const startDow = new Date(`${start}T00:00:00`).getDay();
  for (let i = 0; i < remainder; i += 1) {
    const dow = (startDow + i) % 7;
    const weekend = dow === 0 || dow === 6;
    if ((scope === 'weekend' && weekend) || (scope === 'weekday' && !weekend)) count += 1;
  }
  if (overrides) {
    for (const [date, override] of Object.entries(overrides)) {
      if (date < start || date > end) continue;
      if (override !== 'weekday' && override !== 'weekend') continue;
      const natural = naturalDayType(date);
      if (natural === override) continue;
      count += scope === override ? 1 : -1;
    }
  }
  return Math.max(0, count);
}

export function defaultData(): StudyData {
  const today = todayIso();
  const deadline = addDays(today, 60);
  return {
    version: 7,
    updatedAt: '',
    settings: { startDate: today, deadline },
    phases: [{ id: crypto.randomUUID(), name: '备考总计划', order: 1, startDate: today, endDate: deadline }],
    tasks: [],
    dailyLogs: {},
    dailyTargets: {},
    dailyNotes: {},
    answerEntries: [],
    recallTemplates: { WE: '', SST: '' },
    recallEntryTemplates: {},
    reviewPlans: {},
    reviewLogs: {},
    skippedReviewRegistrations: {},
    timeLogs: {},
    studyTimeEntries: [],
  };
}

export const taskRepeatCount = (task: Task) => Math.max(1, Math.floor(Number(task.repeatCount || 1)));
export const taskProgressCompleted = (task: Task) => task.roundModeEnabled
  ? task.roundCleared ? Math.max(0, Number(task.target || 0)) : Math.max(0, Number(task.roundCompleted || 0))
  : Math.max(0, Number(task.completed || 0));
export const taskCoverageTarget = (task: Task) => Math.max(0, Number(task.target || 0));
export const taskCoverageCompleted = (task: Task) => Math.min(taskProgressCompleted(task), taskCoverageTarget(task));
export const taskCoverageRemaining = (task: Task) => Math.max(0, taskCoverageTarget(task) - taskCoverageCompleted(task));
export const taskTotalTarget = (task: Task) => task.roundModeEnabled
  ? task.roundCleared ? Math.max(0, Number(task.target || 0)) : Math.max(0, Number(task.roundTarget || 0))
  : task.passTargets?.reduce((sum, size) => sum + size, 0) ?? Math.max(0, Number(task.target || 0) * taskRepeatCount(task));
export const taskRemaining = (task: Task) => Math.max(0, taskTotalTarget(task) - taskProgressCompleted(task));
export const isCurrentTaskProgressLog = (task: Task, log: DailyLogEntry) => log.taskId === task.id
  && (log.progressCycle || 0) === (task.progressCycle || 0)
  && (!task.roundModeEnabled || (log.roundCycle === task.roundCycle && log.roundStage === task.roundStage && log.roundPass === task.roundPass));
// Legacy tasks used one bank size for every pass. Keep their exact-boundary
// behavior until a new completion explicitly requests confirmation.
export function passProgress(task: Pick<Task, 'passTargets' | 'completed' | 'awaitingNextPass' | 'target' | 'repeatCount'>) {
  const sizes = task.passTargets;
  const completed = Math.max(0, task.completed);
  if (!sizes?.length) {
    const size = Math.max(0, task.target);
    const index = size ? Math.min(Math.floor(completed / size), (task.repeatCount || 1) - 1) : 0;
    return { index, size, done: Math.min(size, completed - index * size), pending: false };
  }
  let remaining = completed;
  for (let index = 0; index < sizes.length; index++) {
    const size = sizes[index];
    const pending = Boolean(task.awaitingNextPass && size && remaining === size && index < sizes.length - 1);
    if (remaining < size || !size || pending || index === sizes.length - 1) {
      return { index, size, done: Math.min(size, remaining), pending };
    }
    remaining -= size;
  }
  throw new Error('Invalid pass targets');
}

export function withPassProgress(task: Task, completed: number): Task {
  const next = { ...task, completed, awaitingNextPass: true };
  const pass = passProgress(next);
  return { ...next, target: pass.size, awaitingNextPass: pass.pending };
}

export function resizePasses(task: Task, size: number): Task {
  const pass = passProgress(task);
  const start = pass.index + Number(pass.pending);
  if (!Number.isSafeInteger(size) || size <= 0 || (!pass.pending && size < pass.done)) {
    throw new RangeError('Invalid bank size');
  }
  const passTargets = Array.from({ length: task.repeatCount }, (_, i) =>
    i < start ? task.passTargets?.[i] ?? task.target : size);
  return { ...task, passTargets, target: size, awaitingNextPass: !pass.pending && pass.done === size && start < task.repeatCount - 1 };
}

export const taskCurrentRound = (task: Task) => task.roundModeEnabled ? task.roundStage : passProgress(task).index + 1;
export const taskRoundCompleted = (task: Task) => task.roundModeEnabled ? taskProgressCompleted(task) : passProgress(task).done;

const taskWork = (t: Task) => t.planStatus === 'shelved' ? 0 : taskRemaining(t);

export function buildSchedule(data: StudyData): PhaseSchedule[] {
  const phases = [...data.phases].sort((a, b) => a.order - b.order);
  const planStart = data.settings.startDate;
  const planEnd = data.settings.deadline;
  const totalDays = Math.max(1, daysBetweenInclusive(planStart, planEnd));
  const weights = phases.map((p) => Math.max(1, data.tasks.filter((t) => t.phaseId === p.id).reduce((s, t) => s + taskWork(t), 0)));
  const totalWeight = weights.reduce((a, b) => a + b, 0) || phases.length || 1;
  let cursor = planStart;
  let used = 0;
  return phases.map((p, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === phases.length - 1;
    if (p.startDate && p.endDate) {
      const startDate = isFirst ? planStart : p.startDate;
      const requestedEnd = isLast ? planEnd : p.endDate;
      const endDate = requestedEnd < startDate ? startDate : requestedEnd;
      const days = daysBetweenInclusive(startDate, endDate);
      cursor = addDays(endDate, 1);
      used += days;
      return { ...p, startDate, endDate, days, totalWork: weights[idx] };
    }
    const remainingPhases = phases.length - idx;
    const remainingDays = Math.max(remainingPhases, totalDays - used);
    const days = idx === phases.length - 1 ? remainingDays : Math.max(1, Math.round((weights[idx] / totalWeight) * totalDays));
    const adjustedDays = Math.max(1, Math.min(days, remainingDays - (remainingPhases - 1)));
    const startDate = cursor;
    const endDate = addDays(startDate, adjustedDays - 1);
    cursor = addDays(endDate, 1); used += adjustedDays;
    return { ...p, startDate, endDate, days: adjustedDays, totalWork: weights[idx] };
  });
}

export function currentPhase(schedule: PhaseSchedule[], date = todayIso()) { return schedule.find((p) => date >= p.startDate && date <= p.endDate) || schedule.find((p) => date < p.startDate) || schedule[schedule.length - 1]; }
export function taskRoundStageEndDate(task: Task, phase: PhaseSchedule, date = todayIso()) {
  const startDate = task.startDate || phase.startDate;
  const endDate = task.endDate || phase.endDate;
  const effectiveStart = date < startDate ? startDate : date;
  const effectiveEnd = endDate < effectiveStart ? effectiveStart : endDate;
  const remainingDays = Math.max(1, daysBetweenInclusive(effectiveStart, effectiveEnd));
  // The first four rounds use 80% of the available window: 30% / 20% / 15% / 15%.
  // These shares are expressed relative to the time left when each round begins.
  const stageShare = task.roundStage === 1
    ? 3 / 10
    : task.roundStage === 2
      ? 2 / 7
      : task.roundStage === 3
        ? 3 / 10
        : task.roundPass > 1 ? 1 : 3 / 7;
  const futureStageMinimumDays = task.roundStage === 1 ? 4 : task.roundStage === 2 ? 3 : task.roundStage === 3 ? 2 : task.roundPass === 1 ? 1 : 0;
  const stageDayBudget = Math.max(1, Math.min(
    Math.max(1, remainingDays - futureStageMinimumDays),
    Math.round(remainingDays * stageShare),
  ));
  return addDays(effectiveStart, stageDayBudget - 1);
}

export function taskRoundPlanEndDate(task: Task, phase: PhaseSchedule, date = todayIso()) {
  if (task.roundStage === 4 && task.roundPass > 1) return taskRoundStageEndDate(task, phase, date);
  const stages: TaskRoundStage[] = [];
  for (let stage = 1; stage <= Math.min(task.roundStage, 3); stage += 1) stages.push(stage as TaskRoundStage);
  if (task.roundStage === 4) stages.push(4);
  let stageStart = date;
  let stageEnd = date;
  const taskEnd = task.endDate || phase.endDate;
  for (const roundStage of stages) {
    stageEnd = taskRoundStageEndDate({ ...task, roundStage, ...(roundStage === 4 ? { roundPass: 1 } : {}) }, phase, stageStart);
    if (stageEnd >= taskEnd) return stageEnd;
    stageStart = addDays(stageEnd, 1);
  }
  return stageEnd;
}

export function taskRoundDeadlines(task: Task, phase: PhaseSchedule) {
  let stageStart = task.startDate || phase.startDate;
  const taskEnd = task.endDate || phase.endDate;
  const deadlines: { label: string; date: string; current: boolean }[] = [];
  const inBuffer = task.roundStage === 4 && task.roundPass > 1;
  for (const roundStage of [1, 2, 3, 4] as const) {
    const current = roundStage === task.roundStage && !inBuffer;
    const date = current && task.roundStageEndDate
      ? task.roundStageEndDate
      : stageStart >= taskEnd ? taskEnd : taskRoundStageEndDate({ ...task, roundStage, roundPass: 1 }, phase, stageStart);
    deadlines.push({ label: `第 ${roundStage} 轮截止`, date, current });
    stageStart = addDays(date, 1);
  }
  deadlines.push({
    label: '错题缓冲截止',
    date: inBuffer && task.roundStageEndDate ? task.roundStageEndDate : taskEnd,
    current: inBuffer,
  });
  return deadlines;
}

export function createFollowUpTask(source: Task, fallbackPhaseId: string, id: string = crypto.randomUUID()): Task {
  return {
    id,
    phaseId: source.phaseId || fallbackPhaseId,
    planStatus: 'active',
    shelvedAt: undefined,
    name: source.name,
    platform: source.platform,
    frequencyType: '全题库',
    trackingMode: source.trackingMode,
    reviewEnabled: source.reviewEnabled,
    startDate: undefined,
    endDate: undefined,
    subItems: [],
    target: 0,
    repeatCount: 1,
    completed: 0,
    progressCycle: 0,
    completionArchived: true,
    roundModeEnabled: false,
    roundCycle: 1,
    roundStage: 1,
    roundPass: 1,
    roundTarget: 0,
    roundCompleted: 0,
    roundPracticeTotal: 0,
    roundCleared: false,
    roundHistory: [],
  };
}

export interface CompleteRoundTaskOptions {
  remainingMarked?: number;
  endTask?: boolean;
  createFollowUp?: boolean;
  completedAt?: string;
  historyId?: string;
  followUpTaskId?: string;
}

export function completeRoundTask(
  data: StudyData,
  taskId: string,
  options: CompleteRoundTaskOptions = {},
): { data: StudyData; createdTaskId?: string } | null {
  const index = data.tasks.findIndex((item) => item.id === taskId);
  if (index < 0) return null;
  const task = data.tasks[index];
  if (!task.roundModeEnabled || task.roundCleared || task.roundCompleted < task.roundTarget) return null;

  const completedAt = options.completedAt || new Date().toISOString();
  const today = formatLocalDate(new Date(completedAt));
  const cleared = Boolean(options.endTask) || (task.roundStage !== 3 && options.remainingMarked === 0);
  const remainingMarked = cleared ? 0 : options.remainingMarked;

  const historyEntry: TaskRoundHistoryEntry = {
    id: options.historyId || crypto.randomUUID(),
    cycle: task.roundCycle,
    stage: task.roundStage,
    pass: task.roundPass,
    target: task.roundTarget,
    completed: task.roundCompleted,
    remainingMarked,
    completedAt,
  };

  let patch: Partial<Task>;
  if (cleared) {
    patch = { roundCleared: true, roundTarget: 0, roundCompleted: 0, roundStageEndDate: undefined, completionArchived: true };
  } else if (task.roundStage === 1) {
    patch = { roundStage: 2, roundPass: 1, roundTarget: remainingMarked || 0, roundCompleted: 0 };
  } else if (task.roundStage === 2) {
    patch = { roundStage: 3, roundPass: 1, roundTarget: remainingMarked || 0, roundCompleted: 0 };
  } else if (task.roundStage === 3) {
    patch = { roundStage: 4, roundPass: 1, roundTarget: task.roundTarget, roundCompleted: 0 };
  } else {
    patch = { roundStage: 4, roundPass: task.roundPass + 1, roundTarget: remainingMarked || 0, roundCompleted: 0 };
  }

  let nextTask: Task = {
    ...task,
    ...patch,
    roundHistory: [...task.roundHistory, historyEntry],
  };

  if (!cleared) {
    const schedule = buildSchedule(data);
    const targetPhase = schedule.find((item) => item.id === nextTask.phaseId) || schedule[0];
    const plannedNextStageStartDate = task.roundStageEndDate ? addDays(task.roundStageEndDate, 1) : today;
    const nextStageStartDate = plannedNextStageStartDate < today ? today : plannedNextStageStartDate;
    if (targetPhase) {
      nextTask = { ...nextTask, roundStageEndDate: taskRoundStageEndDate(nextTask, targetPhase, nextStageStartDate) };
    }
  }

  const tasks = data.tasks.map((item) => item.id === task.id ? nextTask : item);
  let createdTaskId: string | undefined;
  if (cleared && options.createFollowUp) {
    const followUp = createFollowUpTask(task, data.phases[0]?.id || '', options.followUpTaskId);
    tasks.splice(index + 1, 0, followUp);
    createdTaskId = followUp.id;
  }

  return { data: { ...data, tasks }, createdTaskId };
}

export function restartTaskProgress(data: StudyData, restartedAt = new Date().toISOString(), taskId?: string): StudyData {
  const previousTasks = taskId === undefined ? data.tasks : data.tasks.filter((task) => task.id === taskId);
  if (!previousTasks.length) return data;
  const date = formatLocalDate(new Date(restartedAt));
  const schedule = buildSchedule(data);
  const tasks = data.tasks.map((task): Task => {
    if (taskId !== undefined && task.id !== taskId) return task;
    const nextTask: Task = {
      ...task,
      progressCycle: (task.progressCycle || 0) + 1,
      completed: 0,
      passTargets: undefined,
      awaitingNextPass: undefined,
      completionArchived: true,
      subItems: task.subItems.map((item) => ({ ...item, status: 'not_started', completedDate: '', round: 0 })),
      roundCycle: task.roundModeEnabled ? 1 : task.roundCycle,
      roundStage: 1,
      roundPass: 1,
      roundTarget: task.roundModeEnabled ? task.target : 0,
      roundCompleted: 0,
      roundCleared: false,
      roundStageEndDate: undefined,
    };
    const phase = schedule.find((item) => item.id === task.phaseId);
    if (task.roundModeEnabled && phase) nextTask.roundStageEndDate = taskRoundStageEndDate(nextTask, phase, date);
    return nextTask;
  });
  const dailyTargets = { ...data.dailyTargets };
  const previousTargets = { ...data.dailyTargets[date] };
  if (taskId === undefined) {
    delete dailyTargets[date];
  } else {
    const task = tasks.find((item) => item.id === taskId)!;
    const phase = currentPhase(schedule, date);
    if (phase && task.phaseId === phase.id && task.planStatus === 'active' && date >= (task.startDate || phase.startDate)) {
      const target = taskTargetForDate(task, phase, date, 0, data.settings.dayTypeOverrides);
      dailyTargets[date] = { ...previousTargets, [taskId]: target };
    } else if (taskId in previousTargets) {
      dailyTargets[date] = { ...previousTargets };
      delete dailyTargets[date][taskId];
    }
  }
  return {
    ...data,
    tasks,
    dailyTargets,
    progressRestarts: [...(data.progressRestarts || []), {
      id: crypto.randomUUID(),
      restartedAt,
      taskId,
      tasks: JSON.parse(JSON.stringify(previousTasks)) as Task[],
      dailyTargets: taskId === undefined ? previousTargets : taskId in previousTargets ? { [taskId]: previousTargets[taskId] } : {},
      restartDate: date,
      planStartDate: data.settings.startDate,
      planEndDate: data.settings.deadline,
    }],
  };
}

export function repairRestartedRoundCycles(data: StudyData): StudyData {
  const restart = data.progressRestarts?.slice().reverse().find((entry) => entry.taskId === undefined);
  if (!restart) return data;
  const previousTasks = new Map(restart.tasks.map((task) => [task.id, task]));
  const repairedCycles = new Map<string, { oldCycle: number; progressCycle: number }>();
  const tasks = data.tasks.map((task) => {
    const previous = previousTasks.get(task.id);
    if (!previous || !task.roundModeEnabled
      || task.roundCycle !== previous.roundCycle + 1
      || (task.progressCycle || 0) !== (previous.progressCycle || 0) + 1
      || task.roundHistory.length < previous.roundHistory.length
      || previous.roundHistory.some((entry, index) => task.roundHistory[index]?.id !== entry.id)
      || task.roundHistory.slice(previous.roundHistory.length).some((entry) => entry.cycle !== task.roundCycle)) return task;
    repairedCycles.set(task.id, { oldCycle: task.roundCycle, progressCycle: task.progressCycle || 0 });
    return {
      ...task,
      roundCycle: 1,
      roundHistory: task.roundHistory.map((entry, index) => index < previous.roundHistory.length ? entry : { ...entry, cycle: 1 }),
    };
  });
  if (!repairedCycles.size) return data;
  const dailyLogs = Object.fromEntries(Object.entries(data.dailyLogs).map(([date, logs]) => [date, logs.map((log) => {
    const repair = repairedCycles.get(log.taskId);
    return repair && log.progressCycle === repair.progressCycle && log.roundCycle === repair.oldCycle
      ? { ...log, roundCycle: 1 }
      : log;
  })]));
  return { ...data, tasks, dailyLogs };
}

function taskAutoScheduledAmount(
  task: Task,
  phase?: PhaseSchedule,
  date = todayIso(),
  overrides?: Record<string, DayScheduleType>,
) {
  if (!phase || task.planStatus === 'shelved') return 0;
  const remaining = taskRemaining(task);
  if (!remaining) return 0;
  const scope = taskScheduleScope(task);
  const startDate = task.startDate || phase.startDate;
  const endDate = task.endDate || phase.endDate;
  const effectiveStart = date < startDate ? startDate : date;
  const effectiveEnd = endDate < effectiveStart ? effectiveStart : endDate;
  const remainingDays = Math.max(1, countScheduledDays(effectiveStart, effectiveEnd, scope, overrides));
  if (!task.roundModeEnabled) return Math.ceil(remaining / remainingDays);
  if (task.roundStage === 4 && task.roundPass > 1) {
    const halfRemaining = Math.ceil(remaining / 2);
    return date > endDate ? halfRemaining : Math.max(halfRemaining, Math.ceil(remaining / remainingDays));
  }
  const plannedStageEnd = task.roundStageEndDate || taskRoundStageEndDate(task, phase, date);
  const stageEnd = plannedStageEnd < effectiveStart
    ? effectiveStart
    : plannedStageEnd > effectiveEnd ? effectiveEnd : plannedStageEnd;
  return Math.ceil(remaining / Math.max(1, countScheduledDays(effectiveStart, stageEnd, scope, overrides)));
}

export function taskPlannedAmounts(
  task: Task,
  phase?: PhaseSchedule,
  date = todayIso(),
  overrides?: Record<string, DayScheduleType>,
): { weekday: number; weekend: number } {
  if (!phase || task.planStatus === 'shelved') return { weekday: 0, weekend: 0 };
  const scope = taskScheduleScope(task);
  if (scope === 'split') {
    const weekday = Math.max(0, Number(task.manualWeekdayAmount || 0));
    const weekend = Math.max(0, Number(task.manualWeekendAmount || 0));
    return { weekday, weekend };
  }
  if (task.manualDailyAmount !== undefined) {
    const amount = Math.max(0, Number(task.manualDailyAmount || 0));
    if (scope === 'weekday') return { weekday: amount, weekend: 0 };
    if (scope === 'weekend') return { weekday: 0, weekend: amount };
    return { weekday: amount, weekend: amount };
  }
  const autoAmount = taskAutoScheduledAmount(task, phase, date, overrides);
  if (scope === 'weekday') return { weekday: autoAmount, weekend: 0 };
  if (scope === 'weekend') return { weekday: 0, weekend: autoAmount };
  return { weekday: autoAmount, weekend: autoAmount };
}

export function taskSuggestion(
  task: Task,
  phase?: PhaseSchedule,
  date = todayIso(),
  overrides?: Record<string, DayScheduleType>,
) {
  const scope = taskScheduleScope(task);
  const amount = taskAutoScheduledAmount(task, phase, date, overrides);
  if (!amount) return 0;
  if (scope === 'all' || scope === 'split') return amount;
  const dayType = effectiveDayType(date, overrides);
  return scope === dayType ? amount : 0;
}

export function manualTaskDailyTarget(task: Task, dailyAmount: number, completedToday: number) {
  return Math.min(dailyAmount, taskRemaining(task) + completedToday);
}

export function taskTargetForDate(
  task: Task,
  phase?: PhaseSchedule,
  date = todayIso(),
  completedToday = 0,
  overrides?: Record<string, DayScheduleType>,
) {
  const amounts = taskPlannedAmounts(task, phase, date, overrides);
  const dayType = effectiveDayType(date, overrides);
  const planned = dayType === 'weekend' ? amounts.weekend : amounts.weekday;
  if (planned <= 0) return 0;
  return isTaskManualDailyAmount(task)
    ? manualTaskDailyTarget(task, planned, completedToday)
    : planned;
}

export interface TaskScheduleForecast {
  remaining: number;
  finishDate: string;
  studyDays: number;
  weekdayStudyDays: number;
  weekendStudyDays: number;
  weeklyTotal: number;
  finishDayAmount: number;
  daysLate: number;
  daysEarly: number;
}

export function taskScheduleForecast(
  task: Task,
  phase: PhaseSchedule,
  amounts: { weekday: number; weekend: number },
  today: string,
  completedToday: number,
  overrides?: Record<string, DayScheduleType>,
): TaskScheduleForecast | undefined {
  const remaining = taskRemaining(task);
  const weekday = Math.max(0, Math.floor(Number(amounts.weekday || 0)));
  const weekend = Math.max(0, Math.floor(Number(amounts.weekend || 0)));
  const weeklyTotal = weekday * 5 + weekend * 2;
  if (remaining <= 0 || weeklyTotal <= 0) return;

  const plannedStart = task.startDate || phase.startDate;
  const startDate = plannedStart > today ? plannedStart : today;
  const latestOverride = overrides
    ? Object.keys(overrides).filter((date) => date >= startDate).sort().at(-1) || ''
    : '';
  const stepUntil = latestOverride > today ? latestOverride : today;

  let left = remaining;
  let cursor = startDate;
  let weekdayStudyDays = 0;
  let weekendStudyDays = 0;
  let finishDate = startDate;
  let finishDayAmount = 0;

  const consumeDay = (iso: string) => {
    const dayType = effectiveDayType(iso, overrides);
    const planned = dayType === 'weekend' ? weekend : weekday;
    const capacity = iso === today ? Math.max(0, planned - completedToday) : planned;
    if (capacity > 0) {
      const taken = Math.min(left, capacity);
      left -= taken;
      finishDate = iso;
      finishDayAmount = taken;
      if (dayType === 'weekend') weekendStudyDays += 1;
      else weekdayStudyDays += 1;
    }
  };

  while (left > 0 && cursor <= stepUntil) {
    consumeDay(cursor);
    if (left > 0) cursor = addDays(cursor, 1);
  }

  if (left > weeklyTotal) {
    const fullWeeks = Math.floor((left - 1) / weeklyTotal);
    left -= fullWeeks * weeklyTotal;
    if (weekday > 0) weekdayStudyDays += fullWeeks * 5;
    if (weekend > 0) weekendStudyDays += fullWeeks * 2;
    cursor = addDays(cursor, fullWeeks * 7);
  }

  let guard = 0;
  while (left > 0 && guard < 14) {
    consumeDay(cursor);
    if (left > 0) cursor = addDays(cursor, 1);
    guard += 1;
  }

  const taskDeadline = task.endDate || phase.endDate;
  const deadline = task.roundModeEnabled
    ? taskRoundDeadlines(task, phase).find((entry) => entry.current)?.date || taskDeadline
    : taskDeadline;
  const deltaDays = Math.round((Date.parse(finishDate) - Date.parse(deadline)) / 86400000);

  return {
    remaining,
    finishDate,
    studyDays: weekdayStudyDays + weekendStudyDays,
    weekdayStudyDays,
    weekendStudyDays,
    weeklyTotal,
    finishDayAmount,
    daysLate: Math.max(0, deltaDays),
    daysEarly: Math.max(0, -deltaDays),
  };
}

export function taskCompletionForecast(task: Task, phase: PhaseSchedule, dailyAmount: number, today: string, completedToday: number) {
  const result = taskScheduleForecast(task, phase, { weekday: dailyAmount, weekend: dailyAmount }, today, completedToday);
  if (!result) return;
  return {
    remaining: result.remaining,
    finishDate: result.finishDate,
    studyDays: result.studyDays,
    finishDayAmount: result.finishDayAmount,
    daysLate: result.daysLate,
  };
}

export const pct = (done: number, target: number) => target <= 0 ? 0 : clamp(Math.round((done / target) * 100), 0, 100);
