#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""signpost_wood — Sprint 01 路牌道具（逐像素绘制，非 AI 出图）。

契约对齐 button_l（I1 试点）：
  画布 24x30，base_center 锚点 (12,29)。
  场景导视道具，牌面可双方向指路；状态变化由引擎 state_visuals 表达。
"""
import json
import os

from pixelstudio import Sprite

W, H = 24, 30
WD0 = "#4a361e"
WD1 = "#6b4e30"
WD2 = "#8a6a44"
WD3 = "#9a7a58"
BRD0 = "#7a5236"
BRD1 = "#9a6a44"
BRD2 = "#b08258"
TXT = "#3a2a1c"
OUT = "#141225"

OUT_DIR = os.path.dirname(os.path.abspath(__file__))


def draw():
    sp = Sprite(W, H)
    R = lambda x0, y0, x1, y1, c: sp.rect(x0, y0, x1, y1, c)
    P = lambda x, y, c: sp.px(x, y, c)
    # 立柱
    R(11, 10, 13, 28, WD1)
    R(11, 10, 11, 28, WD0)
    R(13, 10, 13, 28, WD2)
    R(9, 26, 15, 28, WD0)               # 柱脚埋土块
    # 上牌板（指右）
    R(4, 2, 20, 9, BRD1)
    R(20, 4, 23, 7, BRD2)               # 右指箭头
    P(22, 5, BRD1)
    R(4, 2, 20, 3, BRD2)
    R(4, 8, 20, 9, BRD0)
    for x in (8, 11, 14):               # 刻字短线
        R(x, 5, x + 2, 6, TXT)
    P(6, 5, TXT); P(6, 6, TXT)
    # 下牌板（指左）
    R(2, 13, 16, 20, BRD1)
    R(1, 15, 4, 18, BRD2)               # 左指箭头
    P(2, 16, BRD1)
    R(2, 13, 16, 14, BRD2)
    R(2, 19, 16, 20, BRD0)
    for x in (7, 10):                   # 刻字短线
        R(x, 16, x + 2, 17, TXT)
    P(13, 16, TXT); P(13, 17, TXT)
    # 钉子
    P(12, 3, WD3); P(12, 14, WD3)
    return sp


def main():
    out_dir = OUT_DIR
    sp = draw()
    sp.tag("prop", 1, 1, "forward")
    sp.save_png(os.path.join(out_dir, "signpost_wood.png"))
    sheet = os.path.join(out_dir, "signpost_wood_sheet.png")
    sp.save_spritesheet(sheet, layout="horizontal", scale=1, padding=0,
                        json_path=sheet[:-4] + ".json", tag="prop")
    sp.save_png(os.path.join(out_dir, "signpost_wood@8x.png"), scale=8)

    report = {
        "canvas": [W, H],
        "declared": {
            "anchor_base_center": [12, 29],
            "bounds": {"left": -11, "top": -27, "right": 11, "bottom": 0},
        },
    }
    with open(os.path.join(out_dir, "gen_measure.json"), "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
