import type { DailyLogEntry, Phase, PhaseSchedule, StudyData, Task, TaskRoundStage } from './types';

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
      const target = task.manualDailyAmount === undefined
        ? taskSuggestion(task, phase, date)
        : manualTaskDailyTarget(task, task.manualDailyAmount, 0);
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

export function taskSuggestion(task: Task, phase?: PhaseSchedule, date = todayIso()) {
  if (!phase || task.planStatus === 'shelved') return 0;
  const remaining = taskRemaining(task);
  if (!remaining) return 0;
  const startDate = task.startDate || phase.startDate;
  const endDate = task.endDate || phase.endDate;
  const effectiveStart = date < startDate ? startDate : date;
  const effectiveEnd = endDate < effectiveStart ? effectiveStart : endDate;
  const remainingDays = Math.max(1, daysBetweenInclusive(effectiveStart, effectiveEnd));
  if (!task.roundModeEnabled) return Math.ceil(remaining / remainingDays);
  if (task.roundStage === 4 && task.roundPass > 1) {
    const halfRemaining = Math.ceil(remaining / 2);
    return date > endDate ? halfRemaining : Math.max(halfRemaining, Math.ceil(remaining / remainingDays));
  }
  const plannedStageEnd = task.roundStageEndDate || taskRoundStageEndDate(task, phase, date);
  const stageEnd = plannedStageEnd < effectiveStart
    ? effectiveStart
    : plannedStageEnd > effectiveEnd ? effectiveEnd : plannedStageEnd;
  return Math.ceil(remaining / Math.max(1, daysBetweenInclusive(effectiveStart, stageEnd)));
}

export function manualTaskDailyTarget(task: Task, dailyAmount: number, completedToday: number) {
  return Math.min(dailyAmount, taskRemaining(task) + completedToday);
}

export function taskCompletionForecast(task: Task, phase: PhaseSchedule, dailyAmount: number, today: string, completedToday: number) {
  const remaining = taskRemaining(task);
  if (remaining <= 0 || dailyAmount <= 0) return;

  const plannedStart = task.startDate || phase.startDate;
  const startDate = plannedStart > today ? plannedStart : today;
  const firstDayCapacity = startDate === today ? Math.max(0, dailyAmount - completedToday) : dailyAmount;
  const laterWork = Math.max(0, remaining - firstDayCapacity);
  const laterDays = Math.ceil(laterWork / dailyAmount);
  const finishDate = addDays(startDate, laterDays);
  const taskDeadline = task.endDate || phase.endDate;
  const deadline = task.roundModeEnabled
    ? taskRoundDeadlines(task, phase).find((entry) => entry.current)?.date || taskDeadline
    : taskDeadline;
  const daysLate = Math.max(0, Math.round((Date.parse(finishDate) - Date.parse(deadline)) / 86400000));

  return {
    remaining,
    finishDate,
    studyDays: laterDays + Number(firstDayCapacity > 0),
    finishDayAmount: laterDays > 0 ? laterWork - (laterDays - 1) * dailyAmount : remaining,
    daysLate,
  };
}

export const pct = (done: number, target: number) => target <= 0 ? 0 : clamp(Math.round((done / target) * 100), 0, 100);
