# asset-service — 像素资产执行容器

n8n + Godot 自动化像素动画生产系统里的**资产执行层**：把「画像素、切帧、打包、校验」变成可被 HTTP 调用的确定性服务。

它**不含任何生成模型**。构图、造型、配色的决策留在 n8n + AI 侧；本服务只负责把决定好的东西落成规范的 PNG / GIF / sheet + JSON，并如实报告用的是哪条能力路径。

---

## 1. 能力边界（先说清楚什么能做、什么不能）

三种真实来源，响应里的 `art_origin` 字段会明确标注：

| `source` | `art_origin` | 含义 | 依赖 |
|---|---|---|---|
| `template` | `self_implemented_template` | 本服务自研的参数化模板（角色/场景/道具），用上游引擎逐像素绘制 | 无 |
| `build_script` | `upstream_build_script` | 执行一段 `build.py`，脚本即作品源码 —— 这是上游项目**真实的工作方式** | 需要外部（AI/n8n）写脚本 |
| `source_image` | `upstream_pixelpipe_pipeline` | 对已有图片做确定性清理：恢复真实网格、去棋盘底、硬化 alpha、去噪、锁调色板 | 需要已有图片 |

上游项目是 **Agent Skill**，不是一个带生成 API 的库：`scripts/pixelstudio.py` 是 Pillow 绘图引擎，`scripts/pixelpipe.py` 是清理管线，`scripts/study.py` 是分析器，`scripts/lpc.py` 是 LPC 布局适配器。本项目把其中**可确定执行**的部分封装成服务，属于 AI 推理的部分（"画什么"）单独留在上游。

---

## 2. 快速开始

```powershell
# 构建并启动（Windows PowerShell，目录：asset-service/）
docker compose build
docker compose up -d

# 独立交换目录（容器只写这里，绝不挂 Godot 工程）
# E:\AnimationLab\exchange   ← .env 的 EXCHANGE_DIR；不存在会自动建

# 健康检查
curl.exe http://127.0.0.1:8101/health
curl.exe http://127.0.0.1:8101/delivery/status

# OpenAPI / 交互文档
# http://127.0.0.1:8101/docs
# http://127.0.0.1:8101/openapi.json   （仓库内 docs/openapi.json 是快照，可直接导入 n8n）
```

生成第一个资产（同步等待 60s 返回结果）：

```powershell
curl.exe -X POST "http://127.0.0.1:8101/assets/character?wait=60" `
  -H "Content-Type: application/json" `
  -d '{\"name\":\"hero_knight\",\"source\":\"template\",\"params\":{\"frames\":4},\"scale\":8}'
```

产物落盘到 `assets/characters/hero_knight/`，元数据在 `assets/metadata/character/hero_knight.json`。

---

## 3. 目录结构

```
asset-service/
├── Dockerfile                 # python:3.12-slim（digest 锁定），非 root，健康检查内置
├── docker-compose.yml         # 端口 8101、bind mount、n8n-net、只读根文件系统、资源上限
├── requirements.txt           # 直接依赖（精确版本）
├── requirements.lock.txt      # pip freeze 全量锁定（容器内实测）
├── VENDOR_VERSION.txt         # 上游仓库 commit / 日期 / 许可证
├── .dockerignore / .env.example
├── app/
│   ├── main.py                # FastAPI 路由、错误映射、/capabilities
│   ├── config.py              # 全部来自环境变量
│   ├── paths.py               # 路径穿越防护（唯一出入口）
│   ├── schemas.py             # 请求/响应模型（决定 /docs 的可读性）
│   ├── jobs.py                # 异步任务注册表（JSON 持久化，重启不误报成功）
│   ├── runner.py              # build.py 子进程执行器（rlimit + 进程组超时）
│   ├── engine.py              # 上游引擎适配 + 输出收集 + 版本归档发布
│   ├── ops.py                 # 各资产操作实现 + 校验规则
│   ├── exporting.py           # 导出格式编排（1x 母版永远输出）
│   ├── registry.py            # 资产注册表：ID/类别/审批/版本/内容哈希/重复索引
│   ├── delivery.py            # bundle 导出、manifest、校验、交换目录状态
│   └── templates/             # character / scene / prop 三个自研模板
├── vendor/pixel-art-studio/   # 上游源码（MIT，未改动）
├── tools/godot_delivery/      # Windows 侧导入器（工程唯一写入者）
├── tools/seed_showcase.py     # 六类展示资产幂等播种
├── tests/acceptance.py        # 服务验收（HTTP + docker，无 mock）
├── tests/delivery_e2e.py      # 交付链路端到端（18 项）
├── tests/report.json          # 最近一次验收结果
├── tests/delivery_report.json # 最近一次交付 e2e 结果
├── docs/DELIVERY.md           # 交付协议、部署、排障、安全边界
├── assets/                    # ← Windows 与容器共享（bind mount）
│   ├── characters/ scenes/ props/ animations/ spritesheets/ transforms/
│   ├── metadata/              # 每个资产一份 JSON 元数据
│   ├── .registry/assets.json  # 服务端资产注册表（Windows 可审计）
│   └── .versions/             # 覆盖更新时的旧版本归档
├── temp/                      # 临时区：uploads / staging / jobs / inputs
└── docs/openapi.json          # OpenAPI 快照

E:\AnimationLab\exchange\      # ← 独立交换目录（只交换成品，不挂工程）
├── outbox/<bundle_id>/        # 已原子提交的交付包（manifest.json + files/）
├── inbox/<bundle_id>.receipt.json  # 导入器回执
└── .staging/                  # 导出中的半成品，失败自动清理
```

---

## 4. 实际安装的软件与版本

| 组件 | 版本 | 说明 |
|---|---|---|
| Python | 3.12.16 | `python:3.12-slim`，digest `sha256:5b5fe805…` |
| FastAPI | 0.165.2 | 精确锁定 |
| Uvicorn | 0.55.0 | 无 `[standard]` 附加包，减小镜像 |
| Pillow | 13.0.0 | 唯一图形依赖 |
| pixel-art-studio | 1.0.0（commit `f8c2466`） | MIT，未改动源码 |
| pydantic / starlette | 2.14.4 / 1.10.0 | 随 FastAPI 锁定 |
| 镜像体积 | 237 MB | |

---

## 5. API 清单

| 方法 | 路径 | 模式 | 说明 |
|---|---|---|---|
| GET | `/health` | 同步 | 健康 + 引擎状态 + 目录可写 + 任务计数 |
| GET | `/capabilities` | 同步 | 真实能力、版本、调色板、模板参数、限制、**未实现项** |
| GET | `/jobs` | 同步 | 最近任务（`limit` / `status` 过滤） |
| GET | `/jobs/{job_id}` | 同步 | 任务状态、错误、日志、结果 |
| POST | `/assets/upload` | 同步 | multipart 上传 PNG/GIF → `temp/uploads/` |
| POST | `/assets/character` | 异步 | 角色资产（template / build_script / source_image） |
| POST | `/assets/scene` | 异步 | 场景资产 |
| POST | `/assets/prop` | 异步 | 道具资产 |
| POST | `/assets/spritesheet` | 异步 | 切帧 + 重排 + Aseprite 兼容 JSON |
| POST | `/assets/animation` | 异步 | 逐帧时长 / tag / GIF + sheet + JSON |
| POST | `/assets/transform` | 异步 | 整数缩放 / 裁切 / 调色板锁定 |
| POST | `/assets/validate` | 同步 | 格式、尺寸、透明、色数、孤立像素、JSON 一致性 |
| GET | `/assets/index` | 同步 | 资产注册表（可按 `category` 过滤，带版本与内容哈希） |
| POST | `/assets/register` | 同步 | 把已生成目录登记为 `<category>/<name>` 资产（v0） |
| POST | `/assets/approve` | 同步 | 审核当前内容；内容一变旧审批自动失效 |
| POST | `/delivery/export` | 同步 | 审核门禁 → 生成 bundle 到 `/exchange/outbox` |
| GET | `/delivery/bundles` | 同步 | 交付包列表（最近优先） |
| GET | `/delivery/bundles/{bundle_id}` | 同步 | 单个 bundle（`verify=1` 附逐文件校验） |
| POST | `/delivery/verify` | 同步 | 复算 manifest、逐文件 size/sha256、content_hash |
| GET | `/delivery/status` | 同步 | 交换目录挂载/可写、bundle 数、最近交付 |

异步接口默认返回 `202 + job_id`；加 `?wait=30` 会阻塞到完成或超时后返回完整任务对象（n8n 里二选一都行）。

### 通用异步响应

```json
{
  "job_id": "4b51f1314f07",
  "status": "queued",
  "poll_url": "/jobs/4b51f1314f07",
  "created_at": "2026-12-07T17:19:17+08:00",
  "hint": "长任务用 GET /jobs/{job_id} 轮询，status=succeeded 时读 result"
}
```

### 完成任务（GET /jobs/{id}）

```json
{
  "job_id": "4b51f1314f07",
  "kind": "character",
  "status": "succeeded",
  "duration_ms": 409,
  "result": {
    "asset": {"name": "hero_knight", "kind": "character",
              "dir": "characters/hero_knight", "primary": "characters/hero_knight/hero_knight.png"},
    "art_origin": "self_implemented_template",
    "canvas": [32, 32], "frames": 4, "durations_ms": [150, 150, 150, 150],
    "outputs": [{"path": "characters/hero_knight/hero_knight.png", "width": 32, "height": 32,
                 "has_transparency": true, "sha256": "…", "size_bytes": 648}],
    "metadata": {"path": "metadata/character/hero_knight.json"},
    "validation": [{"id": "binary_alpha", "level": "warning", "passed": true, "detail": "alpha 为二值"}],
    "promoted": {"target": "characters/hero_knight", "previous_version": null, "file_count": 5}
  },
  "error": null
}
```

---

## 6. 请求示例

### 6.1 角色（模板）

```json
{
  "name": "hero_knight",
  "source": "template",
  "params": {"frames": 4, "idle_ms": 150, "hair": "#b13e53", "cloth": "#3b5dc9",
             "metal": "#94b0c2", "accent": "#ffec27", "bob": [0, -1, 0, 1]},
  "scale": 8,
  "formats": ["png", "png_scaled", "sheet", "gif"],
  "sheet_layout": "grid",
  "sheet_padding": 1
}
```

产物：`hero_knight.png`（32x32 母版）、`@8x.png`、`_sheet.png` + `_sheet.json`、`.gif`；若传 `formats` 里加 `preview` / `silhouette` / `swatch` / `project` 会额外输出评审图和 `.pxproj.json`。

### 6.2 角色（执行 AI 写好的像素脚本）

```json
{
  "name": "loot_gem",
  "source": "build_script",
  "build_script": "from pixelstudio import Sprite, ramp\ns = Sprite(16,16, palette=PALETTES['sweetie16'])\ns.polygon([(7,1),(11,5),(7,13),(3,5)], '#41a6f6')\ns.outline('#1a1c2c', where='outside')\ns.save_png('loot_gem.png')\n",
  "output_dir": "props/loot_gem",
  "formats": ["png", "png_scaled"]
}
```

脚本运行环境已注入 `PYTHONPATH=/opt/pixel-art-studio/scripts`，可直接 `import pixelstudio` / `import lpc`。**脚本会被原样保留在输出目录**（`build.py`），符合"脚本即作品源码"的上游约定。可用 `build_script_path` 指向 `assets/` 或 `temp/` 下的 `.py` 文件。

### 6.3 从已有/AI 图片清理

```json
{
  "name": "clean_knight",
  "source": "source_image",
  "source_image": "uploads/92f35af7_up_knight.png",
  "clean": {"strip_checker": true, "scale": "auto", "max_colors": 16,
            "harden_alpha": true, "despeckle": 2, "dedupe": 10, "dehalo": false},
  "palette": "sweetie16",
  "scale": 8
}
```

实测：8 倍放大 + 棋盘底 + 色噪的 256x256 脏图 → 恢复 32x32 母版、9 色、透明干净，并额外输出 `_before_after.png`。

> 说明：上游 `from_png` 会**先**去棋盘底**再**估倍率，透明区域会把 run-length 拉长导致倍率猜大。服务层改成先在原图探测倍率、再强制块采样（响应里 `probe_scale` / `detected_scale` 两个字段都能看到）。

### 6.4 精灵图

```json
{"name": "knight_strip", "input": "inputs/knight_strip.png",
 "frame_width": 32, "frame_height": 32, "layout": "horizontal",
 "padding": 1, "scale": 1, "duration_ms": 120}
```

### 6.5 动画

```json
{"name": "knight_walk", "input": "inputs/knight_strip.png",
 "frame_width": 32, "frame_height": 32,
 "durations_ms": [120, 120, 160, 120], "tag": "walk", "gif_scale": 6, "loop": 0}
```

`fps` 与 `durations_ms` 二选一；输出 `knight_walk.gif`、`_sheet.png`、`_sheet.json`、`_preview.png`、`_frame1.png`。

### 6.6 缩放 / 裁切 / 锁色

```json
{"name": "crop_knight", "input": "characters/hero_knight/hero_knight.png",
 "crop": [4, 4, 24, 24], "scale": 2, "palette": "pico8"}
```

只输出 PNG（像素画不接受有损格式），`crop` 越界直接 400/任务失败，不静默裁掉。

### 6.7 校验

```json
{"path": "characters/hero_knight/hero_knight_sheet.png",
 "sheet_json": "characters/hero_knight/hero_knight_sheet.json",
 "expect": {"format": "PNG", "frame_width": 32, "frame_height": 32, "transparent": true}}
```

返回逐项 `checks`（`level` = error/warning/info）与 `verdict`。校验项：文件存在、可解析、格式、尺寸、alpha 通道、alpha 是否二值、色数、是否误把 @Nx 当母版、每像素字节数、孤立像素、JSON 尺寸/坐标/帧尺寸一致性。带 `sheet_json` 时以 JSON 帧矩形为准，不要求整除（padding 合法）。

### 6.8 上传

```powershell
curl.exe -X POST http://127.0.0.1:8101/assets/upload -F "file=@knight_raw.png"
# -> {"path": "uploads/92f35af7_knight_raw.png", "size_bytes": 12345}
```

该 `path` 可直接作为 `source_image` / `input`（相对 `temp/` 解析）。

---

## 7. 错误码

| `code` | HTTP | 含义 |
|---|---|---|
| `UNSAFE_PATH` | 400 | 路径穿越、绝对路径、盘符、控制字符 |
| `INVALID_PARAM` / `UNKNOWN_TEMPLATE` / `UNKNOWN_PALETTE` | 400（或任务 failed） | 参数不合法 |
| `CONFLICT` | 任务 failed | 目标已有资产且未传 `overwrite` |
| `SCRIPT_FAILED` / `SCRIPT_NO_PNG` | 任务 failed | 脚本报错 / 没输出 PNG（附 stderr） |
| `JOB_TIMEOUT` | 任务 failed | 超过 `JOB_TIMEOUT_S`，进程组被 kill |
| `CAPABILITY_DISABLED` | 403 | 对应 `ALLOW_*` 开关关闭 |
| `FILE_TOO_LARGE` / `SCRIPT_TOO_LARGE` | 400 | 超过上限 |
| `INVALID_CROP` | 任务 failed | 裁切框越界 |
| `INTERRUPTED_BY_RESTART` | 任务 failed | 容器重启时任务未完成（绝不谎报成功） |
| `NOT_FOUND` | 404 | 任务/文件不存在 |

---

## 8. 资产交付协议与 Godot 对接（已实测）

**职责分离**：容器只写独立交换目录 `/exchange`（宿主 `E:\AnimationLab\exchange`），**不挂载 Godot 工程**；Windows 侧导入器是工程目录的唯一写入者。这样容器被攻破也改不到工程文件，且原子重命名始终发生在同一文件系统内。

### 8.1 ID、类别与版本

- 资产 ID：`<category>/<name>`，例如 `character/hero_knight`。`name` 只允许小写 `[a-z0-9][a-z0-9_-]{0,63}`（Windows 大小写不敏感，从源头禁止两个资产只差大小写）。
- 类别固定六种：`character | action | expression | prop | scene | effect`，服务端目录分别为 `characters | animations | expressions | props | scenes | effects`。
- **版本是交付版本，不是生成次数**：同一内容哈希重复导出只复用 bundle，版本不变；内容变化才 `+1`。旧版本目录永不移除；重新导出旧版本字节不会把 `current` 回退。
- 审核门禁：`approved.hash` 必须等于当前内容树哈希，否则 `409 NOT_APPROVED`。默认 `DELIVERY_REQUIRE_APPROVAL=1`，内容一变旧审批自动失效。

### 8.2 交换目录与 bundle

```
E:\AnimationLab\exchange\
├── outbox\<bundle_id>\manifest.json
├── outbox\<bundle_id>\files\<category>\<name>\<原文件名>
├── inbox\<bundle_id>.receipt.json     # 导入器回执
└── .staging\<bundle_id>-<rand>\       # 写入中，失败只留这里
```

`bundle_id = sha256(asset_id@version + content_hash)[:12]`。manifest 记录逐文件 `size_bytes/sha256/role/PNG 宽高`、整体 `content_hash`（按资产相对路径计算，与注册表 `tree_hash` 同口径）、`integrity.manifest_sha256` 自校验、`godot` 路径提示和重复检测结果。

**原子性**：先在 `.staging` 写全部文件与 manifest，再 `os.replace` 整个目录进 `outbox`。崩溃最多留下 staging，不会出现半包；`outbox` 中同名 bundle 若校验不过则拒绝覆盖。

### 8.3 从生成到进工程

```powershell
# 1) 生成（原有能力）
curl.exe -X POST "http://127.0.0.1:8101/assets/character?wait=60" -H "Content-Type: application/json" `
  -d '{\"name\":\"hero_knight\",\"source\":\"template\",\"params\":{\"frames\":4},\"scale\":8}'
# 2) 登记为交付资产
curl.exe -X POST http://127.0.0.1:8101/assets/register -H "Content-Type: application/json" `
  -d '{\"asset_id\":\"character/hero_knight\",\"display_name\":\"英雄骑士\",\"tags\":[\"player\"]}'
# 3) 审核（reviewer 必填）
curl.exe -X POST http://127.0.0.1:8101/assets/approve -H "Content-Type: application/json" `
  -d '{\"asset_id\":\"character/hero_knight\",\"reviewer\":\"art-lead\"}'
# 4) 导出 bundle
curl.exe -X POST http://127.0.0.1:8101/delivery/export -H "Content-Type: application/json" `
  -d '{\"asset_id\":\"character/hero_knight\",\"target_project\":\"godot-asset-lab\"}'
```

```powershell
# 5) Windows 导入器：校验 → 安装 →（可选）让 Godot 重新导入
cd C:\Users\10839\Doubao\chats\2026-12-07\new-chat-2\asset-service
python tools\godot_delivery\godot_delivery.py import `
  --project E:\AnimationLab\projects\godot-asset-lab `
  --exchange E:\AnimationLab\exchange `
  --godot "E:\AnimationLab\tools\Godot\Godot_v4.7.2-stable_win64.exe"

python tools\godot_delivery\godot_delivery.py verify `
  --project E:\AnimationLab\projects\godot-asset-lab --exchange E:\AnimationLab\exchange
```

导入器会独立复算 manifest 与每个文件哈希，拒绝绝对路径、`..`、符号链接、Windows 保留名和清单外文件；安装到 `assets/delivered/<category>/<name>/v<N>/`，旧版本归档 `.versions/`，写 `registry.json`、`catalog.json`、`inbox/` 回执；`journal.json` 用于崩溃恢复。重复导入是幂等的（`already_installed`，不改 `installed_at`）；同版本不同内容默认 `VERSION_CONFLICT`，低版本默认 `DOWNGRADE_BLOCKED`。

### 8.4 Godot 4.7.2 加载

工程已加 autoload：`AssetDelivery="*res://delivery/asset_library.gd"`。运行时直接读 `catalog.json` 与 Aseprite JSON 构建 `SpriteFrames`，不生成 `.tres`，避免资源格式变动：

```gdscript
var tex := AssetDelivery.get_texture("character/hero_knight")          # 当前版本
var old := AssetDelivery.get_texture("character/hero_knight", 1)       # 钉住 v1
var frames := AssetDelivery.get_sprite_frames("action/knight_walk")    # 读 sheet JSON
var sprite := AssetDelivery.make_animated_sprite("action/knight_walk") # 最近邻过滤
```

工程设置 `Rendering > Textures > Canvas Textures > Default Texture Filter = Nearest`，缩放只用整数倍。Godot 生成的 `.import` 是侧车文件，导入器校验时忽略，不会被误判为内容变化。

完整字段、状态机、安全边界和排障见 **`docs/DELIVERY.md`**。

---

## 9. n8n 接入

| 场景 | 地址 |
|---|---|
| n8n 容器内（已在 `n8n-net`） | `http://asset-service:8101` |
| 宿主机 / 本机脚本 | `http://127.0.0.1:8101` |
| 局域网其他机器 | 不可达（端口只绑 127.0.0.1，这是有意的） |

HTTP Request 节点示例（不阻塞）：

```
Method: POST
URL:    http://asset-service:8101/assets/character
Body (JSON):
{ "name": "{{$json.slug}}", "source": "build_script",
  "build_script": "{{$json.build_py}}", "scale": 8 }
→ 返回 job_id
```

随后用 `Wait`（2s）+ `HTTP Request: GET http://asset-service:8101/jobs/{{$json.job_id}}` + `IF status == succeeded` 取 `result.outputs`。

或者直接 `URL: http://asset-service:8101/assets/character?wait=30`，一次拿到结果（脚本执行一般 200–400ms，`wait` 足够）。

---

## 10. 安全设计

| 项 | 现状 |
|---|---|
| 运行用户 | `app`（uid/gid 1000），非 root |
| 根文件系统 | `read_only: true`，仅 `/tmp`（tmpfs 256MB）+ 三个 bind mount（`assets`、`temp`、`exchange`）可写 |
| 能力 | `cap_drop: ALL`，`no-new-privileges: true` |
| 资源 | `mem_limit 1g`、`cpus 2.0`；脚本子进程另有 `RLIMIT_AS/CPU/FSIZE/NOFILE` |
| 端口 | 仅 `127.0.0.1:8101`；内部走 `n8n-net`，不额外暴露 |
| 路径 | 所有客户端路径经 `paths.resolve_under()`，解析后必须仍在根目录内（防 `..`、盘符、symlink 逃逸） |
| 上传 | 只收 `.png/.gif`，大小上限 `MAX_UPLOAD_MB`，文件名为随机前缀 + 安全文件名 |
| 覆盖 | 默认拒绝；归档到 `.versions/` |
| 密钥 | 镜像内无任何密钥；`.env` 只在本地，`.dockerignore` 已排除 |

> **注意**：`build_script` 本质是"执行上传的 Python 代码"。容器做了进程隔离、只读根、资源上限，但**不是安全沙箱**。只在受信网络内开启；不需要时设 `ALLOW_BUILD_SCRIPT=0`，此时 `/capabilities` 会把它标为不可用。

已有的 n8n 容器、数据卷、工作流均未改动：本 compose 只新建 `asset-service` 与 `asset-service-net`，并以 `external: true` 加入已存在的 `n8n-net`。

---

## 11. 验收测试真实结果

`python tests/acceptance.py`（真实 HTTP + docker，无 mock）。最近一次：**17 passed / 0 failed / 0 not_verified**，10.4s。明细见 `tests/report.json`。

| ID | 项 | 结果 |
|---|---|---|
| T01 | 健康检查（引擎/目录/任务计数） | PASS |
| T02 | 图片上传 → 直接作为输入复用 | PASS |
| T03 | 能力与版本查询（版本、6 套调色板、未实现项） | PASS |
| T04 | 角色资产（32x32 × 4 帧 idle，GIF 4 帧，5 文件落盘） | PASS |
| T05 | 场景资产（96x64 草地背景） | PASS |
| T06 | 道具资产（16x16 透明 PNG：药水/木箱） | PASS |
| T07 | 执行上传的像素脚本（保留 build.py，产出 6 文件） | PASS |
| T08 | 脏图清理（8x+棋盘底+色噪 → 32x32 母版、9 色） | PASS |
| T09 | 精灵图处理（4 帧横条 → 网格 sheet + JSON 4 帧） | PASS |
| T10 | 动画（GIF 4 帧 + 逐帧 120/120/160/120 + tag） | PASS |
| T11 | 校验（合规通过；错误尺寸被拦下；带 JSON 的 padded sheet 通过） | PASS |
| T12 | 异常参数 / 路径穿越 / 非法输入（6 组） | PASS |
| T13 | 覆盖保护与 `.versions` 归档 | PASS |
| T14 | 容器重启后任务记录与资产持久化 | PASS |
| T15 | 从 n8n 容器所在网络访问 `http://asset-service:8101` | PASS |
| T17 | 缩放/裁切/调色板锁定（24x24 → @2x 48x48, pico8） | PASS |
| T16 | Godot 工程读取/替换（导入器 `verify`：20 个版本一致、16 个资产、六类齐全） | PASS |

交付链路另有 `python tests/delivery_e2e.py`：**18 passed / 0 failed**，17.1s，明细见 `tests/delivery_report.json`。覆盖 Docker 写交换目录 / Windows 读取、bundle 逐文件哈希、审批门禁、重复导出、v1→v2 替换、跨资产重复文件、损坏识别、路径穿越、版本冲突、Godot 4.7.2 `--import` + 运行时探针（六类资产全部 `ok=true`）、幂等重装和原始资产保留。

---

## 12. 已知限制 / 未实现

- **无 AI 生成**：容器里没有扩散模型，也不会"自己设计"造型。角色/场景/道具的美术决策在 n8n + AI 侧。
- **模板画布固定**：character 只接受 32x32、prop 只接受 16x16（拒绝非整数拉伸，宁可报错）。scene 支持 48x32 – 320x240。
- **场景是静态背景**：视差分层、Autotile 47-blob 自动拼接未做。
- **LPC 人形通用表**：`scripts/lpc.py` 随镜像是可用的，但没封成 HTTP 接口（需要你先给出动作/方向/帧规格）。
- **导入器不是常驻服务**：不会监听 `outbox` 自动安装；由人或 CI 显式执行 `godot_delivery.py import`。当前只在 Godot 4.7.2 / Windows 上实测。
- **`--allow-downgrade` 只有代码路径**：默认拒绝低版本已由设计覆盖，但"允许回滚"未单独构造场景实测；回滚会改 catalog 的 current，需人工确认。
- **回滚/归档不自动清理**：工程 `.versions/` 与服务 `assets/.versions/` 会持续增长；`outbox` 中的旧 bundle 也不自动回收。
- **`reused=true` 的导出响应**不返回 `content_hash` / `duplicates` 明细（bundle 已存在时直接复用）；需要时用 `GET /delivery/bundles/{id}?verify=1`。
- **生成 `kind` 与交付 `category` 是两套轴**：`expression/hero_smile`、`effect/spark_burst` 由 `/assets/character` + build_script 生成，metadata 的 `kind` 仍是 `character`；交付分类以 registry 的 `category` 为准。
- **脚本无真正沙箱**：见第 10 节。
- **GIF 上限**：256 色 + 二值 alpha（GIF 格式本身限制），半透明像素会被阈值化。

---

## 13. 运维

```powershell
docker compose logs -f --tail 100 asset-service   # 日志
docker compose restart asset-service              # 重启（任务记录与资产不丢）
docker compose build --no-cache && docker compose up -d   # 干净重建

# 清理临时区（uploads/staging/jobs 记录可安全删除）
Remove-Item -Recurse -Force .\temp\*
```

升级上游：`git -C vendor/pixel-art-studio pull` → 更新 `VENDOR_VERSION.txt` 的 commit → `docker compose build` → 跑 `python tests/acceptance.py` 回归。

修改代码后必须重跑验收测试；`tests/report.json` 是唯一可信的"做完了"的证据。
