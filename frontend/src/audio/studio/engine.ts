import * as Tone from "tone";
import type { MusicProjectState, StudioClip, StudioNote, StudioTrack } from "@/types/musicStudio";

type TrackNodes = {
  channel: Tone.Channel;
  filter?: Tone.Filter;
  revSend?: Tone.Gain;
  synth?: Tone.PolySynth;
  sampler?: Tone.Player;
  drum?: Tone.MembraneSynth;
  noise?: Tone.NoiseSynth;
  hat?: Tone.MetalSynth;
  preset?: string;
  tuningKey?: string;
  baseVolume: number;
};

function pitchToMidi(pitch: string) {
  const m = pitch.match(/^([A-G])(#?)(-?\d)$/);
  if (!m) return 60;
  const map: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  return (Number(m[3]) + 1) * 12 + map[m[1]] + (m[2] === "#" ? 1 : 0);
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

export class StudioEngine {
  private tracks = new Map<string, TrackNodes>();
  private clips: StudioClip[] = [];
  private notes: StudioNote[] = [];
  private assetUrls = new Map<string, string>();
  private scheduledIds: number[] = [];
  private clipPlayers: Map<string, Tone.Player> = new Map();
  private started = false;
  private recorder: MediaRecorder | null = null;
  private recordChunks: Blob[] = [];
  private recordStreamDest: MediaStreamAudioDestinationNode | null = null;
  private masterReverb: Tone.JCReverb | null = null;
  private masterIn: Tone.Gain | null = null;
  private masterComp: Tone.Compressor | null = null;
  private masterLimiter: Tone.Limiter | null = null;
  private sustain = false;
  private heldKeys = new Set<string>(); // trackId:pitch
  private sustainedKeys = new Set<string>(); // trackId:pitch
  private contentSig = "";
  private loopOverrideBeats: number | null = null;
  private metronome: Tone.MembraneSynth | null = null;
  private metronomeId: number | null = null;
  private metronomeOn = false;

  async ensureStarted() {
    // Browsers suspend the audio context when a tab is backgrounded. Resume it
    // on every gesture-based call so play/record is not silently dead after a
    // tab switch (Tone.start is a no-op while it is already running).
    await Tone.start();
    if (!this.started) {
      if (!this.masterIn) {
        // master bus: gentle glue compression + brick-wall limiter so live
        // monitoring and recording never clip when many tracks stack up
        const input = new Tone.Gain(1);
        const comp = new Tone.Compressor({ threshold: -18, ratio: 3, attack: 0.01, release: 0.15 });
        const limiter = new Tone.Limiter(-1);
        input.connect(comp);
        comp.connect(limiter);
        limiter.toDestination();
        this.masterIn = input;
        this.masterComp = comp;
        this.masterLimiter = limiter;
      }
      if (!this.masterReverb) {
        this.masterReverb = new Tone.JCReverb(0.15);
        this.masterReverb.wet.value = 0.18;
        try { this.masterReverb.connect(this.masterIn); } catch {}
      }
      // move any tracks created before the audio context started onto the bus
      for (const n of this.tracks.values()) {
        try { n.channel.disconnect(); n.channel.connect(this.masterIn); } catch {}
        if (n.revSend) {
          try { n.revSend.disconnect(); n.revSend.connect(this.masterReverb); } catch {}
        }
      }
      this.started = true;
      this.scheduleMetronome();
    }
  }

  setBpm(bpm: number) {
    const next = Math.max(40, Math.min(240, bpm || 120));
    const transport = Tone.getTransport();
    const changed = transport.bpm.value !== next;
    transport.bpm.value = next;
    // Loop points are stored in seconds derived from the current tempo, so a
    // tempo change while playing must re-lay the schedule or the loop keeps the
    // old beat length.
    if (changed && transport.state === "started") {
      try { this.schedule(); } catch {}
    }
  }

  setMetronome(on: boolean) {
    this.metronomeOn = on;
    this.scheduleMetronome();
  }

  private scheduleMetronome() {
    if (this.metronomeId !== null) {
      try { Tone.getTransport().clear(this.metronomeId); } catch {}
      this.metronomeId = null;
    }
    if (!this.metronomeOn || !this.started) return;
    if (!this.metronome) {
      this.metronome = new Tone.MembraneSynth({ pitchDecay: 0.005, octaves: 1, envelope: { attack: 0.001, decay: 0.04, sustain: 0 } }).toDestination();
      this.metronome.volume.value = -12;
    }
    this.metronomeId = Tone.getTransport().scheduleRepeat((time) => {
      try { this.metronome?.triggerAttackRelease("C6", "32n", time, 0.45); } catch {}
    }, "1n", 0);
  }

  getSecondsPerBeat() {
    return 60 / Tone.getTransport().bpm.value;
  }

  setAssetUrls(map: Record<string, string>) {
    const next = new Map(Object.entries(map));
    let changed = next.size !== this.assetUrls.size;
    if (!changed) {
      for (const [id, url] of next) {
        if (this.assetUrls.get(id) !== url) { changed = true; break; }
      }
    }
    this.assetUrls = next;
    // Assets often resolve after the project state (the vault is loaded in the
    // background). Re-lay the schedule so clips that were skipped for a missing
    // URL start playing as soon as their URL arrives.
    if (changed && Tone.getTransport().state === "started") {
      try { this.schedule(); } catch {}
    }
  }

  disposeTrack(id: string) {
    const nodes = this.tracks.get(id);
    if (!nodes) return;
    try { nodes.synth?.dispose(); } catch {}
    try { nodes.sampler?.dispose(); } catch {}
    try { nodes.drum?.dispose(); } catch {}
    try { nodes.noise?.dispose(); } catch {}
    try { nodes.hat?.dispose(); } catch {}
    try { nodes.filter?.dispose(); } catch {}
    try { nodes.revSend?.dispose(); } catch {}
    try { nodes.channel.dispose(); } catch {}
    this.tracks.delete(id);
  }

  disposeAll() {
    this.stop();
    // A workspace can be left mid-recording. Stop the MediaRecorder and drop the
    // capture stream, otherwise the recorder stays live and the next project
    // inherits a stale "recording" state with no active recorder.
    if (this.recorder) {
      try {
        if (this.recorder.state !== "inactive") this.recorder.stop();
      } catch {}
      this.recorder = null;
    }
    this.recordChunks = [];
    if (this.recordStreamDest) {
      try { this.masterLimiter?.disconnect(this.recordStreamDest); } catch {}
      try { Tone.getDestination().disconnect(this.recordStreamDest); } catch {}
      this.recordStreamDest = null;
    }
    this.sustain = false;
    this.heldKeys.clear();
    this.sustainedKeys.clear();
    // Reset per-project scheduling state so the next project does not inherit a
    // loop length, content signature or asset map from the previous one.
    this.loopOverrideBeats = null;
    this.contentSig = "";
    this.assetUrls = new Map();
    for (const id of [...this.tracks.keys()]) this.disposeTrack(id);
    this.clearSchedule();
    if (this.metronomeId !== null) {
      try { Tone.getTransport().clear(this.metronomeId); } catch {}
      this.metronomeId = null;
    }
    try { this.metronome?.dispose(); } catch {}
    this.metronome = null;
  }

  syncTracks(tracks: StudioTrack[]) {
    let recreated = false;
    const wanted = new Set(tracks.map((t) => t.id));
    for (const id of [...this.tracks.keys()]) if (!wanted.has(id)) this.disposeTrack(id);
    for (const t of tracks) {
      let nodes = this.tracks.get(t.id);
      const preset = t.preset || (t.kind === "drums" ? "drumkit" : "keys");
      const tuningKey = `${t.attack ?? ""}|${t.release ?? ""}|${t.detune ?? ""}|${t.filterHz ?? ""}|${t.reverbSend ?? ""}`;
      if (!nodes) {
        const channel = new Tone.Channel(t.volume, t.pan);
        if (this.masterIn) { try { channel.connect(this.masterIn); } catch {} }
        else { channel.toDestination(); }
        const filter = new Tone.Filter(t.filterHz ?? 20000, "lowpass").connect(channel);
        const revSend = new Tone.Gain(t.reverbSend ?? 0.12);
        if (this.masterReverb) try { revSend.connect(this.masterReverb); } catch {}
        // send post-filter signal to reverb
        try { filter.connect(revSend); } catch {}
        nodes = { channel, filter, revSend, preset, tuningKey, baseVolume: t.volume };
        this.tracks.set(t.id, nodes);
      }
      // recreate only when the instrument type/source changed.
      // Tuning (attack/release/detune/filter/reverb) is applied live via set(),
      // so tweaking knobs during playback never swaps out the sounding nodes.
      const needsRecreate = nodes.preset !== preset
        || (t.kind === "drums" && !nodes.drum)
        || (t.kind === "instrument" && !t.sampleAssetId && !nodes.synth)
        || (t.kind === "instrument" && !!t.sampleAssetId && !nodes.sampler)
        || (t.kind === "audio" && !nodes.sampler);
      if (needsRecreate) {
        recreated = true;
        try { nodes.synth?.dispose(); } catch {} nodes.synth = undefined;
        try { nodes.drum?.dispose(); } catch {} nodes.drum = undefined;
        try { nodes.noise?.dispose(); } catch {} nodes.noise = undefined;
        try { nodes.hat?.dispose(); } catch {} nodes.hat = undefined;
        const keepSampler = t.kind === "audio" || (t.kind === "instrument" && !!t.sampleAssetId);
        if (!keepSampler) { try { nodes.sampler?.dispose(); } catch {} nodes.sampler = undefined; }
        if (t.kind === "drums") {
          const dest = nodes.filter || nodes.channel;
          nodes.drum = new Tone.MembraneSynth({ pitchDecay: 0.02, octaves: 6, envelope: { attack: 0.001, decay: 0.25, sustain: 0 } }).connect(dest);
          nodes.noise = new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.18, sustain: 0 } }).connect(dest);
          nodes.hat = new Tone.MetalSynth({ envelope: { attack: 0.001, decay: 0.08, release: 0.01 }, harmonicity: 5.1, modulationIndex: 32, resonance: 3000, octaves: 1.5 } as any).connect(dest);
          nodes.hat.volume.value = -10;
        } else if (t.kind === "instrument" && !t.sampleAssetId) {
          const base: any = preset === "bass"
            ? { oscillator: { type: "sawtooth" }, envelope: { attack: 0.01, decay: 0.2, sustain: 0.4, release: 0.3 } }
            : preset === "pad"
            ? { oscillator: { type: "triangle" }, envelope: { attack: 0.2, decay: 0.3, sustain: 0.7, release: 1.2 } }
            : preset === "lead"
            ? { oscillator: { type: "square" }, envelope: { attack: 0.01, decay: 0.15, sustain: 0.3, release: 0.2 } }
            : preset === "piano"
            ? { oscillator: { type: "fmsine", modulationType: "triangle", modulationIndex: 2, harmonicity: 2 }, envelope: { attack: 0.002, decay: 0.35, sustain: 0.15, release: 0.9 } }
            : { oscillator: { type: "triangle" }, envelope: { attack: 0.02, decay: 0.2, sustain: 0.5, release: 0.5 } };
          if (typeof t.attack === "number") base.envelope.attack = Math.max(0.001, Math.min(2, t.attack));
          if (typeof t.release === "number") base.envelope.release = Math.max(0.01, Math.min(4, t.release));
          nodes.synth = new Tone.PolySynth(Tone.Synth, base).connect(nodes.filter || nodes.channel);
          if (typeof t.detune === "number") nodes.synth.set({ detune: Math.max(-1200, Math.min(1200, t.detune)) });
        } else if ((t.kind === "audio" || (t.kind === "instrument" && t.sampleAssetId)) && !nodes.sampler) {
          nodes.sampler = new Tone.Player().connect(nodes.filter || nodes.channel);
        }
        nodes.preset = preset;
        nodes.tuningKey = tuningKey;
      }
      // mute/solo are mixed live: solo is computed from the full track list,
      // and the channel is never disposed during playback.
      nodes.baseVolume = t.volume;
      const anySolo = tracks.some((x) => x.solo);
      const audible = !t.mute && (!anySolo || t.solo);
      nodes.channel.volume.value = Tone.gainToDb(Math.max(0.0001, audible ? t.volume : 0.0001));
      nodes.channel.pan.value = Math.max(-1, Math.min(1, t.pan));
      nodes.channel.mute = !audible;
      if (nodes.filter) nodes.filter.frequency.value = Math.max(80, Math.min(20000, t.filterHz ?? 20000));
      // The reverb send taps the signal before the channel (so it is not affected
      // by the channel's mute), so gate it explicitly: muted/non-soloed tracks
      // must not keep leaking reverb into the master bus.
      if (nodes.revSend) {
        const send = Math.max(0, Math.min(1, t.reverbSend ?? 0.12));
        nodes.revSend.gain.value = audible ? send : 0;
      }
      nodes.tuningKey = tuningKey;
      // apply envelope/detune changes to the existing synth in place
      if (nodes.synth) {
        try {
          const env: { attack?: number; release?: number } = {};
          if (typeof t.attack === "number") env.attack = clamp(t.attack, 0.001, 2);
          if (typeof t.release === "number") env.release = clamp(t.release, 0.01, 4);
          if (Object.keys(env).length) (nodes.synth as any).set({ envelope: env });
          if (typeof t.detune === "number") (nodes.synth as any).set({ detune: clamp(t.detune, -1200, 1200) });
        } catch {}
      }
      if (t.kind === "audio" && t.sampleAssetId) {
        const url = this.assetUrls.get(t.sampleAssetId);
        if (url && nodes.sampler && (nodes.sampler as any)._lastUrl !== url) {
          try { nodes.sampler.load(url); (nodes.sampler as any)._lastUrl = url; } catch {}
        }
      }
      if (t.kind === "instrument" && t.sampleAssetId) {
        const url = this.assetUrls.get(t.sampleAssetId);
        if (url) {
          if (!nodes.sampler) nodes.sampler = new Tone.Player().connect(nodes.channel);
          if ((nodes.sampler as any)._lastUrl !== url) {
            try { nodes.sampler.load(url); (nodes.sampler as any)._lastUrl = url; } catch {}
          }
        }
      }
    }
    return recreated;
  }

  setProjectState(state: MusicProjectState) {
    this.clips = state.clips || [];
    this.notes = state.notes || [];
    const sig = JSON.stringify([
      this.notes.map((n) => [n.id, n.trackId, n.pitch, n.start, n.duration, n.velocity]),
      this.clips.map((c) => [c.id, c.trackId, c.start, c.duration, c.offset, c.assetId]),
    ]);
    const contentChanged = sig !== this.contentSig;
    this.contentSig = sig;
    const recreated = this.syncTracks(state.tracks || []);
    // keep the running loop in sync with edits (new notes/clips, swapped instruments)
    if ((contentChanged || recreated) && Tone.getTransport().state === "started") {
      try { this.schedule(); } catch {}
    }
  }

  private clearSchedule(keepClipKeys?: Set<string>) {
    this.scheduledIds.forEach((id) => Tone.getTransport().clear(id));
    this.scheduledIds = [];
    for (const [k, p] of [...this.clipPlayers.entries()]) {
      if (keepClipKeys?.has(k)) continue;
      try { p.dispose(); } catch {}
      this.clipPlayers.delete(k);
    }
  }

  schedule() {
    const spb = this.getSecondsPerBeat();
    const keep = new Set<string>();
    for (const clip of this.clips) {
      if (clip.assetId && this.tracks.has(clip.trackId) && this.assetUrls.has(clip.assetId)) {
        keep.add(`${clip.id}:${clip.assetId}:${clip.offset || 0}`);
      }
    }
    this.clearSchedule(keep);
    const maxBeat = Math.max(
      16,
      ...this.notes.map((n) => n.start + n.duration),
      ...this.clips.map((c) => c.start + c.duration),
    );
    // explicit loop length wins (rounded to whole bars); otherwise cover content
    const loopBeats = this.loopOverrideBeats ?? Math.ceil(maxBeat / 4) * 4;
    Tone.getTransport().setLoopPoints(0, loopBeats * spb);
    Tone.getTransport().loop = true;
    this.scheduleMetronome();
    for (const note of this.notes) {
      if (!this.tracks.has(note.trackId)) continue;
      const start = note.start * spb;
      const dur = Math.max(0.05, note.duration * spb);
      const id = Tone.getTransport().schedule((time) => {
        // resolve the live nodes on every trigger: tuning/preset changes must
        // never leave the loop pointing at disposed instruments
        const nodes = this.tracks.get(note.trackId);
        if (!nodes) return;
        try {
          if (nodes.synth) {
            nodes.synth.triggerAttackRelease(note.pitch, dur, time, note.velocity);
          } else if (nodes.sampler && nodes.sampler.loaded) {
            // simple pitched sample playback
            const baseMidi = 60; // C4
            const rate = Math.pow(2, (note.midi - baseMidi) / 12);
            nodes.sampler.playbackRate = rate;
            nodes.sampler.start(time, 0, dur);
          } else if (nodes.drum) {
            const p = note.pitch.toUpperCase();
            if (p.startsWith("C")) nodes.drum.triggerAttackRelease("C2", 0.2, time, note.velocity);
            else if (p.startsWith("D")) nodes.noise?.triggerAttackRelease("0.16n", time, note.velocity);
            else nodes.hat?.triggerAttackRelease("32n", time, Math.min(1, note.velocity * 0.7));
          }
        } catch {}
      }, start);
      this.scheduledIds.push(id);
    }
    for (const clip of this.clips) {
      const nodes = this.tracks.get(clip.trackId);
      if (!nodes) continue;
      const url = clip.assetId ? this.assetUrls.get(clip.assetId) : undefined;
      if (!url) continue;
      const start = clip.start * spb;
      const dur = Math.max(0.05, clip.duration * spb);
      const offset = Math.max(0, clip.offset || 0);
      const key = `${clip.id}:${clip.assetId}:${offset}`;
      let p = this.clipPlayers.get(key);
      const dest = nodes.filter || nodes.channel;
      if (!p || (p as any)._srcUrl !== url) {
        if (p) try { p.dispose(); } catch {}
        p = new Tone.Player({ url, autostart: false }).connect(dest);
        (p as any)._srcUrl = url;
        this.clipPlayers.set(key, p);
      } else {
        // ensure connected to current channel/filter
        try { p.disconnect(); } catch {}
        try { p.connect(dest); } catch {}
      }
      const id = Tone.getTransport().schedule((time) => {
        const live = this.clipPlayers.get(key);
        try { if (live?.loaded) live.start(time, offset, dur); } catch {}
      }, start);
      this.scheduledIds.push(id);
    }
  }

  async play() {
    await this.ensureStarted();
    this.schedule();
    try { await Tone.loaded(); } catch {}
    if (Tone.getTransport().state !== "started") Tone.getTransport().start();
  }

  pause() {
    Tone.getTransport().pause();
  }

  stop() {
    Tone.getTransport().stop();
    Tone.getTransport().position = 0;
  }

  seekBeats(beats: number) {
    const spb = this.getSecondsPerBeat();
    Tone.getTransport().seconds = Math.max(0, beats * spb);
  }

  getPositionBeats() {
    return Tone.getTransport().seconds / this.getSecondsPerBeat();
  }

  setLoopBeats(beats: number | null) {
    this.loopOverrideBeats = beats === null ? null : Math.max(4, Math.round(beats / 4) * 4);
    if (Tone.getTransport().state === "started") {
      try { this.schedule(); } catch {}
    }
  }

  async previewNote(trackId: string, pitch: string, duration = 0.3, velocity = 0.8) {
    await this.ensureStarted();
    const nodes = this.tracks.get(trackId);
    if (!nodes) return;
    const now = Tone.now();
    try {
      if (nodes.synth) nodes.synth.triggerAttackRelease(pitch, duration, now, velocity);
      else if (nodes.sampler?.loaded) {
        nodes.sampler.playbackRate = Math.pow(2, (pitchToMidi(pitch) - 60) / 12);
        nodes.sampler.start(now, 0, duration);
      } else if (nodes.drum) {
        if (pitch.toUpperCase().startsWith("C")) nodes.drum.triggerAttackRelease("C2", 0.2, now, velocity);
        else if (pitch.toUpperCase().startsWith("D")) nodes.noise?.triggerAttackRelease("0.16n", now, velocity);
        else nodes.hat?.triggerAttackRelease("32n", now, Math.min(1, velocity * 0.7));
      }
    } catch {}
  }

  private releaseKey(trackId: string, pitch: string) {
    const nodes = this.tracks.get(trackId);
    if (!nodes) return;
    const now = Tone.now();
    if (nodes.synth) { try { nodes.synth.triggerRelease(pitch, now); } catch {} return; }
    if (nodes.sampler) { try { nodes.sampler.stop(now); } catch {} }
  }

  async noteOn(trackId: string, pitch: string, velocity = 0.8) {
    await this.ensureStarted();
    const key = `${trackId}:${pitch}`;
    if (this.heldKeys.has(key)) return;
    this.heldKeys.add(key);
    this.sustainedKeys.delete(key);
    const nodes = this.tracks.get(trackId);
    if (!nodes) return;
    const now = Tone.now();
    try {
      if (nodes.synth) { nodes.synth.triggerAttack(pitch, now, velocity); return; }
      if (nodes.sampler) {
        if (!nodes.sampler.loaded) return;
        try { nodes.sampler.stop(now); } catch {}
        nodes.sampler.playbackRate = Math.pow(2, (pitchToMidi(pitch) - 60) / 12);
        nodes.sampler.start(now);
        return;
      }
      if (nodes.drum) {
        if (pitch.toUpperCase().startsWith("C")) nodes.drum.triggerAttackRelease("C2", 0.2, now, velocity);
        else if (pitch.toUpperCase().startsWith("D")) nodes.noise?.triggerAttackRelease("0.16n", now, velocity);
        else nodes.hat?.triggerAttackRelease("32n", now, Math.min(1, velocity * 0.7));
      }
    } catch {}
  }

  noteOff(trackId: string, pitch: string) {
    const key = `${trackId}:${pitch}`;
    if (!this.heldKeys.has(key)) return;
    this.heldKeys.delete(key);
    if (this.sustain) { this.sustainedKeys.add(key); return; }
    this.releaseKey(trackId, pitch);
  }

  setSustain(on: boolean) {
    this.sustain = on;
    if (!on) {
      for (const key of [...this.sustainedKeys]) {
        const sep = key.indexOf(":");
        this.releaseKey(key.slice(0, sep), key.slice(sep + 1));
      }
      this.sustainedKeys.clear();
    }
  }

  async startRecording(): Promise<void> {
    await this.ensureStarted();
    // Guard against a double click: a second recorder would orphan the first
    // stream and leave the UI unable to stop either of them cleanly.
    if (this.recorder) return;
    // Tap the master limiter rather than Tone's destination: the destination
    // also carries the metronome, which must not bleed into a recorded take.
    const source = this.masterLimiter;
    if (!source) throw new Error("Audio engine is not ready");
    const ctx = Tone.getContext().rawContext as AudioContext;
    this.recordStreamDest = ctx.createMediaStreamDestination();
    source.connect(this.recordStreamDest);
    this.recordChunks = [];
    this.recorder = new MediaRecorder(this.recordStreamDest.stream);
    this.recorder.ondataavailable = (e) => { if (e.data.size > 0) this.recordChunks.push(e.data); };
    this.recorder.start();
  }

  async stopRecording(): Promise<Blob> {
    const rec = this.recorder;
    if (!rec) throw new Error("Recorder not started");
    const done = new Promise<Blob>((resolve) => {
      rec.onstop = () => resolve(new Blob(this.recordChunks, { type: rec.mimeType || "audio/webm" }));
    });
    rec.stop();
    this.recorder = null;
    if (this.recordStreamDest) {
      try { this.masterLimiter?.disconnect(this.recordStreamDest); } catch {}
      try { Tone.getDestination().disconnect(this.recordStreamDest); } catch {}
      this.recordStreamDest = null;
    }
    return done;
  }

  async renderOffline(bpm: number, state: MusicProjectState, durationBeats: number, assetUrls: Record<string, string> = {}): Promise<AudioBuffer> {
    const spb = 60 / Math.max(40, Math.min(240, bpm || 120));
    const durationSec = Math.max(1, durationBeats * spb + 0.5);

    // Pre-fetch/decode audio clip assets outside Offline context. Also decode
    // sampler instrument sources; otherwise notes on sample-backed instrument
    // tracks play live but render silently into the exported WAV.
    const decoded: Record<string, AudioBuffer> = {};
    const neededAssetIds = Array.from(new Set([
      ...(state.clips || []).map((c) => c.assetId).filter(Boolean) as string[],
      ...(state.tracks || [])
        .filter((t) => t.kind === "instrument" && !!t.sampleAssetId)
        .map((t) => t.sampleAssetId as string),
    ]));
    // Decode every asset with a single shared context. Browsers cap the number
    // of live AudioContexts (Chrome allows ~6), so creating one per asset threw
    // for the 7th onward and silently rendered those tracks silent in the WAV.
    if (neededAssetIds.length) {
      let decodeCtx: AudioContext | null = null;
      try {
        decodeCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      } catch {
        decodeCtx = null;
      }
      try {
        await Promise.all(neededAssetIds.map(async (id) => {
          const url = assetUrls[id];
          if (!url || !decodeCtx) return;
          try {
            const res = await fetch(url);
            if (!res.ok) return;
            const arr = await res.arrayBuffer();
            decoded[id] = await decodeCtx.decodeAudioData(arr.slice(0));
          } catch {
            // ignore bad assets in export
          }
        }));
      } finally {
        try { await decodeCtx?.close(); } catch {}
      }
    }

    const buffer = await Tone.Offline(async ({ transport }) => {
      transport.bpm.value = bpm || 120;
      const masterLimiter = new Tone.Limiter(-1).toDestination();
      const masterReverb = new Tone.JCReverb(0.15);
      masterReverb.wet.value = 0.18;
      masterReverb.connect(masterLimiter);
      const synths: Record<string, Tone.PolySynth> = {};
      const samplers: Record<string, Tone.Player> = {};
      const drums: Record<string, { drum: Tone.MembraneSynth; noise: Tone.NoiseSynth; hat?: Tone.MetalSynth }> = {};
      const trackDests: Record<string, any> = {};
      const anySolo = (state.tracks || []).some((x) => x.solo);
      for (const t of state.tracks || []) {
        const audible = !t.mute && (!anySolo || t.solo);
        // Tone.Channel's constructor takes decibels, not linear gain. Match the
        // live path, which converts the 0..1 track volume with gainToDb.
        const ch = new Tone.Channel(0, t.pan).connect(masterLimiter);
        ch.volume.value = Tone.gainToDb(Math.max(0.0001, audible ? t.volume : 0.0001));
        ch.mute = !audible;
        // Apply the same low-pass filter and reverb send used during live
        // playback so the exported WAV matches what the user hears.
        const filter = new Tone.Filter(t.filterHz ?? 20000, "lowpass").connect(ch);
        const revSend = new Tone.Gain(audible ? (t.reverbSend ?? 0.12) : 0).connect(masterReverb);
        filter.connect(revSend);
        const dest = filter;
        trackDests[t.id] = dest;
        if (t.kind === "drums") {
          const hat = new Tone.MetalSynth({ envelope: { attack: 0.001, decay: 0.08, release: 0.01 }, harmonicity: 5.1, modulationIndex: 32, resonance: 3000, octaves: 1.5 } as any).connect(dest);
          hat.volume.value = -10;
          drums[t.id] = {
            drum: new Tone.MembraneSynth({ pitchDecay: 0.02, octaves: 6, envelope: { attack: 0.001, decay: 0.25, sustain: 0 } }).connect(dest),
            noise: new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.18, sustain: 0 } }).connect(dest),
            hat,
          } as any;
        } else if (t.kind === "instrument" && !t.sampleAssetId) {
          const preset = t.preset || "keys";
          const base: any = preset === "bass"
            ? { oscillator: { type: "sawtooth" }, envelope: { attack: 0.01, decay: 0.2, sustain: 0.4, release: 0.3 } }
            : preset === "pad"
            ? { oscillator: { type: "triangle" }, envelope: { attack: 0.2, decay: 0.3, sustain: 0.7, release: 1.2 } }
            : preset === "lead"
            ? { oscillator: { type: "square" }, envelope: { attack: 0.01, decay: 0.15, sustain: 0.3, release: 0.2 } }
            : preset === "piano"
            ? { oscillator: { type: "fmsine", modulationType: "triangle", modulationIndex: 2, harmonicity: 2 }, envelope: { attack: 0.002, decay: 0.35, sustain: 0.15, release: 0.9 } }
            : { oscillator: { type: "triangle" }, envelope: { attack: 0.02, decay: 0.2, sustain: 0.5, release: 0.5 } };
          if (typeof t.attack === "number") base.envelope.attack = Math.max(0.001, Math.min(2, t.attack));
          if (typeof t.release === "number") base.envelope.release = Math.max(0.01, Math.min(4, t.release));
          const syn = new Tone.PolySynth(Tone.Synth, base).connect(dest);
          if (typeof t.detune === "number") syn.set({ detune: Math.max(-1200, Math.min(1200, t.detune)) });
          synths[t.id] = syn;
        } else if (t.kind === "instrument" && t.sampleAssetId) {
          const abuf = decoded[t.sampleAssetId];
          if (abuf) {
            const p = new Tone.Player().connect(dest);
            try {
              p.buffer = new Tone.ToneAudioBuffer(abuf);
              samplers[t.id] = p;
            } catch {
              try { p.dispose(); } catch {}
            }
          }
        }
      }
      for (const note of state.notes || []) {
        const start = note.start * spb;
        const dur = Math.max(0.05, note.duration * spb);
        const synth = synths[note.trackId];
        if (synth) {
          transport.schedule((time) => {
            synth.triggerAttackRelease(note.pitch, dur, time, note.velocity);
          }, start);
          continue;
        }
        const dk = drums[note.trackId];
        if (dk) {
          transport.schedule((time) => {
            try {
              const p = note.pitch.toUpperCase();
              if (p.startsWith("C")) dk.drum.triggerAttackRelease("C2", 0.2, time, note.velocity);
              else if (p.startsWith("D")) dk.noise.triggerAttackRelease("0.16n", time, note.velocity);
              else dk.hat?.triggerAttackRelease("32n", time, Math.min(1, note.velocity * 0.7));
            } catch {}
          }, start);
          continue;
        }
        // Sample-backed instrument: pitch the sample the same way live playback
        // does (C4 = 1x) so exports match monitoring.
        const sampler = samplers[note.trackId];
        if (sampler) {
          const rate = Math.pow(2, (((note.midi ?? 60) - 60) / 12));
          transport.schedule((time) => {
            try {
              sampler.playbackRate = rate;
              sampler.start(time, 0, dur);
            } catch {}
          }, start);
        }
      }
      for (const clip of state.clips || []) {
        const dest = trackDests[clip.trackId];
        const abuf = clip.assetId ? decoded[clip.assetId] : undefined;
        if (!dest || !abuf) continue;
        // One player per clip: a shared per-track player would have its buffer
        // overwritten, making every clip on that track play the last source.
        const player = new Tone.Player().connect(dest);
        try {
          player.buffer = new Tone.ToneAudioBuffer(abuf);
        } catch {
          try { player.dispose(); } catch {}
          continue;
        }
        const start = clip.start * spb;
        const dur = Math.max(0.05, clip.duration * spb);
        const offset = Math.max(0, clip.offset || 0);
        transport.schedule((time) => {
          try { player.start(time, offset, dur); } catch {}
        }, start);
      }
      transport.start();
    }, durationSec);
    // Tone.Offline returns ToneAudioBuffer in Tone v14
    return (buffer as any).get ? (buffer as any).get() : (buffer as unknown as AudioBuffer);
  }
}

let singleton: StudioEngine | null = null;
export function getStudioEngine() {
  if (!singleton) singleton = new StudioEngine();
  return singleton;
}
