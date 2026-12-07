# 素材交付机制（asset-service → Godot 4.7.2）

本文是交付层的实现说明，不是规划稿。所有命令与结果均在本机（Windows 11 + Docker 29.10.1 + WSL2，Godot 4.7.2）实际跑过。

- 服务：`asset-service:1.0.0`，`http://127.0.0.1:8101`
- 交换目录：`E:\AnimationLab\exchange` → 容器内 `/exchange`
- 目标工程：`E:\AnimationLab\projects\godot-asset-lab`
- Godot：`E:\AnimationLab\tools\Godot\Godot_v4.7.2-stable_win64.exe`

---

## 1. 职责与边界

| 角色 | 能写什么 | 不能写什么 |
|---|---|---|
| asset-service 容器 | `/exchange/outbox`、`/exchange/.staging`、自身 `assets/` | Godot 工程目录（**没有挂载**） |
| Windows 导入器 | 目标工程的 `assets/delivered/**` | 服务端源资产 |
| Godot 运行时 | 只读 `catalog.json` 与已安装文件 | 不改交付目录 |

这样划分的原因：

1. 容器即使被恶意脚本控制，也改不到 `project.godot`、脚本和原始场景；
2. `os.replace` 原子重命名只在同一文件系统内可靠，导出提交与工程安装各自在自己一侧完成；
3. 工程可以有多个，交换目录只有一个，交付包可被审计、重放、离线拷贝。

不负责：导演 DSL、Codex Agent、n8n 导演工作流。本层只接收"已经生成好的资产"。

---

## 2. 资产标识协议

### 2.1 ID 与类别

```
asset_id = <category>/<name>
name     = [a-z0-9][a-z0-9_-]{0,63}
```

`name` 禁止大写：Windows 文件系统大小写不敏感，`Hero` 与 `hero` 会落到同一目录，必须在入口拒绝。正则见 `app/registry.py:ASSET_ID_RE`、`app/schemas.py:ASSET_ID_PATTERN`。

| category | 服务端默认目录 | 工程安装目录 | 典型内容 |
|---|---|---|---|
| `character` | `assets/characters/<name>/` | `assets/delivered/character/<name>/vN/` | 角色本体 + 动画 GIF + sheet |
| `action` | `assets/animations/<name>/` | `assets/delivered/action/<name>/vN/` | 动作序列（走/跑/攻击） |
| `expression` | `assets/expressions/<name>/` | `assets/delivered/expression/<name>/vN/` | 表情帧 |
| `prop` | `assets/props/<name>/` | `assets/delivered/prop/<name>/vN/` | 道具 |
| `scene` | `assets/scenes/<name>/` | `assets/delivered/scene/<name>/vN/` | 静态场景 |
| `effect` | `assets/effects/<name>/` | `assets/delivered/effect/<name>/vN/` | 特效帧 |

类别决定安装目录，**不信任 manifest 里的路径前缀**：导入器会用 `asset_id` 重新推导目录，并要求每个文件路径恰好是 `<category>/<name>/<file>`。

### 2.2 版本规则

版本是**交付版本**，不是生成次数：

- 注册后是 `v0`（draft，不可交付）；
- 首次审核通过并导出 → `v1`；
- 同一内容哈希再次导出 → 复用原 bundle，`reused=true`，版本不变；
- 内容变化（任意文件字节、文件名、增删文件）→ 内容哈希变化 → 下一次导出 `current_version + 1`；
- 旧版本目录永不删除，工程侧归档到 `.versions/`；
- 重新导出旧版本的字节不会追加重复版本，也不会把 `current_version` 回退。

`content_hash` 的口径是**资产相对路径**（去掉 `<category>/<name>/` 前缀）的 `path\0size\0sha256\n` 排序拼接。服务端 `tree_hash(source_dir)` 与导入器 `tree_hash(install_dir)` 必须同口径，否则会报 `CONFLICT 导出过程中源文件被修改`。改动任何一侧都要同步另一侧。

### 2.3 审核门禁

```json
"approved": {"hash": "<content_hash>", "by": "art-lead", "at": "...", "note": "", "file_count": 5}
```

- `DELIVERY_REQUIRE_APPROVAL=1`（默认）时，`approved.hash` 必须等于**当前**内容哈希；
- 任意文件变化都会让旧审批自动失效，导出返回 `409 NOT_APPROVED`；
- 审批不是"一次通过永久有效"，这是有意的：替换资产必须重新审核；
- 空 `reviewer` 会被 schema 拒绝。

---

## 3. 交换目录布局

```
E:\AnimationLab\exchange\
├── outbox\
│   └── <bundle_id>\
│       ├── manifest.json
│       └── files\
│           └── <category>\
│               └── <name>\
│                   ├── <name>.png
│                   ├── <name>_sheet.png
│                   ├── <name>_sheet.json
│                   ├── <name>.gif
│                   └── <name>@8x.png
├── inbox\
│   └── <bundle_id>.receipt.json
└── .staging\
    └── <bundle_id>-<rand>\      # 只有崩溃时才会残留
```

- `bundle_id = sha256("<asset_id>@<version>\n<content_hash>")[:12]`，小写十六进制；
- `outbox` 只放已提交完成的包；读取方只认带合法 `manifest.json` 的目录；
- `inbox` 是导入器回执，服务端不写；
- `.staging` 超过 24h 的目录会在下次导出时清理，`outbox` 永不被自动清理。

---

## 4. bundle 与 manifest

`manifest.json` 关键字段：

```json
{
  "schema": "asset-delivery/1",
  "bundle_id": "c45e964b0ce3",
  "created_at": "2026-12-07T18:00:00+08:00",
  "asset": {
    "id": "character/hero_knight",
    "category": "character",
    "name": "hero_knight",
    "version": 1,
    "display_name": "英雄骑士",
    "tags": ["player"],
    "approved": {"hash": "...", "by": "art-lead", "at": "..."},
    "metadata": {},
    "custom_metadata": {}
  },
  "files": [
    {"path": "character/hero_knight/hero_knight.png", "size_bytes": 1234,
     "sha256": "...", "role": "primary", "width": 32, "height": 32}
  ],
  "content_hash": "<资产相对路径口径>",
  "godot": {
    "res_dir": "res://assets/delivered/character/hero_knight/v1",
    "primary": "res://assets/delivered/character/hero_knight/v1/hero_knight.png",
    "sheet_png": "...", "sheet_json": "...",
    "frames": 4, "durations_ms": [120,120,160,120],
    "canvas": [32,32], "suggested_fps": 7.69,
    "texture_filter": "nearest"
  },
  "duplicates": {"assets": [], "files": []},
  "integrity": {"algorithm": "sha256", "manifest_sha256": "..."}
}
```

`integrity.manifest_sha256` 是对去掉 `integrity` 键后的规范化 JSON（`sort_keys`、无空格、UTF-8）做 sha256。导入器会独立复算，防止清单被改。

`role` 取值：`primary | spritesheet_png | spritesheet_json | preview | preview_scaled | preview_animation | source_script | data | other`。`primary` 必须是 `<name>.png`，否则导出失败（没有 PNG 主资源的资产不能进 Godot）。

`duplicates.files` 每项形如：

```json
{"path": "character/b/xxx.png", "sha256": "...",
 "other_asset": "character/a", "other_version": 1, "other_path": "xxx.png",
 "others": [{"asset_id": "character/a", "version": 1, "path": "xxx.png"}]}
```

同一份字节被多个资产使用时，`others` 会列出最多 10 个来源；最近登记的排在最前。

---

## 5. 服务端接口

全部在 `http://127.0.0.1:8101/docs` 可见。

| 方法 | 路径 | 请求 | 说明 |
|---|---|---|---|
| GET | `/assets/index?category=` | — | 注册表视图，含 `status/current_version/next_version/content_hash` |
| POST | `/assets/register` | `{asset_id, source_dir?, display_name?, tags?, metadata?}` | 登记已存在的生成目录；`source_dir` 默认按类别推导 |
| POST | `/assets/approve` | `{asset_id, reviewer, note?}` | 审核当前内容 |
| POST | `/delivery/export` | `{asset_id, note?, target_project?}` | 审核门禁 + 生成 bundle |
| GET | `/delivery/bundles?limit=50` | — | 最近 bundle 列表 |
| GET | `/delivery/bundles/{bundle_id}?verify=1` | — | 单个 bundle；`verify=1` 附逐文件检查 |
| POST | `/delivery/verify` | `{bundle_id}` | 服务端复算 |
| GET | `/delivery/status` | — | 挂载/可写/包数量/最近 5 个 |

### 5.1 注册

```powershell
curl.exe -X POST http://127.0.0.1:8101/assets/register `
  -H "Content-Type: application/json" `
  -d '{\"asset_id\":\"character/hero_knight\",\"display_name\":\"英雄骑士\",\"tags\":[\"player\"]}'
```

- `source_dir` 默认 `characters/hero_knight`（按类别映射）；
- 目录必须存在、至少一个 PNG，否则 `SOURCE_DIR_NOT_FOUND` / `NO_PNG_IN_SOURCE`；
- 同一 `asset_id` 不能改绑另一个 `source_dir`，返回 `409`（避免"同名资产悄悄换了来源"）；
- 重复注册同一目录是幂等的，只更新展示名/标签/自定义元数据。

### 5.2 审核

```powershell
curl.exe -X POST http://127.0.0.1:8101/assets/approve `
  -H "Content-Type: application/json" `
  -d '{\"asset_id\":\"character/hero_knight\",\"reviewer\":\"art-lead\",\"note\":\"v1 通过\"}'
```

响应里的 `status=approved` 只代表"审批哈希 == 当前内容哈希"；文件一变就回到 `draft`。

### 5.3 导出

```powershell
curl.exe -X POST http://127.0.0.1:8101/delivery/export `
  -H "Content-Type: application/json" `
  -d '{\"asset_id\":\"character/hero_knight\",\"target_project\":\"godot-asset-lab\"}'
```

成功响应：

```json
{
  "asset": {"id": "character/hero_knight", "version": 1, "current_version": 1},
  "bundle_id": "c45e964b0ce3",
  "reused": false,
  "duplicate": false,
  "duplicates": {"assets": [], "files": []},
  "content_hash": "011b044c...",
  "file_count": 5,
  "manifest": "E:\\AnimationLab\\exchange\\outbox\\c45e964b0ce3\\manifest.json",
  "godot": {"res_dir": "res://assets/delivered/character/hero_knight/v1", "...": "..."}
}
```

`reused=true` 表示同内容 bundle 已存在，此时响应不带 `content_hash`/`duplicates`，需要明细就查 `GET /delivery/bundles/{id}?verify=1`。

### 5.4 校验

```powershell
curl.exe -X POST http://127.0.0.1:8101/delivery/verify `
  -H "Content-Type: application/json" -d '{\"bundle_id\":\"c45e964b0ce3\"}'
```

检查项：manifest 存在/可解析/schema、bundle_id、asset_id、version、manifest 自哈希、每个文件 size+sha256、是否有未列出的文件、content_hash、godot 路径是否越界。任一 error 则 `ok=false`。

---

## 6. 完整流程（生成 → 审核 → 入库 → 交付）

```
生成（template / build_script / source_image）
        │  产物落 assets/<kind>/<name>/
        ▼
POST /assets/register        → draft, v0
        │
        ▼
人工/CI 审核画面与规格
        │
        ▼
POST /assets/approve         → approved（绑定当前内容哈希）
        │
        ▼
POST /delivery/export        → outbox/<bundle_id>（v1）
        │
        ▼
python tools/godot_delivery/godot_delivery.py import
        │  独立校验 → 安装 → 写 receipt/registry/catalog
        ▼
Godot --import（可选）→ 运行时 AssetDelivery 读取
```

替换已有资产：

```
重新生成（overwrite=true，旧目录进服务端 assets/.versions/）
        │  内容哈希变化 → 旧 approval 自动失效
        ▼
POST /assets/approve         → 绑定新哈希
        ▼
POST /delivery/export        → v2（v1 保留）
        ▼
import                        → 安装 v2；catalog.current=2；v1 仍在
```

---

## 7. Windows 导入器

位置：`tools/godot_delivery/godot_delivery.py`（仅标准库，Python 3.11+）。

```powershell
python tools\godot_delivery\godot_delivery.py <command> `
  --project E:\AnimationLab\projects\godot-asset-lab `
  --exchange E:\AnimationLab\exchange `
  [--godot "E:\AnimationLab\tools\Godot\Godot_v4.7.2-stable_win64.exe"] `
  [--dry-run] [--force-replace] [--allow-downgrade] [--quarantine] [--json-out result.json]
```

| 命令 | 行为 |
|---|---|
| `import` | 扫描 `outbox`，逐个校验、安装、写回执、重建 catalog |
| `verify` | 只校验已安装版本与 exchange bundle，不写工程 |
| `list` | 列出工程内资产/版本/当前版本 |
| `recover` | 读 `journal.json`，把被中断的安装回滚到备份 |

`import` 的安装顺序：

1. `Project.recover()` 先处理上次崩溃留下的 journal 与 staging；
2. 扫描 `outbox/*`，按 `manifest.created_at`（同一时刻再按 version）排序；
3. 独立校验 manifest：schema、bundle_id、asset_id、version、自哈希、路径、每文件 size/sha256、清单外文件、content_hash、godot 路径；
4. 目标 `assets/delivered/<category>/<name>/vN/`：
   - 已存在且哈希相同 → `already_installed`，不改 `installed_at`；
   - 已存在但哈希不同 → 默认 `VERSION_CONFLICT`；`--force-replace` 才先归档到 `.versions/`；
   - 不存在且 `vN` 低于当前版本 → 默认 `DOWNGRADE_BLOCKED`；`--allow-downgrade` 才安装；
5. 复制到 `.staging/<bundle_id>`，逐文件复算 sha256，整体 `tree_hash` 对比；
6. `os.replace(staging, target)` 原子落位；失败则回滚备份并清 journal；
7. 写 `registry.json`、`catalog.json`、`inbox/<bundle_id>.receipt.json`；
8. 传了 `--godot` 则执行 `godot --headless --path <project> --import`。

`--dry-run` 只校验不写工程；`--quarantine` 把被拒绝的 bundle 移到 `exchange/quarantine/`，便于人工排查。

### 7.1 工程内布局

```
E:\AnimationLab\projects\godot-asset-lab\assets\delivered\
├── catalog.json                 # 运行时唯一入口（当前版本 + 所有版本）
├── registry.json                # 导入器状态（版本、bundle、hash、文件清单）
├── character\hero_knight\v1\... # 不可变版本目录
├── action\knight_walk\v1\...
├── .versions\                   # 被替换/强更的旧目录
├── .staging\                    # 安装中的临时目录
└── .state\journal.json          # 崩溃恢复日志（正常时不存在）
```

### 7.2 catalog 结构

```json
{
  "schema": "godot-asset-catalog/1",
  "generated_at": "...",
  "project": "godot-asset-lab",
  "assets": {
    "character/hero_knight": {
      "category": "character", "name": "hero_knight",
      "display_name": "英雄骑士", "tags": ["player"], "current": 2,
      "versions": {
        "1": {"version": 1, "dir": "res://.../v1", "primary": "res://.../v1/hero_knight.png",
              "sheet_png": "...", "sheet_json": "...", "frames": 4,
              "durations_ms": [120,120,160,120], "suggested_fps": 7.69,
              "content_hash": "...", "bundle_id": "...", "installed_at": "...",
              "files": [...], "metadata": {}},
        "2": {"...": "..."}
      }
    }
  }
}
```

### 7.3 回执与恢复

回执 `inbox/<bundle_id>.receipt.json` 包含：`status`（`installed|already_installed|rejected`）、`asset_id`、`version`、`target`、`error`（拒绝时）、`at`、`project`。服务端不消费回执，n8n 或人工可据此判断"是否真的进工程"。

`journal.json` 只在安装过程中存在。若进程在"旧目录已归档、新目录未落位"之间被杀，下次 `import`/`recover` 会把备份移回目标，再清日志；staging 目录按 bundle_id 前缀清理。

---

## 8. Godot 4.7.2 侧

工程已配置 autoload：

```ini
[autoload]
AssetDelivery="*res://delivery/asset_library.gd"
```

API：

```gdscript
AssetDelivery.list_assets()                              # PackedStringArray
AssetDelivery.has_asset("character/hero_knight")         # bool
AssetDelivery.get_entry("character/hero_knight", 1)      # 版本字段合并后的 Dictionary
AssetDelivery.get_texture("character/hero_knight")       # 当前版本 Texture2D
AssetDelivery.get_texture("character/hero_knight", 1)    # 钉住 v1
AssetDelivery.get_sprite_frames("action/knight_walk")    # 读 Aseprite JSON 构建 SpriteFrames
AssetDelivery.make_animated_sprite("action/knight_walk") # AnimatedSprite2D，Nearest
AssetDelivery.make_sprite("prop/potion_red")             # Sprite2D，Nearest
```

不生成 `.tres`：`SpriteFrames` 在运行时按 `frames[].frame` 与 `duration` 构建，`meta.frameTags` 变成额外动画。这样 Godot 资源格式变动不会让交付层失效，也避免导入器写二进制资源。

Godot 生成的 `.import` 是侧车文件，导入器 `tree_hash` 与 `verify` 都会忽略 `.import`/`.uid`；实测 Godot 4.7.2 对 PNG 使用 `compress/mode=0`（无损），符合像素画要求。

项目设置建议：`Rendering > Textures > Canvas Textures > Default Texture Filter = Nearest`；缩放只用整数倍。

---

## 9. 安全边界

| 威胁 | 防护 |
|---|---|
| 路径穿越 | 服务端 `resolve_under`；manifest 路径必须恰好 3 段；导入器拒绝绝对路径、`..`、空段 |
| Windows 保留名 | 导入器拒 `CON PRN AUX NUL COM1-9 LPT1-9` 及其带扩展名形式 |
| 大小写冲突 | 资产名强制小写；同一 bundle 内路径小写重复即报错 |
| 符号链接 | 导入器拒绝 bundle 内 symlink；工程侧复制不接受链接目标 |
| 文件覆盖 | 导出端同 bundle 不同内容拒绝；工程端同版本不同内容默认拒绝，强更需显式 `--force-replace` |
| 版本混乱 | 版本由服务端内容哈希决定；工程端低版本默认拒绝；catalog 只按数值取 current |
| 半成品 | 导出先 staging 后整目录 rename；安装先 staging 后 rename；journal 回滚 |
| 清单篡改 | manifest 自哈希 + 逐文件 sha256 + content_hash 三方复算 |
| 清单外文件 | 导入器扫描 `files/` 实际文件集合，多一个即拒绝 |
| 容器越权 | 工程目录未挂载；容器只读根 + `cap_drop ALL` + 非 root |

`build_script` 仍是"执行上传的 Python 代码"，不是安全沙箱；只在受信网络开启。

---

## 10. 部署

### 10.1 目录

```powershell
New-Item -ItemType Directory -Force E:\AnimationLab\exchange\outbox, E:\AnimationLab\exchange\inbox | Out-Null
```

### 10.2 环境变量

`.env`（本地，已被 `.dockerignore` 排除）：

```dotenv
EXCHANGE_DIR=E:/AnimationLab/exchange
EXCHANGE_ROOT=/exchange
DELIVERY_REQUIRE_APPROVAL=1
```

`docker-compose.yml` 使用 long syntax，避免路径被拆错：

```yaml
volumes:
  - type: bind
    source: ${EXCHANGE_DIR:-E:/AnimationLab/exchange}
    target: /exchange
```

### 10.3 启动与自检

```powershell
cd C:\Users\10839\Doubao\chats\2026-12-07\new-chat-2\asset-service
docker compose build
docker compose up -d
Start-Sleep 5
curl.exe http://127.0.0.1:8101/health
curl.exe http://127.0.0.1:8101/delivery/status
```

`/health` 的 `exchange` 字段与 `/delivery/status` 的 `mounted/writable` 必须为 `true`。若 `writable=false`，先检查 Windows 目录权限与 Docker Desktop 的磁盘共享。

### 10.4 首次导入

```powershell
python tools\godot_delivery\godot_delivery.py import `
  --project E:\AnimationLab\projects\godot-asset-lab `
  --exchange E:\AnimationLab\exchange `
  --godot "E:\AnimationLab\tools\Godot\Godot_v4.7.2-stable_win64.exe"
```

---

## 11. 测试

### 11.1 服务验收（原有能力回归）

```powershell
python tests\acceptance.py
```

最近结果：**17 passed / 0 failed / 0 not_verified**，10.4s。T16 现在会调用导入器 `verify`，实测 20 个版本哈希一致、16 个资产、六类齐全。

### 11.2 交付链路端到端

```powershell
python tests\delivery_e2e.py
```

18 项，最近结果 **18 passed / 0 failed**，17.1s，报告 `tests/delivery_report.json`：

| ID | 覆盖 |
|---|---|
| T01 | 容器写 `/exchange`，Windows 读探针文件 |
| T02 | 生成 32x32×4 帧角色 |
| T03 | 注册：ID/类别/v0/内容哈希 |
| T04 | 未审核导出被 409 拒绝 |
| T05 | 审核 + 导出 v1 + manifest 自校验 |
| T06 | Windows 逐文件 sha256 + PNG 解码 |
| T07 | 同内容重复导出 `reused=true`，版本不变 |
| T08 | 重生成 → 审批失效 → 重审 → v2，v1 归档 |
| T09 | 跨资产重复文件（文件名不同、字节相同） |
| T10 | 安装 v1+v2，旧版本保留，工程原文件未动 |
| T11 | 重复导入幂等，`installed_at` 不变 |
| T12 | 篡改 1 字节 → 服务端与导入器双拒绝 → 恢复 |
| T13 | manifest 路径穿越 + API 源目录穿越 |
| T14 | 同版本不同内容 `VERSION_CONFLICT` |
| T15 | Godot 4.7.2 `--import` + 探针加载六类资产 |
| T16 | 安装后 `verify` 忽略 `.import` |
| T17 | 原始资产保留（服务端源 + 工程 v1） |
| T18 | 回执 + catalog/registry 一致性 |

探针原始输出形如 `DELIVERY_PROBE {"ok":true,...}`，位于 `godot-asset-lab/delivery/delivery_probe.gd`。

### 11.3 单独校验

```powershell
python tools\godot_delivery\godot_delivery.py verify `
  --project E:\AnimationLab\projects\godot-asset-lab --exchange E:\AnimationLab\exchange
```

---

## 12. 排障

| 现象 | 原因 | 处理 |
|---|---|---|
| `503 EXCHANGE_UNAVAILABLE` | 宿主机目录不存在/无权限/未挂载 | 建目录、查 `.env`、`docker compose config` 看 source |
| `409 NOT_APPROVED` | 内容变了或从未审核 | 重新 `POST /assets/approve` |
| `CONFLICT 导出过程中源文件被修改` | 两侧 content_hash 口径不一致，或导出时有并发写入 | 检查 `tree_hash` 是否都按资产相对路径 |
| `VERSION_CONFLICT` | 同版本目录已有不同内容 | 确认是否该升版本；确需覆盖加 `--force-replace`（会归档） |
| `DOWNGRADE_BLOCKED` | bundle 版本低于已安装 current | 用最新 bundle；确需回滚加 `--allow-downgrade` |
| `PATH_DEPTH` / `PATH_RESERVED` | manifest 路径非法 | 包已损坏或被篡改，检查来源 |
| `BUNDLE_INVALID` | 校验不过 | 看 `errors`，重新导出，勿手改 manifest |
| Godot 报贴图模糊 | 过滤模式不是 Nearest | 项目设置改 Nearest，导入器已写 `texture_filter` 提示 |
| 探针报 `sprite_frames missing` | catalog 的 `sheet_json` 为 null | 场景/单图资产属正常；动作/角色应有 sheet |

---

## 13. 未解决 / 未单独验证

1. `--allow-downgrade` 分支只有实现，没有专门构造"低版本覆盖高版本"的场景实测；默认拒绝路径已由 T14 覆盖。
2. `outbox` 与工程 `.versions/` 不做自动回收，长期运行会增长；需要定期人工清理或另写 GC。
3. 导入器不是常驻监听，不会自动消费 `outbox`；当前由人或 CI 调用。若要自动化，可在 n8n 里加一个执行 Windows 脚本的节点，但不属于本层职责。
4. 只在 Godot 4.7.2 / Windows 实测；Linux 编辑器、Godot 4.8 未验证。
5. `reused=true` 的导出响应不含 `content_hash`/`duplicates` 明细。
6. 生成 metadata 的 `kind` 与交付 `category` 是两套轴：`expression/hero_smile`、`effect/spark_burst` 由 `/assets/character` + build_script 生成，`kind` 仍是 `character`；交付分类以 registry 的 `category` 为准。
7. 测试会累积 `dlv_*`、`dlvdup_*` 资产与 bundle；需要干净环境时按第 14 节清理。

---

## 14. 清理测试数据

只删测试资产，不要碰六类展示资产与用户资产：

```powershell
# 服务端注册表与源目录（先确认名字）
curl.exe http://127.0.0.1:8101/assets/index?category=character
Remove-Item -Recurse -Force C:\...\asset-service\assets\characters\dlv_*
Remove-Item -Recurse -Force C:\...\asset-service\assets\characters\dlvdup_*

# 工程内测试版本
Remove-Item -Recurse -Force E:\AnimationLab\projects\godot-asset-lab\assets\delivered\character\dlv_*
Remove-Item -Recurse -Force E:\AnimationLab\projects\godot-asset-lab\assets\delivered\character\dlvdup_*

# 交换目录中的测试 bundle（按 manifest.asset.id 判断）
```

删完后重新执行一次 `import`（重建 catalog）或 `verify`。
