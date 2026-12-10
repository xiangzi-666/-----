#!/usr/bin/env bash
# Sprint 01：把 exchange/outbox 的交付 bundle 安装进 Godot 工程 delivered 目录。
# 用法：bash import_bundles.sh <bundle_id>...
# 结构：outbox/<id>/files/<category>/<name>/*  ->  projects/godot-asset-lab/assets/delivered/<category>/<name>/v1/
set -euo pipefail
LAB=/e/AnimationLab
PROJECT="$LAB/projects/godot-asset-lab"
for id in "$@"; do
  src="$LAB/exchange/outbox/$id/files"
  [ -d "$src" ] || { echo "bundle not found: $id"; exit 1; }
  for catdir in "$src"/*/; do
    cat=$(basename "$catdir")
    for name in "$catdir"*; do
      n=$(basename "$name")
      dst="$PROJECT/assets/delivered/$cat/$n/v1"
      mkdir -p "$dst"
      cp -f "$name"/* "$dst"/
      echo "installed: $cat/$n <- $id ($(ls "$dst" | wc -l) files)"
    done
  done
done
