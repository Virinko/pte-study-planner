export type PracticePlatform = '多墨' | '猩际' | '萤火虫' | '影子三千';
export type ActiveFrequencyType = '全题库' | '超高频' | '高频' | '中频' | '低频' | '月预测' | 'C哥预测';
export type LegacyFrequencyType = '非超高频' | '句乐部' | '错题复习';
export type FrequencyType = ActiveFrequencyType | LegacyFrequencyType;
export type TrackingMode = 'count_only' | 'itemized';
export type SubItemStatus = 'not_started' | 'doing' | 'done';
export type Familiarity = '生' | '半熟' | '熟' | '可默写';
export type TaskPlanStatus = 'active' | 'shelved';
export type TaskRoundStage = 1 | 2 | 3 | 4;
export type DayScheduleType = 'weekday' | 'weekend';
export type TaskScheduleScope = 'all' | 'weekday' | 'weekend' | 'split';

export type PomodoroEstimateMode = 'rounds' | 'per_items';
export interface PomodoroEstimateRule {
  mode: PomodoroEstimateMode;
  value: number;
}

export interface Settings {
  startDate: string;
  deadline: string;
  dayTypeOverrides?: Record<string, DayScheduleType>;
  pomodoroDurations?: Record<string, number>;
  pomodoroEstimates?: Record<string, PomodoroEstimateRule>;
}

export interface Phase {
  id: string;
  name: string;
  order: number;
  startDate?: string;
  endDate?: string;
  mockExams?: MockExam[];
}
export interface MockExam { id: string; date: string; name: string; completed: boolean; }

export interface SubItem {
  id: string;
  title: string;
  status: SubItemStatus;
  familiarity: Familiarity;
  round: number;
  completedDate?: string;
  note: string;
}

export interface TaskRoundHistoryEntry {
  id: string;
  cycle: number;
  stage: TaskRoundStage;
  pass: number;
  target: number;
  completed: number;
  remainingMarked?: number;
  completedAt: string;
}

export interface Task {
  id: string;
  phaseId: string;
  planStatus: TaskPlanStatus;
  shelvedAt?: string;
  name: string;
  startDate?: string;
  endDate?: string;
  scheduleScope?: TaskScheduleScope;
  manualDailyAmount?: number;
  manualWeekdayAmount?: number;
  manualWeekendAmount?: number;
  platform: PracticePlatform;
  frequencyType: FrequencyType;
  frequencyTypes?: FrequencyType[];
  trackingMode: TrackingMode;
  reviewEnabled: boolean;
  subItems: SubItem[];
  target: number;
  repeatCount: number;
  passTargets?: number[];
  awaitingNextPass?: boolean;
  completed: number;
  progressCycle?: number;
  completionArchived?: boolean;
  roundModeEnabled: boolean;
  roundCycle: number;
  roundStage: TaskRoundStage;
  roundPass: number;
  roundTarget: number;
  roundCompleted: number;
  roundStageEndDate?: string;
  roundPracticeTotal: number;
  roundCleared: boolean;
  roundHistory: TaskRoundHistoryEntry[];
}

export interface DailyLogEntry { taskId: string; taskName?: string; amount?: number; count?: number; subItemIds?: string[]; note?: string; quickAction?: 'complete_today_target'; progressCycle?: number; roundCycle?: number; roundStage?: TaskRoundStage; roundPass?: number; }
export interface DailyLogs { [date: string]: DailyLogEntry[]; }
export interface DailyTargets { [date: string]: Record<string, number>; }
export interface DailyNoteEntry {
  id: string;
  date: string;
  time: string;
  examType: string;
  examTypes?: string[];
  content: string;
  createdAt: string;
  updatedAt?: string;
}
export interface DailyNotes { [date: string]: DailyNoteEntry[]; }
export interface PlatformQuestionRef {
  platform: PracticePlatform;
  questionNumber: string;
}
export interface AnswerPhrase {
  en: string;
  zh: string;
}
export interface AnswerEntry {
  id: string;
  examType: string;
  platformRefs: PlatformQuestionRef[];
  title: string;
  question?: string;
  questionZh?: string;
  answer: string;
  answerZh?: string;
  phrases?: AnswerPhrase[];
  logicZh?: string[];
  metaTags?: string[];
  speakerTarget?: string;
  notes?: string[];
  imageVersion?: string;
  createdAt: string;
  updatedAt?: string;
  sortOrder?: number;
}
export interface RecallTemplates { WE: string; SST: string; }
export interface RecallEntryTemplates { [entryKey: string]: string; }
export interface ReviewPlan {
  id: string;
  taskId: string;
  taskName: string;
  sourceDate: string;
  target: number;
  completed: number;
  subItemIds?: string[];
  completedSubItemIds?: string[];
  customContent?: string;
  examType?: string;
}
export interface RecallReviewTarget { requestId: string; date: string; planId: string; taskId: string; subItemId: string; }
export interface ReviewPlans { [date: string]: ReviewPlan[]; }
export interface ReviewLogEntry {
  id: string;
  reviewPlanId: string;
  taskId: string;
  taskName: string;
  amount: number;
  subItemId?: string;
  subItemTitle?: string;
  createdAt: string;
}
export interface ReviewLogs { [date: string]: ReviewLogEntry[]; }
export interface SkippedReviewRegistrations { [date: string]: string[]; }
export type TimeLogType = 'task' | 'review' | 'mock';
export type StudyTimeType = 'main' | 'review' | 'mock';
export type StudyTimeSource = 'manual' | 'timer';
export interface TimeLogEntry {
  id: string;
  date: string;
  type: TimeLogType;
  taskId?: string;
  reviewPlanId?: string;
  mockExamId?: string;
  name: string;
  durationSeconds: number;
  startAt?: string;
  endAt?: string;
  createdAt: string;
}
export interface TimeLogs { [date: string]: TimeLogEntry[]; }
export interface StudyTimeEntry {
  id: string;
  date: string;
  taskId?: string;
  reviewPlanId?: string;
  mockExamId?: string;
  taskName: string;
  examType: string;
  durationSeconds: number;
  timeType: StudyTimeType;
  source: StudyTimeSource;
  note: string;
  startAt?: string;
  endAt?: string;
  createdAt: string;
}
export interface ProgressRestart { id: string; taskId?: string; restartedAt: string; tasks: Task[]; dailyTargets: Record<string, number>; restartDate?: string; planStartDate?: string; planEndDate?: string; }
export interface StudyData { version: number; updatedAt: string; settings: Settings; phases: Phase[]; tasks: Task[]; dailyLogs: DailyLogs; dailyTargets: DailyTargets; dailyNotes: DailyNotes; answerEntries: AnswerEntry[]; recallTemplates: RecallTemplates; recallEntryTemplates: RecallEntryTemplates; reviewPlans: ReviewPlans; reviewLogs: ReviewLogs; skippedReviewRegistrations: SkippedReviewRegistrations; timeLogs: TimeLogs; studyTimeEntries: StudyTimeEntry[]; progressRestarts?: ProgressRestart[]; }
export interface PhaseSchedule extends Phase { startDate: string; endDate: string; days: number; totalWork: number; }
