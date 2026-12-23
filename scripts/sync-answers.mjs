#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_IMAGE_BASE64_LENGTH = 1024 * 1024;
const MAX_IMAGE_SIDE = 2000;
const DEFAULT_SCRATCH_ROOT = '/Users/sooyeev/.gemini/antigravity/scratch';

function cleanQuestionNumber(value) {
  return String(value ?? '').trim().replace(/^(?:#\s*)+/, '');
}

function normalizePhrases(raw) {
  if (!Array.isArray(raw)) return undefined;
  const list = raw
    .map((item) => Array.isArray(item)
      ? { en: String(item[0] ?? '').trim(), zh: String(item[1] ?? '').trim() }
      : { en: String(item?.en ?? '').trim(), zh: String(item?.zh ?? '').trim() })
    .filter((item) => item.en);
  return list.length ? list : undefined;
}

function loadJpegBase64(imagePath) {
  if (!imagePath || !existsSync(imagePath)) return undefined;
  const raw = readFileSync(imagePath);
  const ext = extname(imagePath).toLowerCase();
  if ((ext === '.jpg' || ext === '.jpeg') && raw[0] === 0xff && raw[1] === 0xd8) {
    const b64 = raw.toString('base64');
    if (b64.length <= MAX_IMAGE_BASE64_LENGTH) return b64;
  }
  const dir = mkdtempSync(join(tmpdir(), 'pte-sync-img-'));
  try {
    const outPath = join(dir, 'converted.jpg');
    for (const quality of ['90', '78', '64']) {
      execFileSync('sips', ['-Z', String(MAX_IMAGE_SIDE), '-s', 'format', 'jpeg', '-s', 'formatOptions', quality, imagePath, '--out', outPath], {
        stdio: 'ignore',
      });
      const b64 = readFileSync(outPath).toString('base64');
      if (b64.startsWith('/9j/') && b64.length <= MAX_IMAGE_BASE64_LENGTH) return b64;
    }
    throw new Error(`图片压缩后仍超过 1MB：${imagePath}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function extractReaderGroups(htmlPath) {
  if (!existsSync(htmlPath)) return [];
  const html = readFileSync(htmlPath, 'utf8');
  const startMatch = /const\s+GROUPS\s*=\s*/.exec(html);
  if (!startMatch) return [];
  let i = startMatch.index + startMatch[0].length;
  while (i < html.length && html[i] !== '[') i++;
  if (i >= html.length) return [];
  let depth = 0;
  let inString = '';
  let escaped = false;
  let end = -1;
  for (let pos = i; pos < html.length; pos++) {
    const ch = html[pos];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === inString) inString = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') inString = ch;
    else if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) {
        end = pos + 1;
        break;
      }
    }
  }
  if (end < 0) return [];
  const literal = html.slice(i, end);
  // Reader HTML embeds JS array literal (may have unquoted keys in RTS reader)
  const groups = Function(`"use strict"; return (${literal});`)();
  return Array.isArray(groups) ? groups : [];
}

function parseDiTitle(item, readerByNumber) {
  const readerItem = readerByNumber.get(item.number);
  if (readerItem?.enTitle && readerItem?.zhTitle) {
    return `${readerItem.enTitle} / ${readerItem.zhTitle}`;
  }
  const rawTitle = String(item.title || '').trim();
  const stripped = rawTitle
    .replace(/^\d{3}[\s\u3000]+/, '')
    .replace(/[\s\u3000]*·[\s\u3000]*#\S+$/, '')
    .trim();
  return stripped || rawTitle || `DI ${item.number}`;
}

function extractCodeFromTitle(rawTitle) {
  const match = /#([A-Za-z0-9_-]+)/.exec(String(rawTitle || ''));
  return match ? match[1] : '';
}

export function loadDiEntries(projectDir = join(DEFAULT_SCRATCH_ROOT, 'pte-di-150'), { includeImages = true } = {}) {
  const materialsDir = join(projectDir, 'materials');
  if (!existsSync(materialsDir)) return [];
  const readerGroups = extractReaderGroups(join(projectDir, 'reader', 'index.html'));
  const readerByNumber = new Map();
  for (const group of readerGroups) {
    for (const item of group.items || []) readerByNumber.set(item.number, item);
  }
  const jsonFiles = readdirSync(materialsDir)
    .filter((name) => /^\d{3}-\d{3}\.json$/.test(name))
    .sort();
  const rows = [];
  for (const file of jsonFiles) {
    const items = JSON.parse(readFileSync(join(materialsDir, file), 'utf8'));
    for (const item of items) {
      const readerItem = readerByNumber.get(item.number);
      const qNum = cleanQuestionNumber(item.code || readerItem?.code || extractCodeFromTitle(item.title));
      if (!qNum) throw new Error(`DI 第 ${item.number} 题缺少题号`);
      const imagePath = item.image ? join(materialsDir, item.image) : '';
      const answerLines = Array.isArray(item.answer) ? item.answer : [String(item.answer || '')];
      rows.push({
        title: parseDiTitle(item, readerByNumber),
        platformRefs: [{ platform: '多墨', questionNumber: qNum }],
        answer: answerLines.map((line) => String(line).trim()).filter(Boolean).join('\n'),
        phrases: normalizePhrases(item.phrases),
        metaTags: item.type ? [String(item.type).trim()] : undefined,
        sortOrder: Number.isSafeInteger(item.number) ? item.number : rows.length + 1,
        ...(includeImages && imagePath && existsSync(imagePath) ? { image: loadJpegBase64(imagePath) } : {}),
        _sourceImagePath: imagePath && existsSync(imagePath) ? imagePath : undefined,
      });
    }
  }
  return rows;
}

export function loadRlEntries(projectDir = join(DEFAULT_SCRATCH_ROOT, 'pte-rl-86'), { includeImages = true } = {}) {
  const materialsDir = join(projectDir, 'materials');
  if (!existsSync(materialsDir)) return [];
  const jsonFiles = readdirSync(materialsDir)
    .filter((name) => /^\d{3}-\d{3}\.json$/.test(name))
    .sort();
  const rows = [];
  for (const file of jsonFiles) {
    const items = JSON.parse(readFileSync(join(materialsDir, file), 'utf8'));
    for (const item of items) {
      const qNum = cleanQuestionNumber(item.code);
      if (!qNum) throw new Error(`RL 第 ${item.number} 题缺少题号`);
      const enTitle = String(item.en_title || item.enTitle || '').trim();
      const zhTitle = String(item.zh_title || item.zhTitle || '').trim();
      const title = enTitle && zhTitle ? `${enTitle} / ${zhTitle}` : enTitle || zhTitle || `RL ${item.number}`;
      const imagePath = item.image ? join(materialsDir, item.image) : '';
      const answerLines = Array.isArray(item.answer_md)
        ? item.answer_md
        : Array.isArray(item.answer)
          ? item.answer
          : [String(item.answer || '')];
      const logicZh = Array.isArray(item.zh_logic) ? item.zh_logic.map((s) => String(s).trim()).filter(Boolean) : [];
      const notes = Array.isArray(item.notes) ? item.notes.map((s) => String(s).trim()).filter(Boolean) : [];
      rows.push({
        title,
        platformRefs: [{ platform: '萤火虫', questionNumber: qNum }],
        answer: answerLines.map((line) => String(line).trim()).filter(Boolean).join('\n'),
        phrases: normalizePhrases(item.phrases),
        ...(logicZh.length ? { logicZh } : {}),
        metaTags: item.type ? [String(item.type).trim()] : undefined,
        ...(notes.length ? { notes } : {}),
        sortOrder: Number.isSafeInteger(item.number) ? item.number : rows.length + 1,
        ...(includeImages && imagePath && existsSync(imagePath) ? { image: loadJpegBase64(imagePath) } : {}),
        _sourceImagePath: imagePath && existsSync(imagePath) ? imagePath : undefined,
      });
    }
  }
  return rows;
}

export function loadRtsEntries(projectDir = join(DEFAULT_SCRATCH_ROOT, 'pte-rts-63')) {
  const materialsDir = join(projectDir, 'materials');
  const rawItems = [];
  if (existsSync(materialsDir)) {
    const jsonFiles = readdirSync(materialsDir)
      .filter((name) => /^\d{3}-\d{3}\.json$/.test(name))
      .sort();
    for (const file of jsonFiles) {
      const parsed = JSON.parse(readFileSync(join(materialsDir, file), 'utf8'));
      if (Array.isArray(parsed)) rawItems.push(...parsed);
    }
  }
  if (!rawItems.length) {
    const groups = extractReaderGroups(join(projectDir, 'reader', 'index.html'));
    for (const group of groups) {
      if (Array.isArray(group.items)) rawItems.push(...group.items);
    }
  }
  return rawItems.map((item, idx) => {
    const qNum = cleanQuestionNumber(item.code);
    if (!qNum) throw new Error(`RTS 第 ${item.number || idx + 1} 题缺少题号`);
    const enTitle = String(item.enTitle || item.en_title || '').trim();
    const zhTitle = String(item.zhTitle || item.zh_title || '').trim();
    const title = enTitle && zhTitle ? `${enTitle} / ${zhTitle}` : enTitle || zhTitle || `RTS ${idx + 1}`;
    const answerLines = Array.isArray(item.answer) ? item.answer : [String(item.answer || '')];
    const rawCategories = Array.isArray(item.metaTags)
      ? item.metaTags
      : Array.isArray(item.categories)
        ? item.categories
        : item.category || item.scene
          ? [item.category || item.scene]
          : [];
    const metaTags = [...new Set(rawCategories.map((c) => String(c ?? '').trim()).filter(Boolean))];
    const speakerTarget = String(item.speakerTarget || item.target || '').trim();
    return {
      title,
      platformRefs: [{ platform: '多墨', questionNumber: qNum }],
      ...(item.prompt ? { question: String(item.prompt).trim() } : {}),
      ...(item.promptZh ? { questionZh: String(item.promptZh).trim() } : {}),
      answer: answerLines.map((line) => String(line).trim()).filter(Boolean).join('\n'),
      ...(item.answerZh ? { answerZh: String(item.answerZh).trim() } : {}),
      ...(metaTags.length ? { metaTags } : {}),
      ...(speakerTarget ? { speakerTarget } : {}),
      sortOrder: Number.isSafeInteger(item.number) ? item.number : idx + 1,
    };
  });
}

function loadGenericJson(inputPath, defaultPlatform = '多墨', { includeImages = true } = {}) {
  const absPath = resolve(inputPath);
  const baseDir = dirname(absPath);
  const raw = JSON.parse(readFileSync(absPath, 'utf8'));
  const list = Array.isArray(raw) ? raw : Array.isArray(raw.entries) ? raw.entries : [];
  return list.map((item, idx) => {
    const platformRefs = Array.isArray(item.platformRefs) && item.platformRefs.length
      ? item.platformRefs.map((ref) => ({ platform: ref.platform, questionNumber: cleanQuestionNumber(ref.questionNumber) }))
      : item.code
        ? [{ platform: defaultPlatform, questionNumber: cleanQuestionNumber(item.code) }]
        : [];
    const answer = Array.isArray(item.answer)
      ? item.answer.join('\n')
      : Array.isArray(item.answer_md)
        ? item.answer_md.join('\n')
        : String(item.answer || '');
    const imagePath = item.imagePath || (item.image && !item.image.startsWith('/9j/') ? join(baseDir, item.image) : '');
    const image = item.image && item.image.startsWith('/9j/')
      ? item.image
      : includeImages && imagePath && existsSync(imagePath)
        ? loadJpegBase64(imagePath)
        : undefined;
    return {
      ...(item.id ? { id: item.id } : {}),
      title: String(item.title || `${item.enTitle || item.en_title || ''} / ${item.zhTitle || item.zh_title || ''}`).replace(/^\s*\/\s*|\s*\/\s*$/g, '').trim(),
      platformRefs,
      ...(item.question || item.prompt ? { question: String(item.question || item.prompt).trim() } : {}),
      ...(item.questionZh || item.promptZh ? { questionZh: String(item.questionZh || item.promptZh).trim() } : {}),
      answer: answer.trim(),
      ...(item.answerZh ? { answerZh: String(item.answerZh).trim() } : {}),
      ...(normalizePhrases(item.phrases) ? { phrases: normalizePhrases(item.phrases) } : {}),
      ...(Array.isArray(item.logicZh || item.zh_logic) && (item.logicZh || item.zh_logic).length ? { logicZh: (item.logicZh || item.zh_logic).map(String) } : {}),
      ...(Array.isArray(item.metaTags) && item.metaTags.length
        ? { metaTags: item.metaTags.map(String) }
        : item.category || item.scene || item.type
          ? { metaTags: [String(item.category || item.scene || item.type)] }
          : {}),
      ...(item.speakerTarget || item.target ? { speakerTarget: String(item.speakerTarget || item.target).trim() } : {}),
      ...(Array.isArray(item.notes) && item.notes.length ? { notes: item.notes.map(String) } : {}),
      sortOrder: Number.isSafeInteger(item.sortOrder) ? item.sortOrder : Number.isSafeInteger(item.number) ? item.number : idx + 1,
      ...(image !== undefined ? { image } : {}),
    };
  });
}

function normalizeEndpoint(rawUrl) {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return trimmed.endsWith('/api/progress') ? trimmed : `${trimmed}/api/progress`;
}

function parseArgs(argv) {
  const args = {
    inspect: false,
    sync: false,
    dryRun: false,
    replaceTypes: false,
    types: ['DI', 'RL', 'RTS'],
    url: process.env.PTE_API_URL || '',
    password: process.env.PTE_APP_PASSWORD || '',
    input: '',
    platform: '多墨',
    diDir: join(DEFAULT_SCRATCH_ROOT, 'pte-di-150'),
    rlDir: join(DEFAULT_SCRATCH_ROOT, 'pte-rl-86'),
    rtsDir: join(DEFAULT_SCRATCH_ROOT, 'pte-rts-63'),
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--inspect') args.inspect = true;
    else if (flag === '--sync') args.sync = true;
    else if (flag === '--dry-run') args.dryRun = true;
    else if (flag === '--replace-types') args.replaceTypes = true;
    else if (flag === '--url') args.url = argv[++i] || '';
    else if (flag === '--password') args.password = argv[++i] || '';
    else if (flag === '--types') args.types = (argv[++i] || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    else if (flag === '--type') args.types = [(argv[++i] || '').trim().toUpperCase()].filter(Boolean);
    else if (flag === '--input') args.input = argv[++i] || '';
    else if (flag === '--platform') args.platform = argv[++i] || '多墨';
    else if (flag === '--di-dir') args.diDir = argv[++i] || args.diDir;
    else if (flag === '--rl-dir') args.rlDir = argv[++i] || args.rlDir;
    else if (flag === '--rts-dir') args.rtsDir = argv[++i] || args.rtsDir;
    else if (flag === '-h' || flag === '--help') args.help = true;
  }
  return args;
}

function printHelp() {
  console.log(`用法：
  # 1. 只读检查云端现有 DI / RL / RTS 答案清单（不写入）
  PTE_API_URL=https://你的域名 PTE_APP_PASSWORD=你的密码 node scripts/sync-answers.mjs --inspect

  # 2. 预演本地待同步数据（不写入；可不传 URL/密码仅检查本地数据）
  node scripts/sync-answers.mjs --sync --dry-run --types DI,RL,RTS

  # 3. 增量同步到云端（按平台题号匹配更新或新增，不影响其他题型与进度）
  PTE_API_URL=https://你的域名 PTE_APP_PASSWORD=你的密码 node scripts/sync-answers.mjs --sync --types DI,RL,RTS

  # 4. 显式清空并替换为新题库（仅针对 --types 指定的题型，需先 --inspect 核对确认）
  PTE_API_URL=https://你的域名 PTE_APP_PASSWORD=你的密码 node scripts/sync-answers.mjs --sync --types DI,RL,RTS --replace-types

  # 5. 从自定义 JSON 文件增量同步某题型
  PTE_API_URL=https://你的域名 PTE_APP_PASSWORD=你的密码 node scripts/sync-answers.mjs --sync --type DI --input ./batch.json --platform 多墨`);
}

async function fetchCloudProgress(endpoint, password) {
  const res = await fetch(endpoint, { headers: { 'x-app-password': password } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`读取云端失败 (HTTP ${res.status}): ${data.error || '未知错误'}`);
  return data;
}

async function postSyncBatch(endpoint, password, baseRevision, syncAnswers) {
  const mutationId = randomUUID();
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-app-password': password },
    body: JSON.stringify({ mutationId, baseRevision, syncAnswers }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`同步批次失败 (HTTP ${res.status}): ${data.error || '未知错误'}`);
  }
  return data;
}

function stripInternal(entry) {
  const copy = { ...entry };
  delete copy._sourceImagePath;
  return copy;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || (!args.inspect && !args.sync)) {
    printHelp();
    return;
  }
  const endpoint = normalizeEndpoint(args.url);

  if (args.inspect) {
    if (!endpoint || !args.password) {
      throw new Error('请通过 PTE_API_URL / PTE_APP_PASSWORD（或 --url / --password）提供线上地址与访问密码。');
    }
    const cloud = await fetchCloudProgress(endpoint, args.password);
    const entries = Array.isArray(cloud.answerEntries) ? cloud.answerEntries : [];
    console.log(`云端当前修订号：${cloud.syncRevision}，答案库总计：${entries.length} 条\n`);
    const counts = new Map();
    for (const entry of entries) {
      const t = (entry.examType || '未分类').trim();
      counts.set(t, (counts.get(t) || 0) + 1);
    }
    console.log('各题型统计：', [...counts.entries()].map(([k, v]) => `${k}: ${v}`).join(' · ') || '无');
    console.log('');
    for (const examType of args.types) {
      const list = entries.filter((entry) => (entry.examType || '').trim() === examType);
      console.log(`=== ${examType}（共 ${list.length} 条）===`);
      if (!list.length) {
        console.log('  （空）\n');
        continue;
      }
      list.forEach((entry, idx) => {
        const refs = (entry.platformRefs || []).map((r) => `${r.platform} #${r.questionNumber}`).join(', ') || '无题号';
        const extras = [
          entry.imageVersion ? '含图' : '',
          entry.phrases?.length ? `${entry.phrases.length}词组` : '',
          entry.logicZh?.length ? '含逻辑' : '',
          entry.answerZh ? '含译文' : '',
        ].filter(Boolean).join(' / ');
        console.log(`  ${String(idx + 1).padStart(2, '0')}. ${entry.title} [${refs}]${extras ? ` (${extras})` : ''}`);
      });
      console.log('');
    }
    return;
  }

  // Load datasets
  const datasets = [];
  if (args.input) {
    if (args.types.length !== 1) throw new Error('使用 --input 时必须通过 --type 指定单一题型。');
    datasets.push({ examType: args.types[0], entries: loadGenericJson(args.input, args.platform) });
  } else {
    for (const examType of args.types) {
      if (examType === 'DI') datasets.push({ examType, entries: loadDiEntries(args.diDir) });
      else if (examType === 'RL') datasets.push({ examType, entries: loadRlEntries(args.rlDir) });
      else if (examType === 'RTS') datasets.push({ examType, entries: loadRtsEntries(args.rtsDir) });
      else throw new Error(`未知内置题型 ${examType}，请使用 --input 指定 JSON 文件。`);
    }
  }

  console.log(`待同步题型：${datasets.map((d) => `${d.examType}(${d.entries.length}题)`).join(' · ')}`);
  console.log(`模式：${args.dryRun ? '预演（不写入）' : args.replaceTypes ? '替换指定题型后写入' : '按题号增量更新/新增'}\n`);

  for (const { examType, entries } of datasets) {
    const imgCount = entries.filter((e) => e.image).length;
    const totalImgKb = Math.round(entries.reduce((sum, e) => sum + (e.image ? e.image.length * 0.75 : 0), 0) / 1024);
    const phraseCount = entries.reduce((sum, e) => sum + (e.phrases?.length || 0), 0);
    console.log(`[${examType}] ${entries.length} 条答案 · ${phraseCount} 条词组 · ${imgCount} 张配图（约 ${totalImgKb} KB）`);
  }

  if (args.dryRun) {
    if (endpoint && args.password) {
      const cloud = await fetchCloudProgress(endpoint, args.password);
      const existing = Array.isArray(cloud.answerEntries) ? cloud.answerEntries : [];
      console.log(`\n云端当前修订号：${cloud.syncRevision}`);
      for (const { examType, entries } of datasets) {
        const oldList = existing.filter((e) => (e.examType || '').trim() === examType);
        const oldKeys = new Set(oldList.flatMap((e) => (e.platformRefs || []).map((r) => `${r.platform}:${cleanQuestionNumber(r.questionNumber)}`)));
        let updateCount = 0;
        let addCount = 0;
        for (const item of entries) {
          const hit = item.platformRefs.some((r) => oldKeys.has(`${r.platform}:${cleanQuestionNumber(r.questionNumber)}`));
          if (hit) updateCount++;
          else addCount++;
        }
        if (args.replaceTypes) {
          console.log(`  ${examType}: 将清除现有 ${oldList.length} 条，替换为 ${entries.length} 条`);
        } else {
          console.log(`  ${examType}: 现有 ${oldList.length} 条 → 预计更新 ${updateCount} 条、新增 ${addCount} 条`);
        }
      }
    }
    console.log('\n预演完成（未修改云端数据）。');
    return;
  }

  if (!endpoint || !args.password) {
    throw new Error('实际写入时必须通过 PTE_API_URL / PTE_APP_PASSWORD（或 --url / --password）提供线上地址与访问密码。');
  }

  const initial = await fetchCloudProgress(endpoint, args.password);
  let revision = initial.syncRevision;
  console.log(`\n已拉取云端基准修订号：${revision}`);

  for (const { examType, entries } of datasets) {
    if (!entries.length && !args.replaceTypes) {
      console.log(`跳过 ${examType}（本地无条目）。`);
      continue;
    }
    const hasImages = entries.some((e) => Boolean(e.image));
    const batchSize = hasImages ? 5 : 15;
    const chunks = [];
    for (let i = 0; i < entries.length; i += batchSize) {
      chunks.push(entries.slice(i, i + batchSize).map(stripInternal));
    }
    if (!chunks.length && args.replaceTypes) chunks.push([]);

    for (let batchIdx = 0; batchIdx < chunks.length; batchIdx++) {
      const replaceExamType = args.replaceTypes && batchIdx === 0;
      const result = await postSyncBatch(endpoint, args.password, revision, {
        examType,
        replaceExamType,
        entries: chunks[batchIdx],
      });
      revision = result.revision;
      console.log(`  ✓ ${examType} 批次 ${batchIdx + 1}/${chunks.length}（${chunks[batchIdx].length} 条${replaceExamType ? '，已替换旧记录' : ''}）→ 新修订号 ${revision}`);
    }
  }

  console.log(`\n全部同步完成，当前云端修订号：${revision}。`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`错误：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
