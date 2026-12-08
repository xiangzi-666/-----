from pathlib import Path

from huggingface_hub import snapshot_download

MODEL = 'FunAudioLLM/Fun-CosyVoice3-0.5B-2512'
REVISION = '29e01c4e8d000f4bcd70751be16fa94bf3d85a18'
DIRECTORY = Path('/models/cosyvoice3')
FILES = (
    'cosyvoice3.yaml', 'llm.pt', 'flow.pt', 'hift.pt', 'campplus.onnx',
    'speech_tokenizer_v3.onnx', 'CosyVoice-BlankEN/config.json',
    'CosyVoice-BlankEN/model.safetensors',
)


def verify_model(directory):
    missing = [name for name in FILES if not (directory / name).is_file() or not (directory / name).stat().st_size]
    if missing:
        raise RuntimeError('缺少模型文件：' + ', '.join(missing))


if __name__ == '__main__':
    snapshot_download(repo_id=MODEL, revision=REVISION, local_dir=DIRECTORY, token=False,
                      allow_patterns=[*FILES, 'CosyVoice-BlankEN/*'], max_workers=4)
    verify_model(DIRECTORY)
