/* 16:9 横屏预览播放器：成片视频 / Godot 预演帧 / 空态 */
import { element, fmtTime } from './ui.js';

export function createPlayer({
  finalJob = null,
  preview = null,
  fps = 30,
  at = 0,
  onTime = () => {},
  emptyText = '该版本还没有可播放的画面。提交制作后，这里会播放真实成片或预演帧。',
} = {}) {
  const frames = Number(preview?.frames) || 0;
  let mode = finalJob ? 'final' : (preview && frames ? 'preview' : 'none');
  let lastSeconds = Number(at) || 0;
  let previewTimer = null;
  let decodeTimer = null;
  const stage = element('div', { class: 'player-stage' });
  const tabs = element('div', { class: 'player-tabs' });
  const position = element('div', { class: 'player-position', role: 'status' }, '—');
  const toggles = new Map();

  let video = null;
  if (finalJob) {
    video = element('video', {
      controls: true, preload: 'metadata', playsinline: true,
      src: `/api/jobs/${finalJob.id}/files/final.mp4`,
    });
    video.addEventListener('loadedmetadata', () => {
      if (Number(at) > 0) video.currentTime = Math.min(Number(at), Math.max(0, video.duration - 0.05));
    }, { once: true });
    video.addEventListener('timeupdate', () => {
      lastSeconds = video.currentTime;
      position.textContent = `${fmtTime(video.currentTime)} / ${video.duration ? fmtTime(video.duration) : '—'} · 横屏成片`;
      onTime(video.currentTime);
    });
    video.addEventListener('error', () => {
      if (frames) { switchMode('preview', '本机浏览器暂时无法解码该成片，已切换到预演帧；成片文件仍可在任务详情打开。'); return; }
      video.hidden = true;
      stage.append(element('div', { class: 'player-placeholder' },
        '成片文件已生成，但本机浏览器无法直接解码播放（测试流水线的占位视频无有效画面）。',
        element('br', {}),
        element('a', { href: `/api/jobs/${finalJob.id}/files/final.mp4`, target: '_blank', rel: 'noopener' }, '打开成片文件'),
        ' 或在真实渲染服务产出后重新播放。'));
    });
    stage.append(video);
    if (frames) {
      decodeTimer = setTimeout(() => {
        decodeTimer = null;
        if (mode !== 'final' || video.readyState >= 1 || document.visibilityState !== 'visible') return;
        switchMode('preview', '本机浏览器暂未开始解码成片，已切换到预演帧；可点“成片”重试。');
      }, 5000);
    }
  }

  let image = null;
  let frame = Math.round(lastSeconds * fps);
  let range = null;
  let playButton = null;
  if (preview && frames) {
    image = element('img', { class: 'media', alt: '预演帧', loading: 'eager' });
    const showFrame = () => {
      frame = Math.max(0, Math.min(frames - 1, Math.round(frame)));
      image.src = `/api/preview/${preview.job_id}/frame/${frame}`;
      if (range) range.value = String(frame);
      const seconds = frame / fps;
      lastSeconds = seconds;
      position.textContent = `${fmtTime(seconds)} / ${fmtTime(frames / fps)} · 预演帧 ${frame}/${frames}`;
      onTime(seconds);
    };
    playButton = element('button', { type: 'button' }, '播放预演');
    playButton.addEventListener('click', () => {
      if (previewTimer) { clearInterval(previewTimer); previewTimer = null; playButton.textContent = '播放预演'; return; }
      playButton.textContent = '暂停预演';
      previewTimer = setInterval(() => {
        frame = frame + 1 >= frames ? 0 : frame + 1;
        showFrame();
      }, Math.max(33, 1000 / fps));
    });
    range = element('input', { type: 'range', min: '0', max: String(frames - 1), value: '0', step: '1', 'aria-label': '预演帧位置' });
    range.addEventListener('input', () => {
      if (previewTimer) { clearInterval(previewTimer); previewTimer = null; playButton.textContent = '播放预演'; }
      frame = Number(range.value);
      showFrame();
    });
  }

  function switchMode(target, notice = '') {
    mode = target;
    if (video) video.pause();
    if (notice) position.textContent = notice;
    if (target === 'preview' && image) {
      frame = Math.round(lastSeconds * fps);
      showFrame();
    }
    if (target === 'final' && video) {
      video.currentTime = lastSeconds;
      video.play().catch(() => {});
    }
    for (const [id, toggle] of toggles) toggle.setAttribute('aria-pressed', String(id === target));
  }

  if (finalJob && preview && frames) {
    for (const [id, text] of [['final', '成片'], ['preview', '预演帧']]) {
      const toggle = element('button', { type: 'button', 'aria-pressed': String(mode === id) }, text);
      toggle.addEventListener('click', () => switchMode(id));
      toggles.set(id, toggle);
      tabs.append(toggle);
    }
    if (mode === 'preview' && image) { frame = Math.round(lastSeconds * fps); showFrame(); }
  } else if (preview && frames && image) {
    showFrame();
  }

  if (mode === 'none') {
    stage.append(element('div', { class: 'player-placeholder' }, emptyText));
  }

  const controls = element('div', { class: 'player-controls' },
    image ? playButton : null,
    image ? range : null,
    element('a', { class: 'muted', href: finalJob ? `/api/jobs/${finalJob.id}/files/final.mp4` : '#', target: '_blank', rel: 'noopener', hidden: !finalJob }, '在新标签打开成片文件'),
    position);

  return {
    node: element('div', { class: 'player' }, tabs, stage, controls),
    seek(seconds) {
      const value = Math.max(0, Number(seconds) || 0);
      lastSeconds = value;
      if (mode === 'final' && video) video.currentTime = Math.min(value, video.duration || value);
      else if (image) { frame = Math.round(value * fps); showFrame(); }
      onTime(value);
    },
    play() {
      if (mode === 'final' && video) video.play().catch(() => {});
      else if (playButton && !previewTimer) playButton.click();
    },
    pause() {
      if (video) video.pause();
      if (previewTimer) { clearInterval(previewTimer); previewTimer = null; if (playButton) playButton.textContent = '播放预演'; }
    },
    currentTime: () => (mode === 'final' && video ? video.currentTime : lastSeconds),
    destroy() {
      if (decodeTimer) clearTimeout(decodeTimer);
      if (previewTimer) clearInterval(previewTimer);
    },
    mode: () => mode,
  };
}
