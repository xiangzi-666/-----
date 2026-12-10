#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""letter_env — Sprint 01 信件道具（逐像素绘制，非 AI 出图）。

契约对齐 button_l（I1 试点）：
  画布 14x10，base_center 锚点 (7,9)（最低不透明行 9，底边中点 x=7）。
  单帧图集（引擎 sprite_prop 只取 textures[0]；状态变化由引擎 state_visuals
  的 tint/offset_y 表达，描述符按契约声明 states 供导演侧使用）。
  《最后一封信》递交动作的目标物；也可平放在桌上/地上。
"""
import json
import os

from pixelstudio import Sprite

W, H = 14, 10
PAP0 = "#b8b0a0"   # 信纸暗
PAP1 = "#f2ecd9"   # 信纸主
PAP2 = "#faf6ea"   # 受光
FLD  = "#c8c0b0"   # 折线
WAX  = "#a04848"   # 火漆
OUT  = "#141225"

OUT_DIR = os.path.dirname(os.path.abspath(__file__))


def draw():
    sp = Sprite(W, H)
    sp.rect(1, 2, 12, 8, PAP1)
    sp.rect(1, 2, 12, 3, PAP2)          # 顶边受光
    sp.rect(1, 8, 12, 8, PAP0)          # 底边暗
    # 信封盖折线（V 形）
    for i in range(6):
        sp.px(2 + i, 3 + i // 2, FLD)
        sp.px(11 - i, 3 + i // 2, FLD)
    sp.rect(6, 5, 7, 6, WAX)            # 火漆印
    sp.px(6, 5, "#c86060")
    return sp


def main():
    out_dir = OUT_DIR
    sp = draw()
    sp.tag("prop", 1, 1, "forward")
    sp.save_png(os.path.join(out_dir, "letter_env.png"))
    sheet = os.path.join(out_dir, "letter_env_sheet.png")
    sp.save_spritesheet(sheet, layout="horizontal", scale=1, padding=0,
                        json_path=sheet[:-4] + ".json", tag="prop")
    sp.save_png(os.path.join(out_dir, "letter_env@8x.png"), scale=8)

    report = {
        "canvas": [W, H],
        "declared": {
            "anchor_base_center": [7, 9],
            "bounds": {"left": -6, "top": -7, "right": 6, "bottom": 0},
        },
    }
    with open(os.path.join(out_dir, "gen_measure.json"), "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
