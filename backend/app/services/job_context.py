"""Cooperative cancellation and progress plumbing for background jobs.

A contextvar carries the active job into the render helpers. Synchronous callers
have no context, so their behavior (including plain ``subprocess.run``) is
unchanged.
"""

from __future__ import annotations

import contextvars
import subprocess
import threading
import time
from dataclasses import dataclass
from typing import Any, Callable

from app.observability import record


class JobCancelled(Exception):
    """Raised at a job checkpoint when the client cancelled the render."""


@dataclass
class JobContext:
    cancel_event: threading.Event
    progress: Callable[[str, float], None]
    kind: str | None = None
    last_report: dict[str, Any] | None = None


_job_context: contextvars.ContextVar[JobContext | None] = contextvars.ContextVar(
    "video_job_context", default=None
)


def set_job_context(ctx: JobContext):
    return _job_context.set(ctx)


def reset_job_context(token) -> None:
    _job_context.reset(token)


def get_job_context() -> JobContext | None:
    return _job_context.get()


def check_cancelled() -> None:
    ctx = _job_context.get()
    if ctx is not None and ctx.cancel_event.is_set():
        raise JobCancelled()


def report_progress(stage: str, pct: float) -> None:
    ctx = _job_context.get()
    if ctx is None:
        return
    now = time.perf_counter()
    kind = ctx.kind
    if ctx.last_report is not None:
        record(
            "video.stage",
            (now - ctx.last_report["t"]) * 1000,
            stage=ctx.last_report["stage"],
            kind=ctx.last_report.get("kind") or kind,
        )
    ctx.last_report = {"t": now, "stage": stage, "kind": kind}
    ctx.progress(stage, min(100.0, max(0.0, float(pct))))


def _ffmpeg_stderr_text(err: bytes | str | None) -> str:
    if isinstance(err, (bytes, bytearray)):
        return err.decode("utf-8", errors="replace")
    return str(err or "")


def _ffmpeg_vsync_compat(cmd: list[str], err: bytes | str | None) -> list[str] | None:
    """Retry with modern frame-timing flags for newer ffmpeg builds."""
    if "-vsync" not in cmd:
        return None
    text = _ffmpeg_stderr_text(err)
    if "Unrecognized option 'vsync'" not in text and "Option not found" not in text:
        return None
    fixed: list[str] = []
    i = 0
    changed = False
    while i < len(cmd):
        if cmd[i] == "-vsync" and i + 1 < len(cmd):
            value = cmd[i + 1]
            if value == "0":
                fixed.extend(["-fps_mode", "passthrough"])
            elif value == "1":
                fixed.extend(["-fps_mode", "cfr"])
            elif value == "2":
                fixed.extend(["-fps_mode", "vfr"])
            else:
                fixed.extend(cmd[i : i + 2])
                i += 2
                continue
            changed = True
            i += 2
            continue
        fixed.append(cmd[i])
        i += 1
    return fixed if changed else None


def run_ffmpeg(
    cmd: list[str], *, check: bool = True, cwd: str | None = None
) -> subprocess.CompletedProcess:
    """Run FFmpeg, allowing cooperative cancellation for background jobs."""
    ctx = _job_context.get()
    if ctx is None:
        try:
            return subprocess.run(
                cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=check
            )
        except subprocess.CalledProcessError as exc:
            compat = _ffmpeg_vsync_compat(cmd, exc.stderr)
            if compat is None:
                raise
            return subprocess.run(
                compat, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=check
            )
    check_cancelled()
    proc = subprocess.Popen(
        cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.PIPE
    )
    try:
        while True:
            try:
                out, err = proc.communicate(timeout=0.25)
                break
            except subprocess.TimeoutExpired:
                if ctx.cancel_event.is_set():
                    raise JobCancelled()
    except BaseException:
        # Never leave an orphaned encoder behind, even for unexpected errors.
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.communicate(timeout=2)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.communicate()
        else:
            try:
                proc.communicate(timeout=1)
            except Exception:
                pass
        raise
    if check and proc.returncode != 0:
        compat = _ffmpeg_vsync_compat(cmd, err)
        if compat is not None:
            return run_ffmpeg(compat, check=check, cwd=cwd)
        raise subprocess.CalledProcessError(
            proc.returncode, cmd, output=out, stderr=err
        )
    return subprocess.CompletedProcess(cmd, proc.returncode, out, err)
