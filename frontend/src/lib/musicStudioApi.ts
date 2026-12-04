import { API_BASE, backendAuthHeaders } from "@/lib/api";
import type { MusicAsset, MusicProject, MusicProjectSummary, ProvenanceCertificate, ProvenanceEvent } from "@/types/musicStudio";

async function parseOrThrow(res: Response, fallback: string) {
  if (res.ok) return res.json();
  let detail = fallback;
  try {
    const parsed = JSON.parse(await res.text());
    if (parsed && typeof parsed.detail === "string" && parsed.detail) detail = parsed.detail;
  } catch {
    // Non-JSON error body: keep the friendly fallback instead of surfacing a
    // JSON parse error to the user.
  }
  throw new Error(detail);
}

export async function listMusicAssets(): Promise<MusicAsset[]> {
  const res = await fetch(`${API_BASE}/api/v1/music-studio/assets`, { headers: backendAuthHeaders(), cache: "no-store" });
  const data = await parseOrThrow(res, `Failed to load assets (${res.status})`);
  return data.items || [];
}

export async function uploadMusicAsset(params: {
  file: Blob;
  filename: string;
  kind?: string;
  projectId?: string;
  durationSec?: number;
  sampleRate?: number;
  channels?: number;
}): Promise<MusicAsset> {
  const fd = new FormData();
  fd.append("file", params.file, params.filename);
  fd.append("kind", params.kind || "sample");
  if (params.projectId) fd.append("project_id", params.projectId);
  if (params.durationSec) fd.append("duration_sec", String(params.durationSec));
  if (params.sampleRate) fd.append("sample_rate", String(params.sampleRate));
  if (params.channels) fd.append("channels", String(params.channels));
  const res = await fetch(`${API_BASE}/api/v1/music-studio/assets/upload`, {
    method: "POST",
    headers: backendAuthHeaders(),
    body: fd,
  });
  return parseOrThrow(res, `Asset upload failed (${res.status})`);
}

export async function deleteMusicAsset(assetId: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/v1/music-studio/assets/${encodeURIComponent(assetId)}`, {
    method: "DELETE",
    headers: backendAuthHeaders(),
  });
  await parseOrThrow(res, `Delete failed (${res.status})`);
}

export async function listMusicProjects(): Promise<MusicProjectSummary[]> {
  const res = await fetch(`${API_BASE}/api/v1/music-studio/projects`, { headers: backendAuthHeaders(), cache: "no-store" });
  const data = await parseOrThrow(res, `Failed to load projects (${res.status})`);
  return data.items || [];
}

export async function createMusicProject(payload: { title: string; bpm?: number; time_signature?: string }): Promise<MusicProject> {
  const res = await fetch(`${API_BASE}/api/v1/music-studio/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...backendAuthHeaders() },
    body: JSON.stringify(payload),
  });
  return parseOrThrow(res, `Failed to create project (${res.status})`);
}

export async function getMusicProject(projectId: string): Promise<MusicProject> {
  const res = await fetch(`${API_BASE}/api/v1/music-studio/projects/${encodeURIComponent(projectId)}`, {
    headers: backendAuthHeaders(),
    cache: "no-store",
  });
  return parseOrThrow(res, `Failed to load project (${res.status})`);
}

export async function saveMusicProject(projectId: string, payload: Partial<MusicProject>): Promise<MusicProject> {
  const res = await fetch(`${API_BASE}/api/v1/music-studio/projects/${encodeURIComponent(projectId)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...backendAuthHeaders() },
    body: JSON.stringify(payload),
  });
  return parseOrThrow(res, `Failed to save project (${res.status})`);
}

export async function getMusicProvenance(projectId: string): Promise<ProvenanceEvent[]> {
  const res = await fetch(`${API_BASE}/api/v1/music-studio/projects/${encodeURIComponent(projectId)}/provenance`, {
    headers: backendAuthHeaders(),
    cache: "no-store",
  });
  const data = await parseOrThrow(res, `Failed to load provenance (${res.status})`);
  return data.events || [];
}

export async function addMusicProvenance(projectId: string, event: { event_type: string; asset_id?: string; asset_sha256?: string; details?: Record<string, unknown> }): Promise<ProvenanceEvent> {
  const res = await fetch(`${API_BASE}/api/v1/music-studio/projects/${encodeURIComponent(projectId)}/provenance`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...backendAuthHeaders() },
    body: JSON.stringify(event),
  });
  return parseOrThrow(res, `Failed to record provenance (${res.status})`);
}

export async function deleteMusicProject(projectId: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/v1/music-studio/projects/${encodeURIComponent(projectId)}`, {
    method: "DELETE",
    headers: backendAuthHeaders(),
  });
  await parseOrThrow(res, `Failed to delete project (${res.status})`);
}

export async function getMusicCertificate(projectId: string): Promise<ProvenanceCertificate> {
  const res = await fetch(`${API_BASE}/api/v1/music-studio/projects/${encodeURIComponent(projectId)}/certificate`, {
    headers: backendAuthHeaders(),
    cache: "no-store",
  });
  return parseOrThrow(res, `Failed to load certificate (${res.status})`);
}
