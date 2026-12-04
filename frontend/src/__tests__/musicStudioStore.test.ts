import { beforeEach, describe, expect, it } from "vitest";
import { useMusicStudioStore } from "@/store/useMusicStudioStore";
import type { MusicProject } from "@/types/musicStudio";

const makeProject = (): MusicProject => ({
  id: "p1",
  user_id: 1,
  title: "Test",
  bpm: 120,
  time_signature: "4/4",
  created_at: 0,
  updated_at: 0,
  state: {
    version: 1,
    tracks: [
      { id: "t1", name: "Piano", kind: "instrument", volume: 0.8, pan: 0, mute: false, solo: false, preset: "piano" },
    ],
    notes: [],
    clips: [],
    assets: [],
  },
});

describe("music studio store history", () => {
  beforeEach(() => {
    useMusicStudioStore.setState({
      project: null,
      revision: 0,
      selectedTrackId: null,
      past: [],
      future: [],
      lastEditKey: null,
      lastEditAt: 0,
    });
    useMusicStudioStore.getState().setProject(makeProject());
  });

  it("undoes and redoes note edits", () => {
    const s = useMusicStudioStore.getState();
    s.addNote("t1", "C4", 60, 0, 1, 0.8);
    expect(useMusicStudioStore.getState().project?.state.notes).toHaveLength(1);
    expect(useMusicStudioStore.getState().past).toHaveLength(1);

    useMusicStudioStore.getState().undo();
    expect(useMusicStudioStore.getState().project?.state.notes).toHaveLength(0);
    expect(useMusicStudioStore.getState().future).toHaveLength(1);

    useMusicStudioStore.getState().redo();
    expect(useMusicStudioStore.getState().project?.state.notes).toHaveLength(1);
    expect(useMusicStudioStore.getState().project?.state.notes[0].pitch).toBe("C4");
  });

  it("coalesces rapid slider edits into one undo step", () => {
    useMusicStudioStore.getState().updateTrack("t1", { volume: 0.6 });
    useMusicStudioStore.getState().updateTrack("t1", { volume: 0.3 });
    const state = useMusicStudioStore.getState();
    expect(state.past).toHaveLength(1);
    expect(state.project?.state.tracks[0].volume).toBe(0.3);

    useMusicStudioStore.getState().undo();
    expect(useMusicStudioStore.getState().project?.state.tracks[0].volume).toBe(0.8);
  });

  it("clears history when switching projects", () => {
    useMusicStudioStore.getState().addNote("t1", "D4", 62, 1, 1, 0.8);
    expect(useMusicStudioStore.getState().past).toHaveLength(1);

    useMusicStudioStore.getState().setProject({ ...makeProject(), id: "p2" });
    expect(useMusicStudioStore.getState().past).toHaveLength(0);
    expect(useMusicStudioStore.getState().future).toHaveLength(0);
  });

  it("clamps out-of-range BPM edits instead of storing 0 or >240", () => {
    useMusicStudioStore.getState().updateProjectMeta({ bpm: 0 });
    expect(useMusicStudioStore.getState().project?.bpm).toBe(40);

    useMusicStudioStore.getState().updateProjectMeta({ bpm: 999 });
    expect(useMusicStudioStore.getState().project?.bpm).toBe(240);

    useMusicStudioStore.getState().updateProjectMeta({ bpm: Number.NaN });
    expect(useMusicStudioStore.getState().project?.bpm).toBe(240);
  });

  it("normalizes imported state so missing arrays or track fields cannot crash the editor", () => {
    const imported = {
      ...makeProject(),
      state: {
        version: 1,
        tracks: [{ id: "t1", name: "Lead", kind: "instrument" }],
      },
    } as any;
    useMusicStudioStore.getState().setProject(imported);

    const state = useMusicStudioStore.getState().project!.state;
    expect(state.clips).toEqual([]);
    expect(state.notes).toEqual([]);
    expect(state.assets).toEqual([]);
    expect(state.tracks[0]).toMatchObject({ id: "t1", volume: 0.8, pan: 0, mute: false, solo: false });
  });
});
