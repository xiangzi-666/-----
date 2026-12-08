import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const template = new URL('../../03_证据/I2_I3_集成验收_2026-12-07/inputs/dsl.json', import.meta.url);
const dsl = JSON.parse(readFileSync(template, 'utf8'));
dsl.project.id = 'platform-confirmation';
dsl.project.title = '灯亮之后';
dsl.project.script = { title: '灯亮之后', summary: '检修员点亮指示灯，停下来确认灯光稳定，最后安心离开。',
  beats: ['启动', '观察是否稳定', '确认后离开'] };
const opening = dsl.timeline[0];
opening.intent = '点亮指示灯。唯一一次接触保持在第132帧。';
opening.camera = [
  { id: 'cam-setup', start: 0, duration: 124, action: 'pan', from: { x: 92, y: 129 }, to: { x: 116, y: 126 }, zoom: 2 },
  { id: 'cam-contact', start: 124, duration: 26, action: 'close_up', position: { x: 126, y: 121 }, zoom: 2 },
  { id: 'cam-step-back', start: 150, duration: 150, action: 'pan', from: { x: 124, y: 125 }, to: { x: 96, y: 130 }, zoom: 2 },
];
dsl.timeline.push({ id: 'S02', scene: opening.scene, start: 300, end: 600, intent: '亮灯后先观察，不再接触按钮。',
  camera: [
    { id: 'cam-confirm', start: 300, duration: 145, action: 'pan', from: { x: 97, y: 132 }, to: { x: 122, y: 120 }, zoom: 2 },
    { id: 'cam-confirm-return', start: 445, duration: 155, action: 'pan', from: { x: 128, y: 113 }, to: { x: 108, y: 130 }, zoom: 2 },
  ],
  events: [
    { id: 'observe-step', type: 'move', subject: 'scout', start: 350, duration: 54, to: { x: 105, y: 139 }, facing: 'right' },
    { id: 'observe-idle', type: 'set_state', subject: 'scout', start: 404, duration: 0, state: { action: 'idle' } },
  ] }, { id: 'S03', scene: opening.scene, start: 600, end: 900, intent: '确认后离开，留下仍亮着的指示灯。',
  camera: [
    { id: 'cam-finish', start: 600, duration: 165, action: 'pan', from: { x: 108, y: 128 }, to: { x: 218, y: 130 }, zoom: 2 },
    { id: 'cam-final-light', start: 765, duration: 135, action: 'pan', from: { x: 140, y: 128 }, to: { x: 125, y: 126 }, zoom: 2 },
  ],
  events: [
    { id: 'leave-step', type: 'move', subject: 'scout', start: 651, duration: 120, to: { x: 225, y: 139 }, facing: 'right' },
    { id: 'leave-idle', type: 'set_state', subject: 'scout', start: 771, duration: 0, state: { action: 'idle' } },
  ] });

const script = '先按一下，看看反应。\n灯亮了，再等一会儿。\n指示稳定，可以收工。';

export const sample = { mode: 'import', brief: dsl.project.title, dsl, script, outputLayout: 'portrait',
  voice: '用平实自然的普通话，像一位耐心的检修员。', starts: [0.9, 10.65, 20.5],
  tones: ['起初平稳、按惯例检查。', '轻声提醒自己，逗号处稍停顿。', '语气放松，结尾自然落下。'] };

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(JSON.stringify(process.argv.includes('--request') ? sample : dsl, null, 2));
}
