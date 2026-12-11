// 审片台独立组件（不依赖 app.js，不覆盖 AI-3 的公共前端文件）。
// 数据来源：/api/review/*；人工结论只读 Ops W5 镜像，所有写入都经 Studio 后端校验。
const $ = selector => document.querySelector(selector);
const state = { queue: [], desk: null, selectedShot: null, projectId: '', poll: null, busy: false };
const TECH_CLASS = { pass: 'ok', fail: 'bad', not_run: 'warn', unknown: 'warn' };
const ART_CLASS = { pass: 'ok', fail: 'bad', blocked: 'blocked', pending: 'warn', unknown: 'warn' };
const HUMAN_CLASS = { approved: 'ok', rejected: 'bad', pending: 'warn' };
const SEVERITY_CLASS = { blocker: 'bad', major: 'warn', minor: 'info', info: '' };

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}
function fmtTime(seconds) {
  if (!Number.isFinite(Number(seconds))) return '--:--';
  const value = Math.max(0, Number(seconds));
  const minutes = Math.floor(value / 60);
  return `${String(minutes).padStart(2, '0')}:${(value % 60).toFixed(2).padStart(5, '0')}`;
}
function pct(value, total) {
  return total > 0 ? `${Math.max(0, Math.min(100, (value / total) * 100))}%` : '0%';
}
function pill(kind, label) {
  return `<span class="rd-pill ${kind}">${esc(label)}</span>`;
}
function techPill(tech) {
  return pill(TECH_CLASS[tech?.status] ?? 'warn', tech?.label ?? '无法判断');
}
function artPill(art) {
  return pill(ART_CLASS[art?.status] ?? 'warn', art?.label ?? '无法判断');
}
function humanPill(human) {
  const label = human?.status === 'approved' ? '人工已通过' : human?.status === 'rejected' ? '人工已驳回' : '待人工终审';
  return pill(HUMAN_CLASS[human?.status] ?? 'warn', label);
}
function toast(message, bad = false) {
  let box = $('.rd-toast');
  if (!box) {
    box = document.createElement('div');
    box.className = 'rd-toast';
    document.body.append(box);
  }
  const item = document.createElement('div');
  item.style.background = bad ? '#7d2b1d' : '#202827';
  item.textContent = message;
  box.append(item);
  setTimeout(() => item.remove(), 5200);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    method: options.method ?? 'GET',
    headers: { 'content-type': 'application/json', ...(options.method && options.method !== 'GET' ? { 'x-studio-request': '1' } : {}) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  let payload = {};
  try { payload = text ? JSON.parse(text) : {}; } catch { payload = { error: text.slice(0, 500) }; }
  if (!response.ok) {
    const error = new Error(payload.error ?? `HTTP ${response.status}`);
    error.code = payload.code;
    error.status = response.status;
    throw error;
  }
  return payload;
}

function video() { return $('#review-player'); }
function duration() {
  const element = video();
  return Number.isFinite(element?.duration) && element.duration > 0 ? element.duration : (state.desk?.artifact ? 0 : 0);
}
function totalFrames() {
  return state.desk?.shots?.at(-1)?.endFrame ?? null;
}

async function loadQueue() {
  try {
    const data = await api(`/api/review/queue${state.projectId ? `?projectId=${encodeURIComponent(state.projectId)}` : ''}`);
    state.queue = data.items ?? [];
    renderQueue();
  } catch (error) {
    $('#queue-list').innerHTML = `<p class="rd-notice">队列读取失败：${esc(error.message)}</p>`;
  }
}

function renderQueue() {
  const list = $('#queue-list');
  $('#queue-count').textContent = String(state.queue.length);
  const projects = [...new Map(state.queue.filter(item => item.projectId).map(item => [item.projectId, item.projectName ?? item.projectId])).entries()];
  const filter = $('#project-filter');
  const current = filter.value;
  filter.innerHTML = `<option value="">全部项目</option>${projects.map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`).join('')}`;
  filter.value = projects.some(([id]) => id === current) ? current : '';
  if (!state.queue.length) {
    list.innerHTML = '<p class="rd-muted rd-small">没有可审作品。完成一次真实生产后，成片会自动出现在这里。</p>';
    return;
  }
  list.innerHTML = state.queue.map(item => {
    const selected = state.desk?.job?.id === item.jobId;
    return `<button class="rd-queue-row" data-job="${esc(item.jobId)}" aria-current="${selected}">
      <strong>${esc(item.projectName ?? '未归属项目')} · ${esc(item.versionLabel ?? '无版本')}</strong>
      <small>批次 ${esc(item.batch)} · ${esc(item.annotationCount)} 条批注 · ${esc(new Date(item.updatedAt ?? item.createdAt ?? Date.now()).toLocaleString('zh-CN', { hour12: false }))}</small>
      <span class="rd-row-pills">
        ${pill(TECH_CLASS[item.techStatus] ?? 'warn', `技术:${item.technicalLabel}`)}
        ${pill(HUMAN_CLASS[item.humanStatus] ?? 'warn', item.humanStatus === 'approved' ? '人工通过' : item.humanStatus === 'rejected' ? '人工驳回' : '待审')}
        ${item.blockerCount ? pill('bad', `${item.blockerCount} 阻断`) : ''}
      </span>
    </button>`;
  }).join('');
  list.querySelectorAll('[data-job]').forEach(button => button.addEventListener('click', () => openJob(button.dataset.job)));
}

async function openJob(jobId) {
  clearInterval(state.poll);
  state.poll = null;
  $('#empty-state')?.remove();
  $('#desk').innerHTML = '<div class="rd-card"><p class="rd-muted">正在读取审片数据…</p></div>';
  try {
    const desk = await api(`/api/review/jobs/${encodeURIComponent(jobId)}`);
    state.desk = desk;
    state.selectedShot = state.selectedShot && desk.shots.some(shot => shot.id === state.selectedShot) ? state.selectedShot : (desk.shots[0]?.id ?? null);
    renderDesk();
    const url = new URL(location.href);
    url.searchParams.set('job', jobId);
    history.replaceState(null, '', url);
    if (['queued', 'running'].includes(desk.job.status)) {
      state.poll = setInterval(async () => {
        try {
          const fresh = await api(`/api/review/jobs/${encodeURIComponent(jobId)}`);
          if (fresh.job.status !== state.desk.job.status || fresh.artifact?.sha256 !== state.desk.artifact?.sha256) {
            state.desk = fresh;
            renderDesk();
          }
        } catch { /* 轮询失败不覆盖页面 */ }
      }, 6000);
    }
  } catch (error) {
    $('#desk').innerHTML = `<div class="rd-card"><p class="rd-notice">审片数据读取失败：${esc(error.message)}</p></div>`;
  }
}

function renderDesk() {
  const desk = state.desk;
  if (!desk) return;
  const title = desk.plan?.title ?? desk.refs.projectName ?? '未命名作品';
  const shots = desk.shots ?? [];
  const total = totalFrames() ?? 0;
  const marks = (desk.annotations ?? []).map(item => `<button class="rd-mark ${esc(item.severity)}" style="left:${pct(item.frame, total)}" data-seek="${item.timeSeconds}" title="${esc(`${fmtTime(item.timeSeconds)} ${item.text}`)}"></button>`).join('');
  $('#desk').innerHTML = `
    <div class="rd-desk-head">
      <div>
        <h1>${esc(title)}</h1>
        <div class="rd-meta">
          <span>${esc(desk.refs.projectName ?? '未归属项目')}</span>
          <span>${esc(desk.refs.versionLabel ?? '无版本')}</span>
          <span>批次 ${esc(desk.job.batch)}</span>
          <span>${esc(desk.job.status)}</span>
          <span>成片 SHA <code>${esc(desk.artifact?.sha256?.slice(0, 16) ?? '无')}</code></span>
        </div>
      </div>
      <div class="rd-head-pills">
        ${techPill(desk.technical)}
        ${artPill(desk.artistic)}
        ${humanPill(desk.human)}
        ${desk.release.eligible ? pill('ok', '可手动导出') : pill('warn', '未达发布门禁')}
      </div>
    </div>
    <div class="rd-grid">
      <div class="rd-col">
        <section class="rd-card">
          <h2>成片与时间轴 <span class="rd-small rd-muted">点镜头/批注可定位</span></h2>
          ${desk.artifact ? `
            <div class="rd-player">
              <video id="review-player" controls preload="metadata" src="${esc(desk.artifact.url)}"></video>
              <div class="rd-scrub">
                <output id="position-out">00:00.00 / 00:00.00</output>
                <input id="scrub" type="range" min="0" max="1000" value="0" aria-label="播放进度">
                <button class="rd-btn" type="button" data-act="annotate-at">在当前时间批注</button>
              </div>
              <div class="rd-timeline">
                <div class="rd-shots" id="timeline-shots">
                  ${shots.map((shot, index) => `<button class="rd-shot-seg" style="width:${pct(shot.durationFrames, total)}" data-shot="${esc(shot.id)}" data-target="${shot.reworkRole === 'target'}" title="${esc(`${shot.id} ${fmtTime(shot.timeStart)}-${fmtTime(shot.timeEnd)}`)}">${esc(shot.id)}</button>`).join('')}
                </div>
                <div class="rd-annotation-layer" id="mark-layer">${marks}</div>
              </div>
              <div class="rd-shot-strip">
                ${shots.map(shot => `<button class="rd-shot-chip" data-shot="${esc(shot.id)}" aria-pressed="${state.selectedShot === shot.id}">${esc(shot.id)} · ${(shot.durationFrames / 30).toFixed(2)}s ${shot.blockerCount ? `· ${shot.blockerCount} 阻断` : ''}</button>`).join('')}
              </div>
            </div>` : `<div class="rd-notice">没有真实成片文件。此任务不能进入正常审片流程。</div>`}
        </section>

        <section class="rd-card">
          <h2>技术评审 ${techPill(desk.technical)}</h2>
          ${(desk.technical.notes ?? []).map(note => `<div class="rd-notice ${desk.technical.status === 'pass' ? 'ok' : 'info'}">${esc(note)}</div>`).join('')}
          <dl class="rd-kv">
            <dt>权威</dt><dd>${esc(desk.technical.authority)}</dd>
            <dt>执行时间</dt><dd>${esc(desk.technical.executedAt ?? '未记录')}</dd>
            <dt>多模态艺术评审</dt><dd>${esc(desk.technical.semantic?.label ?? '未执行')}</dd>
          </dl>
          ${(desk.technical.checks ?? []).length ? `<h3 style="margin-top:12px">程序检查</h3><div class="rd-checks">${desk.technical.checks.map(check => `
            <div class="rd-check"><span>${esc(check.id)}</span>${pill(check.status === 'pass' ? 'ok' : check.status === 'fail' ? 'bad' : 'warn', check.status)}<small>${esc(check.detail)}</small></div>`).join('')}</div>` : ''}
          ${(desk.technical.issues ?? []).length ? `<h3 style="margin-top:12px">定位到镜头/时间的问题</h3><div class="rd-issues">${desk.technical.issues.slice(0, 12).map(issue => `
            <div class="rd-issue">
              <div class="rd-actions">${pill(SEVERITY_CLASS[issue.severity] ?? '', issue.severity)}<strong>${esc(issue.id ?? issue.basis ?? '问题')}</strong>${issue.timeStart != null ? `<button class="rd-btn" type="button" data-seek="${issue.timeStart}">定位 ${fmtTime(issue.timeStart)}</button>` : ''}</div>
              <span>${esc(issue.description)}</span>
              <small class="rd-muted">${esc(issue.shotId ?? '全片')} ${issue.suggestion ? `· 建议：${esc(issue.suggestion)}` : ''}</small>
            </div>`).join('')}</div>` : '<p class="rd-small rd-muted">没有可定位的技术问题记录。</p>'}
        </section>

        <section class="rd-card">
          <h2>艺术评审 ${artPill(desk.artistic)}</h2>
          <p class="rd-small">${esc(desk.artistic.summary ?? '未形成艺术评审结论。')}</p>
          <p class="rd-small rd-muted">权威：${esc(desk.artistic.authority)}。未执行多模态时只显示“已阻断”，不会显示为通过。</p>
        </section>
      </div>

      <div class="rd-col">
        <section class="rd-card">
          <h2>人工终审 ${humanPill(desk.human)}</h2>
          <dl class="rd-kv">
            <dt>权威</dt><dd>${esc(desk.human.authority)}${desk.human.bound ? ' · 已绑定' : ' · 未绑定'}</dd>
            <dt>Ops 任务</dt><dd>${esc(desk.human.taskId ?? '尚未建立 W5')}</dd>
            <dt>审核时 SHA</dt><dd><code>${esc(desk.human.artifact?.sha256?.slice(0, 20) ?? '无')}</code></dd>
            <dt>审核时间</dt><dd>${esc(desk.human.decidedAt ?? '—')}</dd>
          </dl>
          ${(desk.human.conflicts ?? []).map(item => `<div class="rd-notice">${esc(item.message ?? item.code)}</div>`).join('')}
          ${(desk.release.blockers ?? []).length ? `<div class="rd-notice info"><strong>发布门禁未通过：</strong>${desk.release.blockers.map(esc).join('；')}</div>` : `<div class="rd-notice ok">技术通过、人工经 Ops W5 批准、成片 SHA 一致，可手动导出。</div>`}
          <div class="rd-form">
            <label>审片意见（驳回必填）<textarea id="decision-notes" placeholder="写清可通过的理由，或需要返工的镜头/时间点">${esc(desk.human.notes ?? '')}</textarea></label>
            <label style="display:flex;gap:8px;align-items:center;font-weight:500"><input id="ack-blockers" type="checkbox" style="width:auto"> 已处理全部阻断批注（仅在确实处理过时勾选）</label>
            <div class="rd-actions">
              <button class="rd-btn primary" type="button" data-act="approve" ${desk.technical.status !== 'pass' ? 'disabled' : ''}>通过（写 Ops W5）</button>
              <button class="rd-btn danger" type="button" data-act="reject">驳回</button>
              <span class="rd-small rd-muted">通过 = 技术通过 + 人工认可；不会自动发布。</span>
            </div>
          </div>
          <div class="rd-export">
            ${desk.release.eligible
              ? `<button class="rd-btn primary" type="button" data-act="export">手动导出（校验 SHA）</button>`
              : `<button class="rd-btn" type="button" disabled>手动导出（未达门禁）</button>`}
            ${(desk.exports ?? []).length ? `<div style="margin-top:8px">最近导出：<a href="${esc(desk.exports.at(-1).download)}">${esc(desk.exports.at(-1).file?.split('/').at(-1))}</a><br><span class="rd-small rd-muted">SHA ${esc(desk.exports.at(-1).artifact?.sha256?.slice(0, 16))} · ${esc(desk.exports.at(-1).exportedAt)}</span></div>` : '<p class="rd-small rd-muted" style="margin:8px 0 0">还没有导出记录。导出文件会带 SHA 回执。</p>'}
          </div>
        </section>

        <section class="rd-card">
          <h2>时间点批注 <span class="rd-small rd-muted">${(desk.annotations ?? []).length} 条</span></h2>
          <form class="rd-form" id="annotation-form">
            <div class="rd-inline">
              <label>时间（秒）<input id="annotation-time" type="number" step="0.01" min="0" required></label>
              <label>镜头<select id="annotation-shot"><option value="">按时间自动归属</option>${(desk.shots ?? []).map(shot => `<option value="${esc(shot.id)}">${esc(shot.id)}</option>`).join('')}</select></label>
            </div>
            <div class="rd-inline">
              <label>类别<select id="annotation-category"><option value="story">叙事</option><option value="visual">画面</option><option value="audio">声音</option><option value="subtitle">字幕</option><option value="pace">节奏</option><option value="technical">技术</option><option value="other" selected>其他</option></select></label>
              <label>严重度<select id="annotation-severity"><option value="info">提示</option><option value="minor">轻微</option><option value="major" selected>重要</option><option value="blocker">阻断</option></select></label>
            </div>
            <label>批注内容<textarea id="annotation-text" maxlength="1000" required placeholder="例：00:03.20 这里人物没有看向信件"></textarea></label>
            <div class="rd-actions"><button class="rd-btn primary" type="submit">添加批注</button><span class="rd-small rd-muted">批注绑定当前成片 SHA 与批次。</span></div>
          </form>
          <div class="rd-annotations" style="margin-top:10px">
            ${(desk.annotations ?? []).length ? desk.annotations.slice().reverse().map(item => `
              <article class="rd-annotation" data-stale="${item.stale}">
                <header>
                  <span class="rd-actions">${pill(SEVERITY_CLASS[item.severity] ?? '', item.severity)}<button class="rd-btn" type="button" data-seek="${item.timeSeconds}">${fmtTime(item.timeSeconds)}</button>${item.shotId ? `<span class="rd-small">${esc(item.shotId)}</span>` : ''}</span>
                  <time>${esc(item.author ?? '')} ${esc(new Date(item.createdAt).toLocaleString('zh-CN', { hour12: false }))}</time>
                </header>
                <p>${esc(item.text)}</p>
                <div class="rd-actions">
                  ${item.stale ? pill('warn', '旧批次，不参与本次') : item.resolved ? pill('ok', '已解决') : `<button class="rd-btn" type="button" data-resolve="${esc(item.id)}">标记已解决</button>`}
                </div>
              </article>`).join('') : '<p class="rd-small rd-muted">还没有批注。播放到问题时间点后点“在当前时间批注”。</p>'}
          </div>
        </section>

        <section class="rd-card">
          <h2>镜头意见与返工 <span class="rd-small rd-muted">${(desk.shots ?? []).length} 个镜头</span></h2>
          <div class="rd-shot-strip" style="margin-bottom:10px">${(desk.shots ?? []).map(shot => `<button class="rd-shot-chip" data-shot="${esc(shot.id)}" aria-pressed="${state.selectedShot === shot.id}">${esc(shot.id)}${shot.reworkRole === 'target' ? ' · 返工目标' : ''}${shot.reworkRole === 'shifted' ? ' · 顺延' : ''}</button>`).join('')}</div>
          ${renderShotDetail(desk)}
          <form class="rd-form" id="rework-form">
            <label>返工镜头<select id="rework-shot">${(desk.shots ?? []).map(shot => `<option value="${esc(shot.id)}" ${state.selectedShot === shot.id ? 'selected' : ''}>${esc(shot.id)} · ${(shot.durationFrames / 30).toFixed(2)}s</option>`).join('')}</select></label>
            <div class="rd-inline">
              <label>新时长（帧，不填不改）<input id="rework-duration" type="number" min="1" step="1" placeholder="如 140"></label>
              <label>相机<select id="rework-camera"><option value="">不改相机</option><option value="fixed">固定机位</option><option value="close_up">特写（close_up）</option></select></label>
            </div>
            <div class="rd-inline">
              <label>相机 x<input id="rework-camera-x" type="number" step="1" placeholder="如 160"></label>
              <label>相机 y<input id="rework-camera-y" type="number" step="1" placeholder="如 90"></label>
              <label>特写 zoom<input id="rework-camera-zoom" type="number" step="0.1" min="0.1" max="8" placeholder="如 2"></label>
            </div>
            <div id="rework-move-fields" class="rd-form" style="border-top:1px dashed var(--rd-line);padding-top:8px">
              <label>改走位（可选）<select id="rework-move-event"><option value="">不改走位</option></select></label>
              <div class="rd-inline">
                <label>目标 x<input id="rework-move-x" type="number" step="1" placeholder="如 170"></label>
                <label>目标 y<input id="rework-move-y" type="number" step="1" placeholder="如 139"></label>
              </div>
            </div>
            <label>给导演/制作的说明<textarea id="rework-instruction" maxlength="1000" placeholder="例：第三镜头等待者看信多停 1 秒；只允许引擎真实支持的修改"></textarea></label>
            <div class="rd-actions"><button class="rd-btn primary" type="submit">生成返工子版本</button><span class="rd-small rd-muted">子版本不覆盖父版本；整片重渲，未受影响镜头内容哈希保持不变。</span></div>
          </form>
          ${desk.plan?.rework ? renderReworkPlan(desk) : renderPendingRework(desk)}
        </section>

        <section class="rd-card">
          <h2>父子版本 <button class="rd-btn" type="button" data-act="compare" ${desk.plan?.parentId ? '' : 'disabled'}>对比父版本</button></h2>
          <div class="rd-versions">
            ${desk.parentVersion ? `<div class="rd-version-row"><span>父版本 v${esc(desk.parentVersion.versionNo)}</span>${pill('info', desk.parentVersion.status)}</div>` : '<p class="rd-small rd-muted">当前是首个版本，没有父版本。</p>'}
            <div class="rd-version-row"><span><strong>当前 v${esc(desk.plan?.versionNo ?? '?')}</strong></span>${pill('ok', desk.plan?.status ?? '未知')}</div>
            ${(desk.childVersions ?? []).map(item => `<div class="rd-version-row"><span>子版本 v${esc(item.versionNo)}${item.targetShotId ? ` · ${esc(item.targetShotId)}` : ''}</span>${pill(item.status === 'approved' ? 'ok' : 'warn', item.status)}</div>`).join('')}
          </div>
        </section>
      </div>
    </div>`;
  bindDesk();
  updateScrub();
}

function renderShotDetail(desk) {
  const shot = (desk.shots ?? []).find(item => item.id === state.selectedShot) ?? desk.shots?.[0];
  if (!shot) return '<p class="rd-small rd-muted">方案没有镜头。</p>';
  const events = (shot.events ?? []).map(event => `<li><code>${esc(event.id)}</code> ${esc(event.type)} · ${fmtTime((event.start - shot.startFrame) / 30)} 起 ${(event.duration / 30).toFixed(2)}s${event.to ? ` → (${event.to.x},${event.to.y})` : ''}${event.target ? ` → ${esc(event.target)}` : ''}</li>`).join('');
  const camera = (shot.camera ?? []).map(cue => `${esc(cue.id)} ${esc(cue.action)} ${((cue.duration ?? 0) / 30).toFixed(2)}s`).join('；');
  return `<div class="rd-shot-detail">
    <dl class="rd-kv">
      <dt>镜头</dt><dd>${esc(shot.id)}（#${shot.index + 1}）</dd>
      <dt>帧区间</dt><dd>${esc(shot.startFrame)}–${esc(shot.endFrame)} · ${(shot.durationFrames / 30).toFixed(2)}s</dd>
      <dt>相机</dt><dd>${esc(camera || '无')}</dd>
      <dt>意图</dt><dd>${esc(shot.intent ?? '—')}</dd>
      <dt>内容哈希</dt><dd><code>${esc(shot.contentHash?.slice(0, 16))}</code></dd>
    </dl>
    <ul class="rd-small rd-muted" style="margin:6px 0 8px;padding-left:18px">${events || '<li>无事件</li>'}</ul>
  </div>`;
}

function renderReworkPlan(desk) {
  const rework = desk.plan.rework;
  const report = rework.report ?? null;
  const child = desk.plan;
  return `<div class="rd-export">
    <strong>当前是返工子版本</strong>
    <dl class="rd-kv" style="margin-top:6px">
      <dt>目标镜头</dt><dd>${esc(rework.targetShotId ?? '—')}</dd>
      <dt>父版本</dt><dd>${esc(rework.parentVersionNo ?? rework.parentPlanId ?? '—')}</dd>
      <dt>父成片 SHA</dt><dd><code>${esc(rework.parentFinal?.sha256?.slice(0, 16) ?? '—')}</code></dd>
      <dt>其他镜头</dt><dd>${rework.otherShotsUnchanged ? '内容哈希未变' : '有变化/未知'}</dd>
      <dt>帧差</dt><dd>${esc(report?.frameDelta ?? '—')} 帧</dd>
    </dl>
    <div class="rd-actions" style="margin-top:8px">
      ${child.status === 'draft' ? `<button class="rd-btn primary" type="button" data-act="approve-plan" data-plan="${esc(child.id)}">确认子方案</button>` : child.status === 'approved' ? `<button class="rd-btn primary" type="button" data-act="produce" data-plan="${esc(child.id)}" data-parent="${esc(rework.parentJobId ?? '')}">开始返工生产</button>` : pill('warn', `方案状态 ${child.status}`)}
    </div>
  </div>`;
}

function renderPendingRework(desk) {
  // 父版本审片台上，刚生成的返工子版本还没有自己的任务，desk.plan 仍是父方案；
  // 之前只认 desk.plan.rework，导致「确认子方案 / 开始返工生产」按钮永远不出现，返工闭环在 UI 上断掉。
  const child = (desk.childVersions ?? []).find(item => item.status === 'draft' || item.status === 'approved');
  if (!child) return '';
  const action = child.status === 'draft'
    ? `<button class="rd-btn primary" type="button" data-act="approve-plan" data-plan="${esc(child.id)}">确认子方案</button>`
    : `<button class="rd-btn primary" type="button" data-act="produce" data-plan="${esc(child.id)}" data-parent="${esc(desk.job?.id ?? '')}">开始返工生产</button>`;
  return `<div class="rd-export">
    <strong>已有待生产返工子版本 v${esc(child.versionNo)}${child.targetShotId ? ` · ${esc(child.targetShotId)}` : ''}</strong>
    <p class="rd-small rd-muted" style="margin:6px 0">子版本不覆盖父版本；整片重渲，未受影响镜头内容哈希保持不变。</p>
    <div class="rd-actions">${action}</div>
  </div>`;
}

function bindDesk() {  const player = video();
  if (player) {
    player.addEventListener('timeupdate', updateScrub);
    player.addEventListener('loadedmetadata', updateScrub);
  }
  const scrub = $('#scrub');
  if (scrub) scrub.addEventListener('input', () => { if (player) player.currentTime = (Number(scrub.value) / 1000) * (player.duration || 0); });
  const annotationTime = $('#annotation-time');
  if (annotationTime && !annotationTime.value) annotationTime.value = '0';
  const shotSelect = $('#annotation-shot');
  if (shotSelect) shotSelect.addEventListener('change', () => {
    const shot = (state.desk?.shots ?? []).find(item => item.id === shotSelect.value);
    if (shot) seek(shot.timeStart);
  });
  const reworkShot = $('#rework-shot');
  if (reworkShot) reworkShot.addEventListener('change', () => { state.selectedShot = reworkShot.value; populateMoveEvents(); });
  $('#rework-move-event')?.addEventListener('change', () => { /* 用户手填坐标 */ });
  $('#annotation-form')?.addEventListener('submit', submitAnnotation);
  $('#rework-form')?.addEventListener('submit', submitRework);
  document.querySelectorAll('[data-shot]').forEach(button => button.addEventListener('click', () => selectShot(button.dataset.shot)));
  document.querySelectorAll('[data-seek]').forEach(button => button.addEventListener('click', () => seek(Number(button.dataset.seek))));
  document.querySelectorAll('[data-resolve]').forEach(button => button.addEventListener('click', () => resolveAnnotation(button.dataset.resolve)));
  document.querySelectorAll('[data-act]').forEach(button => button.addEventListener('click', () => handleAction(button)));
  document.querySelectorAll('[data-mark]').forEach(button => button.addEventListener('click', () => seek(Number(button.dataset.mark))));
  document.querySelectorAll('[data-job]').forEach(button => button.addEventListener('click', () => openJob(button.dataset.job)));
  populateMoveEvents();
}

function populateMoveEvents() {
  const desk = state.desk;
  const shot = desk?.shots?.find(item => item.id === (state.selectedShot ?? $('#rework-shot')?.value));
  const select = $('#rework-move-event');
  if (!select) return;
  const moves = (shot?.events ?? []).filter(event => event.type === 'move');
  select.innerHTML = `<option value="">不改走位</option>${moves.map(event => `<option value="${esc(event.id)}">${esc(event.id)} → ${esc(event.to ? `${event.to.x},${event.to.y}` : '—')}</option>`).join('')}`;
}

function selectShot(shotId) {
  state.selectedShot = shotId;
  const field = $('#rework-shot');
  if (field) field.value = shotId;
  document.querySelectorAll('[data-shot]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.shot === shotId)));
  const shot = state.desk?.shots?.find(item => item.id === shotId);
  if (shot) seek(shot.timeStart);
  populateMoveEvents();
}

function seek(seconds) {
  const player = video();
  if (!player || !Number.isFinite(seconds)) return;
  player.currentTime = Math.max(0, Math.min(Number(seconds), player.duration || Number(seconds)));
  player.play?.().catch(() => {});
  updateScrub();
}

function updateScrub() {
  const player = video();
  if (!player) return;
  const length = player.duration || 0;
  const current = player.currentTime || 0;
  const total = totalFrames();
  const output = $('#position-out');
  if (output) output.textContent = `${fmtTime(current)} / ${fmtTime(length)}${total ? ` · 帧 ${Math.floor(current * 30)}/${total}` : ''}`;
  const scrub = $('#scrub');
  if (scrub && length) scrub.value = String(Math.round((current / length) * 1000));
  const activeShot = (state.desk?.shots ?? []).find(shot => current >= shot.timeStart && current < shot.timeEnd);
  document.querySelectorAll('.rd-shot-seg').forEach(segment => segment.dataset.active = String(segment.dataset.shot === activeShot?.id));
  const timeInput = $('#annotation-time');
  if (timeInput && document.activeElement !== timeInput && !timeInput.dataset.touched) timeInput.value = current.toFixed(2);
}

async function submitAnnotation(event) {
  event.preventDefault();
  if (!state.desk) return;
  const time = Number($('#annotation-time').value);
  const text = $('#annotation-text').value.trim();
  if (!text) return;
  try {
    const data = await api(`/api/review/jobs/${encodeURIComponent(state.desk.job.id)}/annotations`, {
      method: 'POST',
      body: { timeSeconds: time, text, category: $('#annotation-category').value, severity: $('#annotation-severity').value, shotId: $('#annotation-shot').value || undefined, author: 'human.reviewer' },
    });
    state.desk = data.desk;
    renderDesk();
    toast('批注已记录');
  } catch (error) { toast(`批注失败：${error.message}`, true); }
}

async function resolveAnnotation(annotationId) {
  try {
    const data = await api(`/api/review/jobs/${encodeURIComponent(state.desk.job.id)}/annotations/${encodeURIComponent(annotationId)}/resolve`, {
      method: 'POST', body: { resolved: true, author: 'human.reviewer' },
    });
    state.desk = data.desk;
    renderDesk();
    toast('批注已标记解决');
  } catch (error) { toast(`操作失败：${error.message}`, true); }
}

async function submitRework(event) {
  event.preventDefault();
  if (!state.desk) return;
  const shotId = $('#rework-shot').value;
  const shot = state.desk.shots.find(item => item.id === shotId);
  const changes = {};
  const durationValue = $('#rework-duration').value;
  if (durationValue !== '') {
    const value = Number(durationValue);
    if (value !== shot.durationFrames) changes.durationFrames = value;
  }
  const moveEvent = $('#rework-move-event').value;
  const moveX = $('#rework-move-x').value;
  const moveY = $('#rework-move-y').value;
  if (moveEvent && moveX !== '' && moveY !== '') changes.move = { eventId: moveEvent, to: { x: Number(moveX), y: Number(moveY) } };
  const camera = $('#rework-camera').value;
  if (camera) {
    const currentCue = (shot.camera ?? [])[0] ?? null;
    const position = {
      x: Number($('#rework-camera-x').value || currentCue?.position?.x || 160),
      y: Number($('#rework-camera-y').value || currentCue?.position?.y || 90),
    };
    changes.camera = { action: camera, position };
    if (camera === 'close_up') changes.camera.zoom = Number($('#rework-camera-zoom').value || currentCue?.zoom || 2);
  }
  if (!Object.keys(changes).length) { toast('请至少填写一个结构化修改（时长/走位/相机），或使用导演 revise', true); return; }
  try {
    const data = await api(`/api/review/jobs/${encodeURIComponent(state.desk.job.id)}/rework`, {
      method: 'POST', body: { shotId, changes, instruction: $('#rework-instruction').value.trim(), mode: 'manual', author: 'human.reviewer' },
    });
    state.desk = data.desk;
    state.selectedShot = shotId;
    renderDesk();
    toast(data.reused ? '已存在同一返工子版本，直接复用' : `已生成子版本 v${data.plan.versionNo}；确认后可开始返工生产`);
  } catch (error) { toast(`返工失败：${error.message}`, true); }
}

async function handleAction(button) {
  if (state.busy) return;
  const act = button.dataset.act;
  try {
    state.busy = true;
    button.disabled = true;
    if (act === 'annotate-at') {
      const player = video();
      const timeInput = $('#annotation-time');
      if (timeInput && player) { timeInput.value = player.currentTime.toFixed(2); timeInput.dataset.touched = '1'; }
      $('#annotation-text')?.focus();
      return;
    }
    if (act === 'approve' || act === 'reject') {
      const notes = $('#decision-notes').value.trim();
      if (act === 'reject' && !notes) throw new Error('驳回必须填写意见');
      if (act === 'approve' && !confirm('通过会写入 Ops W5，成为唯一人工结论。确认通过？')) return;
      const data = await api(`/api/review/jobs/${encodeURIComponent(state.desk.job.id)}/decision`, {
        method: 'POST', body: { decision: act === 'approve' ? 'approved' : 'rejected', notes, acknowledgeBlockers: $('#ack-blockers').checked, author: 'human.reviewer' },
      });
      state.desk = data.desk;
      renderDesk();
      toast(act === 'approve' ? 'Ops W5 已记录通过' : '已记录驳回');
      return;
    }
    if (act === 'export') {
      const data = await api(`/api/review/jobs/${encodeURIComponent(state.desk.job.id)}/export`, { method: 'POST', body: { author: 'human.reviewer' } });
      state.desk = data.desk;
      renderDesk();
      toast(`已导出：${data.export.file.split('/').at(-1)}`);
      return;
    }
    if (act === 'approve-plan') {
      await api(`/api/plans/${encodeURIComponent(button.dataset.plan)}`, { method: 'PUT', body: { status: 'approved', reviewNotes: '审片台确认返工子方案' } });
      await openJob(state.desk.job.id);
      toast('子方案已确认，可开始返工生产');
      return;
    }
    if (act === 'produce') {
      const data = await api(`/api/review/plans/${encodeURIComponent(button.dataset.plan)}/produce`, {
        method: 'POST', body: { parentJobId: button.dataset.parent, author: 'human.reviewer' },
      });
      const newJob = data.job?.refs?.jobId ?? data.desk?.job?.id;
      toast('返工生产任务已创建');
      if (newJob) await openJob(newJob);
      return;
    }
    if (act === 'compare') {
      const planId = state.desk.plan.id;
      const data = await api(`/api/review/versions/${encodeURIComponent(planId)}/compare`);
      openCompareModal(data);
      return;
    }
  } catch (error) {
    toast(error.message, true);
  } finally {
    state.busy = false;
    button.disabled = false;
  }
}

function openCompareModal(data) {
  const body = $('#modal-body');
  $('#modal-title').textContent = `v${data.parent.versionNo} → v${data.child.versionNo} 镜头对比`;
  body.innerHTML = `<div class="rd-diff">
    ${data.shots.map(shot => `<div class="rd-diff-row ${shot.role}">
      <strong>${esc(shot.id)}</strong>
      <span>${shot.parent ? `父 ${shot.parent.startFrame}–${shot.parent.endFrame}（${shot.parent.durationFrames}f）` : '父版本无此镜头'}</span>
      <span>子 ${shot.child.startFrame}–${shot.child.endFrame}（${shot.child.durationFrames}f）
        ${shot.startDelta ? ` · 位移 ${shot.startDelta > 0 ? '+' : ''}${shot.startDelta}f` : ''}
        ${shot.durationDelta ? ` · 时长 ${shot.durationDelta > 0 ? '+' : ''}${shot.durationDelta}f` : ''}
        · ${shot.role === 'target' ? '目标镜头' : shot.role === 'shifted' ? '仅顺延' : shot.role === 'unchanged' ? '未变' : '内容变化'}</span>
    </div>`).join('')}
  </div>
  <p class="rd-small rd-muted" style="margin-top:10px">父方案未被改写；Engine 只支持整片渲染，未受影响镜头只保证内容哈希一致，不产生单镜头文件。</p>`;
  $('#modal').hidden = false;
}

function init() {
  const params = new URLSearchParams(location.search);
  state.projectId = params.get('project') ?? '';
  if (params.get('embed') === '1') document.body.classList.add('rd-embed');
  $('#project-filter').value = state.projectId;
  $('#project-filter').addEventListener('change', async event => {
    state.projectId = event.target.value;
    try { await loadQueue(); } catch { /* noop */ }
  });
  $('#refresh-queue').addEventListener('click', () => loadQueue().then(() => toast('队列已刷新')).catch(error => toast(error.message, true)));
  $('#modal-close').addEventListener('click', () => { $('#modal').hidden = true; });
  $('#modal').addEventListener('click', event => { if (event.target.id === 'modal') $('#modal').hidden = true; });
  loadQueue().then(() => {
    const jobId = params.get('job');
    if (jobId) openJob(jobId);
  });
}
init();
