# Sprint-3 最终收口验收报告（MVP v0.1.0）

- 生成时间：2026-12-11（本地 CST）
- 代码分支：`integ/sprint-03-mvp`
- 正式运行目录：`E:\抖音流水线`（稳定目录，不是 `.worktrees` 开发树）
- 证据目录：`E:\抖音流水线\03_证据\sprint-03-mvp\`

---

## 一、这份报告回答什么

只回答一个问题：**现在的 MVP v0.1.0 能不能让一个真实用户在真实浏览器里完成"做一部动画短片"的闭环，哪些已经真验证过，哪些还没做到。**

结论先说：**能做，闭环是通的，但"创作自由"仍然受引擎已验证能力限制。** 端到端是一条真实链路：网页新建项目 → 写剧本 → 人工结构化建 `director-plan/1` → 确认方案 → 网页提交制作 → 真实 Godot 渲染 → 真实 TTS 配音 → FFmpeg 合成 → 网页播放 1920×1080 成片 → 审片台时间点批注 → 结构化镜头返工 → 子版本生产 → 人工通过（Ops W5）→ 手动导出（SHA 校验）。

---

## 二、本轮修复的真实阻断缺陷（不是改文案）

| # | 缺陷 | 症状（真实报错） | 修复 |
|---|---|---|---|
| 1 | 人工方案把中文角色名当 `instance_id` | `INSTANCE_ID_INVALID`：编译期拒绝 `主角` | `planSupport.mjs` 新增 `normalizeInstanceId()`：显式 id 合法则沿用，否则由角色名 ASCII 片段生成，再退化到 `actor1/prop1`；中文保留为展示名 |
| 2 | 默认站位撞场景障碍物，且工作台校验"假绿灯" | 编译器 422 `ACTOR_POSITION_BLOCKED`（x=72 撞 `crate`/`tree_trunk`），但工作台显示"校验 pass" | 服务端新增 `readSceneGeometry()` 读取描述符的 `ground_y / walk_bounds / obstacles`，`validateDirectorPlan` 增加 `ACTOR_POSITION_BLOCKED`、`ACTOR_OUT_OF_WALK_BOUNDS` 同口径校验；默认站位 72/96 → 160（三个场景实测空位） |
| 3 | move 事件用了没有 `walk` 动作的角色 | 编译器 422 `ACTION_MISSING`：`actions ['idle','wait','react'] 中没有 walk` | 校验新增 `MOVE_ACTION_UNSUPPORTED`（按描述符 `actions` 判定）；人工方案默认角色优先选有 `walk` 的角色 |
| 4 | 审片台返工子版本没有"确认/生产"入口，返工闭环在 UI 上断掉 | 提示"确认后可开始返工生产"，但按钮永不出现（`desk.plan.rework` 只在子版本任务里才存在，鸡生蛋问题） | `review.js` 新增 `renderPendingRework()`：父版本审片台上按 `desk.childVersions` 渲染"确认子方案 / 开始返工生产" |
| 5 | `GET /api/jobs?projectId=` 被静默忽略 | 项目视图与接口口径不一致，跨项目只能靠前端自己筛 | 服务端按 `input.projectId` 过滤 |
| 6 | 资产交付溯源不透明：交付目录按 v1 登记，实际内容来自 registry v2 bundle | 看不出 `character/postman_eli@1` 的真实 bundle 是 `422e06b8dad7`(v2) | 新增 `tools/sprint03/reconcile-asset-provenance.mjs`（只回填 `bundle_id/registry_version`，不改 ref/hash/current）；`/api/resources` 暴露 `provenance.versionDrift` 与说明 |

修复都配了回归测试：`studio/test/plan-geometry.test.mjs`（5 项）。

---

## 三、真实端到端证据（不是 mock）

### 3.1 生产任务（网页发起）

| 项 | 值 |
|---|---|
| 项目 | `站台信号灯 · 最终验收短剧本`（`d55b3af5-…`，全新项目，证明没有对固定测试故事硬编码） |
| 方案 | v5 `ef3e7574-…`，`planSha256=e37f3938…`，校验 pass（0 error / 0 warning） |
| 父任务 | `8afb1fc7-…`，七阶段全 succeeded，耗时 61s |
| 成片 | `1920×1080 / 30fps / h264 yuv420p / AAC 48k 立体声 / 16.0s`，`sha256=0f6ea1be…` |
| 浏览器播放 | `readyState=4`，`currentTime 0 → 2.45s`，页面截图 `screenshots/e2e-06-real-video-playing.png` |

### 3.2 结构化返工 → 子版本（网页发起）

| 项 | 值 |
|---|---|
| 时间点批注 | `8.00s`（frame 240），S02，visual/major，绑定父成片 SHA `0f6ea1be…` |
| 返工请求 | 只改 S02 相机：`close_up zoom 2 → 1`，其余不动 |
| 子方案 | v6 `9563f974-…`，`planSha256=0dd9f83c…`，校验 pass |
| 子任务 | `beaa50a2-…`，七阶段全 succeeded，耗时 57s |
| 子成片 | `1920×1080 / 16.0s`，`sha256=2d5e84b4…` |
| 父子关系 | `rework.parentJobId=8afb1fc7…`，`parentFinal.sha256=0f6ea1be…` |

独立复核（不依赖返工报告自述）：

- 父成片文件仍在盘上，哈希 `0f6ea1be…` **未变**（父版本没有被覆盖）。
- 逐帧渲染哈希：`S01` 前后一致（`contentBefore == contentAfter == 4fda84f6…`），`S02` 变化（`5716cd2a… → 949f2a60…`）。
- 成片像素对比（ffmpeg PSNR）：S01 @2.0s = `inf`（完全一致），S02 @10.0s = `19.36 dB`（明显不同）。
- 视觉证据：`frames/parent_S02_t10.png` 是裁到只剩半个人的紧凑特写；`frames/child_S02_t10.png` 是放宽后的站台全景（信号杆、人物、木箱都进画面）。

### 3.3 审核与导出边界

| 检查 | 结果 |
|---|---|
| 未审核直接导出 | 拒绝 `HUMAN_NOT_APPROVED`（409） |
| 草稿导出 | 成功，文件名带 `DRAFT-PREVIEW-…`，回执 `draft=true / approved=false` + "不可作为正式审核成片使用" |
| 人工通过（测试身份 `human.reviewer`） | 写入 Ops W5，UI 显示"人工已通过" |
| 通过后手动导出 | 成功，落盘文件 SHA `2d5e84b4…` **等于**被审成片 SHA |
| 子版本是否继承父审核 | 否：子任务 `reviewDesk=null`，批注/结论不跨版本继承 |
| 旧审核能否批准新批次 | 结构上不行：导出前校验 `SHA_MISMATCH` / `BATCH_MISMATCH`（`reviewDesk/index.mjs`），并有 `state.consistency.e2e.mjs` 覆盖 |

### 3.4 方案冻结与项目隔离

- 27 个带方案的正式任务中，`job.input.planSha256` 与方案记录 `planSha256` **27/27 一致**。
- 用 `PUT /api/plans/:id` 提交被篡改的 `plan`：返回成功但方案 SHA 与标题**均未改变**（版本不可改写）。
- 跨项目提交（A 项目引 B 项目剧本/方案）：400 `剧本版本不属于所选项目`。
- `GET /api/jobs?projectId=` 过滤后 6 条，全量 50 条。

### 3.5 模型配置（双供应商）

自动化测试"真实请求链路：两供应商三角色、请求体参数、任务快照、旧任务不漂移、最新重试留痕"通过（受控测试供应商，非云端真实付费模型），覆盖：模型名/地址/参数下发、任务快照固定、旧任务不随改配置漂移、Token 台账（未知记 unknown 不写 0）、密钥脱敏。

**没有**用云端两家真实供应商跑生成——这一步仍待用户决定（涉及费用与密钥）。

### 3.6 资产一致性

- 索引 28 条资产，其中 12 条可进生产；12 条交付文件与 registry 记录**逐文件 SHA 一致**，`changed_since_delivery=false`。
- 28 条中有 **2 条版本标签漂移**：`character/postman_eli@1`（实际 v2 bundle `422e06b8dad7`）、`expression/surprise_pop@1`（实际 v2 bundle `243d5a08fc46`）。内容一致、标签滞后，已在 `/api/resources` 显式标注，未改写已冻结的 `@1` 引用。

---

## 四、测试与部署

- Studio 测试：**184/184 通过**（原 179 + 新增 5 项几何校验）。
- 部署：备份（`VACUUM INTO` 一致性备份 + 配置 + 代码快照）→ 同步到稳定目录 `E:\抖音流水线\studio` → 重启容器 → 健康检查 → 历史数据回归。
- 回滚点：`.studio-runtime/backups/deploy-20261211-0200/`（含 `studio.sqlite`、`ops.sqlite`、`manifest.json`、`studio-code-before/`、`asset-index.before.json`）。
- 正式目录与候选分支代码：120 个文件逐字节一致。
- 部署后：9 个项目、50 个任务可读；历史成片（11s / 1920×1080）在浏览器里正常播放，无前端报错。
- 服务：Studio 8787 / Ops 8788 / Renderer 18767 / Review Runner 8791 / Director 17861 / Model 18080 / Asset 8101 / Video 8102 / n8n 5678 / TTS 5000 全部健康。

---

## 五、15 个问题逐条回答

1. **现在能不能真实用？** 能完成"人工方案 + 真实渲染 + 审片返工 + 通过导出"的完整闭环；但自由创作仍受引擎已验证能力限制（固定机位/close_up 1–2×、move/interact 等已核验动作，角色动作取决于描述符）。**尚未达到"任意剧情自由创作"。**

2. **之前差在哪？** 不在渲染内核，而在"装配与门禁"：工作台校验比引擎弱（假绿灯）、UI 断链（返工子版本无法确认生产）、中文数据进入 ASCII 契约。

3. **修了什么？** 见第二节 6 项，全部有复现路径与回归测试。

4. **没修什么？** 语义多模态评审仍是 `blocked`（未接视觉模型），艺术分 `null`；没有竖屏成片实测；没有云端双供应商真实生成。

5. **双供应商模型真的进导演请求了吗？** 受控测试供应商下已验证（参数、快照、遥测、脱敏），但未用真实云端供应商跑过。

6. **资产一致吗？** 内容一致（逐文件哈希对齐），2 条版本标签漂移已显式标注，未篡改冻结引用。

7. **方案会不会被偷偷改？** 27/27 任务哈希与方案一致；改写请求不改变方案内容与 SHA。

8. **审核能不能被绕过？** 不能：未审核禁止正式导出；旧审核/旧批次被 SHA、批次双校验挡住；草稿导出明确标 draft。

9. **部署到哪？** 稳定目录 `E:\抖音流水线`，不是临时 worktree；有备份与回滚点。

10. **测试多少？** 184/184。

11. **证据在哪？** `E:\抖音流水线\03_证据\sprint-03-mvp\`（`screenshots/`、`frames/`、`e2e-stage*.json`、`studio-tests-*.txt`、`parent-job.json`）。

12. **代码提交了吗？** 已提交到本地 `integ/sprint-03-mvp`；`git push` 因网络（GitHub 连接被重置）失败，见第六节。

13. **是谁做的？** 全部在本机真实执行，没有让用户在没看证据前先批准。

14. **下一步最该做什么？** ① 用真实云端双供应商跑一次 AI 方案，校准质量；② 接视觉模型把语义评审从 blocked 解封；③ 决定资产 v2 的正式升级路径（重冻 `@2` 引用）；④ 补竖屏成片验收。

15. **哪些必须用户拍板？** 花钱的模型调用、资产版本升级（会影响已冻结方案）、竖屏优先级、以及正式作品的人工审核结论（本轮只用测试身份审了测试项目，正式作品保持待审）。

---

## 六、Git 与遗留

- 分支：`integ/sprint-03-mvp`
- 代码提交：`57030645f87f6cff9940ada1ceb95651a4cb34b3` — `fix(sprint-03): 收口真实生产链路的四个阻断缺陷`
- 报告随后以一个 docs 提交追加，因此远端 tip 会再前进一格；核对方法见下。
- 推送：`32c733c..5703064  integ/sprint-03-mvp -> integ/sprint-03-mvp`，已成功。
- 远端核对：`git ls-remote origin integ/sprint-03-mvp` → `57030645f87f6cff9940ada1ceb95651a4cb34b3`，与本地 HEAD 一致。
- 网络情况如实记录：GitHub 直连（`github.com:443`）在本机被重置（`Recv failure: Connection was reset`），首次 `git push` 失败；随后改用**本机已存在的系统代理** `127.0.0.1:10808`（Windows Internet 设置里本来就开着的那一个，未新建、未改动配置）完成推送与 `ls-remote` 核对。

## 七、本轮没做但看得到的问题（不藏）

- 同一项目里从人工方案反复新建版本会累积多个"无父版本"的根版本，工作台会给"该版本没有父版本"的 warn；这是设计选择，不是错误，但版本树会变宽。
- 台词长度与镜时长不匹配时（第 2 句要 7.56s，只余 6.25s）生产会在 voice 阶段失败，报错清楚但**没有前置估算**，用户要改台词重试。
- `GET /api/jobs` 默认只回最近 100 条，没有分页。
