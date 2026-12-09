import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

import {
  PORTRAIT_PROFILE, LANDSCAPE_PROFILE, profileFor,
  windowForCamera, safeWindowForCamera, worldRectToOutput,
  actorWorldRect, propWorldRect, parseSrt, estimateSubtitleBox,
  simulateDsl, validateDsl, validateComposition,
} from './safe-area.mjs';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const SAFE_DSL = JSON.parse(readFileSync(join(ROOT, 'samples', 'portrait-safe.dsl.json'), 'utf8'));
const CLIPPED_DSL = JSON.parse(readFileSync(join(ROOT, 'samples', 'portrait-clipped.dsl.json'), 'utf8'));
const OVERFLOW_SRT = readFileSync(join(ROOT, 'samples', 'portrait-subtitle-overflow.srt'), 'utf8');

const DESCRIPTORS = {
  'character/pilot_scout@1': {
    bounds: { left: -7, top: -31, right: 13, bottom: 0 },
    facing: { default: 'right', mirror: true },
    actions: [{ id: 'press_stand', contact_frame: 8 }],
    contact_points: { 'hand:press_stand': [11, -15] },
  },
  'prop/button_l@1': {
    prop: {
      body: { left: -7, top: -17, right: 7, bottom: 0 },
      interaction_points: [{ id: 'press', kind: 'press', world_offset: [0, -15] }],
    },
    facing: { default: 'right', mirror: true },
  },
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function cueText(start, end, text) {
  return [{ index: 1, start, end, text }];
}

test('竖屏窗口：8 倍最近邻放大后居中裁 810×1440，世界可见 x=109.375..210.625', () => {
  assert.equal(PORTRAIT_PROFILE.scale, 8);
  assert.equal(PORTRAIT_PROFILE.crop.x, 875);
  assert.deepEqual(PORTRAIT_PROFILE.visible, { left: 109.375, right: 210.625, top: 0, bottom: 180 });
  const win = windowForCamera({ x: 160, y: 90, zoom: 1 });
  assert.ok(Math.abs(win.left - 109.375) < 1e-9);
  assert.ok(Math.abs(win.right - 210.625) < 1e-9);
  const safe = safeWindowForCamera({ x: 160, y: 90, zoom: 1 });
  assert.equal(safe.left, 111.375);
  assert.equal(safe.right, 208.625);
});

test('相机 zoom=2 时可见窗口按 zoom 收缩（横屏不裁，竖屏裁）', () => {
  const win = windowForCamera({ x: 160, y: 90, zoom: 2 });
  assert.equal(win.left, 160 - 810 / (2 * 8 * 2));
  assert.equal(win.top, 45);
  assert.equal(win.bottom, 135);
  assert.deepEqual(profileFor('landscape').visible, { left: 0, right: 320, top: 0, bottom: 180 });
});

test('世界坐标 → 输出像素：画布 x=109.375 映射到输出 0', () => {
  const rect = { left: 109.375, right: 160, top: 0, bottom: 90 };
  const out = worldRectToOutput(rect, { x: 160, y: 90, zoom: 1 });
  assert.equal(Math.round(out.left * 1000) / 1000, 0);
  assert.equal(Math.round(out.top), 0);
});

test('角色边界按朝向镜像，道具使用 prop.body', () => {
  const scout = DESCRIPTORS['character/pilot_scout@1'];
  assert.deepEqual(actorWorldRect(scout, 125, 139, 'right'), { left: 118, right: 138, top: 108, bottom: 139 });
  assert.deepEqual(actorWorldRect(scout, 125, 139, 'left'), { left: 112, right: 132, top: 108, bottom: 139 });
  const button = DESCRIPTORS['prop/button_l@1'];
  assert.deepEqual(propWorldRect(button, 200, 139, 'right'), { left: 193, right: 207, top: 122, bottom: 139 });
});

test('仿真走位与真实 IR 一致：旧 DSL 第 30 帧 x=108，新 DSL x=134', () => {
  const oldFrames = simulateDsl(CLIPPED_DSL, DESCRIPTORS);
  const newFrames = simulateDsl(SAFE_DSL, DESCRIPTORS);
  assert.equal(oldFrames.frames[30].actors[0].x, 108);
  assert.equal(newFrames.frames[30].actors[0].x, 134);
  assert.equal(oldFrames.frames[540 - 1].actors[0].x, 140);
});

test('正样例：重排走位后竖屏安全区通过，540 帧 3 镜头', () => {
  const report = validateDsl(SAFE_DSL, DESCRIPTORS);
  assert.equal(report.summary.verdict, 'pass');
  assert.equal(report.summary.frames, 540);
  assert.equal(report.summary.shotCount, 3);
  assert.equal(report.findings.length, 0);
});

test('负样例：旧 shot-01 在 0..62 帧裁掉角色左身，1s 帧溢出 10.38 画布像素', () => {
  const report = validateDsl(CLIPPED_DSL, DESCRIPTORS);
  assert.equal(report.summary.verdict, 'fail');
  const finding = report.findings.find(item => item.code === 'PORTRAIT_ACTOR_CLIPPED');
  assert.ok(finding, '应报告角色裁切');
  assert.equal(finding.shot, 'shot-01');
  assert.equal(finding.objectId, 'scout');
  assert.deepEqual(finding.frameRange, [0, 62]);
  const oneSecond = finding.samples.find(item => item.frame === 30);
  assert.ok(oneSecond, '应保留 1s 关键帧样本');
  assert.ok(Math.abs(oneSecond.overflowCanvasPx.left - 10.38) < 0.01);
  assert.deepEqual(oneSecond.rect, { left: 101, right: 121, top: 108, bottom: 139 });
});

test('负样例定位到道具：按钮精灵右边界越界', () => {
  const dsl = clone(SAFE_DSL);
  dsl.scenes[0].props[0].position.x = 215;
  const report = validateDsl(dsl, DESCRIPTORS);
  const finding = report.findings.find(item => item.code === 'PORTRAIT_PROP_CLIPPED');
  assert.ok(finding);
  assert.equal(finding.objectId, 'button');
  assert.ok(finding.overflowCanvasPx.right > 0);
});

test('负样例定位到接触点：按压点与手部同时在安全区外', () => {
  const dsl = clone(SAFE_DSL);
  dsl.scenes[0].props[0].position.x = 215;
  dsl.timeline[1].events[0].to.x = 204;
  const report = validateDsl(dsl, DESCRIPTORS);
  const contact = report.findings.find(item => item.code === 'PORTRAIT_CONTACT_CLIPPED');
  assert.ok(contact, '应报告接触点裁切');
  assert.ok(contact.frame >= 315, '应发生在按压区间');
});

test('负样例：zoom=2 且相机居中时脚部被下边界裁掉', () => {
  const dsl = clone(SAFE_DSL);
  for (const shot of dsl.timeline) shot.camera = [{ ...shot.camera[0], zoom: 2, position: { x: 160, y: 90 } }];
  const report = validateDsl(dsl, DESCRIPTORS);
  const finding = report.findings.find(item => item.code === 'PORTRAIT_ACTOR_CLIPPED');
  assert.ok(finding);
  assert.ok(finding.overflowCanvasPx.bottom > 0);
});

test('横屏基础回归：旧 DSL 在 landscape 档案下不产生裁切报告', () => {
  const report = validateDsl(CLIPPED_DSL, DESCRIPTORS, { profile: LANDSCAPE_PROFILE });
  assert.equal(report.summary.verdict, 'pass');
  assert.equal(report.findings.length, 0);
});

test('字幕正样例：13 字自动折两行，落在字幕带内且不遮头部/接触点', () => {
  const srt = '1\n00:00:00,000 --> 00:00:04,000\n检修员按下按钮，信号亮了。\n';
  const cues = parseSrt(srt);
  assert.equal(cues.length, 1);
  const report = validateDsl(SAFE_DSL, DESCRIPTORS, { subtitleCues: cues });
  const subtitle = report.subtitle.cues[0];
  assert.equal(subtitle.lines, 2);
  assert.equal(subtitle.insideSafeArea, true);
  assert.equal(report.findings.filter(item => item.code.startsWith('SUBTITLE')).length, 0);
});

test('字幕负样例：超长字幕折 4 行，同时遮头部与按压点', () => {
  const cues = parseSrt(OVERFLOW_SRT);
  const report = validateDsl(SAFE_DSL, DESCRIPTORS, { subtitleCues: cues });
  const codes = new Set(report.findings.map(item => item.code));
  assert.ok(codes.has('SUBTITLE_SAFE_AREA'));
  assert.ok(codes.has('SUBTITLE_OCCLUDES_ACTOR'));
  assert.ok(codes.has('SUBTITLE_OCCLUDES_CONTACT'));
  const safe = report.findings.find(item => item.code === 'SUBTITLE_SAFE_AREA');
  assert.equal(safe.shot, 'shot-02');
  assert.ok(safe.lines >= 4);
});

test('字幕负样例：英文不可断词宽度越界被定位', () => {
  const box = estimateSubtitleBox(cueText(0, 1, 'SCENEWITHOUTANYBREAKPOINTS0123456789')[0]);
  assert.ok(box.width > 650, '不可断长词应估算为超出可用宽度');
  const scene = { source: 'dsl', fps: 30, totalFrames: 1, frames: [{ f: 0, shot: 'shot-01', camera: { x: 160, y: 90, zoom: 1 }, actors: [], props: [], contacts: [] }] };
  const report = validateComposition(scene, { subtitleCues: cueText(0, 1, 'SCENEWITHOUTANYBREAKPOINTS0123456789') });
  assert.ok(report.findings.some(item => item.code === 'SUBTITLE_SAFE_AREA'));
});

test('trace 模式：真实逐帧记录同样定位 shot/frame/object', () => {
  const trace = [];
  for (let f = 0; f <= 30; f += 1) {
    trace.push({ f, shot: 'shot-01', camera: { x: 160, y: 90, zoom: 1, mode: 'fixed' },
      actors: [{ id: 'scout', x: 100 + Math.round(40 * (Math.max(0, f - 5) / 125)), y: 139, bounds: { left: -7, right: 13, top: -31, bottom: 0 }, mirror: false }],
      props: [], contacts: [] });
  }
  const frameSet = { source: 'trace', fps: 30, totalFrames: trace.length, frames: trace };
  const report = validateComposition(frameSet, {});
  assert.equal(report.summary.verdict, 'fail');
  const finding = report.findings[0];
  assert.equal(finding.shot, 'shot-01');
  assert.deepEqual(finding.frameRange, [0, 30]);
  assert.equal(finding.objectId, 'scout');
});
