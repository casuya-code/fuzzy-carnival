"use client";

import { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import RequireAuth from "@/components/RequireAuth";
import TransportBar from "@/components/music-studio/TransportBar";
import MixerConsole from "@/components/music-studio/MixerConsole";
import PianoRoll from "@/components/music-studio/PianoRoll";
import DrumSequencer from "@/components/music-studio/DrumSequencer";
import Timeline from "@/components/music-studio/Timeline";
import SampleUploader from "@/components/music-studio/SampleUploader";
import ProvenancePanel from "@/components/music-studio/ProvenancePanel";
import { getStudioEngine } from "@/audio/studio/engine";
import { audioBufferToWav } from "@/lib/wavEncoder";
import { sha256Hex } from "@/lib/hash";
import { addMusicProvenance, getMusicProject, listMusicAssets, saveMusicProject, uploadMusicAsset } from "@/lib/musicStudioApi";
import { useMusicStudioStore } from "@/store/useMusicStudioStore";
import { useVaultStore } from "@/store/useVaultStore";

export default function StudioWorkspace() {
  const params = useParams<{ projectId: string }>();
  const projectId = String(params?.projectId || "");
  const project = useMusicStudioStore((s) => s.project);
  const setProject = useMusicStudioStore((s) => s.setProject);
  const isPlaying = useMusicStudioStore((s) => s.isPlaying);
  const setPlaying = useMusicStudioStore((s) => s.setPlaying);
  const isRecording = useMusicStudioStore((s) => s.isRecording);
  const setRecording = useMusicStudioStore((s) => s.setRecording);
  const addTrack = useMusicStudioStore((s) => s.addTrack);
  const addClip = useMusicStudioStore((s) => s.addClip);
  const removeClip = useMusicStudioStore((s) => s.removeClip);
  const undo = useMusicStudioStore((s) => s.undo);
  const redo = useMusicStudioStore((s) => s.redo);
  const canUndo = useMusicStudioStore((s) => s.past.length > 0);
  const canRedo = useMusicStudioStore((s) => s.future.length > 0);
  const { assets, setAssets, upsertAsset } = useVaultStore();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [sustain, setSustain] = useState(false);
  const [metronome, setMetronome] = useState(false);
  const [loopBars, setLoopBars] = useState(0);
  const [clipAssetId, setClipAssetId] = useState("");
  const [clipStart, setClipStart] = useState(0);
  const [clipDuration, setClipDuration] = useState(4);
  const engineRef = useRef<ReturnType<typeof getStudioEngine> | null>(null);
  const loadedRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedRevisionRef = useRef(0);
  const pressedKeysRef = useRef<Set<string>>(new Set());
  if (!engineRef.current) engineRef.current = getStudioEngine();

  useEffect(() => {
    if (!projectId) return;
    loadedRef.current = false;
    (async () => {
      try {
        const p = await getMusicProject(projectId);
        setProject(p);
        setLastSavedAt(p.updated_at * 1000);
        lastSavedRevisionRef.current = useMusicStudioStore.getState().revision;
        loadedRef.current = true;
        // load assets in background (non-blocking for editor)
        listMusicAssets().then(setAssets).catch(() => {});
      } catch (e: any) { setError(e?.message || "Failed to load project"); }
    })();
  }, [projectId, setProject, setAssets]);

  useEffect(() => {
    const engine = engineRef.current!;
    const map: Record<string, string> = {};
    for (const a of assets) if (a.url) map[a.id] = a.url;
    engine.setAssetUrls(map);
    if (project) {
      engine.setBpm(project.bpm);
      engine.setProjectState(project.state);
    }
  }, [assets, project]);

  useEffect(() => () => {
    getStudioEngine().setMetronome(false);
    engineRef.current?.disposeAll();
    // Transport/recording flags live in the global store; clear them when the
    // workspace closes so the next project does not open looking "playing" or
    // "recording" with no active engine/recorder.
    const state = useMusicStudioStore.getState();
    state.setPlaying(false);
    state.setRecording(false);
    state.setPositionBeats(0);
    // Re-run when switching between project URLs: the page component can be
    // reused for a different projectId, and the previous project's transport,
    // assets and loop settings must not leak into the new one.
  }, [projectId]);

  // playhead: sample the transport while playing and publish it for the timeline
  useEffect(() => {
    if (!isPlaying) return;
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      if (now - last >= 50) {
        last = now;
        useMusicStudioStore.getState().setPositionBeats(getStudioEngine().getPositionBeats());
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying]);

  const onSeek = (beat: number) => {
    getStudioEngine().seekBeats(beat);
    useMusicStudioStore.getState().setPositionBeats(beat);
  };

  const revision = useMusicStudioStore((s) => s.revision);

  const save = async () => {
    const current = useMusicStudioStore.getState().project;
    if (!current) return;
    const revAtSave = useMusicStudioStore.getState().revision;
    setSaving(true); setError(null);
    try {
      const saved = await saveMusicProject(current.id, { title: current.title, bpm: current.bpm, time_signature: current.time_signature, state: current.state });
      const latestRev = useMusicStudioStore.getState().revision;
      if (latestRev === revAtSave) {
        setProject(saved);
        lastSavedRevisionRef.current = latestRev;
      } else {
        lastSavedRevisionRef.current = revAtSave;
      }
      setLastSavedAt(Date.now());
    } catch (e: any) { setError(e?.message || "Save failed"); }
    finally { setSaving(false); }
  };

  // debounced autosave on project changes (revision-based, avoids JSON.stringify diffing)
  useEffect(() => {
    if (!project || !loadedRef.current) return;
    if (revision === lastSavedRevisionRef.current) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    const revAtSchedule = revision;
    saveTimerRef.current = setTimeout(async () => {
      const current = useMusicStudioStore.getState().project;
      const curRev = useMusicStudioStore.getState().revision;
      if (!current) return;
      try {
        setSaving(true);
        const saved = await saveMusicProject(current.id, { title: current.title, bpm: current.bpm, time_signature: current.time_signature, state: current.state });
        const latestRev = useMusicStudioStore.getState().revision;
        if (latestRev === curRev) {
          setProject(saved);
          lastSavedRevisionRef.current = latestRev;
        } else {
          // local edits happened during save; keep local state, mark this snapshot saved
          lastSavedRevisionRef.current = curRev;
        }
        setLastSavedAt(Date.now());
        setError((prev) => (prev && prev.startsWith("Autosave failed") ? null : prev));
      } catch (e: any) {
        // Never swallow this silently: a failed autosave means the latest edits
        // are only in memory. Show the reason (e.g. "Project state is too large")
        // and keep the manual Save button available for a retry.
        setError(`Autosave failed: ${e?.message || "unknown error"}. Your latest changes are not saved; press Save to retry.`);
      } finally {
        setSaving(false);
      }
    }, 1500);
    return () => { if (saveTimerRef.current) clearTimeout(saveTimerRef.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision]);

  // computer keyboard piano (Z-M lower octave, Q-U upper) + sustain (Space hold)
  useEffect(() => {
    const keyMap: Record<string, string> = {
      z:"C3", s:"C#3", x:"D3", d:"D#3", c:"E3", v:"F3", g:"F#3", b:"G3", h:"G#3", n:"A3", j:"A#3", m:"B3",
      q:"C4", "2":"C#4", w:"D4", "3":"D#4", e:"E4", r:"F4", "5":"F#4", t:"G4", "6":"G#4", y:"A4", "7":"A#4", u:"B4", i:"C5"
    };
    const isTypingTarget = (el: EventTarget | null) => {
      const t = el as HTMLElement | null;
      if (!t) return false;
      const tag = t.tagName?.toLowerCase();
      return tag === "input" || tag === "textarea" || tag === "select" || (t as any).isContentEditable;
    };
    const onDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === "z" && !e.shiftKey) { e.preventDefault(); useMusicStudioStore.getState().undo(); return; }
        if ((k === "z" && e.shiftKey) || k === "y") { e.preventDefault(); useMusicStudioStore.getState().redo(); return; }
        return;
      }
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.code === "Space") {
        e.preventDefault();
        getStudioEngine().setSustain(true);
        setSustain(true);
        return;
      }
      const k = e.key.toLowerCase();
      const pitch = keyMap[k];
      if (!pitch) return;
      if (pressedKeysRef.current.has(k)) return;
      pressedKeysRef.current.add(k);
      const state = useMusicStudioStore.getState();
      const selected = state.project?.state.tracks.find((t) => t.id === state.selectedTrackId);
      const track = (selected?.kind === "instrument" ? selected : null)
        || state.project?.state.tracks.find((t) => t.kind === "instrument");
      if (!track) return;
      void getStudioEngine().noteOn(track.id, pitch, 0.8);
    };
    const onUp = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if (e.code === "Space") {
        e.preventDefault();
        getStudioEngine().setSustain(false);
        setSustain(false);
        return;
      }
      const k = e.key.toLowerCase();
      const pitch = keyMap[k];
      pressedKeysRef.current.delete(k);
      if (!pitch) return;
      const state = useMusicStudioStore.getState();
      const selected = state.project?.state.tracks.find((t) => t.id === state.selectedTrackId);
      const track = (selected?.kind === "instrument" ? selected : null)
        || state.project?.state.tracks.find((t) => t.kind === "instrument");
      if (!track) return;
      getStudioEngine().noteOff(track.id, pitch);
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    return () => { window.removeEventListener("keydown", onDown); window.removeEventListener("keyup", onUp); getStudioEngine().setSustain(false); };
  }, []);

  const onPlay = async () => {
    const engine = engineRef.current!;
    if (isPlaying) { engine.pause(); setPlaying(false); }
    else { await engine.play(); setPlaying(true); }
  };
  const onStop = () => {
    engineRef.current?.stop();
    setPlaying(false);
    useMusicStudioStore.getState().setPositionBeats(0);
  };

  const onRecord = async () => {
    const engine = engineRef.current!;
    try {
      if (!isRecording) {
        await engine.startRecording();
        setRecording(true);
      } else {
        const blob = await engine.stopRecording();
        setRecording(false);
        // MediaRecorder picks its own container per browser (webm/ogg/mp4). Name
        // the upload from the actual MIME so the stored R2 content type matches.
        const mime = blob.type || "audio/webm";
        const ext = mime.includes("wav") ? "wav"
          : mime.includes("ogg") ? "ogg"
          : mime.includes("mp4") || mime.includes("m4a") ? "m4a"
          : mime.includes("mpeg") ? "mp3"
          : "webm";
        const asset = await uploadMusicAsset({ file: blob, filename: `recording-${Date.now()}.${ext}`, kind: "recording", projectId });
        upsertAsset(asset);
        await addMusicProvenance(projectId, { event_type: "record", asset_id: asset.id, asset_sha256: asset.sha256, details: { mime: blob.type } });
      }
    } catch (e: any) { setError(e?.message || "Recording failed"); setRecording(false); }
  };

  const onExport = async () => {
    if (!project) return;
    setError(null);
    try {
      const durationBeats = Math.max(8, ...project.state.notes.map((n) => n.start + n.duration), ...project.state.clips.map((c) => c.start + c.duration));
      const assetUrlMap: Record<string, string> = {};
      for (const a of assets) if (a.url) assetUrlMap[a.id] = a.url;
      const buffer = await engineRef.current!.renderOffline(project.bpm, project.state, durationBeats, assetUrlMap);
      const wav = audioBufferToWav(buffer);
      const hash = await sha256Hex(wav);
      const asset = await uploadMusicAsset({ file: wav, filename: `${project.title.replace(/[^a-zA-Z0-9-_]+/g, "_") || "export"}.wav`, kind: "export", projectId, durationSec: buffer.duration, sampleRate: buffer.sampleRate, channels: buffer.numberOfChannels });
      upsertAsset(asset);
      await addMusicProvenance(projectId, { event_type: "export", asset_id: asset.id, asset_sha256: hash, details: { duration_sec: buffer.duration, sample_rate: buffer.sampleRate } });
      const url = URL.createObjectURL(wav);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${project.title || "export"}.wav`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Revoking synchronously can cancel the download before the browser reads
      // the blob, so release the URL on the next tick instead.
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e: any) { setError(e?.message || "Export failed"); }
  };

  const assignSampleToTrack = (trackId: string, assetId: string) => {
    const t = project?.state.tracks.find((x) => x.id === trackId);
    if (!t) return;
    useMusicStudioStore.getState().updateTrack(trackId, { sampleAssetId: assetId, instrument: t.kind === "instrument" ? "sampler" : t.instrument });
  };

  const selectedTrackId = useMusicStudioStore((s) => s.selectedTrackId);
  const selectedTrack = project?.state.tracks.find((t) => t.id === selectedTrackId);
  // Audio clips belong on audio tracks only. Falling back to the selected
  // track let the form drop music clips onto instrument/drum tracks.
  const clipTrack = (selectedTrack?.kind === "audio" ? selectedTrack : null)
    || project?.state.tracks.find((t) => t.kind === "audio");
  const clips = project?.state.clips || [];
  const addClipFromForm = () => {
    if (!clipTrack || !clipAssetId) return;
    const asset = assets.find((a) => a.id === clipAssetId);
    const start = Math.max(0, Number(clipStart) || 0);
    const duration = Math.max(0.25, Number(clipDuration) || 4);
    addClip({
      trackId: clipTrack.id,
      assetId: clipAssetId,
      name: asset?.filename || "Clip",
      start,
      duration,
      offset: 0,
    });
  };

  return (
    <RequireAuth>
      <div className="space-y-4 overflow-x-hidden">
        <div className="rounded-2xl border bg-gradient-to-r from-slate-900 to-slate-800 p-4 text-white sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-xl font-bold sm:text-2xl">{project?.title || "Music Studio"}</h1>
              <p className="text-sm text-slate-300 break-words">
                {project?.bpm || 120} BPM · {project?.time_signature || "4/4"} · {project?.state?.tracks?.length || 0} tracks
                {lastSavedAt ? <span className="ml-2">· {saving ? "Saving…" : `Saved ${new Date(lastSavedAt).toLocaleTimeString()}`}</span> : null}
              </p>
            </div>
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap">
              <button onClick={() => addTrack("instrument")} className="w-full rounded-lg bg-white/10 px-4 py-2.5 text-sm hover:bg-white/20 sm:w-auto">+ Instrument</button>
              <button onClick={() => addTrack("drums")} className="w-full rounded-lg bg-white/10 px-4 py-2.5 text-sm hover:bg-white/20 sm:w-auto">+ Drums</button>
              <button onClick={() => addTrack("audio")} className="w-full rounded-lg bg-white/10 px-4 py-2.5 text-sm hover:bg-white/20 sm:w-auto">+ Audio</button>
            </div>
          </div>
        </div>

        {error && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}

        <TransportBar
          onPlay={onPlay}
          onStop={onStop}
          onRecord={onRecord}
          onExport={onExport}
          onSave={save}
          saving={saving}
          sustain={sustain}
          onToggleSustain={() => { const next = !sustain; setSustain(next); getStudioEngine().setSustain(next); }}
          metronome={metronome}
          onToggleMetronome={() => { const next = !metronome; setMetronome(next); getStudioEngine().setMetronome(next); }}
          onUndo={undo}
          onRedo={redo}
          canUndo={canUndo}
          canRedo={canRedo}
          loopBars={loopBars}
          onLoopBarsChange={(bars) => {
            setLoopBars(bars);
            getStudioEngine().setLoopBeats(bars > 0 ? bars * 4 : null);
          }}
        />
        <Timeline onSeek={onSeek} loopBeats={loopBars > 0 ? loopBars * 4 : undefined} />
        <div className="grid gap-4 xl:grid-cols-2">
          <PianoRoll />
          <DrumSequencer />
        </div>
        <MixerConsole assets={assets} />

        <div className="overflow-hidden rounded-xl border bg-white p-4">
          <div className="mb-2 text-sm font-semibold">Assign sample to selected track</div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
            <span className="text-xs text-gray-500">Selected: {selectedTrack?.name || "none"}</span>
            <select className="w-full rounded border px-3 py-2 text-sm sm:max-w-md" value={selectedTrack?.sampleAssetId || ""} onChange={(e) => selectedTrack && assignSampleToTrack(selectedTrack.id, e.target.value)}>
              <option value="">(none)</option>
              {assets.map((a) => <option key={a.id} value={a.id}>{a.filename}</option>)}
            </select>
          </div>
        </div>

        <div className="overflow-hidden rounded-xl border bg-white p-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-semibold">Audio clips</div>
            <span className="text-xs text-gray-500">{clipTrack ? `Track: ${clipTrack.name}` : "Add an Audio track first"}</span>
          </div>
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_110px_110px_auto]">
            <select
              value={clipAssetId}
              onChange={(e) => setClipAssetId(e.target.value)}
              className="w-full rounded border px-3 py-2 text-sm"
            >
              <option value="">Choose a Vault sample...</option>
              {assets.map((a) => <option key={a.id} value={a.id}>{a.filename}</option>)}
            </select>
            <label className="flex items-center gap-2 text-xs text-gray-600">Start
              <input type="number" min={0} step={0.5} value={clipStart} onChange={(e) => setClipStart(Number(e.target.value))} className="w-full rounded border px-2 py-2 text-sm" />
            </label>
            <label className="flex items-center gap-2 text-xs text-gray-600">Beats
              <input type="number" min={0.25} step={0.25} value={clipDuration} onChange={(e) => setClipDuration(Number(e.target.value))} className="w-full rounded border px-2 py-2 text-sm" />
            </label>
            <button onClick={addClipFromForm} disabled={!clipTrack || !clipAssetId} className="rounded-lg border px-4 py-2 text-sm hover:bg-gray-50 disabled:opacity-40">Add clip</button>
          </div>
          {clips.length > 0 && (
            <div className="mt-3 space-y-1">
              {clips.map((c) => {
                const track = project?.state.tracks.find((t) => t.id === c.trackId);
                return (
                  <div key={c.id} className="flex min-w-0 items-center justify-between gap-2 rounded border px-2 py-1.5 text-xs">
                    <span className="min-w-0 truncate text-gray-700">{c.name} · {track?.name || "track"} · beat {c.start} · {c.duration} beats</span>
                    <button onClick={() => removeClip(c.id)} className="shrink-0 rounded border px-2 py-1 text-[11px] text-red-600 hover:bg-red-50">Remove</button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <SampleUploader projectId={projectId} />
        <ProvenancePanel projectId={projectId} />
      </div>
    </RequireAuth>
  );
}
