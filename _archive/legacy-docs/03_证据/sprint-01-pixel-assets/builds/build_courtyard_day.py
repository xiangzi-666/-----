#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""courtyard_day — Sprint 01 室外院落场景（逐像素绘制，非 AI 出图）。

契约对齐 platform_dusk（I1 试点）：
  画布 320x180（16:9 横屏），top_left 锚点，单张扁平 PNG（引擎 stage 为单图 + backdrop 色）。
  前中后景在同一张图内纵深布局：天空/远山（后）→ 房屋/树/围栏（中）→ 草地/小路/花（前）。
  地面活动线 ground_y = 139（设计值，交付后由 measure 实测校验）。
  阻挡物（站在地面活动线上的立体物）：左/右围栏段、树干、邮箱。
  房屋门窗为背景绘制，角色从房前走过（不设阻挡）。
"""
import json
import os

from pixelstudio import Sprite

W, H = 320, 180
GROUND = 139

SKY0 = "#7fb4d8"
SKY1 = "#93c4e2"
SKY2 = "#a8d0e8"
SUN  = "#f7e08a"
SUN2 = "#f2c84a"
CLD  = "#f2f4f0"
CLD2 = "#d8e2e8"
HILL = "#5a8a6a"
HILL2= "#6e9e7a"
WALL = "#c8b08a"
WALL2= "#b8a078"
ROOF = "#8a4a3a"
ROOF2= "#7a3e30"
DOOR = "#4a3526"
DOOR2= "#5a4530"
WINF = "#6a4a32"
WIN0 = "#3a6a8a"
WIN1 = "#7fb4d8"
CHIM = "#8a6a5a"
FEN0 = "#7a6a52"
FEN1 = "#9a8a72"
FEN2 = "#a89a80"
GRS0 = "#3e6330"
GRS1 = "#4e7c3e"
GRS2 = "#5e8c48"
GRS3 = "#6a9552"
PAT0 = "#a08a5e"
PAT1 = "#b09a6a"
TRK0 = "#4a361e"
TRK1 = "#5a4128"
TRK2 = "#6b543a"
CAN0 = "#2e5230"
CAN1 = "#3e6e3a"
CAN2 = "#58914a"
CAN3 = "#6ea85a"
MBX0 = "#2e4468"
MBX1 = "#3a5a8a"
MBX2 = "#4a6e9e"
FLO0 = "#c85050"
FLO1 = "#e8d24a"
FLO2 = "#d878b0"

OUT_DIR = os.path.dirname(os.path.abspath(__file__))


def draw():
    sp = Sprite(W, H)
    R = lambda x0, y0, x1, y1, c: sp.rect(x0, y0, x1, y1, c)
    P = lambda x, y, c: sp.px(x, y, c)

    # ---- 后景：天空（3 段平涂色带，不用渐变半透明）
    R(0, 0, 319, 40, SKY0)
    R(0, 41, 319, 75, SKY1)
    R(0, 76, 319, 104, SKY2)
    # 太阳 + 光晕（离散像素光晕，无半透明）
    R(268, 16, 281, 29, SUN)
    R(270, 18, 279, 27, SUN2)
    for x, y in ((266, 22), (283, 22), (274, 12), (274, 33), (267, 15), (282, 30)):
        P(x, y, SUN)
    # 云（两朵，块状像素云）
    R(40, 30, 78, 38, CLD)
    R(50, 26, 66, 30, CLD)
    R(44, 34, 70, 40, CLD2)
    R(200, 50, 232, 57, CLD)
    R(208, 47, 222, 50, CLD)
    R(204, 55, 226, 59, CLD2)
    # 远山
    for i in range(105 - 90):
        y = 90 + i
        w = 200 - i * 10
        x0 = 20 + i * 4
        R(max(0, x0), y, min(319, x0 + w), y, HILL)
    R(220, 92, 319, 96, HILL2)
    R(240, 90, 300, 91, HILL2)
    # 远景草地带（填满山脚到地面活动线之间的整行，避免透明区）
    R(0, 97, 319, 138, GRS0)
    R(0, 97, 319, 99, HILL2)             # 草地远缘受光
    for x, y in ((30, 106), (110, 112), (150, 104), (250, 110), (300, 120),
                 (60, 126), (170, 122), (210, 132), (130, 134), (20, 134)):
        P(x, y, "#4a7338")

    # ---- 中景：房屋（右后方，背景绘制不阻挡）
    R(180, 70, 290, 138, WALL)
    R(180, 70, 290, 78, WALL2)           # 墙面上部暗带
    for y in range(82, 138, 12):         # 木板横缝
        R(180, y, 290, y, WALL2)
    R(176, 58, 294, 72, ROOF)            # 屋顶
    R(176, 58, 294, 62, ROOF2)
    R(170, 66, 180, 74, ROOF2)           # 屋檐左探
    R(290, 66, 296, 74, ROOF2)           # 屋檐右探
    R(198, 40, 212, 60, CHIM)            # 烟囱
    R(196, 38, 214, 41, CHIM)
    R(226, 102, 244, 138, DOOR)          # 门
    R(226, 102, 244, 104, DOOR2)
    R(242, 118, 243, 120, "#d9a13c")     # 门把
    R(228, 104, 231, 107, DOOR2)         # 门上气窗
    R(256, 86, 276, 106, WINF)           # 窗框
    R(258, 88, 274, 104, WIN0)
    R(258, 88, 274, 96, WIN1)            # 玻璃反光
    R(265, 88, 266, 104, WINF)           # 窗棂
    R(258, 96, 274, 96, WINF)
    R(254, 106, 278, 108, WINF)          # 窗台

    # ---- 中景：树（左侧）
    R(72, 96, 86, 138, TRK1)             # 树干
    R(72, 96, 74, 138, TRK0)
    R(84, 96, 86, 138, TRK2)
    P(76, 110, TRK0); P(80, 122, TRK2); P(78, 130, TRK0)
    # 树冠（三层色块 + 受光斑点）
    R(52, 56, 106, 96, CAN1)
    R(60, 46, 96, 56, CAN1)
    R(52, 56, 60, 96, CAN0)
    R(96, 56, 106, 96, CAN0)
    R(60, 46, 96, 50, CAN2)
    for x, y in ((70, 60), (84, 54), (66, 74), (90, 70), (78, 66), (62, 88), (94, 86), (76, 82)):
        P(x, y, CAN2); P(x + 1, y, CAN3)
    # 树枝
    R(88, 88, 96, 92, TRK1)
    R(64, 90, 70, 94, TRK0)

    # ---- 中景：围栏（左右两段，阻挡）
    for x0, x1 in ((0, 58), (294, 319)):
        R(x0, 118, x1, 139, FEN1)                     # 栏板
        R(x0, 118, x1, 119, FEN2)
        R(x0, 130, x1, 130, FEN0)
        for px in range(x0 + 4, x1, 12):              # 立柱
            R(px, 112, px + 3, 139, FEN1)
            R(px, 112, px + 3, 113, FEN2)
            P(px + 3, 114, FEN0)
        R(x0, 108, x1, 110, FEN1)                     # 上压条
        R(x0, 108, x1, 108, FEN2)

    # ---- 中景：邮箱（右侧围栏前，阻挡）
    R(300, 112, 303, 138, TRK1)           # 邮箱立柱
    R(300, 112, 300, 138, TRK0)
    R(292, 100, 312, 114, MBX1)           # 箱体
    R(292, 100, 312, 102, MBX2)
    R(292, 112, 312, 114, MBX0)
    R(294, 96, 296, 100, MBX0)            # 旗杆（立起=有信）
    R(294, 94, 300, 96, FLO0)

    # ---- 前景：草地 + 小路 + 花
    R(0, 139, 319, 179, GRS1)
    R(0, 139, 319, 141, GRS3)             # 受光草边
    R(0, 176, 319, 179, GRS0)             # 底部暗
    for x, y in ((14, 148), (32, 162), (55, 152), (90, 170), (120, 148), (150, 166),
                 (190, 152), (230, 170), (260, 150), (300, 164), (108, 158), (172, 172)):
        P(x, y, GRS2); P(x + 1, y, GRS3)
    # 小路（横向，穿过草地）
    R(0, 152, 319, 164, PAT1)
    R(0, 152, 319, 153, "#c2ac7a")
    R(0, 163, 319, 164, PAT0)
    for x in (24, 68, 112, 160, 204, 252, 296):
        R(x, 155 + (x % 6), x + 6, 156 + (x % 6), PAT0)
    # 花（离散像素花，不与路重叠）
    for x, c in ((20, FLO0), (46, FLO1), (86, FLO2), (126, FLO0), (176, FLO1),
                 (226, FLO2), (272, FLO0), (306, FLO1)):
        y = 145 if x < 160 else 170
        P(x, y, c); P(x, y - 1, c); P(x + 1, y, c); P(x, y + 1, "#3e6330")
    return sp


def main():
    out_dir = OUT_DIR
    sp = draw()
    sp.tag("scene", 1, 1, "forward")
    sp.save_png(os.path.join(out_dir, "courtyard_day.png"))
    sheet = os.path.join(out_dir, "courtyard_day_sheet.png")
    sp.save_spritesheet(sheet, layout="horizontal", scale=1, padding=0,
                        json_path=sheet[:-4] + ".json", tag="scene")
    sp.save_png(os.path.join(out_dir, "courtyard_day@2x.png"), scale=2)

    # 供 measure 校验的声明（设计值；交付 PNG 实测以 measure 为准）
    report = {
        "canvas": [W, H],
        "declared": {
            "ground_y": GROUND,
            "walk_bounds": {"left": 8, "right": 288},
            "obstacles": [
                {"id": "fence_left", "rect": [0, 112, 58, 139], "blocking": True},
                {"id": "tree_trunk", "rect": [72, 96, 86, 139], "blocking": True},
                {"id": "mailbox", "rect": [292, 94, 312, 139], "blocking": True},
                {"id": "fence_right", "rect": [294, 108, 319, 139], "blocking": True},
            ],
        },
        "notes": "房屋/门窗/树冠为背景绘制，不设阻挡；角色从房前草地活动线 y=139 行走。",
    }
    with open(os.path.join(out_dir, "gen_measure.json"), "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
