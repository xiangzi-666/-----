import { createHash, randomUUID } from 'node:crypto';

function pick(source, paths) {
  for (const path of paths) {
    const parts = path.split('.');
    let current = source;
    for (const part of parts) {
      if (current == null || typeof current !== 'object') { current = undefined; break; }
      current = current[part];
    }
    if (current !== undefined && current !== null && current !== '') return current;
  }
  return null;
}

function asNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
  return null;
}

function normalizeTime(value) {
  const num = asNumber(value);
  if (num === null) return typeof value === 'string' && value.includes('T') ? value : null;
  if (num > 1e17 || num < 1e9) return null;
  const ms = num > 1e14 ? Math.floor(num / 1000) : (num > 1e11 ? num : num * 1000);
  const date = new Date(ms);
  return Number.isNaN(date.valueOf()) ? null : date.toISOString();
}

function metric(source, paths) {
  for (const path of paths) {
    const value = pick(source, [path]);
    const num = asNumber(value);
    if (num !== null) return num;
  }
  return null;
}

function safeUrl(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return /^https?:\/\//i.test(text) ? text : null;
}

export function extractItems(payload) {
  const data = payload?.data ?? {};
  const candidates = [
    data.list, data.items, data.aweme_list, data.video_list, data.results,
    data.records, data.data?.list, data.data?.items, data.data?.AwemeList,
    data.data?.Items, data.data?.aweme_list, data.data?.item_list, data
  ];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate.filter(item => item && typeof item === 'object');
    if (candidate && typeof candidate === 'object' && Array.isArray(candidate.list)) return candidate.list;
  }
  return [];
}

export function normalizeItem(raw, context = {}) {
  const info = raw.ItemInfo && typeof raw.ItemInfo === 'object' ? raw.ItemInfo : {};
  const base = info.BaseInfo && typeof info.BaseInfo === 'object' ? info.BaseInfo : raw;
  const stats = info.StatisticsInfo && typeof info.StatisticsInfo === 'object' ? info.StatisticsInfo : {};
  const url = safeUrl(pick(raw, ['ItemInfo.ShareInfo.Url', 'share_url', 'item_url', 'url', 'play_addr.url', 'play_addr', 'aweme_url']));
  const exactFromUrl = url ? (url.match(/\/share\/[^/]+\/(\d+)\//)?.[1] ?? null) : null;
  const idFromField = pick(raw, ['ItemInfo.BaseInfo.Id', 'item_id', 'aweme_id', 'video_id', 'id', 'itemId']);
  const itemId = exactFromUrl ?? idFromField;
  const title = pick(raw, ['ItemInfo.BaseInfo.ItemTitle', 'title', 'ItemInfo.BaseInfo.Desc', 'desc', 'description', 'text', 'content']);
  const description = pick(raw, ['ItemInfo.BaseInfo.Desc', 'ItemInfo.BaseInfo.Caption', 'desc', 'description', 'title', 'text', 'content']);
  const transcript = pick(raw, ['high_quality_text', 'transcript', 'voice_text']);
  const created = pick(raw, ['ItemInfo.BaseInfo.CreateTime', 'create_time', 'publish_time', 'publishTime', 'createTime', 'create_time_ms', 'create_time_us']);
  const metrics = {
    play_count: metric(raw, ['ItemInfo.StatisticsInfo.PlayCount', 'play_count', 'play_count_str', 'statistics.play_count', 'stats.play_count', 'view_count']),
    digg_count: metric(stats, ['DiggCountI64', 'digg_count', 'like_count']) ?? metric(raw, ['digg_count', 'like_count', 'statistics.digg_count', 'stats.digg_count']),
    comment_count: metric(stats, ['CommentCountI64', 'comment_count']) ?? metric(raw, ['comment_count', 'statistics.comment_count', 'stats.comment_count']),
    share_count: metric(stats, ['ShareCountI64', 'share_count']) ?? metric(raw, ['share_count', 'statistics.share_count', 'stats.share_count']),
    collect_count: metric(stats, ['CollectCount', 'collect_count']) ?? metric(raw, ['collect_count', 'statistics.collect_count'])
  };
  const hasMetrics = Object.values(metrics).some(value => value !== null);
  const numericId = idFromField === null ? null : String(idFromField);
  return {
    item_id: itemId === null ? null : String(itemId),
    item_id_numeric_field: numericId,
    title: title === null ? null : String(title).slice(0, 500),
    description: description === null ? null : String(description).slice(0, 4000),
    source_url: url,
    publish_time: normalizeTime(created),
    publish_time_raw: created === null ? null : String(created).slice(0, 40),
    transcript: transcript === null || transcript === '' ? null : String(transcript).slice(0, 20000),
    metrics: hasMetrics ? metrics : null,
    data_availability: {
      transcript: transcript === null || transcript === '' ? 'not_provided' : 'cli_response',
      metrics: hasMetrics ? 'cli_response' : 'not_provided_by_cli_1.0.12',
      source_url: url ? 'cli_response' : 'not_provided'
    },
    provenance: {
      source: 'douyin-open-cli',
      command: context.command ?? null,
      queried_at: context.queried_at ?? new Date().toISOString(),
      scope: context.scope ?? null,
      item_id_source: exactFromUrl ? 'share_url_exact' : (numericId ? 'numeric_field_may_lose_precision' : 'none')
    },
    usage_notice: '仅作为原创选题参考；不得复制原作者文案、音频、画面或视频素材。'
  };
}

export function dedupeItems(items) {
  const seen = new Set();
  const result = [];
  let removed = 0;
  for (const item of items) {
    const key = item.item_id || createHash('sha256').update(`${item.title ?? ''}|${item.publish_time_raw ?? ''}`).digest('hex').slice(0, 24);
    if (seen.has(key)) { removed += 1; continue; }
    seen.add(key);
    result.push(item);
  }
  return { items: result, removed_count: removed };
}

export function buildMaterialPack({ keyword, source, timeRange, limit, normalizedItems, dedupe, warnings = [] }) {
  const pack = {
    schema_version: 'douyin-material-pack/v1',
    pack_id: randomUUID(),
    generated_at: new Date().toISOString(),
    query: {
      keyword: String(keyword ?? '').slice(0, 200),
      source,
      time_range: timeRange,
      count_limit: limit,
      queried_at: new Date().toISOString()
    },
    items: normalizedItems,
    dedupe: { key: 'item_id or sha256(title|publish_time_raw)', removed_count: dedupe },
    summary: {
      item_count: normalizedItems.length,
      with_transcript: normalizedItems.filter(item => item.transcript).length,
      with_metrics: normalizedItems.filter(item => item.metrics).length,
      with_source_url: normalizedItems.filter(item => item.source_url).length
    },
    limitations: [
      '当前 CLI 1.0.12 没有内容关键词搜索命令；素材来自本人作品、收藏作品或调用方传入的真实参考条目。',
      '当前 CLI 不提供评论或完整作品详情命令；缺失字段保留 null，不推测。',
      '作品列表实际返回 StatisticsInfo（点赞/评论/分享/收藏）；播放量未返回时为 null。',
      'CLI 把大于 2^53 的作品 ID 作为 JSON 数字输出会丢精度；精确 ID 优先从 ShareInfo.Url 提取。',
      'video text 仅允许查询自己的作品；他人作品调用会返回 err_no=28001007「只能查自己的视频」。'
    ],
    creation_rules: {
      original_only: true,
      allowed_use: 'reference_only',
      no_copy_of_title_desc_transcript_video: true,
      ai_generated_content_label_required_if_published: true,
      warnings
    }
  };
  return pack;
}
