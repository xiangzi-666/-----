"""asset-service — HTTP surface.

This container is the *execution* layer: it draws / cleans / repacks / validates pixels.
It contains no generative model; the "design" step stays on the n8n + LLM side, which is
why every response states where the art came from (template / build script / cleanup).
"""
from __future__ import annotations

import json
import os
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Query, Request, UploadFile
from fastapi.responses import JSONResponse, RedirectResponse

from . import engine, ops, templates
from . import delivery, registry
from .config import settings
from .errors import ApiError, BadRequest, NotFound
from .paths import PathSafetyError, safe_filename
from .schemas import (AnimationRequest, ApproveRequest, AssetRequest, DeliveryExportRequest,
                      DeliveryVerifyRequest, JobCreated, JobView, RegisterRequest,
                      SpritesheetRequest, TransformRequest, ValidateRequest)
from .jobs import JobStore

STARTED_AT = time.time()
JOB_TIMEOUT_HINT = "长任务用 GET /jobs/{job_id} 轮询，status=succeeded 时读 result"

job_store: JobStore | None = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings.ensure_dirs()
    global job_store
    job_store = JobStore(settings.jobs_dir, settings.job_workers, settings.job_timeout_s)
    if not engine.engine_ready():
        print(f"[startup] ENGINE UNAVAILABLE: {engine.engine_error()}", flush=True)
    exchange_ok = settings.ensure_exchange()
    if exchange_ok:
        removed = delivery.cleanup_staging()
        print(f"[startup] exchange ready: {settings.exchange_root} (stale staging removed={removed})",
              flush=True)
    else:
        print(f"[startup] EXCHANGE UNAVAILABLE: {settings.exchange_root} — "
              "delivery/export will answer 503 until /exchange is mounted", flush=True)
    print(f"[startup] asset_root={settings.asset_root} temp_root={settings.temp_root} "
          f"engine={engine.engine_info()['pixel_art_studio']['version']}", flush=True)
    yield


app = FastAPI(
    title="asset-service",
    version=settings.version,
    description=(
        "像素资产执行层：Pixel Art Studio（pixelstudio 引擎）+ Pillow。\n\n"
        "能力边界：本服务不做 AI 生成。美术要么来自内置参数化模板、要么来自你上传的 "
        "build.py 像素脚本、要么来自对已有图片的确定性清理（pixelpipe 流程）。"
    ),
    lifespan=lifespan,
)


@app.exception_handler(ApiError)
async def _api_error_handler(_: Request, exc: ApiError) -> JSONResponse:
    return JSONResponse(status_code=exc.status_code, content={"error": exc.to_dict()})


@app.exception_handler(PathSafetyError)
async def _path_error_handler(_: Request, exc: PathSafetyError) -> JSONResponse:
    return JSONResponse(status_code=400,
                        content={"error": {"code": "UNSAFE_PATH", "message": str(exc)}})


def _store() -> JobStore:
    if job_store is None:  # pragma: no cover - only before lifespan
        raise ApiError(503, "NOT_READY", "服务尚未完成初始化")
    return job_store


def _require_engine() -> None:
    if not engine.engine_ready():
        raise ApiError(503, "ENGINE_UNAVAILABLE",
                       f"Pixel Art Studio 引擎不可用：{engine.engine_error()}")


def _precheck_paths(payload: dict[str, Any]) -> None:
    """Reject path traversal at submit time so clients get 400 instead of a failed job."""
    from .paths import resolve_under

    for key in ("output_dir", "source_image", "build_script_path", "input", "path", "sheet_json"):
        value = payload.get(key)
        if not value:
            continue
        try:
            resolve_under(settings.asset_root, value, label=key)
        except PathSafetyError as exc:
            raise ApiError(400, "UNSAFE_PATH", f"{key}: {exc}") from exc


def _submit(kind: str, payload: dict[str, Any], wait: int) -> dict[str, Any]:
    _require_engine()
    _precheck_paths(payload)
    job = _store().create(kind, payload)
    handler = (lambda j: ops.asset_job(kind, payload, j))
    _store().submit(job["job_id"], handler)
    if wait:
        done = _store().wait(job["job_id"], float(wait))
        return done or job
    return {"job_id": job["job_id"], "status": job["status"],
            "poll_url": f"/jobs/{job['job_id']}", "created_at": job["created_at"],
            "hint": JOB_TIMEOUT_HINT}


def _submit_op(kind: str, payload: dict[str, Any], handler, wait: int) -> dict[str, Any]:
    _require_engine()
    _precheck_paths(payload)
    job = _store().create(kind, payload)
    _store().submit(job["job_id"], lambda j: handler(payload, j))
    if wait:
        done = _store().wait(job["job_id"], float(wait))
        return done or job
    return {"job_id": job["job_id"], "status": job["status"],
            "poll_url": f"/jobs/{job['job_id']}", "created_at": job["created_at"],
            "hint": JOB_TIMEOUT_HINT}


# --------------------------------------------------------------------------- meta
@app.get("/", include_in_schema=False)
def root() -> RedirectResponse:
    return RedirectResponse("/docs")


@app.get("/health", tags=["meta"], summary="健康检查")
def health() -> dict[str, Any]:
    writable = True
    detail = "ok"
    try:
        probe = settings.temp_root / ".health"
        probe.write_text(str(time.time()), encoding="utf-8")
        probe.unlink()
    except OSError as exc:
        writable, detail = False, f"temp 目录不可写：{exc}"
    ready = engine.engine_ready() and writable and job_store is not None
    exchange_writable = settings.ensure_exchange()
    return {
        "status": "ok" if ready else "degraded",
        "version": settings.version,
        "uptime_s": int(time.time() - STARTED_AT),
        "engine_ready": engine.engine_ready(),
        "engine_error": engine.engine_error(),
        "asset_root": str(settings.asset_root),
        "asset_root_writable": writable,
        "exchange_root": str(settings.exchange_root),
        "exchange_writable": exchange_writable,
        "detail": detail,
        "jobs": _store().counts() if job_store else {},
    }


@app.get("/capabilities", tags=["meta"], summary="真实可用的能力、版本与限制")
def capabilities() -> dict[str, Any]:
    engine_info = engine.engine_info()
    templates_doc = {name: doc for name, doc in templates.TEMPLATE_DOCS.items()}
    endpoints = {
        "GET /health": {"available": True, "notes": "引擎不可用时 status=degraded"},
        "GET /capabilities": {"available": True},
        "GET /jobs": {"available": True, "notes": "最近任务列表"},
        "GET /jobs/{job_id}": {"available": True},
        "POST /assets/upload": {"available": True, "limits": {"max_mb": settings.max_upload_mb}},
        "POST /assets/character": {
            "available": engine.engine_ready(),
            "modes": {"template": "内置 32x32 chibi 参数化模板（自研）",
                       "build_script": "执行上传的 build.py（上游真实契约）",
                       "source_image": "pixelpipe 确定性清理（需要已有图片）"},
        },
        "POST /assets/scene": {
            "available": engine.engine_ready(),
            "modes": {"template": "内置 96x64 场景模板（自研，静态背景）",
                       "build_script": "执行上传的 build.py",
                       "source_image": "pixelpipe 确定性清理"},
        },
        "POST /assets/prop": {
            "available": engine.engine_ready(),
            "modes": {"template": "内置 16x16 道具模板（自研，6 种类型）",
                       "build_script": "执行上传的 build.py",
                       "source_image": "pixelpipe 确定性清理"},
        },
        "POST /assets/spritesheet": {"available": engine.engine_ready(),
                                     "notes": "切帧 + 重排 + Aseprite 兼容 JSON"},
        "POST /assets/animation": {"available": engine.engine_ready(),
                                   "notes": "逐帧时长 / tag / GIF + sheet + JSON"},
        "POST /assets/transform": {"available": engine.engine_ready(),
                                   "notes": "整数缩放 / 裁切 / 调色板锁定，只输出 PNG"},
        "POST /assets/validate": {"available": engine.engine_ready(),
                                  "notes": "同步执行，返回逐项 checks"},
        "POST /assets/register": {"available": True,
                                  "notes": "资产入库：<category>/<name> 统一 ID，校验目录与 PNG"},
        "GET /assets/index": {"available": True,
                              "notes": "注册表：类别、版本、审批状态、内容哈希"},
        "POST /assets/approve": {"available": True,
                                 "notes": "审核通过并绑定当前内容哈希；内容变化后审批自动失效"},
        "POST /delivery/export": {"available": settings.ensure_exchange(),
                                  "notes": "生成 bundle 到 /exchange/outbox（原子提交 + sha256）"},
        "GET /delivery/bundles": {"available": True},
        "GET /delivery/bundles/{bundle_id}": {"available": True},
        "POST /delivery/verify": {"available": True, "notes": "逐文件复核 bundle 完整性"},
        "GET /delivery/status": {"available": True,
                                 "notes": "交换目录挂载/可写性与最近 bundle"},
    }
    return {
        "service": {
            "name": "asset-service",
            "version": settings.version,
            "role": "asset execution layer (no AI generation inside)",
            "openapi": "/openapi.json",
            "docs": "/docs",
        },
        "versions": engine_info,
        "modes": {
            "template": "self_implemented_template —— 本服务自研的参数化绘制，用上游引擎落像素",
            "build_script": "upstream_build_script —— 上游项目的真实工作方式（脚本即作品源码）",
            "source_image": "upstream_pixelpipe_pipeline —— 上游 pixelpipe 的清理/锁色能力",
            "sheet_repack": "upstream_engine_repack — 上游 save_spritesheet 能力",
            "animation": "upstream_engine_animation —— 上游 set_duration/tag/save_gif 能力",
        },
        "palettes": engine.palette_names(),
        "templates": templates_doc,
        "endpoints": endpoints,
        "limits": {
            "job_workers": settings.job_workers,
            "job_timeout_s": settings.job_timeout_s,
            "max_upload_mb": settings.max_upload_mb,
            "max_script_kb": settings.max_script_kb,
            "allow_build_script": settings.allow_build_script,
            "allow_source_image": settings.allow_source_image,
            "integer_scaling_only": True,
        },
        "not_available": [
            "容器内没有任何文生图/扩散模型：构图、配色、造型由 n8n + LLM 侧决定（标记为 AI 依赖）",
            "LPC 64x64 通用人形表（scripts/lpc.py）随镜像提供但尚未封装成 HTTP 接口",
            "视差分层场景、Autotile 47-blob 自动拼接未实现",
            "Godot 工程不挂载进容器（避免整目录可写风险）：资产经 /exchange/outbox 交付，"
            "由 Windows 侧 tools/godot_delivery 校验后原子安装",
        ],
        "godot": _godot_status(),
        "delivery": {
            "exchange_root": str(settings.exchange_root),
            "exchange_writable": settings.ensure_exchange(),
            "require_approval": settings.delivery_require_approval,
            "categories": list(registry.CATEGORIES),
            "bundle_layout": "outbox/<bundle_id>/{manifest.json,files/<category>/<name>/...}",
            "import_tool": "tools/godot_delivery/godot_delivery.py（Windows 侧，独立进程）",
            "flow": ["generate", "register(入库)", "approve(审核)", "export(交付)", "import(Windows 安装)"],
        },
    }


def _godot_status() -> dict[str, Any]:
    root = settings.godot_project_root
    found = bool(root) and (Path(root) / "project.godot").exists()
    if found:
        return {
            "project_found": True,
            "root": root,
            "note": "工程路径仅用于只读核对；资产写入仍走 /exchange，由 Windows 导入器执行",
        }
    return {
        "project_found": False,
        "root": root or None,
        "note": ("未挂载 Godot 工程（这是有意的：容器不持有工程写权限）。"
                 "资产经 /exchange/outbox 交付，Windows 侧 tools/godot_delivery 校验后"
                 "原子安装到 res://assets/delivered，并生成 catalog.json。"),
        "verified": False,
    }


# --------------------------------------------------------------------------- assets
ASSET_DOC = (
    "异步任务：默认返回 202 + job_id；加 `?wait=30` 可直接阻塞取结果。\n\n"
    "source=template 用内置模板（params 见 /capabilities.templates）；"
    "source=build_script 执行上传的像素脚本；source=source_image 走确定性清理。"
)


@app.post("/assets/character", tags=["assets"], status_code=202, summary="制作角色资产", description=ASSET_DOC)
def make_character(req: AssetRequest, wait: int = Query(0, ge=0, le=120, description="阻塞等待秒数")):
    return _submit("character", req.model_dump(), wait)


@app.post("/assets/scene", tags=["assets"], status_code=202, summary="制作场景资产", description=ASSET_DOC)
def make_scene(req: AssetRequest, wait: int = Query(0, ge=0, le=120)):
    return _submit("scene", req.model_dump(), wait)


@app.post("/assets/prop", tags=["assets"], status_code=202, summary="制作道具资产", description=ASSET_DOC)
def make_prop(req: AssetRequest, wait: int = Query(0, ge=0, le=120)):
    return _submit("prop", req.model_dump(), wait)


@app.post("/assets/spritesheet", tags=["assets"], status_code=202, summary="处理精灵图（切帧/重排/出 JSON）")
def make_sheet(req: SpritesheetRequest, wait: int = Query(0, ge=0, le=120)):
    return _submit_op("spritesheet", req.model_dump(), ops.sheet_job, wait)


@app.post("/assets/animation", tags=["assets"], status_code=202, summary="处理动画资产（GIF + sheet + 帧时长）")
def make_animation(req: AnimationRequest, wait: int = Query(0, ge=0, le=120)):
    return _submit_op("animation", req.model_dump(), ops.animation_job, wait)


@app.post("/assets/transform", tags=["assets"], status_code=202, summary="缩放 / 裁切 / 调色板锁定（PNG 输出）")
def make_transform(req: TransformRequest, wait: int = Query(0, ge=0, le=120)):
    return _submit_op("transform", req.model_dump(), ops.transform_job, wait)


@app.post("/assets/validate", tags=["assets"], summary="校验资产（格式/尺寸/透明/色数/孤立像素/JSON 一致性）")
def validate_asset(req: ValidateRequest) -> dict[str, Any]:
    _require_engine()
    return ops.validate_request(req.model_dump())


@app.post("/assets/upload", tags=["assets"], summary="上传待处理图片到 temp/uploads")
async def upload(file: UploadFile = File(...)) -> dict[str, Any]:
    filename = safe_filename(file.filename or "upload.png", allowed_ext=(".png", ".gif"))
    limit = settings.max_upload_mb * 1024 * 1024
    data = await file.read(limit + 1)
    if len(data) > limit:
        raise BadRequest(f"文件超过 {settings.max_upload_mb}MB 上限", "FILE_TOO_LARGE")
    if not data:
        raise BadRequest("空文件", "EMPTY_FILE")
    dest = settings.upload_dir / f"{uuid.uuid4().hex[:8]}_{filename}"
    dest.write_bytes(data)
    if not dest.exists() or dest.stat().st_size != len(data):
        raise ApiError(500, "UPLOAD_FAILED", "写入临时目录失败")
    return {"path": f"uploads/{dest.name}", "size_bytes": len(data),
            "note": "该路径可直接作为 source_image / input 参数（相对 temp 根）"}


# --------------------------------------------------------------------------- delivery
@app.get("/assets/index", tags=["delivery"], summary="资产注册表（统一 ID / 类别 / 版本 / 审批）")
def assets_index(category: str | None = Query(None,
                                              pattern=r"^(character|action|expression|prop|scene|effect)$")):
    rows = registry.registry.list(category)
    return {
        "schema": "asset-registry/1",
        "categories": list(registry.CATEGORIES),
        "count": len(rows),
        "assets": rows,
    }


@app.post("/assets/register", tags=["delivery"], summary="资产入库：绑定 <category>/<name> 统一 ID")
def register_asset(req: RegisterRequest) -> dict[str, Any]:
    return registry.registry.register(
        req.asset_id, source_dir=req.source_dir, display_name=req.display_name,
        tags=req.tags, metadata=req.metadata)


@app.post("/assets/approve", tags=["delivery"], summary="审核通过：绑定当前内容哈希")
def approve_asset(req: ApproveRequest) -> dict[str, Any]:
    return registry.registry.approve(req.asset_id, req.reviewer, req.note)


@app.post("/delivery/export", tags=["delivery"], summary="导出交付包到 /exchange/outbox")
def delivery_export(req: DeliveryExportRequest) -> dict[str, Any]:
    return delivery.export_bundle(req.asset_id, note=req.note,
                                  target_project=req.target_project)


@app.get("/delivery/bundles", tags=["delivery"], summary="交换目录中的交付包列表")
def delivery_bundles(limit: int = Query(50, ge=1, le=500)) -> dict[str, Any]:
    rows = delivery.list_bundles(limit)
    return {"count": len(rows), "bundles": rows}


@app.get("/delivery/bundles/{bundle_id}", tags=["delivery"], summary="读取 bundle manifest")
def delivery_bundle_detail(bundle_id: str,
                           verify: bool = Query(False, description="是否同时做完整性校验")):
    if not delivery.BUNDLE_RE.match(bundle_id):
        raise BadRequest("bundle_id 必须是 12 位小写十六进制", "INVALID_BUNDLE_ID")
    manifest = settings.exchange_outbox / bundle_id / "manifest.json"
    if not manifest.is_file():
        raise NotFound(f"bundle 不存在：{bundle_id}", {"bundle_id": bundle_id})
    try:
        body = json.loads(manifest.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ApiError(500, "MANIFEST_UNREADABLE", f"manifest 无法解析：{exc}")
    out: dict[str, Any] = {"bundle_id": bundle_id, "manifest": body}
    if verify:
        out["verify"] = delivery.verify_bundle(bundle_id)
    return out


@app.post("/delivery/verify", tags=["delivery"], summary="逐文件复核 bundle 完整性")
def delivery_verify(req: DeliveryVerifyRequest) -> dict[str, Any]:
    return delivery.verify_bundle(req.bundle_id)


@app.get("/delivery/status", tags=["delivery"], summary="交换目录状态与最近交付")
def delivery_status() -> dict[str, Any]:
    return delivery.exchange_status()


# --------------------------------------------------------------------------- jobs
@app.get("/jobs", tags=["jobs"], summary="最近任务")
def list_jobs(limit: int = Query(20, ge=1, le=200),
              status: str | None = Query(None, pattern=r"^(queued|running|succeeded|failed)$")):
    return {"jobs": _store().list(limit=limit, status=status), "counts": _store().counts()}


@app.get("/jobs/{job_id}", tags=["jobs"], response_model=JobView, summary="查询任务状态与结果")
def get_job(job_id: str) -> dict[str, Any]:
    job = _store().get(job_id)
    if not job:
        raise NotFound(f"任务 {job_id} 不存在", {"job_id": job_id})
    return job
