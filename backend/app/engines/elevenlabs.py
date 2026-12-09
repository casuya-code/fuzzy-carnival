import hashlib
import json
import logging
import re
import threading
import uuid
from pathlib import Path

from elevenlabs import ElevenLabs

from app.config import (
    ELEVENLABS_API_KEY,
    ELEVENLABS_DEFAULT_VOICE_ID,
    ELEVENLABS_ENABLE_CLONING,
    ELEVENLABS_MODEL_ID,
    ELEVENLABS_SIMILARITY_BOOST,
    ELEVENLABS_SPEED,
    ELEVENLABS_STABILITY,
    ELEVENLABS_STRIP_STAGE_DIRECTIONS,
    ELEVENLABS_STYLE,
    ELEVENLABS_USE_SPEAKER_BOOST,
    TEMP_AUDIO_DIR,
)
from app.engines.base import BaseTTSEngine
from app.services.path_utils import mp3_output_path as _mp3_path
from app.services.timeline_service import (
    extract_audio_bytes_from_elevenlabs_timestamps_response,
    extract_timeline_from_elevenlabs_timestamps_response,
)

logger = logging.getLogger(__name__)


class ElevenLabsQuotaExceededError(RuntimeError):
    """Raised when ElevenLabs returns HTTP 429 / quota exceeded."""


class ElevenLabsCloningUnavailableError(RuntimeError):
    """Raised when Instant Voice Cloning is not available for the account/plan."""


class ElevenLabsEngine(BaseTTSEngine):
    name = "elevenlabs"
    ram_gb = 0.0  # cloud SDK/API, no local model RAM

    def __init__(self) -> None:
        super().__init__()
        self._client: ElevenLabs | None = None
        self._voice_cache: dict[str, str] = {}
        self._voice_cache_lock = threading.Lock()
        self._voice_cache_path = TEMP_AUDIO_DIR / "elevenlabs_voice_cache.json"
        self._last_timeline: list[dict] | None = None
        self._last_timeline_source: str | None = None
        self._load_voice_cache()

    def get_last_timeline(self) -> tuple[list[dict] | None, str | None]:
        return self._last_timeline, self._last_timeline_source

    def _load_voice_cache(self) -> None:
        try:
            if self._voice_cache_path.exists():
                data = json.loads(self._voice_cache_path.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    self._voice_cache = {str(k): str(v) for k, v in data.items() if v}
        except Exception as e:
            logger.warning(
                "Could not load ElevenLabs voice cache %s: %s",
                self._voice_cache_path,
                e,
            )
            self._voice_cache = {}

    def _save_voice_cache(self) -> None:
        try:
            self._voice_cache_path.parent.mkdir(parents=True, exist_ok=True)
            self._voice_cache_path.write_text(
                json.dumps(self._voice_cache, indent=2), encoding="utf-8"
            )
        except Exception as e:
            logger.warning(
                "Could not save ElevenLabs voice cache %s: %s",
                self._voice_cache_path,
                e,
            )

    def _client_or_raise(self) -> ElevenLabs:
        if not ELEVENLABS_API_KEY:
            raise RuntimeError("ElevenLabs is not configured (set ELEVENLABS_API_KEY)")
        if self._client is None:
            self._client = ElevenLabs(api_key=ELEVENLABS_API_KEY)
        return self._client

    def load(self) -> None:
        # No local weights to load. Keep SDK client lazy.
        self._loaded = True
        self.model = object()

    def unload(self) -> None:
        self._client = None
        self.model = None
        self._loaded = False

    def _is_quota_error(self, exc: Exception) -> bool:
        msg = str(exc).lower()
        status = getattr(exc, "status_code", None) or getattr(
            getattr(exc, "response", None), "status_code", None
        )
        body = getattr(exc, "body", None)
        body_text = str(body).lower() if body is not None else ""
        return (
            status == 429
            or "429" in msg
            or "quota" in msg
            or "rate limit" in msg
            or "quota" in body_text
        )

    def _is_cloning_unavailable_error(self, exc: Exception) -> bool:
        status = getattr(exc, "status_code", None) or getattr(
            getattr(exc, "response", None), "status_code", None
        )
        body = getattr(exc, "body", None)
        msg = str(exc).lower()

        code = ""
        detail_status = ""
        detail_type = ""
        message = ""
        if isinstance(body, dict):
            detail = body.get("detail")
            if isinstance(detail, dict):
                code = str(detail.get("code", "")).lower()
                detail_status = str(detail.get("status", "")).lower()
                detail_type = str(detail.get("type", "")).lower()
                message = str(detail.get("message", "")).lower()
            elif isinstance(detail, str):
                message = detail.lower()

        haystack = " ".join([msg, code, detail_status, detail_type, message])
        if "can_not_use_instant_voice_cloning" in haystack:
            return True
        if "instant voice cloning" in haystack and (
            "plan" in haystack
            or "subscription" in haystack
            or "upgrade" in haystack
            or "payment" in haystack
        ):
            return True
        if code in {"paid_plan_required", "payment_required"} and (
            "clone" in haystack or "voice" in haystack
        ):
            return True
        if status == 403 and ("clone" in haystack or "voice" in haystack):
            return True
        return False

    def _clone_cache_key(self, reference_audio_path: str) -> str:
        p = Path(reference_audio_path)
        try:
            h = hashlib.sha256()
            with p.open("rb") as f:
                for chunk in iter(lambda: f.read(1024 * 1024), b""):
                    h.update(chunk)
            return h.hexdigest()
        except Exception:
            try:
                st = p.stat()
                basis = f"{p.name}|{st.st_size}|{int(st.st_mtime)}"
            except Exception:
                basis = p.name
            return hashlib.sha256(basis.encode("utf-8")).hexdigest()

    def _get_or_create_cloned_voice_id(self, reference_audio_path: str) -> str:
        if not ELEVENLABS_ENABLE_CLONING:
            raise RuntimeError(
                "ElevenLabs voice cloning is not enabled (set ELEVENLABS_ENABLE_CLONING=true)"
            )

        ref = Path(reference_audio_path)
        if not ref.exists():
            raise RuntimeError("Reference audio file not found for ElevenLabs cloning")

        cache_key = self._clone_cache_key(reference_audio_path)
        with self._voice_cache_lock:
            cached = self._voice_cache.get(cache_key)
        if cached:
            return cached

        client = self._client_or_raise()
        name = f"Yakodonyo IVC {cache_key[:8]}"
        try:
            with ref.open("rb") as f:
                # SDK v2 IVC: create instant voice clone from uploaded sample(s)
                created = client.voices.ivc.create(
                    name=name,
                    files=[f],
                    remove_background_noise=True,
                    description="Auto-created voice clone for Yakodonyo TTS",
                )
        except Exception as e:
            if self._is_quota_error(e):
                raise ElevenLabsQuotaExceededError(
                    "ElevenLabs quota/rate limit exceeded (HTTP 429)"
                )
            if self._is_cloning_unavailable_error(e):
                raise ElevenLabsCloningUnavailableError(
                    "Instant voice cloning is not available on your current ElevenLabs plan. Use a preset voice or upgrade your ElevenLabs plan to enable cloning."
                )
            raise RuntimeError(f"ElevenLabs voice cloning failed: {e}")

        voice_id = getattr(created, "voice_id", None) or (
            created.get("voice_id") if isinstance(created, dict) else None
        )
        if not voice_id:
            raise RuntimeError("ElevenLabs voice cloning failed: no voice_id returned")

        with self._voice_cache_lock:
            self._voice_cache[cache_key] = str(voice_id)
            self._save_voice_cache()
        return str(voice_id)

    def _prepare_text(self, text: str) -> str:
        """Strip stage directions that ElevenLabs TTS would read literally.

        The ElevenLabs web studio can feel "right" because the script is entered as
        speakable text (or with model-specific audio tags). Free-form directions like
        "[hopeful, dreamy]" or "[soft inhale]" are not supported by flash/multilingual
        models and are often spoken or rendered awkwardly through the API.
        """
        if not ELEVENLABS_STRIP_STAGE_DIRECTIONS:
            return text

        stage_direction_re = re.compile(r"^\s*\[([^\]]+)\]\s*$")
        only_directions_re = re.compile(r"^(?:\s*\[[^\]]+\]\s*)+$")
        bracketed_direction_re = re.compile(r"\s*\[([^\]]+)\]\s*")
        pause_cues = {"pause", "beat", "silence", "short pause", "long pause", "breath"}

        lines: list[str] = []
        for raw in text.splitlines():
            if not raw.strip():
                lines.append("")
                continue

            m = stage_direction_re.match(raw)
            if m:
                cue = m.group(1).strip().lower()
                # Keep an actual pause in the script; drop acting/sound directions.
                if cue in pause_cues:
                    lines.append("...")
                # else: drop non-spoken direction (e.g. "soft inhale", "hopeful, dreamy")
                continue

            # Line contains only bracketed directions, e.g. "[pause] [soft inhale]"
            if only_directions_re.match(raw):
                cues = [c.strip().lower() for c in re.findall(r"\[([^\]]+)\]", raw)]
                if any(c in pause_cues for c in cues):
                    lines.append("...")
                continue

            # Remove inline bracketed directions but keep the spoken words.
            def _replace_inline(m: re.Match[str]) -> str:
                cue = m.group(1).strip().lower()
                return " ... " if cue in pause_cues else " "

            cleaned = bracketed_direction_re.sub(_replace_inline, raw)
            cleaned = re.sub(r"\s{2,}", " ", cleaned).strip()
            if cleaned:
                lines.append(cleaned)

        # Collapse excessive blank lines created by removed directions.
        prepared = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
        return prepared or text.strip()

    def _voice_settings(self, speaking_rate: float | None = None) -> dict:
        """Build ElevenLabs voice settings to match Studio-style tuning."""
        speed = ELEVENLABS_SPEED
        if speaking_rate is not None:
            try:
                speed = float(speaking_rate)
            except (TypeError, ValueError):
                speed = ELEVENLABS_SPEED
        # ElevenLabs accepts speed roughly in 0.7..1.2; clamp defensively.
        speed = max(0.7, min(1.2, speed))
        settings = {
            "stability": ELEVENLABS_STABILITY,
            "similarity_boost": ELEVENLABS_SIMILARITY_BOOST,
            "style": ELEVENLABS_STYLE,
            "use_speaker_boost": ELEVENLABS_USE_SPEAKER_BOOST,
        }
        # Only send speed when it meaningfully differs from default to avoid
        # compatibility issues with models/endpoints that don't accept it.
        if abs(speed - 1.0) > 0.01:
            settings["speed"] = speed
        return settings

    def _resolve_voice_id(self, reference_audio_path) -> str:
        if reference_audio_path and ELEVENLABS_ENABLE_CLONING:
            return self._get_or_create_cloned_voice_id(str(reference_audio_path))
        return ELEVENLABS_DEFAULT_VOICE_ID or "nPczCjzI2devNBz1zQrb"

    def synthesize(
        self,
        text: str,
        reference_audio_path=None,
        output_path=None,
        speaking_rate=None,
    ) -> str:
        client = self._client_or_raise()
        model_id = ELEVENLABS_MODEL_ID or "eleven_flash_v2_5"
        prepared_text = self._prepare_text(text)
        voice_settings = self._voice_settings(speaking_rate)
        self._last_timeline = None
        self._last_timeline_source = None

        if output_path is None:
            output_path = str(TEMP_AUDIO_DIR / f"elevenlabs_{uuid.uuid4().hex}.mp3")
        else:
            output_path = _mp3_path(output_path)

        Path(output_path).parent.mkdir(parents=True, exist_ok=True)

        # Try once; if a cached cloned voice is invalid, recreate and retry once.
        for attempt in range(2):
            try:
                voice_id = self._resolve_voice_id(reference_audio_path)
                base_kwargs = dict(
                    voice_id=voice_id,
                    text=prepared_text,
                    model_id=model_id,
                    output_format="mp3_44100_128",
                )
                kwargs_with_settings = {**base_kwargs, "voice_settings": voice_settings}

                # Prefer timestamps/alignment when available; fall back to plain TTS if unsupported/fails.
                try:
                    try:
                        ts_resp = client.text_to_speech.convert_with_timestamps(**kwargs_with_settings)
                    except TypeError as te:
                        if "voice_settings" not in str(te):
                            raise
                        ts_resp = client.text_to_speech.convert_with_timestamps(**base_kwargs)
                    audio_bytes = (
                        extract_audio_bytes_from_elevenlabs_timestamps_response(ts_resp)
                    )
                    if not audio_bytes:
                        raise RuntimeError(
                            "No audio returned from convert_with_timestamps"
                        )
                    with open(output_path, "wb") as f:
                        f.write(audio_bytes)
                    try:
                        timeline = extract_timeline_from_elevenlabs_timestamps_response(
                            ts_resp
                        )
                        if timeline:
                            self._last_timeline = timeline
                            self._last_timeline_source = "provider"
                    except Exception as e:
                        logger.debug("ElevenLabs timeline extraction failed: %s", e)
                        self._last_timeline = None
                        self._last_timeline_source = None
                    return output_path
                except ElevenLabsQuotaExceededError:
                    raise
                except ElevenLabsCloningUnavailableError:
                    raise
                except Exception as ts_e:
                    if self._is_quota_error(ts_e):
                        raise ElevenLabsQuotaExceededError(
                            "ElevenLabs quota/rate limit exceeded (HTTP 429)"
                        )
                    if self._is_cloning_unavailable_error(ts_e):
                        raise ElevenLabsCloningUnavailableError(
                            "Instant voice cloning is not available on your current ElevenLabs plan. Use a preset voice or upgrade your ElevenLabs plan to enable cloning."
                        )
                    # Fallback to plain audio generation for maximum compatibility.
                    logger.debug("ElevenLabs timestamps path failed, falling back to convert: %s", ts_e)
                    self._last_timeline = None
                    self._last_timeline_source = None

                try:
                    audio = client.text_to_speech.convert(**kwargs_with_settings)
                except TypeError as te:
                    if "voice_settings" not in str(te):
                        raise
                    audio = client.text_to_speech.convert(**base_kwargs)
                with open(output_path, "wb") as f:
                    for chunk in audio:
                        if chunk:
                            f.write(chunk)
                return output_path
            except ElevenLabsQuotaExceededError:
                raise
            except ElevenLabsCloningUnavailableError:
                raise
            except Exception as e:
                if self._is_quota_error(e):
                    raise ElevenLabsQuotaExceededError(
                        "ElevenLabs quota/rate limit exceeded (HTTP 429)"
                    )
                if self._is_cloning_unavailable_error(e):
                    raise ElevenLabsCloningUnavailableError(
                        "Instant voice cloning is not available on your current ElevenLabs plan. Use a preset voice or upgrade your ElevenLabs plan to enable cloning."
                    )

                # If cached cloned voice became invalid, drop cache entry and retry once.
                if (
                    attempt == 0
                    and reference_audio_path
                    and ELEVENLABS_ENABLE_CLONING
                    and (
                        "404" in str(e)
                        or "voice" in str(e).lower()
                        and "not" in str(e).lower()
                    )
                ):
                    try:
                        cache_key = self._clone_cache_key(str(reference_audio_path))
                        with self._voice_cache_lock:
                            self._voice_cache.pop(cache_key, None)
                            self._save_voice_cache()
                        continue
                    except Exception as evict_error:
                        logger.warning(
                            "Could not evict invalid ElevenLabs voice cache entry: %s",
                            evict_error,
                        )

                if not ELEVENLABS_API_KEY:
                    raise RuntimeError(
                        "ElevenLabs is not configured (set ELEVENLABS_API_KEY)"
                    )
                raise RuntimeError(f"ElevenLabs TTS failed: {e}")

        # Unreachable: the loop above always returns or raises on every path.
        raise RuntimeError("ElevenLabs TTS failed: exhausted retry attempts")
