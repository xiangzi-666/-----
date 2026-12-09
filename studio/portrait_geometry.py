"""竖屏合成的几何常量与校验（D-05 / VID-01）。

冻结基线：Godot 输出 320×180、30fps；合成时按 8 倍最近邻整数放大到 2560×1440，
再水平居中裁 810×1440，纵向不裁。任何其它源尺寸都视为契约外的输入，直接拒绝，
避免“看起来成功、实际裁错”的静默失败。
"""

from __future__ import annotations

from typing import Any, Dict, Mapping

CANVAS_WIDTH = 320
CANVAS_HEIGHT = 180
SCALE = 8
SCALED_WIDTH = CANVAS_WIDTH * SCALE   # 2560
SCALED_HEIGHT = CANVAS_HEIGHT * SCALE  # 1440
OUTPUT_WIDTH = 810
OUTPUT_HEIGHT = 1440
CROP_X = (SCALED_WIDTH - OUTPUT_WIDTH) // 2  # 875
CROP_Y = 0
FPS = 30

# 竖屏可见的世界坐标窗口（画布像素，可为小数）。
VISIBLE_LEFT = CROP_X / SCALE                  # 109.375
VISIBLE_RIGHT = (CROP_X + OUTPUT_WIDTH) / SCALE  # 210.625
VISIBLE_TOP = 0.0
VISIBLE_BOTTOM = float(CANVAS_HEIGHT)

# 输出标题安全区（5% 边距）。
TITLE_SAFE = {
    "left": OUTPUT_WIDTH * 0.05,
    "right": OUTPUT_WIDTH * 0.95,
    "top": OUTPUT_HEIGHT * 0.05,
    "bottom": OUTPUT_HEIGHT * 0.95,
}


def validate_source(width: int, height: int) -> None:
    """只接受冻结的 320×180 引擎画布。"""
    if int(width) != CANVAS_WIDTH or int(height) != CANVAS_HEIGHT:
        raise ValueError(
            f"竖屏合成要求源片为 {CANVAS_WIDTH}×{CANVAS_HEIGHT}，实际 {int(width)}×{int(height)}；"
            "请先确认渲染档案，禁止对非基线画布做隐式缩放"
        )


def portrait_window(source_width: int, source_height: int) -> Dict[str, Any]:
    validate_source(source_width, source_height)
    return {
        "canvas": {"width": CANVAS_WIDTH, "height": CANVAS_HEIGHT},
        "scale": SCALE,
        "scaled": {"width": SCALED_WIDTH, "height": SCALED_HEIGHT},
        "crop": {"x": CROP_X, "y": CROP_Y, "width": OUTPUT_WIDTH, "height": OUTPUT_HEIGHT},
        "output": {"width": OUTPUT_WIDTH, "height": OUTPUT_HEIGHT},
        "visible": {
            "left": VISIBLE_LEFT,
            "right": VISIBLE_RIGHT,
            "top": VISIBLE_TOP,
            "bottom": VISIBLE_BOTTOM,
        },
        "title_safe": dict(TITLE_SAFE),
    }


def build_filter() -> str:
    """确定性 ffmpeg 滤镜：整数放大 → 居中裁切 → 方形像素。"""
    return (
        f"scale={SCALED_WIDTH}:{SCALED_HEIGHT}:flags=neighbor,"
        f"crop={OUTPUT_WIDTH}:{OUTPUT_HEIGHT}:{CROP_X}:{CROP_Y},setsar=1"
    )


def probe_payload(payload: Mapping[str, Any]) -> Dict[str, Any]:
    """从 ffprobe -show_streams JSON 提取视频尺寸/帧率/帧数。"""
    streams = payload.get("streams") or []
    stream = next((item for item in streams if item.get("codec_type", "video") == "video"), None)
    if stream is None:
        raise ValueError("ffprobe 没有返回视频流")
    rate = stream.get("avg_frame_rate") or stream.get("r_frame_rate") or "0/1"
    try:
        num, den = str(rate).split("/", 1)
        fps = float(num) / float(den) if float(den) else 0.0
    except (ValueError, ZeroDivisionError):
        fps = 0.0
    frames = stream.get("nb_frames")
    return {
        "width": int(stream.get("width", 0)),
        "height": int(stream.get("height", 0)),
        "fps": round(fps, 3),
        "frames": int(frames) if str(frames).isdigit() else None,
        "pix_fmt": stream.get("pix_fmt"),
        "sample_aspect_ratio": stream.get("sample_aspect_ratio", "1:1"),
    }


def verify_output(payload: Mapping[str, Any], expected_frames: int | None = None) -> Dict[str, Any]:
    """校验竖屏输出确实为 810×1440/30fps，且帧数与原片一致。"""
    info = probe_payload(payload)
    problems = []
    if info["width"] != OUTPUT_WIDTH or info["height"] != OUTPUT_HEIGHT:
        problems.append(f"输出尺寸 {info['width']}×{info['height']}，要求 {OUTPUT_WIDTH}×{OUTPUT_HEIGHT}")
    if abs(info["fps"] - FPS) > 0.01:
        problems.append(f"输出帧率 {info['fps']}，要求 {FPS}")
    if expected_frames is not None and info["frames"] is not None and info["frames"] != expected_frames:
        problems.append(f"输出帧数 {info['frames']}，要求 {expected_frames}")
    if problems:
        raise ValueError("；".join(problems))
    return info
