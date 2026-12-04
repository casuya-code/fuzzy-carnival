import { create } from "zustand";
import type { MusicProject, MusicProjectState, StudioClip, StudioNote, StudioTrack } from "@/types/musicStudio";

const uid = () => Math.random().toString(36).slice(2, 10);
const HISTORY_LIMIT = 60;
const COALESCE_MS = 800;

const defaultState = (): MusicProjectState => ({
  version: 1,
  tracks: [
    { id: uid(), name: "Piano", kind: "instrument", volume: 0.8, pan: 0, mute: false, solo: false, instrument: "synth", preset: "piano" },
    { id: uid(), name: "Bass", kind: "instrument", volume: 0.78, pan: 0, mute: false, solo: false, instrument: "synth", preset: "bass" },
    { id: uid(), name: "Drums", kind: "drums", volume: 0.82, pan: 0, mute: false, solo: false, instrument: "drumkit", preset: "drumkit" },
  ],
  clips: [],
  notes: [],
  assets: [],
});

const TRACK_KINDS = new Set<StudioTrack["kind"]>(["instrument", "audio", "drums"]);
const PRESETS = new Set(["lead", "pad", "bass", "keys", "piano", "drumkit"]);

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function midiFromPitch(pitch: string): number {
  const m = pitch.match(/^([A-G])(#?)(-?\d)$/);
  if (!m) return 60;
  const map: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  return (Number(m[3]) + 1) * 12 + map[m[1]] + (m[2] === "#" ? 1 : 0);
}

/**
 * Coerce an imported/legacy project state into the shape the editor expects.
 * Imported JSON is user-supplied, so missing arrays or tracks would otherwise
 * crash the timeline/piano roll and feed NaN into the audio engine.
 */
export function normalizeProjectState(raw: unknown): MusicProjectState {
  const source = (raw && typeof raw === "object" ? raw : {}) as Partial<MusicProjectState>;
  const rawTracks = Array.isArray(source.tracks) ? (source.tracks as unknown[]) : [];
  const tracks: StudioTrack[] = rawTracks
    .filter((t): t is Record<string, unknown> => !!t && typeof t === "object" && typeof (t as any).id === "string" && !!(t as any).id)
    .map((t) => {
      const kind: StudioTrack["kind"] = TRACK_KINDS.has(t.kind as StudioTrack["kind"]) ? (t.kind as StudioTrack["kind"]) : "instrument";
      const sampleAssetId = typeof t.sampleAssetId === "string" && t.sampleAssetId ? t.sampleAssetId : undefined;
      const preset: StudioTrack["preset"] =
        typeof t.preset === "string" && PRESETS.has(t.preset)
          ? (t.preset as StudioTrack["preset"])
          : kind === "drums" ? "drumkit" : "keys";
      return {
        id: String(t.id),
        name: typeof t.name === "string" && t.name ? t.name : "Track",
        kind,
        volume: Math.max(0, Math.min(1, finiteOr(t.volume, 0.8))),
        pan: Math.max(-1, Math.min(1, finiteOr(t.pan, 0))),
        mute: t.mute === true,
        solo: t.solo === true,
        instrument: kind === "drums" ? "drumkit" : kind === "instrument" ? (sampleAssetId ? "sampler" : "synth") : undefined,
        preset,
        sampleAssetId,
        attack: typeof t.attack === "number" && Number.isFinite(t.attack) ? t.attack : undefined,
        release: typeof t.release === "number" && Number.isFinite(t.release) ? t.release : undefined,
        detune: typeof t.detune === "number" && Number.isFinite(t.detune) ? t.detune : undefined,
        filterHz: typeof t.filterHz === "number" && Number.isFinite(t.filterHz) ? t.filterHz : undefined,
        reverbSend: typeof t.reverbSend === "number" && Number.isFinite(t.reverbSend) ? t.reverbSend : undefined,
      };
    });
  const trackIds = new Set(tracks.map((t) => t.id));
  const rawClips = Array.isArray(source.clips) ? (source.clips as unknown[]) : [];
  const clips: StudioClip[] = rawClips
    .filter((c): c is Record<string, unknown> => !!c && typeof c === "object" && typeof (c as any).id === "string" && trackIds.has(String((c as any).trackId)))
    .map((c) => ({
      id: String(c.id),
      trackId: String(c.trackId),
      assetId: typeof c.assetId === "string" && c.assetId ? c.assetId : undefined,
      name: typeof c.name === "string" && c.name ? c.name : "Clip",
      start: Math.max(0, finiteOr(c.start, 0)),
      duration: Math.max(0.25, finiteOr(c.duration, 1)),
      offset: Math.max(0, finiteOr(c.offset ?? 0, 0)),
      gain: typeof c.gain === "number" && Number.isFinite(c.gain) ? c.gain : undefined,
    }));
  const rawNotes = Array.isArray(source.notes) ? (source.notes as unknown[]) : [];
  const notes: StudioNote[] = rawNotes
    .filter((n): n is Record<string, unknown> => !!n && typeof n === "object" && typeof (n as any).id === "string" && typeof (n as any).pitch === "string" && trackIds.has(String((n as any).trackId)))
    .map((n) => ({
      id: String(n.id),
      trackId: String(n.trackId),
      pitch: String(n.pitch),
      midi: Math.round(finiteOr(n.midi, midiFromPitch(String(n.pitch)))),
      start: Math.max(0, finiteOr(n.start, 0)),
      duration: Math.max(0.01, finiteOr(n.duration, 1)),
      velocity: Math.max(0.1, Math.min(1, finiteOr(n.velocity, 0.8))),
    }));
  return {
    version: Math.max(1, Math.round(finiteOr(source.version, 1))),
    tracks,
    clips,
    notes,
    assets: (Array.isArray(source.assets) ? source.assets : []).filter((a): a is string => typeof a === "string"),
  };
}

type StudioState = {
  project: MusicProject | null;
  revision: number;
  isPlaying: boolean;
  isRecording: boolean;
  positionBeats: number;
  selectedTrackId: string | null;
  past: MusicProject[];
  future: MusicProject[];
  lastEditKey: string | null;
  lastEditAt: number;
  setProject: (p: MusicProject | null) => void;
  setPlaying: (v: boolean) => void;
  setRecording: (v: boolean) => void;
  setPositionBeats: (v: number) => void;
  selectTrack: (id: string | null) => void;
  updateProjectMeta: (patch: Partial<Pick<MusicProject, "title" | "bpm" | "time_signature">>) => void;
  setState: (state: MusicProjectState) => void;
  addTrack: (kind: StudioTrack["kind"]) => void;
  updateTrack: (id: string, patch: Partial<StudioTrack>) => void;
  addNote: (trackId: string, pitch: string, midi: number, start: number, duration?: number, velocity?: number) => void;
  removeNote: (id: string) => void;
  clearTrackNotes: (trackId: string) => void;
  addClip: (clip: Omit<StudioClip, "id">) => void;
  removeClip: (id: string) => void;
  clearProject: () => void;
  undo: () => void;
  redo: () => void;
};

export const useMusicStudioStore = create<StudioState>((set, get) => {
  /**
   * Record one undoable edit. Continuous edits (slider drags) share a key so a
   * whole drag collapses into a single undo step; discrete edits never coalesce.
   */
  const history = (s: StudioState, project: MusicProject, key?: string): Partial<StudioState> => {
    const now = Date.now();
    const coalesce = !!key && s.lastEditKey === key && now - s.lastEditAt < COALESCE_MS;
    return {
      project,
      revision: s.revision + 1,
      past: coalesce || !s.project ? s.past : [...s.past, s.project].slice(-HISTORY_LIMIT),
      future: [],
      lastEditKey: key ?? null,
      lastEditAt: now,
    };
  };

  const withState = (s: StudioState, next: MusicProjectState, key?: string) =>
    s.project ? history(s, { ...s.project, state: next }, key) : {};

  return {
    project: null,
    revision: 0,
    isPlaying: false,
    isRecording: false,
    positionBeats: 0,
    selectedTrackId: null,
    past: [],
    future: [],
    lastEditKey: null,
    lastEditAt: 0,
    setProject: (project) => set((s) => {
      const next = project ? { ...project, state: normalizeProjectState(project.state) } : null;
      const sameProject = !!next && !!s.project && next.id === s.project.id;
      const selected = next?.state.tracks.some((t) => t.id === s.selectedTrackId)
        ? s.selectedTrackId
        : next?.state.tracks[0]?.id ?? null;
      return {
        project: next,
        selectedTrackId: selected,
        past: sameProject ? s.past : [],
        future: sameProject ? s.future : [],
        lastEditKey: null,
      };
    }),
    setPlaying: (isPlaying) => set({ isPlaying }),
    setRecording: (isRecording) => set({ isRecording }),
    setPositionBeats: (positionBeats) => set({ positionBeats }),
    selectTrack: (selectedTrackId) => set({ selectedTrackId }),
    updateProjectMeta: (patch) => set((s) => {
      if (!s.project) return s;
      const next = { ...s.project, ...patch };
      // The BPM field can briefly emit 0/NaN while the user is typing; keep the
      // stored tempo inside the engine/backend supported range.
      if (patch.bpm !== undefined) {
        const bpm = Number(patch.bpm);
        next.bpm = Number.isFinite(bpm) ? Math.max(40, Math.min(240, bpm)) : s.project.bpm;
      }
      return history(s, next, "meta");
    }),
    setState: (state) => set((s) => withState(s, state)),
    addTrack: (kind) => set((s) => {
      if (!s.project) return s;
      const name = kind === "drums" ? "Drums" : kind === "audio" ? "Audio" : "Synth";
      const track: StudioTrack = { id: uid(), name, kind, volume: 0.8, pan: 0, mute: false, solo: false, instrument: kind === "drums" ? "drumkit" : kind === "instrument" ? "synth" : undefined, preset: kind === "drums" ? "drumkit" : kind === "instrument" ? "keys" : undefined };
      return {
        ...withState(s, { ...s.project.state, tracks: [...s.project.state.tracks, track] }),
        selectedTrackId: track.id,
      };
    }),
    updateTrack: (id, patch) => set((s) => {
      if (!s.project) return s;
      const key = `track:${id}:${Object.keys(patch).sort().join(",")}`;
      return withState(s, {
        ...s.project.state,
        tracks: s.project.state.tracks.map((t) => t.id === id ? { ...t, ...patch } : t),
      }, key);
    }),
    addNote: (trackId, pitch, midi, start, duration = 1, velocity = 0.8) => set((s) => {
      if (!s.project) return s;
      const note: StudioNote = { id: uid(), trackId, pitch, midi, start, duration, velocity: Math.max(0.1, Math.min(1, velocity)) };
      return withState(s, { ...s.project.state, notes: [...s.project.state.notes, note] });
    }),
    removeNote: (id) => set((s) => {
      if (!s.project) return s;
      return withState(s, { ...s.project.state, notes: s.project.state.notes.filter((n) => n.id !== id) });
    }),
    clearTrackNotes: (trackId) => set((s) => {
      if (!s.project) return s;
      return withState(s, { ...s.project.state, notes: s.project.state.notes.filter((n) => n.trackId !== trackId) });
    }),
    addClip: (clip) => set((s) => {
      if (!s.project) return s;
      const c: StudioClip = { ...clip, id: uid() };
      return withState(s, { ...s.project.state, clips: [...s.project.state.clips, c] });
    }),
    removeClip: (id) => set((s) => {
      if (!s.project) return s;
      return withState(s, { ...s.project.state, clips: s.project.state.clips.filter((c) => c.id !== id) });
    }),
    clearProject: () => set((s) => s.project ? withState(s, defaultState()) : s),
    undo: () => set((s) => {
      if (!s.project || !s.past.length) return s;
      const previous = s.past[s.past.length - 1];
      return {
        project: previous,
        past: s.past.slice(0, -1),
        future: [s.project, ...s.future].slice(0, HISTORY_LIMIT),
        selectedTrackId: previous.state.tracks.some((t) => t.id === s.selectedTrackId)
          ? s.selectedTrackId
          : previous.state.tracks[0]?.id ?? null,
        revision: s.revision + 1,
        lastEditKey: null,
      };
    }),
    redo: () => set((s) => {
      if (!s.project || !s.future.length) return s;
      const next = s.future[0];
      return {
        project: next,
        past: [...s.past, s.project].slice(-HISTORY_LIMIT),
        future: s.future.slice(1),
        selectedTrackId: next.state.tracks.some((t) => t.id === s.selectedTrackId)
          ? s.selectedTrackId
          : next.state.tracks[0]?.id ?? null,
        revision: s.revision + 1,
        lastEditKey: null,
      };
    }),
  };
});

export function createEmptyProjectState(): MusicProjectState {
  return defaultState();
}
