#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Sprint 01 独立测量：只读交付 PNG/JSON，不读生成脚本常量。

在 asset-service 容器内运行：
  python /exchange/sprint01/measure_sprint01.py
输入：/exchange/sprint01/measure_input/  下按类别复制的交付文件（与
projects/godot-asset-lab/assets/delivered 逐字节一致，复制前后 sha256 已记录）。
输出：/exchange/sprint01/sprint_measure.json
"""
import json
import os

from PIL import Image

IN = "/exchange/sprint01/measure_input"
OUT = "/exchange/sprint01/sprint_measure.json"

ASSETS = {
    "character/postman_eli": {"kind": "character", "canvas": [32, 32], "anchor": [16, 31],
                              "actions": ["idle", "walk", "deliver"], "prefix": "postman_eli"},
    "character/grandma_mira": {"kind": "character", "canvas": [32, 32], "anchor": [16, 31],
                               "actions": ["idle", "wait", "react"], "prefix": "grandma_mira"},
    "scene/courtyard_day": {"kind": "scene", "canvas": [320, 180], "prefix": "courtyard_day",
                            "ground_y": 139,
                            "ground_colors": ["#4e7c3e", "#5e8c48", "#6a9552", "#3e6330"]},
    "scene/room_warm": {"kind": "scene", "canvas": [320, 180], "prefix": "room_warm",
                        "ground_y": 139,
                        "ground_colors": ["#a07a4e", "#b08a5e", "#7a5a38"]},
    "prop/letter_env": {"kind": "prop", "canvas": [14, 10], "prefix": "letter_env"},
    "prop/wood_crate": {"kind": "prop", "canvas": [22, 18], "prefix": "wood_crate"},
    "prop/signpost_wood": {"kind": "prop", "canvas": [24, 30], "prefix": "signpost_wood"},
    "expression/surprise_pop": {"kind": "expression", "canvas": [12, 16], "prefix": "surprise_pop"},
    "effect/sparkle_ring": {"kind": "effect", "canvas": [18, 18], "prefix": "sparkle_ring"},
}


def sha256(p):
    import hashlib
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for c in iter(lambda: f.read(1 << 20), b""):
            h.update(c)
    return h.hexdigest()


def img_stat(p):
    im = Image.open(p).convert("RGBA")
    bbox = im.getbbox()  # 非零（含 alpha>0）区域
    alpha = im.getchannel("A")
    lo, hi = alpha.getextrema()
    colors = im.convert("RGBA").getcolors(maxcolors=1 << 16)
    return {"size": list(im.size), "bbox": list(bbox) if bbox else None,
            "alpha_min": lo, "alpha_max": hi, "binary_alpha": lo == 0 and hi == 255,
            "n_colors": len(colors) if colors else None}


def main():
    report = {}
    for aid, spec in ASSETS.items():
        cat = {"expression": "prop", "effect": "prop"}.get(aid.split("/")[0], aid.split("/")[0])
        base = os.path.join(IN, cat, spec["prefix"])
        ent = {"kind": spec["kind"], "files": {}}
        primary = os.path.join(base, spec["prefix"] + ".png")
        st = img_stat(primary)
        ent["files"]["primary"] = st
        ent["primary_sha256"] = sha256(primary)
        if spec["kind"] == "character":
            ax, ay = spec["anchor"]
            im = Image.open(primary).convert("RGBA")
            ent["anchor_pixel_opaque"] = bool(im.getpixel((ax, ay))[3] > 0)
            ent["lowest_opaque_row_primary"] = max(y for y in range(im.height)
                                                   for x in range(im.width)
                                                   if im.getpixel((x, y))[3] > 0)
            for act in spec["actions"]:
                sp = os.path.join(base, "%s_%s_sheet.png" % (spec["prefix"], act))
                sj = sp[:-4] + ".json"
                st = img_stat(sp)
                doc = json.load(open(sj, encoding="utf-8"))
                frames = doc.get("frames", [])
                sizes = [(f["frame"]["w"], f["frame"]["h"]) for f in frames]
                im = Image.open(sp).convert("RGBA")
                per_frame_bbox = []
                for f in frames:
                    r = f["frame"]
                    crop = im.crop((r["x"], r["y"], r["x"] + r["w"], r["y"] + r["h"]))
                    per_frame_bbox.append(list(crop.getbbox()))
                bottoms = [b[3] - 1 for b in per_frame_bbox if b]  # bbox 底为排他值
                anchor_row = spec["canvas"][1] - 1
                ent["files"][act] = st
                ent["files"][act + "_json"] = {
                    "frame_count": len(frames), "frame_sizes": sizes,
                    "uniform_frame_size": len(set(sizes)) == 1,
                    "frame_size_matches_canvas": set(sizes) == {tuple(spec["canvas"])},
                    "durations_ms": [f.get("duration") for f in frames],
                    "per_frame_bbox": per_frame_bbox,
                    "all_frames_touch_anchor_row": all(b == anchor_row for b in bottoms),
                }
        elif spec["kind"] == "scene":
            im = Image.open(primary).convert("RGBA")
            gy = spec["ground_y"]
            gset = {c.upper().lstrip("#") for c in spec["ground_colors"]}
            row = im.crop((0, gy, im.width, gy + 1)).convert("RGBA")
            n = im.width
            hit = sum(1 for x in range(n)
                      if "%02X%02X%02X" % row.getpixel((x, 0))[:3] in gset)
            ent["measured_ground_y_check"] = {
                "declared": gy, "ground_color_ratio_row": round(hit / n, 3),
                "pass": hit / n >= 0.8,
            }
            fully_painted = all(
                im.getpixel((x, y))[3] > 0
                for y in range(0, im.height, 7) for x in range(0, im.width, 7))
            ent["canvas_fully_painted_sampled"] = fully_painted
            sheet = os.path.join(base, spec["prefix"] + "_sheet.png")
            ent["files"]["sheet"] = img_stat(sheet)
        report[aid] = ent
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print("written", OUT)


if __name__ == "__main__":
    main()
