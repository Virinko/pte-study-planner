<script setup lang="ts">
import { ChevronDown } from '@lucide/vue';
import { familiarityOptions } from './normalize';
import type { Familiarity } from './types';

defineProps<{ value: Familiarity; editLabel?: string }>();
defineEmits<{ change: [value: Familiarity] }>();
const levels = {
  生: { label: '生疏', color: '#C23B5B', bg: '#FDF1F3', percent: 25 },
  半熟: { label: '模糊', color: '#B45309', bg: '#FFF7ED', percent: 50 },
  熟: { label: '熟练', color: '#1D4ED8', bg: '#EFF6FF', percent: 75 },
  可默写: { label: '通关', color: '#157347', bg: '#ECFDF3', percent: 100 },
} satisfies Record<Familiarity, { label: string; color: string; bg: string; percent: number }>;
</script>

<template>
  <span class="fam-pill" :style="{ color: levels[value].color, background: levels[value].bg }">
    <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
      <template v-if="value === '可默写'">
        <circle cx="8" cy="8" r="7" fill="currentColor" />
        <path d="m4.5 8 2.3 2.4 4.7-5" fill="none" stroke="white" stroke-width="1.8" />
      </template>
      <g v-else fill="none" stroke="currentColor" stroke-width="2.2" transform="rotate(-90 8 8)">
        <circle cx="8" cy="8" r="5.5" opacity=".22" />
        <circle cx="8" cy="8" r="5.5" pathLength="100" :stroke-dasharray="levels[value].percent + ' 100'" />
      </g>
    </svg>
    {{ levels[value].label }}
    <template v-if="editLabel">
      <ChevronDown :size="12" aria-hidden="true" />
      <select :aria-label="editLabel" :value="value" @change="$emit('change', ($event.target as HTMLSelectElement).value as Familiarity)">
        <option v-for="key in familiarityOptions" :key="key" :value="key">{{ levels[key].label }}</option>
      </select>
    </template>
  </span>
</template>

<style scoped>
.fam-pill {
  position: relative;
  display: inline-flex;
  flex: none;
  width: fit-content;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 17px;
  font-weight: 500;
  white-space: nowrap;
}
.fam-pill:focus-within { outline: 2px solid #5b46b8; }
.fam-pill select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
</style>
