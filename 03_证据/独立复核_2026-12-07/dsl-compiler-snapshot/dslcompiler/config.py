# -*- coding: utf-8 -*-
"""工程路径与默认配置。

所有默认值都从包位置推导（E:\\AnimationLab\\dsl-compiler\\dslcompiler\\config.py
→ 工程根 E:\\AnimationLab），因此仓库整体搬家后 CLI 仍然可用；
需要覆盖时用环境变量或命令行参数。
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Optional

COMPILER_NAME = "dsl-compiler"
COMPILER_VERSION = "1.0.0"          # 必须满足 ^\\d+\\.\\d+\\.\\d+$（IR provenance 约束）
IR_SCHEMA_ID = "production-ir/1"
DSL_SCHEMA_VERSION = "director-dsl/0.1"
DSL_ID = "director-dsl"

PACKAGE_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = PACKAGE_DIR.parent                        # E:\AnimationLab\dsl-compiler
LAB_ROOT = PROJECT_ROOT.parent                           # E:\AnimationLab


def _env(name: str, default: str) -> str:
    value = os.environ.get(name)
    return value if value else default


LAB_ROOT_PATH = Path(_env("ANIMATIONLAB_ROOT", str(LAB_ROOT)))
CONTRACTS_DIR = Path(_env("DSL_COMPILER_CONTRACTS", str(LAB_ROOT_PATH / "contracts")))
DSL_VALIDATOR = Path(_env("DSL_COMPILER_VALIDATOR",
                          str(LAB_ROOT_PATH / "director-spec" / "validator" / "validate.py")))
DEFAULT_INDEX = Path(_env("DSL_COMPILER_INDEX",
                          str((PROJECT_ROOT / "build" / "asset-index.i2.json")
                              if (PROJECT_ROOT / "build" / "asset-index.i2.json").is_file()
                              else (CONTRACTS_DIR / "validation" / "asset-index.live.json"))))
DESCRIPTOR_DIR = LAB_ROOT_PATH / "assets" / "descriptors"

DEFAULT_GODOT_BINARY = LAB_ROOT_PATH / "tools" / "Godot" / "Godot_v4.7.2-stable_win64_console.exe"
DEFAULT_GODOT_PROJECT = LAB_ROOT_PATH / "projects" / "godot-asset-lab"
DEFAULT_RENDER_ROOT = LAB_ROOT_PATH / "renders"

CANVAS = (320, 180)
FPS = 30
MAX_SYNC_ITEMS = 512
MAX_WARNINGS = 200


def default_render_root(project_id: str) -> str:
    return str(DEFAULT_RENDER_ROOT / project_id / "frames")
