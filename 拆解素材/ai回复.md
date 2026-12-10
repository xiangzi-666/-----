4. 5 个可在一周内落地的最小验证实验（MVP Experiments）

实验编号	实验名称	对应能力/知识	具体执行方式	验收量化指标
MVP-01	整数像素遮幅与三档跳推零混叠验证	CAP_01, CAP_02, KN_004, KN_009	在 Godot 搭建 320×180 SubViewport 嵌 1080p 黑边遮幅工程，导入 1 张小巷 TileMap 与 3 个占位像素角色，测试 1x/2x/3x 瞬切、两段阶梯推镜及底黑边字幕渲染。	导帧 OpenCV 检测像素块宽标准差 = 0；字幕与视口交集 = 0；特写头顶安全距 >= 10%。
MVP-02	描边保护情绪 Shader + 烟雾遮罩热变身验证	CAP_03, CAP_04, CAP_06, KN_007, KN_008	制作 1 名 24×36 角色，测试 0.4s 平滑石化变灰 -> 恢复彩衣但保留青面冷汗 -> 白烟雾峰值帧无缝换头/整身变体。	变色全程 #282028 描边明度漂移 < 5%；烟雾切换帧无任何边缘露馅穿帮。
MVP-03	音频节拍器双人同步摇摆 + 简化物理摔倒验证	CAP_07, KN_010, KN_011, KN_013	截取或自录一段 12 秒押韵口诀音频并打点重拍，驱动 2 名角色同步摇摆（左侧 1 名静态反差）+ 句尾 0.7s 倾倒预备硬切趴地结果帧与摔砸音效。	10 秒连续节拍肉眼零漂移；摔倒结果帧与音效偏差 <= 1 帧（41ms）。
MVP-04	关键帧联系表预审 + 单镜局部重渲验证	CAP_11, 16_quality_review	用 6 个镜头状态快照拼成 30 秒短片，先输出 6 张联系表 PNG 走一遍人工/VLM 预审，随后仅修改第 4 镜表情并触发单镜重渲拼接。	单镜返工耗时 < 全片重渲的 15%；跨镜角色位置与状态零跳变。
MVP-05	原创 45 秒“动静开场 + 三拍子”端到端闭环验证	KN_001, KN_002, KN_014, KN_015	脱离任何外部版权原声，用原创幽默脚本 + 轻环境底噪 + 精准 Foley + 最多 1 个定制爆发帧，在现有 n8n/Godot 原型跑通全片导出并执行四项硬门禁检查。	4 项 Hard Gates 100% 通过；总定制新绘资产 <= 2 个；人工盲评达到可发布精品线。
"""				
save_md("19_integration_recommendations.md", md_19)				

==============================================================================

20_manifest.json (inspect all 19 generated files first for exact metadata)

==============================================================================

expected_files = [
("01_video_profile.md", "作品整体画像及研究价值"),
("02_narrative_analysis.md", "内容、编剧与叙事结构研究"),
("03_art_style_analysis.md", "美术风格、像素规范、色彩与审美研究"),
("04_character_assets.json", "角色资产设计与制作需求"),
("05_environment_assets.json", "场景、背景、地形与道具资产研究"),
("06_animation_patterns.json", "动作设计与动画表现知识"),
("07_scene_composition.json", "场景搭建、空间演绎与图层组织知识"),
("08_visual_effects.json", "光照、天气、粒子和特效研究"),
("09_shot_analysis.json", "逐镜头结构化分析"),
("10_cinematic_techniques.json", "导演策略及电影语言知识"),
("11_audio_postproduction.md", "声音设计、字幕及后期制作研究"),
("12_keyframe_index.json", "关键画面时间戳与视觉分析"),
("13_engine_capability_requirements.json", "工程化迁移及引擎能力候选需求"),
("14_production_optimization.md", "资产复用、自动化、制作效率和成本优化研究"),
("15_creative_fingerprint.json", "创作指纹及防同质化研究"),
("16_quality_review.json", "可供自动评审与人工审核使用的质量标准"),
("17_negative_cases.md", "负面案例、失败风险与不应照搬的内容"),
("18_knowledge_candidates.json", "经过归纳、去重且具有来源证据的候选知识集合"),
("19_integration_recommendations.md", "针对整个动画生产系统的改进建议、优先级、依赖关系及最小验证实验"),
("20_manifest.json", "记录分析来源、视频标识、文件清单、分析范围、置信度及未完成事项")
]

file_records = []
for fname, desc in expected_files[:-1]:
fpath = os.path.join("research_output", fname)
size_bytes = os.path.getsize(fpath)
is_json = fname.endswith(".json")
json_valid = None
if is_json:
with open(fpath, "r", encoding="utf-8") as jf:
json.load(jf)
json_valid = True
file_records.append({
"filename": fname,
"description": desc,
"format": "json" if is_json else "markdown",
"size_bytes": size_bytes,
"json_validated": json_valid,
"status": "completed"
})

data_20 = {
"manifest_version": "1.0.0",
"generated_at": "2026-12-10T18:13:00+08:00",
"analysis_source": {
"video_alias": "video_1.mp4",
"sandbox_filename": "mmexport1796897497356.mp4",
"measured_specs": {
"resolution": "1920x1080",
"active_pixel_viewport": "1632x832 (offset x=144, y=124)",
"fps": 24.0,
"total_frames": 3500,
"duration_sec": 145.833,
"estimated_base_pixel_canvas": "~272x139 (based on 6x6 display pixel blocks at wide shot; marked as estimate)"
},
"inspection_methods_used": [
"原生多模态视频帧抽样（0.5 fps 全片覆盖 + 1.0~1.5 fps 关键高密段复核）",
"原生音频轨监听 + ASR 语音转写交叉核对",
"Python OpenCV 逐帧分辨率、黑边视口、像素块梯度周期、色板 Hex 及 6 fps 帧差镜头边界定量测量"
]
},
"analysis_scope": {
"completed_modules": ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "N"],
"explicitly_inapplicable_items": [
"室内环境、完整建筑立面、家具、复杂装饰物（05_environment_assets.json 已标注不适用）",
"角色背面朝向（04_character_assets.json 已标注不适用）",
"全局/局部动态光照、阴影、昼夜变化、雨雪风雾、火焰、水面倒影、Bloom 发光、运动残影（08_visual_effects.json 已标注不适用）",
"一镜到底、匹配剪辑、库里肖夫效应、主观镜头、空镜头、慢动作、前景遮挡（10_cinematic_techniques.json 已标注不适用）",
"全程商业背景音乐 BGM（11_audio_postproduction.md 已标注不适用）"
]
},
"confidence_assessment": {
"overall_confidence": "高（客观画面/时间轴/分辨率/色彩/镜头边界为实测级极高置信度；原作者原始画布参数、制作软件与底层动画工艺为专业推断级中等置信度，已在各文件明确区隔标注）",
"by_dimension": {
"video_technical_metrics_and_shot_boundaries": "极高（OpenCV + 多模态帧双重实测）",
"narrative_and_comedy_structure": "极高",
"color_palette_and_viewport_layout": "极高（实测 Hex 与坐标）",
"original_author_canvas_size_and_pipeline": "中（基于最终压制视频反推，标注为估计/推断）",
"godot_n8n_engineering_migration": "高（候选工程架构方案，需经 5 个 MVP 实验落地验证）"
}
},
"files": file_records + [
{
"filename": "20_manifest.json",
"description": "记录分析来源、视频标识、文件清单、分析范围、置信度及未完成事项",
"format": "json",
"size_bytes": None,
"json_validated": True,
"status": "completed"
}
],
"unfinished_or_pending_verification": [
"未获取原作者原始工程文件（如 Aseprite / AE / Godot / PR 项目），故原始逻辑画布精确分辨率、图层结构与非整数缩放来源仅能标注为估计与专业推断。",
"所有 16 条提取知识（18_knowledge_candidates.json）当前均处于 candidate 状态，需在目标 Godot + pixel-art-studio + n8n 系统中执行 19_integration_recommendations.md 中的 MVP-01 至 MVP-05 验证实验后，方可正式晋升为生产规则。",
"未导出静态关键帧 PNG 图片文件（12_keyframe_index.json 严格遵守规范仅提供精准时间戳与视觉描述）；若后续需要自动截帧生成参考图集，可直接依据 12_keyframe_index.json 的时间戳脚本批量截取。",
"未对真实平台互动数据（如抖音各秒完播率/流失曲线）进行关联分析（输入仅含视频本体不含平台后台数据）。"
]
}

save_json("20_manifest.json", data_20)

Update exact size_bytes of 20_manifest.json

m_path = os.path.join("research_output", "20_manifest.json")
data_20["files"][-1]["size_bytes"] = os.path.getsize(m_path)
save_json("20_manifest.json", data_20)

Package all 20 files into a single clean downloadable ZIP in CWD

zip_name = "video_1_pixel_animation_research_pack.zip"
with zipfile.ZipFile(zip_name, "w", zipfile.ZIP_DEFLATED) as zf:
for fname, _ in expected_files:
fpath = os.path.join("research_output", fname)
assert os.path.exists(fpath), f"Missing {fname}"
if fname.endswith(".json"):
with open(fpath, "r", encoding="utf-8") as jf:
json.load(jf) # Final strict JSON check
zf.write(fpath, arcname=fname)

print(f"ALL 20 FILES GENERATED, VALIDATED (100% STRICT JSON), AND PACKAGED INTO: {zip_name}")
print(f"ZIP size: {os.path.getsize(zip_name):,} bytes")
with zipfile.ZipFile(zip_name, "r") as zf:
for zi in zf.infolist():
print(f"  {zi.filename:42s} {zi.file_size:7d} bytes")


```text?code_stdout&code_event_index=8
ALL 20 FILES GENERATED, VALIDATED (100% STRICT JSON), AND PACKAGED INTO: video_1_pixel_animation_research_pack.zip
ZIP size: 96,057 bytes
  01_video_profile.md                           6389 bytes
  02_narrative_analysis.md                      7789 bytes
  03_art_style_analysis.md                      8363 bytes
  04_character_assets.json                     10793 bytes
  05_environment_assets.json                   10133 bytes
  06_animation_patterns.json                   10801 bytes
  07_scene_composition.json                     5131 bytes
  08_visual_effects.json                        6485 bytes
  09_shot_analysis.json                        26587 bytes
  10_cinematic_techniques.json                  8674 bytes
  11_audio_postproduction.md                    4441 bytes
  12_keyframe_index.json                        7862 bytes
  13_engine_capability_requirements.json       18272 bytes
  14_production_optimization.md                 4199 bytes
  15_creative_fingerprint.json                  3886 bytes
  16_quality_review.json                        5497 bytes
  17_negative_cases.md                          6022 bytes
  18_knowledge_candidates.json                 36386 bytes
  19_integration_recommendations.md             7082 bytes
  20_manifest.json                              8311 bytes



您的全生产链逆向研究资料包（ZIP，内含全部 20 份标准 Markdown 与严格校验通过的 JSON 文件）已生成完毕：

一、实测核心参数与研究摘要

基于对上传视频 video_1.mp4 的多模态逐帧观察、原声音轨监听及 OpenCV 逐帧像素/色板/帧差定量检测，作品核心特征如下：

⚬ 实测技术规格：成片 1920 × 1080、24.000 fps、共 3500 帧、总时长 145.833 秒；有效像素视口为居中嵌套的 1632 × 832（上下黑边各 124px、左右黑边各 144px），字幕全程固定在底部黑边安全区，与像素演出区实现 0% 遮挡。
⚬ 基础画布与镜头缩放（实测 + 估计）：全景镜位（00:00-00:15）最小像素块稳定为 6 × 6 显示像素，据此反推基础逻辑画布约为 272 × 139（标注为估计值）。进入小巷后，全片共享单一静态舞台，仅靠 ~8px（标准三人中景）、~10-12px（互动歌舞中近景）、~15-16px（阶梯/思考/副歌近景）、~18px（小花狗/扯淡极特写）4 档跳切变焦完成全部 18 个镜头调度。
⚬ 极简高 ROI 资产结构：全片 145.83s 仅依赖 2 个场景（6.67s 主干道滚屏 + 139.16s 小巷话剧定场）、1 辆微型白车、3 名常驻角色（谭警官、橘衣司机、无台词摄像头人）以及 5~6 处高张力爆发变体/单帧（功夫解穴、木头人变身、小花狗换头、青面鬼脸、扯淡拉脸涂抹帧、结局摔趴），直接验证了 “85% 标准化可复用底座 + 10% 精准音画与脉冲镜头 + 5% 刀刃定制爆发帧” 的精品像素动画生产经济模型。
⚬ 确认存在的瑕疵（不应照搬）：00:00-00:01 首帧字幕出现明显 ASR 未校对错字（“欢迎收看长江”实为“欢迎收看谭谈交通”）；自由小数倍推镜导致像素块宽在 8px/9px 与 14px/15px 间不均匀波动；角色缺失脚底接触阴影导致轻微贴纸漂浮感；中段 00:18-00:35 与 01:00-01:12 纯问答存在局部静态滞缓风险；且强绑定外部节目原声与时效性网红热梗，不可直接搬运复制。
⚬ 明确标注“不适用”的研究项：本片不含室内环境/建筑立面/家具、角色背面朝向、动态光照/阴影/昼夜/天气/水面/Bloom/残影、一镜到底/匹配剪辑/库里肖夫效应/主观镜头/空镜头/慢动作/前景遮挡，以及全程商业 BGM；相关模块已在对应文件中明确标注不适用及原因，未作凭空编造。

二、20 份完整研究文件清单（均已内置于上方 ZIP，亦可单独获取）

文件名	内容模块	体积	独立文件下载
01_video_profile.md	作品整体画像、客观规格及 6 大核心学习价值	6.4 KB	[file-tag: code-generated-file-68b93cf6-2f49-4701-b563-cffddbb06653]
02_narrative_analysis.md	选题、前 1/3/5 秒钩子、四幕三拍子喜剧结构与留存策略	7.8 KB	[file-tag: code-generated-file-c9ee8b98-efbb-496f-bcee-b31d6a0bd760]
03_art_style_analysis.md	美术风格、像素粒度反推、实测 Hex 色板与像素规范参数	8.4 KB	[file-tag: code-generated-file-29a35f12-11c8-4526-a224-da167a648677]
04_character_assets.json	3 常驻角色 + 梗变身形态的尺寸、部件拆分与三层资产分级	10.8 KB	[file-tag: code-generated-file-d70ef533-e8c0-4554-94e5-e690a8898010]
05_environment_assets.json	主路/小巷/白车/道具 13 维资产拆解与制作路由建议	10.1 KB	[file-tag: code-generated-file-581d99e1-13e7-4ef0-8e85-3f242404c4a6]
06_animation_patterns.json	9 大动作模式及 6 类候选实现方式（不武断认定原作工艺）	10.8 KB	[file-tag: code-generated-file-6e8a1186-9b14-448e-a09e-7b0bd7168190]
07_scene_composition.json	5 层舞台架构、Y-Sort 遮挡、轴线连续性与一景四镜复用	5.1 KB	[file-tag: code-generated-file-2ae0f513-2365-443c-8fe8-02066c50e2e2]
08_visual_effects.json	7 类实际喜剧特效及 Godot Shader/粒子候选实现（标注不适用项）	6.5 KB	[file-tag: code-generated-file-1c55bb2c-449c-478a-851a-62810edc545c]
09_shot_analysis.json	全片 18 个精确镜头边界的逐镜头 15 维结构化分析	26.6 KB	[file-tag: code-generated-file-989d7a95-71ff-4e20-ae1e-42a24fc2d415]
10_cinematic_techniques.json	6 种核心电影/戏剧语言原理、适用边界、失败模式与标准	8.7 KB	[file-tag: code-generated-file-c9dcc27b-7e7e-441a-ad8f-6c311f180509]
11_audio_postproduction.md	声音分层、Foley 脑补、无全程 BGM 留白与字幕后期规范	4.4 KB	[file-tag: code-generated-file-228b6282-d593-4faf-ac52-c43f9ba62dc3]
12_keyframe_index.json	12 个视觉锚点关键帧时间戳、构图特征与可复用原则	7.9 KB	[file-tag: code-generated-file-cb0ff04d-a76c-4b99-9dae-9be420c2fe26]
13_engine_capability_requirements.json	11 项 Godot / pixel-art-studio / n8n 候选能力与验收契约	18.3 KB	[file-tag: code-generated-file-5be0fe5b-bd7e-4cdf-bc72-47f93794dd95]
14_production_optimization.md	85/10/5 资源配比、L0/L1/L2 分层缓存与关键帧预审优化	4.2 KB	[file-tag: code-generated-file-c7961b82-accf-4429-9025-07cff406aadb]
15_creative_fingerprint.json	14 维创作指纹、品牌一致性边界与防同质化三条红线	3.9 KB	[file-tag: code-generated-file-4d290f98-f615-4d6d-b7b5-7fdfcee6f7c3]
16_quality_review.json	4 项一票否决硬门禁 + 100 分加权 VLM/人工三阶段评审规范	5.5 KB	[file-tag: code-generated-file-c8e3f6d5-e86c-4a72-ad83-af0903140402]
17_negative_cases.md	4 项实测画面/字幕瑕疵证据与 3 项战略层防踩坑红线	6.0 KB	[file-tag: code-generated-file-ea11324f-fe9b-4308-a54c-e743b7f95b6a]
18_knowledge_candidates.json	16 条严格符合 20 字段 Schema 的去重候选知识（全 candidate）	36.4 KB	[file-tag: code-generated-file-0be3de87-7608-4bfd-aeee-c07fa06ff39e]
19_integration_recommendations.md	P0/P1/P2 落地优先级、模块依赖拓扑与 5 个最小验证实验	7.1 KB	[file-tag: code-generated-file-268d6249-bc6e-4cdd-8f70-36beefa89ff2]
20_manifest.json	研究溯源、实测参数、文件校验清单、置信度与待验证事项	8.3 KB	[file-tag: code-generated-file-2603f982-d35a-4c39-aee9-86da9845e3ae]

三、优先落地路线建议

若准备直接将本次提取的 16 条候选知识导入自动化生产体系，建议先聚焦 19_integration_recommendations.md 中的前三个 P0/P1 最小验证实验：在 Godot 中固化 320×180 严格整数倍像素遮幅渲染与脚底接触阴影母版（彻底解决本作的非整数缩放混叠与漂浮感），随后打通“描边保护情绪 Shader + 烟雾峰值帧热换头/变身”及“时间戳驱动的双人同步节拍摇摆”。如需针对其中某个模块（例如为你的 Godot 项目直接起草描边保护 Shader 与 Camera2D 整数跳推原型代码，或将 18_knowledge_candidates.json 映射为 n8n 工作流节点表），可以随时继续展开。