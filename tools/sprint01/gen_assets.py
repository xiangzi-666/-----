# -*- coding: utf-8 -*-
"""sprint-01 资产生成器：确定性生成占位像素资产 + 描述符 + sha256 清单。

生成内容（全部为 sprint-01 占位资产，供资产 AI 后续替换，路径不变）：
  scene/yard_day        320x180 室外庭院（白天，房/树/栅栏/小路）
  scene/room_interior   320x180 室内（墙/窗/桌/地毯）
  prop/letter           10x8 信件（1 帧）
  prop/fg_fence         320x24 前景栅栏条（透明背景，用于前景遮挡实验）
  character/hero_knight 描述符（复用 delivered 的 hero_knight idle 图集 +
                        action/knight_walk 行走图集，bounds 逐像素实测）

运行：
  E:\\AnimationLab\\.venv-contracts\\Scripts\\python.exe gen_assets.py
"""
import hashlib
import json
import os
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.normpath(os.path.join(ROOT, "..", "..", "engine", "godot-asset-lab"))
ASSETS = os.path.join(PROJECT, "assets", "sprint01")
DELIVERED = os.path.join(PROJECT, "assets", "delivered")


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def write_json(path, doc):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(doc, f, ensure_ascii=False, indent=2)
        f.write("\n")


def sheet_json(name, w, h, durations=None):
    frames = [{
        "filename": "frame_%d" % i,
        "frame": {"x": 0, "y": 0, "w": w, "h": h},
        "rotated": False,
        "trimmed": False,
        "spriteSourceSize": {"x": 0, "y": 0, "w": w, "h": h},
        "sourceSize": {"w": w, "h": h},
        "duration": (durations[i] if durations else 100),
    } for i in range(1)]
    return {
        "frames": frames,
        "meta": {
            "app": "sprint01-gen", "version": "1.0.0", "image": name,
            "format": "RGBA8888", "size": {"w": w, "h": h}, "scale": "1",
            "frameTags": [],
        },
    }


# ---------------------------------------------------------------------------
# 场景：室外庭院 yard_day 320x180
# ---------------------------------------------------------------------------
def draw_yard():
    img = Image.new("RGBA", (320, 180), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # 天空（横带）
    d.rectangle([0, 0, 319, 39], fill=(143, 199, 232, 255))
    d.rectangle([0, 40, 319, 79], fill=(151, 207, 236, 255))
    d.rectangle([0, 80, 319, 99], fill=(160, 214, 240, 255))
    # 太阳
    d.ellipse([262, 16, 286, 40], fill=(250, 236, 160, 255))
    d.ellipse([266, 20, 282, 36], fill=(255, 246, 190, 255))
    # 云
    d.rectangle([30, 26, 78, 34], fill=(235, 244, 250, 255))
    d.rectangle([40, 20, 66, 26], fill=(235, 244, 250, 255))
    d.rectangle([190, 40, 230, 46], fill=(235, 244, 250, 255))
    # 远山
    d.rectangle([0, 100, 319, 115], fill=(122, 168, 106, 255))
    d.rectangle([0, 96, 60, 104], fill=(110, 156, 96, 255))
    d.rectangle([90, 92, 170, 104], fill=(110, 156, 96, 255))
    d.rectangle([210, 94, 300, 104], fill=(110, 156, 96, 255))
    # 房子（左后）
    d.rectangle([16, 62, 96, 116], fill=(200, 176, 138, 255))          # 墙
    d.polygon([(10, 64), (56, 40), (102, 64)], fill=(138, 74, 58, 255))  # 顶
    d.rectangle([16, 62, 96, 66], fill=(160, 92, 70, 255))
    d.rectangle([44, 92, 62, 116], fill=(106, 74, 42, 255))            # 门
    d.rectangle([58, 103, 61, 106], fill=(220, 200, 120, 255))         # 门把
    d.rectangle([72, 76, 88, 90], fill=(150, 200, 230, 255))           # 窗
    d.rectangle([72, 76, 88, 78], fill=(74, 58, 42, 255))
    d.rectangle([72, 88, 88, 90], fill=(74, 58, 42, 255))
    d.rectangle([79, 76, 81, 90], fill=(74, 58, 42, 255))
    # 树（中景，遮挡物）
    d.rectangle([50, 102, 62, 139], fill=(106, 74, 42, 255))           # 树干
    d.ellipse([26, 58, 88, 112], fill=(74, 122, 58, 255))              # 冠
    d.ellipse([36, 50, 76, 84], fill=(86, 138, 66, 255))
    # 草地
    d.rectangle([0, 116, 319, 131], fill=(94, 140, 72, 255))
    d.rectangle([0, 132, 319, 180], fill=(88, 132, 66, 255))
    # 土路（行走线 y=139 穿过路带）
    d.rectangle([0, 133, 319, 146], fill=(176, 148, 104, 255))
    d.rectangle([0, 133, 319, 134], fill=(190, 162, 118, 255))
    d.rectangle([0, 145, 319, 146], fill=(160, 134, 92, 255))
    for x in range(8, 320, 24):                                        # 路面碎石
        d.rectangle([x, 138, x + 5, 139], fill=(160, 134, 92, 255))
    # 草丛点缀
    for x, y in [(14, 128), (110, 124), (180, 127), (250, 125), (300, 128)]:
        d.rectangle([x, y, x + 3, y + 3], fill=(110, 158, 82, 255))
    # 右侧栅栏（背景）
    for x in range(292, 320, 8):
        d.rectangle([x, 118, x + 2, 139], fill=(122, 90, 58, 255))
    d.rectangle([290, 122, 319, 124], fill=(138, 104, 68, 255))
    d.rectangle([290, 132, 319, 134], fill=(138, 104, 68, 255))
    return img


# ---------------------------------------------------------------------------
# 场景：室内 room_interior 320x180
# ---------------------------------------------------------------------------
def draw_room():
    img = Image.new("RGBA", (320, 180), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # 墙
    d.rectangle([0, 0, 319, 119], fill=(122, 106, 88, 255))
    d.rectangle([0, 96, 319, 119], fill=(90, 74, 60, 255))             # 墙裙
    d.rectangle([0, 96, 319, 98], fill=(70, 56, 46, 255))
    # 窗（左）
    d.rectangle([36, 26, 92, 82], fill=(74, 58, 42, 255))
    d.rectangle([40, 30, 88, 78], fill=(168, 216, 232, 255))
    d.rectangle([40, 30, 88, 44], fill=(143, 199, 232, 255))
    d.rectangle([62, 30, 66, 78], fill=(74, 58, 42, 255))
    d.rectangle([40, 52, 88, 56], fill=(74, 58, 42, 255))
    # 挂画（右墙上）
    d.rectangle([150, 40, 190, 70], fill=(74, 58, 42, 255))
    d.rectangle([153, 43, 187, 67], fill=(196, 178, 140, 255))
    d.rectangle([160, 52, 180, 64], fill=(110, 140, 96, 255))
    # 地板
    d.rectangle([0, 120, 319, 180], fill=(138, 106, 74, 255))
    for y in range(126, 180, 12):
        d.rectangle([0, y, 319, y + 1], fill=(112, 84, 58, 255))
    for x in range(30, 320, 60):
        d.rectangle([x, 120, x + 1, 180], fill=(112, 84, 58, 255))
    # 地毯
    d.ellipse([120, 140, 300, 172], fill=(138, 74, 74, 255))
    d.ellipse([132, 146, 288, 166], fill=(160, 92, 92, 255))
    # 桌子（右，信件放在桌面上）
    d.rectangle([222, 118, 272, 126], fill=(106, 74, 42, 255))         # 桌面
    d.rectangle([222, 118, 272, 120], fill=(128, 92, 54, 255))
    d.rectangle([226, 126, 230, 139], fill=(90, 62, 36, 255))          # 桌腿
    d.rectangle([264, 126, 268, 139], fill=(90, 62, 36, 255))
    # 烛台（桌面装饰）
    d.rectangle([246, 108, 250, 118], fill=(120, 120, 130, 255))
    d.rectangle([245, 104, 251, 108], fill=(250, 238, 170, 255))
    return img


# ---------------------------------------------------------------------------
# 道具：信件 letter 10x8
# ---------------------------------------------------------------------------
def draw_letter():
    img = Image.new("RGBA", (10, 8), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, 9, 7], fill=(242, 227, 184, 255))               # 信纸
    d.rectangle([0, 0, 9, 0], fill=(210, 190, 140, 255))
    d.rectangle([0, 7, 9, 7], fill=(210, 190, 140, 255))
    d.rectangle([0, 0, 0, 7], fill=(210, 190, 140, 255))
    d.rectangle([9, 0, 9, 7], fill=(210, 190, 140, 255))
    d.line([(0, 0), (4, 4)], fill=(180, 160, 110, 255))                # 封口折线
    d.line([(9, 0), (5, 4)], fill=(180, 160, 110, 255))
    return img


# ---------------------------------------------------------------------------
# 道具：前景栅栏条 fg_fence 320x24（透明背景）
# ---------------------------------------------------------------------------
def draw_fg_fence():
    img = Image.new("RGBA", (320, 24), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    for x in range(0, 320, 12):                                        # 竖桩
        d.rectangle([x, 0, x + 5, 23], fill=(146, 84, 56, 255))
        d.rectangle([x, 0, x + 1, 23], fill=(198, 128, 88, 255))
        d.rectangle([x, 0, x + 5, 1], fill=(198, 128, 88, 255))
    d.rectangle([0, 4, 319, 7], fill=(122, 66, 44, 255))               # 横杆
    d.rectangle([0, 4, 319, 5], fill=(160, 96, 62, 255))
    d.rectangle([0, 15, 319, 18], fill=(122, 66, 44, 255))
    d.rectangle([0, 15, 319, 16], fill=(160, 96, 62, 255))
    return img


# ---------------------------------------------------------------------------
# hero_knight 描述符：实测 delivered 图集
# ---------------------------------------------------------------------------
def measure_frame(sheet_png, rect):
    img = Image.open(sheet_png).convert("RGBA")
    fr = img.crop((rect[0], rect[1], rect[0] + rect[2], rect[1] + rect[3]))
    bbox = fr.getbbox()  # 非零 alpha 区域
    return bbox  # (x0, y0, x1, y1)


def main():
    report = {"files": {}}

    # --- 场景与道具位图 ---
    items = [
        ("scene/yard_day/v1", "yard_day_sheet", draw_yard, 320, 180),
        ("scene/room_interior/v1", "room_interior_sheet", draw_room, 320, 180),
        ("prop/letter/v1", "letter_sheet", draw_letter, 10, 8),
        ("prop/fg_fence/v1", "fg_fence_sheet", draw_fg_fence, 320, 24),
    ]
    for sub, name, drawer, w, h in items:
        ddir = os.path.join(ASSETS, sub)
        os.makedirs(ddir, exist_ok=True)
        png = os.path.join(ddir, name + ".png")
        drawer().save(png)
        js = os.path.join(ddir, name + ".json")
        write_json(js, sheet_json(name + ".png", w, h))
        report["files"]["res://assets/sprint01/" + sub + "/" + name + ".png"] = sha256_file(png)
        report["files"]["res://assets/sprint01/" + sub + "/" + name + ".json"] = sha256_file(js)

    # --- hero_knight 实测 ---
    hk_png = os.path.join(DELIVERED, "character/hero_knight/v1/hero_knight_sheet.png")
    kw_png = os.path.join(DELIVERED, "action/knight_walk/v1/knight_walk_172714_sheet.png")
    hk_bbox = measure_frame(hk_png, (1, 1, 32, 32))
    kw_bbox = measure_frame(kw_png, (1, 1, 32, 32))
    report["hero_knight_idle_bbox"] = list(hk_bbox)
    report["knight_walk_bbox"] = list(kw_bbox)

    # 锚点取 idle 帧 bbox 底边中心（union 两图集）
    ux0 = min(hk_bbox[0], kw_bbox[0]); uy0 = min(hk_bbox[1], kw_bbox[1])
    ux1 = max(hk_bbox[2], kw_bbox[2]); uy1 = max(hk_bbox[3], kw_bbox[3])
    ax = (ux0 + ux1 - 1) // 2
    ay = uy1 - 1
    report["hero_knight_anchor"] = [ax, ay]
    bounds = {
        "left": ux0 - ax, "top": uy0 - ay,
        "right": ux1 - 1 - ax, "bottom": uy1 - 1 - ay,
    }
    report["hero_knight_bounds"] = bounds

    desc = {
        "schema": "asset-descriptor/1",
        "asset_id": "character/hero_knight",
        "version": 1,
        "kind": "character",
        "status": "approved",
        "display_name": "骑士 hero_knight（sprint-01 第二角色）",
        "tags": ["sprint-01", "side-view", "bitmap", "30fps"],
        "provenance": {
            "source": "sprint-01 gen_assets.py（复用 delivered hero_knight idle 图集与 action/knight_walk 行走图集，bounds 逐像素实测）",
            "legacy_ref": None,
            "created_at": "2026-12-10T00:00:00+08:00",
            "migrated_by": "sprint-01-engine",
            "notes": "idle=hero_knight_sheet 4 帧（durations 8f），walk=knight_walk_172714_sheet 4 帧（durations 4f）；锚点与 bounds 由 PIL getbbox 对交付 PNG 实测。",
        },
        "canvas": {"width": 32, "height": 32, "pixels_per_unit": 1, "scale": 1},
        "origin": {"anchor": "foot_anchor", "local": [ax, ay]},
        "foot_anchor": [ax, ay],
        "bounds": bounds,
        "facing": {"default": "right", "supported": ["left", "right"], "mirror": True},
        "rig": {
            "model": "limb_v1",
            "shoulder": [15, 14],
            "arm_length": 8,
            "arm_thickness": 2,
            "hand_size": 3,
            "posture_drop": {"stand": 0, "crouch": 4},
        },
        "contact_points": {},
        "actions": [
            {
                "id": "idle", "display_name": "站立待机", "frames": 32, "fps": 30,
                "loop": True, "contact_frame": None, "posture": "stand",
                "root_motion": False, "in_place": True,
                "requirements": {"min_arm_length": 0, "postures": ["stand"], "facing": {"mode": "any"}},
                "clip": {
                    "mode": "sheet",
                    "sheet_png": "res://assets/delivered/character/hero_knight/v1/hero_knight_sheet.png",
                    "sheet_json": "res://assets/delivered/character/hero_knight/v1/hero_knight_sheet.json",
                    "frame_count": 4,
                    "frame_durations_frames": [8, 8, 8, 8],
                },
            },
            {
                "id": "walk", "display_name": "侧视行走", "frames": 16, "fps": 30,
                "loop": True, "contact_frame": None, "posture": "stand",
                "root_motion": False, "in_place": True,
                "requirements": {"min_arm_length": 0, "postures": ["stand"], "facing": {"mode": "any"}},
                "clip": {
                    "mode": "sheet",
                    "sheet_png": "res://assets/delivered/action/knight_walk/v1/knight_walk_172714_sheet.png",
                    "sheet_json": "res://assets/delivered/action/knight_walk/v1/knight_walk_172714_sheet.json",
                    "frame_count": 4,
                    "frame_durations_frames": [4, 4, 4, 4],
                },
            },
        ],
        "default_action": "idle",
    }
    dpath = os.path.join(ASSETS, "descriptors", "character", "hero_knight@1.json")
    write_json(dpath, desc)

    # --- 场景描述符 ---
    for sid, disp, scene_png_ref, backdrop, obstacles, walk_right in [
        ("yard_day", "室外庭院（白天，sprint-01 占位）",
         "res://assets/sprint01/scene/yard_day/v1/yard_day_sheet",
         "#8fc7e8",
         [{"id": "tree", "rect": [50, 102, 62, 139], "blocking": True},
          {"id": "fence", "rect": [290, 118, 319, 139], "blocking": True}],
         286),
        ("room_interior", "室内房间（sprint-01 占位）",
         "res://assets/sprint01/scene/room_interior/v1/room_interior_sheet",
         "#7a6a58",
         [{"id": "table", "rect": [222, 118, 272, 139], "blocking": True}],
         316),
    ]:
        d = {
            "schema": "asset-descriptor/1",
            "asset_id": "scene/" + sid,
            "version": 1,
            "kind": "scene",
            "status": "approved",
            "display_name": disp,
            "tags": ["sprint-01", "stage", "320x180"],
            "provenance": {
                "source": "sprint-01 gen_assets.py 确定性生成（占位像素画，供资产 AI 原位替换）",
                "legacy_ref": None,
                "created_at": "2026-12-10T00:00:00+08:00",
                "migrated_by": "sprint-01-engine",
                "notes": "ground_y=139 与行走带为设计值；obstacles 与画出来的树/栅栏/桌子对齐。",
            },
            "canvas": {"width": 320, "height": 180, "pixels_per_unit": 1, "scale": 1},
            "origin": {"anchor": "top_left", "local": [0, 0]},
            "bounds": {"left": 0, "top": 0, "right": 319, "bottom": 179},
            "facing": {"default": "right", "supported": ["right"], "mirror": False},
            "rig": None,
            "scene": {
                "stage": {"width": 320, "height": 180},
                "ground_y": 139,
                "walk_bounds": {"left": 8, "right": walk_right},
                "obstacles": obstacles,
                "backdrop": {"color": backdrop},
            },
        }
        write_json(os.path.join(ASSETS, "descriptors", "scene", sid + "@1.json"), d)

    # --- 道具描述符 ---
    letter = {
        "schema": "asset-descriptor/1",
        "asset_id": "prop/letter",
        "version": 1,
        "kind": "prop",
        "status": "approved",
        "display_name": "信件（sprint-01 占位）",
        "tags": ["sprint-01", "prop", "bitmap"],
        "provenance": {
            "source": "sprint-01 gen_assets.py 确定性生成（占位像素画）",
            "legacy_ref": None,
            "created_at": "2026-12-10T00:00:00+08:00",
            "migrated_by": "sprint-01-engine",
            "notes": "states: idle（未送达）/ placed（已放置，tint 提亮）。交互点 drop 高度 -15 对齐 pilot_scout.press_stand 手部高度。",
        },
        "canvas": {"width": 10, "height": 8, "pixels_per_unit": 1, "scale": 1},
        "origin": {"anchor": "base_center", "local": [5, 7]},
        "bounds": {"left": 0, "top": 0, "right": 9, "bottom": 7},
        "facing": {"default": "right", "supported": ["left", "right"], "mirror": True},
        "rig": None,
        "prop": {
            "states": [
                {"id": "idle"},
                {"id": "placed", "tint": "#ffe08a"},
            ],
            "interaction_points": [
                {"id": "drop", "kind": "press", "world_offset": [0, -15],
                 "facing": "left", "state": "placed", "trigger": "on_contact",
                 "occluded": False}
            ],
            "body": {"left": -5, "right": 4, "top": -7, "bottom": 0, "solid": False},
        },
    }
    write_json(os.path.join(ASSETS, "descriptors", "prop", "letter@1.json"), letter)

    fence = {
        "schema": "asset-descriptor/1",
        "asset_id": "prop/fg_fence",
        "version": 1,
        "kind": "prop",
        "status": "approved",
        "display_name": "前景栅栏条（sprint-01 前景遮挡实验用）",
        "tags": ["sprint-01", "prop", "foreground", "320x24"],
        "provenance": {
            "source": "sprint-01 gen_assets.py 确定性生成（占位像素画）",
            "legacy_ref": None,
            "created_at": "2026-12-10T00:00:00+08:00",
            "migrated_by": "sprint-01-engine",
            "notes": "透明背景条带，作高 z_index 道具压在角色前面，验证前景遮挡。",
        },
        "canvas": {"width": 320, "height": 24, "pixels_per_unit": 1, "scale": 1},
        "origin": {"anchor": "base_center", "local": [160, 23]},
        "bounds": {"left": 0, "top": 0, "right": 319, "bottom": 23},
        "facing": {"default": "right", "supported": ["right"], "mirror": False},
        "rig": None,
        "prop": {"states": [{"id": "idle"}], "interaction_points": [],
                 "body": {"left": -160, "right": 159, "top": -23, "bottom": 0, "solid": False}},
    }
    write_json(os.path.join(ASSETS, "descriptors", "prop", "fg_fence@1.json"), fence)

    # --- 描述符 sha256 ---
    for rel in ["character/hero_knight@1.json", "scene/yard_day@1.json",
                "scene/room_interior@1.json", "prop/letter@1.json", "prop/fg_fence@1.json"]:
        p = os.path.join(ASSETS, "descriptors", rel.replace("/", os.sep))
        report["files"]["descriptor:" + rel] = sha256_file(p)

    out = os.path.join(ROOT, "asset-gen-report.json")
    write_json(out, report)
    print("ASSET_GEN_OK files=%d report=%s" % (len(report["files"]), out))
    print(json.dumps({k: report[k] for k in report if k != "files"}, ensure_ascii=False))


if __name__ == "__main__":
    main()
