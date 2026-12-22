<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { Bold, Italic, List, PencilLine, Save, Search, Trash2, X } from '@lucide/vue';
import { formatTime, normalizeNoteExamTypes, noteExamTypeOptions } from './normalize';
import { todayIso } from './planner';
import type { DailyNoteEntry, StudyData } from './types';

const props = defineProps<{
  active: boolean;
  data: Readonly<StudyData>;
  saveLocal: (next: StudyData) => boolean;
  taskTypeColor: (type: string, index: number) => string;
}>();

const selectedNoteDate = ref(todayIso());
const noteDraft = ref('');
const selectedNoteExamTypes = ref<string[]>([]);
const editingNoteId = ref('');
const noteEditorRef = ref<HTMLDivElement | null>(null);
const noteSearch = ref('');
const noteTypeFilter = ref('全部');

const noteRows = computed(() => Object.entries(props.data.dailyNotes || {})
  .flatMap(([date, notes]) => (notes || []).map((note) => ({ ...note, date: note.date || date })))
  .filter((note) => !isNoteContentEmpty(note.content))
  .sort((a, b) => b.createdAt.localeCompare(a.createdAt)));

const availableFilterTypes = computed(() => {
  const used = new Set(noteRows.value.flatMap((row) => noteExamTypes(row)));
  const ordered = noteExamTypeOptions.filter((option) => used.has(option));
  const extras = [...used].filter((option) => !ordered.includes(option));
  return ['全部', ...ordered, ...extras];
});

const filteredNoteRows = computed(() => {
  const keyword = noteSearch.value.trim().toLocaleLowerCase();
  return noteRows.value.filter((row) => {
    const types = noteExamTypes(row);
    if (noteTypeFilter.value !== '全部' && !types.includes(noteTypeFilter.value)) return false;
    if (!keyword) return true;
    return [row.date, row.time, ...types, noteTextContent(row.content)]
      .some((value) => value.toLocaleLowerCase().includes(keyword));
  });
});

function noteExamTypes(note: DailyNoteEntry) {
  return normalizeNoteExamTypes(note.examTypes || [note.examType], Boolean(note.examType));
}

function toggleNoteExamType(type: string) {
  const current = new Set(selectedNoteExamTypes.value);
  if (current.has(type)) current.delete(type);
  else current.add(type);
  selectedNoteExamTypes.value = normalizeNoteExamTypes([...current]);
}

function noteTypeColor(type: string) {
  const index = Math.max(0, noteExamTypeOptions.indexOf(type));
  return type === '综合' ? '#7c3aed' : props.taskTypeColor(type, index);
}

function noteTypeStyle(type: string) {
  const background = noteTypeColor(type);
  return { color: '#fff', background, borderColor: background };
}

function noteChipStyle(type: string) {
  return { '--note-chip-color': noteTypeColor(type) };
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderInlineMarkdown(value: string) {
  return escapeHtml(value)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>');
}

function renderNoteMarkdown(value: string) {
  const lines = value.split(/\r?\n/);
  const html: string[] = [];
  let inList = false;
  for (const line of lines) {
    const listMatch = line.match(/^\s*[-*]\s+(.+)$/);
    if (listMatch) {
      if (!inList) {
        html.push('<ul>');
        inList = true;
      }
      html.push(`<li>${renderInlineMarkdown(listMatch[1])}</li>`);
      continue;
    }
    if (inList) {
      html.push('</ul>');
      inList = false;
    }
    html.push(line.trim() ? `<p>${renderInlineMarkdown(line)}</p>` : '<br>');
  }
  if (inList) html.push('</ul>');
  return html.join('');
}

function isHtmlNote(value: string) {
  return /<\/?[a-z][\s\S]*>/i.test(value);
}

function sanitizeNoteHtml(value: string) {
  if (typeof document === 'undefined') return escapeHtml(value);
  const template = document.createElement('template');
  template.innerHTML = value;
  const allowedTags = new Set(['B', 'STRONG', 'I', 'EM', 'UL', 'OL', 'LI', 'P', 'DIV', 'BR', 'CODE']);
  const cleanNode = (node: Node) => {
    [...node.childNodes].forEach((child) => {
      if (child.nodeType === Node.ELEMENT_NODE) {
        const element = child as HTMLElement;
        if (!allowedTags.has(element.tagName)) {
          if (element.tagName === 'SCRIPT' || element.tagName === 'STYLE') {
            element.remove();
            return;
          }
          cleanNode(element);
          element.replaceWith(...Array.from(element.childNodes));
          return;
        }
        [...element.attributes].forEach((attr) => element.removeAttribute(attr.name));
        cleanNode(element);
      } else if (child.nodeType !== Node.TEXT_NODE) {
        child.remove();
      }
    });
  };
  cleanNode(template.content);
  return template.innerHTML;
}

function renderNoteContent(value: string) {
  return isHtmlNote(value) ? sanitizeNoteHtml(value) : renderNoteMarkdown(value);
}

function noteTextContent(value: string) {
  if (typeof document === 'undefined') return value.replace(/<[^>]+>/g, '').trim();
  const container = document.createElement('div');
  container.innerHTML = renderNoteContent(value);
  return (container.textContent || '').replace(/\u00a0/g, ' ').trim();
}

function isNoteContentEmpty(value: string) {
  return !noteTextContent(value);
}

function setNoteEditorHtml(value: string) {
  const editor = noteEditorRef.value;
  if (!editor) return;
  editor.innerHTML = value ? renderNoteContent(value) : '';
  noteDraft.value = sanitizeNoteHtml(editor.innerHTML).trim();
}

function syncNoteDraftFromEditor() {
  const editor = noteEditorRef.value;
  if (!editor) return;
  noteDraft.value = sanitizeNoteHtml(editor.innerHTML).trim();
}

function ensureEditorFocus() {
  noteEditorRef.value?.focus();
}

function editorSelectionRange() {
  const editor = noteEditorRef.value;
  const selection = window.getSelection();
  if (!editor || !selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  return editor.contains(range.commonAncestorContainer) ? range : null;
}

function formatNote(command: 'bold' | 'italic' | 'insertUnorderedList') {
  ensureEditorFocus();
  document.execCommand(command, false);
  syncNoteDraftFromEditor();
}

function formatInlineCode() {
  const editor = noteEditorRef.value;
  if (!editor) return;
  ensureEditorFocus();
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) return;
  const selectedText = selection.toString() || '文本';
  const code = document.createElement('code');
  code.textContent = selectedText;
  range.deleteContents();
  range.insertNode(code);
  placeCursorAfterElement(code);
  syncNoteDraftFromEditor();
}

function closestNoteElement(node: Node | null, tagName: string) {
  const editor = noteEditorRef.value;
  let current = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node as Element | null;
  while (current && current !== editor) {
    if (current.tagName === tagName) return current;
    current = current.parentElement;
  }
  return null;
}

function placeCursorAfterElement(element: Element) {
  const range = document.createRange();
  const selection = window.getSelection();
  range.setStartAfter(element);
  range.collapse(true);
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function clearInlineFormattingAfterBreak() {
  const range = editorSelectionRange();
  if (!range) return;
  if (document.queryCommandState('bold')) document.execCommand('bold', false);
  if (document.queryCommandState('italic')) document.execCommand('italic', false);
  const code = closestNoteElement(range.startContainer, 'CODE');
  if (code) placeCursorAfterElement(code);
  syncNoteDraftFromEditor();
}

function handleNoteKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
  window.setTimeout(clearInlineFormattingAfterBreak, 0);
}

function handleNotePaste(event: ClipboardEvent) {
  event.preventDefault();
  const text = event.clipboardData?.getData('text/plain') || '';
  document.execCommand('insertText', false, text);
  syncNoteDraftFromEditor();
}

function selectNoteDate(date: string) {
  selectedNoteDate.value = date;
  editingNoteId.value = '';
}

function saveDailyNote() {
  syncNoteDraftFromEditor();
  const content = sanitizeNoteHtml(noteDraft.value).trim();
  if (isNoteContentEmpty(content)) return;
  const dailyNotes = { ...(props.data.dailyNotes || {}) };
  const existingNotes = dailyNotes[selectedNoteDate.value] || [];
  const now = new Date();
  if (editingNoteId.value) {
    let updatedNote: DailyNoteEntry | undefined;
    for (const [date, notes] of Object.entries(dailyNotes)) {
      const match = notes.find((note) => note.id === editingNoteId.value);
      if (!match) continue;
      updatedNote = {
        ...match,
        date: selectedNoteDate.value,
        examType: selectedNoteExamTypes.value[0] || '综合',
        examTypes: normalizeNoteExamTypes(selectedNoteExamTypes.value),
        content,
        updatedAt: now.toISOString(),
      };
      dailyNotes[date] = notes.filter((note) => note.id !== editingNoteId.value);
      if (!dailyNotes[date].length) delete dailyNotes[date];
      break;
    }
    if (updatedNote) {
      dailyNotes[selectedNoteDate.value] = [updatedNote, ...(dailyNotes[selectedNoteDate.value] || [])];
    }
  } else {
    const entry: DailyNoteEntry = {
      id: crypto.randomUUID(),
      date: selectedNoteDate.value,
      time: formatTime(now.toISOString()),
      examType: selectedNoteExamTypes.value[0] || '综合',
      examTypes: normalizeNoteExamTypes(selectedNoteExamTypes.value),
      content,
      createdAt: now.toISOString(),
    };
    dailyNotes[selectedNoteDate.value] = [entry, ...existingNotes];
  }
  dailyNotes[selectedNoteDate.value] = (dailyNotes[selectedNoteDate.value] || []).filter((note) => !isNoteContentEmpty(note.content));
  if (!dailyNotes[selectedNoteDate.value].length) delete dailyNotes[selectedNoteDate.value];
  if (!props.saveLocal({ ...props.data, dailyNotes })) return;
  resetNoteDraft();
}

function editDailyNote(note: DailyNoteEntry) {
  selectedNoteDate.value = note.date;
  selectedNoteExamTypes.value = noteExamTypes(note);
  noteDraft.value = note.content;
  editingNoteId.value = note.id;
  nextTick(() => {
    setNoteEditorHtml(note.content);
    noteEditorRef.value?.focus();
  });
}

function resetNoteDraft() {
  noteDraft.value = '';
  selectedNoteExamTypes.value = [];
  editingNoteId.value = '';
  nextTick(() => setNoteEditorHtml(''));
}

function deleteDailyNote(date: string, noteId: string) {
  const dailyNotes = { ...(props.data.dailyNotes || {}) };
  dailyNotes[date] = (dailyNotes[date] || []).filter((note) => note.id !== noteId);
  if (!dailyNotes[date]?.length) delete dailyNotes[date];
  if (!props.saveLocal({ ...props.data, dailyNotes })) return;
  if (editingNoteId.value === noteId) resetNoteDraft();
}
</script>

<template>
  <section v-if="active" class="page notes-page">
    <div class="notes-workbench-grid">
      <section class="panel notes-panel note-compose-panel">
        <div class="notes-panel-head">
          <div class="notes-title">
            <span class="notes-title-icon"><PencilLine :size="20" /></span>
            <div>
              <h2>{{ editingNoteId ? '编辑备注' : '每日备注' }}</h2>
              <p>按日期、题型保存复盘和提醒，支持 Markdown 文本。</p>
            </div>
          </div>
          <label class="note-date-control">
            <input
              type="date"
              class="note-date-input"
              aria-label="备注日期"
              :value="selectedNoteDate"
              @input="selectNoteDate(($event.target as HTMLInputElement).value)"
            >
          </label>
        </div>

        <div class="daily-note-editor rich-note-shell">
          <div class="note-toolbar" aria-label="Markdown 工具栏">
            <div class="note-toolbar-left">
              <button type="button" title="加粗" @click="formatNote('bold')"><Bold :size="15" /></button>
              <button type="button" title="斜体" @click="formatNote('italic')"><Italic :size="15" /></button>
              <button type="button" title="项目符号" @click="formatNote('insertUnorderedList')"><List :size="16" /></button>
              <button type="button" title="行内代码" @click="formatInlineCode"><code>`代码`</code></button>
            </div>
            <span class="note-toolbar-hint">纯文本粘贴自动清理格式</span>
          </div>
          <div
            ref="noteEditorRef"
            class="rich-note-editor"
            contenteditable="true"
            data-placeholder="cause /kɔːz/&#10;course 英 /kɔːs/ 美 /kɔːrs/&#10;worn: wear（过去分词）：穿着"
            @input="syncNoteDraftFromEditor"
            @keydown="handleNoteKeydown"
            @paste="handleNotePaste"
          ></div>
        </div>

        <div class="note-tag-picker">
          <div class="note-tag-picker-head">
            <span>关联题型（可多选）</span>
            <small>{{ selectedNoteExamTypes.length ? `已选 ${selectedNoteExamTypes.length} 项` : '未选时默认归为「综合」' }}</small>
          </div>
          <div class="note-type-chips" role="group" aria-label="关联题型">
            <button
              v-for="option in noteExamTypeOptions"
              :key="option"
              type="button"
              class="note-type-chip"
              :class="{ active: selectedNoteExamTypes.includes(option) }"
              :aria-pressed="selectedNoteExamTypes.includes(option)"
              :style="noteChipStyle(option)"
              @click="toggleNoteExamType(option)"
            >
              {{ option }}
            </button>
          </div>
        </div>

        <div class="note-compose-foot">
          <p>可记录单词、语音重点、错题回顾或明日提醒。</p>
          <div class="panel-actions">
            <button class="ghost" type="button" @click="resetNoteDraft"><X :size="15" />{{ editingNoteId ? '取消编辑' : '清空' }}</button>
            <button type="button" @click="saveDailyNote"><Save :size="15" />{{ editingNoteId ? '更新备注' : '保存备注' }}</button>
          </div>
        </div>
      </section>

      <section class="panel notes-panel note-history-panel">
        <div class="notes-history-head">
          <div>
            <h2>历史备注</h2>
            <p>按时间倒序展示，点击「编辑」可载入左侧修改。</p>
          </div>
          <span class="notes-count-pill">共 {{ noteRows.length }} 条</span>
        </div>

        <div v-if="noteRows.length" class="note-history-tools">
          <label class="note-search-box">
            <Search :size="15" aria-hidden="true" />
            <input v-model="noteSearch" type="search" placeholder="搜索备注内容、日期或题型..." aria-label="搜索备注">
          </label>
          <div v-if="availableFilterTypes.length > 2" class="note-filter-pills" role="group" aria-label="按题型筛选备注">
            <button
              v-for="typeOption in availableFilterTypes"
              :key="typeOption"
              type="button"
              :class="{ active: noteTypeFilter === typeOption }"
              :aria-pressed="noteTypeFilter === typeOption"
              @click="noteTypeFilter = typeOption"
            >
              {{ typeOption }}
            </button>
          </div>
        </div>

        <div v-if="filteredNoteRows.length" class="note-list">
          <article v-for="row in filteredNoteRows" :key="row.id" :class="{ 'is-editing': editingNoteId === row.id }">
            <div class="note-list-head">
              <div class="note-list-meta">
                <span class="note-date-badge">{{ row.date }}</span>
                <time>{{ row.time }}</time>
                <span
                  v-for="type in noteExamTypes(row)"
                  :key="type"
                  class="note-type-badge"
                  :style="noteTypeStyle(type)"
                >
                  {{ type }}
                </span>
              </div>
              <div class="note-list-actions">
                <button type="button" title="编辑" @click="editDailyNote(row)"><PencilLine :size="14" />编辑</button>
                <button type="button" title="删除" @click="deleteDailyNote(row.date, row.id)"><Trash2 :size="14" />删除</button>
              </div>
            </div>
            <div class="note-rendered" v-html="renderNoteContent(row.content)"></div>
          </article>
        </div>
        <p v-else class="note-empty-state">
          {{ noteRows.length ? '没有找到符合筛选条件的备注。' : '还没有每日备注，在左侧写下第一条复盘吧。' }}
        </p>
      </section>
    </div>
  </section>
</template>
