export type MusicAssetKind = "sample" | "ir" | "recording" | "export" | "instrument";

export interface MusicAsset {
  id: string;
  user_id: number;
  kind: MusicAssetKind;
  sha256: string;
  r2_key: string;
  filename: string;
  mime: string;
  bytes: number;
  duration_sec: number;
  sample_rate: number;
  channels: number;
  created_at: number;
  url?: string | null;
}

export interface MusicProjectSummary {
  id: string;
  user_id: number;
  title: string;
  bpm: number;
  time_signature: string;
  created_at: number;
  updated_at: number;
}

export interface StudioNote {
  id: string;
  pitch: string; // e.g. C4
  midi: number;
  start: number; // beats
  duration: number; // beats
  velocity: number; // 0-1
  trackId: string;
}

export interface StudioClip {
  id: string;
  trackId: string;
  assetId?: string;
  name: string;
  start: number; // beats
  duration: number; // beats
  offset?: number; // seconds into asset
  gain?: number;
}

export interface StudioTrack {
  id: string;
  name: string;
  kind: "instrument" | "audio" | "drums";
  volume: number; // 0-1
  pan: number; // -1..1
  mute: boolean;
  solo: boolean;
  instrument?: "sampler" | "synth" | "drumkit";
  preset?: "lead" | "pad" | "bass" | "keys" | "piano" | "drumkit";
  sampleAssetId?: string;
  // tuning
  attack?: number;
  release?: number;
  detune?: number; // cents
  filterHz?: number;
  reverbSend?: number; // 0-1
}

export interface MusicProjectState {
  version: number;
  tracks: StudioTrack[];
  clips: StudioClip[];
  notes: StudioNote[];
  assets: string[];
}

export interface MusicProject extends MusicProjectSummary {
  state: MusicProjectState;
}

export interface ProvenanceEvent {
  id: string;
  project_id: string | null;
  user_id: number;
  event_type: string;
  asset_id: string | null;
  asset_sha256: string;
  details: Record<string, unknown>;
  created_at: number;
}

export interface ProvenanceCertificate {
  version: number;
  type: string;
  project: Pick<MusicProject, "id" | "title" | "bpm" | "time_signature" | "created_at" | "updated_at">;
  owner: { user_id: number; email?: string };
  assets: Array<Pick<MusicAsset, "id" | "sha256" | "filename" | "kind" | "bytes" | "created_at" | "r2_key">>;
  events: ProvenanceEvent[];
  generated_at: number;
  certificate_sha256: string;
}
