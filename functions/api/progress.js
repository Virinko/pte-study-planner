const PROGRESS_KEY = 'progress';
const PART_NAMES = new Set([
  'version', 'settings', 'phases', 'tasks', 'dailyLogs', 'dailyTargets', 'dailyNotes',
  'answerEntries', 'recallTemplates', 'recallEntryTemplates', 'reviewPlans',
  'reviewLogs', 'skippedReviewRegistrations', 'timeLogs', 'studyTimeEntries',
  'progressRestarts',
]);
const UUID_PATTERN = /^[0-9a-f-]{36}$/i;
const RTS_PLATFORMS = new Set(['多墨', '萤火虫', '猩际']);

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  },
});

function isAuthorized(request, env) {
  const password = request.headers.get('x-app-password') || '';
  return Boolean(env.APP_PASSWORD) && password === env.APP_PASSWORD;
}

function isTimerEntry(entry, mutationId) {
  return entry && entry.id === mutationId && entry.source === 'timer'
    && (entry.timeType === 'main' || entry.timeType === 'review' || (entry.timeType === 'mock'
      && typeof entry.mockExamId === 'string' && entry.mockExamId.trim().length > 0
      && !entry.taskId && !entry.reviewPlanId))
    && typeof entry.taskName === 'string' && typeof entry.examType === 'string'
    && typeof entry.note === 'string'
    && (entry.taskId === undefined || typeof entry.taskId === 'string')
    && (entry.reviewPlanId === undefined || typeof entry.reviewPlanId === 'string')
    && /^\d{4}-\d{2}-\d{2}$/.test(entry.date)
    && Number.isSafeInteger(entry.durationSeconds) && entry.durationSeconds > 0
    && Number.isFinite(Date.parse(entry.startAt)) && Number.isFinite(Date.parse(entry.endAt))
    && Date.parse(entry.endAt) >= Date.parse(entry.startAt)
    && Number.isFinite(Date.parse(entry.createdAt));
}

function appendTimerEntry(progress, entry) {
  // Build the append from the confirmed server state, never a page's old arrays.
  const timeLogs = progress.timeLogs || {};
  const entries = progress.studyTimeEntries || Object.entries(timeLogs).flatMap(([date, logs]) => logs.map((log) => ({
    id: log.id, date, taskId: log.taskId || '', reviewPlanId: log.reviewPlanId || '',
    ...(log.type === 'mock' && log.mockExamId ? { mockExamId: log.mockExamId } : {}),
    taskName: log.name, examType: log.type === 'mock' ? '模考' : '', durationSeconds: log.durationSeconds,
    timeType: log.type === 'mock' || log.type === 'review' ? log.type : 'main', source: 'timer', note: '',
    startAt: log.startAt, endAt: log.endAt, createdAt: log.createdAt,
  })));
  return {
    studyTimeEntries: [...entries.filter((item) => item.id !== entry.id), entry],
    timeLogs: {
      ...timeLogs,
      [entry.date]: [...(timeLogs[entry.date] || []).filter((item) => item.id !== entry.id), {
        id: entry.id, date: entry.date, type: entry.timeType === 'main' ? 'task' : entry.timeType,
        taskId: entry.taskId || '', reviewPlanId: entry.reviewPlanId || '', name: entry.taskName,
        ...(entry.timeType === 'mock' ? { mockExamId: entry.mockExamId } : {}),
        durationSeconds: entry.durationSeconds, startAt: entry.startAt, endAt: entry.endAt, createdAt: entry.createdAt,
      }],
    },
  };
}

function rtsQuestionNumber(value) {
  return String(value ?? '').trim().replace(/^(?:#\s*)+/, '');
}

function isRtsAnswer(entry) {
  return entry && typeof entry.id === 'string' && UUID_PATTERN.test(entry.id)
    && typeof entry.title === 'string' && entry.title.trim() && typeof entry.answer === 'string' && entry.answer.trim()
    && Array.isArray(entry.platformRefs) && entry.platformRefs.length > 0
    && entry.platformRefs.every((ref) => ref && RTS_PLATFORMS.has(ref.platform)
      && typeof ref.questionNumber === 'string' && rtsQuestionNumber(ref.questionNumber))
    && new Set(entry.platformRefs.map((ref) => ref.platform)).size === entry.platformRefs.length;
}

function appendRtsAnswers(progress, answers, timestamp) {
  const entries = progress.answerEntries || [];
  const ids = new Set(entries.map((entry) => entry.id));
  const referenceKeys = new Set();
  const referenceKey = (ref) => `${ref?.platform || '多墨'}:${rtsQuestionNumber(ref?.questionNumber)}`;
  let firstOrder = 0;
  for (const entry of entries) {
    if (entry.examType?.trim() !== 'RTS') continue;
    if (Number.isFinite(entry.sortOrder)) firstOrder = Math.min(firstOrder, Math.floor(entry.sortOrder));
    const refs = Array.isArray(entry.platformRefs) ? entry.platformRefs : [entry];
    for (const ref of refs) referenceKeys.add(referenceKey(ref));
  }
  for (const entry of answers) {
    if (ids.has(entry.id)) return null;
    ids.add(entry.id);
    for (const ref of entry.platformRefs) {
      const key = referenceKey(ref);
      if (referenceKeys.has(key)) return null;
      referenceKeys.add(key);
    }
  }
  const imported = answers.map((entry, index) => ({
    id: entry.id,
    examType: 'RTS',
    title: entry.title.trim(),
    answer: entry.answer.trim(),
    platformRefs: entry.platformRefs.map((ref) => ({ platform: ref.platform, questionNumber: rtsQuestionNumber(ref.questionNumber) })),
    createdAt: timestamp,
    updatedAt: timestamp,
    sortOrder: firstOrder - answers.length + index,
  }));
  return { answerEntries: [...imported, ...entries] };
}

async function ensureSchema(db) {
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS progress_meta (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, updated_at TEXT NOT NULL, mutation_id TEXT NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS progress_parts (name TEXT PRIMARY KEY, value TEXT NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS progress_mutations (id TEXT PRIMARY KEY, revision INTEGER NOT NULL)'),
  ]);
}

async function readProgress(db) {
  const [metaResult, partsResult] = await db.batch([
    db.prepare('SELECT revision, updated_at FROM progress_meta WHERE id = 1'),
    db.prepare('SELECT name, value FROM progress_parts'),
  ]);
  const meta = metaResult.results[0];
  if (!meta) return null;
  const progress = Object.fromEntries(partsResult.results.map(({ name, value }) => [name, JSON.parse(value)]));
  return { revision: meta.revision, progress: { ...progress, updatedAt: meta.updated_at } };
}

async function sha256(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function initializeFromVerifiedBackup(env) {
  const existing = await readProgress(env.PROGRESS_DB);
  if (existing) return existing;
  if (!/^[a-f0-9]{64}$/.test(env.MIGRATION_SHA256 || '')) return null;

  const raw = await env.PROGRESS_KV.get(PROGRESS_KEY, 'text');
  if (!raw || await sha256(raw) !== env.MIGRATION_SHA256) return null;
  const source = JSON.parse(raw);
  if (!source || typeof source !== 'object' || !Array.isArray(source.tasks)) return null;
  const updatedAt = source.updatedAt || '';
  const parts = Object.entries(source).filter(([name]) => PART_NAMES.has(name));
  await env.PROGRESS_DB.batch([
    env.PROGRESS_DB.prepare('INSERT OR IGNORE INTO progress_meta (id, revision, updated_at, mutation_id) VALUES (1, 1, ?, ?)').bind(updatedAt, 'migration'),
    ...parts.map(([name, value]) => env.PROGRESS_DB.prepare('INSERT OR IGNORE INTO progress_parts (name, value) VALUES (?, ?)').bind(name, JSON.stringify(value))),
  ]);
  return readProgress(env.PROGRESS_DB);
}

export async function onRequestGet({ request, env }) {
  if (!isAuthorized(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  if (!env.PROGRESS_DB) return json({ ok: false, error: '数据库未绑定' }, 503);
  try {
    await ensureSchema(env.PROGRESS_DB);
    const state = await initializeFromVerifiedBackup(env);
    if (!state) return json({ ok: false, error: '迁移校验尚未通过，进度保持只读' }, 503);
    return json({ ...state.progress, syncRevision: state.revision });
  } catch {
    return json({ ok: false, error: '读取云端进度失败' }, 503);
  }
}

export async function onRequestPost({ request, env }) {
  if (!isAuthorized(request, env)) return json({ ok: false, error: 'Unauthorized' }, 401);
  if (!env.PROGRESS_DB) return json({ ok: false, error: '数据库未绑定' }, 503);
  let mutation;
  try {
    mutation = await request.json();
  } catch {
    return json({ ok: false, error: 'Invalid JSON' }, 400);
  }
  const { mutationId, baseRevision, changes, timerEntry, rtsAnswers } = mutation || {};
  const validChanges = changes && typeof changes === 'object' && !Array.isArray(changes)
    && Object.keys(changes).length && Object.keys(changes).every((name) => PART_NAMES.has(name));
  if (typeof mutationId !== 'string' || !UUID_PATTERN.test(mutationId)
    || !Number.isSafeInteger(baseRevision) || baseRevision < 1
    || [changes, timerEntry, rtsAnswers].filter((operation) => operation !== undefined).length !== 1
    || (changes !== undefined && !validChanges)
    || (timerEntry !== undefined && !isTimerEntry(timerEntry, mutationId))
    || (rtsAnswers !== undefined && (!Array.isArray(rtsAnswers) || !rtsAnswers.length || !rtsAnswers.every(isRtsAnswer)))) {
    return json({ ok: false, error: '此页面版本不支持安全保存，请刷新页面' }, 426);
  }
  try {
    await ensureSchema(env.PROGRESS_DB);
    const current = await readProgress(env.PROGRESS_DB);
    if (!current) return json({ ok: false, error: '进度尚未迁移' }, 503);
    const prior = await env.PROGRESS_DB.prepare('SELECT revision FROM progress_mutations WHERE id = ?').bind(mutationId).first();
    if (prior) return json({ ok: true, revision: current.revision, progress: current.progress, updatedAt: current.progress.updatedAt });
    if (baseRevision !== current.revision) return json({ ok: false, error: '云端进度已更新，请重新拉取', revision: current.revision }, 409);

    const updatedAt = new Date().toISOString();
    const confirmedChanges = rtsAnswers ? appendRtsAnswers(current.progress, rtsAnswers, updatedAt)
      : timerEntry ? appendTimerEntry(current.progress, timerEntry) : changes;
    if (!confirmedChanges) return json({ ok: false, error: 'RTS 题号或记录已存在，请重新核对预览' }, 409);
    const statements = [
      env.PROGRESS_DB.prepare('UPDATE progress_meta SET revision = revision + 1, updated_at = ?, mutation_id = ? WHERE id = 1 AND revision = ?').bind(updatedAt, mutationId, baseRevision),
      ...Object.entries(confirmedChanges).map(([name, value]) => env.PROGRESS_DB.prepare('INSERT INTO progress_parts (name, value) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM progress_meta WHERE mutation_id = ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value').bind(name, JSON.stringify(value), mutationId)),
      env.PROGRESS_DB.prepare('INSERT INTO progress_mutations (id, revision) SELECT ?, revision FROM progress_meta WHERE mutation_id = ?').bind(mutationId, mutationId),
    ];
    const result = await env.PROGRESS_DB.batch(statements);
    if (result[0].meta.changes !== 1) {
      const duplicate = await env.PROGRESS_DB.prepare('SELECT revision FROM progress_mutations WHERE id = ?').bind(mutationId).first();
      if (!duplicate) return json({ ok: false, error: '云端进度已更新，请重新拉取' }, 409);
    }
    const saved = await readProgress(env.PROGRESS_DB);
    return json({ ok: true, revision: saved.revision, progress: saved.progress, updatedAt: saved.progress.updatedAt });
  } catch {
    return json({ ok: false, error: '保存云端进度失败' }, 503);
  }
}
