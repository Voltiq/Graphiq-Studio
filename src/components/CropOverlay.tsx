import { useEffect, useReducer } from "react";
import type { Doc } from "../engine/document";
import { useApp } from "../state/app";
import { boxPoint, CROP_HANDLES, cropSession, useCrop, type CropBox } from "../state/crop";
import { isConvex, perspectiveSession, perspectiveSize, quadPoint, usePerspective } from "../state/perspective";
import { onViewChange, viewport } from "../state/viewport";

/** Where the guide lines cross the box (0–1), for each overlay. */
const GUIDES: Record<string, number[]> = {
  thirds: [1 / 3, 2 / 3],
  golden: [0.382, 0.618],
  grid: [1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6],
};

/**
 * The crop tool's box on the canvas: the image outside it dimmed, its guides (thirds, golden ratio,
 * a grid or diagonals), its handles, its size, and the straighten line while one is drawn.
 */
export function CropOverlay({ doc }: { doc: Doc }) {
  const a = useApp();
  useCrop();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => onViewChange(redraw), []);
  const s = a.tool === "crop" ? cropSession(doc) : null;
  const v = doc.view;
  if (!s || !v) return null;
  const k = 1 / viewport.dpr;
  const vx = Math.round(v.x);
  const vy = Math.round(v.y);
  const screen = ([x, y]: [number, number]): [number, number] => [(vx + x * v.zoom) * k, (vy + y * v.zoom) * k];
  const b: CropBox = s.box;
  const at = (u: number, u2: number) => screen(boxPoint(b, u, u2));
  const corners = [at(0, 0), at(1, 0), at(1, 1), at(0, 1)];
  const poly = corners.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const W = viewport.width * k;
  const H = viewport.height * k;
  const shade = `M-10,-10H${W + 10}V${H + 10}H-10Z M${corners.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" L")}Z`;
  const overlay = a.crop.overlay;
  const lines: [number, number, number, number][] = [];
  if (GUIDES[overlay])
    for (const u of GUIDES[overlay]) {
      lines.push([...at(u, 0), ...at(u, 1)]);
      lines.push([...at(0, u), ...at(1, u)]);
    }
  if (overlay === "diagonal") {
    // Diagonals from each corner at 45° to the long side (a classic composition guide).
    const sq = Math.min(b.w, b.h);
    const uw = sq / b.w;
    const vh = sq / b.h;
    lines.push([...at(0, 0), ...at(uw, vh)], [...at(1, 0), ...at(1 - uw, vh)], [...at(0, 1), ...at(uw, 1 - vh)], [...at(1, 1), ...at(1 - uw, 1 - vh)]);
  }
  const label = `${Math.round(b.w)} × ${Math.round(b.h)} px${Math.abs(b.angle) >= 0.05 ? ` · ${b.angle.toFixed(1)}°` : ""}`;
  const bottom = corners.reduce((p, c) => (c[1] > p[1] ? c : p));
  const line = s.line ? [...screen([s.line[0], s.line[1]]), ...screen([s.line[2], s.line[3]])] : null;
  return (
    <svg className="crop-overlay" aria-hidden="true">
      <path className="crop-shade" d={shade} fillRule="evenodd" />
      {lines.map((l, i) => (
        <line key={i} className="crop-guide" x1={l[0]} y1={l[1]} x2={l[2]} y2={l[3]} />
      ))}
      <polygon className="crop-edge-under" points={poly} />
      <polygon className="crop-edge" points={poly} />
      {CROP_HANDLES.map(([u, w]) => {
        const [x, y] = at(u, w);
        return <rect key={`${u}:${w}`} className="crop-handle" x={x - 4.5} y={y - 4.5} width="9" height="9" rx="1.5" />;
      })}
      <foreignObject x={bottom[0] - 90} y={bottom[1] + 38 > H ? bottom[1] - 34 : bottom[1] + 10} width="180" height="28">
        <div className="crop-size">{label}</div>
      </foreignObject>
      {line && (
        <>
          <line className="crop-straighten-under" x1={line[0]} y1={line[1]} x2={line[2]} y2={line[3]} />
          <line className="crop-straighten" x1={line[0]} y1={line[1]} x2={line[2]} y2={line[3]} />
        </>
      )}
    </svg>
  );
}

/** The perspective crop tool's four corners, the grid they make, and the size it comes out at. */
export function PerspectiveOverlay({ doc }: { doc: Doc }) {
  const a = useApp();
  usePerspective();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => onViewChange(redraw), []);
  const s = a.tool === "perspective-crop" ? perspectiveSession(doc) : null;
  const v = doc.view;
  if (!s || !v) return null;
  const k = 1 / viewport.dpr;
  const vx = Math.round(v.x);
  const vy = Math.round(v.y);
  const screen = ([x, y]: [number, number]): [number, number] => [(vx + x * v.zoom) * k, (vy + y * v.zoom) * k];
  const q = s.quad;
  const ok = isConvex(q);
  const corners = q.map(screen);
  const pts = (c: [number, number][]) => c.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`);
  const W = viewport.width * k;
  const H = viewport.height * k;
  const shade = `M-10,-10H${W + 10}V${H + 10}H-10Z M${pts(corners).join(" L")}Z`;
  // The grid, drawn through the perspective so it shows how the straightened image will lie.
  const lines: [number, number, number, number][] = [];
  if (ok)
    for (let i = 1; i < 6; i++) {
      const u = i / 6;
      lines.push([...screen(quadPoint(q, u, 0)), ...screen(quadPoint(q, u, 1))]);
      lines.push([...screen(quadPoint(q, 0, u)), ...screen(quadPoint(q, 1, u))]);
    }
  const [w, h] = perspectiveSize(s);
  const bottom = corners.reduce((p, c) => (c[1] > p[1] ? c : p));
  const mids = corners.map((c, i) => {
    const d = corners[(i + 1) % 4];
    return [(c[0] + d[0]) / 2, (c[1] + d[1]) / 2] as [number, number];
  });
  return (
    <svg className={`crop-overlay${ok ? "" : " is-bad"}`} aria-hidden="true">
      <path className="crop-shade" d={shade} fillRule="evenodd" />
      {lines.map((l, i) => (
        <line key={i} className="crop-guide" x1={l[0]} y1={l[1]} x2={l[2]} y2={l[3]} />
      ))}
      <polygon className="crop-edge-under" points={pts(corners).join(" ")} />
      <polygon className="crop-edge" points={pts(corners).join(" ")} />
      {[...corners, ...mids].map(([x, y], i) => (
        <rect key={i} className={i < 4 ? "crop-handle" : "crop-handle is-edge"} x={x - 4.5} y={y - 4.5} width="9" height="9" rx={i < 4 ? 1.5 : 4.5} />
      ))}
      <foreignObject x={bottom[0] - 90} y={bottom[1] + 38 > H ? bottom[1] - 34 : bottom[1] + 10} width="180" height="28">
        <div className="crop-size">{ok ? `${w} × ${h} px` : "—"}</div>
      </foreignObject>
    </svg>
  );
}
