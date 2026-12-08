# 《黄昏信号 · 独立验收 v1》视觉方案

> 任务：`task-mxeg7fwf-7f3261` · 作品：`qa-independent-20261208` · 执行器：`api`
> 状态：draft · 生成时间：2026-12-08T08:42:05.695Z
> Codex thread：`qwen3-4b-instruct#549ddcf2`

## Logline

检修员想要激活信号灯，而平台环境是其行动的见证者；信号灯由暗转亮，是唯一可验证的成功标志。

## 视觉主张

叙事主张：检修员执行关键操作，信号灯亮起是成功结果；视觉方法：通过角色走位、按压、灯亮三阶段清晰展示，每阶段有明确可观察事件，无多余动作或情绪表达。

## 叙事节拍

### beat-01 · 建立角色存在与平台空间关系（张力 2/10）

检修员从画面左侧走上平台，抵达控制柱前。

### beat-02 · 完成关键交互，验证操作成功（张力 8/10）

检修员按下按钮，信号灯由暗转亮，状态变化可被观众直接观察。

### beat-03 · 确认操作稳定，完成叙事闭环（张力 5/10）

检修员退后一步，确认灯稳定后转身离开，全景展示灯亮。

## 场景与调度

### platform_dusk · platform_dusk

- 戏剧目的：作为检修操作的唯一见证空间，提供距离参照和事件发生背景。
- 调度：horizontal
- 角色：character/pilot_scout@1 | role=检修员 | actions=idle,walk,press_stand
- 道具：prop/button_l@1 | role=控制柱 | points=button_L:press:left

## 镜头意图

### shot-01 · platform_dusk

- medium-wide / eye-level / 35mm / fixed / 5s
- 画面：检修员从画面左侧（x=8）走向平台中央，角色在画面中逐渐显现，平台边缘与右侧灯柱作为空间参照。
- 表演：pilot_scout：idle 18帧（面右）→ walk 180帧（至 x=140）→ idle 18帧（面右）
- 动机：建立角色进入画面，展示平台空间与初始位置，让观众理解角色在做什么。
- 转场：cut

### shot-02 · platform_dusk

- medium / eye-level / 45mm / fixed / 8s
- 画面：检修员站在控制柱前，按下按钮，信号灯由暗转亮，画面聚焦于按钮与灯，突出交互事件。
- 表演：pilot_scout：walk 180帧（至 x=200）→ press_stand 26帧（按压，接触帧8）→ idle 18帧（面右）；prop/button_l：signal=off → signal=on
- 动机：聚焦关键交互，让观众直接看到信号灯亮起，是唯一可验证的事件。
- 转场：cut

### shot-03 · platform_dusk

- medium-wide / eye-level / 35mm / fixed / 5s
- 画面：检修员退后一步，画面恢复全景，信号灯持续亮起，观众看到操作结果。
- 表演：pilot_scout：walk 180帧（退后至 x=140）→ idle 18帧（面右）
- 动机：恢复全景，让观众看到信号灯亮起，完成叙事闭环。
- 转场：cut

## 声音设计

- v0.1 仅标注不渲染

## 风险与待确认

- 按压动作的接触帧（contactFrame=8）由 resolver 解算，未手动指定，需确保在预演中可被正确渲染。
