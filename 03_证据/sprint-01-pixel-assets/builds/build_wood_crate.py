#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""wood_crate — Sprint 01 木箱道具（逐像素绘制，非 AI 出图）。

契约对齐 button_l（I1 试点）：
  画布 22x18，base_center 锚点 (11,17)。
  可堆叠/可坐/可放物；交付后由 measure 实测 bounds。
"""
import json
import os

from pixelstudio import Sprite

W, H = 22, 18
WD0 = "#4a361e"
WD1 = "#6b4e30"
WD2 = "#8a6a44"
WD3 = "#9a7a58"
BD0 = "#5a4128"
BD1 = "#7a5a38"
OUT = "#141225"

OUT_DIR = os.path.dirname(os.path.abspath(__file__))


def draw():
    sp = Sprite(W, H)
    R = lambda x0, y0, x1, y1, c: sp.rect(x0, y0, x1, y1, c)
    P = lambda x, y, c: sp.px(x, y, c)
    R(1, 2, 20, 16, WD1)                # 箱体
    R(1, 2, 20, 4, WD3)                 # 顶面受光
    R(1, 15, 20, 16, WD0)               # 底部暗
    R(1, 2, 2, 16, WD0)                 # 左侧暗
    R(19, 2, 20, 16, BD1)               # 右侧棱
    R(3, 6, 18, 7, BD1)                 # 横板条缝
    R(3, 11, 18, 12, BD1)
    R(9, 2, 11, 16, BD0)                # 竖板条
    P(5, 9, WD2); P(15, 9, WD2)         # 木纹节疤
    R(2, 3, 3, 4, WD2)                  # 角部高光
    return sp


def main():
    out_dir = OUT_DIR
    sp = draw()
    sp.tag("prop", 1, 1, "forward")
    sp.save_png(os.path.join(out_dir, "wood_crate.png"))
    sheet = os.path.join(out_dir, "wood_crate_sheet.png")
    sp.save_spritesheet(sheet, layout="horizontal", scale=1, padding=0,
                        json_path=sheet[:-4] + ".json", tag="prop")
    sp.save_png(os.path.join(out_dir, "wood_crate@8x.png"), scale=8)

    report = {
        "canvas": [W, H],
        "declared": {
            "anchor_base_center": [11, 17],
            "bounds": {"left": -10, "top": -15, "right": 10, "bottom": 0},
        },
    }
    with open(os.path.join(out_dir, "gen_measure.json"), "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
