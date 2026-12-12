# 05. 知识库与 Gemini 拆解包 Schema 规范

> 适用范围：`studio/knowledge.mjs`、`studio/knowledgePack.mjs`、`studio/knowledge/packParser.mjs`、`studio/knowledge/packBatch.mjs`、`studio/shared/utils.mjs`。

---

## 1. Gemini 20 文件拆解包目录映射

完整研究包（`.zip` / 多文件 / 文本）解压时严格校验安全边界（零依赖 Store/Deflate、禁止路径穿越、跳过 `__MACOSX/` 与 `._*`、单包上限 `80` 文件且解压总字节 `<= 25 MiB`），原始文件归档于 `<runtime>/knowledge-packs/<refId>/`，并按文件名前缀映射为 7 个维度（`PACK_DIMENSIONS`）：

| 维度 ID | 标签 | 文件前缀 / 典型文件 |
|---|---|---|
| `profile` | 作品画像与指纹 | `01_`（`01_video_profile.md`）、`15_`（`15_creative_fingerprint.json`）、`20_`（`20_manifest.json`） |
| `narrative` | 编剧与叙事结构 | `02_` |
| `art_assets` | 美术风格与资产规范 | `03_`、`04_`、`05_`、`07_` |
| `animation` | 动作表演与视觉特效 | `06_`、`08_` |
| `director` | 导演与逐镜头拆解 | `09_`、`10_`、`12_` |
| `audio` | 声音设计与后期 | `11_` |
| `quality_engine` | 候选知识 / 反例 / 引擎 | `13_`、`14_`、`16_`、`17_`（`17_negative_cases.md`）、`18_`（`18_knowledge_candidates.json`）、`19_` |

---

## 2. 多变体解析规则（`packParser.mjs`）

针对真实 Gemini 拆解包中常见的结构与字段差异，解析器执行确定性归一：

1. **`manifest.json` 标识与技术规格归一**：
   - `video_identifier` / `source_video` / `analysis_source` 既可能是字符串也可能是嵌套对象（如 `{ on_screen_title, display_name, local_filename }`、`{ identified_series, episode, title }`、`{ video_alias, observed_title, measured_specs }`），提取标题/别名时严禁直接 `String(obj)` 产生 `[object Object]`；
   - 过滤通用提示词任务名（如 `精品动画作品逆向研究与全生产链知识提取任务`），不将其作为 `videoAlias`；
   - 技术规格从 `analysis_source.measured_specs` / `measured_technical_specs` / `video_technical_facts` / `source_video.observed_technical_specs` 或标识对象内嵌字段提取，统一归一为 `durationSec = duration_sec ?? duration_seconds`、`totalFrames = total_frames ?? frame_count`、`fps = fps ?? measured_fps`、`resolution = resolution ?? measured_resolution`。
2. **`01_video_profile.md` 通用模板头防护与兜底**：
   - 忽略通用文档头（如 `01 作品整体画像与研究价值（Video Profile）` 等模板标题），禁止抓取为包标题；
   - 当 `manifest.json` 缺少规格时，支持从 `01_video_profile.md` 元数据行（`分析对象` / `实测基础规格` / `题材`）兜底提取填充 `observations`。
3. **`15_creative_fingerprint.json` 维度键名归一**：
   - 容器支持 `creative_fingerprint_14_dimensions` / `creative_fingerprint`；
   - 剥离编号前缀（`^\d+_`）并将同义变体键映射为规范键（如 `opening_hook` / `first_frame_hook`、`camera_language` / `cinematography` / `camera_and_transitions` / `cinematic_language` / `cinematography_signature`、`audio_strategy` / `audio_signature`、`ending_style` / `ending_pattern`、`art_style`、`core_emotion`、`narrative_structure`、`topic_angle`），保证 `observations` 与 `inferences` 永不因键名差异丢失。
4. **分类与题材推断（防误判 / 去硬编码）**：
   - `inferArchiveCategory` **严禁**对整份指纹 JSON 全文做正则匹配（防止 `must_vary_across_episodes` / `overuse_templatization_warnings` 中的“避免强行喜剧/搞笑”反例词触发误判），仅对正向语义字段及剔除否定句式后的候选分类加权判定；
   - `inferPackGenre` 移除 `'像素喜剧短片'` 硬编码，优先尊重显式 `payload.genre`，否则按 `archiveCategory` 与正向题材（`topic_angle` / `art_style`）映射合理题材名称。
5. **防同质化 `safeReuse` 提取**：
   - 容器键覆盖 `brand_consistency_vs_homogenization`、`brand_consistency_vs_homogenization_boundary`、`brand_consistency_vs_content_homogenization`、`brand_consistency_vs_homogenization_matrix`、`anti_homogenization_framework`、`anti_homogenization_governance`、`reusability_governance_matrix`；
   - 字段键覆盖 `safe_for_long_term_brand_reuse`、`safe_for_long_term_brand_dna`、`safe_long_term_brand_assets`、`lock_for_brand_identity_long_term`、`long_term_reusable_elements`、`long_term_reusable_brand_dna`、`keep_for_brand_identity`、`brand_consistency_keep_long_term`、`brand_consistency_anchors`、`reusable_rules`、`safe_to_reuse`、`brand_consistency_definition`（同时兼容数组与非空字符串）。

---

## 3. 事实与推断隔离原则

所有参考拆解记录（`reference_analyses`）严格区分四组列表，禁止混写：

- `observations`：可核实客观事实（实测分辨率/帧率/时长、首帧钩子、叙事结构、镜头语言、声音策略）；
- `inferences`：分析推断与创作归因（情绪曲线、选题切入点、收尾手法）；
- `transferableMethods`：可跨片复用的方法（`safeReuse` + 候选知识规则摘要）；
- `sourceSpecifics`：原作特有或明确不适用的限制（`17_negative_cases.md` 反例 + `explicitly_inapplicable_items`）。

---

## 4. 重洗（Reparse）与关联同步契约

- **类型校验保护**：`POST /api/knowledge/references/:id/reparse` 仅允许拆解包记录（存在 `packFiles`、`modality === 'gemini_research_pack'` 或 `<runtime>/knowledge-packs/<id>/` 存在归档文件），非拆解包记录直接返回 `400 NOT_A_KNOWLEDGE_PACK`。
- **晋升关联保留**：重洗 `candidates` 时按 `knowledgeId` 保留既有 `promotedCaseId`、`promotedRuleId` 与 `status`，不破坏已晋升的案例与规则引用。
- **级联同步（`syncLinked !== false`）**：同步修正关联 `knowledge_cases` 与 `knowledge_rules` 的 `genre`、清理 `case.applicableWhen` 残留的旧 `genre` 前缀，并剔除 `tags` 中的旧污染题材/错判分类标签、补入新 `archiveCategory`，同时记录 `knowledge.pack.reparsed` 状态事件。

---

## 5. 按需检索与导演 Brief 预算注入规范

`retrieveKnowledgeForTask(db, { genre, stage, script, query, maxRules = 5, maxCases = 3, maxChars = 1800 })` 仅检索 `status === 'active'` 的规则与已验证/关联案例并裁剪至 `maxChars` 预算内。

向 `director-agent:17861` 传递知识时，必须同时满足：

1. 保留 `directorInput.knowledgeHints = retrievedKnowledge.promptInjection`（审计与测试向后兼容）；
2. 调用 `injectKnowledgeIntoBrief(brief, promptInjection, { maxBriefChars = 10000 })`（`studio/shared/utils.mjs`）：
   - 固定标记为 `【导演知识注入】`；
   - **防重复拼接**：若 `brief` 已包含 `【导演知识注入】` 或已包含 `promptInjection.trim()` 前 80 字符片段，直接原样返回 `brief`；
   - **预算保护**：扣除前缀与标记后剩余可用预算 `< 40` 字符时跳过注入（绝不输出空标记，也不突破 `10000` 字符上限）；单次注入不超过 `Math.min(1800, remainingBudget)`；原 `brief` 为空时不带前导 `\n\n`。
