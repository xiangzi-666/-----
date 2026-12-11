#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""sparkle_ring — Sprint 01 简单特效：信件微光闪烁（逐像素绘制）。

契约 kind=effect：
  画布 18x18，center 锚点 (9,9)。
  4 姿势星光闪烁循环（4,4,4,4 = 16 帧 @30fps），
  用于信件递交/收到时刻的点缀，无半透明像素，受光色离散分布。
"""
import json
import os

from pixelstudio import Sprite

W, H = 18, 18
S0 = "#a8d0e8"    # 星光淡
S1 = "#e8f2fa"    # 星光主
S2 = "#ffffff"    # 星光核
OUT = "#141225"

OUT_DIR = os.path.dirname(os.path.abspath(__file__))

# 4 个姿势的星光点集（中心对称布局，逐帧增强/减弱）
POSES = [
    [(9, 2), (2, 9), (16, 9), (9, 16)],
    [(9, 2), (2, 9), (16, 9), (9, 16), (5, 5), (13, 5), (5, 13), (13, 13)],
    [(9, 2), (2, 9), (16, 9), (9, 16), (5, 5), (13, 5), (5, 13), (13, 13), (9, 9)],
    [(2, 9), (16, 9), (5, 5), (13, 13)],
]


def draw(sp, pts):
    P = lambda x, y, c: sp.px(x, y, c)
    for x, y in pts:
        if (x, y) == (9, 9):
            P(x, y, S2)
            continue
        P(x, y, S1)
        P(x, y - 1, S0) if y - 1 >= 0 else None
        if (x, y) in ((9, 2), (2, 9), (16, 9), (9, 16)):
            P(x - 1, y, S0) if x - 1 >= 0 else None
            P(x + 1, y, S0) if x + 1 < W else None


def main():
    out_dir = OUT_DIR
    sp = Sprite(W, H)
    for i, pts in enumerate(POSES):
        if i > 0:
            sp.add_frame(copy=False)
        sp.frame(i + 1)
        draw(sp, pts)
        sp.set_duration(133, frames=[i + 1])
    sp.tag("loop", 1, 4, "forward")

    sheet = os.path.join(out_dir, "sparkle_ring_sheet.png")
    sp.save_spritesheet(sheet, layout="horizontal", scale=1, padding=0,
                        json_path=sheet[:-4] + ".json", tag="loop")
    sp.save_gif(os.path.join(out_dir, "sparkle_ring.gif"), scale=8, tag="loop")
    sp.frame(3)
    sp.save_png(os.path.join(out_dir, "sparkle_ring.png"))
    sp.save_png(os.path.join(out_dir, "sparkle_ring@8x.png"), scale=8)

    report = {
        "canvas": [W, H],
        "declared": {
            "anchor_center": [9, 9],
            "actions": {"loop": {"keyframes": 4, "durations_ms": [133] * 4}},
        },
    }
    with open(os.path.join(out_dir, "gen_measure.json"), "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
