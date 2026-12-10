#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Sprint 01 资产交付驱动：submit → register → approve → export 一条龙。

在 asset-service 容器内运行（python /exchange/sprint01/sprint_deliver.py），
脚本与 build 源码通过 /exchange 挂载进入容器。

说明：expression / effect 两类资产的 build_script 复用 prop 构建通道
（服务 build 端点仅开放 character/scene/prop），登记时以 expression/...、
effect/... 资产 ID 入库，类别由 register 的 asset_id 决定。
"""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request

BASE = os.environ.get("ASSET_SERVICE", "http://127.0.0.1:8101")

# 资产清单：kind=服务构建通道，asset_id=正式登记 ID
ASSETS = [
    {"kind": "character", "asset_id": "character/postman_eli",
     "script": "build_postman_eli.py", "name": "postman_eli", "store": "characters/postman_eli"},
    {"kind": "character", "asset_id": "character/grandma_mira",
     "script": "build_grandma_mira.py", "name": "grandma_mira", "store": "characters/grandma_mira"},
    {"kind": "scene", "asset_id": "scene/courtyard_day",
     "script": "build_courtyard_day.py", "name": "courtyard_day", "store": "scenes/courtyard_day"},
    {"kind": "scene", "asset_id": "scene/room_warm",
     "script": "build_room_warm.py", "name": "room_warm", "store": "scenes/room_warm"},
    {"kind": "prop", "asset_id": "prop/letter_env",
     "script": "build_letter_env.py", "name": "letter_env", "store": "props/letter_env"},
    {"kind": "prop", "asset_id": "prop/wood_crate",
     "script": "build_wood_crate.py", "name": "wood_crate", "store": "props/wood_crate"},
    {"kind": "prop", "asset_id": "prop/signpost_wood",
     "script": "build_signpost_wood.py", "name": "signpost_wood", "store": "props/signpost_wood"},
    {"kind": "prop", "asset_id": "expression/surprise_pop",
     "script": "build_surprise_pop.py", "name": "surprise_pop", "store": "props/surprise_pop"},
    {"kind": "prop", "asset_id": "effect/sparkle_ring",
     "script": "build_sparkle_ring.py", "name": "sparkle_ring", "store": "props/sparkle_ring"},
]


def call(method, path, payload=None, timeout=180):
    data = None if payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(BASE + path, data=data, method=method,
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")
        print("HTTP %s %s\n%s" % (e.code, path, body[:4000]), file=sys.stderr)
        raise


def submit(kind, name, script_path, wait=240):
    code = open(script_path, "r", encoding="utf-8").read()
    body = {"name": name, "source": "build_script", "build_script": code,
            "scale": 8, "formats": ["png", "png_scaled", "sheet", "gif"],
            "overwrite": True,
            "metadata": {"sprint": "sprint-01", "story": "the-last-letter",
                         "author": "sprint-01-assets"}}
    job = call("POST", "/assets/%s?wait=0" % kind, body, timeout=60)
    jid = job["job_id"]
    print("[%s/%s] job %s" % (kind, name, jid))
    t0 = time.time()
    while time.time() - t0 < wait + 30:
        time.sleep(2)
        st = call("GET", "/jobs/%s" % jid, timeout=30)
        if st.get("status") in ("succeeded", "failed"):
            if st.get("status") == "failed":
                print(json.dumps(st.get("error"), ensure_ascii=False, indent=2)[:4000])
                raise SystemExit(2)
            res = st.get("result") or {}
            asset = res.get("asset") or {}
            print("  ok: dir=%s primary=%s canvas=%s" %
                  (asset.get("dir"), asset.get("primary"), res.get("canvas")))
            return asset.get("dir")
    raise SystemExit("timeout waiting job %s" % jid)


def register(asset_id, source_dir):
    out = call("POST", "/assets/register",
               {"asset_id": asset_id, "source_dir": source_dir,
                "metadata": {"sprint": "sprint-01"}})
    print("  registered %s -> %s" % (asset_id, out.get("source_dir")))
    return out


def approve(asset_id, reviewer="sprint-01", note="sprint-01 pixel assets (the-last-letter)"):
    out = call("POST", "/assets/approve", {"asset_id": asset_id, "reviewer": reviewer, "note": note})
    print("  approved %s" % asset_id)
    return out


def export(asset_id, project="godot-asset-lab"):
    out = call("POST", "/delivery/export",
               {"asset_id": asset_id, "target_project": project,
                "note": "sprint-01 the-last-letter"})
    print("  exported %s bundle=%s" % (asset_id, out.get("bundle_id")))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--stage", choices=["submit", "register", "approve", "export", "all"], default="all")
    ap.add_argument("--only", help="asset_id 前缀过滤，例如 character/")
    ap.add_argument("--script-dir", default="/exchange/sprint01/builds")
    a = ap.parse_args()

    for ent in ASSETS:
        if a.only and not ent["asset_id"].startswith(a.only):
            continue
        print("== %s ==" % ent["asset_id"])
        src_dir = None
        if a.stage in ("submit", "all"):
            src_dir = submit(ent["kind"], ent["name"],
                             os.path.join(a.script_dir, ent["script"]))
        if a.stage in ("register", "all"):
            if src_dir is None:
                src_dir = ent.get("store")
            if src_dir is None:
                    raise SystemExit("cannot resolve source_dir for %s" % ent["asset_id"])
            register(ent["asset_id"], src_dir)
        if a.stage in ("approve", "all"):
            approve(ent["asset_id"])
        if a.stage in ("export", "all"):
            export(ent["asset_id"])


if __name__ == "__main__":
    main()
