/**
 * Física do canvas: retângulos sólidos e setas que contornam o que está no caminho.
 *
 *  - `separate`: os retângulos têm uma distância mínima entre si; quem se sobrepõe é empurrado para fora, e quem
 *    está "fixo" (o que o usuário arrasta, ou os que já estavam lá quando um novo nasce) não sai do lugar.
 *  - `routeEdge`: a seta não atravessa retângulos; ela os contorna, como uma corda esticada em volta dos cantos.
 *    Setas diferentes podem se cruzar (o desenho faz uma passar por cima da outra).
 *
 * Funções puras sobre retângulos `{x, y}` = centro, `{w, h}` = tamanho.
 */

export interface Rect {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Pt {
  x: number;
  y: number;
}

export const MIN_GAP = 28;

/**
 * Afasta os retângulos até que cada par tenha `gap` de folga (borda a borda). Devolve só quem mudou de lugar.
 * Cada par se separa pelo eixo de menor sobreposição; entre dois livres, cada um anda metade.
 */
export function separate(rects: Rect[], pinned: Iterable<string> = [], gap = MIN_GAP, iterations = 60): Map<string, Pt> {
  const fixed = new Set(pinned);
  const pos = new Map(rects.map((r) => [r.id, { x: r.x, y: r.y }]));
  const order = [...rects].sort((a, b) => (a.id < b.id ? -1 : 1));
  for (let it = 0; it < iterations; it++) {
    let moved = false;
    for (let i = 0; i < order.length; i++) {
      for (let j = i + 1; j < order.length; j++) {
        const a = order[i];
        const b = order[j];
        if (fixed.has(a.id) && fixed.has(b.id)) continue;
        const pa = pos.get(a.id)!;
        const pb = pos.get(b.id)!;
        const dx = pb.x - pa.x;
        const dy = pb.y - pa.y;
        const ox = (a.w + b.w) / 2 + gap - Math.abs(dx);
        const oy = (a.h + b.h) / 2 + gap - Math.abs(dy);
        if (ox <= 0.01 || oy <= 0.01) continue;
        const shareA = fixed.has(a.id) ? 0 : fixed.has(b.id) ? 1 : 0.5;
        const shareB = 1 - shareA;
        if (ox < oy) {
          const s = dx === 0 ? 1 : Math.sign(dx);
          pa.x -= s * ox * shareA;
          pb.x += s * ox * shareB;
        } else {
          const s = dy === 0 ? 1 : Math.sign(dy);
          pa.y -= s * oy * shareA;
          pb.y += s * oy * shareB;
        }
        moved = true;
      }
    }
    if (!moved) break;
  }
  const out = new Map<string, Pt>();
  for (const r of rects) {
    const p = pos.get(r.id)!;
    if (Math.abs(p.x - r.x) > 0.5 || Math.abs(p.y - r.y) > 0.5) out.set(r.id, { x: Math.round(p.x), y: Math.round(p.y) });
  }
  return out;
}

// ---- setas ----------------------------------------------------------------

const inflate = (r: Rect, m: number) => ({ x0: r.x - r.w / 2 - m, y0: r.y - r.h / 2 - m, x1: r.x + r.w / 2 + m, y1: r.y + r.h / 2 + m });

/** Fração (0..1) do segmento a→b em que ele entra no retângulo, ou null se não o atravessa. */
function hit(a: Pt, b: Pt, r: ReturnType<typeof inflate>): number | null {
  const eps = 0.5; // encostar na borda inflada não conta: é onde a corda passa
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  for (const [p, q] of [
    [-dx, a.x - (r.x0 + eps)],
    [dx, r.x1 - eps - a.x],
    [-dy, a.y - (r.y0 + eps)],
    [dy, r.y1 - eps - a.y],
  ]) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const t = q / p;
      if (p < 0) {
        if (t > t1) return null;
        t0 = Math.max(t0, t);
      } else {
        if (t < t0) return null;
        t1 = Math.min(t1, t);
      }
    }
  }
  return t0 < t1 ? t0 : null;
}

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const length = (pts: Pt[]) => pts.reduce((s, p, i) => (i ? s + dist(pts[i - 1], p) : 0), 0);

/**
 * Caminho de `a` até `b` sem atravessar os `obstacles`: reta quando livre; senão, passa pelos cantos (com `margin`
 * de folga) do primeiro obstáculo no caminho, escolhendo o desvio mais curto. Devolve os pontos, incluindo a e b.
 */
export function routeEdge(a: Pt, b: Pt, obstacles: Rect[], margin = 14, depth = 0): Pt[] {
  const boxes = obstacles.map((o) => ({ o, box: inflate(o, margin) }));
  let first: { box: ReturnType<typeof inflate>; t: number } | null = null;
  for (const { box } of boxes) {
    const t = hit(a, b, box);
    if (t !== null && (!first || t < first.t)) first = { box, t };
  }
  if (!first || depth >= 4) return [a, b];
  const { x0, y0, x1, y1 } = first.box;
  const corners = [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ]
    .filter((c) => dist(c, a) > 1 && dist(c, b) > 1) // o próprio ponto de partida ou chegada não é desvio
    .sort((p, q) => dist(a, p) + dist(p, b) - (dist(a, q) + dist(q, b)));
  let best: Pt[] | null = null;
  for (const c of corners.slice(0, 2)) {
    const left = routeEdge(a, c, obstacles, margin, depth + 1);
    const right = routeEdge(c, b, obstacles, margin, depth + 1);
    const path = [...left, ...right.slice(1)];
    if (!best || length(path) < length(best)) best = path;
  }
  return best ?? [a, b];
}

/** Caminho SVG de uma corda: segmentos retos com os cantos arredondados. */
export function ropePath(pts: Pt[], radius = 18): string {
  if (pts.length < 3) return pts.map((p, i) => `${i ? 'L' : 'M'} ${p.x} ${p.y}`).join(' ');
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const r = Math.min(radius, dist(pts[i - 1], p) / 2, dist(p, pts[i + 1]) / 2);
    const u = (q: Pt) => ({ x: (q.x - p.x) / (dist(p, q) || 1), y: (q.y - p.y) / (dist(p, q) || 1) });
    const a = u(pts[i - 1]);
    const c = u(pts[i + 1]);
    d += ` L ${p.x + a.x * r} ${p.y + a.y * r} Q ${p.x} ${p.y} ${p.x + c.x * r} ${p.y + c.y * r}`;
  }
  const last = pts[pts.length - 1];
  return `${d} L ${last.x} ${last.y}`;
}

/** Ponto no meio (em comprimento) do caminho: onde fica o rótulo da seta. */
export function midpoint(pts: Pt[]): Pt {
  let half = length(pts) / 2;
  for (let i = 1; i < pts.length; i++) {
    const seg = dist(pts[i - 1], pts[i]);
    if (half <= seg && seg > 0) {
      const t = half / seg;
      return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t };
    }
    half -= seg;
  }
  return pts[pts.length - 1];
}
