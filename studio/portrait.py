import os
import hmac
import subprocess
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from uuid import UUID

from fastapi import FastAPI, Header, HTTPException

app = FastAPI()
folder = Path('/data/videos')
lock = Lock()
worker_key = Path('/run/studio-worker.key').read_text(encoding='utf-8').strip()


@app.get('/health')
def health():
    return {'ready': folder.is_dir()}


@app.post('/portrait/{job_id}')
def portrait(job_id: UUID, x_studio_key: str = Header(default='')):
    if not hmac.compare_digest(x_studio_key, worker_key):
        raise HTTPException(401, '执行密钥无效')
    source = folder / f'{job_id}-native.mp4'
    output = folder / f'{job_id}-portrait.mp4'
    if not source.is_file():
        raise HTTPException(404, '找不到需要竖屏合成的原片')
    with lock, NamedTemporaryFile(dir=folder, suffix='.mp4', delete=False) as stream:
        scratch = Path(stream.name)
        try:
            subprocess.run([
                'ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', str(source),
                '-map', '0:v:0', '-map', '0:a?',
                '-vf', 'scale=iw*8:ih*8:flags=neighbor,crop=810:1440:(iw-810)/2:0,setsar=1',
                '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p',
                '-c:a', 'copy', '-movflags', '+faststart', str(scratch),
            ], check=True, timeout=480, capture_output=True)
            os.replace(scratch, output)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
            raise HTTPException(422, '竖屏裁切失败') from error
        finally:
            scratch.unlink(missing_ok=True)
    return {'output': f'videos/{output.name}', 'width': 810, 'height': 1440}
