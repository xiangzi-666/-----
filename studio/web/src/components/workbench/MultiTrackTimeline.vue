<script setup lang="ts">
import { computed } from 'vue';
import { NTag, NText } from 'naive-ui';
import type { AudioJobSummary, PlanVersion } from '../../api/client';
import type { NormalizedShot } from '../../stores/workbench';

const props = defineProps<{
  plan: PlanVersion | null;
  shots: NormalizedShot[];
  selectedShotId: string | null;
  fps: number;
  totalFrames: number;
  playheadSeconds: number;
  audioSummary?: AudioJobSummary | null;
}>();

const emit = defineEmits<{
  (e: 'select-shot', shot: NormalizedShot): void;
  (e: 'seek', seconds: number): void;
}>();

const totalSeconds = computed(() => {
  const fromFrames = props.totalFrames > 0 ? props.totalFrames / (props.fps || 30) : 0;
  const fromAudio = Number(props.audioSummary?.audio?.duration ?? 0);
  return Math.max(fromFrames, fromAudio, 1);
});

const playheadPct = computed(() => {
  const p = (props.playheadSeconds / totalSeconds.value) * 100;
  return `${Math.max(0, Math.min(100, p))}%`;
});

function pctWidth(durationSec: number) {
  return `${Math.max(2, (durationSec / totalSeconds.value) * 100)}%`;
}

function pctLeft(startSec: number) {
  return `${Math.max(0, Math.min(98, (startSec / totalSeconds.value) * 100))}%`;
}

const dialogueItems = computed(() => {
  const cues = props.audioSummary?.audio?.cues;
  if (Array.isArray(cues) && cues.length) {
    return cues.map((c, idx) => ({
      id: `cue-${idx}`,
      text: String(c.text ?? `台词 ${idx + 1}`),
      start: Number(c.start ?? 0),
      end: Number(c.end ?? Number(c.start ?? 0) + 1.5),
    }));
  }
  const lines = props.plan?.dialogue?.lines ?? [];
  const starts = props.plan?.dialogue?.starts ?? [];
  if (!lines.length) return [];
  const step = totalSeconds.value / lines.length;
  return lines.map((raw, idx) => {
    const text = typeof raw === 'string' ? raw : String((raw as Record<string, unknown>)?.text ?? '');
    const s = Number.isFinite(Number(starts[idx])) ? Number(starts[idx]) : idx * step;
    return {
      id: `dlg-${idx}`,
      text,
      start: s,
      end: Math.min(totalSeconds.value, s + Math.max(0.8, step * 0.85)),
    };
  });
});

const sfxCues = computed(() => {
  const cues: Array<{ id: string; label: string; start: number }> = [];
  for (const shot of props.shots) {
    for (const ev of shot.events) {
      const relFrame = Number(ev.start_frame ?? ev.startFrame ?? 0);
      const absSec = (shot.startFrame + relFrame) / (props.fps || 30);
      cues.push({
        id: String(ev.id ?? `${shot.id}-${cues.length}`),
        label: `${String(ev.type ?? 'sfx')}${ev.subject ? `·${ev.subject}` : ''}`,
        start: absSec,
      });
    }
  }
  return cues;
});

function onTrackClick(e: MouseEvent) {
  const el = e.currentTarget as HTMLElement;
  const rect = el.getBoundingClientRect();
  if (!rect.width) return;
  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  emit('seek', Number((ratio * totalSeconds.value).toFixed(3)));
}
</script>

<template>
  <div class="mt-card">
    <div class="mt-header">
      <div class="mt-title-group">
        <NText strong style="font-size: 13px">多轨时间轴</NText>
        <NTag size="tiny" :bordered="false">{{ shots.length }} 镜头</NTag>
        <NTag size="tiny" :bordered="false">{{ totalFrames }} 帧 · {{ totalSeconds.toFixed(1) }}s</NTag>
      </div>
      <NText depth="3" style="font-size: 11.5px">
        点击镜头块原地切换检查器；点击轨道任意位置跳转播放头
      </NText>
    </div>

    <div class="mt-tracks" @click="onTrackClick">
      <!-- Playhead Line -->
      <div class="mt-playhead" :style="{ left: playheadPct }" />

      <!-- Track 1: Video / Shots -->
      <div class="mt-row">
        <div class="mt-label">画面分镜</div>
        <div class="mt-lane">
          <button
            v-for="shot in shots"
            :key="shot.id"
            type="button"
            class="mt-shot-block"
            :class="{ selected: selectedShotId === shot.id }"
            :style="{ width: pctWidth(shot.durationSeconds) }"
            :title="`${shot.id} · ${shot.startFrame}–${shot.endFrame}帧 (${shot.durationSeconds.toFixed(2)}s) ${shot.description}`"
            @click.stop="emit('select-shot', shot)"
          >
            <span class="mt-shot-id">{{ shot.id }}</span>
            <span class="mt-shot-dur">{{ shot.durationSeconds.toFixed(1) }}s</span>
          </button>
        </div>
      </div>

      <!-- Track 2: Subtitles / Dialogue -->
      <div class="mt-row">
        <div class="mt-label">台词字幕</div>
        <div class="mt-lane mt-lane-rel">
          <div
            v-for="dlg in dialogueItems"
            :key="dlg.id"
            class="mt-dlg-block"
            :style="{
              left: pctLeft(dlg.start),
              width: pctWidth(Math.max(0.4, dlg.end - dlg.start)),
            }"
            :title="`${dlg.start.toFixed(2)}s: ${dlg.text}`"
            @click.stop="emit('seek', dlg.start)"
          >
            {{ dlg.text }}
          </div>
          <span v-if="!dialogueItems.length" class="mt-lane-empty">暂无配音台词</span>
        </div>
      </div>

      <!-- Track 3: Events / SFX Cues -->
      <div class="mt-row">
        <div class="mt-label">动作 / 音效</div>
        <div class="mt-lane mt-lane-rel">
          <button
            v-for="cue in sfxCues"
            :key="cue.id"
            type="button"
            class="mt-cue-pill"
            :style="{ left: pctLeft(cue.start) }"
            :title="`${cue.label} @ ${cue.start.toFixed(2)}s`"
            @click.stop="emit('seek', cue.start)"
          >
            {{ cue.label }}
          </button>
          <span v-if="!sfxCues.length" class="mt-lane-empty">无显式事件线索</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mt-card {
  background: var(--panel);
  border: 1px solid var(--line-soft);
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.mt-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.mt-title-group {
  display: flex;
  align-items: center;
  gap: 6px;
}

.mt-tracks {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  background: var(--raised);
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  padding: 8px;
  overflow: hidden;
  cursor: pointer;
}

.mt-playhead {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--accent);
  box-shadow: 0 0 6px rgba(226, 169, 78, 0.7);
  pointer-events: none;
  z-index: 4;
}

.mt-row {
  display: grid;
  grid-template-columns: 72px minmax(0, 1fr);
  gap: 8px;
  align-items: center;
}

.mt-label {
  font-size: 11px;
  color: var(--text-3);
  white-space: nowrap;
}

.mt-lane {
  display: flex;
  gap: 2px;
  min-height: 28px;
  background: #111418;
  border-radius: 4px;
  padding: 2px;
  overflow: hidden;
}

.mt-lane-rel {
  position: relative;
  display: block;
}

.mt-shot-block {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 0 6px;
  height: 24px;
  border-radius: 4px;
  border: 1px solid var(--line);
  background: #1b2028;
  color: var(--text-2);
  cursor: pointer;
  font-size: 11.5px;
  overflow: hidden;
  min-width: 0;
}

.mt-shot-block:hover {
  border-color: rgba(226, 169, 78, 0.55);
}

.mt-shot-block.selected {
  background: var(--accent-dim);
  border-color: var(--accent);
  color: var(--accent);
}

.mt-shot-id {
  font-weight: 600;
  white-space: nowrap;
}

.mt-shot-dur {
  font-size: 10.5px;
  color: var(--text-3);
  white-space: nowrap;
}

.mt-dlg-block {
  position: absolute;
  top: 3px;
  height: 22px;
  padding: 0 6px;
  border-radius: 4px;
  background: rgba(121, 167, 201, 0.22);
  border: 1px solid rgba(121, 167, 201, 0.45);
  color: #cde3f5;
  font-size: 11px;
  line-height: 20px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mt-cue-pill {
  position: absolute;
  top: 4px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(70, 184, 132, 0.18);
  border: 1px solid rgba(70, 184, 132, 0.45);
  color: #9be3c2;
  font-size: 10.5px;
  white-space: nowrap;
  cursor: pointer;
}

.mt-lane-empty {
  font-size: 11px;
  color: var(--text-3);
  line-height: 24px;
  padding-left: 8px;
}
</style>
