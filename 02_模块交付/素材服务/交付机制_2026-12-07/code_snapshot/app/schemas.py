"""Request / response models. Everything is documented for /docs so n8n can bind fields."""
from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

ExportFormat = Literal["png", "png_scaled", "gif", "sheet", "project", "silhouette", "swatch", "preview"]
AssetSource = Literal["template", "build_script", "source_image"]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CleanOptions(StrictModel):
    """pixelpipe-style cleanup applied when the input is a generated / messy PNG."""

    strip_checker: bool = Field(False, description="去掉 AI 出图常见的灰白棋盘格背景")
    scale: str | int | float = Field("auto", description="auto | 整数放大倍数 | 小数（强制块采样）")
    max_colors: int | None = Field(24, ge=2, le=256, description="无固定调色板时的颜色预算")
    harden_alpha: bool = Field(True, description="alpha 硬化为 0/255，保证 PNG 边缘干净")
    despeckle: int = Field(2, ge=0, le=16, description="清除小于 N 像素的孤立色块，0=关闭")
    dedupe: int = Field(10, ge=0, le=64, description="合并通道差小于 N 的颜色，0=关闭")
    dehalo: bool = Field(False, description="洗掉低饱和边缘污染")
    quantize_dither: bool = Field(False, description="颜色量化时是否使用 Floyd-Steinberg 抖动")


class AssetRequest(StrictModel):
    """角色 / 场景 / 道具 共用请求体。"""

    name: str = Field(..., pattern=r"^[A-Za-z0-9_-]{1,64}$", description="资产名，决定文件名")
    source: AssetSource = Field("template", description="template=内置模板；build_script=执行像素脚本；source_image=清理已有图片")
    template: str | None = Field(None, description="source=template 时的模板名（默认等于资产类型）")
    params: dict[str, Any] = Field(default_factory=dict, description="模板参数，见 /capabilities.templates")
    build_script: str | None = Field(None, description="source=build_script 时的 Python 源码（需 import pixelstudio）")
    build_script_path: str | None = Field(None, description="source=build_script 时的脚本路径（相对 assets）")
    source_image: str | None = Field(None, description="source=source_image 时的输入图片（相对 assets）")
    clean: CleanOptions = Field(default_factory=CleanOptions, description="source=source_image 时的清理参数")
    output_dir: str | None = Field(None, description="输出目录（相对 assets），默认 characters|scenes|props/<name>")
    overwrite: bool = Field(False, description="true 时旧版本会被移动到 assets/.versions/ 而不是直接删除")
    scale: int = Field(8, ge=1, le=16, description="展示倍率，只允许整数（1x 母版永远同时输出）")
    formats: list[ExportFormat] = Field(default_factory=lambda: ["png", "png_scaled", "sheet", "gif"])
    palette: str | None = Field(None, description="锁定调色板名，例如 sweetie16 / pico8 / endesga32")
    sheet_layout: Literal["grid", "horizontal", "vertical"] = "grid"
    sheet_padding: int = Field(1, ge=0, le=8)
    metadata: dict[str, Any] = Field(default_factory=dict, description="附加到资产元数据的自定义字段")


class SpritesheetRequest(StrictModel):
    """把一张精灵条/网格图切成帧，重新打包成引擎可用的 sheet + JSON。"""

    input: str = Field(..., description="输入图片（相对 assets 或 temp）")
    name: str = Field(..., pattern=r"^[A-Za-z0-9_-]{1,64}$")
    frame_width: int = Field(..., ge=1, le=1024)
    frame_height: int = Field(..., ge=1, le=1024)
    cols: int | None = Field(None, ge=1, le=64, description="不填则按图片宽度自动推断")
    rows: int | None = Field(None, ge=1, le=64, description="不填则按图片高度自动推断")
    layout: Literal["grid", "horizontal", "vertical"] = "horizontal"
    padding: int = Field(0, ge=0, le=8, description="输出 sheet 的帧间距，引擎取图建议 1-2")
    scale: int = Field(1, ge=1, le=16, description="输出 sheet 的整数放大")
    duration_ms: int = Field(100, ge=10, le=2000)
    output_dir: str | None = None
    overwrite: bool = Field(False)


class AnimationRequest(StrictModel):
    """从 sheet 生成动画：GIF + sheet + 逐帧元数据，可指定帧时长与 tag。"""

    input: str = Field(..., description="输入 sheet（相对 assets 或 temp）")
    name: str = Field(..., pattern=r"^[A-Za-z0-9_-]{1,64}$")
    frame_width: int = Field(..., ge=1, le=1024)
    frame_height: int = Field(..., ge=1, le=1024)
    cols: int | None = Field(None, ge=1, le=64)
    rows: int | None = Field(None, ge=1, le=64)
    frame_count: int | None = Field(None, ge=1, le=256)
    fps: float | None = Field(None, gt=0, le=60, description="与 durations_ms 二选一")
    durations_ms: int | list[int] | None = Field(None, description="单帧毫秒或逐帧毫秒数组")
    tag: str = Field("loop", pattern=r"^[A-Za-z0-9_-]{1,32}$")
    loop: int = Field(0, ge=0, le=10)
    gif_scale: int = Field(4, ge=1, le=16)
    transparent: bool = Field(True, description="GIF 是否保留二值透明")
    output_dir: str | None = None
    overwrite: bool = Field(False)


class TransformRequest(StrictModel):
    """缩放 / 裁切 / 调色板锁定 / 格式归一（Pillow + pixelstudio，自实现）。"""

    input: str = Field(..., description="输入图片（相对 assets 或 temp）")
    name: str = Field(..., pattern=r"^[A-Za-z0-9_-]{1,64}$")
    crop: list[int] | None = Field(None, min_length=4, max_length=4,
                                   description="[x, y, w, h]，像素坐标，越界会被拒绝")
    scale: int = Field(1, ge=1, le=16, description="整数放大倍数（像素画只允许整数）")
    palette: str | None = Field(None, description="锁定到内置调色板名")
    output_format: Literal["png"] = Field("png", description="目前只输出 PNG（无损，像素画唯一正确选择）")
    output_dir: str | None = None
    overwrite: bool = Field(False)


class ValidateExpect(StrictModel):
    width: int | None = Field(None, ge=1, le=8192)
    height: int | None = Field(None, ge=1, le=8192)
    format: Literal["PNG", "GIF", "ANY"] = "PNG"
    transparent: bool | None = Field(None, description="是否要求存在透明像素")
    max_colors: int | None = Field(None, ge=2, le=256)
    frame_width: int | None = Field(None, ge=1, le=1024)
    frame_height: int | None = Field(None, ge=1, le=1024)


class ValidateRequest(StrictModel):
    path: str = Field(..., description="待校验资产（相对 assets 或 temp）")
    sheet_json: str | None = Field(None, description="可选：配套 JSON 元数据（相对 assets 或 temp）")
    expect: ValidateExpect = Field(default_factory=ValidateExpect)


# --------------------------------------------------------------------------- delivery
AssetId = str
CategoryLiteral = Literal["character", "action", "expression", "prop", "scene", "effect"]
ASSET_ID_PATTERN = r"^(character|action|expression|prop|scene|effect)/[a-z0-9][a-z0-9_-]{0,63}$"


class RegisterRequest(StrictModel):
    """资产入库：把一份已存在的像素资产绑定到统一 ID（类型 + 名称）。"""

    asset_id: AssetId = Field(..., pattern=ASSET_ID_PATTERN,
                              description="统一资产 ID：<category>/<name>，例如 character/hero_knight")
    source_dir: str | None = Field(None, description="资产目录（相对 assets），默认按类别推导")
    display_name: str | None = Field(None, max_length=80)
    tags: list[str] = Field(default_factory=list, max_length=32)
    metadata: dict[str, Any] = Field(default_factory=dict, description="自定义元数据（随 manifest 交付）")


class ApproveRequest(StrictModel):
    """审核通过：把当前内容哈希绑定到审批记录；内容一变审批自动失效。"""

    asset_id: AssetId = Field(..., pattern=ASSET_ID_PATTERN)
    reviewer: str = Field(..., min_length=1, max_length=64, description="审核人/审核节点标识")
    note: str | None = Field(None, max_length=500)


class DeliveryExportRequest(StrictModel):
    """生成交付包：写入 Windows/Docker 交换目录的 outbox。"""

    asset_id: AssetId = Field(..., pattern=ASSET_ID_PATTERN)
    note: str | None = Field(None, max_length=500, description="交付备注（写入 manifest）")
    target_project: str | None = Field(None, max_length=80,
                                       description="目标工程标识（仅记录，不访问该路径）")


class DeliveryVerifyRequest(StrictModel):
    bundle_id: str = Field(..., pattern=r"^[a-f0-9]{12}$")



class CheckResult(StrictModel):
    id: str
    level: Literal["error", "warning", "info"]
    passed: bool
    detail: str


class JobCreated(StrictModel):
    job_id: str
    status: str
    poll_url: str
    created_at: str


class JobView(StrictModel):
    job_id: str
    kind: str
    status: Literal["queued", "running", "succeeded", "failed"]
    created_at: str
    started_at: str | None = None
    finished_at: str | None = None
    duration_ms: int | None = None
    request: dict[str, Any] | None = None
    result: dict[str, Any] | None = None
    error: dict[str, Any] | None = None
    logs: list[str] = Field(default_factory=list)
