import { useEffect, useReducer } from "react";
import type { Doc } from "../engine/document";
import { Floating } from "../engine/floating";
import { isoCurve, type Pt } from "../engine/warp";
import { isMoveTool, useApp } from "../state/app";
import { onViewChange, viewport } from "../state/viewport";
import { useWarp } from "../state/warp";

/** The warp's net on the canvas: its curves a third of the way apart, and its sixteen points. */
export function WarpOverlay({ doc }: { doc: Doc }) {
  const a = useApp();
  useWarp();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => onViewChange(redraw), []);
  const f = doc.floating instanceof Floating ? doc.floating : null;
  const v = doc.view;
  if (!f?.warp || !v || !isMoveTool(a.tool) || a.transformMode !== "warp") return null;
  const k = 1 / viewport.dpr;
  const vx = Math.round(v.x);
  const vy = Math.round(v.y);
  const s = ([x, y]: Pt) => `${((vx + x * v.zoom) * k).toFixed(1)},${((vy + y * v.zoom) * k).toFixed(1)}`;
  const curves: string[] = [];
  for (const t of [0, 1 / 3, 2 / 3, 1])
    for (const across of [true, false]) {
      const [p0, p1, p2, p3] = isoCurve(f.warp, t, across);
      curves.push(`M${s(p0)}C${s(p1)} ${s(p2)} ${s(p3)}`);
    }
  const edge = (t: number) => t === 0 || t === 3;
  return (
    <svg className="warp-overlay" aria-hidden="true">
      <path className="warp-under" d={curves.join("")} />
      <path className="warp-line" d={curves.join("")} />
      {f.warp.map((p, i) => {
        const [x, y] = s(p).split(",").map(Number);
        const corner = edge(i % 4) && edge(Math.floor(i / 4));
        return <circle key={i} className={corner ? "warp-point is-corner" : "warp-point"} cx={x} cy={y} r={corner ? 4.5 : 3.5} />;
      })}
    </svg>
  );
}
