import json
import os
import hmac
import subprocess
import tempfile
from pathlib import Path
from threading import Lock
from uuid import UUID

from fastapi import FastAPI, Header, HTTPException

from portrait_geometry import (
    CANVAS_HEIGHT,
    CANVAS_WIDTH,
    OUTPUT_HEIGHT,
    OUTPUT_WIDTH,
    build_filter,
    portrait_window,
    probe_payload,
    verify_output,
)

app = FastAPI()
folder = Path("/data/videos")
lock = Lock()
worker_key_file = Path("/run/studio-worker.key")
FFMPEG = os.environ.get("FFMPEG_BIN", "ffmpeg")
FFPROBE = os.environ.get("FFPROBE_BIN", "ffprobe")
FFMPEG_THREADS = os.environ.get("FFMPEG_THREADS", "").strip()
PROBE_ENTRIES = (
    "stream=codec_type,width,height,avg_frame_rate,r_frame_rate,"
    "nb_frames,pix_fmt,sample_aspect_ratio"
)


def _worker_key() -> str:
    try:
        return worker_key_file.read_text(encoding="utf-8").strip()
    except OSError as error:
        raise HTTPException(503, "竖屏服务缺少执行密钥") from error


def _probe_json(path: Path) -> dict:
    try:
        completed = subprocess.run([
            FFPROBE, "-v", "error", "-select_streams", "v:0",
            "-show_entries", PROBE_ENTRIES, "-of", "json", str(path),
        ], check=True, timeout=30, capture_output=True, text=True)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
        raise ValueError(f"无法读取视频信息：{path.name}") from error
    try:
        return json.loads(completed.stdout)
    except json.JSONDecodeError as error:
        raise ValueError(f"视频信息不是合法 JSON：{path.name}") from error


@app.get('/health')
def health():
    return {'ready': folder.is_dir() and worker_key_file.is_file()}


@app.get('/portrait/profile')
def profile():
    return {
        **portrait_window(CANVAS_WIDTH, CANVAS_HEIGHT),
        'output': {'width': OUTPUT_WIDTH, 'height': OUTPUT_HEIGHT},
        'filter': build_filter(),
    }


@app.post('/portrait/{job_id}')
def portrait(job_id: UUID, x_studio_key: str = Header(default='')):
    if not hmac.compare_digest(x_studio_key, _worker_key()):
        raise HTTPException(401, '执行密钥无效')
    source = folder / f'{job_id}-native.mp4'
    output = folder / f'{job_id}-portrait.mp4'
    if not source.is_file():
        raise HTTPException(404, '找不到需要竖屏合成的原片')
    try:
        source_info = probe_payload(_probe_json(source))
        window = portrait_window(source_info['width'], source_info['height'])
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    fd, scratch_name = tempfile.mkstemp(dir=folder, suffix='.mp4')
    os.close(fd)
    scratch = Path(scratch_name)
    with lock:
        try:
            command = [
                FFMPEG, '-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', str(source),
                '-map', '0:v:0', '-map', '0:a?',
                '-vf', build_filter(),
                '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p',
            ]
            if FFMPEG_THREADS.isdigit():
                command += ['-threads', FFMPEG_THREADS]
            command += ['-c:a', 'copy', '-movflags', '+faststart', str(scratch)]
            subprocess.run(command, check=True, timeout=480, capture_output=True)
            output_info = verify_output(_probe_json(scratch), source_info.get('frames'))
            os.replace(scratch, output)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
            raise HTTPException(422, '竖屏裁切失败') from error
        except ValueError as error:
            raise HTTPException(422, str(error)) from error
        finally:
            scratch.unlink(missing_ok=True)
    return {
        'output': f'videos/{output.name}',
        'width': output_info['width'],
        'height': output_info['height'],
        'fps': output_info['fps'],
        'frames': output_info['frames'],
        'source': source_info,
        'window': window,
        'filter': build_filter(),
    }
