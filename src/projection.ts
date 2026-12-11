import { descendantNodeIds, parentIndex } from './groups.ts';
import type { Diagram, DiagramNode } from './model.ts';

/**
 * Projeção semântica: o desenho que o zoom mostra, derivado do grafo original e da hierarquia.
 * Função pura: nada aqui é salvo, e o modelo não muda. A mesma regra serve a qualquer profundidade.
 */

export type Size = { w: number; h: number };
/** Tamanho de um retângulo ou do representante de um grupo (que mostra só o nome). */
export type Measure = (item: { text: string; owner?: string }) => Size;

export interface ProjNode {
  /** Id do retângulo original ou do grupo colapsado (que é o próprio id do grupo). */
  id: string;
  kind: 'node' | 'group';
  text: string;
  owner?: string;
  active?: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Para um grupo colapsado: quantos retângulos originais ele esconde. */
  hidden?: number;
  /** Aumento do representante de um grupo colapsado, para continuar legível longe (w e h já o incluem). */
  scale: number;
}

export interface ProjEdge {
  /** Seta original (id dela) ou agregada (`de>para`). */
  id: string;
  from: string;
  to: string;
  /** Ids das setas originais representadas, na ordem do diagrama. */
  ids: string[];
  count: number;
  /** Só uma seta original, sem agregação: pode ser editada. */
  single: boolean;
  text: string;
  animated: boolean;
}

/** Moldura de um grupo aberto: um retângulo atrás dos filhos visíveis. */
export interface Frame {
  id: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 0 = mais externo. */
  depth: number;
}

export interface Projection {
  nodes: ProjNode[];
  edges: ProjEdge[];
  frames: Frame[];
  /** Retângulo original → quem o representa na tela (ele mesmo ou o grupo colapsado mais externo). */
  repOf: Map<string, string>;
  /** Setas originais que viraram internas a um grupo colapsado: não aparecem. */
  internal: Set<string>;
  /** Seta original → id da seta projetada que a mostra (ausente se interna). */
  edgeOf: Map<string, string>;
}

const FRAME_PAD = 28;
const FRAME_HEAD = 22;

const boxOf = (n: DiagramNode, m: Measure) => {
  const { w, h } = m(n);
  return { x0: n.x - w / 2, y0: n.y - h / 2, x1: n.x + w / 2, y1: n.y + h / 2 };
};

/** Caixa que envolve os retângulos originais do grupo (em qualquer profundidade). */
export function groupBox(d: Diagram, groupId: string, m: Measure) {
  const byId = new Map(d.nodes.map((n) => [n.id, n]));
  const boxes = descendantNodeIds(d, groupId).flatMap((id) => (byId.has(id) ? [boxOf(byId.get(id)!, m)] : []));
  if (!boxes.length) return null;
  return {
    x0: Math.min(...boxes.map((b) => b.x0)),
    y0: Math.min(...boxes.map((b) => b.y0)),
    x1: Math.max(...boxes.map((b) => b.x1)),
    y1: Math.max(...boxes.map((b) => b.y1)),
  };
}

/** Limiares, em pixels de tela, do maior lado do grupo: abaixo de COLLAPSE ele vira um retângulo; acima de EXPAND volta. */
export const COLLAPSE_BELOW = 220;
export const EXPAND_ABOVE = 280;

/**
 * Quais grupos estão colapsados na escala `k`. Critério único para qualquer nível: o maior lado do grupo, em pixels
 * de tela, caiu abaixo de COLLAPSE_BELOW. A histerese (EXPAND_ABOVE) impede o grupo de piscar perto do limiar:
 * um grupo já colapsado só reabre quando passa de EXPAND_ABOVE. `prev` é o estado anterior.
 */
export function collapsedGroups(d: Diagram, k: number, m: Measure, prev: ReadonlySet<string> = new Set()): Set<string> {
  const out = new Set<string>();
  for (const g of d.groups ?? []) {
    const b = groupBox(d, g.id, m);
    if (!b) continue;
    const side = Math.max(b.x1 - b.x0, b.y1 - b.y0) * k;
    if (side < (prev.has(g.id) ? EXPAND_ABOVE : COLLAPSE_BELOW)) out.add(g.id);
  }
  return out;
}

/** Quanto da tela (em fração do tamanho natural) o representante de um grupo colapsado tenta ocupar ao se afastar. */
export const REP_SCREEN = 0.85;

/**
 * `k` é a escala da câmera: o representante de um grupo colapsado cresce no desenho (1/k) para manter um tamanho
 * legível na tela, sem passar do tamanho que o grupo ocupa (a caixa dos componentes dele).
 */
export function project(d: Diagram, collapsed: ReadonlySet<string>, m: Measure, k = 1): Projection {
  const parent = parentIndex(d);
  const groups = new Map((d.groups ?? []).map((g) => [g.id, g]));

  /** Quem representa `id` na tela: o ancestral colapsado mais externo, ou o próprio item. */
  const rep = (id: string) => {
    let out = id;
    for (let cur = parent.get(id); cur; cur = parent.get(cur)) if (collapsed.has(cur)) out = cur;
    return out;
  };

  const nodes: ProjNode[] = [];
  const repOf = new Map<string, string>();
  const shownGroups = new Set<string>();
  for (const n of d.nodes) {
    const r = rep(n.id);
    repOf.set(n.id, r);
    if (r === n.id) {
      const { w, h } = m(n);
      nodes.push({ id: n.id, kind: 'node', text: n.text, owner: n.owner, active: n.active, x: n.x, y: n.y, w, h, scale: 1 });
    } else if (!shownGroups.has(r)) {
      shownGroups.add(r);
      const g = groups.get(r)!;
      const b = groupBox(d, r, m)!;
      const { w: w0, h: h0 } = m({ text: g.text });
      const room = Math.max((b.x1 - b.x0) / w0, (b.y1 - b.y0) / h0);
      const scale = Math.max(1, Math.min(REP_SCREEN / Math.max(k, 1e-6), room));
      const w = w0 * scale;
      const h = h0 * scale;
      const inside = new Set(descendantNodeIds(d, r));
      nodes.push({
        id: r,
        kind: 'group',
        text: g.text,
        active: d.nodes.some((x) => inside.has(x.id) && x.active) || undefined,
        x: (b.x0 + b.x1) / 2,
        y: (b.y0 + b.y1) / 2,
        w,
        h,
        scale,
        hidden: inside.size,
      });
    }
  }

  // Setas: cada original vai de representante a representante; as internas somem, as demais se agregam por par ordenado.
  const edges: ProjEdge[] = [];
  const byPair = new Map<string, ProjEdge>();
  const internal = new Set<string>();
  const edgeOf = new Map<string, string>();
  for (const e of d.edges) {
    const a = repOf.get(e.from);
    const b = repOf.get(e.to);
    if (!a || !b) continue;
    if (a === b && e.from !== e.to) {
      internal.add(e.id); // as duas pontas estão dentro do mesmo grupo colapsado
      continue;
    }
    if (a === b && a !== e.from) {
      internal.add(e.id); // laço de um retângulo escondido num grupo colapsado
      continue;
    }
    const key = `${a}>${b}`;
    let p = byPair.get(key);
    if (!p) {
      p = { id: key, from: a, to: b, ids: [], count: 0, single: true, text: '', animated: false };
      byPair.set(key, p);
      edges.push(p);
    }
    p.ids.push(e.id);
    p.count++;
    p.animated ||= Boolean(e.animated);
    if (p.count === 1) p.text = e.text;
    else {
      p.single = false;
      p.text = '';
    }
  }
  for (const p of edges) {
    if (p.single) p.id = p.ids[0]; // sem agregação, a seta projetada é a própria original
    for (const id of p.ids) edgeOf.set(id, p.id);
  }

  // Molduras: grupos abertos cujo ancestral não está colapsado. Cada moldura envolve as dos grupos filhos, com folga,
  // para que os nomes dos níveis aninhados não se sobreponham. Os mais externos ficam atrás.
  const byId = new Map(d.nodes.map((n) => [n.id, n]));
  const boxes = new Map<string, { x0: number; y0: number; x1: number; y1: number }>();
  const frameBox = (id: string): { x0: number; y0: number; x1: number; y1: number } | null => {
    if (boxes.has(id)) return boxes.get(id)!;
    const g = groups.get(id);
    if (!g) return null;
    const parts = g.members.flatMap((mem) => {
      if (mem.kind === 'node') return byId.has(mem.id) ? [boxOf(byId.get(mem.id)!, m)] : [];
      const inner = frameBox(mem.id);
      return inner ? [inner] : [];
    });
    if (!parts.length) return null;
    const b = {
      x0: Math.min(...parts.map((q) => q.x0)) - FRAME_PAD,
      y0: Math.min(...parts.map((q) => q.y0)) - FRAME_PAD - FRAME_HEAD,
      x1: Math.max(...parts.map((q) => q.x1)) + FRAME_PAD,
      y1: Math.max(...parts.map((q) => q.y1)) + FRAME_PAD,
    };
    boxes.set(id, b);
    return b;
  };
  const frames: Frame[] = [];
  const open = (id: string, depth: number) => {
    const g = groups.get(id);
    if (!g || collapsed.has(id)) return;
    const b = frameBox(id);
    if (b) frames.push({ id, text: g.text, x: b.x0, y: b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0, depth });
    for (const mem of g.members) if (mem.kind === 'group') open(mem.id, depth + 1);
  };
  for (const g of d.groups ?? []) if (!parent.has(g.id)) open(g.id, 0);

  return { nodes, edges, frames, repOf, internal, edgeOf };
}
