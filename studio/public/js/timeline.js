/* 多轨时间轴：镜头 / 字幕 / 音频，支持缩放、拖动、定位 */
import { element, fmtTime } from './ui.js';

const TRACK_LABELS = [
  ['shots', '镜头'],
  ['subtitles', '字幕'],
  ['audio', '音频'],
];

/* 轨道名固定占位，内容从轨道名右侧开始，避免首块被标签遮住 */
const LABEL_WIDTH = 84;

function endOf(entry, fps) {
  if (Number.isFinite(Number(entry.endSeconds))) return Number(entry.endSeconds);
  if (Number.isFinite(Number(entry.end))) return Number(entry.end) / fps;
  return 0;
}

export function createTimeline({
  duration = 0,
  fps = 30,
  shots = [],
  subtitles = [],
  audio = [],
  selectedId = null,
  onSeek = () => {},
  onSelect = () => {},
  notes = {},
} = {}) {
  let pps = 60;
  let playheadSeconds = 0;
  let currentSelected = selectedId;
  let drag = null;

  const viewport = element('div', { class: 'tl-viewport', 'aria-label': '时间轴，可缩放拖动' });
  const canvas = element('div', { class: 'tl-canvas' });
  viewport.append(canvas);
  const timeLabel = element('span', { class: 'tl-hint mono' }, '00:00.0');
  const zoomRange = element('input', { type: 'range', min: '14', max: '320', value: '60', 'aria-label': '时间轴缩放' });

  function niceStep() {
    for (const step of [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300]) {
      if (step * pps >= 72) return step;
    }
    return 600;
  }

  function render() {
    const lastShot = shots.at(-1);
    const shotEnd = lastShot ? (Number(lastShot.endSeconds) || Number(lastShot.end) / fps || 0) : 0;
    const entryEnd = (entries) => entries.reduce((max, entry) => Math.max(max, endOf(entry, fps)), 0);
    const total = Math.max(duration, shotEnd, entryEnd(subtitles), entryEnd(audio), 8) + 0.5;
    canvas.style.width = `${Math.ceil(LABEL_WIDTH + total * pps)}px`;
    canvas.replaceChildren();
    canvas.append(buildRuler(total));
    for (const [kind, label] of TRACK_LABELS) canvas.append(buildTrack(kind, label, total));
    canvas.append(element('div', { class: 'tl-playhead', style: `left:${LABEL_WIDTH + playheadSeconds * pps}px` }));
    updatePlayhead();
  }

  function buildRuler(total) {
    const ruler = element('div', { class: 'tl-ruler' });
    const step = niceStep();
    for (let t = 0; t <= total; t += step) {
      ruler.append(element('div', { class: 'tick', style: `left:${LABEL_WIDTH + t * pps}px` }, fmtTime(t).replace(/\.\d$/, '')));
    }
    return ruler;
  }

  function buildTrack(kind, label, total) {
    const track = element('div', { class: 'tl-track', 'data-track': kind });
    track.append(element('span', { class: 'tl-track-label' }, label));
    const entries = kind === 'shots' ? shots : kind === 'subtitles' ? subtitles : audio;
    if (!entries.length) {
      track.append(element('span', { class: 'tl-empty-note' }, notes[kind] ?? '暂无内容'));
      return track;
    }
    for (const entry of entries) {
      const start = entry.startSeconds ?? entry.start / fps;
      const end = Math.max(entry.endSeconds ?? entry.end / fps, start + 0.05);
      const block = element('button', {
        type: 'button',
        class: `tl-block${entry.className ? ` ${entry.className}` : ''}${kind === 'shots' && entry.id === currentSelected ? ' selected' : ''}`,
        style: `left:${LABEL_WIDTH + start * pps}px;width:${Math.max((end - start) * pps, 12)}px`,
        'data-shot': kind === 'shots' ? entry.id : null,
      },
        element('b', {}, entry.label ?? entry.id ?? ''),
        entry.detail ? element('span', {}, ` ${entry.detail}`) : null);
      block.addEventListener('click', event => {
        event.stopPropagation();
        if (kind === 'shots') {
          currentSelected = entry.id;
          onSelect(entry.id);
          seek(start);
          render();
        } else {
          seek(start);
        }
      });
      track.append(block);
    }
    return track;
  }

  function seek(seconds) {
    playheadSeconds = Math.max(0, Number(seconds) || 0);
    updatePlayhead();
    onSeek(playheadSeconds);
  }

  function updatePlayhead() {
    const head = canvas.querySelector('.tl-playhead');
    if (head) head.style.left = `${LABEL_WIDTH + playheadSeconds * pps}px`;
    timeLabel.textContent = fmtTime(playheadSeconds);
    const viewLeft = viewport.scrollLeft;
    const viewWidth = viewport.clientWidth;
    const pos = LABEL_WIDTH + playheadSeconds * pps;
    if (pos < viewLeft || pos > viewLeft + viewWidth - 40) {
      viewport.scrollLeft = Math.max(0, pos - viewWidth / 2);
    }
  }

  function setZoom(next) {
    const anchor = (viewport.scrollLeft + viewport.clientWidth / 2 - LABEL_WIDTH) / pps;
    pps = Math.max(14, Math.min(320, next));
    zoomRange.value = String(pps);
    render();
    viewport.scrollLeft = Math.max(0, anchor * pps + LABEL_WIDTH - viewport.clientWidth / 2);
  }

  zoomRange.addEventListener('input', () => setZoom(Number(zoomRange.value)));
  viewport.addEventListener('click', event => {
    if (event.target.closest('.tl-block')) return;
    const rect = viewport.getBoundingClientRect();
    seek((event.clientX - rect.left + viewport.scrollLeft - LABEL_WIDTH) / pps);
  });
  viewport.addEventListener('mousedown', event => {
    if (event.target.closest('.tl-block')) return;
    drag = { x: event.clientX, scroll: viewport.scrollLeft };
    viewport.style.cursor = 'grabbing';
  });
  window.addEventListener('mousemove', event => {
    if (!drag) return;
    viewport.scrollLeft = drag.scroll - (event.clientX - drag.x);
  });
  window.addEventListener('mouseup', () => {
    if (!drag) return;
    drag = null;
    viewport.style.cursor = 'default';
  });

  const toolbar = element('div', { class: 'tl-toolbar' },
    element('span', { class: 'tl-title' }, '时间轴'),
    buttonLike('−', () => setZoom(pps / 1.4), '缩小时间轴'),
    zoomRange,
    buttonLike('＋', () => setZoom(pps * 1.4), '放大时间轴'),
    buttonLike('适配', () => {
      const total = Math.max(duration, 1);
      setZoom(Math.max(14, (viewport.clientWidth - LABEL_WIDTH - 90) / total));
    }, '缩放到整段'),
    timeLabel,
    element('span', { class: 'tl-hint' }, '点击轨道定位播放位置；拖动可平移；镜头块可选中'));

  render();

  return {
    node: element('div', { class: 'tl' }, toolbar, viewport),
    seek,
    setSelected(id) { currentSelected = id; render(); },
    updatePlayhead,
    zoom: setZoom,
  };
}

function buttonLike(text, onClick, title) {
  return element('button', { type: 'button', class: 'ghost', title, onclick: onClick }, text);
}
