<script setup lang="ts">
import { X } from '@lucide/vue';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { localDiImageKey } from './diAnswerImage';

const props = defineProps<{ title: string; password: string; version?: string; draft?: string }>();
const imageBox = ref<HTMLElement | null>(null);
const imageDialog = ref<HTMLDialogElement | null>(null);
const visible = ref(false);
const source = ref('');
const failed = ref(false);
let observer: IntersectionObserver | undefined;

onMounted(() => {
  if (!imageBox.value || typeof IntersectionObserver === 'undefined') {
    visible.value = true;
    return;
  }
  observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    visible.value = true;
    observer?.disconnect();
  }, { rootMargin: '160px' });
  observer.observe(imageBox.value);
});
onBeforeUnmount(() => observer?.disconnect());

watch(() => [visible.value, props.version, props.draft, props.password] as const,
  async ([isVisible, version, draft, password], _, onCleanup) => {
    imageDialog.value?.close();
    source.value = '';
    failed.value = false;
    if (draft) {
      source.value = draft;
      return;
    }
    if (!isVisible || !version) return;
    if (import.meta.env.DEV) {
      source.value = localStorage.getItem(localDiImageKey(version)) || '';
      failed.value = !source.value;
      return;
    }
    if (!password) return;
    const controller = new AbortController();
    let url = '';
    onCleanup(() => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    });
    try {
      const response = await fetch(`/api/progress?diImage=${encodeURIComponent(version)}`, {
        headers: { 'x-app-password': password },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error('DI image unavailable');
      const image = await response.blob();
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(image);
      source.value = url;
    } catch {
      if (!controller.signal.aborted) failed.value = true;
    }
  }, { immediate: true });
</script>

<template>
  <div ref="imageBox" class="di-answer-image">
    <button v-if="source && !failed" type="button" class="di-image-thumbnail" :aria-label="`放大题目图片：${title}`" @click="imageDialog?.showModal()">
      <img :src="source" :alt="title" @error="failed = true">
    </button>
    <span v-else class="di-image-status" role="status">{{ failed ? '图片加载失败' : '图片加载中…' }}</span>
    <dialog ref="imageDialog" class="di-image-dialog" :aria-label="title" @click.self="imageDialog?.close()" @keydown.esc.stop>
      <div v-if="source" class="di-image-viewer">
        <button type="button" aria-label="关闭图片" autofocus @click="imageDialog?.close()"><X :size="19" /></button>
        <img :src="source" :alt="title">
      </div>
    </dialog>
  </div>
</template>
