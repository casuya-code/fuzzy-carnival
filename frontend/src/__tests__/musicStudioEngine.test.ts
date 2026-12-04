import { beforeAll, describe, expect, it, vi } from "vitest";

type AnyNode = any;

const h = vi.hoisted(() => {
  const instances: AnyNode[] = [];
  const scheduled: Array<{ id: number; cb: (time: number) => void; time: number }> = [];
  let nextId = 1;
  const transport: AnyNode = {
    bpm: { value: 120 },
    state: "stopped",
    loop: false,
    loopStart: 0,
    loopEnd: 0,
    position: 0,
    seconds: 0,
    PPQ: 192,
    schedule(cb: (time: number) => void, time: number) {
      const id = nextId++;
      scheduled.push({ id, cb, time });
      return id;
    },
    clear(id: number) {
      const i = scheduled.findIndex((e) => e.id === id);
      if (i >= 0) scheduled.splice(i, 1);
    },
    setLoopPoints(start: number, end: number) {
      transport.loopStart = start;
      transport.loopEnd = end;
    },
    start() { transport.state = "started"; },
    stop() { transport.state = "stopped"; },
    pause() { transport.state = "paused"; },
  };
  return { instances, scheduled, transport, resetScheduled: () => { scheduled.length = 0; } };
});

vi.mock("tone", () => {
  class Base {
    disposed = false;
    connect() { return this; }
    disconnect() { return this; }
    toDestination() { return this; }
    dispose() { this.disposed = true; return this; }
  }
  class Channel extends Base {
    kind = "channel";
    volume = { value: 0 };
    pan = { value: 0 };
    mute = false;
    constructor(_v?: number, _p?: number) { super(); h.instances.push(this); }
  }
  class Filter extends Base {
    frequency = { value: 20000 };
    constructor(_f?: number, _t?: string) { super(); h.instances.push(this); }
  }
  class Gain extends Base {
    kind = "gain";
    gain = { value: 0 };
    constructor(_g?: number) { super(); h.instances.push(this); }
  }
  class PolySynth extends Base {
    kind = "synth";
    calls: any[] = [];
    constructor(_voice?: any, _opts?: any) { super(); h.instances.push(this); }
    set(opts: any) { this.calls.push(["set", opts]); return this; }
    triggerAttack(...args: any[]) { this.calls.push(["attack", ...args]); }
    triggerRelease(...args: any[]) { this.calls.push(["release", ...args]); }
    triggerAttackRelease(...args: any[]) { this.calls.push(["attackRelease", ...args]); }
  }
  class Synth extends Base {}
  class Player extends Base {
    kind = "player";
    loaded = true;
    playbackRate = 1;
    calls: any[] = [];
    constructor(_opts?: any) { super(); h.instances.push(this); }
    load() { return this; }
    start(...args: any[]) { this.calls.push(["start", ...args]); }
    stop(...args: any[]) { this.calls.push(["stop", ...args]); }
  }
  class MembraneSynth extends Base {
    kind = "drum";
    volume = { value: 0 };
    calls: any[] = [];
    constructor(_opts?: any) { super(); h.instances.push(this); }
    triggerAttackRelease(...args: any[]) { this.calls.push(["drum", ...args]); }
  }
  class NoiseSynth extends Base {
    kind = "noise";
    calls: any[] = [];
    constructor(_opts?: any) { super(); h.instances.push(this); }
    triggerAttackRelease(...args: any[]) { this.calls.push(["noise", ...args]); }
  }
  class MetalSynth extends Base {
    kind = "hat";
    volume = { value: 0 };
    calls: any[] = [];
    constructor(_opts?: any) { super(); h.instances.push(this); }
    triggerAttackRelease(...args: any[]) { this.calls.push(["hat", ...args]); }
  }
  class JCReverb extends Base {
    wet = { value: 0 };
    constructor(_room?: number) { super(); h.instances.push(this); }
  }
  class Compressor extends Base {
    constructor(_opts?: any) { super(); h.instances.push(this); }
  }
  class Limiter extends Base {
    constructor(_threshold?: number) { super(); h.instances.push(this); }
  }
  return {
    Channel,
    Filter,
    Gain,
    PolySynth,
    Synth,
    Player,
    MembraneSynth,
    NoiseSynth,
    MetalSynth,
    JCReverb,
    Compressor,
    Limiter,
    getTransport: () => h.transport,
    start: async () => {},
    now: () => 0,
    loaded: async () => {},
    gainToDb: () => -6,
  };
});

// eslint-disable-next-line import/first
import { StudioEngine } from "@/audio/studio/engine";
import type { MusicProjectState, StudioTrack } from "@/types/musicStudio";

const pianoTrack = (patch: Partial<StudioTrack> = {}): StudioTrack => ({
  id: "t1",
  name: "Piano",
  kind: "instrument",
  volume: 0.8,
  pan: 0,
  mute: false,
  solo: false,
  instrument: "synth",
  preset: "piano",
  ...patch,
});

const state = (tracks: StudioTrack[], extra: Partial<MusicProjectState> = {}): MusicProjectState => ({
  version: 1,
  tracks,
  notes: [],
  clips: [],
  assets: [],
  ...extra,
});

function last(kind: string) {
  for (let i = h.instances.length - 1; i >= 0; i--) {
    if (h.instances[i].kind === kind) return h.instances[i];
  }
  return undefined;
}

describe("StudioEngine playback reliability", () => {
  beforeAll(() => {
    h.transport.state = "stopped";
    h.transport.loop = false;
  });

  it("applies tuning changes without disposing the sounding synth", () => {
    const engine = new StudioEngine();
    engine.setProjectState(state([pianoTrack()]));
    const synth = last("synth");
    expect(synth).toBeTruthy();
    const dispose = vi.spyOn(synth, "dispose");

    engine.setProjectState(state([pianoTrack({ detune: 30, attack: 0.4, release: 1.2, filterHz: 3200, reverbSend: 0.3 })]));

    expect(dispose).not.toHaveBeenCalled();
    expect(synth.calls).toContainEqual(["set", { envelope: { attack: 0.4, release: 1.2 } }]);
    expect(synth.calls).toContainEqual(["set", { detune: 30 }]);
  });

  it("resolves the live instrument inside scheduled callbacks after a preset swap", () => {
    const engine = new StudioEngine();
    engine.setProjectState(state([pianoTrack()], {
      notes: [{ id: "n1", trackId: "t1", pitch: "C4", midi: 60, start: 0, duration: 1, velocity: 0.8 }],
    }));
    engine.schedule();
    expect(h.scheduled).toHaveLength(1);
    const oldSynth = last("synth");

    // swapping preset recreates the instrument
    engine.setProjectState(state([pianoTrack({ preset: "bass" })], {
      notes: [{ id: "n1", trackId: "t1", pitch: "C4", midi: 60, start: 0, duration: 1, velocity: 0.8 }],
    }));
    const newSynth = last("synth");
    expect(newSynth).not.toBe(oldSynth);

    h.scheduled[0].cb(1);
    expect(newSynth.calls.some((c: any[]) => c[0] === "attackRelease")).toBe(true);
    expect(oldSynth.calls.some((c: any[]) => c[0] === "attackRelease")).toBe(false);
  });

  it("honors an explicit loop length and auto-covers content otherwise", () => {
    const engine = new StudioEngine();
    engine.setProjectState(state([pianoTrack()], {
      notes: [{ id: "n1", trackId: "t1", pitch: "C4", midi: 60, start: 0, duration: 6, velocity: 0.8 }],
    }));
    engine.schedule();
    // content is under the 16-beat / 4-bar minimum, so auto loops 16 beats * 0.5s
    expect(h.transport.loopEnd).toBeCloseTo(8);

    engine.setLoopBeats(32);
    engine.schedule();
    expect(h.transport.loopEnd).toBeCloseTo(16);

    engine.setLoopBeats(null);
    engine.schedule();
    expect(h.transport.loopEnd).toBeCloseTo(8);
  });

  it("mutes every non-soloed track while any track is soloed", () => {
    const engine = new StudioEngine();
    const other = pianoTrack({ id: "t2", name: "Bass", preset: "bass" });
    engine.setProjectState(state([pianoTrack(), other]));
    const channels = () => h.instances.filter((i) => i.kind === "channel").slice(-2);
    expect(channels().every((c) => c.mute === false)).toBe(true);

    engine.setProjectState(state([pianoTrack({ solo: true }), other]));
    const [soloed, muted] = channels();
    expect(soloed.mute).toBe(false);
    expect(muted.mute).toBe(true);

    engine.setProjectState(state([pianoTrack(), other]));
    expect(channels().every((c) => c.mute === false)).toBe(true);
  });

  it("gates the pre-channel reverb sends for muted and non-soloed tracks", () => {
    const engine = new StudioEngine();
    const other = pianoTrack({ id: "t2", name: "Bass", preset: "bass" });
    const sends = () => h.instances.filter((i) => i.kind === "gain").slice(-2).map((g) => g.gain.value);

    engine.setProjectState(state([pianoTrack({ reverbSend: 0.4 }), other]));
    expect(sends()).toEqual([0.4, 0.12]);

    engine.setProjectState(state([pianoTrack({ reverbSend: 0.4, solo: true }), other]));
    expect(sends()).toEqual([0.4, 0]);

    engine.setProjectState(state([pianoTrack({ reverbSend: 0.4, mute: true }), other]));
    expect(sends()).toEqual([0, 0.12]);
  });

  it("clears a previous project's loop override on dispose", () => {
    const engine = new StudioEngine();
    engine.setProjectState(state([pianoTrack()], {
      notes: [{ id: "n1", trackId: "t1", pitch: "C4", midi: 60, start: 0, duration: 6, velocity: 0.8 }],
    }));
    engine.setLoopBeats(32);
    engine.schedule();
    expect(h.transport.loopEnd).toBeCloseTo(16);

    engine.disposeAll();

    engine.setProjectState(state([pianoTrack()], {
      notes: [{ id: "n2", trackId: "t1", pitch: "C4", midi: 60, start: 0, duration: 6, velocity: 0.8 }],
    }));
    engine.schedule();
    expect(h.transport.loopEnd).toBeCloseTo(8);
  });

  it("schedules newly added notes while the transport is running", () => {
    const engine = new StudioEngine();
    h.transport.state = "started";
    h.resetScheduled();
    engine.setProjectState(state([pianoTrack()]));
    const schedule = vi.spyOn(engine, "schedule");
    schedule.mockClear();

    engine.setProjectState(state([pianoTrack()], {
      notes: [{ id: "n2", trackId: "t1", pitch: "E4", midi: 64, start: 2, duration: 0.5, velocity: 0.7 }],
    }));

    expect(schedule).toHaveBeenCalledTimes(1);
    expect(h.scheduled).toHaveLength(1);
    h.transport.state = "stopped";
  });

  it("re-lays the schedule when asset URLs arrive after playback started", () => {
    const engine = new StudioEngine();
    const audio = pianoTrack({ id: "a1", name: "Audio", kind: "audio", preset: undefined, instrument: undefined });
    const clip = { id: "c1", trackId: "a1", assetId: "asset1", name: "Loop", start: 0, duration: 8 };
    h.transport.state = "started";
    try {
      h.resetScheduled();
      engine.setProjectState(state([audio], { clips: [clip] }));
      // No URL yet, so the clip cannot be scheduled.
      expect(h.scheduled).toHaveLength(0);

      engine.setAssetUrls({ asset1: "https://cdn/loop.wav" });
      expect(h.scheduled).toHaveLength(1);
    } finally {
      h.transport.state = "stopped";
    }
  });

  it("re-lays loop points when the tempo changes mid-playback", () => {
    const engine = new StudioEngine();
    h.transport.state = "started";
    try {
      engine.setProjectState(state([pianoTrack()], {
        notes: [{ id: "n1", trackId: "t1", pitch: "C4", midi: 60, start: 0, duration: 6, velocity: 0.8 }],
      }));
      engine.schedule();
      expect(h.transport.loopEnd).toBeCloseTo(8);

      engine.setBpm(240);
      expect(h.transport.bpm.value).toBe(240);
      expect(h.transport.loopEnd).toBeCloseTo(4);
    } finally {
      h.transport.bpm.value = 120;
      h.transport.state = "stopped";
    }
  });
});
