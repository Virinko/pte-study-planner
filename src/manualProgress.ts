import { isCurrentTaskProgressLog, passProgress, taskProgressCompleted, taskRemaining, taskTotalTarget, withPassProgress } from './planner.ts';
import { normalizeTask, taskFrequencyTypes } from './normalize.ts';
import type { StudyData, Task } from './types';

export function taskWithProgressDelta(task: Task, delta: number): Task {
  if (!task.roundModeEnabled) {
    const completed = Math.max(0, Math.min(taskTotalTarget(task), task.completed + delta));
    return task.passTargets && delta ? withPassProgress(task, completed) : { ...task, completed };
  }
  const nextRoundCompleted = Math.max(0, Math.min(task.roundTarget, task.roundCompleted + delta));
  const actualDelta = nextRoundCompleted - task.roundCompleted;
  return {
    ...task,
    roundCompleted: nextRoundCompleted,
    roundPracticeTotal: Math.max(0, task.roundPracticeTotal + actualDelta),
  };
}

export function roundLogMetadata(task: Task) {
  return {
    taskName: task.name,
    progressCycle: task.progressCycle || 0,
    ...(task.roundModeEnabled ? { roundCycle: task.roundCycle, roundStage: task.roundStage, roundPass: task.roundPass } : {}),
  };
}

// Counts can change on another device. A restart, a new bank or a new round
// changes the meaning of a click and must not be silently merged.
function taskScope(task: Task) {
  return JSON.stringify([
    task.progressCycle || 0, task.name, task.platform, taskFrequencyTypes(task), task.target,
    task.passTargets, task.passTargets ? passProgress(task).index : null,
    task.roundModeEnabled, task.roundCycle, task.roundStage, task.roundPass, task.roundTarget,
  ]);
}

export function manualStep(task: Task, date: string, delta: number) {
  return { taskId: task.id, date, delta, scope: taskScope(task) };
}

export type ManualStep = ReturnType<typeof manualStep>;

export function validManualSteps(steps: unknown): steps is ManualStep[] {
  return Array.isArray(steps) && steps.length > 0 && steps.length <= 512
    && steps.every(step => step && typeof step.taskId === 'string' && step.taskId.length > 0
      && typeof step.scope === 'string' && Number.isSafeInteger(step.delta) && step.delta !== 0
      && typeof step.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(step.date)
      && step.date === steps[0].date && Number.isFinite(Date.parse(step.date))
      && new Date(step.date).toISOString().slice(0, 10) === step.date);
}

// Work on copies so a rejected step never leaves a partially applied batch.
export function applyManualSteps(progress: Pick<StudyData, 'tasks' | 'dailyLogs'>, steps: ManualStep[]) {
  const tasks = [...progress.tasks];
  const dailyLogs = { ...progress.dailyLogs };
  const date = steps[0].date;
  const logs = dailyLogs[date] = [...(dailyLogs[date] || [])];
  for (const { taskId, delta, scope } of steps) {
    const index = tasks.findIndex(task => task.id === taskId);
    if (index < 0) return null;
    const original = tasks[index];
    const task = normalizeTask(original, original.phaseId);
    if (task.trackingMode !== 'count_only' || task.planStatus === 'shelved' || task.roundCleared
      || task.awaitingNextPass || taskScope(task) !== scope) return null;
    if (delta > 0) {
      const available = task.passTargets ? task.target - passProgress(task).done : taskRemaining(task);
      if (delta > available) return null;
    } else {
      const today = logs.filter(log => isCurrentTaskProgressLog(task, log))
        .reduce((sum, log) => sum + (log.count ?? log.amount ?? 0), 0);
      if (-delta > Math.min(today, taskProgressCompleted(task))) return null;
    }
    const next = taskWithProgressDelta(task, delta);
    tasks[index] = task.roundModeEnabled
      ? { ...original, roundCompleted: next.roundCompleted, roundPracticeTotal: next.roundPracticeTotal }
      : { ...original, completed: next.completed, target: next.target, passTargets: next.passTargets, awaitingNextPass: next.awaitingNextPass };
    logs.push({ taskId, count: delta, ...roundLogMetadata(task) });
  }
  return { tasks, dailyLogs };
}
