// 《最后一封信》真实 run 产物 → Studio 可导入 DSL 的确定性构造器。
// 只读取 plan.json / binding.json，不修改原始 run。
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const LAST_LETTER_RUN = 'E:/AnimationLab/director-runs/20261210090748-441d57f6';

export async function buildLastLetterDsl(runDir = LAST_LETTER_RUN) {
  const plan = JSON.parse(await readFile(join(runDir, 'plan.json'), 'utf8'));
  const binding = JSON.parse(await readFile(join(runDir, 'binding.json'), 'utf8'));
  const character = Object.values(binding.character_map ?? {});
  const props = Object.values(binding.prop_map ?? {});
  const sceneRef = binding.scene_map?.SC1?.scene_ref ?? 'scene/platform_dusk@1';
  const [assetId, assetVersion = '1'] = sceneRef.split('@');
  const scenes = [{
    id: 'platform_dusk',
    name: plan.scenes?.[0]?.name ?? '月台',
    width: 320, height: 180, groundY: 139,
    bounds: { left: 8, right: 306 },
    backdrop: '#151433',
    actors: character.map(item => ({
      id: item.instance_id,
      name: Object.entries(binding.character_map).find(([, value]) => value.instance_id === item.instance_id)?.[0] ?? item.instance_id,
      assetId: item.asset_ref.split('@')[0], assetVersion: item.asset_ref.split('@')[1] ?? '1',
      position: { ...item.position }, facing: item.facing ?? 'right', state: { action: item.action ?? 'idle' },
    })),
    props: props.map(item => ({
      id: item.instance_id,
      name: Object.entries(binding.prop_map).find(([, value]) => value.instance_id === item.instance_id)?.[0] ?? item.instance_id,
      assetId: item.asset_ref.split('@')[0], assetVersion: item.asset_ref.split('@')[1] ?? '1',
      position: { ...item.position }, facing: item.facing ?? 'right', state: { signal: item.state === 'pressed' ? 'on' : 'off' },
    })),
    obstacles: [
      { id: 'crate', rect: [56, 121, 82, 139], blocking: true },
      { id: 'panel_box', rect: [24, 109, 44, 139], blocking: true },
      { id: 'lamp_post', rect: [239, 46, 255, 139], blocking: true },
    ],
  }];
  const timeline = [];
  let offset = 0;
  for (const shot of plan.shots ?? []) {
    const duration = Math.round(Number(shot.durationSeconds) * 30);
    const camera = (binding.camera_map?.[shot.id] ?? []).map(cue => ({ ...cue, start: offset + Number(cue.start ?? 0) }));
    const events = (binding.event_map?.[shot.id] ?? []).map(event => ({
      ...event,
      start: offset + Number(event.start_frame ?? 0),
      duration: Number(event.duration_frames ?? 0),
    }));
    timeline.push({
      id: shot.id, scene: 'platform_dusk', start: offset, end: offset + duration,
      intent: shot.description ?? shot.action ?? '',
      camera, events,
    });
    offset += duration;
  }
  return {
    dsl: 'director-dsl', schemaVersion: '0.1', kind: 'document',
    project: {
      id: 'the-last-letter', title: plan.title ?? '最后一封信',
      fps: 30, width: 320, height: 180,
      script: { title: plan.title ?? '最后一封信', summary: plan.logline ?? '', beats: (plan.narrativeBeats ?? []).map(item => item.description) },
    },
    scenes, timeline,
    meta: { sourceRun: runDir, builtFrom: ['plan.json', 'binding.json'], sceneAsset: { id: assetId, version: assetVersion } },
  };
}

if (import.meta.url === `file://${process.argv[1]?.replaceAll('\\', '/')}`) {
  const dsl = await buildLastLetterDsl(process.argv[2]);
  process.stdout.write(JSON.stringify(dsl, null, 2));
}
