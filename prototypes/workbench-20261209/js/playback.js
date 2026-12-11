/* 播放器共享状态：视图重建时保留播放进度。 */
export const playback = {
  time: 0,
  playing: false,
  planId: null,
  versionId: null,
  shotId: null,
  final: false,
  showSubtitles: true,
  safe: false,
  loop: false,
  compareSide: 'after',
  reviewMode: false,
};

export function resetPlayback({ time = 0, planId = null, versionId = null, shotId = null, final = false } = {}) {
  playback.time = time;
  playback.planId = planId;
  playback.versionId = versionId;
  playback.shotId = shotId;
  playback.final = final;
  playback.compareSide = 'after';
}

export function seek(time) {
  playback.time = Math.max(0, Number(time) || 0);
}
