import base64
import importlib
import io
import sys
import tempfile
import threading
from contextlib import asynccontextmanager
from pathlib import Path

import soundfile as sf
import torch
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from download_model import DIRECTORY, MODEL, verify_model
from pydantic import BaseModel, Field

sys.path.insert(0, '/opt/cosyvoice/third_party/Matcha-TTS')
from cosyvoice.cli.cosyvoice import AutoModel

SAMPLE = Path('/opt/cosyvoice/asset/zero_shot_prompt.wav')
PREFIX = 'You are a helpful assistant.'
LOCK = threading.Lock()

# 官方 cosyvoice3.yaml 同时定义了训练数据管线，加载时会 import pyarrow / pyworld。
# 本服务只做推理，加载期间把这些顶层训练键临时覆盖为空，推理所需键保持不变。
TRAINING_KEYS = (
    'parquet_opener', 'tokenize', 'filter', 'resample', 'truncate',
    'compute_fbank', 'compute_f0', 'parse_embedding', 'shuffle', 'sort',
    'batch', 'padding', 'data_pipeline', 'data_pipeline_gan',
)


def _inference_only(loader):
    def wrapper(stream, overrides=None, *args, **kwargs):
        merged = dict(overrides or {})
        merged.update(dict.fromkeys(TRAINING_KEYS))
        return loader(stream, overrides=merged, *args, **kwargs)
    return wrapper


@asynccontextmanager
async def lifespan(app):
    verify_model(DIRECTORY)
    module = importlib.import_module('cosyvoice.cli.cosyvoice')
    original = module.load_hyperpyyaml
    module.load_hyperpyyaml = _inference_only(original)
    try:
        app.state.engine = AutoModel(model_dir=str(DIRECTORY), fp16=torch.cuda.is_available())
    finally:
        module.load_hyperpyyaml = original
    yield


app = FastAPI(lifespan=lifespan)


class Speech(BaseModel):
    text: str = Field(min_length=1, max_length=500)
    instruction: str = Field(default='请以自然的普通话叙述。', max_length=250)
    speed: float = Field(1, ge=0.7, le=1.4)
    reference: str | None = Field(default=None, max_length=12000000)
    model: str | None = Field(default=None, max_length=160)


@app.get('/health')
def health():
    return {'ready': True, 'model': MODEL, 'cuda_available': torch.cuda.is_available()}


@app.post('/speech')
def speech(request: Speech):
    engine = app.state.engine
    if request.model and request.model != MODEL:
        raise HTTPException(400, '当前未加载所请求的配音模型')
    if not SAMPLE.is_file():
        raise HTTPException(503, '项目试听参考音频缺失')
    instruction = request.instruction.replace('<|endofprompt|>', '')
    with tempfile.TemporaryDirectory() as temporary:
        reference = SAMPLE
        if request.reference:
            try:
                raw = base64.b64decode(request.reference, validate=True)
                info = sf.info(io.BytesIO(raw))
                if info.format != 'WAV' or not 2 <= info.duration <= 30:
                    raise ValueError('duration')
                reference = Path(temporary) / 'reference.wav'
                reference.write_bytes(raw)
            except (ValueError, RuntimeError) as error:
                raise HTTPException(400, '音色参考需要 2 到 30 秒的有效 WAV') from error
        with LOCK, torch.inference_mode():
            parts = [part['tts_speech'].detach().cpu().flatten() for part in engine.inference_instruct2(
                request.text, f'{PREFIX} {instruction}<|endofprompt|>', str(reference),
                stream=False, speed=request.speed)]
    if not parts:
        raise HTTPException(502, '模型没有生成音频')
    audio = torch.cat(parts)
    output = io.BytesIO()
    sf.write(output, audio.numpy(), engine.sample_rate, format='WAV', subtype='PCM_16')
    return Response(output.getvalue(), media_type='audio/wav', headers={
        'X-Audio-Duration': str(len(audio) / engine.sample_rate), 'X-TTS-Model': MODEL})
