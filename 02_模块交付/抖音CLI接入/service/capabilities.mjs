export const CAPABILITIES = Object.freeze({
  generated_at: '2026-12-08',
  cli_version_verified: '1.0.12',
  evidence_basis: [
    'douyin-open-cli -h / auth -h / video -h / user -h / self -h',
    'help auth login|status|logout',
    'help video list|text|parse',
    'help user favorites',
    'help self update',
    '官方 Skill SKILL.md 与 references/*.md',
    'dry-run 实测：video list / video text / user favorites'
  ],
  items: [
    {
      id: 'cli_version', name: 'CLI 版本查询', supported: true, level: 'native',
      command: 'douyin-open-cli --version', params: [],
      response: '纯文本：douyin-open-cli version <semver>',
      auth: 'none', rate_limit: '本地 2 秒间隔，120 次/小时',
      errors: ['CLI_SPAWN_FAILED', 'REQUEST_TIMEOUT']
    },
    {
      id: 'update_check', name: '版本更新检查', supported: true, level: 'native',
      command: 'douyin-open-cli self update --check', params: ['--check'],
      response: 'data.current_version / latest_version / update_available / updated',
      auth: 'none', rate_limit: '本地 2 秒间隔，120 次/小时',
      errors: ['REQUEST_TIMEOUT', 'CLI_BUSINESS_ERROR']
    },
    {
      id: 'self_update', name: 'CLI 自升级', supported: false, level: 'windows-not-supported',
      command: 'Windows 重新运行 install.ps1 -Force -BinDir ... -SkillsDir ... -ConfigDir ...',
      params: ['-Force'], response: '安装器输出', auth: 'none',
      rate_limit: '手动操作', errors: ['校验失败不得绕过'],
      note: '官方明确 Windows 暂不支持 self update；保留同一套自定义目录参数。'
    },
    {
      id: 'auth_status', name: '授权状态检查', supported: true, level: 'native',
      command: 'douyin-open-cli auth status', params: ['--output json'],
      response: 'data.credential_status / logged_in / open_id / expires_at / token_expired / missing_scopes / reauthorization_required / required_scopes / requested_scopes / scope_verification',
      auth: 'none（只读本地票据元数据，不联网续期）', rate_limit: '本地 2 秒间隔，120 次/小时',
      errors: ['credentials_missing', 'token_missing', 'scope_insufficient', 'scope_metadata_missing', 'reauthorization_required'],
      note: '服务只返回脱敏 open_id，不返回 token、私钥或凭据路径。'
    },
    {
      id: 'auth_login', name: '扫码授权', supported: true, level: 'native',
      command: 'douyin-open-cli auth login --begin / --complete', params: ['--begin', '--complete', '--force', '--key-dir', '--output'],
      response: 'data.status=pending|success、qr_image_path、expires_at、retry_after_seconds、interval_seconds、verification_url',
      auth: '发起扫码', rate_limit: '二维码有效期由服务端返回；complete 必须串行且按 retry_after_seconds',
      errors: ['AUTH_DEVICE_UNAVAILABLE', 'REQUEST_TIMEOUT', 'pending 未完成'],
      note: '服务禁止 --force 与 --key-dir，避免未经用户意图的强制重登和自定义密钥。'
    },
    {
      id: 'auth_logout', name: '退出登录', supported: true, level: 'native',
      command: 'douyin-open-cli auth logout', params: ['--output json'],
      response: 'ok / data', auth: '当前登录态', rate_limit: '本地 2 秒间隔',
      errors: ['CLI_BUSINESS_ERROR'], note: '服务要求显式 confirm=true，防止误退出。'
    },
    {
      id: 'account_info', name: '账号资料（昵称/头像/粉丝数）', supported: false, level: 'partial',
      command: '无独立命令；auth status 仅返回本地 open_id 与授权元数据',
      params: [], response: 'data.open_id（服务脱敏）', auth: 'user_info 属于默认 scope，但当前 CLI 无资料查询命令',
      rate_limit: '不适用', errors: ['AUTH_REQUIRED'],
      note: '不得把授权元数据冒充账号资料查询。'
    },
    {
      id: 'content_search', name: '抖音内容关键词搜索', supported: false, level: 'absent',
      command: '无 search 命令；根帮助只有 auth / user / video / self / help',
      params: [], response: '不适用', auth: '不适用', rate_limit: '不适用', errors: ['UNSUPPORTED_CAPABILITY'],
      note: 'video text 的 URL 含 /search/ 只是 high_quality_text 接口，不是内容搜索。'
    },
    {
      id: 'own_video_list', name: '本人作品列表', supported: true, level: 'native',
      command: 'douyin-open-cli video list', params: ['--count 1-30', '--min-time ms', '--max-time ms', '--extra string', '--data JSON|@FILE|-'],
      response: '服务端原始 JSON（CLI 不暴露固定 schema）；字段以真实响应为准',
      auth: 'user.video.list.info', rate_limit: '时间范围 [MinTime, MaxTime)，毫秒；Count 1-30；服务端 Cursor 可作下次 MaxTime；服务本地 2 秒/120 次每小时',
      errors: ['AUTH_REQUIRED', 'AUTH_REFRESH_FAILED', 'REQUEST_TIMEOUT', 'REQUEST_CANCELED', 'CLI_BUSINESS_ERROR'],
      note: '--type image 尚未确认支持，服务不开放该参数。'
    },
    {
      id: 'video_text', name: '作品口播/高质量文本', supported: true, level: 'native',
      command: 'douyin-open-cli video text（video parse 为同接口别名）', params: ['--video-id 正整数', '--data {"item_id":"..."}'],
      response: 'data.high_quality_text；若搜索/列表结果已有该字段，不重复请求',
      auth: 'user.video.engagement.records', rate_limit: '本地 2 秒间隔，120 次/小时；同一 item_id 不自动重试',
      errors: ['item_id not available', 'err_no=28001007 只能查自己的视频', 'AUTH_REQUIRED', 'REQUEST_TIMEOUT'],
      note: '不是视频下载或离线解析；item_id 只能来自用户或真实查询结果。真实调用确认：只能查自己的作品，他人作品会返回 err_no=28001007；部分作品 high_quality_text 为空字符串。'
    },
    {
      id: 'video_detail', name: '按作品 ID 获取完整详情', supported: false, level: 'partial',
      command: '无独立 detail 命令；仅有 video text 返回 high_quality_text',
      params: ['--video-id'], response: 'data.high_quality_text', auth: 'user.video.engagement.records',
      rate_limit: '见 video_text', errors: ['item_id not available'],
      note: '作品标题、封面、时长等字段只能在本人作品列表/收藏列表响应中按真实字段提取。'
    },
    {
      id: 'favorites', name: '收藏作品列表', supported: true, level: 'native',
      command: 'douyin-open-cli user favorites', params: ['--count 1-30', '--min-time us', '--max-time us', '--extra string'],
      response: '服务端原始 JSON；收藏行为时间，微秒',
      auth: 'user.video.engagement.records', rate_limit: 'Count 1-30；[MinTime, MaxTime)；服务本地 2 秒/120 次每小时',
      errors: ['AUTH_REQUIRED', 'REQUEST_TIMEOUT', 'CLI_BUSINESS_ERROR'],
      note: '收藏不等于点赞；空列表不代表未登录。'
    },
    {
      id: 'engagement_metrics', name: '作品数据与互动数据', supported: true, level: 'embedded_in_list',
      command: '无独立 metrics 命令；video list / user favorites 响应的 ItemInfo.StatisticsInfo 实际提供',
      params: [], response: 'CommentCountI64 / DiggCountI64 / ShareCountI64 / CollectCount；PlayCount 未见则为 null',
      auth: '取决于上游命令 scope', rate_limit: '取决于上游命令', errors: ['FIELD_UNAVAILABLE'],
      note: '真实响应已验证四个统计字段；播放量未返回，不虚构。服务提供 GET /works/{item_id}/metrics 回收本人作品指标。大整数 ID 在 JSON 数字中会丢精度，优先从 ShareInfo.Url 提取。'
    },
    {
      id: 'comments', name: '评论读取', supported: false, level: 'absent',
      command: '无 comment 命令', params: [], response: '不适用', auth: '不适用', rate_limit: '不适用', errors: ['UNSUPPORTED_CAPABILITY'],
      note: '不调用任何非官方接口。'
    },
    {
      id: 'upload_publish', name: '视频上传与发布', supported: false, level: 'absent',
      command: '无 upload / publish 命令；--yes 在当前版本仅作为通用写操作开关，没有对应写命令',
      params: [], response: '不适用', auth: '不适用', rate_limit: '不适用', errors: ['UNSUPPORTED_CAPABILITY'],
      note: '发布接口返回 501 与预检清单；未经用户确认不得以任何方式实际投稿。'
    },
    {
      id: 'dry_run', name: '本地预览', supported: true, level: 'native',
      command: '在只读命令后追加 --dry-run', params: ['--dry-run'],
      response: 'data.method / url / query / body / headers / scope / submitted=false',
      auth: 'none（不发送请求）', rate_limit: '本地 2 秒间隔',
      errors: ['INVALID_PARAM'], note: 'dry-run 只证明本地参数合法，不证明服务端接受。'
    },
    {
      id: 'safe_debug', name: '脱敏调试输出', supported: false, level: 'disabled-by-policy',
      command: 'CLI 有 --debug，服务白名单未开放；--debug-unsafe 严禁使用',
      params: [], response: '不适用', auth: '不适用', rate_limit: '不适用', errors: ['UNSUPPORTED_CAPABILITY'],
      note: '--debug 请求体仍可能含用户数据，服务默认关闭。'
    }
  ],
  error_catalog: [
    { code: 'AUTH_REQUIRED', source: '官方 Skill', handling: '停止本轮业务调用，通知重新扫码；不做无意义重试。' },
    { code: 'AUTH_REFRESH_FAILED', source: '官方 Skill', handling: '按原因区分临时故障与配置问题；临时故障可稍后重试，凭据问题要求重新登录。' },
    { code: 'AUTH_DEVICE_UNAVAILABLE', source: '官方 Skill', handling: '设备身份采集失败；不绕过，等待恢复或用 --begin --force 由用户显式重新授权。' },
    { code: 'REQUEST_TIMEOUT / REQUEST_CANCELED', source: '官方 Skill', handling: '读取 error.details；读操作可有限重试，写操作先核对平台记录。' },
    { code: 'WRITE_OUTCOME_UNKNOWN', source: '官方 Skill', handling: '不自动重发写入，先查询平台记录。' },
    { code: 'API_ERROR / err_no=28001007', source: '真实调用验证', handling: 'video text 只能查自己的作品；他人作品不重试，把错误与 LogID 返回调用方。' },
    { code: 'LOCAL_RATE_LIMIT', source: 'douyin-service', handling: '返回 retry_after_seconds，调用方退避，不并发绕开。' },
    { code: 'CLI_EXIT_* / INVALID_CLI_JSON', source: 'douyin-service', handling: '保留日志与 LogID，不把升级提示当业务失败；非零退出但 stdout 有 JSON 时按结构化 API_ERROR 处理。' }
  ]
});

export const CAPABILITY_IDS = Object.freeze(CAPABILITIES.items.map(item => item.id));
