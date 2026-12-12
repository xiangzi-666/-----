# 04. 资产生产闭环与 Godot 交付规范

> 适用范围：`studio/resourceMeta.mjs`、`studio/assetGenerator.mjs`、`studio/storyOrchestrator.mjs` 与外置像素服务 `asset-service:8101`（`pixel_art_studio 1.0.0` + `Pillow 13.0.0`）。

---

## 1. `asset-descriptor/1` 引擎硬约束

所有进入正式生产链路的自定义或生成资产，必须通过 `validateAssetDescriptor()` 校验并符合 Godot 像素引擎约束：

| 字段 | 约束规则 |
|---|---|
| `schema` | 固定为 `"asset-descriptor/1"` |
| `kind` | 仅限 `"character"`、`"scene"`、`"prop"`（`effect`/`expression` 暂不可由导演直接实例播放） |
| `asset_id` | 严格匹配 `^(character\|scene\|prop)/[a-z0-9][a-z0-9_-]{0,63}$`（**全小写 Slug**，与 `kind` 前缀一致） |
| `version` | 正整数（`>= 1`） |
| `canvas` | `width > 0`、`height > 0`、`pixels_per_unit === 1`；`scene` 逻辑画布推荐锁定 `320×180` |
| `origin` | `{ anchor: string, local: [number, number] }` |
| `bounds` | `{ left, top, right, bottom }` 且满足 `left < right`、`top < bottom` |
| `facing` | `{ default: 'left'\|'right', supported: Array<'left'\|'right'> }` |
| `actions`（`character` 必填） | 非空数组，每项含 `id`、`frames`（按实产帧数推导）、建议 `fps: 30`；多帧时 `actions[0].clip.sheet_png` 指向 `_sheet.png` |
| `scene`（`scene` 必填） | 含有限数值 `ground_y` 与 `walk_bounds: { left, right }`（`left < right`） |

**全小写 Slug 统一规范**：`asset-service` 的 `/assets/register`、`/assets/approve`、`/delivery/export` 拒绝大写字母；`gap-analysis` 与 `assetGenerator.mjs` 统一将中文/非 ASCII 实体名映射为确定性全小写 `[a-z0-9_-]`（词典映射或 `custom_<8位sha256>`）。

---

## 2. 故事缺口分析与回退告警

1. **缺口检测（`POST /api/resources/gap-analysis` → `analyzeStoryAssetGaps`）**：
   - 校验 `script` 非空（`1..20000` 字，否则 `400 SCRIPT_REQUIRED`）；
   - 读取 `assetCatalog({ include: 'production' })` 作为已上线可复用池；
   - 从 `title + brief + script` 抽取角色（排除 `镜头/场景/画面/动作/字幕/旁白` 等舞台词）、场景与道具实体，与资产关键词（`id`/`name`/`displayName`/`tags`）匹配；
   - 输出 `reusable`（可复用资产）、`missing: GapItem[]`（缺失待补齐，附带 `appearance`、`palette`、`template`、`canvas`、`prompt` 建议）及 `fallbackPreview`。
2. **编排兼容与告警（`storyOrchestrator.mjs`）**：
   - `matchAssetsForStory` 在未命中时保持向后兼容回退到默认内置 `scene` / `character`，并附加 `fallback: { sceneFallback, characterFallback }` 元信息；
   - `orchestrateStoryPlan` 返回体增加 `assetWarnings` 与 `matchedAssets.fallbackUsed`，在前端提示用户补齐缺失资产而非静默凑合。

---

## 3. 对接 `asset-service:8101` 的生产闭环

```text
剧本缺口 / 手动需求
   │
   ▼
POST /assets/{kind}?wait=60  (template / build_script / source_image)
   │  (兼容 200/202 JobView，未终态则轮询 /jobs/{job_id}；StrictModel 白名单净荷)
   ▼
POST /assets/validate  (使用实际产出的 primary PNG 与 optional sheet_json)
   │
   ├── 失败 / 未通过 & attempt < maxRetries (默认 2) ──▶ 回传 stderr / checks 给 asset_generator 修复或回退模板重试
   │
   ▼ 通过
固化至 <runtime>/generated-assets/<genId>/ (record.json + primary/preview/sheet/gif)
   │
   ├──▶ 预览：GET /api/resources/generated/:id/preview?variant=scaled|primary|sheet|gif
   │
   ├──▶ 审批入库：POST /api/resources/generated/:id/approve → registerCustomAsset() 写入 .studio-runtime/custom-assets/
   │
   └──▶ 交付导出：POST /api/resources/generated/:id/export
           │  依次调用 asset-service:
           │  /assets/register → /assets/approve → /delivery/export → /delivery/verify
           ▼
        输出至 E:/AnimationLab/exchange/outbox/<bundle_id>/ 供 Godot 工程导入
```

### 3.1 `StrictModel(extra="forbid")` 与模板尺寸约束

- **净荷白名单**：`asset-service` 所有 Pydantic 模型禁用未声明字段（传多余字段直接返回 `422`）。向 `asset-service` 发送 `/assets/{kind}`、`/assets/validate`、`/assets/register`、`/assets/approve`、`/delivery/export`、`/delivery/verify` 时，只构建白名单字段对象，严禁透传 Studio/UI 内部字段。
- **模板尺寸限制**：
  - `character` 模板固定 `32×32`（4 帧 idle 输出 `${name}.png` + `${name}_sheet.png` + `${name}_sheet.json`）；
  - `prop` 模板固定 `16×16`；
  - `scene` 模板支持 `width ∈ [48, 320]`、`height ∈ [32, 240]`，`assetGenerator.mjs` 默认传 `320×180` 契合 Godot 逻辑画布。
- **`build_script` 约束**：LLM 生成 Python 脚本必须导入 `import pixelstudio` 并将主 1x PNG 保存为当前工作目录下的 `${name}.png`（多帧时调用 `save_spritesheet("${name}_sheet.png", ...)`）。校验阶段优先读取 `job.result?.asset?.primary` 或 `outputs` 中的主 PNG。

### 3.2 容器挂载与宿主机路径探测

- `asset-service` 无静态图片下载路由，生成文件直接落盘于 `/data/assets` 及 `/exchange/outbox/<bundle_id>/files/...`；
- `compose.yaml` 为 `studio` 服务只读挂载 `/asset-service-assets:ro`（`STUDIO_ASSET_SERVICE_ROOT`）与 `/exchange:ro`（`STUDIO_EXCHANGE_ROOT`）；
- 宿主机直跑时按 `[STUDIO_ASSET_SERVICE_ROOT, ASSET_SERVICE_ASSETS_DIR, 默认路径]` 顺序探测，若均不可读且无桩数据则返回结构化诊断错误 `503 ASSET_SERVICE_ROOT_UNCONFIGURED`（禁止裸抛 `ENOENT`）。

---

## 4. Studio 入库与 Godot 交付

1. **Studio 即时可用**：`approveAndRegisterGeneratedAsset` 根据实产尺寸与帧数动态推导 `asset-descriptor/1`（多帧时优先以 `_sheet.png` 作为 `spriteBase64`），调用 `registerCustomAsset` 写入 `<runtime>/custom-assets/` 与缩略图目录，新资产立即可被 `assetCatalog`、`matchAssetsForStory` 与导演方案引用。
2. **Godot 交付包导出**：`exportGeneratedAssetBundle` 串行完成 `register → approve → delivery/export → delivery/verify`，将 `bundleId`、`manifestPath`、`godot` 与校验结果回写 `generated-assets/<genId>/record.json`，供 Godot 工程（`engine/godot-asset-lab/` 等）按标准目录与清单导入。
