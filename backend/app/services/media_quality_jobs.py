"""Dedicated bounded job store for the Improve Quality hub."""

from __future__ import annotations

import threading

from app.config import MEDIA_QUALITY_JOB_MAX_CONCURRENT
from app.services.video_jobs import VideoJobStore

_store: VideoJobStore | None = None
_lock = threading.Lock()


def get_media_quality_job_store() -> VideoJobStore:
    """One render slot per owner by default; independent of video render jobs."""
    global _store
    with _lock:
        if _store is None:
            _store = VideoJobStore(max_concurrent=MEDIA_QUALITY_JOB_MAX_CONCURRENT)
        return _store
