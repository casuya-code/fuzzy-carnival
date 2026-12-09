export type EasingName = "linear" | "ease-in" | "ease-out" | "ease-in-out" | "step";

export type MotionKeyframe = {
  time: number; // seconds
  scale?: number;
  x?: number; // px offset from center
  y?: number; // px offset from center
  opacity?: number; // 0..1
  easing?: EasingName;
  // optional shape/mask animation (simple circle/rect mask)
  maskShape?: "none" | "circle" | "rect";
  maskX?: number; // -1..1 relative center offset
  maskY?: number; // -1..1
  maskSize?: number; // 0.05..1.5
  maskFeather?: number; // 0..1
  maskOpacity?: number; // 0..1 (mask strength)
};

export const DEFAULT_KEYFRAME: MotionKeyframe = { time: 0, scale: 1, x: 0, y: 0, opacity: 1, easing: "ease-in-out" };

function clamp(n: number, lo: number, hi: number) { return Math.max(lo, Math.min(hi, n)); }
function ease(name: EasingName | undefined, t: number) {
  const p = clamp(t, 0, 1);
  if (name === "step") return 0;
  if (name === "ease-in") return p * p;
  if (name === "ease-out") return 1 - (1 - p) * (1 - p);
  if (name === "ease-in-out") return p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
  return p;
}

export function evalKeyframes(kfs: MotionKeyframe[], timeSec: number): Required<Pick<MotionKeyframe, "scale"|"x"|"y"|"opacity">> {
  const base = { scale: 1, x: 0, y: 0, opacity: 1 };
  const rows = [...(kfs || [])].filter(k => Number.isFinite(k.time)).sort((a,b)=>a.time-b.time);
  if (!rows.length) return base;
  const get = (prop: keyof typeof base) => {
    const pts = rows.filter(r => typeof r[prop] === "number") as Array<MotionKeyframe & Record<typeof prop, number>>;
    if (!pts.length) return base[prop];
    if (timeSec <= pts[0].time) return pts[0][prop];
    for (let i=0;i<pts.length-1;i++){
      const a=pts[i], b=pts[i+1];
      if (timeSec <= b.time) {
        const span = Math.max(0.0001, b.time - a.time);
        const p = ease(b.easing || "linear", (timeSec - a.time)/span);
        return a[prop] + (b[prop]-a[prop]) * p;
      }
    }
    return pts[pts.length-1][prop];
  };
  return { scale: get("scale"), x: get("x"), y: get("y"), opacity: get("opacity") };
}

export function normalizeMotionKeyframes(input: unknown, durationSec: number): MotionKeyframe[] {
  if (!Array.isArray(input)) return [];
  const out: MotionKeyframe[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const t = Number(o.time);
    if (!Number.isFinite(t)) continue;
    const k: MotionKeyframe = {
      time: Math.max(0, Math.min(durationSec || 9999, t)),
      easing: (["linear", "ease-in", "ease-out", "ease-in-out", "step"].includes(String(o.easing)) ? (o.easing as EasingName) : "linear"),
    };
    if (o.scale != null && Number.isFinite(Number(o.scale))) k.scale = Math.max(0.2, Math.min(4, Number(o.scale)));
    if (o.x != null && Number.isFinite(Number(o.x))) k.x = Math.max(-2000, Math.min(2000, Number(o.x)));
    if (o.y != null && Number.isFinite(Number(o.y))) k.y = Math.max(-2000, Math.min(2000, Number(o.y)));
    if (o.opacity != null && Number.isFinite(Number(o.opacity))) k.opacity = Math.max(0, Math.min(1, Number(o.opacity)));
    if (k.scale != null || k.x != null || k.y != null || k.opacity != null) out.push(k);
  }
  out.sort((a, b) => a.time - b.time);
  return out.slice(0, 60);
}

export function keyframeSummary(kfs: MotionKeyframe[] | undefined): string {
  const n = kfs?.length || 0;
  if (!n) return "No keyframes";
  return `${n} keyframe${n === 1 ? "" : "s"}`;
}
