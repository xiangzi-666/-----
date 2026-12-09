/* 实时像素预演渲染器。216×384 逻辑画布，最近邻放大；所有画面由代码绘制，不依赖外部图片。 */

export const W = 216;
export const H = 384;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ease = t => t * t * (3 - 2 * t);

function px(ctx, x, y, w, h, color) {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

function glow(ctx, cx, cy, radius, color, steps = 4) {
  for (let i = steps; i >= 1; i--) {
    const r = (radius * i) / steps;
    ctx.globalAlpha = 0.055 * (steps - i + 1);
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(cx - r), Math.round(cy - r), Math.round(r * 2), Math.round(r * 2));
  }
  ctx.globalAlpha = 1;
}

/* 角色。世界坐标下约 36px 高，镜头缩放决定最终大小。 */
const PEOPLE = {
  postman: { coat: '#33506a', dark: '#22384d', skin: '#c99b74', hair: '#2a211c', bag: '#8a5a35', cap: '#1d3042' },
  resident: { coat: '#7a5b4a', dark: '#5c4234', skin: '#d2a884', hair: '#4a3528', bag: null, cap: null },
  guard: { coat: '#45503b', dark: '#2d3526', skin: '#bf9268', hair: '#2a251c', bag: null, cap: '#2b3324' },
  oldman: { coat: '#5a4a3f', dark: '#41352c', skin: '#c49a78', hair: '#d8d4c6', bag: null, cap: '#332a26' },
  clockmaker: { coat: '#cfc0a2', dark: '#9b8a70', skin: '#ce9f78', hair: '#4e3b2c', bag: null, cap: null, apron: '#7a5a40' },
  robot: { coat: '#97a3a5', dark: '#5a6466', skin: '#97a3a5', hair: '#5a6466', bag: null, cap: null },
};

function drawPerson(ctx, type, x, groundY, pose, phase, facing = 1, options = {}) {
  const p = PEOPLE[type] || PEOPLE.postman;
  const baseX = Math.round(x);
  const bob = pose === 'walk' ? Math.round(Math.sin(phase * 9) * 1) : 0;
  const y = Math.round(groundY) + bob;
  const dir = facing >= 0 ? 1 : -1;
  const scale = options.scale || 1;
  const sx = v => baseX + Math.round(v * dir * scale);
  const sy = v => y + Math.round(v * scale);
  const sw = v => Math.max(1, Math.round(v * scale));
  const sh = v => Math.max(1, Math.round(v * scale));

  // 影子
  px(ctx, baseX - 9 * scale, groundY - 2, 18 * scale, 2, 'rgba(0,0,0,0.28)');

  if (type === 'robot') {
    px(ctx, sx(-7), sy(-22), sw(14), sh(14), p.coat);
    px(ctx, sx(-5), sy(-20), sw(10), sh(10), '#b7c0c1');
    px(ctx, sx(-4), sy(-32), sw(9), sh(9), p.coat);
    px(ctx, sx(-2), sy(-29), sw(3), sh(2), '#f0c56a');
    px(ctx, sx(-8), sy(-9), sw(4), sh(9), p.dark);
    px(ctx, sx(4), sy(-9), sw(4), sh(9), p.dark);
    px(ctx, sx(-11), sy(-20), sw(3), sh(9), p.dark);
    px(ctx, sx(8), sy(-20), sw(3), sh(9), p.dark);
    return;
  }

  // 坐姿（工坊）：桌面挡住下半身
  if (pose === 'work' || pose === 'sit') {
    px(ctx, sx(-7), sy(-18), sw(14), sh(10), p.coat);
    px(ctx, sx(-5), sy(-9), sw(10), sh(9), p.dark);
    px(ctx, sx(-4), sy(-26), sw(8), sh(8), p.skin);
    px(ctx, sx(-4), sy(-27), sw(8), sh(3), p.hair);
    px(ctx, sx(1), sy(-23), sw(2), sh(1), '#2a211c');
    // 手臂放在桌面
    px(ctx, sx(-9), sy(-17), sw(5), sh(3), p.coat);
    px(ctx, sx(4), sy(-17), sw(6), sh(3), p.coat);
    px(ctx, sx(8), sy(-17), sw(2), sh(2), p.skin);
    if (type === 'clockmaker') {
      px(ctx, sx(-4), sy(-9), sw(8), sh(9), p.apron);
      px(ctx, sx(1), sy(-22), sw(2), sh(1), '#2a211c');
      px(ctx, sx(2), sy(-23), sw(3), sh(3), 'rgba(216,196,122,0.28)');
    }
    return;
  }

  // 腿
  if (pose === 'walk') {
    const swing = Math.sin(phase * 9) > 0 ? 2 : -2;
    px(ctx, sx(-5 + swing), sy(-12), sw(4), sh(12), p.dark);
    px(ctx, sx(1 - swing), sy(-12), sw(4), sh(12), p.dark);
    px(ctx, sx(-5 + swing), sy(-1), sw(5), sh(2), '#1b1a18');
    px(ctx, sx(1 - swing), sy(-1), sw(5), sh(2), '#1b1a18');
  } else {
    px(ctx, sx(-4), sy(-12), sw(3), sh(12), p.dark);
    px(ctx, sx(1), sy(-12), sw(3), sh(12), p.dark);
    px(ctx, sx(-4), sy(-1), sw(4), sh(2), '#1b1a18');
    px(ctx, sx(1), sy(-1), sw(4), sh(2), '#1b1a18');
  }

  // 身体
  px(ctx, sx(-6), sy(-26), sw(12), sh(14), p.coat);
  px(ctx, sx(-6), sy(-26), sw(12), sh(2), p.dark);
  if (p.apron) px(ctx, sx(-3), sy(-13), sw(7), sh(9), p.apron);

  // 头
  px(ctx, sx(-4), sy(-34), sw(8), sh(8), p.skin);
  px(ctx, sx(-4), sy(-35), sw(8), sh(3), p.hair);
  px(ctx, sx(1), sy(-30), sw(2), sh(1), '#2a211c');
  if (type === 'oldman') {
    px(ctx, sx(-3), sy(-28), sw(7), sh(4), '#d8d4c6');
    px(ctx, sx(-2), sy(-27), sw(5), sh(1), '#b9b3a5');
  }
  if (type === 'clockmaker') {
    px(ctx, sx(-3), sy(-31), sw(3), sh(2), 'rgba(216,196,122,0.55)');
    px(ctx, sx(1), sy(-31), sw(3), sh(2), 'rgba(216,196,122,0.55)');
  }
  if (p.cap) px(ctx, sx(-5), sy(-36), sw(10), sh(3), p.cap);
  if (type === 'resident') px(ctx, sx(-5), sy(-27), sw(3), sh(4), p.hair);

  // 手臂
  const armY = sy(-25);
  if (pose === 'letter' || pose === 'hand') {
    px(ctx, sx(-9), armY, sw(3), sh(11), p.coat);
    px(ctx, sx(5), armY + 4, sw(7), sh(3), p.coat);
    px(ctx, sx(11), armY + 4, sw(3), sh(2), p.skin);
    if (pose === 'letter') {
      px(ctx, sx(13), armY + 1, sw(6), sh(4), '#efe6d0');
      px(ctx, sx(13), armY + 3, sw(6), sh(1), '#b8ad95');
    }
  } else if (pose === 'receive') {
    px(ctx, sx(-9), armY + 2, sw(3), sh(10), p.coat);
    px(ctx, sx(4), armY + 2, sw(7), sh(3), p.coat);
    px(ctx, sx(10), armY + 3, sw(2), sh(2), p.skin);
  } else if (pose === 'lantern') {
    px(ctx, sx(-9), armY + 2, sw(3), sh(12), p.coat);
    px(ctx, sx(5), armY - 6, sw(3), sh(12), p.coat);
    px(ctx, sx(7), armY + 5, sw(2), sh(1), '#4a3a22');
    px(ctx, sx(6), armY + 6, sw(5), sh(6), '#f0c56a');
    px(ctx, sx(7), armY + 7, sw(3), sh(4), '#fff0bd');
    px(ctx, sx(6), armY + 12, sw(5), sh(2), '#6b5634');
  } else if (pose === 'door') {
    px(ctx, sx(-9), armY, sw(3), sh(11), p.coat);
    px(ctx, sx(5), armY, sw(3), sh(11), p.coat);
  } else {
    const swing = pose === 'walk' ? (Math.sin(phase * 9) > 0 ? 2 : -2) : 0;
    px(ctx, sx(-9), armY - swing, sw(3), sh(11), p.coat);
    px(ctx, sx(5), armY + swing, sw(3), sh(11), p.coat);
    px(ctx, sx(-9), armY + 10 - swing, sw(3), sh(2), p.skin);
    px(ctx, sx(5), armY + 10 + swing, sw(3), sh(2), p.skin);
  }

  if (type === 'postman') {
    px(ctx, sx(-8), sy(-22), sw(5), sh(7), p.bag);
    px(ctx, sx(-8), sy(-23), sw(5), sh(2), '#5f3d24');
    px(ctx, sx(-7), sy(-20), sw(3), sh(1), '#c8a36e');
  }
}

function personAt(shot, key, config, t) {
  if (!config) return null;
  if (config.enterAt !== undefined && t < config.enterAt) return null;
  const enterAt = config.enterAt || 0;
  const span = Math.max(0.2, shot.duration - enterAt);
  const progress = clamp((t - enterAt) / span, 0, 1);
  const x = config.from !== undefined
    ? config.from + (config.to - config.from) * ease(progress)
    : config.at;
  const moving = config.gait === 'walk' && progress > 0.01 && progress < 0.99;
  return {
    x, pose: config.pose || (moving ? 'walk' : 'idle'), phase: t,
    facing: config.facing || 1,
  };
}

/* ----------------------------- 港口 ----------------------------- */

function drawHarbor(ctx, { shot, t, time, plan }) {
  // 天空
  px(ctx, 0, 0, W, 52, '#1b2730');
  px(ctx, 0, 52, W, 48, '#22323c');
  px(ctx, 0, 100, W, 46, '#2a3c46');
  px(ctx, 0, 146, W, 44, '#354a54');
  px(ctx, 0, 190, W, 22, '#46606a');

  // 远城与吊机
  for (let i = 0; i < 9; i++) {
    const bx = 8 + i * 25;
    const bh = 12 + ((i * 7) % 14);
    px(ctx, bx, 190 - bh, 14, bh, '#1a2830');
  }
  // 灯塔
  px(ctx, 20, 200, 26, 8, '#26343a');
  px(ctx, 24, 92, 14, 108, '#b9b0a0');
  for (let i = 0; i < 4; i++) px(ctx, 24, 100 + i * 24, 14, 8, '#7a4b42');
  px(ctx, 20, 84, 22, 10, '#2b3438');
  px(ctx, 25, 86, 12, 6, '#f2cf82');
  px(ctx, 22, 80, 18, 4, '#1b2429');

  // 灯塔光束
  const sweep = Math.sin(time * 0.42 + 0.6);
  const beamAlpha = 0.06 + Math.max(0, sweep) * 0.06;
  ctx.globalAlpha = beamAlpha;
  for (let i = 0; i < 26; i++) {
    const bx = 31 + i * 7;
    const by = 89 + Math.round(sweep * 0.6 * i);
    px(ctx, bx, by - 2, 8, 4, '#f6d99a');
  }
  ctx.globalAlpha = 1;

  // 海面
  px(ctx, 0, 212, W, 160, '#1d2d36');
  for (let i = 0; i < 14; i++) {
    const y = 218 + i * 9;
    const x = (i * 37 + 11) % W;
    px(ctx, x, y, 10 + (i % 3) * 6, 1, '#2c4650');
    px(ctx, (x + 90) % W, y + 3, 7, 1, '#33525d');
  }
  // 栈桥
  px(ctx, 0, 282, W, 8, '#3a3128');
  px(ctx, 0, 290, W, 4, '#1d252a');
  for (let i = 0; i < 8; i++) px(ctx, i * 28 + 4, 294, 3, 28, '#2a2822');
  for (let i = 0; i < 18; i++) px(ctx, i * 12, 282, 1, 8, '#2b241d');

  // 闸口与灯
  const lampOn = shot.id === 'shot-h4' || t >= (plan.events.find(event => event.id === 'evt-lamp')?.at ?? 99);
  px(ctx, 154, 208, 5, 88, '#3a3630');
  px(ctx, 188, 208, 5, 88, '#3a3630');
  px(ctx, 154, 208, 39, 4, '#4a453c');
  px(ctx, 158, 216, 31, 12, '#57503f');
  px(ctx, 160, 218, 27, 8, '#2b2a24');
  px(ctx, 163, 220, 20, 1, '#8b826a');
  px(ctx, 163, 224, 15, 1, '#8b826a');
  // 告示
  px(ctx, 160, 236, 24, 16, '#6d6250');
  px(ctx, 162, 238, 20, 12, '#d7c9a9');
  px(ctx, 164, 241, 16, 1, '#4a4335');
  px(ctx, 164, 245, 11, 1, '#4a4335');
  // 灯柱
  px(ctx, 180, 248, 3, 34, '#2e3330');
  px(ctx, 176, 242, 11, 9, '#4b4a40');
  if (lampOn) {
    glow(ctx, 181, 246, 44, '#f2c56b', 4);
    px(ctx, 178, 243, 7, 6, '#ffe6a8');
    px(ctx, 180, 244, 3, 3, '#fff6d8');
  } else {
    px(ctx, 178, 243, 7, 6, '#6b5f45');
  }

  // 人物
  const postman = personAt(shot, 'postman', shot.blocking.postman, t);
  if (postman) drawPerson(ctx, 'postman', postman.x, 296, postman.pose, postman.phase, 1);
  const guard = personAt(shot, 'guard', shot.blocking.guard, t);
  if (guard) drawPerson(ctx, 'guard', guard.x, 296, guard.pose, guard.phase, -1);
  const oldman = personAt(shot, 'oldman', shot.blocking.oldman, t);
  if (oldman) drawPerson(ctx, 'oldman', oldman.x, 296, oldman.pose, oldman.phase, -1);

  // 前景缆桩
  px(ctx, 196, 340, 16, 44, '#121a1e');
  px(ctx, 198, 340, 12, 5, '#222d32');
  px(ctx, 203, 344, 2, 40, '#0d1418');
  px(ctx, 0, 352, 26, 32, '#121a1e');

  // 雾带
  const drift = time * 6;
  for (let i = 0; i < 3; i++) {
    const y = 150 + i * 62;
    ctx.globalAlpha = 0.07 + i * 0.015;
    for (let j = 0; j < 9; j++) {
      const x = ((j * 34 + drift * (i + 1) * 0.8) % (W + 40)) - 20;
      px(ctx, x, y, 34, 6, '#b8c8c8');
      px(ctx, x + 8, y + 6, 22, 3, '#a9bcbc');
    }
    ctx.globalAlpha = 1;
  }
  // 暗角
  px(ctx, 0, 0, W, 3, 'rgba(0,0,0,0.28)');
  px(ctx, 0, H - 3, W, 3, 'rgba(0,0,0,0.34)');
}

/* ----------------------------- 雨夜街道 ----------------------------- */

function drawStreet(ctx, { shot, t, time, plan }) {
  px(ctx, 0, 0, W, 58, '#111722');
  px(ctx, 0, 58, W, 58, '#161e2b');
  px(ctx, 0, 116, W, 50, '#1d2635');
  px(ctx, 0, 166, W, 44, '#242e3e');

  // 建筑
  const buildings = [
    [0, 74, 92, 70], [70, 104, 58, 120], [122, 84, 44, 200], [160, 56, 32, 180], [188, 28, 28, 150],
  ];
  for (const [x, w, y, h] of buildings) {
    px(ctx, x, y, w, h, '#18202c');
    px(ctx, x, y, w, 2, '#26303e');
  }
  // 窗
  const windows = [[12, 96], [26, 96], [12, 120], [36, 120], [78, 128], [94, 128], [78, 152], [180, 96], [196, 120], [180, 144]];
  for (let i = 0; i < windows.length; i++) {
    const [x, y] = windows[i];
    const lit = (i % 3 === 0);
    px(ctx, x, y, 8, 6, lit ? '#d9a45b' : '#232c3a');
    px(ctx, x, y, 8, 1, 'rgba(0,0,0,0.25)');
  }

  // 街面
  px(ctx, 0, 210, W, 174, '#1b222d');
  px(ctx, 0, 210, W, 3, '#2a3444');
  for (let i = 0; i < 10; i++) {
    px(ctx, (i * 29) % W, 226 + i * 14, 18, 1, '#27303e');
  }
  // 湿地反光
  px(ctx, 72, 242, 28, 3, 'rgba(217,164,91,0.22)');
  px(ctx, 84, 250, 10, 2, 'rgba(217,164,91,0.14)');
  px(ctx, 128, 268, 42, 3, 'rgba(198,214,226,0.12)');
  px(ctx, 30, 290, 26, 2, 'rgba(198,214,226,0.08)');

  // 路灯
  px(ctx, 42, 148, 4, 136, '#252c36');
  px(ctx, 34, 142, 20, 5, '#2e3642');
  px(ctx, 38, 136, 12, 7, '#4a4130');
  glow(ctx, 44, 148, 58, '#e0a75a', 4);
  px(ctx, 40, 140, 8, 5, '#ffd48a');

  // 门与台阶
  px(ctx, 144, 204, 46, 126, '#2c2926');
  px(ctx, 148, 208, 38, 122, '#4a3a30');
  px(ctx, 152, 214, 30, 112, '#3a2c25');
  px(ctx, 154, 216, 26, 108, '#4d382d');
  // 门内暖光与门缝
  const ajar = shot.id === 'shot-r3' ? 6 : shot.id === 'shot-r4' ? 18 : 0;
  if (ajar) {
    px(ctx, 154, 216, ajar, 108, '#e5b56b');
    px(ctx, 154 + ajar, 216, 26 - ajar, 108, '#3d2c25');
    glow(ctx, 168, 260, 34, '#f0c070', 3);
  }
  px(ctx, 174, 266, 2, 2, '#c9a35a');
  // 门牌与灯
  px(ctx, 162, 196, 18, 8, '#6a5c48');
  px(ctx, 165, 198, 12, 1, '#d7c9a9');
  px(ctx, 168, 178, 4, 18, '#2b2b2a');
  px(ctx, 162, 172, 16, 7, '#4b4334');
  glow(ctx, 170, 176, 30, '#e8b45e', 3);
  px(ctx, 164, 173, 12, 4, '#ffd28a');
  // 台阶
  px(ctx, 138, 330, 58, 6, '#31302c');
  px(ctx, 134, 336, 66, 6, '#292825');

  // 人物
  const postman = personAt(shot, 'postman', shot.blocking.postman, t);
  if (postman) drawPerson(ctx, 'postman', postman.x, 334, postman.pose, postman.phase, 1);
  const resident = personAt(shot, 'resident', shot.blocking.resident, t);
  if (resident) drawPerson(ctx, 'resident', resident.x, 334, resident.pose, resident.phase, -1);

  // 雨
  ctx.globalAlpha = 0.55;
  for (let i = 0; i < 46; i++) {
    const x = ((i * 29 + time * 46) % (W + 20)) - 10;
    const y = ((i * 53 + time * 190) % (H + 30)) - 10;
    px(ctx, x, y, 1, 5 + (i % 3), '#9fb3c4');
  }
  ctx.globalAlpha = 0.22;
  for (let i = 0; i < 26; i++) {
    const x = ((i * 41 + time * 30) % (W + 20)) - 10;
    const y = ((i * 67 + time * 130) % (H + 30)) - 10;
    px(ctx, x, y, 1, 9, '#c8d6e2');
  }
  ctx.globalAlpha = 1;

  // 前景雨棚
  px(ctx, 0, 0, 26, 6, '#0f141c');
  px(ctx, 0, 0, 3, 54, '#0f141c');
  px(ctx, 190, 0, 26, 4, '#0b0f16');
}

/* ----------------------------- 室内工坊 ----------------------------- */

function drawWorkshop(ctx, { shot, t, time, plan }) {
  // 墙
  px(ctx, 0, 0, W, 280, '#33251f');
  for (let i = 0; i < 12; i++) px(ctx, i * 19, 0, 1, 280, '#3d2c25');
  px(ctx, 0, 0, W, 8, '#241914');
  px(ctx, 0, 268, W, 12, '#241a16');

  // 书架
  px(ctx, 20, 52, 84, 4, '#5a402f');
  px(ctx, 20, 104, 84, 4, '#5a402f');
  px(ctx, 20, 52, 3, 56, '#4a3528');
  px(ctx, 101, 52, 3, 56, '#4a3528');
  const books = ['#8a4a3a', '#4f6354', '#a58352', '#5a4a6a', '#7a6542'];
  for (let i = 0; i < 8; i++) {
    px(ctx, 26 + i * 9, 40 - (i % 3) * 4, 6, 12 + (i % 3) * 4, books[i % books.length]);
  }
  for (let i = 0; i < 6; i++) {
    px(ctx, 26 + i * 12, 94, 8, 10, books[(i + 2) % books.length]);
  }

  // 挂钟
  px(ctx, 118, 36, 18, 26, '#4a3528');
  px(ctx, 121, 39, 12, 12, '#d8c8a2');
  px(ctx, 126, 41, 2, 5, '#3a2c22');
  px(ctx, 127, 45, 3, 1, '#3a2c22');
  px(ctx, 118, 62, 18, 2, '#2b1f19');

  // 窗
  const dawn = shot.id === 'shot-w3' ? clamp((t - 1.0) / 2.6, 0, 1) : 0;
  px(ctx, 150, 56, 52, 112, '#1b2228');
  px(ctx, 154, 60, 44, 104, dawn > 0.4 ? '#6e8e9e' : '#263b47');
  if (dawn > 0) {
    ctx.globalAlpha = dawn * 0.7;
    px(ctx, 154, 60, 44, 104, '#a7c5cf');
    ctx.globalAlpha = 1;
  }
  // 窗格
  px(ctx, 174, 60, 3, 104, '#3a2c25');
  px(ctx, 154, 108, 44, 3, '#3a2c25');
  // 月亮/晨光
  if (!dawn) {
    px(ctx, 166, 72, 10, 10, '#c8d8de');
    px(ctx, 168, 74, 6, 6, '#e4edf0');
  } else {
    px(ctx, 158, 130, 36, 4, 'rgba(220,233,236,0.5)');
  }

  // 桌面
  px(ctx, 28, 280, 164, 8, '#7a5238');
  px(ctx, 28, 288, 164, 4, '#5d3d2a');
  px(ctx, 34, 292, 6, 72, '#4a3022');
  px(ctx, 180, 292, 6, 72, '#4a3022');
  // 桌上零件
  px(ctx, 52, 274, 16, 6, '#9a8a6a');
  px(ctx, 58, 271, 5, 3, '#c9b98a');
  px(ctx, 80, 274, 10, 4, '#5a5040');
  px(ctx, 140, 272, 12, 8, '#8a7458');

  // 桌灯
  px(ctx, 118, 236, 4, 44, '#3a2c24');
  px(ctx, 108, 230, 24, 8, '#4a3528');
  px(ctx, 112, 228, 16, 3, '#e8c27a');
  glow(ctx, 120, 240, 78, '#efb45f', 5);
  const flicker = 0.88 + Math.sin(time * 7.3) * 0.06 + Math.sin(time * 2.1) * 0.04;
  ctx.globalAlpha = flicker;
  px(ctx, 114, 231, 12, 6, '#ffe2a0');
  ctx.globalAlpha = 1;

  // 怀表（特写时更明显）
  const watchBigger = shot.id === 'shot-w2';
  const watchX = watchBigger ? 104 : 128;
  const watchY = watchBigger ? 262 : 272;
  const ws = watchBigger ? 1 : 1;
  px(ctx, watchX, watchY, 12 * ws, 3, '#b59a5e');
  px(ctx, watchX + 2, watchY + 2, 8, 8, '#8a7447');
  px(ctx, watchX + 3, watchY + 3, 6, 6, '#d8c690');
  px(ctx, watchX + 5, watchY + 4, 1, 3, '#4a3c25');
  px(ctx, watchX + 6, watchY + 6, 2, 1, '#4a3c25');

  // 钟表匠
  const clockmaker = personAt(shot, 'clockmaker', shot.blocking.clockmaker, t);
  if (clockmaker) drawPerson(ctx, 'clockmaker', clockmaker.x, 280, 'work', t, 1);

  // 前景窗框/垂线
  px(ctx, 0, 0, 4, H, '#1c1411');
  px(ctx, 212, 0, 4, H, '#1c1411');

  // 尘埃/暖光颗粒
  ctx.globalAlpha = 0.10;
  for (let i = 0; i < 12; i++) {
    const x = (i * 31 + time * 3) % W;
    const y = 190 + (i * 17) % 120;
    px(ctx, x, y, 1, 1, '#ffe2a0');
  }
  ctx.globalAlpha = 1;
  px(ctx, 0, H - 8, W, 8, '#120d0b');
}

/* ----------------------------- 通用入口 ----------------------------- */

export function renderFrame(canvas, { plan, shot, time, final = false }) {
  if (!canvas) return;
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, W, H);
  if (!plan || !shot) {
    px(ctx, 0, 0, W, H, '#14171b');
    return;
  }
  const zoom = Math.max(1, Number(shot.camera?.zoom) || 1);
  const viewW = W / zoom;
  const viewH = H / zoom;
  const viewX = clamp(Number(shot.camera?.x) || 0, 0, Math.max(0, W - viewW));
  const viewY = clamp(Number(shot.camera?.y) || 0, 0, Math.max(0, H - viewH));
  const t = clamp(time - shot.start, 0, shot.duration);
  ctx.save();
  ctx.scale(zoom, zoom);
  ctx.translate(-viewX, -viewY);
  const sceneKey = shot.sceneKey || plan.sceneKey || 'harbor';
  if (sceneKey === 'street') drawStreet(ctx, { shot, t, time, plan });
  else if (sceneKey === 'workshop') drawWorkshop(ctx, { shot, t, time, plan });
  else drawHarbor(ctx, { shot, t, time, plan });
  ctx.restore();
  // 画面颗粒（极轻）
  if (!final) {
    ctx.globalAlpha = 0.035;
    for (let i = 0; i < 24; i++) {
      const x = (i * 47 + time * 2) % W;
      const y = (i * 29 + 7) % H;
      px(ctx, x, y, 1, 1, '#ffffff');
    }
    ctx.globalAlpha = 1;
  }
}

export function drawAssetThumb(canvas, asset) {
  if (!canvas) return;
  const w = 96, h = 96;
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, w, h);
  const sprite = asset.sprite;
  if (asset.kind === 'character') {
    px(ctx, 0, 0, w, h, '#1b1e23');
    px(ctx, 0, 68, w, 28, '#22262c');
    const types = { postman: 'postman', resident: 'resident', guard: 'guard', oldman: 'oldman', clockmaker: 'clockmaker', robot: 'robot' };
    const type = types[sprite] || 'postman';
    drawPerson(ctx, type, 48, 72, 'idle', 0, 1, { scale: 1.15 });
    return;
  }
  if (asset.kind === 'scene') {
    const key = sprite === 'harbor' ? 'harbor' : sprite === 'workshop' ? 'workshop' : 'street';
    ctx.save();
    const fakePlan = { sceneKey: key, events: [] };
    const fakeShot = { id: 'thumb', start: 0, duration: 1, sceneKey: key, camera: { zoom: 1, x: 0, y: 0 }, blocking: {} };
    ctx.translate(0, 0);
    ctx.scale(w / W, h / H);
    if (key === 'street') drawStreet(ctx, { shot: fakeShot, t: 0, time: 0, plan: fakePlan });
    else if (key === 'workshop') drawWorkshop(ctx, { shot: fakeShot, t: 0, time: 0, plan: fakePlan });
    else drawHarbor(ctx, { shot: fakeShot, t: 0, time: 0, plan: fakePlan });
    ctx.restore();
    return;
  }
  // 道具/特效/表情
  px(ctx, 0, 0, w, h, '#1b1e23');
  px(ctx, 0, 68, w, 28, '#22262c');
  if (sprite === 'letter') {
    px(ctx, 28, 38, 40, 26, '#efe6d0');
    px(ctx, 28, 38, 40, 3, '#c8bc9f');
    px(ctx, 45, 44, 6, 6, '#b54b42');
    px(ctx, 38, 52, 20, 1, '#9d9178');
  } else if (sprite === 'lamp') {
    px(ctx, 44, 26, 8, 40, '#3a3020');
    px(ctx, 36, 24, 24, 12, '#5a4a2c');
    px(ctx, 40, 36, 16, 16, '#f0c56a');
    px(ctx, 44, 40, 8, 8, '#fff0bd');
  } else if (sprite === 'watch') {
    px(ctx, 34, 34, 28, 34, '#8a7447');
    px(ctx, 38, 38, 20, 24, '#d8c690');
    px(ctx, 47, 42, 2, 9, '#4a3c25');
    px(ctx, 48, 50, 6, 2, '#4a3c25');
    px(ctx, 42, 30, 12, 4, '#b59a5e');
  } else if (sprite === 'door') {
    px(ctx, 30, 22, 36, 56, '#4a3a30');
    px(ctx, 34, 26, 28, 48, '#3a2c25');
    px(ctx, 56, 48, 2, 2, '#c9a35a');
  } else if (sprite === 'gate') {
    px(ctx, 26, 18, 6, 60, '#4a453c');
    px(ctx, 62, 18, 6, 60, '#4a453c');
    px(ctx, 26, 18, 42, 4, '#57503f');
    px(ctx, 34, 30, 26, 14, '#6d6250');
  } else if (sprite === 'rain') {
    ctx.strokeStyle = '#9fb3c4'; ctx.lineWidth = 1;
    for (let i = 0; i < 12; i++) {
      const x = 10 + i * 8; const y = 12 + (i % 5) * 12;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 3, y + 12); ctx.stroke();
    }
  } else if (sprite === 'fog') {
    for (let i = 0; i < 4; i++) {
      ctx.globalAlpha = 0.12 + i * 0.03;
      px(ctx, 8, 24 + i * 14, 78, 8, '#c9d6d6');
    }
    ctx.globalAlpha = 1;
  } else if (sprite === 'rope') {
    px(ctx, 44, 18, 8, 60, '#2a2420');
    px(ctx, 36, 26, 24, 6, '#4a3c30');
  } else if (sprite === 'bench') {
    px(ctx, 12, 54, 72, 8, '#7a5238');
    px(ctx, 18, 62, 6, 24, '#4a3022');
    px(ctx, 72, 62, 6, 24, '#4a3022');
  } else if (sprite === 'worry') {
    px(ctx, 32, 30, 32, 32, '#d2a884');
    px(ctx, 38, 40, 5, 2, '#3a2c22');
    px(ctx, 53, 40, 5, 2, '#3a2c22');
    px(ctx, 44, 52, 8, 1, '#8a4a3a');
  } else {
    px(ctx, 34, 30, 28, 28, '#5a4a3a');
  }
}

export function drawShotThumb(canvas, plan, shot, time) {
  if (!canvas) return;
  const w = 132, h = 235;
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, w, h);
  const tmp = document.createElement('canvas');
  tmp.width = W; tmp.height = H;
  renderFrame(tmp, { plan, shot, time });
  ctx.drawImage(tmp, 0, 0, w, h);
}
