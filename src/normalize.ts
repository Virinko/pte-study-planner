import { passProgress, repairRestartedRoundCycles, daysBetweenInclusive, defaultData, taskRoundPlanEndDate, taskRoundStageEndDate, todayIso } from './planner.ts';
import type { ActiveFrequencyType, AnswerEntry, DailyNoteEntry, DayScheduleType, Familiarity, FrequencyType, LegacyFrequencyType, MockExam, Phase, PhaseSchedule, PomodoroEstimateRule, PracticePlatform, ReviewLogEntry, ReviewPlan, StudyData, StudyTimeEntry, StudyTimeSource, StudyTimeType, SubItem, SubItemStatus, Task, TaskPlanStatus, TaskRoundHistoryEntry, TaskRoundStage, TaskScheduleScope, TimeLogEntry, TimeLogType, TrackingMode } from './types';

export const practicePlatforms: PracticePlatform[] = ['多墨', '猩际', '萤火虫', '影子三千'];
export const frequencyTypes: ActiveFrequencyType[] = ['全题库', '超高频', '高频', '中频', '低频', '月预测', 'C哥预测'];
const legacyFrequencyTypes: LegacyFrequencyType[] = ['非超高频', '句乐部', '错题复习'];
const allFrequencyTypes: FrequencyType[] = [...frequencyTypes, ...legacyFrequencyTypes];
export const speakingExamTypes = new Set(['RA', 'RS', 'DI', 'RL', 'ASQ', 'SGD', 'RTS']);
const taskScoreRows = [
  { name: 'SGD', skill: '听力', percent: 20 },
  { name: 'RS', skill: '听力', percent: 17 },
  { name: 'RL', skill: '听力', percent: 13 },
  { name: 'WFD', skill: '听力', percent: 13 },
  { name: 'SST', skill: '听力', percent: 10 },
  { name: 'FIB-L', skill: '听力', percent: 8 },
  { name: 'HIW', skill: '听力', percent: 8 },
  { name: 'ASQ', skill: '听力', percent: 4 },
  { name: 'DI', skill: '口语', percent: 31 },
  { name: 'SGD', skill: '口语', percent: 19 },
  { name: 'RS', skill: '口语', percent: 16 },
  { name: 'RL', skill: '口语', percent: 13 },
  { name: 'RTS', skill: '口语', percent: 13 },
  { name: 'RA', skill: '口语', percent: 9 },
  { name: 'FIB-RW', skill: '阅读', percent: 25 },
  { name: 'SWT', skill: '阅读', percent: 23 },
  { name: 'FIB-R', skill: '阅读', percent: 20 },
  { name: 'HIW', skill: '阅读', percent: 13 },
  { name: 'RP', skill: '阅读', percent: 9 },
  { name: 'WE', skill: '写作', percent: 31 },
  { name: 'SWT', skill: '写作', percent: 28 },
  { name: 'WFD', skill: '写作', percent: 23 },
  { name: 'SST', skill: '写作', percent: 18 },
] as const;
export const taskPriorityOptions = Object.values(taskScoreRows.reduce<Record<string, { name: string; score: number; sources: { skill: string; percent: number }[] }>>((map, row) => {
  const item = map[row.name] || { name: row.name, score: 0, sources: [] };
  item.score += row.percent;
  item.sources.push({ skill: row.skill, percent: row.percent });
  map[row.name] = item;
  return map;
}, {})).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
export const examTypeOptions = taskPriorityOptions.map((item) => item.name);
export const noteExamTypeOptions = ['综合', ...examTypeOptions];
export const familiarityOptions: Familiarity[] = ['生', '半熟', '熟', '可默写'];
export const timerTypeLabels: Record<TimeLogType, string> = { task: '任务计时', review: '复习计时', mock: '模考计时' };
export const DEFAULT_POMODORO_MINUTES = 25;
export const MIN_POMODORO_MINUTES = 5;
export const MAX_POMODORO_MINUTES = 120;
export const MAX_POMODORO_ESTIMATE_VALUE = 200;
export const POMODORO_PRESET_MINUTES = [15, 20, 25, 30, 45] as const;

export function pomodoroExamTypeKey(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '';
  const initials = taskInitials(trimmed).trim().toUpperCase();
  return initials || trimmed.toUpperCase();
}

export function pomodoroMinutesForExamType(
  settings: Pick<StudyData['settings'], 'pomodoroDurations'> | undefined,
  examTypeOrTaskName: string,
): number {
  const key = pomodoroExamTypeKey(examTypeOrTaskName);
  const stored = key ? settings?.pomodoroDurations?.[key] : undefined;
  if (typeof stored === 'number' && Number.isInteger(stored) && stored >= MIN_POMODORO_MINUTES && stored <= MAX_POMODORO_MINUTES) {
    return stored;
  }
  return DEFAULT_POMODORO_MINUTES;
}

export function pomodoroBreakSecondsForDuration(focusSeconds: number): number {
  if (focusSeconds === 5) return 5;
  return focusSeconds < 30 * 60 ? 5 * 60 : 10 * 60;
}

export function pomodoroEstimateRuleForExamType(
  settings: Pick<StudyData['settings'], 'pomodoroDurations' | 'pomodoroEstimates'> | undefined,
  examTypeOrTaskName: string,
): { rule: PomodoroEstimateRule; hasCustomDuration: boolean; hasCustomRule: boolean } {
  const key = pomodoroExamTypeKey(examTypeOrTaskName);
  const stored = key ? settings?.pomodoroEstimates?.[key] : undefined;
  const hasCustomDuration = Boolean(key && settings?.pomodoroDurations && Object.prototype.hasOwnProperty.call(settings.pomodoroDurations, key));
  if (
    stored
    && (stored.mode === 'rounds' || stored.mode === 'per_items')
    && Number.isInteger(stored.value)
    && stored.value >= 1
    && stored.value <= MAX_POMODORO_ESTIMATE_VALUE
  ) {
    return { rule: { mode: stored.mode, value: stored.value }, hasCustomDuration, hasCustomRule: true };
  }
  return { rule: { mode: 'rounds', value: 1 }, hasCustomDuration, hasCustomRule: false };
}

export function estimateTaskFocusMinutes(
  settings: Pick<StudyData['settings'], 'pomodoroDurations' | 'pomodoroEstimates'> | undefined,
  examTypeOrTaskName: string,
  targetAmount: number,
  unit: string,
): { minutes: number; rounds: number; breakMinutes: number; formula: string; isDefault: boolean } {
  const { rule, hasCustomDuration, hasCustomRule } = pomodoroEstimateRuleForExamType(settings, examTypeOrTaskName);
  const isDefault = !hasCustomDuration && !hasCustomRule;
  if (targetAmount <= 0) {
    return { minutes: 0, rounds: 0, breakMinutes: 0, formula: '今日休息', isDefault };
  }
  const single = pomodoroMinutesForExamType(settings, examTypeOrTaskName);
  const singleBreak = Math.round(pomodoroBreakSecondsForDuration(single * 60) / 60);
  if (rule.mode === 'per_items') {
    const ratio = targetAmount / Math.max(1, rule.value);
    const minutes = Math.max(1, Math.round(ratio * single));
    const rounds = Math.max(1, Math.ceil(ratio));
    const formula = rule.value === 1
      ? `${single}分 × ${targetAmount}${unit}`
      : `${single}分/${rule.value}${unit} × ${targetAmount}${unit}`;
    return { minutes, rounds, breakMinutes: rounds * singleBreak, formula, isDefault };
  }
  const rounds = Math.max(1, rule.value);
  const minutes = single * rounds;
  const formula = `${single}分 × ${rounds}次`;
  return { minutes, rounds, breakMinutes: rounds * singleBreak, formula, isDefault };
}

export function estimateRemainingFocusMinutes(plannedMinutes: number, targetAmount: number, completedAmount: number): number {
  if (plannedMinutes <= 0 || targetAmount <= 0 || completedAmount >= targetAmount) return 0;
  const remaining = Math.max(0, targetAmount - Math.max(0, completedAmount));
  return Math.round((plannedMinutes * remaining) / targetAmount);
}

export function formatEstimateMinutes(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (hours > 0 && mins > 0) return `${hours}小时${mins}分`;
  if (hours > 0) return `${hours}小时`;
  return `${mins}分`;
}

export function normalizeData(source?: Partial<StudyData>): StudyData {
  const base = defaultData();
  const settings = normalizeSettings({ ...base.settings, ...source?.settings });
  const phases = normalizePhases(source?.phases ?? base.phases, settings);
  const planId = phases[0]?.id || '';
  const normalizedTasks = ((source?.tasks ?? base.tasks) as Array<Partial<Task>>).map((task) => ({ ...normalizeTask(task, planId), phaseId: planId }));
  const planPhase: PhaseSchedule = {
    ...phases[0],
    startDate: settings.startDate,
    endDate: settings.deadline,
    days: daysBetweenInclusive(settings.startDate, settings.deadline),
    totalWork: 0,
  };
  const isLegacyRoundSchedule = Number(source?.version || 0) < 6;
  const tasks = normalizedTasks.map((task) => {
    if (!task.roundModeEnabled || task.roundCleared) return task;
    if (isLegacyRoundSchedule) return { ...task, roundStageEndDate: taskRoundStageEndDate(task, planPhase, todayIso()) };
    if (!task.roundStageEndDate) return { ...task, roundStageEndDate: taskRoundPlanEndDate(task, planPhase, task.startDate || planPhase.startDate) };
    return task;
  });
  const studyTimeEntries = normalizeStudyTimeEntries(source?.studyTimeEntries, source?.timeLogs ?? base.timeLogs);
  const reviewPlans = normalizeReviewPlans(source?.reviewPlans ?? base.reviewPlans, tasks);
  const reviewLogs = normalizeReviewLogs(source?.reviewLogs, reviewPlans, studyTimeEntries);
  return repairRestartedRoundCycles({
    ...base,
    ...source,
    version: base.version,
    settings,
    phases,
    tasks,
    dailyLogs: source?.dailyLogs ?? base.dailyLogs,
    dailyTargets: source?.dailyTargets ?? base.dailyTargets,
    dailyNotes: normalizeDailyNotes(source?.dailyNotes),
    answerEntries: normalizeAnswerEntries(source?.answerEntries),
    recallTemplates: {
      WE: typeof source?.recallTemplates?.WE === 'string' ? source.recallTemplates.WE : '',
      SST: typeof source?.recallTemplates?.SST === 'string' ? source.recallTemplates.SST : '',
    },
    recallEntryTemplates: Object.entries(source?.recallEntryTemplates && typeof source.recallEntryTemplates === 'object' && !Array.isArray(source.recallEntryTemplates) ? source.recallEntryTemplates : {})
      .reduce<StudyData['recallEntryTemplates']>((templates, [key, value]) => {
        if (typeof value === 'string' && value.trim()) templates[key] = value;
        return templates;
      }, {}),
    reviewPlans,
    reviewLogs,
    skippedReviewRegistrations: normalizeSkippedReviewRegistrations(source?.skippedReviewRegistrations ?? base.skippedReviewRegistrations, tasks),
    timeLogs: entriesToTimeLogs(studyTimeEntries),
    studyTimeEntries,
  });
}

function normalizePhases(source: unknown, settings: StudyData['settings']): Phase[] {
  const raw = Array.isArray(source) ? source as Array<Phase & { kind?: string; mockCompleted?: boolean; isDraft?: boolean }> : [];
  const studyPhases = raw.filter((phase) => phase.kind !== 'mock' && !phase.isDraft);
  const primary = [...studyPhases].sort((a, b) => (a.order || 0) - (b.order || 0))[0];
  const embeddedMocks = studyPhases.flatMap((phase) => normalizeMockExams(phase.mockExams));
  const legacyMocks = raw
    .filter((phase) => phase.kind === 'mock' && phase.startDate)
    .map((mock) => ({ id: mock.id || crypto.randomUUID(), date: mock.startDate!, name: mock.name || '模考日', completed: Boolean(mock.mockCompleted) }));
  const mockExams = normalizeMockExams([...embeddedMocks, ...legacyMocks]).filter((exam, index, exams) => exams.findIndex((item) => item.id === exam.id) === index);
  return [{
    id: primary?.id || crypto.randomUUID(),
    name: '备考总计划',
    order: 1,
    startDate: settings.startDate,
    endDate: settings.deadline,
    mockExams,
  }];
}

function normalizeMockExams(source: unknown): MockExam[] {
  if (!Array.isArray(source)) return [];
  return source
    .map((exam) => {
      const item = (exam || {}) as Partial<MockExam>;
      return { id: item.id || crypto.randomUUID(), date: item.date || '', name: item.name?.trim() || '模考日', completed: Boolean(item.completed) };
    })
    .filter((exam) => Boolean(exam.date))
    .sort((a, b) => a.date.localeCompare(b.date));
}

function normalizeSettings(settings: StudyData['settings']): StudyData['settings'] {
  const fallback = defaultData().settings;
  const overrides = normalizeDayTypeOverrides(settings.dayTypeOverrides);
  const pomodoroDurations = normalizePomodoroDurations(settings.pomodoroDurations);
  const pomodoroEstimates = normalizePomodoroEstimates(settings.pomodoroEstimates);
  return {
    startDate: settings.startDate || fallback.startDate,
    deadline: settings.deadline || fallback.deadline,
    ...(overrides ? { dayTypeOverrides: overrides } : {}),
    ...(pomodoroDurations ? { pomodoroDurations } : {}),
    ...(pomodoroEstimates ? { pomodoroEstimates } : {}),
  };
}

function normalizeDayTypeOverrides(source: unknown): Record<string, DayScheduleType> | undefined {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return undefined;
  const entries = Object.entries(source as Record<string, unknown>)
    .filter(([date, value]) => /^\d{4}-\d{2}-\d{2}$/.test(date) && (value === 'weekday' || value === 'weekend')) as [string, DayScheduleType][];
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function normalizePomodoroDurations(source: unknown): Record<string, number> | undefined {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return undefined;
  const result: Record<string, number> = {};
  for (const [rawKey, rawValue] of Object.entries(source as Record<string, unknown>)) {
    const key = pomodoroExamTypeKey(rawKey);
    const minutes = typeof rawValue === 'number' ? rawValue : Number(rawValue);
    if (!key || !Number.isInteger(minutes) || minutes < MIN_POMODORO_MINUTES || minutes > MAX_POMODORO_MINUTES) continue;
    result[key] = minutes;
  }
  return Object.keys(result).length ? result : undefined;
}

function normalizePomodoroEstimates(source: unknown): Record<string, PomodoroEstimateRule> | undefined {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return undefined;
  const result: Record<string, PomodoroEstimateRule> = {};
  for (const [rawKey, rawRule] of Object.entries(source as Record<string, unknown>)) {
    const key = pomodoroExamTypeKey(rawKey);
    if (!key || !rawRule || typeof rawRule !== 'object' || Array.isArray(rawRule)) continue;
    const rule = rawRule as { mode?: unknown; value?: unknown };
    if (rule.mode !== 'rounds' && rule.mode !== 'per_items') continue;
    const value = typeof rule.value === 'number' ? rule.value : Number(rule.value);
    if (!Number.isInteger(value) || value < 1 || value > MAX_POMODORO_ESTIMATE_VALUE) continue;
    result[key] = { mode: rule.mode, value };
  }
  return Object.keys(result).length ? result : undefined;
}

function normalizeDailyNotes(source: unknown): StudyData['dailyNotes'] {
  return Object.entries((source || {}) as Record<string, unknown>).reduce<StudyData['dailyNotes']>((acc, [date, value]) => {
    const entries = Array.isArray(value)
      ? value.map((entry) => normalizeDailyNoteEntry(entry, date))
      : typeof value === 'string' && value.trim()
        ? [normalizeDailyNoteEntry({ content: value, date }, date)]
        : [];
    const validEntries = entries.filter((entry) => entry.content.trim());
    if (validEntries.length) {
      acc[date] = validEntries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }
    return acc;
  }, {});
}

function normalizeDailyNoteEntry(source: unknown, fallbackDate: string): DailyNoteEntry {
  const note = (source || {}) as Partial<DailyNoteEntry>;
  const date = note.date || fallbackDate || todayIso();
  const createdAt = note.createdAt || `${date}T${note.time || '09:00'}:00`;
  const time = note.time || formatTime(createdAt);
  const examTypes = normalizeNoteExamTypes(note.examTypes || (note.examType ? [note.examType] : []), Boolean(note.examType));
  return {
    id: note.id || crypto.randomUUID(),
    date,
    time,
    examType: examTypes[0] || '综合',
    examTypes,
    content: note.content || '',
    createdAt,
    updatedAt: note.updatedAt,
  };
}

function normalizeAnswerPhrases(source: unknown): AnswerEntry['phrases'] {
  if (!Array.isArray(source)) return undefined;
  const phrases = source
    .map((item) => {
      if (Array.isArray(item)) {
        return { en: String(item[0] ?? '').trim(), zh: String(item[1] ?? '').trim() };
      }
      if (item && typeof item === 'object') {
        const record = item as { en?: unknown; zh?: unknown };
        return { en: String(record.en ?? '').trim(), zh: String(record.zh ?? '').trim() };
      }
      return { en: '', zh: '' };
    })
    .filter((item) => item.en);
  return phrases.length ? phrases : undefined;
}

function normalizeStringList(source: unknown, dedupe = false): string[] | undefined {
  if (!Array.isArray(source)) return undefined;
  const items = source.map((item) => String(item ?? '').trim()).filter(Boolean);
  const result = dedupe ? [...new Set(items)] : items;
  return result.length ? result : undefined;
}

function normalizeAnswerEntries(source: unknown): AnswerEntry[] {
  if (!Array.isArray(source)) return [];
  const entries = source
    .map((entry) => {
      const answer = (entry || {}) as Partial<AnswerEntry> & { platform?: unknown; questionNumber?: unknown };
      const createdAt = answer.createdAt || new Date().toISOString();
      const rawRefs = Array.isArray(answer.platformRefs)
        ? answer.platformRefs
        : [{ platform: answer.platform, questionNumber: answer.questionNumber }];
      const platformRefs = rawRefs
        .map((ref) => ({
          platform: isPracticePlatform(ref?.platform) ? ref.platform : '多墨',
          questionNumber: String(ref?.questionNumber || '').trim(),
        }))
        .filter((ref) => ref.questionNumber);
      const question = typeof answer.question === 'string' && answer.question.trim() ? answer.question.trim() : undefined;
      const questionZh = typeof answer.questionZh === 'string' && answer.questionZh.trim() ? answer.questionZh.trim() : undefined;
      const answerZh = typeof answer.answerZh === 'string' && answer.answerZh.trim() ? answer.answerZh.trim() : undefined;
      const phrases = normalizeAnswerPhrases(answer.phrases);
      const logicZh = normalizeStringList(answer.logicZh);
      const metaTags = normalizeStringList(answer.metaTags, true);
      const speakerTarget = typeof answer.speakerTarget === 'string' && answer.speakerTarget.trim()
        ? answer.speakerTarget.trim()
        : undefined;
      const notes = normalizeStringList(answer.notes);
      const imageVersion = typeof answer.imageVersion === 'string' && answer.imageVersion.trim()
        ? answer.imageVersion.trim()
        : undefined;
      return {
        id: answer.id || crypto.randomUUID(),
        examType: answer.examType?.trim() || 'DI',
        platformRefs,
        title: answer.title?.trim() || '未命名答案',
        ...(question ? { question } : {}),
        ...(questionZh ? { questionZh } : {}),
        answer: answer.answer || '',
        ...(answerZh ? { answerZh } : {}),
        ...(phrases ? { phrases } : {}),
        ...(logicZh ? { logicZh } : {}),
        ...(metaTags ? { metaTags } : {}),
        ...(speakerTarget ? { speakerTarget } : {}),
        ...(notes ? { notes } : {}),
        ...(imageVersion ? { imageVersion } : {}),
        createdAt,
        updatedAt: answer.updatedAt,
        sortOrder: Number.isFinite(answer.sortOrder) ? Math.floor(answer.sortOrder as number) : undefined,
      };
    })
    .filter((entry) => entry.answer.trim() || entry.platformRefs.length || entry.title !== '未命名答案');
  const nextOrderByType = new Map<string, number>();
  entries.forEach((entry) => {
    if (typeof entry.sortOrder !== 'number') return;
    nextOrderByType.set(entry.examType, Math.max(nextOrderByType.get(entry.examType) || 0, entry.sortOrder + 1));
  });
  return entries.map((entry) => {
    if (typeof entry.sortOrder === 'number') return entry;
    const nextOrder = nextOrderByType.get(entry.examType) || 0;
    nextOrderByType.set(entry.examType, nextOrder + 1);
    return { ...entry, sortOrder: nextOrder };
  });
}

export function normalizeTask(task: Partial<Task>, fallbackPhaseId: string): Task {
  const name = task.name ?? 'RS';
  const trackingMode = isTrackingMode(task.trackingMode) ? task.trackingMode : inferTrackingMode(name);
  const subItems = (task.subItems || []).map(normalizeSubItem);
  const doneCount = subItems.filter((item) => item.status === 'done').length;
  const target = Number(task.target ?? subItems.length ?? 0);
  const roundModeEnabled = trackingMode === 'count_only' && Boolean(task.roundModeEnabled);
  const repeatCount = trackingMode === 'count_only' && !roundModeEnabled
    ? Math.max(1, Math.floor(Number(task.repeatCount ?? 1) || 1))
    : 1;
  const passTargets = repeatCount > 1 ? Array.from({ length: repeatCount }, (_, i) => {
    const size = task.passTargets?.[i];
    return size !== undefined && Number.isSafeInteger(size) && size > 0 ? size : target;
  }) : undefined;
  const totalTarget = passTargets?.reduce((sum, size) => sum + size, 0) ?? target;
  const completed = trackingMode === 'itemized' && subItems.length > 0 ? doneCount : Number(task.completed ?? 0);
  const pass = passTargets && passProgress({ passTargets, completed, target, repeatCount, awaitingNextPass: task.awaitingNextPass });
  const roundStage = isTaskRoundStage(task.roundStage) ? task.roundStage : 1;
  const roundPass = Math.max(1, Math.floor(Number(task.roundPass ?? 1)));
  const roundHistory = normalizeTaskRoundHistory(task.roundHistory);
  const roundTarget = roundModeEnabled ? Math.max(0, Math.floor(Number(task.roundTarget ?? target))) : 0;
  const storedRoundCompleted = Math.max(0, Math.floor(Number(task.roundCompleted ?? 0)));
  const previousRoundProgress = target > 0 && completed > 0
    ? Math.max(0, Math.floor(completed)) % target || target
    : 0;
  const shouldRestoreInitialRoundProgress = roundModeEnabled
    && roundStage === 1
    && roundPass === 1
    && roundHistory.length === 0
    && storedRoundCompleted === 0
    && previousRoundProgress > 0;
  const roundCompleted = roundModeEnabled
    ? Math.min(roundTarget, shouldRestoreInitialRoundProgress ? previousRoundProgress : storedRoundCompleted)
    : 0;
  const roundCleared = roundModeEnabled && Boolean(task.roundCleared);
  const rawScope = isTaskScheduleScope(task.scheduleScope) ? task.scheduleScope : 'all';
  const parsedWeekday = parseDailyAmount(task.manualWeekdayAmount);
  const parsedWeekend = parseDailyAmount(task.manualWeekendAmount);
  const effectiveRawScope = roundModeEnabled && rawScope === 'weekend' ? 'all' : rawScope;
  const scheduleScope: TaskScheduleScope | undefined = effectiveRawScope === 'split'
    ? (parsedWeekday !== undefined && parsedWeekend !== undefined ? 'split' : undefined)
    : effectiveRawScope === 'all' ? undefined : effectiveRawScope;
  const manualDailyAmount = scheduleScope === 'split' ? undefined : parseDailyAmount(task.manualDailyAmount);
  const manualWeekdayAmount = scheduleScope === 'split' ? parsedWeekday : undefined;
  const manualWeekendAmount = scheduleScope === 'split' ? parsedWeekend : undefined;
  const fallbackFrequency = isFrequencyType(task.frequencyType) ? task.frequencyType : inferFrequencyType(name);
  const normalizedFrequencies = normalizeTaskFrequencyTypes(task.frequencyTypes, fallbackFrequency);
  return {
    id: task.id || crypto.randomUUID(),
    phaseId: task.phaseId || fallbackPhaseId,
    planStatus: isTaskPlanStatus(task.planStatus) ? task.planStatus : 'active',
    shelvedAt: task.shelvedAt || undefined,
    name,
    startDate: task.startDate || undefined,
    endDate: task.endDate || undefined,
    ...(scheduleScope ? { scheduleScope } : {}),
    manualDailyAmount,
    ...(manualWeekdayAmount !== undefined ? { manualWeekdayAmount } : {}),
    ...(manualWeekendAmount !== undefined ? { manualWeekendAmount } : {}),
    platform: isPracticePlatform(task.platform) ? task.platform : '多墨',
    frequencyType: normalizedFrequencies[0],
    ...(normalizedFrequencies.length > 1 ? { frequencyTypes: normalizedFrequencies } : {}),
    trackingMode,
    reviewEnabled: Boolean(task.reviewEnabled),
    subItems,
    target: pass?.size ?? target,
    passTargets,
    awaitingNextPass: pass?.pending,
    repeatCount,
    completed: Math.max(0, completed),
    progressCycle: Math.max(0, Math.floor(Number(task.progressCycle || 0))),
    completionArchived: roundModeEnabled
      ? roundCleared ? task.completionArchived !== false : true
      : totalTarget > 0 && completed >= totalTarget ? task.completionArchived !== false : true,
    roundModeEnabled,
    roundCycle: Math.max(1, Math.floor(Number(task.roundCycle ?? 1))),
    roundStage,
    roundPass,
    roundTarget,
    roundCompleted,
    roundStageEndDate: roundModeEnabled && task.roundStageEndDate ? task.roundStageEndDate : undefined,
    roundPracticeTotal: Math.max(0, Math.floor(Number(task.roundPracticeTotal ?? (roundModeEnabled ? completed : 0)))),
    roundCleared,
    roundHistory,
  };
}

function normalizeTaskRoundHistory(source: unknown): TaskRoundHistoryEntry[] {
  if (!Array.isArray(source)) return [];
  return source.map((entry) => {
    const item = (entry || {}) as Partial<TaskRoundHistoryEntry>;
    const target = Math.max(0, Math.floor(Number(item.target || 0)));
    const remainingMarked = item.remainingMarked === undefined ? undefined : Math.max(0, Math.floor(Number(item.remainingMarked || 0)));
    return {
      id: item.id || crypto.randomUUID(),
      cycle: Math.max(1, Math.floor(Number(item.cycle || 1))),
      stage: isTaskRoundStage(item.stage) ? item.stage : 1,
      pass: Math.max(1, Math.floor(Number(item.pass || 1))),
      target,
      completed: Math.min(target, Math.max(0, Math.floor(Number(item.completed || 0)))),
      remainingMarked,
      completedAt: item.completedAt || new Date().toISOString(),
    };
  });
}

function normalizeReviewPlans(source: Partial<StudyData['reviewPlans']>, tasks: Task[]): StudyData['reviewPlans'] {
  return Object.entries(source || {}).reduce<StudyData['reviewPlans']>((acc, [date, plans]) => {
    const normalized = (plans || []).map((plan) => normalizeReviewPlan(plan, tasks)).filter((plan) => plan.target > 0 || plan.completed > 0 || (plan.subItemIds?.length || 0) > 0);
    if (normalized.length) acc[date] = normalized;
    return acc;
  }, {});
}

function normalizeReviewPlan(plan: Partial<ReviewPlan>, tasks: Task[]): ReviewPlan {
  const customContent = typeof plan.customContent === 'string' && plan.customContent.trim() ? plan.customContent.trim() : undefined;
  const task = tasks.find((item) => item.id === plan.taskId);
  const examType = typeof plan.examType === 'string' && plan.examType.trim()
    ? pomodoroExamTypeKey(plan.examType)
    : (customContent && task ? pomodoroExamTypeKey(task.name) : undefined);
  if (customContent) {
    const label = examType ? `${examType} · ${customContent}` : customContent;
    return {
      id: plan.id || crypto.randomUUID(),
      taskId: plan.taskId || task?.id || '',
      taskName: plan.taskName?.trim() || label,
      sourceDate: plan.sourceDate || todayIso(),
      target: 1,
      completed: Number(plan.completed ?? 0) > 0 ? 1 : 0,
      subItemIds: [],
      completedSubItemIds: [],
      customContent,
      ...(examType ? { examType } : {}),
    };
  }
  const validSubItemIds = new Set(task?.subItems.map((item) => item.id) || []);
  const subItemIds = [...new Set(plan.subItemIds || [])].filter((id) => validSubItemIds.has(id));
  const completedSubItemIds = [...new Set(plan.completedSubItemIds || [])].filter((id) => subItemIds.includes(id));
  const target = subItemIds.length > 0 ? subItemIds.length : Math.max(0, Number(plan.target ?? 0));
  const completed = subItemIds.length > 0 ? completedSubItemIds.length : Math.max(0, Number(plan.completed ?? 0));
  return {
    id: plan.id || crypto.randomUUID(),
    taskId: plan.taskId || task?.id || '',
    taskName: plan.taskName || task?.name || '复习任务',
    sourceDate: plan.sourceDate || todayIso(),
    target,
    completed,
    subItemIds,
    completedSubItemIds,
  };
}

function normalizeReviewLogs(source: Partial<StudyData['reviewLogs']> | undefined, reviewPlans: StudyData['reviewPlans'], timeEntries: StudyTimeEntry[]): StudyData['reviewLogs'] {
  if (source === undefined) return legacyReviewLogs(reviewPlans, timeEntries);
  return Object.entries(source || {}).reduce<StudyData['reviewLogs']>((acc, [date, logs]) => {
    const normalized = (logs || []).map((log) => normalizeReviewLog(log, date)).filter((log) => log.amount > 0);
    if (normalized.length) acc[date] = normalized;
    return acc;
  }, {});
}

function normalizeReviewLog(log: Partial<ReviewLogEntry>, date: string): ReviewLogEntry {
  return {
    id: log.id || crypto.randomUUID(),
    reviewPlanId: log.reviewPlanId || '',
    taskId: log.taskId || '',
    taskName: log.taskName || '复习任务',
    amount: Math.max(0, Math.floor(Number(log.amount || 0))),
    subItemId: log.subItemId || undefined,
    subItemTitle: log.subItemTitle || undefined,
    createdAt: log.createdAt || `${date}T12:00:00`,
  };
}

function legacyReviewLogs(reviewPlans: StudyData['reviewPlans'], timeEntries: StudyTimeEntry[]): StudyData['reviewLogs'] {
  const latestActivityByPlan = timeEntries.reduce<Record<string, StudyTimeEntry>>((acc, entry) => {
    if (entry.timeType !== 'review' || !entry.reviewPlanId) return acc;
    const current = acc[entry.reviewPlanId];
    if (!current || entry.createdAt > current.createdAt) acc[entry.reviewPlanId] = entry;
    return acc;
  }, {});

  return Object.entries(reviewPlans).reduce<StudyData['reviewLogs']>((acc, [dueDate, plans]) => {
    (plans || []).forEach((plan) => {
      const amount = Math.max(0, Math.floor(plan.completed));
      if (amount <= 0) return;
      const activity = latestActivityByPlan[plan.id];
      const date = activity?.date && activity.date > dueDate ? activity.date : dueDate;
      acc[date] = [...(acc[date] || []), {
        id: crypto.randomUUID(),
        reviewPlanId: plan.id,
        taskId: plan.taskId,
        taskName: plan.taskName,
        amount,
        createdAt: activity?.createdAt || `${date}T12:00:00`,
      }];
    });
    return acc;
  }, {});
}

function normalizeSkippedReviewRegistrations(source: Partial<StudyData['skippedReviewRegistrations']>, tasks: Task[]): StudyData['skippedReviewRegistrations'] {
  const taskIds = new Set(tasks.map((task) => task.id));
  return Object.entries(source || {}).reduce<StudyData['skippedReviewRegistrations']>((acc, [date, ids]) => {
    const uniqueIds = [...new Set(ids || [])].filter((id) => taskIds.has(id));
    if (uniqueIds.length) acc[date] = uniqueIds;
    return acc;
  }, {});
}

export function normalizeTimeLogs(source: Partial<StudyData['timeLogs']>): StudyData['timeLogs'] {
  return Object.entries(source || {}).reduce<StudyData['timeLogs']>((acc, [date, logs]) => {
    const normalized = (logs || []).map((log) => normalizeTimeLog(log, date)).filter((log) => log.durationSeconds > 0);
    if (normalized.length) acc[date] = normalized;
    return acc;
  }, {});
}

function normalizeTimeLog(log: Partial<TimeLogEntry>, fallbackDate: string): TimeLogEntry {
  const type: TimeLogType = log.type === 'review' ? 'review' : 'task';
  return {
    id: log.id || crypto.randomUUID(),
    date: log.date || fallbackDate,
    type,
    taskId: log.taskId || '',
    reviewPlanId: log.reviewPlanId || '',
    name: log.name || (type === 'review' ? '复习计时' : '任务计时'),
    durationSeconds: Math.max(0, Math.floor(Number(log.durationSeconds || 0))),
    createdAt: log.createdAt || new Date().toISOString(),
  };
}

export function normalizeStudyTimeEntries(source: Partial<StudyTimeEntry>[] | undefined, legacy: Partial<StudyData['timeLogs']>): StudyTimeEntry[] {
  const entries = Array.isArray(source) && source.length > 0
    ? source.map((entry) => normalizeStudyTimeEntry(entry, entry.date || todayIso()))
    : Object.entries(legacy || {}).flatMap(([date, logs]) => (logs || []).map((log) => normalizeStudyTimeEntry(log, date)));
  return entries
    .filter((entry) => entry.durationSeconds > 0)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

function normalizeStudyTimeEntry(entry: Partial<StudyTimeEntry> & Partial<TimeLogEntry>, fallbackDate: string): StudyTimeEntry {
  const timeType: StudyTimeType = entry.timeType === 'mock' || entry.type === 'mock' ? 'mock'
    : entry.timeType === 'review' || entry.type === 'review' ? 'review' : 'main';
  const taskName = entry.taskName || entry.name || timerTypeLabels[timeType === 'main' ? 'task' : timeType];
  const source: StudyTimeSource = entry.source === 'manual' ? 'manual' : 'timer';
  const createdAt = entry.createdAt || new Date().toISOString();
  const durationSeconds = Math.max(0, Math.floor(Number(entry.durationSeconds || 0)));
  const endAt = entry.endAt || createdAt;
  const startAt = entry.startAt || inferStartAt(endAt, durationSeconds);
  return {
    id: entry.id || crypto.randomUUID(),
    date: entry.date || fallbackDate,
    taskId: entry.taskId || '',
    reviewPlanId: entry.reviewPlanId || '',
    ...(timeType === 'mock' && entry.mockExamId ? { mockExamId: entry.mockExamId } : {}),
    taskName,
    examType: timeType === 'mock' ? '模考' : (entry.examType || examTypeFromName(taskName)).toUpperCase(),
    durationSeconds,
    timeType,
    source,
    note: entry.note || '',
    startAt,
    endAt,
    createdAt,
  };
}

export function entriesToTimeLogs(entries: StudyTimeEntry[]): StudyData['timeLogs'] {
  return entries.reduce<StudyData['timeLogs']>((acc, entry) => {
    const log: TimeLogEntry = {
      id: entry.id,
      date: entry.date,
      type: entry.timeType === 'main' ? 'task' : entry.timeType,
      taskId: entry.taskId || '',
      reviewPlanId: entry.reviewPlanId || '',
      ...(entry.mockExamId ? { mockExamId: entry.mockExamId } : {}),
      name: entry.taskName,
      durationSeconds: entry.durationSeconds,
      startAt: entry.startAt,
      endAt: entry.endAt,
      createdAt: entry.createdAt,
    };
    acc[entry.date] = [...(acc[entry.date] || []), log];
    return acc;
  }, {});
}

export function normalizeSubItem(item: Partial<SubItem>): SubItem {
  return {
    id: item.id || crypto.randomUUID(),
    title: item.title ?? '新篇目',
    status: isSubItemStatus(item.status) ? item.status : 'not_started',
    familiarity: isFamiliarity(item.familiarity) ? item.familiarity : '生',
    round: Number(item.round ?? 0),
    completedDate: item.completedDate || '',
    note: item.note || '',
  };
}

function isPracticePlatform(value: unknown): value is PracticePlatform {
  return practicePlatforms.includes(value as PracticePlatform);
}

function isFrequencyType(value: unknown): value is FrequencyType {
  return allFrequencyTypes.includes(value as FrequencyType);
}

export function normalizeTaskFrequencyTypes(source: unknown, fallback: FrequencyType = '全题库'): FrequencyType[] {
  const validFallback = isFrequencyType(fallback) ? fallback : '全题库';
  if (!Array.isArray(source)) return [validFallback];
  const unique = [...new Set(source.filter(isFrequencyType))]
    .sort((a, b) => allFrequencyTypes.indexOf(a) - allFrequencyTypes.indexOf(b));
  return unique.length ? unique : [validFallback];
}

export function taskFrequencyTypes(task: Pick<Task, 'frequencyType' | 'frequencyTypes'>): FrequencyType[] {
  const fallback = isFrequencyType(task.frequencyType) ? task.frequencyType : '全题库';
  return normalizeTaskFrequencyTypes(task.frequencyTypes?.length ? task.frequencyTypes : [fallback], fallback);
}

export function formatTaskFrequencies(task: Pick<Task, 'frequencyType' | 'frequencyTypes'>): string {
  return taskFrequencyTypes(task).join(' + ');
}

export function formatTaskFrequencyList(types: readonly FrequencyType[]): string {
  return normalizeTaskFrequencyTypes([...types], '全题库').join(' + ');
}

export function toggleTaskFrequencyType(current: readonly FrequencyType[], option: ActiveFrequencyType): FrequencyType[] {
  if (option === '全题库') return ['全题库'];
  const activeOnly = current.filter((item): item is ActiveFrequencyType =>
    item !== '全题库' && frequencyTypes.includes(item as ActiveFrequencyType));
  if (activeOnly.includes(option)) {
    if (activeOnly.length <= 1) return activeOnly;
    return activeOnly.filter((item) => item !== option);
  }
  return [...activeOnly, option].sort((a, b) => frequencyTypes.indexOf(a) - frequencyTypes.indexOf(b));
}

function isTrackingMode(value: unknown): value is TrackingMode {
  return value === 'count_only' || value === 'itemized';
}

function isTaskPlanStatus(value: unknown): value is TaskPlanStatus {
  return value === 'active' || value === 'shelved';
}

function isTaskRoundStage(value: unknown): value is TaskRoundStage {
  return value === 1 || value === 2 || value === 3 || value === 4;
}

function isTaskScheduleScope(value: unknown): value is TaskScheduleScope {
  return value === 'all' || value === 'weekday' || value === 'weekend' || value === 'split';
}

function isSubItemStatus(value: unknown): value is SubItemStatus {
  return value === 'not_started' || value === 'doing' || value === 'done';
}

export function isFamiliarity(value: unknown): value is Familiarity {
  return familiarityOptions.includes(value as Familiarity);
}

function inferFrequencyType(name: string): FrequencyType {
  if (name.includes('句乐部')) return '句乐部';
  if (name.includes('非超高频')) return '非超高频';
  if (name.includes('超高频')) return '超高频';
  if (name.includes('高频')) return '高频';
  if (name.includes('中频')) return '中频';
  if (name.includes('低频')) return '低频';
  if (name.includes('月预测')) return '月预测';
  if (name.includes('C哥预测')) return 'C哥预测';
  return '全题库';
}

function inferTrackingMode(name: string): TrackingMode {
  const prefix = taskInitials(name);
  return prefix === 'WE' || prefix === 'SWT' || prefix === 'SST' || prefix === 'RL' ? 'itemized' : 'count_only';
}

export function inferStartAt(endAt: string, durationSeconds: number) {
  const endMs = new Date(endAt).getTime();
  if (!Number.isFinite(endMs)) return endAt;
  return new Date(endMs - Math.max(0, durationSeconds) * 1000).toISOString();
}

export function formatTime(value: string | Date) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '09:00';
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function normalizeNoteExamTypes(types: unknown, fallbackToGeneral = false) {
  const source = Array.isArray(types) ? types : [];
  const allowed = new Set(noteExamTypeOptions);
  const normalized = [...new Set(source.map((type) => String(type || '').trim()).filter(Boolean))]
    .filter((type) => allowed.has(type));
  return normalized.length ? normalized : fallbackToGeneral ? ['综合'] : [];
}

export function parseDailyAmount(value: unknown) {
  const amount = typeof value === 'number' || typeof value === 'string' ? Number(value) : 0;
  return Number.isSafeInteger(amount) && amount > 0 ? amount : undefined;
}

export function taskInitials(name: string) {
  const normalized = name.trim().toUpperCase();
  const priorityName = taskPriorityOptions.find((item) => normalized === item.name || normalized.startsWith(`${item.name} `))?.name;
  if (priorityName) return priorityName;
  const letters = name.match(/[A-Za-z]+/g)?.join('').slice(0, 3);
  return (letters || name.slice(0, 2) || 'T').toUpperCase();
}

export function examTypeFromName(name: string) {
  return taskInitials(name).slice(0, 3) || 'GEN';
}
