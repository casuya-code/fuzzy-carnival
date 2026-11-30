"""
Pre-fetch model weights during Docker build so the container starts fast.
Run: python scripts/download_weights.py

Set PREFETCH_STRICT=1 to fail the build if any required prefetch fails.
"""
import os
import sys

# Local imports need the backend root on sys.path before anything else runs.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# Coqui XTTS asks for license acceptance interactively on first download.
# Prefetch runs unattended (Docker build / CI), so accept it up front.
os.environ.setdefault("COQUI_TOS_AGREED", "1")

from app.config import (  # noqa: E402
    AFRISPEECH_CONFIG,
    ENABLE_MEDIA_QUALITY_AI,
    HF_TOKEN,
    MEDIA_QUALITY_AI_MODEL_PATH,
    MEDIA_QUALITY_AI_MODEL_URL,
    MMS_MODEL_ID,
    PREFETCH_STRICT,
    WEIGHTS_DIR,
)

if HF_TOKEN:
    os.environ.setdefault("HF_TOKEN", HF_TOKEN)


def _prefetch(name: str, download) -> None:
    try:
        download()
        print(f"Prefetched {name}")
    except Exception as e:
        if PREFETCH_STRICT:
            raise RuntimeError(f"Required prefetch failed for {name}: {e}") from e
        print(f"Skip {name}: {e}")


def prefetch_kyutai() -> None:
    """Match KyutaiPocketEngine.load(): pocket-tts 'english' via the shared HF cache."""
    from pocket_tts import TTSModel

    TTSModel.load_model("english")


def prefetch_afrispeech() -> None:
    """Match AfriSpeechPocketEngine.load() exactly (configured model or 'english')."""
    from pocket_tts import TTSModel

    if AFRISPEECH_CONFIG:
        TTSModel.load_model(config=AFRISPEECH_CONFIG)
    else:
        TTSModel.load_model("english")


def prefetch_mms() -> None:
    """Match MmsSwahiliFallbackEngine.load(): per-model cache dir under weights/mms."""
    from transformers import AutoTokenizer, VitsModel

    cache_dir = WEIGHTS_DIR / "mms" / MMS_MODEL_ID.replace("/", "__")
    cache_dir.mkdir(parents=True, exist_ok=True)
    AutoTokenizer.from_pretrained(MMS_MODEL_ID, cache_dir=str(cache_dir), token=HF_TOKEN or None)
    VitsModel.from_pretrained(MMS_MODEL_ID, cache_dir=str(cache_dir), token=HF_TOKEN or None)


def prefetch_xtts() -> None:
    """Keep the existing Coqui XTTS-v2 prefetch used by the Msingi engine."""
    from app.engines.msingi_sauti import MODEL_NAME
    from TTS.api import TTS

    TTS(MODEL_NAME, gpu=False)


def prefetch_media_quality() -> None:
    """Fetch the optional Real-ESRGAN weights only when Pro mode is enabled."""
    from pathlib import Path

    if not ENABLE_MEDIA_QUALITY_AI:
        return
    if MEDIA_QUALITY_AI_MODEL_PATH and Path(MEDIA_QUALITY_AI_MODEL_PATH).is_file():
        return
    if not MEDIA_QUALITY_AI_MODEL_URL:
        raise RuntimeError(
            "ENABLE_MEDIA_QUALITY_AI=1 needs MEDIA_QUALITY_AI_MODEL_PATH or "
            "MEDIA_QUALITY_AI_MODEL_URL"
        )
    if not MEDIA_QUALITY_AI_MODEL_URL.startswith("https://"):
        raise RuntimeError("MEDIA_QUALITY_AI_MODEL_URL must be an HTTPS URL")

    import requests

    target = Path(MEDIA_QUALITY_AI_MODEL_PATH or WEIGHTS_DIR / "RealESRGAN_x4plus.pth")
    target.parent.mkdir(parents=True, exist_ok=True)
    with requests.get(MEDIA_QUALITY_AI_MODEL_URL, stream=True, timeout=120) as response:
        response.raise_for_status()
        with target.open("wb") as out:
            for chunk in response.iter_content(chunk_size=1024 * 1024):
                if chunk:
                    out.write(chunk)


_prefetch("Kyutai Pocket TTS", prefetch_kyutai)
_prefetch("AfriSpeech Pocket TTS", prefetch_afrispeech)
_prefetch("Meta MMS-TTS", prefetch_mms)
_prefetch("XTTS-v2 base (Msingi)", prefetch_xtts)
_prefetch("Real-ESRGAN (Media Quality Pro)", prefetch_media_quality)

print("Weight prefetch complete.")
