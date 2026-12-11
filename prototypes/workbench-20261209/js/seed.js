/* 原型种子数据。全部为 draft/mock 数据，不代表生产契约或真实后端状态。 */
import { estimateVoiceDuration, nowIso } from './util.js';

export const MOCK_LABEL = '原型 · 模拟数据';

const PALETTES = {
  harbor: ['#1d2a33', '#2b3b45', '#43606a', '#7d949a', '#c9d6d6', '#e6c27a', '#3b2f28', '#1a242b'],
  street: ['#151a24', '#202838', '#2c3548', '#5d6f86', '#e0a75a', '#cfd6dd', '#242b38', '#11151d'],
  workshop: ['#241b18', '#372823', '#5a4032', '#8f6a4f', '#efb45f', '#d9c8a4', '#1a1412', '#6f8fa0'],
};

function line(id, kind, speaker, text, shotId, at, extra = {}) {
  const entry = {
    id, kind, speaker, text, shotId, at,
    eventId: extra.eventId || null,
    subtitleRequired: extra.subtitleRequired ?? kind !== 'narration',
    pauseDuration: extra.pauseDuration ?? null,
    pauseReason: extra.pauseReason ?? null,
    tone: extra.tone || '',
    voiceDuration: extra.voiceDuration ?? (kind === 'designed_pause' ? 0 : estimateVoiceDuration(text, kind)),
    note: extra.note || '',
  };
  return entry;
}

function shot(no, id, title, size, movement, duration, intent, description, extra = {}) {
  return {
    id, no, title, size, angle: extra.angle || '平视', movement, duration,
    sceneKey: extra.sceneKey || null,
    intent, description,
    characters: extra.characters || [],
    events: extra.events || [],
    blocking: extra.blocking || {},
    camera: extra.camera || { zoom: 1, x: 0, y: 0 },
    continuity: extra.continuity || '',
    assets: extra.assets || [],
    notes: extra.notes || '',
  };
}

function asset(id, kind, name, version, fields = {}) {
  return {
    id, kind, name, version, status: fields.status || 'ready',
    desc: fields.desc || '', actions: fields.actions || [], points: fields.points || [],
    layers: fields.layers || [], license: fields.license || '原创 / 本项目自制',
    source: fields.source || 'Pixel Art Studio（人工资产）', tags: fields.tags || [],
    sprite: fields.sprite || null, palette: fields.palette || null,
    usedBy: fields.usedBy || [], note: fields.note || '',
  };
}

/* ----------------------------- 资产库 ----------------------------- */

export function buildAssets() {
  return {
    'character/postman@1': asset('character/postman@1', 'character', '邮差阿陆', 1, {
      desc: '深蓝雨衣、旧邮包，走路略前倾。适合雨夜与雾港。', sprite: 'postman', palette: 'harbor',
      actions: ['idle', 'walk', 'hold_letter', 'knock', 'hand_off'], points: ['hand_r', 'satchel'],
      layers: ['midground'], tags: ['主角', '雨夜', '雾港'],
    }),
    'character/resident@1': asset('character/resident@1', 'character', '门内的住户', 1, {
      desc: '围裙与拖鞋，只在门缝里出现半身。', sprite: 'resident', palette: 'street',
      actions: ['idle', 'open_door', 'receive_parcel'], points: ['hand_l'],
      layers: ['midground'], tags: ['配角', '室内'],
    }),
    'character/guard@1': asset('character/guard@1', 'character', '闸口看守', 1, {
      desc: '旧呢大衣，手提信号灯；动作幅度小，适合从阴影入画。', sprite: 'guard', palette: 'harbor',
      actions: ['idle', 'walk', 'raise_lantern', 'point'], points: ['hand_r', 'lantern'],
      layers: ['midground'], tags: ['配角', '雾港', '信号'],
    }),
    'character/oldman@1': asset('character/oldman@1', 'character', '收信老人', 1, {
      desc: '灰白胡子，肩背略驼；接信动作慢半拍。', sprite: 'oldman', palette: 'harbor',
      actions: ['idle', 'receive_letter', 'look_up'], points: ['hand_l'],
      layers: ['midground'], tags: ['配角', '结尾'],
    }),
    'character/clockmaker@1': asset('character/clockmaker@1', 'character', '钟表匠', 1, {
      desc: '皮围裙、放大镜；手部动作细致，适合特写。', sprite: 'clockmaker', palette: 'workshop',
      actions: ['idle', 'work', 'close_watch', 'look_up'], points: ['hand_r', 'eyeglass'],
      layers: ['midground'], tags: ['主角', '室内'],
    }),
    'character/robot@1': asset('character/robot@1', 'character', '小机器人', 1, {
      desc: '桌面助手，只有 idle / tilt_head 两个动作。', sprite: 'robot', palette: 'workshop',
      actions: ['idle', 'tilt_head'], points: ['hand_r'],
      layers: ['midground'], tags: ['配角', '资产缺口'], status: 'gap',
      note: '缺少 receive 动作，无法执行“接住怀表”的接触。',
    }),
    'prop/letter@1': asset('prop/letter@1', 'prop', '没有地址的信', 1, {
      desc: '米色信封，边角被雾打湿。', sprite: 'letter', actions: [], points: ['center'],
      layers: ['midground'], tags: ['关键道具'],
    }),
    'prop/parcel@1': asset('prop/parcel@1', 'prop', '修好的灯', 1, {
      desc: '纸包着的旧灯罩，雨夜里透一点暖光。', sprite: 'parcel', actions: [], points: ['center'],
      layers: ['midground'], tags: ['关键道具'],
    }),
    'prop/street_door@1': asset('prop/street_door@1', 'prop', '街角木门', 1, {
      desc: '带门铃的旧木门；门铃已坏（剧情设定）。', sprite: 'door', actions: ['open', 'closed'],
      points: ['knocker'], layers: ['midground', 'foreground'], tags: ['场景道具'],
    }),
    'prop/gate_lamp@1': asset('prop/gate_lamp@1', 'prop', '闸口信号灯', 1, {
      desc: '铁皮灯罩，亮起时会在雾里切出一道光。', sprite: 'lamp', actions: ['on', 'off', 'flicker'],
      points: ['bulb'], layers: ['midground'], tags: ['事件锚点'],
    }),
    'prop/pocket_watch@1': asset('prop/pocket_watch@1', 'prop', '旧怀表', 1, {
      desc: '黄铜表壳，表盖开合有独立帧。', sprite: 'watch', actions: ['open', 'close', 'hold'],
      layers: ['foreground'], tags: ['关键道具'],
    }),
    'prop/workbench@1': asset('prop/workbench@1', 'prop', '修理台', 1, {
      desc: '铺皮革的桌面，散着齿轮与镊子。', sprite: 'bench', actions: [],
      layers: ['foreground'], tags: ['室内'],
    }),
    'prop/harbor_gate@1': asset('prop/harbor_gate@1', 'prop', '第七码头闸口', 1, {
      desc: '锈蚀铁架与“已拆除”告示；可作前景遮挡。', sprite: 'gate', actions: ['open', 'closed'],
      layers: ['midground', 'foreground'], tags: ['场景道具', '纵深'],
    }),
    'scene/rain_street@1': asset('scene/rain_street@1', 'scene', '雨夜街口', 1, {
      desc: '三层街景：远楼、街面、门前台阶；灯光在湿地面反射。', sprite: 'street',
      layers: ['background', 'midground', 'foreground'], tags: ['室外', '夜', '雨'],
    }),
    'scene/workshop_night@1': asset('scene/workshop_night@1', 'scene', '钟表匠的工坊', 1, {
      desc: '室内三层：墙面书架、修理台、前景窗框。', sprite: 'workshop',
      layers: ['background', 'midground', 'foreground'], tags: ['室内', '夜'],
    }),
    'scene/harbor_fog@1': asset('scene/harbor_fog@1', 'scene', '雾港第七码头', 1, {
      desc: '竖屏三层：灯塔与远海、栈桥与闸口、前景缆桩；支持角色前后错落。', sprite: 'harbor',
      layers: ['background', 'midground', 'foreground'], tags: ['室外', '雾', '纵深'],
    }),
    'effect/rain@1': asset('effect/rain@1', 'effect', '夜雨', 1, {
      desc: '两层雨幕，近层更快、更亮。', sprite: 'rain', layers: ['foreground'], tags: ['天气'],
    }),
    'effect/fog@1': asset('effect/fog@1', 'effect', '港口雾带', 1, {
      desc: '三条慢速雾带，带轻微视差。', sprite: 'fog', layers: ['background', 'midground'], tags: ['天气', '纵深'],
    }),
    'expression/worry@1': asset('expression/worry@1', 'expression', '迟疑', 1, {
      desc: '眉眼与嘴角的 3 帧微表情，可叠加在角色头部。', sprite: 'worry', layers: ['overlay'], tags: ['表情'],
    }),
    'prop/pier_rope@1': asset('prop/pier_rope@1', 'prop', '缆绳与木桩', 1, {
      desc: '前景遮挡物，用于制造纵深，不参与角色接触。', sprite: 'rope', layers: ['foreground'], tags: ['前景', '纵深'],
    }),
  };
}

/* ----------------------------- 项目 A：雨夜门铃 ----------------------------- */

function rainbellScript() {
  return {
    id: 'scr-rainbell-1', projectId: 'prj-rainbell', versionNo: 1,
    title: '雨夜门铃', status: 'confirmed', createdAt: nowIso(-1000 * 60 * 60 * 30),
    source: 'manual', policy: { mode: 'full', rationale: '旁白也承担信息，全部语音都要字幕。' },
    lines: [
      line('ln-r1', 'narration', '旁白', '雨把整条街洗成一块旧玻璃。', 'shot-r1', 0.6, { voiceDuration: 2.8 }),
      line('ln-r2', 'action_sync', '邮差阿陆', '门铃坏了，只能敲。', 'shot-r2', 3.2, { eventId: 'evt-knock', voiceDuration: 2.0 }),
      line('ln-r3', 'dialogue', '门里的声音', '谁？', 'shot-r3', 0.5, { voiceDuration: 1.2 }),
      line('ln-r4', 'dialogue', '邮差阿陆', '您的灯，修好了。', 'shot-r4', 1.0, { voiceDuration: 2.4 }),
      line('ln-r5', 'designed_pause', '—', '', 'shot-r4', 3.7, { pauseDuration: 0.9, pauseReason: '让雨声收住，留一拍给门内的沉默。' }),
    ],
  };
}

function rainbellPlan() {
  return {
    id: 'plan-rainbell-1', projectId: 'prj-rainbell', versionId: 'ver-rainbell-1', versionNo: 1,
    status: 'approved', title: '雨夜门铃 · 初版', sceneKey: 'street', fps: 30,
    logline: '一个修灯的人，在雨里等一扇门开。',
    beats: [
      { label: '开场', text: '雨把街洗亮，门是画面里唯一的暗块。' },
      { label: '转折', text: '门铃坏了，只能用手敲；声音成为事件锚点。' },
      { label: '落点', text: '门开，灯被交还；雨声在门内停了一拍。' },
    ],
    directorNotes: '竖屏用“上灯下门”的构图：灯在画面上三分之一，门与人在下三分之一。第 2 镜让镜头跟着人走，但始终保持门在画面右侧，避免观众失去目标。',
    shots: [
      shot(1, 'shot-r1', '雨夜街口', '远景', '固定', 4.0, '先让雨和街成立，再让人出现。',
        '湿街、旧楼、亮着的窗；邮差从左侧入画，走得很慢。', {
          characters: ['postman'], assets: ['scene/rain_street@1', 'effect/rain@1', 'character/postman@1'],
          blocking: { postman: { from: 38, to: 82, enterAt: 0.6, gait: 'walk' } },
          camera: { zoom: 1, x: 0, y: 0 }, continuity: '雨向画面右下斜落；街灯在左侧。',
        }),
      shot(2, 'shot-r2', '走到门前', '中景', '跟随', 5.2, '把“门铃坏了”变成一个可见的动作。',
        '邮差走到门前，抬手敲门；门内没有回应，只有灯影晃了一下。', {
          characters: ['postman'], events: ['evt-knock'], assets: ['character/postman@1', 'prop/street_door@1', 'effect/rain@1'],
          blocking: { postman: { from: 84, to: 150, enterAt: 0.2, gait: 'walk' } },
          camera: { zoom: 1.18, x: 26, y: 36 }, continuity: '邮差始终在门的左侧，右手靠近门。',
        }),
      shot(3, 'shot-r3', '门内灯亮', '近景', '固定', 3.8, '不给正脸，只给门缝和一声“谁”。',
        '门缝开了一线，暖光切在雨里；住户只露半张脸。', {
          characters: ['resident'], events: ['evt-door-light'], assets: ['prop/street_door@1', 'character/resident@1', 'effect/rain@1'],
          blocking: { resident: { at: 158, enterAt: 0.3, gait: 'idle', pose: 'door' } },
          camera: { zoom: 1.55, x: 92, y: 190 }, continuity: '门缝宽度不超过画面宽度的 1/4。',
        }),
      shot(4, 'shot-r4', '门开交接', '中近景', '固定', 4.8, '把“修好的灯”交出去，情绪落在雨停的一拍。',
        '门开，邮差递出纸包；两人之间留出一步距离。雨声在最后一拍压低。', {
          characters: ['postman', 'resident'], assets: ['character/postman@1', 'character/resident@1', 'prop/parcel@1', 'prop/street_door@1'],
          blocking: { postman: { at: 120, enterAt: 0, gait: 'idle', pose: 'hand' }, resident: { at: 178, enterAt: 0, gait: 'idle', pose: 'receive' } },
          camera: { zoom: 1.6, x: 100, y: 196 }, continuity: '两人不重叠；纸包在两人之间。门框遮挡住户左肩。',
        }),
    ],
    events: [
      { id: 'evt-knock', label: '敲门', shotId: 'shot-r2', at: 3.2, kind: 'action', target: 'prop/street_door@1' },
      { id: 'evt-door-light', label: '门内灯亮', shotId: 'shot-r3', at: 0.4, kind: 'light' },
      { id: 'evt-door-open', label: '门开', shotId: 'shot-r4', at: 0.35, kind: 'action' },
    ],
    lines: rainbellScript().lines,
    assetRefs: [
      { id: 'character/postman@1', why: '雨衣轮廓在湿街里可读，邮包能做剪影识别。' },
      { id: 'prop/street_door@1', why: '门铃已经坏了，敲门是唯一能演的交互。' },
      { id: 'effect/rain@1', why: '近层雨遮掉一部分街景，给竖屏留出前景纵深。' },
    ],
    risks: [
      '第 4 镜门框会遮住住户左肩，可能看起来像“只有半个人”。',
      '雨声与敲门声如果同拍，敲门会不够清楚。',
    ],
    questions: [
      '结尾要不要让门内的灯完全照亮邮差的脸？现在只照亮纸包。',
      '雨声在最后一拍收住 0.9 秒，是否够？',
    ],
    preview: { status: 'ready', frames: 534, fps: 30, at: nowIso(-1000 * 60 * 60 * 29), note: 'Godot 预演（原型内以实时像素渲染模拟）' },
    dslSha: 'd1f00a9c7b2e5a41（示意）',
    directorTaskId: 'tsk-rainbell-direct-1',
  };
}

/* ----------------------------- 项目 B：拾光者的房间 ----------------------------- */

function workshopScript() {
  return {
    id: 'scr-workshop-1', projectId: 'prj-workshop', versionNo: 1,
    title: '拾光者的房间', status: 'confirmed', createdAt: nowIso(-1000 * 60 * 60 * 20),
    source: 'ai', policy: { mode: 'dialogue_only', rationale: '旁白由窗外光线的变化承担，配音只保留人物台词。' },
    lines: [
      line('ln-w1', 'narration', '旁白', '夜里，钟表匠把最后一盏灯留给了自己。', 'shot-w1', 0.8, { voiceDuration: 3.0 }),
      line('ln-w2', 'action_sync', '钟表匠', '齿轮咬住了光。', 'shot-w2', 4.0, { eventId: 'evt-watch-close', voiceDuration: 2.0 }),
      line('ln-w3', 'dialogue', '钟表匠', '该睡了。', 'shot-w3', 1.2, { voiceDuration: 1.6 }),
      line('ln-w4', 'designed_pause', '—', '', 'shot-w3', 3.2, { pauseDuration: 1.0, pauseReason: '让窗外的第一声鸟叫进来。' }),
    ],
  };
}

function workshopPlan() {
  return {
    id: 'plan-workshop-1', projectId: 'prj-workshop', versionId: 'ver-workshop-1', versionNo: 1,
    status: 'approved', title: '拾光者的房间 · 初版', sceneKey: 'workshop', fps: 30,
    logline: '一个修表的人，把夜晚修到只剩最后一盏灯。',
    beats: [
      { label: '开场', text: '工坊里所有钟都在走，只有人停下来。' },
      { label: '转折', text: '怀表合盖，声音像把光咬住。' },
      { label: '落点', text: '窗外初亮，他说“该睡了”。' },
    ],
    directorNotes: '室内不追求大场面，靠桌灯与窗光两个光源做层次。第 2 镜是手部特写，镜头缓慢推近 6%。',
    shots: [
      shot(1, 'shot-w1', '工坊全景', '远景', '固定', 4.4, '让观众先听见钟声，再看见人。',
        '夜里的工坊，桌上散着齿轮；钟表匠坐在灯下，影子被拉长。', {
          characters: ['clockmaker'], assets: ['scene/workshop_night@1', 'character/clockmaker@1', 'prop/workbench@1'],
          blocking: { clockmaker: { at: 118, enterAt: 0, gait: 'idle', pose: 'work' } },
          camera: { zoom: 1, x: 0, y: 0 }, continuity: '窗在右，灯在左；两个光源不交叉。',
        }),
      shot(2, 'shot-w2', '修理怀表', '特写', '缓慢推近', 5.2, '把“修表”拍成一次微小的事件，而不是背景动作。',
        '双手捧着怀表，表盖合上；镊子停在半空。', {
          characters: ['clockmaker'], events: ['evt-watch-close'], assets: ['character/clockmaker@1', 'prop/pocket_watch@1', 'prop/workbench@1'],
          blocking: { clockmaker: { at: 132, enterAt: 0, gait: 'idle', pose: 'work' } },
          camera: { zoom: 1.8, x: 88, y: 214 }, continuity: '怀表始终在画面中心偏下。',
        }),
      shot(3, 'shot-w3', '窗外初亮', '中景', '固定', 4.0, '用光的变化收尾，不用台词解释。',
        '钟表匠抬头，窗外的蓝从深到浅；桌灯还亮着。', {
          characters: ['clockmaker'], assets: ['scene/workshop_night@1', 'character/clockmaker@1', 'prop/pocket_watch@1'],
          blocking: { clockmaker: { at: 122, enterAt: 0, gait: 'idle', pose: 'lookup' } },
          camera: { zoom: 1.35, x: 30, y: 120 }, continuity: '窗光逐渐压过桌灯，但桌灯不完全熄灭。',
        }),
    ],
    events: [
      { id: 'evt-watch-close', label: '怀表合盖', shotId: 'shot-w2', at: 4.0, kind: 'action', target: 'prop/pocket_watch@1' },
      { id: 'evt-dawn', label: '窗外初亮', shotId: 'shot-w3', at: 2.2, kind: 'light' },
    ],
    lines: workshopScript().lines,
    assetRefs: [
      { id: 'character/clockmaker@1', why: '手部动作细，适合特写；皮围裙在暖光里可读。' },
      { id: 'prop/pocket_watch@1', why: '表盖开合是这一版唯一能演的事件。' },
      { id: 'scene/workshop_night@1', why: '三层室内空间，窗与桌灯可以独立控光。' },
    ],
    risks: ['特写镜头里手指像素块可能糊在一起，需要在 320×180 逻辑分辨率下检查。'],
    questions: ['怀表合盖的声音要不要做成全片最响的一下？'],
    preview: { status: 'ready', frames: 408, fps: 30, at: nowIso(-1000 * 60 * 60 * 19), note: 'Godot 预演（原型内以实时像素渲染模拟）' },
    dslSha: 'b7c21e4d90aa3f18（示意）',
    directorTaskId: 'tsk-workshop-direct-1',
  };
}

/* ----------------------------- 项目 C：纸鸢（空项目） ----------------------------- */

function kiteScript() {
  return {
    id: 'scr-kite-1', projectId: 'prj-kite', versionNo: 1,
    title: '纸鸢', status: 'draft', createdAt: nowIso(-1000 * 60 * 60 * 6),
    source: 'ai', policy: { mode: 'intent_only', rationale: '先只保留两句关键台词，等导演确认画面信息量后再补。' },
    lines: [
      line('ln-k1', 'narration', '旁白', '屋顶上的风，比巷子里早一步醒。', 'shot-k1', 0.8, { voiceDuration: 3.0, subtitleRequired: false }),
      line('ln-k2', 'dialogue', '小满', '线要放多长，风筝才看不见？', 'shot-k2', 0.6, { voiceDuration: 2.8, subtitleRequired: true }),
      line('ln-k3', 'designed_pause', '—', '', 'shot-k2', 3.6, { pauseDuration: 1.2, pauseReason: '让风把线拉直，再给下一句。' }),
    ],
  };
}

/* ----------------------------- 项目 D：雾港来信（运行时创建） ----------------------------- */

export function harborProjectShell() {
  const createdAt = nowIso();
  const script = {
    id: 'scr-harbor-1', projectId: 'prj-harbor', versionNo: 1,
    title: '雾港来信', status: 'draft', createdAt, source: 'ai',
    policy: {
      mode: 'intent_only',
      rationale: '旁白与第二句由画面内的告示、灯塔和雾承担；字幕只保留动作同步台词与结尾对白，避免竖屏被文字压住。',
    },
    lines: [
      line('ln-h1', 'narration', '旁白', '雾把港口吞了进去，只剩灯塔还在数着秒。', 'shot-h1', 0.8, { voiceDuration: 3.6, subtitleRequired: false }),
      line('ln-h2', 'dialogue', '邮差阿陆', '第七码头……可这里三年前就拆了。', 'shot-h2', 0.6, { voiceDuration: 3.4, subtitleRequired: false }),
      line('ln-h3', 'action_sync', '闸口看守', '灯亮的时候，信才找得到人。', 'shot-h3', 1.8, { eventId: 'evt-lamp', voiceDuration: 2.4, subtitleRequired: true }),
      line('ln-h4', 'designed_pause', '—', '', 'shot-h4', 0.4, { pauseDuration: 1.2, pauseReason: '让船笛穿过雾，给结尾留一口气。' }),
      line('ln-h5', 'dialogue', '收信老人', '这封信，我等了很久。', 'shot-h4', 2.0, { voiceDuration: 3.0, subtitleRequired: true }),
    ],
  };
  const project = {
    id: 'prj-harbor', name: '雾港来信', short: '雾港',
    logline: '一个邮差在雾里寻找一封没有地址的信。',
    genre: '故事短片', targetDuration: 18, aspect: '9:16', style: '原创二维像素 · 雾夜港口',
    sceneKey: 'harbor', palette: PALETTES.harbor, source: '新建作品（流程 A）',
    createdAt, archived: false, versionIds: ['ver-harbor-1'], taskIds: [], assetIds: [
      'character/postman@1', 'character/guard@1', 'character/oldman@1', 'prop/letter@1',
      'prop/gate_lamp@1', 'prop/harbor_gate@1', 'scene/harbor_fog@1', 'effect/fog@1', 'prop/pier_rope@1',
    ],
    notes: '从一句话创作方向生成；剧本仍可编辑。',
  };
  const version = {
    id: 'ver-harbor-1', projectId: 'prj-harbor', label: 'v1', number: 1, parentId: null,
    status: 'script', createdAt, scriptId: 'scr-harbor-1', planId: null, taskId: null, reviewId: null,
    summary: '新建 · 剧本草稿', rework: null,
  };
  return { project, version, script };
}

export function harborPlan(script, versionId = 'ver-harbor-1', options = {}) {
  const child = options.child === true;
  const plan = {
    id: options.id || (child ? 'plan-harbor-1-1' : 'plan-harbor-1'),
    projectId: 'prj-harbor', versionId, versionNo: child ? 2 : 1,
    parentPlanId: child ? 'plan-harbor-1' : null,
    status: 'draft', title: child ? '雾港来信 · 第三镜返工' : '雾港来信 · 初版',
    sceneKey: 'harbor', fps: 30,
    logline: '雾里有一封信，地址被拆掉了，人还在等。',
    beats: [
      { label: '开场', text: '雾吞掉港口，灯塔是唯一的时间刻度。' },
      { label: '转折', text: '第七码头已经拆除，信失去了地址。' },
      { label: '落点', text: '灯亮时，信找到人；等待被回应。' },
    ],
    directorNotes: child
      ? '按你的意见，第三镜从 4.8 秒压到 3.2 秒；看守在第 1.8 秒从右侧入画，灯亮提前到 1.6 秒。其余三个镜头内容不变，起点整体前移 1.6 秒。'
      : '竖屏构图把灯塔放在上三分之一，人物压在下三分之一。第三镜让看守从右侧阴影进入，避免与邮差重叠；灯亮是唯一的事件锚点，动作同步台词绑在它上面。',
    shots: [
      shot(1, 'shot-h1', '雾里的港', '远景', '固定', 4.6, '先让观众看见雾的体量，再看见人。',
        '灯塔在雾里扫光，栈桥只剩轮廓；邮差从左侧走上栈桥。', {
          characters: ['postman'], assets: ['scene/harbor_fog@1', 'effect/fog@1', 'character/postman@1', 'prop/pier_rope@1'],
          blocking: { postman: { from: 40, to: 86, enterAt: 0.6, gait: 'walk' } },
          camera: { zoom: 1, x: 0, y: 0 }, continuity: '灯塔光每 4.2 秒扫过一次；雾带向画面右移。',
        }),
      shot(2, 'shot-h2', '第七码头', '中景', '固定', 3.6, '让“地址不存在”成为画面信息，而不是一句解释。',
        '邮差停在“第七码头 已拆除”的告示前，手里的信被雾打湿。', {
          characters: ['postman'], assets: ['character/postman@1', 'prop/harbor_gate@1', 'prop/letter@1', 'effect/fog@1'],
          blocking: { postman: { at: 112, enterAt: 0, gait: 'idle', pose: 'letter' } },
          camera: { zoom: 1.3, x: 44, y: 120 }, continuity: '告示在人物右肩上方，保持可读。',
        }),
      shot(3, 'shot-h3', '走向闸口', '中景', '横向跟随', child ? 3.2 : 4.8,
        child ? '压缩行走过程，让看守更早进入画面。' : '把“等待”拍成一段行走；看守从阴影里提前入画。',
        '邮差沿着栈桥向右走，闸口的灯在雾里亮起；看守从右侧阴影走进画面。', {
          characters: ['postman', 'guard'], events: ['evt-lamp'],
          assets: ['character/postman@1', 'character/guard@1', 'prop/gate_lamp@1', 'prop/harbor_gate@1', 'effect/fog@1'],
          blocking: {
            postman: { from: child ? 86 : 84, to: 150, enterAt: 0.1, gait: 'walk' },
            guard: { from: 252, to: 212, enterAt: child ? 1.6 : 3.4, gait: 'walk' },
          },
          camera: { zoom: 1.22, x: 40, y: 90 }, continuity: '邮差始终在画面左三分之一，给看守留出右侧入画空间。',
        }),
      shot(4, 'shot-h4', '灯下读信', '近景', '固定', 5.4, '灯把两个人框在一起，等待有回应。',
        '闸口的灯照亮信纸；老人接过信，邮差退后半步。船笛穿过雾。', {
          characters: ['postman', 'oldman'], assets: ['character/postman@1', 'character/oldman@1', 'prop/letter@1', 'prop/gate_lamp@1', 'prop/harbor_gate@1'],
          blocking: { postman: { at: 104, enterAt: 0, gait: 'idle', pose: 'hand' }, oldman: { at: 174, enterAt: 1.2, gait: 'idle', pose: 'receive' } },
          camera: { zoom: 1.5, x: 82, y: 196 }, continuity: '两人之间留出信的位置；灯在右上方。',
        }),
    ],
    events: [
      { id: 'evt-lamp', label: '闸口灯亮', shotId: 'shot-h3', at: child ? 1.6 : 1.8, kind: 'light', target: 'prop/gate_lamp@1' },
      { id: 'evt-guard-in', label: '看守入画', shotId: 'shot-h3', at: child ? 1.6 : 3.4, kind: 'blocking' },
      { id: 'evt-letter', label: '递信', shotId: 'shot-h4', at: 1.1, kind: 'action', target: 'prop/letter@1' },
    ],
    lines: script.lines.map(item => ({ ...item })),
    assetRefs: [
      { id: 'character/postman@1', why: '邮差是视角人物；雨衣与邮包在雾里仍可读。' },
      { id: 'character/guard@1', why: '看守的信号灯是“灯亮”事件的可见来源。' },
      { id: 'scene/harbor_fog@1', why: '竖屏三层空间，灯塔、栈桥、缆桩各自占一层，能演出纵深。' },
      { id: 'effect/fog@1', why: '雾带遮住远景细节，避免竖屏裁切后信息过密。' },
    ],
    risks: [
      '第 4 镜两人同框时，门框可能遮住老人左肩。',
      '第三镜如果看守入画太晚，观众会把他误读成背景。',
      '动作同步台词绑在“灯亮”事件上，事件提前后字幕必须同步重锚定。',
    ],
    questions: [
      '结尾是否保留老人只露半张脸？当前构图让门框遮住左肩。',
      '旁白要不要换成更低沉的男声？可在配音阶段调整。',
      '第三镜的雾带要不要再压暗一点，让灯更亮？',
    ],
    preview: { status: child ? 'ready' : 'ready', frames: child ? 504 : 552, fps: 30, at: nowIso(), note: 'Godot 预演（原型内以实时像素渲染模拟）' },
    dslSha: child ? '7a9c02e1d4b6f8a3（示意）' : '3e5b81c0a92d7f64（示意）',
    directorTaskId: child ? 'tsk-harbor-rework-1' : 'tsk-harbor-direct-1',
    reworkScope: child ? {
      targetShot: 'shot-h3',
      fromDuration: 4.8, toDuration: 3.2,
      instruction: '第三个镜头节奏太慢，将角色走向门口的过程缩短，并让另外一个角色提前进入画面。',
      affected: [
        '镜头 03 时长 4.8s → 3.2s',
        '看守入画提前 1.8s（第 3.4s → 第 1.6s）',
        '灯亮提前 0.2s；动作同步台词重新锚定 00:10.0 → 00:09.8',
        '镜头 04 起点前移 1.6s，内容不变',
      ],
      unchanged: ['镜头 01', '镜头 02', '镜头 04 的画面与台词'],
      note: '第一阶段允许整片重渲染；原型展示为局部重渲染的模拟。',
    } : null,
  };
  return plan;
}

/* ----------------------------- 初始状态 ----------------------------- */

export function buildSeedState() {
  const assets = buildAssets();
  const seedNow = nowIso();
  const rainScript = rainbellScript();
  const rainPlan = rainbellPlan();
  const workshopScriptData = workshopScript();
  const workshopPlanData = workshopPlan();
  const kite = kiteScript();

  const projects = {
    'prj-rainbell': {
      id: 'prj-rainbell', name: '雨夜门铃', short: '雨夜',
      logline: '一个修灯的人，在雨里等一扇门开。',
      genre: '故事短片', targetDuration: 18, aspect: '9:16', style: '原创二维像素 · 雨夜街道',
      sceneKey: 'street', palette: PALETTES.street, source: '手动创作',
      createdAt: nowIso(-1000 * 60 * 60 * 30), archived: false,
      versionIds: ['ver-rainbell-1'], taskIds: ['tsk-rainbell-note-1'], assetIds: [
        'character/postman@1', 'character/resident@1', 'prop/street_door@1', 'prop/parcel@1',
        'scene/rain_street@1', 'effect/rain@1', 'expression/worry@1',
      ],
      subtitlePolicy: { ...rainScript.policy },
      notes: '雨夜街口的竖屏回归片；门铃是坏的，敲门是唯一动作。',
    },
    'prj-workshop': {
      id: 'prj-workshop', name: '拾光者的房间', short: '拾光',
      logline: '一个修表的人，把夜晚修到只剩最后一盏灯。',
      genre: '故事短片', targetDuration: 14, aspect: '9:16', style: '原创二维像素 · 室内暖光',
      sceneKey: 'workshop', palette: PALETTES.workshop, source: 'AI 编剧草稿 + 人工修改',
      createdAt: nowIso(-1000 * 60 * 60 * 20), archived: false,
      versionIds: ['ver-workshop-1'], taskIds: ['tsk-workshop-rework-failed', 'tsk-workshop-partial'],
      assetIds: [
        'character/clockmaker@1', 'character/robot@1', 'prop/pocket_watch@1', 'prop/workbench@1',
        'scene/workshop_night@1', 'expression/worry@1',
      ],
      subtitlePolicy: { ...workshopScriptData.policy },
      notes: '想验证“递物”交互，但机器人资产还没有 receive 动作。',
    },
    'prj-kite': {
      id: 'prj-kite', name: '纸鸢', short: '纸鸢',
      logline: '屋顶上的风，比巷子里早一步醒。',
      genre: '故事短片', targetDuration: 12, aspect: '9:16', style: '原创二维像素 · 屋顶晨光',
      sceneKey: 'street', palette: PALETTES.street, source: '定时策划候选（待确认）',
      createdAt: nowIso(-1000 * 60 * 60 * 6), archived: false,
      versionIds: ['ver-kite-1'], taskIds: ['tsk-kite-cancelled'],
      assetIds: ['character/postman@1', 'scene/rain_street@1'],
      subtitlePolicy: { ...kite.policy },
      notes: '选题候选已保留；剧本只有草稿，还没有导演方案。',
    },
  };

  const versions = {
    'ver-rainbell-1': {
      id: 'ver-rainbell-1', projectId: 'prj-rainbell', label: 'v1', number: 1, parentId: null,
      status: 'approved', createdAt: nowIso(-1000 * 60 * 60 * 29), scriptId: 'scr-rainbell-1',
      planId: 'plan-rainbell-1', taskId: null, reviewId: null, summary: '初版 · 方案已确认', rework: null,
    },
    'ver-workshop-1': {
      id: 'ver-workshop-1', projectId: 'prj-workshop', label: 'v1', number: 1, parentId: null,
      status: 'partial', createdAt: nowIso(-1000 * 60 * 60 * 19), scriptId: 'scr-workshop-1',
      planId: 'plan-workshop-1', taskId: 'tsk-workshop-partial', reviewId: null,
      summary: '初版 · 配音未完成', rework: null,
    },
    'ver-kite-1': {
      id: 'ver-kite-1', projectId: 'prj-kite', label: 'v1', number: 1, parentId: null,
      status: 'script', createdAt: nowIso(-1000 * 60 * 60 * 6), scriptId: 'scr-kite-1',
      planId: null, taskId: null, reviewId: null, summary: '剧本草稿 · 等待导演', rework: null,
    },
  };

  const scripts = { 'scr-rainbell-1': rainScript, 'scr-workshop-1': workshopScriptData, 'scr-kite-1': kite };
  const plans = { 'plan-rainbell-1': rainPlan, 'plan-workshop-1': workshopPlanData };

  const tasks = {
    'tsk-rainbell-note-1': {
      id: 'tsk-rainbell-note-1', projectId: 'prj-rainbell', versionId: 'ver-rainbell-1', kind: 'note',
      title: '审片准备 · 封面候选', status: 'done', mock: true,
      createdAt: nowIso(-1000 * 60 * 42), startedAt: nowIso(-1000 * 60 * 42), endedAt: nowIso(-1000 * 60 * 38),
      stages: [
        { key: 'keyframe', label: '抽取关键帧', status: 'done', detail: '从预演中抽 6 张关键帧', durationMs: 90000 },
        { key: 'cover', label: '生成封面候选', status: 'done', detail: '生成 3 张 9:16 封面候选（原型模拟）', durationMs: 140000 },
      ],
      artifacts: [{ label: '封面候选 3 张', kind: 'image' }, { label: '封面说明', kind: 'doc' }],
      note: '这是早期预演阶段的封面准备，不影响当前方案。',
    },
    'tsk-workshop-rework-failed': {
      id: 'tsk-workshop-rework-failed', projectId: 'prj-workshop', versionId: 'ver-workshop-1', kind: 'rework',
      title: '镜头 02 返工 · 递表动作', status: 'failed', mock: true,
      createdAt: nowIso(-1000 * 60 * 58), startedAt: nowIso(-1000 * 60 * 58), endedAt: nowIso(-1000 * 60 * 55),
      parentTaskId: 'tsk-workshop-direct-1', scope: { shotId: 'shot-w2', instruction: '让钟表匠把怀表递给小机器人，机器人抬头接住。' },
      stages: [
        { key: 'lock', label: '锁定父版本', status: 'done', detail: '方案 v1 · 镜头 02', durationMs: 4000 },
        { key: 'parse', label: '解析修改意见', status: 'done', detail: '目标：钟表匠 → 小机器人，递物 + 接住', durationMs: 5000 },
        { key: 'arrange', label: '编排表演与接触', status: 'failed', detail: '机器人资产没有 receive 动作，引擎也不支持角色间递物接触', durationMs: 6000 },
        { key: 'compile', label: '编译并重渲染预演', status: 'waiting', detail: '等待上一步修复', durationMs: 8000 },
        { key: 'compare', label: '生成对比', status: 'waiting', detail: '等待新预演', durationMs: 4000 },
      ],
      error: {
        code: 'ASSET_ACTION_MISSING',
        title: '这一版演不出来：缺少“接住”动作',
        what: '导演想把怀表从钟表匠手里递给小机器人，但机器人资产只有 idle / tilt_head 两个动作，没有 receive；当前引擎也不支持角色之间的递物接触。',
        impact: '只影响镜头 02 的返工版本；父方案 v1 与已生成的预演都还在。',
        detail: '缺口：character/robot@1.actions 缺少 receive；能力：character-contact 为 unsupported（待 P2 引擎能力边界确认）。',
        actions: [
          { id: 'table', label: '改为放在桌上重试', hint: '缩短动作范围：不接触，只把怀表放到桌面。', primary: true },
          { id: 'asset', label: '提出资产需求', hint: '补充机器人的 receive 动作，设计预留，未接入。' },
          { id: 'director', label: '让导演换一种表演', hint: '重新编排这一镜，不使用递物。' },
        ],
      },
      artifacts: [{ label: '父方案 v1', kind: 'plan' }],
    },
    'tsk-workshop-partial': {
      id: 'tsk-workshop-partial', projectId: 'prj-workshop', versionId: 'ver-workshop-1', kind: 'production',
      title: '正式生产 · 拾光者的房间', status: 'partial', mock: true,
      createdAt: nowIso(-1000 * 60 * 95), startedAt: nowIso(-1000 * 60 * 95), endedAt: nowIso(-1000 * 60 * 88),
      stages: [
        { key: 'render', label: '动画渲染', status: 'done', detail: '408 帧已渲染并保留', durationMs: 180000 },
        { key: 'voice', label: '配音', status: 'failed', detail: 'CosyVoice 未响应（原型模拟服务不可用）', durationMs: 60000 },
        { key: 'sound', label: '音效与字幕', status: 'waiting', detail: '等待配音完成', durationMs: 40000 },
        { key: 'compose', label: '画面合成', status: 'waiting', detail: '没有音轨，暂不能合成成片', durationMs: 50000 },
        { key: 'tech', label: '技术质检', status: 'waiting', detail: '等待成片', durationMs: 40000 },
        { key: 'art', label: '艺术评审', status: 'waiting', detail: '未配置视觉评审模型', durationMs: 20000 },
        { key: 'human', label: '人工终审', status: 'waiting', detail: '等待成片', durationMs: 0 },
      ],
      partial: {
        title: '动画与预演已经完成，配音没有生成',
        what: 'Godot 已渲染 408 帧（13.6 秒），但配音服务没有返回音频，因此字幕、合成和技术质检都没有开始。',
        impact: '成片暂时不可用；已完成画面、预演和父方案都保留，不需要重新渲染。',
        actions: [
          { id: 'voice', label: '仅重跑配音', hint: '复用已渲染帧，只补 4 句台词与字幕。', primary: true },
          { id: 'preview', label: '播放已完成的预演', hint: '先检查画面节奏，不等成片。' },
          { id: 'close', label: '结束这次任务', hint: '保留产物，稍后再继续。' },
        ],
      },
      artifacts: [
        { label: '动画帧 408 张', kind: 'frames' },
        { label: '预演 13.6s', kind: 'preview' },
        { label: '音频：0 条', kind: 'audio' },
      ],
    },
    'tsk-kite-cancelled': {
      id: 'tsk-kite-cancelled', projectId: 'prj-kite', versionId: 'ver-kite-1', kind: 'topic',
      title: 'AI 选题草案 · 老屋檐下的风筝线', status: 'cancelled', mock: true,
      createdAt: nowIso(-1000 * 60 * 60 * 26), startedAt: nowIso(-1000 * 60 * 60 * 26), endedAt: nowIso(-1000 * 60 * 60 * 25),
      stages: [
        { key: 'collect', label: '采集候选资料', status: 'done', detail: '抖音 CLI 已授权作品 18 条，收藏 6 条（原型模拟）', durationMs: 40000 },
        { key: 'draft', label: '生成选题草案', status: 'cancelled', detail: '你在草案写到一半时取消了', durationMs: 60000 },
      ],
      cancelled: {
        title: '你取消了这次选题草案',
        what: '草稿写到“风筝线缠住屋檐”时被取消；已采集的 24 条候选资料与摘要仍然保留。',
        impact: '不会生成项目，也不会占用后台任务；下次可以从断点继续。',
        actions: [
          { id: 'resume', label: '从断点继续', hint: '保留已采集资料，接着写草案。', primary: true },
          { id: 'materials', label: '查看已保留资料', hint: '打开定时策划的候选资料。' },
        ],
      },
      artifacts: [{ label: '候选资料 24 条', kind: 'data' }],
    },
  };

  const state = {
    schema: 1,
    createdAt: seedNow,
    projects,
    versions,
    scripts,
    plans,
    tasks,
    assets,
    reviews: {},
    activity: {},
    ui: {
      tabs: [
        { id: 'tab-1', view: 'creative', projectId: 'prj-rainbell', versionId: 'ver-rainbell-1', shotId: 'shot-r2' },
        { id: 'tab-2', view: 'production', projectId: 'prj-workshop', versionId: 'ver-workshop-1', shotId: null },
        { id: 'tab-3', view: 'script', projectId: 'prj-kite', versionId: 'ver-kite-1', shotId: null },
      ],
      activeTabId: 'tab-1',
      inspectorOpen: true,
      guideProgress: {},
      guideSeen: false,
      advanced: false,
      taskDrawer: false,
      compare: null,
      notice: null,
    },
    counters: { task: 10, version: 10, plan: 10, script: 10, review: 10 },
    meta: {
      base: '2026-12-09', product: '逐帧 · AI 动画工作台', mock: true,
      note: '所有项目、任务、版本、镜头均为原型模拟数据；未连接生产 API、数据库或导演 Agent。',
    },
  };
  return state;
}

export { PALETTES };
