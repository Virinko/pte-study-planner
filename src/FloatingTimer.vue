<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { Pause, Play, RotateCw, Save, Trash2 } from '@lucide/vue';
import floatingStyles from './floatingTimer.css?inline';

const props = defineProps<{
  mode?: 'stopwatch' | 'pomodoro';
  name: string;
  accent: string;
  seconds: string;
  paused: boolean;
  active: boolean;
  pending: boolean;
  saving: boolean;
  message: string;
  stage?: 'focus' | 'break';
  complete?: boolean;
  focusSaved?: boolean;
  progressPercent?: number;
  subtitle?: string;
  roundCount?: number;
  savedResult?: boolean;
  canRestart?: boolean;
}>();

const emit = defineEmits<{
  tick: [];
  toggle: [];
  save: [];
  cancel: [];
  continueNext: [];
  restartLast: [];
  openMain: [];
  finishBreak: [];
}>();

const confirmingCancel = ref(false);
const isPomodoro = computed(() => props.mode === 'pomodoro');
const isBreak = computed(() => isPomodoro.value && props.stage === 'break');
const isPomodoroFinishedPhase = computed(() => isPomodoro.value && (isBreak.value || Boolean(props.complete)));

const displayName = computed(() => {
  const base = props.name || '本次练习';
  if (isPomodoro.value && !isBreak.value && (props.roundCount ?? 1) > 1) {
    return `${base} · 第 ${props.roundCount} 轮`;
  }
  return base;
});

const statusLabel = computed(() => {
  if (props.saving) return '保存中';
  if (!props.active) return isPomodoro.value && props.savedResult ? '✓ 已保存' : '已结束';
  if (props.pending) return '待保存';
  if (isPomodoro.value) {
    if (isBreak.value) {
      if (props.complete) return '休息结束';
      return props.paused ? '休息暂停' : '休息中';
    }
    if (props.complete) return '专注完成';
    return props.paused ? '已暂停' : '专注中';
  }
  return props.paused ? '已暂停' : '计时中';
});

const statusClass = computed(() => {
  if (props.saving || props.pending) return {};
  if (!props.active) return isPomodoro.value && props.savedResult ? { 'saved-done': true } : {};
  if (isPomodoro.value) {
    if (isBreak.value) {
      if (props.complete) return { 'break-done': true };
      return props.paused ? { paused: true } : { 'break-running': true };
    }
    if (props.complete) return { 'break-done': true };
    return props.paused ? { paused: true } : { 'focus-running': true };
  }
  return props.paused ? { paused: true } : { running: true };
});

const shellClass = computed(() => {
  if (!isPomodoro.value) return {};
  if (!props.active) return props.savedResult ? { 'is-pomodoro': true, 'is-saved': true } : { 'is-pomodoro': true, 'is-ended': true };
  if (isBreak.value && props.complete) return { 'is-pomodoro': true, 'is-break-done': true };
  if (isBreak.value) return { 'is-pomodoro': true, 'is-break': true };
  if (props.paused) return { 'is-pomodoro': true, 'is-paused': true };
  return { 'is-pomodoro': true, 'is-focus': true };
});

const barWidth = computed(() => `${Math.max(0, Math.min(100, Math.round(props.progressPercent ?? 0)))}%`);

watch(
  () => [props.active, props.name, props.pending, props.saving, props.mode, props.stage],
  () => { confirmingCancel.value = false; },
);

function toggle() {
  confirmingCancel.value = false;
  emit('toggle');
}

function save() {
  confirmingCancel.value = false;
  emit('save');
}

function continueNext() {
  confirmingCancel.value = false;
  emit('continueNext');
}

function restartLast() {
  confirmingCancel.value = false;
  emit('restartLast');
}

function closePopup() {
  confirmingCancel.value = false;
  pipWindow?.close();
}

function openMain() {
  confirmingCancel.value = false;
  emit('openMain');
  try {
    window.focus();
  } catch {
    // Keep going even if the browser rejects programmatic focus.
  }
}

function finishBreak() {
  confirmingCancel.value = false;
  emit('finishBreak');
}

function cancel() {
  if (!props.active || props.saving || props.pending) return;
  if (!confirmingCancel.value) {
    confirmingCancel.value = true;
    return;
  }
  confirmingCancel.value = false;
  emit('cancel');
  try {
    // Keep the focus request inside the confirming click's user activation.
    window.focus();
  } catch {
    // Closing the popup must still succeed if Chrome rejects the focus request.
  }
  pipWindow?.close();
}

type PipWindow = Window & typeof globalThis;
const pip = (window as Window & {
  documentPictureInPicture?: { requestWindow: (options: { width: number; height: number; preferInitialWindowPlacement: boolean }) => Promise<PipWindow> };
}).documentPictureInPicture;
const supported = Boolean(pip) && window.isSecureContext;
const target = shallowRef<HTMLElement | null>(null);
const opening = ref(false);
const openError = ref('');
const isOpen = computed(() => Boolean(target.value));
let pipWindow: PipWindow | null = null;
let interval: number | undefined;

watch(
  () => props.mode,
  (mode) => {
    if (pipWindow && !pipWindow.closed) {
      pipWindow.document.title = mode === 'pomodoro' ? '🍅 PTE 番茄悬浮窗' : 'PTE 悬浮计时';
    }
  },
);

function release() {
  confirmingCancel.value = false;
  if (interval !== undefined) pipWindow?.clearInterval(interval);
  interval = undefined;
  target.value = null;
  pipWindow = null;
}

async function open(requestedMode?: 'stopwatch' | 'pomodoro') {
  if (!pip || opening.value) return;
  const targetMode = requestedMode ?? props.mode ?? 'stopwatch';
  if (pipWindow && !pipWindow.closed) {
    pipWindow.document.title = targetMode === 'pomodoro' ? '🍅 PTE 番茄悬浮窗' : 'PTE 悬浮计时';
    pipWindow.focus();
    return;
  }
  opening.value = true;
  openError.value = '';
  try {
    // requestWindow sizes the content; reserve space for Chrome's title bar.
    // Opening consumes user activation, so resizeTo here would throw before mount.
    const dimensions = targetMode === 'pomodoro'
      ? { width: 274, height: 146 }
      : { width: 240, height: 116 };
    pipWindow = await pip.requestWindow({ ...dimensions, preferInitialWindowPlacement: false });
    pipWindow.document.title = targetMode === 'pomodoro' ? '🍅 PTE 番茄悬浮窗' : 'PTE 悬浮计时';
    const style = pipWindow.document.createElement('style');
    style.textContent = floatingStyles;
    pipWindow.document.head.append(style);
    pipWindow.addEventListener('pagehide', release, { once: true });
    target.value = pipWindow.document.body;
    // Run the display clock in the visible window when the planner tab is hidden.
    interval = pipWindow.setInterval(() => emit('tick'), 250);
    emit('tick');
  } catch {
    pipWindow?.close();
    release();
    openError.value = '悬浮计时窗未能加载，请重试打开。';
  } finally {
    opening.value = false;
  }
}

onBeforeUnmount(() => {
  pipWindow?.close();
  release();
});
defineExpose({ open, supported, isOpen, opening, openError });
</script>

<template>
  <Teleport v-if="target" :to="target">
    <div v-if="isPomodoro" class="floating-progress" aria-hidden="true">
      <i :class="shellClass" :style="{ width: barWidth }" />
    </div>
    <main class="floating-timer" :class="shellClass">
      <header>
        <i :style="{ background: (isBreak && !complete) || (!active && isPomodoro && savedResult) ? '#10b981' : accent }" />
        <h1 :title="displayName">{{ displayName }}</h1>
        <span class="floating-state" :class="statusClass">
          {{ statusLabel }}
        </span>
      </header>
      <div class="floating-clock-block">
        <div class="floating-time" :class="{ 'is-saved': !active && isPomodoro && savedResult }" :aria-label="isPomodoro ? (active ? '剩余时间' : '本次保存用时') : '本次用时'">{{ seconds }}</div>
        <div v-if="isPomodoro && subtitle" class="floating-subtitle" :class="{ 'is-saved': !active && savedResult }" :title="subtitle">{{ subtitle }}</div>
      </div>
      <div v-if="active && !isPomodoroFinishedPhase" class="floating-actions">
        <button type="button" :disabled="saving || pending" @click="toggle">
          <Play v-if="paused" :size="13" /><Pause v-else :size="13" />{{ paused ? '继续' : '暂停' }}
        </button>
        <button type="button" class="floating-save" :class="{ 'is-rose': isPomodoro }" :disabled="saving" @click="save">
          <Save :size="13" />{{ saving ? '保存中' : pending ? '重试' : '保存' }}
        </button>
        <button type="button" class="floating-cancel" :class="{ 'is-confirming': confirmingCancel }" :disabled="saving || pending" @click="cancel">
          <Trash2 v-if="!confirmingCancel" :size="13" />{{ confirmingCancel ? '确认取消' : '取消' }}
        </button>
      </div>
      <div v-else-if="active && isPomodoroFinishedPhase" class="floating-actions is-pomo-next">
        <button
          type="button"
          class="floating-save"
          :class="focusSaved || complete ? 'is-rose' : 'is-mint'"
          :disabled="saving"
          @click="continueNext"
        >
          <RotateCw :size="12" />{{ !focusSaved && !complete ? '存并下一轮' : '继续下一轮' }}
        </button>
        <button type="button" class="floating-fill" :disabled="saving" @click="openMain">填进度</button>
        <button
          v-if="!focusSaved"
          type="button"
          class="floating-secondary"
          :disabled="saving"
          @click="save"
        >{{ complete ? '保存' : '仅保存' }}</button>
        <button
          v-else
          type="button"
          class="floating-secondary"
          :disabled="saving"
          @click="finishBreak"
        >{{ complete ? '关闭' : '结束' }}</button>
      </div>
      <div v-else-if="!active && isPomodoro" class="floating-actions" :class="canRestart ? 'is-pomo-saved' : 'is-pomo-ended'">
        <button
          v-if="canRestart"
          type="button"
          class="floating-save is-rose"
          @click="restartLast"
        >
          <RotateCw :size="12" />再来一轮
        </button>
        <button type="button" class="floating-fill" @click="openMain">回主窗</button>
        <button type="button" class="floating-secondary" @click="closePopup">关闭</button>
      </div>
      <p v-if="message" class="floating-message" :title="message" role="status">{{ message }}</p>
    </main>
  </Teleport>
</template>
