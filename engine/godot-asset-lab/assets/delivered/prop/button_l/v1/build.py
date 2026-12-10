#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""prop/button_L — I1 按钮道具（逐像素绘制）。

画布 16x24，锚点 base_center = (8,23)（底座底面中心，落在地面上）。
press 交互点 = 按钮帽中心 (8,8)，相对锚点 (0,-15)：帽心离地 15px，
与角色手套心同高（角色画布 32x32、脚底行 31，手套心 y=16 → 离地 15px）。

配色与角色同族：暗青金属柱 + 琥珀按钮帽。
"""
import json
import os

from pixelstudio import Sprite

W, H = 16, 24
ANCHOR = (8, 23)          # base_center
CAP_CENTER = (8, 8)       # press 交互点（画布坐标）

OUT   = "#141225"
IRON0 = "#1b2429"
IRON1 = "#2b3a42"
IRON2 = "#3d525c"
IRON3 = "#5c7480"
MET   = "#c9d6d6"
CAP0  = "#7a2418"
CAP1  = "#d24a32"
CAP2  = "#f07050"
CAP3  = "#f7a888"
GLOW  = "#ffd88a"

OUT_DIR = os.environ.get("PILOT_OUT") or os.path.dirname(os.path.abspath(__file__))


def draw(s):
    ax, ay = ANCHOR
    cx, cy = CAP_CENTER

    # 底座（3 行，带斜面与鞋跟倒角）
    s.rect(2, ay - 2, 14, ay, IRON1)
    s.rect(2, ay - 2, 14, ay - 2, IRON2)
    s.rect(2, ay, 14, ay, IRON0)
    s.rect(3, ay - 1, 13, ay - 1, IRON2)
    s.px(3, ay - 2, MET)                     # 底座螺栓
    s.px(13, ay - 2, MET)

    # 立柱
    s.rect(6, 12, 10, ay - 3, IRON1)
    s.rect(6, 12, 6, ay - 3, IRON2)          # 受光面
    s.rect(10, 12, 10, ay - 3, IRON0)        # 背光面
    s.px(8, 16, IRON0)                       # 铆钉
    s.px(8, 19, IRON0)

    # 护圈
    s.rect(3, 10, 13, 12, IRON2)
    s.rect(3, 10, 13, 10, IRON3)
    s.rect(4, 11, 12, 12, IRON1)
    s.rect(4, 12, 12, 12, IRON0)
    s.px(4, 11, MET)
    s.px(12, 11, MET)
    s.px(8, 12, GLOW)                        # 待机指示灯

    # 按钮帽（7x4 圆顶，中心 = (8,8)）
    s.rect(cx - 3, cy, cx + 3, cy + 2, CAP1)
    s.rect(cx - 3, cy + 2, cx + 3, cy + 2, CAP0)
    s.rect(cx - 2, cy - 1, cx + 2, cy, CAP2)
    s.rect(cx - 1, cy - 1, cx + 1, cy - 1, CAP3)
    s.px(cx - 3, cy, CAP0)
    s.px(cx + 3, cy, CAP0)
    s.px(cx - 3, cy + 1, CAP0)
    s.px(cx + 3, cy + 1, CAP0)
    s.px(cx - 2, cy + 1, CAP2)               # 帽体反光
    s.px(cx - 1, cy + 1, CAP3)


def main():
    out = OUT_DIR
    s = Sprite(W, H)
    draw(s)
    s.outline(OUT, where="outside")
    s.frame(1)
    s.set_duration(1000, frames=[1])
    s.tag("button_idle", 1, 1, "forward")
    s.save_png(os.path.join(out, "button_l.png"))
    s.save_png(os.path.join(out, "button_l@8x.png"), scale=8)
    s.save_spritesheet(os.path.join(out, "button_l_sheet.png"), layout="horizontal",
                       scale=1, padding=0, json_path=os.path.join(out, "button_l_sheet.json"),
                       tag="button_idle")
    s.preview(os.path.join(out, "qc_button_l_preview.png"), scale=10, labels=False, cols=1)

    im = s.composite(1)
    print("bbox", im.getbbox(), "size", im.size)


if __name__ == "__main__":
    main()
