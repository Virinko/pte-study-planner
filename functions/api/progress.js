import { applyManualSteps, validManualSteps } from '../../src/manualProgress.ts';

const PROGRESS_KEY = 'progress';
const PART_NAMES = new Set([
  'version', 'settings', 'phases', 'tasks', 'dailyLogs', 'dailyTargets', 'dailyNotes',
  'answerEntries', 'recallTemplates', 'recallEntryTemplates', 'reviewPlans',
  'reviewLogs', 'skippedReviewRegistrations', 'timeLogs', 'studyTimeEntries',
  'progressRestarts',
]);
const UUID_PATTERN = /^[0-9a-f-]{36}$/i;
const ANSWER_PLATFORMS = new Set(['多墨', '萤火虫', '猩际', '影子三千']);
const FIB_APPEND_ONLY_TYPES = new Set(['FIB-R', 'FIB-RW']);
const MAX_DI_IMAGE_BASE64_LENGTH = 1024 * 1024;
const MAX_SYNC_ANSWERS_BATCH = 30;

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

function hasAnswerFields(entry) {
  return entry && typeof entry.title === 'string' && entry.title.trim() && typeof entry.answer === 'string' && entry.answer.trim()
    && Array.isArray(entry.platformRefs) && entry.platformRefs.length > 0
    && entry.platformRefs.every((ref) => ref && ANSWER_PLATFORMS.has(ref.platform)
      && typeof ref.questionNumber === 'string' && ref.questionNumber.trim())
    && new Set(entry.platformRefs.map((ref) => ref.platform)).size === entry.platformRefs.length;
}

function isRtsAnswer(entry) {
  return hasAnswerFields(entry) && typeof entry.id === 'string' && UUID_PATTERN.test(entry.id)
    && entry.platformRefs.every((ref) => rtsQuestionNumber(ref.questionNumber));
}

function isValidOptionalImage(image) {
  return image === undefined || image === null || (typeof image === 'string'
    && image.length <= MAX_DI_IMAGE_BASE64_LENGTH && image.length % 4 === 0
    && image.startsWith('/9j/') && /^[A-Za-z0-9+/]+={0,2}$/.test(image));
}

function isValidOptionalPhrases(phrases) {
  return phrases === undefined || (Array.isArray(phrases) && phrases.every((item) => item && typeof item === 'object'
    && typeof item.en === 'string' && item.en.trim()
    && (item.zh === undefined || typeof item.zh === 'string')));
}

function isValidOptionalStringList(list) {
  return list === undefined || (Array.isArray(list) && list.every((item) => typeof item === 'string'));
}

function sanitizeOptionalAnswerFields(input) {
  const fields = {};
  if (typeof input.question === 'string' && input.question.trim()) fields.question = input.question.trim();
  if (typeof input.questionZh === 'string' && input.questionZh.trim()) fields.questionZh = input.questionZh.trim();
  if (typeof input.answerZh === 'string' && input.answerZh.trim()) fields.answerZh = input.answerZh.trim();
  if (Array.isArray(input.phrases)) {
    const phrases = input.phrases
      .map((item) => ({ en: String(item.en ?? '').trim(), zh: String(item.zh ?? '').trim() }))
      .filter((item) => item.en);
    if (phrases.length) fields.phrases = phrases;
  }
  if (Array.isArray(input.logicZh)) {
    const logicZh = input.logicZh.map((item) => item.trim()).filter(Boolean);
    if (logicZh.length) fields.logicZh = logicZh;
  }
  if (Array.isArray(input.metaTags)) {
    const metaTags = [...new Set(input.metaTags.map((item) => item.trim()).filter(Boolean))];
    if (metaTags.length) fields.metaTags = metaTags;
  }
  if (typeof input.speakerTarget === 'string' && input.speakerTarget.trim()) {
    fields.speakerTarget = input.speakerTarget.trim();
  }
  if (Array.isArray(input.notes)) {
    const notes = input.notes.map((item) => item.trim()).filter(Boolean);
    if (notes.length) fields.notes = notes;
  }
  return fields;
}

function isDiEntry(entry) {
  const type = typeof entry?.examType === 'string' ? entry.examType.trim() || 'DI' : 'DI';
  return Boolean(entry) && (type === 'DI' || type === 'RL');
}

function isDiAnswerEdit(entry) {
  const examType = entry?.examType === undefined ? 'DI' : (typeof entry.examType === 'string' ? entry.examType.trim() : '');
  if (!hasAnswerFields(entry) || typeof entry.edit !== 'boolean' || typeof entry.id !== 'string'
    || !entry.id.trim() || (!entry.edit && !UUID_PATTERN.test(entry.id))
    || !examType || (examType !== 'DI' && examType !== 'RL')
    || (entry.question !== undefined && typeof entry.question !== 'string')
    || (entry.questionZh !== undefined && typeof entry.questionZh !== 'string')
    || (entry.answerZh !== undefined && typeof entry.answerZh !== 'string')
    || !isValidOptionalPhrases(entry.phrases)
    || !isValidOptionalStringList(entry.logicZh)
    || !isValidOptionalStringList(entry.metaTags)
    || (entry.speakerTarget !== undefined && typeof entry.speakerTarget !== 'string')
    || !isValidOptionalStringList(entry.notes)) return false;
  return isValidOptionalImage(entry.image);
}

function upsertDiAnswer(progress, input, timestamp) {
  const entries = progress.answerEntries || [];
  const targetType = typeof input.examType === 'string' && input.examType.trim() ? input.examType.trim() : 'DI';
  const existing = entries.find((entry) => entry.id === input.id);
  if (input.edit ? (!existing || (existing.examType?.trim() || 'DI') !== targetType) : Boolean(existing)) return null;
  const optionalFields = sanitizeOptionalAnswerFields(input);
  const fields = {
    id: input.id,
    examType: targetType,
    title: input.title.trim(),
    answer: input.answer.trim(),
    platformRefs: input.platformRefs.map(({ platform, questionNumber }) => ({ platform, questionNumber: questionNumber.trim() })),
    ...optionalFields,
    updatedAt: timestamp,
  };
  if (existing) {
    const cleaned = { ...existing };
    for (const key of ['question', 'questionZh', 'answerZh', 'phrases', 'logicZh', 'metaTags', 'speakerTarget', 'notes']) {
      if (Object.hasOwn(input, key)) delete cleaned[key];
    }
    return { answerEntries: entries.map((entry) => entry === existing ? { ...cleaned, ...fields } : entry) };
  }
  const firstOrder = entries.reduce((order, entry) => (entry?.examType?.trim() || 'DI') === targetType && Number.isFinite(entry.sortOrder)
    ? Math.min(order, Math.floor(entry.sortOrder)) : order, 0);
  return { answerEntries: [{ ...fields, createdAt: timestamp, sortOrder: firstOrder - 1 }, ...entries] };
}

function validateSyncAnswersPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return 'syncAnswers 参数格式不正确';
  const examType = typeof payload.examType === 'string' ? payload.examType.trim() : '';
  const replaceExamType = payload.replaceExamType ?? false;
  if (!examType || examType.length > 24) return 'syncAnswers.examType 不能为空且长度不超过 24 个字符';
  if (typeof replaceExamType !== 'boolean') return 'syncAnswers.replaceExamType 必须为布尔值';
  if (FIB_APPEND_ONLY_TYPES.has(examType) && replaceExamType) {
    return `${examType} 不允许整类覆盖，replaceExamType 必须为 false`;
  }
  if (!Array.isArray(payload.entries)) return 'syncAnswers.entries 必须为数组';
  if (payload.entries.length > MAX_SYNC_ANSWERS_BATCH) {
    return `syncAnswers.entries 单次最多提交 ${MAX_SYNC_ANSWERS_BATCH} 条`;
  }
  if (!replaceExamType && payload.entries.length === 0) return 'syncAnswers.entries 不能为空';
  const seenRefs = new Set();
  const seenIds = new Set();
  for (let index = 0; index < payload.entries.length; index++) {
    const item = payload.entries[index];
    const rowLabel = `第 ${index + 1} 条`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) return `${rowLabel}数据格式不正确`;
    if (typeof item.title !== 'string' || !item.title.trim()) return `${rowLabel}缺少有效的 title`;
    if (typeof item.answer !== 'string' || !item.answer.trim()) return `${rowLabel}缺少有效的 answer`;
    if (!Array.isArray(item.platformRefs) || item.platformRefs.length === 0) {
      return `${rowLabel}缺少有效的 platformRefs`;
    }
    const itemPlatforms = new Set();
    for (const ref of item.platformRefs) {
      if (!ref || typeof ref !== 'object' || !ANSWER_PLATFORMS.has(ref.platform)) {
        return `${rowLabel}包含不支持的平台`;
      }
      if (itemPlatforms.has(ref.platform)) return `${rowLabel}包含重复的平台：${ref.platform}`;
      itemPlatforms.add(ref.platform);
      const normalizedNumber = typeof ref.questionNumber === 'string' ? rtsQuestionNumber(ref.questionNumber) : '';
      if (!normalizedNumber) return `${rowLabel}缺少有效的题号`;
      const key = `${ref.platform}:${normalizedNumber}`;
      if (seenRefs.has(key)) return `批次内存在重复的平台题号：${ref.platform} #${normalizedNumber}`;
      seenRefs.add(key);
    }
    if (item.id !== undefined && (typeof item.id !== 'string' || !UUID_PATTERN.test(item.id))) {
      return `${rowLabel}的 id 不是有效的 UUID`;
    }
    if (item.id) {
      if (seenIds.has(item.id)) return `批次内存在重复的 id：${item.id}`;
      seenIds.add(item.id);
    }
    if ((item.question !== undefined && typeof item.question !== 'string')
      || (item.questionZh !== undefined && typeof item.questionZh !== 'string')
      || (item.answerZh !== undefined && typeof item.answerZh !== 'string')
      || !isValidOptionalPhrases(item.phrases)
      || !isValidOptionalStringList(item.logicZh)
      || !isValidOptionalStringList(item.metaTags)
      || (item.speakerTarget !== undefined && typeof item.speakerTarget !== 'string')
      || !isValidOptionalStringList(item.notes)
      || (item.sortOrder !== undefined && !Number.isSafeInteger(item.sortOrder))
      || !isValidOptionalImage(item.image)) {
      return `${rowLabel}包含格式无效的可选字段`;
    }
  }
  return null;
}

function mergePlatformRefs(existing, incoming) {
  const existingRefs = Array.isArray(existing?.platformRefs)
    ? existing.platformRefs
    : existing?.questionNumber
      ? [{ platform: existing.platform || '多墨', questionNumber: existing.questionNumber }]
      : [];
  const normalizedIncoming = incoming.map((ref) => ({
    platform: ref.platform,
    questionNumber: rtsQuestionNumber(ref.questionNumber),
  }));
  if (!existingRefs.length) return normalizedIncoming;
  const incomingPlatforms = new Set(normalizedIncoming.map((ref) => ref.platform));
  const kept = existingRefs
    .filter((ref) => ref && ANSWER_PLATFORMS.has(ref.platform) && !incomingPlatforms.has(ref.platform))
    .map((ref) => ({ platform: ref.platform, questionNumber: rtsQuestionNumber(ref.questionNumber) }))
    .filter((ref) => ref.questionNumber);
  return [...kept, ...normalizedIncoming];
}

function applySyncAnswers(progress, payload, timestamp) {
  const entries = progress.answerEntries || [];
  const examType = payload.examType.trim();
  const replaceExamType = Boolean(payload.replaceExamType);
  const referenceKey = (ref) => `${ref?.platform || '多墨'}:${rtsQuestionNumber(ref?.questionNumber)}`;
  const sameType = [];
  const others = [];
  for (const entry of entries) {
    if ((entry?.examType?.trim() || 'DI') === examType) sameType.push(entry);
    else others.push(entry);
  }
  const byId = new Map(sameType.map((entry) => [entry.id, entry]));
  const byRef = new Map();
  if (!replaceExamType) {
    for (const entry of sameType) {
      const refs = Array.isArray(entry.platformRefs) ? entry.platformRefs : [entry];
      for (const ref of refs) byRef.set(referenceKey(ref), entry);
    }
  }
  let nextOrder = sameType.reduce((max, entry) => Number.isFinite(entry.sortOrder)
    ? Math.max(max, Math.floor(entry.sortOrder)) : max, -1) + 1;
  const updatedById = new Map();
  const added = [];
  const imageUpserts = [];
  const imageRemovals = [];
  const usedExistingIds = new Set();

  for (let index = 0; index < payload.entries.length; index++) {
    const item = payload.entries[index];
    let existing = null;
    if (!replaceExamType) {
      if (item.id && byId.has(item.id)) existing = byId.get(item.id);
      if (!existing) {
        for (const ref of item.platformRefs) {
          const match = byRef.get(referenceKey(ref));
          if (match) {
            existing = match;
            break;
          }
        }
      }
      if (existing && usedExistingIds.has(existing.id)) return null;
      if (existing) usedExistingIds.add(existing.id);
    }
    const id = existing?.id || item.id || crypto.randomUUID();
    const sortOrder = item.sortOrder !== undefined
      ? item.sortOrder
      : existing && Number.isFinite(existing.sortOrder)
        ? Math.floor(existing.sortOrder)
        : replaceExamType ? index : nextOrder++;
    const preserved = existing ? { ...existing } : {};
    delete preserved.imageVersion;
    const nextEntry = {
      ...preserved,
      id,
      examType,
      title: item.title.trim(),
      answer: item.answer.trim(),
      platformRefs: existing ? mergePlatformRefs(existing, item.platformRefs) : item.platformRefs.map((ref) => ({
        platform: ref.platform,
        questionNumber: rtsQuestionNumber(ref.questionNumber),
      })),
      ...sanitizeOptionalAnswerFields(item),
      createdAt: existing?.createdAt || timestamp,
      updatedAt: timestamp,
      sortOrder,
    };
    if (existing) updatedById.set(existing.id, nextEntry);
    else added.push(nextEntry);
    if (typeof item.image === 'string') {
      imageUpserts.push({ answerId: id, version: crypto.randomUUID(), body: item.image });
    } else if (item.image === null) {
      imageRemovals.push(id);
    }
  }

  const nextSameType = replaceExamType
    ? added
    : [...sameType.map((entry) => updatedById.get(entry.id) || entry), ...added];
  return {
    changes: { answerEntries: [...nextSameType, ...others] },
    imageUpserts,
    imageRemovals,
  };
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
    db.prepare('CREATE TABLE IF NOT EXISTS di_answer_images (answer_id TEXT PRIMARY KEY, version TEXT NOT NULL UNIQUE, body TEXT NOT NULL)'),
  ]);
}

async function readProgress(db, ids = []) {
  const [metaResult, partsResult, imagesResult, receipt] = await db.batch([
    db.prepare('SELECT revision, updated_at FROM progress_meta WHERE id = 1'),
    db.prepare('SELECT name, value FROM progress_parts'),
    db.prepare('SELECT answer_id, version FROM di_answer_images'),
    ...(ids.length ? [db.prepare('SELECT id FROM progress_mutations WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids))] : []),
  ]);
  const meta = metaResult.results[0];
  if (!meta) return null;
  const progress = Object.fromEntries(partsResult.results.map(({ name, value }) => [name, JSON.parse(value)]));
  const images = new Map(imagesResult.results.map(({ answer_id, version }) => [answer_id, version]));
  return { confirmed: receipt?.results.map(row => row.id) || [], revision: meta.revision, progress: { ...progress, updatedAt: meta.updated_at }, images };
}

function progressWithImages({ progress, images }) {
  const entries = Array.isArray(progress.answerEntries) ? progress.answerEntries : [];
  const answerEntries = images.size
    ? entries.map((entry) => entry && images.has(entry.id)
      ? { ...entry, imageVersion: images.get(entry.id) } : entry)
    : entries;
  return { ...progress, answerEntries };
}

async function readDiImage(db, version) {
  if (!UUID_PATTERN.test(version)) return json({ ok: false, error: '图片不存在' }, 404);
  const row = await db.prepare('SELECT body FROM di_answer_images WHERE version = ?').bind(version).first();
  if (!row) return json({ ok: false, error: '图片不存在' }, 404);
  return new Response(Uint8Array.from(atob(row.body), (character) => character.charCodeAt(0)), {
    headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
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
    const image = new URL(request.url).searchParams.get('diImage');
    if (image !== null) return await readDiImage(env.PROGRESS_DB, image);
    const checkId = new URL(request.url).searchParams.get('checkMutation');
    const ids = checkId === null ? [] : checkId.split(',');
    if (ids.length > 256 || ids.some(id => !UUID_PATTERN.test(id))) return json({ error: 'Invalid mutation ID' }, 400);
    const state = checkId ? await readProgress(env.PROGRESS_DB, ids) : await initializeFromVerifiedBackup(env);
    if (!state) return json({ ok: false, error: '迁移校验尚未通过，进度保持只读' }, 503);
    return json({ ...progressWithImages(state), syncRevision: state.revision, ...(checkId ? { mutationConfirmed: state.confirmed.includes(ids[0]), confirmedIds: state.confirmed } : {}) });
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
  const { mutationId, baseRevision, changes, timerEntry, rtsAnswers, diAnswer, syncAnswers, manualSteps, focusStep, stepIds, relatedChanges } = mutation || {};
  const operationCount = [changes, timerEntry, rtsAnswers, diAnswer, syncAnswers, manualSteps].filter((operation) => operation !== undefined).length;
  if (syncAnswers !== undefined && operationCount === 1 && stepIds === undefined && relatedChanges === undefined && focusStep === undefined) {
    if (typeof mutationId !== 'string' || !UUID_PATTERN.test(mutationId)) {
      return json({ ok: false, error: 'mutationId 必须是有效的 UUID' }, 400);
    }
    if (!Number.isSafeInteger(baseRevision) || baseRevision < 1) {
      return json({ ok: false, error: 'baseRevision 必须是大于等于 1 的整数' }, 400);
    }
    const syncAnswersError = validateSyncAnswersPayload(syncAnswers);
    if (syncAnswersError) return json({ ok: false, error: syncAnswersError }, 400);
  }
  const validChanges = changes && typeof changes === 'object' && !Array.isArray(changes)
    && Object.keys(changes).length && Object.keys(changes).every((name) => PART_NAMES.has(name));
  if (typeof mutationId !== 'string' || !UUID_PATTERN.test(mutationId)
    || !Number.isSafeInteger(baseRevision) || baseRevision < 1
    || operationCount !== 1
    || (manualSteps !== undefined && !validManualSteps(manualSteps))
    || (stepIds !== undefined && (!manualSteps || !Array.isArray(stepIds) || stepIds.length !== manualSteps.length
      || stepIds[0] !== mutationId || new Set(stepIds).size !== stepIds.length
      || stepIds.some(id => typeof id !== 'string' || !UUID_PATTERN.test(id))))
    || (relatedChanges !== undefined && (!timerEntry || focusStep || !relatedChanges || typeof relatedChanges !== 'object'
      || Array.isArray(relatedChanges) || Object.keys(relatedChanges).some(key => !['tasks', 'dailyLogs', 'reviewPlans', 'reviewLogs'].includes(key))))
    || (focusStep !== undefined && (!timerEntry || !validManualSteps([focusStep])
      || focusStep.taskId !== timerEntry.taskId || focusStep.delta < 0))
    || (changes !== undefined && !validChanges)
    || (timerEntry !== undefined && !isTimerEntry(timerEntry, mutationId))
    || (rtsAnswers !== undefined && (!Array.isArray(rtsAnswers) || !rtsAnswers.length || !rtsAnswers.every(isRtsAnswer)))
    || (diAnswer !== undefined && !isDiAnswerEdit(diAnswer))
    || (syncAnswers !== undefined && validateSyncAnswersPayload(syncAnswers) !== null)) {
    return json({ ok: false, error: '此页面版本不支持安全保存，请刷新页面' }, 426);
  }
  try {
    await ensureSchema(env.PROGRESS_DB);
    const ids = stepIds || [mutationId];
    const current = await readProgress(env.PROGRESS_DB, ids);
    if (!current) return json({ ok: false, error: '进度尚未迁移' }, 503);
    if (current.confirmed.length === ids.length) {
      const hydrated = progressWithImages(current);
      return json({
        ok: true,
        confirmedIds: ids,
        revision: current.revision,
        syncRevision: current.revision,
        answerEntries: hydrated.answerEntries,
        progress: hydrated,
        updatedAt: current.progress.updatedAt,
      });
    }
    if (current.confirmed.length || baseRevision !== current.revision) {
      return json({
        ok: false,
        error: '云端进度已更新，请重新拉取',
        revision: current.revision,
        syncRevision: current.revision,
      }, 409);
    }

    const updatedAt = new Date().toISOString();
    let confirmedChanges = changes;
    const syncImageUpserts = [];
    const syncImageRemovals = [];
    if (manualSteps) {
      confirmedChanges = applyManualSteps(current.progress, manualSteps);
      if (!confirmedChanges) return json({ ok: false, error: '任务或可调整题量已变化，请核对进度', incompatible: true }, 409);
    } else if (rtsAnswers) {
      confirmedChanges = appendRtsAnswers(current.progress, rtsAnswers, updatedAt);
      if (!confirmedChanges) return json({ ok: false, error: 'RTS 题号或记录已存在，请重新核对预览' }, 409);
    } else if (timerEntry) {
      confirmedChanges = { ...relatedChanges, ...appendTimerEntry(current.progress, timerEntry) };
      if (focusStep) {
        const progress = applyManualSteps(current.progress, [focusStep]);
        if (!progress) return json({ error: '计时关联的题量已变化', incompatible: true }, 409);
        Object.assign(confirmedChanges, progress);
      }
    } else if (diAnswer) {
      confirmedChanges = upsertDiAnswer(current.progress, diAnswer, updatedAt);
      if (!confirmedChanges) return json({ ok: false, error: '答案已变化，请重新拉取' }, 409);
    } else if (syncAnswers) {
      const synced = applySyncAnswers(current.progress, syncAnswers, updatedAt);
      if (!synced) return json({ ok: false, error: '答案同步批次存在冲突，请重新核对题号' }, 409);
      confirmedChanges = synced.changes;
      syncImageUpserts.push(...synced.imageUpserts);
      syncImageRemovals.push(...synced.imageRemovals);
    }

    const applied = 'EXISTS (SELECT 1 FROM progress_meta WHERE mutation_id = ? AND NOT EXISTS (SELECT 1 FROM progress_mutations WHERE id = progress_meta.mutation_id))';
    const imageStatements = [];
    if (typeof diAnswer?.image === 'string') {
      imageStatements.push(env.PROGRESS_DB.prepare(`INSERT INTO di_answer_images (answer_id, version, body) SELECT ?, ?, ? WHERE ${applied} ON CONFLICT(answer_id) DO UPDATE SET version = excluded.version, body = excluded.body`).bind(diAnswer.id, mutationId, diAnswer.image, mutationId));
    }
    for (const item of syncImageUpserts) {
      imageStatements.push(env.PROGRESS_DB.prepare(`INSERT INTO di_answer_images (answer_id, version, body) SELECT ?, ?, ? WHERE ${applied} ON CONFLICT(answer_id) DO UPDATE SET version = excluded.version, body = excluded.body`).bind(item.answerId, item.version, item.body, mutationId));
    }
    if (Object.hasOwn(confirmedChanges, 'answerEntries')) {
      const { answerEntries } = confirmedChanges;
      const keptIds = new Set(Array.isArray(answerEntries) ? answerEntries.filter((entry) => entry && typeof entry.id === 'string').map((entry) => entry.id) : []);
      const upsertedIds = new Set(syncImageUpserts.map((item) => item.answerId));
      const removed = [...current.images.keys()].filter((id) => !keptIds.has(id) && !upsertedIds.has(id));
      if (diAnswer?.image === null) removed.push(diAnswer.id);
      for (const id of syncImageRemovals) {
        if (!upsertedIds.has(id)) removed.push(id);
      }
      const uniqueRemoved = [...new Set(removed)];
      if (uniqueRemoved.length) {
        imageStatements.push(env.PROGRESS_DB.prepare(`DELETE FROM di_answer_images WHERE answer_id IN (SELECT value FROM json_each(?)) AND ${applied}`).bind(JSON.stringify(uniqueRemoved), mutationId));
      }
      if (Array.isArray(answerEntries)) {
        // Image references come from the server-owned image table, including after an older client's edit.
        confirmedChanges.answerEntries = answerEntries.map((entry) => {
          if (!entry?.imageVersion) return entry;
          const { imageVersion, ...fields } = entry;
          return fields;
        });
      }
    }
    const statements = [
      env.PROGRESS_DB.prepare('UPDATE progress_meta SET revision = revision + 1, updated_at = ?, mutation_id = ? WHERE id = 1 AND revision = ? AND NOT EXISTS (SELECT 1 FROM progress_mutations WHERE id = ?)').bind(updatedAt, mutationId, baseRevision, mutationId),
      ...Object.entries(confirmedChanges).map(([name, value]) => env.PROGRESS_DB.prepare(`INSERT INTO progress_parts (name, value) SELECT ?, ? WHERE ${applied} ON CONFLICT(name) DO UPDATE SET value = excluded.value`).bind(name, JSON.stringify(value), mutationId)),
      ...imageStatements,
      ...(ids.length > 1 ? [env.PROGRESS_DB.prepare(`INSERT INTO progress_mutations (id, revision)
        SELECT value, revision FROM progress_meta, json_each(?) WHERE ${applied}`)
        .bind(JSON.stringify(ids.slice(1)), mutationId)] : []),
      env.PROGRESS_DB.prepare(`INSERT INTO progress_mutations (id, revision) SELECT ?, revision FROM progress_meta WHERE ${applied}`).bind(mutationId, mutationId),
    ];
    const result = await env.PROGRESS_DB.batch(statements);
    if (result[0].meta.changes !== 1) {
      const latest = await readProgress(env.PROGRESS_DB, ids);
      if (latest.confirmed.length !== ids.length) {
        return json({
          ok: false,
          error: '云端进度已更新，请重新拉取',
          revision: latest.revision,
          syncRevision: latest.revision,
        }, 409);
      }
    }
    const saved = await readProgress(env.PROGRESS_DB);
    const hydrated = progressWithImages(saved);
    return json({
      ok: true,
      confirmedIds: ids,
      revision: saved.revision,
      syncRevision: saved.revision,
      answerEntries: hydrated.answerEntries,
      progress: hydrated,
      updatedAt: saved.progress.updatedAt,
    });
  } catch {
    return json({ ok: false, error: '保存云端进度失败' }, 503);
  }
}
