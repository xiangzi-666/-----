#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""grandma_mira — Sprint 01 等待者角色（逐像素绘制，非 AI 出图、非模板套用）。

契约对齐 pilot_scout / postman_eli：
  画布 32x32，脚底锚点 (16,31)，侧视朝右（可镜像），30fps。
  idle  4 姿势 8,8,8,8     = 32 帧（循环）
  wait  4 姿势 8,8,8,8     = 32 帧（循环，手搭凉棚眺望）
  react 6 姿势 3,3,3,3,4,4 = 20 帧（非循环，收到信的惊喜反应）

与邮差的区分：灰发髻 + 深红披肩 + 长裙 + 手杖，整体轮廓为"上窄下宽"，无帽。
统一比例：身高同为 29px（y3..y31），头高 9px（y4..y12 附近），脚底锚点行一致。
"""
import json
import os

from pixelstudio import Sprite

W, H = 32, 32
GROUND = 31
FOOT_X = 16

OUT   = "#141225"
SKIN0 = "#6b3a2e"
SKIN1 = "#a8603f"
SKIN2 = "#d18a5f"
SKIN3 = "#f0b98c"
HAIR0 = "#8a8f9c"   # 灰发暗
HAIR1 = "#c8ccd6"   # 灰发主
SHL0  = "#5c2333"   # 披肩暗（深红）
SHL1  = "#7a3040"   # 披肩主
SHL2  = "#9a4552"   # 披肩受光
DRS0  = "#1e3a3a"   # 裙暗（深青）
DRS1  = "#2e5550"   # 裙主
DRS2  = "#3f6e66"   # 裙受光
BOOT0 = "#100d15"
BOOT1 = "#4a3a2e"
CANE0 = "#3a2a1c"   # 手杖暗
CANE1 = "#6b543a"   # 手杖主

OUT_DIR = os.path.dirname(os.path.abspath(__file__))


# ---------------------------------------------------------------- primitives
def seg(s, x0, y0, x1, y1, w, c):
    x0, y0, x1, y1 = int(round(x0)), int(round(y0)), int(round(x1)), int(round(y1))
    n = max(abs(x1 - x0), abs(y1 - y0))
    if n == 0:
        s.rect(x0, y0, x0 + w - 1, y0, c)
        return
    for i in range(n + 1):
        x = round(x0 + (x1 - x0) * i / n)
        y = round(y0 + (y1 - y0) * i / n)
        s.rect(x, y, x + w - 1, y, c)


def draw_head(s, ox=0, oy=0):
    """侧视头 + 灰发髻。"""
    R = lambda x0, y0, x1, y1, c: s.rect(x0 + ox, y0 + oy, x1 + ox, y1 + oy, c)
    P = lambda x, y, c: s.px(x + ox, y + oy, c)
    R(13, 6, 18, 12, SKIN2)            # 脸（比邮差略低 1px，微驼背）
    R(13, 6, 14, 12, SKIN1)            # 后脑暗
    P(19, 9, SKIN3); P(20, 9, SKIN2)   # 鼻尖
    P(17, 8, OUT)                      # 眼
    P(16, 11, SKIN1)                   # 嘴角
    R(13, 4, 18, 5, HAIR1)             # 头发
    R(13, 4, 18, 4, HAIR0)
    P(17, 5, HAIR0)
    R(10, 2, 13, 5, HAIR1)             # 发髻（后上）
    R(10, 2, 13, 2, HAIR0)
    R(13, 6, 14, 6, HAIR1)             # 发际


def draw_shawl(s, ox=0, oy=0, lean=0):
    """披肩 + 肩线。"""
    R = lambda x0, y0, x1, y1, c: s.rect(x0 + ox + lean, y0 + oy, x1 + ox + lean, y1 + oy, c)
    P = lambda x, y, c: s.px(x + ox + lean, y + oy, c)
    R(11, 13, 18, 17, SHL1)
    R(11, 13, 12, 17, SHL0)
    R(17, 13, 18, 17, SHL2)
    P(13, 17, SHL0); P(15, 17, SHL0); P(16, 17, SHL0)   # 流苏
    P(18, 14, SHL2)


def draw_dress(s, ox=0, oy=0, lean=0):
    """长裙：上窄下宽，覆盖到脚踝上方。"""
    R = lambda x0, y0, x1, y1, c: s.rect(x0 + ox + lean, y0 + oy, x1 + ox + lean, y1 + oy, c)
    P = lambda x, y, c: s.px(x + ox + lean, y + oy, c)
    R(11, 18, 18, 27, DRS1)
    R(11, 18, 12, 27, DRS0)
    R(17, 18, 18, 27, DRS2)
    R(10, 26, 19, 28, DRS1)            # 裙摆外扩
    R(10, 26, 10, 28, DRS0)
    R(18, 26, 19, 28, DRS2)
    R(10, 28, 19, 28, DRS0)            # 裙摆底边
    P(14, 20, DRS0); P(14, 23, DRS0)   # 裙褶


def draw_feet(s, ox=0):
    P = lambda x, y, c: s.px(x + ox, y, c)
    R = lambda x0, y0, x1, y1, c: s.rect(x0 + ox, y0, x1 + ox, y1, c)
    R(12, 30, 14, 30, BOOT1); R(12, 31, 15, 31, BOOT0)   # 后脚
    R(16, 30, 18, 30, BOOT1); R(16, 31, 19, 31, BOOT0)   # 前脚


def draw_cane(s, ox=0, oy=0, tip_dx=0):
    """手杖：把手在胸前高度，杖尖落地（y=31）。"""
    P = lambda x, y, c: s.px(x + ox, y + oy, c)
    P(20, 17, CANE1); P(21, 17, CANE1)               # 把手
    for y in range(18, 31):
        x = 21 + (tip_dx * (y - 17)) // 14
        P(x, y, CANE0 if y > 24 else CANE1)
    P(21 + tip_dx, 31, CANE0)


def draw_far_arm(s, sh, hand):
    seg(s, sh[0], sh[1], hand[0], hand[1] - 2, 2, SHL0)
    s.rect(hand[0] - 1, hand[1] - 1, hand[0], hand[1], SKIN1)


def draw_near_arm(s, sh, hand, sleeve=SHL1):
    seg(s, sh[0], sh[1], hand[0], hand[1] - 2, 2, sleeve)
    s.rect(hand[0] - 1, hand[1] - 1, hand[0], hand[1], SKIN2)


# ---------------------------------------------------------------- poses
def draw_body(s, pose):
    bob, lean = pose["bob"], pose["lean"]
    draw_far_arm(s, (13, 14), pose["far_arm"])
    draw_cane(s, 0, 0, pose.get("cane", 0))
    draw_head(s, 0, bob)
    draw_shawl(s, 0, bob, lean)
    draw_dress(s, 0, bob, lean)
    draw_feet(s, 0)
    draw_near_arm(s, (17, 14 + bob), (pose["near_arm"][0] + lean, pose["near_arm"][1] + bob))


IDLE = [
    {"bob": 0, "lean": 0, "near_arm": (19, 19), "far_arm": (13, 19), "cane": 0},
    {"bob": 0, "lean": 0, "near_arm": (19, 19), "far_arm": (13, 19), "cane": 0},
    {"bob": -1, "lean": 0, "near_arm": (19, 18), "far_arm": (13, 18), "cane": 0},
    {"bob": 0, "lean": 0, "near_arm": (19, 19), "far_arm": (13, 19), "cane": 0},
]

# wait：手搭凉棚眺望（手抬到眉前），身体前倾 1px，手杖尖轻点
WAIT = [
    {"bob": 0, "lean": 1, "near_arm": (18, 7), "far_arm": (13, 19), "cane": 0},
    {"bob": 0, "lean": 1, "near_arm": (18, 7), "far_arm": (13, 19), "cane": 0},
    {"bob": -1, "lean": 1, "near_arm": (18, 6), "far_arm": (13, 18), "cane": 0},
    {"bob": 0, "lean": 1, "near_arm": (18, 7), "far_arm": (13, 19), "cane": 0},
]

# react：收到信的惊喜——后仰、双臂上扬，末帧回到 idle 首帧（干净衔接）
REACT = [
    {"bob": 0, "lean": -1, "near_arm": (18, 12), "far_arm": (12, 13), "cane": 0},
    {"bob": -1, "lean": -2, "near_arm": (17, 10), "far_arm": (11, 11), "cane": 0},
    {"bob": -1, "lean": -2, "near_arm": (17, 9), "far_arm": (11, 10), "cane": 0},
    {"bob": 0, "lean": -2, "near_arm": (18, 9), "far_arm": (11, 10), "cane": 0},
    {"bob": 0, "lean": -1, "near_arm": (18, 12), "far_arm": (12, 13), "cane": 0},
    {"bob": 0, "lean": 0, "near_arm": (19, 19), "far_arm": (13, 19), "cane": 0},
]


def build(name, poses, ms, out_dir):
    sp = Sprite(W, H)
    for i, pose in enumerate(poses):
        if i > 0:
            sp.add_frame(copy=False)
        sp.frame(i + 1)
        draw_body(sp, pose)
        sp.outline(OUT, where="outside")
        sp.set_duration(ms[i], frames=[i + 1])
    sp.tag(name, 1, len(poses), "forward")
    sheet = os.path.join(out_dir, "grandma_mira_%s_sheet.png" % name)
    sp.save_spritesheet(sheet, layout="horizontal", scale=1, padding=0,
                        json_path=sheet[:-4] + ".json", tag=name)
    sp.save_gif(os.path.join(out_dir, "grandma_mira_%s.gif" % name), scale=6, tag=name)
    sp.preview(os.path.join(out_dir, "qc_%s_preview.png" % name), scale=6, labels=True, cols=8)
    return sp


def main():
    out_dir = OUT_DIR
    sp_idle = build("idle", IDLE, [267, 267, 266, 267], out_dir)
    sp_wait = build("wait", WAIT, [267, 267, 266, 267], out_dir)
    sp_react = build("react", REACT, [100, 100, 100, 133, 133, 100], out_dir)

    sp_idle.frame(1)
    sp_idle.save_png(os.path.join(out_dir, "grandma_mira.png"))
    sp_idle.save_png(os.path.join(out_dir, "grandma_mira@8x.png"), scale=8)

    report = {"canvas": [W, H], "ground_row": GROUND, "foot_x": FOOT_X, "actions": {}}
    for name, sp in (("idle", sp_idle), ("wait", sp_wait), ("react", sp_react)):
        boxes = [sp.composite(i + 1).getbbox() for i in range(sp.n_frames)]
        report["actions"][name] = {
            "frames": sp.n_frames,
            "durations_ms": [f.duration for f in sp.frames],
            "bbox_per_frame": boxes,
        }
    with open(os.path.join(out_dir, "gen_measure.json"), "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
