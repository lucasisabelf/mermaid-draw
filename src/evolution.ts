/**
 * Grafo evolutivo recursivo (REG): ciclo de vida, reprodução, mortalidade em cascata e convergência de linhagens.
 *
 * É um motor puro e determinístico, sobre um relógio lógico: não toca no diagrama, só decide. Quem o usa (evolution-ui.ts)
 * cria e remove os retângulos. O estado vive ao lado do diagrama, então os diagramas estáticos não mudam.
 *
 *  - Nó temporário tem TTL e some ao expirar; com ele somem, recursivamente, os descendentes temporários.
 *  - Descendente permanente é fronteira da cascata: sobrevive à morte do ancestral e leva a própria descendência.
 *  - Origem = a raiz de onde o nó descende. Convergência só conta como evidência nova se as origens são DISJUNTAS:
 *    dez descendentes da mesma raiz valem uma origem, não dez. Evidência repetida não conta duas vezes.
 *  - Consolidar funde dois nós independentes num nó permanente com proveniência resumida (liga às raízes).
 */

export type Kind = 'temporary' | 'permanent';
export type EdgeKind = 'lineage' | 'association' | 'provenance';

export interface Life {
  kind: Kind;
  /** Nascido de uma convergência: mostra-se à parte dos permanentes comuns. */
  consolidated: boolean;
  bornAt: number;
  ttl: number | null;
  expiresAt: number | null;
  parentId: string | null;
  /** Raízes de onde descende (ids históricos: continuam valendo depois que a raiz morre). */
  originIds: string[];
  relevance: number;
}

export type EvoEvent = { t: number; text: string };

export interface EvoState {
  clock: number;
  life: Record<string, Life>;
  /** Tipo das setas geridas pelo motor; seta ausente daqui é uma associação comum. */
  edges: Record<string, EdgeKind>;
  /** Pares já contados como evidência ("a|b", ordenado): evidência duplicada não reforça de novo. */
  evidence: string[];
  /** Quem já morreu (proveniência sobrevive ao nó). */
  dead: Record<string, { label: string; diedAt: number }>;
  births: { at: number; n: number };
  log: EvoEvent[];
}

export interface EvoConfig {
  ttl: number;
  /** S = w1 × origens independentes + w2 × evidências válidas */
  w1: number;
  w2: number;
  maxPopulation: number;
  maxDepth: number;
  maxBirthsPerTick: number;
  /** Relevância a partir da qual um temporário se torna permanente sozinho. */
  promoteAt: number;
  /** Distância (px no canvas) abaixo da qual dois nós são candidatos à convergência. */
  nearDistance: number;
}

export const DEFAULTS: EvoConfig = { ttl: 30, w1: 2, w2: 1, maxPopulation: 40, maxDepth: 6, maxBirthsPerTick: 3, promoteAt: 6, nearDistance: 260 };

export function createState(): EvoState {
  return { clock: 0, life: {}, edges: {}, evidence: [], dead: {}, births: { at: 0, n: 0 }, log: [] };
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const note = (s: EvoState, text: string) => s.log.push({ t: s.clock, text });
export const strength = (origins: number, evidences: number, c: EvoConfig = DEFAULTS) => c.w1 * origins + c.w2 * evidences;

function clone(s: EvoState): EvoState {
  return structuredClone(s);
}

/** Nós que já existiam no diagrama entram como raízes permanentes. */
export function adopt(state: EvoState, ids: string[]): EvoState {
  const s = clone(state);
  for (const id of ids) {
    if (s.life[id]) continue;
    s.life[id] = { kind: 'permanent', consolidated: false, bornAt: s.clock, ttl: null, expiresAt: null, parentId: null, originIds: [id], relevance: 1 };
  }
  return s;
}

export function depth(state: EvoState, id: string): number {
  let d = 0;
  for (let cur = state.life[id]?.parentId; cur; cur = state.life[cur]?.parentId) d++;
  return d;
}

export function population(state: EvoState) {
  const all = Object.values(state.life);
  return {
    permanent: all.filter((l) => l.kind === 'permanent' && !l.consolidated).length,
    consolidated: all.filter((l) => l.consolidated).length,
    temporary: all.filter((l) => l.kind === 'temporary').length,
  };
}

/** Motivo pelo qual `parent` não pode gerar agora, ou null se pode. */
export function whyNotSpawn(state: EvoState, parent: string, cfg: EvoConfig = DEFAULTS): string | null {
  if (!state.life[parent]) return 'O nó não está vivo.';
  if (Object.keys(state.life).length >= cfg.maxPopulation) return `População no limite (${cfg.maxPopulation}).`;
  if (depth(state, parent) >= cfg.maxDepth) return `Profundidade no limite (${cfg.maxDepth}).`;
  if (state.births.at === state.clock && state.births.n >= cfg.maxBirthsPerTick) return `Limite de ${cfg.maxBirthsPerTick} nascimentos por ciclo.`;
  return null;
}

/** Registra um nascimento. A seta de linhagem (parent → id) é de `edgeId`. Recusa devolve o motivo. */
export function birth(
  state: EvoState,
  id: string,
  opts: { kind: Kind; parent: string | null; ttl?: number | null; edgeId?: string; label?: string },
  cfg: EvoConfig = DEFAULTS,
): { state: EvoState; error?: string } {
  if (opts.parent) {
    const why = whyNotSpawn(state, opts.parent, cfg);
    if (why) return { state, error: why };
  }
  const s = clone(state);
  const parent = opts.parent ? s.life[opts.parent] : undefined;
  const ttl = opts.kind === 'permanent' ? null : (opts.ttl ?? cfg.ttl);
  s.life[id] = {
    kind: opts.kind,
    consolidated: false,
    bornAt: s.clock,
    ttl,
    expiresAt: ttl === null ? null : s.clock + ttl,
    parentId: opts.parent,
    originIds: parent ? [...parent.originIds] : [id],
    relevance: 1,
  };
  if (opts.edgeId) s.edges[opts.edgeId] = 'lineage';
  if (opts.parent) {
    if (s.births.at !== s.clock) s.births = { at: s.clock, n: 0 };
    s.births.n++;
  }
  note(s, `${opts.label ?? id} nasceu (${opts.kind === 'permanent' ? 'permanente' : `TTL ${ttl}`})`);
  return { state: s };
}

/** Descendentes (em qualquer profundidade) pela linhagem. */
function descendants(state: EvoState, id: string): string[] {
  const out: string[] = [];
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const [cid, l] of Object.entries(state.life)) if (l.parentId === cur) (out.push(cid), stack.push(cid));
  }
  return out;
}

/**
 * Mata `ids` e, em cascata, os descendentes temporários. Descendente permanente é fronteira: fica, e perde só o pai.
 * Devolve os ids removidos (o chamador apaga os retângulos).
 */
export function kill(state: EvoState, ids: string[], label: (id: string) => string = (i) => i): { state: EvoState; removed: string[] } {
  const s = clone(state);
  const removed = new Set<string>();
  const walk = (id: string) => {
    if (removed.has(id) || !s.life[id]) return;
    removed.add(id);
    for (const [cid, l] of Object.entries(s.life)) {
      if (l.parentId !== id) continue;
      if (l.kind === 'temporary') walk(cid);
    }
  };
  for (const id of ids) walk(id);
  for (const [cid, l] of Object.entries(s.life)) {
    if (l.parentId && removed.has(l.parentId) && !removed.has(cid)) {
      l.parentId = null; // permanente sobrevivente: vira raiz da própria descendência
      note(s, `${label(cid)} sobreviveu à morte do ancestral`);
    }
  }
  for (const id of removed) {
    s.dead[id] = { label: label(id), diedAt: s.clock };
    delete s.life[id];
  }
  return { state: s, removed: [...removed] };
}

/** Avança o relógio lógico um passo: expira os temporários vencidos (e a cascata) e promove quem atingiu a relevância. */
export function tick(state: EvoState, label: (id: string) => string = (i) => i, cfg: EvoConfig = DEFAULTS): { state: EvoState; removed: string[] } {
  let s = clone(state);
  s.clock++;
  for (const [id, l] of Object.entries(s.life)) {
    if (l.kind === 'temporary' && l.relevance >= cfg.promoteAt) {
      l.kind = 'permanent';
      l.ttl = l.expiresAt = null;
      note(s, `${label(id)} atingiu relevância ${l.relevance} e virou permanente`);
    }
  }
  const expired = Object.entries(s.life)
    .filter(([, l]) => l.kind === 'temporary' && l.expiresAt !== null && l.expiresAt <= s.clock)
    .map(([id]) => id)
    .sort();
  const all: string[] = [];
  for (const id of expired) {
    if (!s.life[id]) continue; // já morreu na cascata de outro
    const gone = descendants(s, id).filter((d) => s.life[d]?.kind === 'temporary');
    const r = kill(s, [id], label);
    s = r.state;
    all.push(...r.removed);
    note(s, gone.length ? `${label(id)} expirou e levou ${gone.length} descendente(s) temporário(s)` : `${label(id)} expirou`);
  }
  return { state: s, removed: all };
}

export function promote(state: EvoState, id: string, label = id): EvoState {
  const l = state.life[id];
  if (!l || l.kind === 'permanent') return state;
  const s = clone(state);
  const m = s.life[id];
  m.kind = 'permanent';
  m.ttl = m.expiresAt = null;
  note(s, `${label} tornou-se permanente`);
  return s;
}

/** Duas origens são independentes quando nenhuma raiz é comum. */
export function independent(state: EvoState, a: string, b: string): boolean {
  const la = state.life[a];
  const lb = state.life[b];
  if (!la || !lb || a === b) return false;
  return !la.originIds.some((o) => lb.originIds.includes(o));
}

/** Pares vivos e independentes que estão perto no canvas, do mais próximo para o mais distante. */
export function candidates(state: EvoState, pos: Record<string, { x: number; y: number }>, cfg: EvoConfig = DEFAULTS): [string, string, number][] {
  const ids = Object.keys(state.life).filter((i) => pos[i]).sort();
  const out: [string, string, number][] = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const [a, b] = [ids[i], ids[j]];
      const d = Math.hypot(pos[a].x - pos[b].x, pos[a].y - pos[b].y);
      if (d <= cfg.nearDistance && independent(state, a, b) && !state.evidence.includes(pairKey(a, b))) out.push([a, b, Math.round(d)]);
    }
  }
  return out.sort((x, y) => x[2] - y[2] || (x[0] + x[1]).localeCompare(y[0] + y[1]));
}

/** Associa dois nós independentes: ambos ganham relevância pela origem nova do outro, uma vez só por par. */
export function associate(state: EvoState, a: string, b: string, label: (id: string) => string = (i) => i, cfg: EvoConfig = DEFAULTS): { state: EvoState; error?: string } {
  if (!state.life[a] || !state.life[b]) return { state, error: 'Os dois nós precisam estar vivos.' };
  if (!independent(state, a, b)) return { state, error: 'Mesma origem: não conta como evidência independente.' };
  if (state.evidence.includes(pairKey(a, b))) return { state, error: 'Esta evidência já foi contada.' };
  const s = clone(state);
  s.evidence.push(pairKey(a, b));
  for (const [x, y] of [[a, b], [b, a]]) {
    const lx = s.life[x];
    const novas = s.life[y].originIds.filter((o) => !lx.originIds.includes(o)).length;
    lx.relevance += cfg.w1 * novas;
  }
  note(s, `${label(a)} e ${label(b)} se associaram (origens independentes)`);
  return { state: s };
}

export interface ConvergePlan {
  ok: boolean;
  reason?: string;
  /** Raízes (ainda vivas) a que o consolidado se liga como proveniência. */
  provenance: string[];
  /** Os nós que convergiram e são temporários: o consolidado os substitui. */
  replaced: string[];
  origins: string[];
  relevance: number;
}

/** Planeja a consolidação de a e b; não altera o estado. */
export function planConverge(state: EvoState, a: string, b: string, cfg: EvoConfig = DEFAULTS): ConvergePlan {
  const none = { provenance: [], replaced: [], origins: [], relevance: 0 };
  if (!state.life[a] || !state.life[b]) return { ok: false, reason: 'Os dois nós precisam estar vivos.', ...none };
  if (!independent(state, a, b)) return { ok: false, reason: 'Mesma origem: só a quantidade de conexões não prova relevância.', ...none };
  const origins = [...new Set([...state.life[a].originIds, ...state.life[b].originIds])].sort();
  return {
    ok: true,
    provenance: origins.filter((o) => state.life[o]),
    replaced: [a, b].filter((i) => state.life[i].kind === 'temporary'),
    origins,
    relevance: strength(origins.length, 1, cfg),
  };
}

/**
 * Aplica a consolidação: `id` é o nó novo (já criado pelo chamador). Os temporários que convergiram saem (e sua cascata),
 * o consolidado é permanente, guarda as origens e fica ligado às raízes por setas de proveniência (`edgeIds`).
 */
export function converge(
  state: EvoState,
  plan: ConvergePlan,
  id: string,
  edgeIds: Record<string, string>,
  label: (id: string) => string = (i) => i,
): { state: EvoState; removed: string[] } {
  // O consolidado entra antes da morte dos dois, para que a cascata não o alcance.
  let s = clone(state);
  s.life[id] = { kind: 'permanent', consolidated: true, bornAt: s.clock, ttl: null, expiresAt: null, parentId: null, originIds: plan.origins, relevance: plan.relevance };
  for (const eid of Object.values(edgeIds)) s.edges[eid] = 'provenance';
  note(s, `${label(id)} consolidou ${plan.origins.length} origens independentes`);
  const r = kill(s, plan.replaced, label);
  return { state: r.state, removed: r.removed };
}

export interface GroupWeight {
  /** S = w1 × origens independentes + w2 × filhos vivos (em qualquer profundidade). */
  weight: number;
  alive: number;
  origins: number;
}

/**
 * Peso de cada grupo fractal: cresce com a quantidade de filhos vivos e, mais ainda, com a diversidade de origens
 * entre eles (a mesma fórmula da força de existência, aplicada à população inteira do grupo). É só leitura: o zoom
 * (colapsar ou abrir) não muda o ciclo de vida dos nós de dentro, e o peso é recalculado a cada ciclo.
 */
export function groupWeights(
  state: EvoState,
  groups: { id: string; members: { kind: 'node' | 'group'; id: string }[] }[],
  cfg: EvoConfig = DEFAULTS,
): Record<string, GroupWeight> {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const out: Record<string, GroupWeight> = {};
  for (const g of groups) {
    const nodes: string[] = [];
    const seen = new Set<string>();
    const stack = [g.id];
    while (stack.length) {
      const cur = byId.get(stack.pop()!);
      if (!cur || seen.has(cur.id)) continue;
      seen.add(cur.id);
      for (const m of cur.members) (m.kind === 'node' ? nodes.push(m.id) : stack.push(m.id));
    }
    const alive = nodes.filter((id) => state.life[id]);
    const origins = new Set(alive.flatMap((id) => state.life[id].originIds));
    out[g.id] = { weight: strength(origins.size, alive.length, cfg), alive: alive.length, origins: origins.size };
  }
  return out;
}
