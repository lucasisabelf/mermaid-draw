import { dissolve, insertGroup, parentIndex, prune, validateGroups } from './groups.ts';
import { cleanOwner, freeSlot, ID_RE, nextId, oneLine, OWNER_MAX, type Diagram, type DiagramEdge, type DiagramGroup, type DiagramNode } from './model.ts';

/**
 * Operações granulares sobre o diagrama, usadas pelo servidor e pelo navegador.
 * Cada uma altera o `Diagram` recebido e devolve o evento que descreve a mudança;
 * o mesmo evento, aplicado com `applyEvent`, reproduz a mudança em outra cópia.
 */

/** `owner` vazio ou `null` remove o responsável. */
export type NodePatch = Partial<Pick<DiagramNode, 'text' | 'x' | 'y' | 'active'>> & { owner?: string | null };
export type EdgePatch = Partial<Pick<DiagramEdge, 'text' | 'from' | 'to' | 'animated'>>;
export type NewNode = NodePatch & { id?: string };
export type NewEdge = { id?: string; from: string; to: string; text?: string; animated?: boolean };

export type DiagramEvent =
  | { type: 'node.added' | 'node.updated'; node: DiagramNode }
  /** `groups`: a hierarquia depois da remoção (retângulo some dos grupos; grupo que esvaziou some também). */
  | { type: 'node.removed'; id: string; edges: string[]; groups?: DiagramGroup[] }
  /** Qualquer mudança na hierarquia (criar, renomear, desfazer): traz a lista inteira, que é pequena. */
  | { type: 'groups.changed'; groups: DiagramGroup[] }
  | { type: 'edge.added' | 'edge.updated'; edge: DiagramEdge }
  | { type: 'edge.removed'; id: string }
  | { type: 'diagram.replaced'; diagram: Diagram };

export class OpError extends Error {
  constructor(
    public status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

const NODE_FIELDS = ['text', 'x', 'y', 'active', 'owner'];
const EDGE_FIELDS = ['text', 'from', 'to', 'animated'];

function checkAnimated(v: unknown) {
  if (v !== undefined && typeof v !== 'boolean') throw new OpError(400, '"animated" deve ser true ou false.');
}

function checkFields(input: object, allowed: string[]) {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new OpError(400, 'O corpo deve ser um objeto JSON.');
  const unknown = Object.keys(input).filter((k) => !allowed.includes(k));
  if (unknown.length) throw new OpError(400, `Campo(s) desconhecido(s): ${unknown.join(', ')}. Aceitos: ${allowed.join(', ')}.`);
}

function checkNodePatch(p: NodePatch) {
  if (p.text !== undefined && (typeof p.text !== 'string' || !p.text.trim())) throw new OpError(400, '"text" deve ser um texto não vazio.');
  for (const k of ['x', 'y'] as const) {
    if (p[k] !== undefined && !Number.isFinite(p[k])) throw new OpError(400, `"${k}" deve ser um número.`);
  }
  if (p.active !== undefined && typeof p.active !== 'boolean') throw new OpError(400, '"active" deve ser true ou false.');
  if (p.owner !== undefined && p.owner !== null) {
    if (typeof p.owner !== 'string') throw new OpError(400, '"owner" deve ser um texto (ou null para remover).');
    if (cleanOwner(p.owner).length > OWNER_MAX) throw new OpError(400, `"owner" deve ter no máximo ${OWNER_MAX} caracteres.`);
  }
}

function checkNewId(id: string | undefined, taken: { id: string }[]) {
  if (id === undefined) return;
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new OpError(400, `Id inválido: "${id}".`);
  if (taken.some((x) => x.id === id)) throw new OpError(409, `Já existe um elemento com o id "${id}".`);
}

export function getNode(d: Diagram, id: string): DiagramNode {
  const n = d.nodes.find((n) => n.id === id);
  if (!n) throw new OpError(404, `Retângulo "${id}" não encontrado.`);
  return n;
}

export function getEdge(d: Diagram, id: string): DiagramEdge {
  const e = d.edges.find((e) => e.id === id);
  if (!e) throw new OpError(404, `Seta "${id}" não encontrada.`);
  return e;
}

/** Encontra um retângulo pelo id ou, se não houver, pelo texto (sem diferenciar maiúsculas). */
export function resolveNode(d: Diagram, ref: string): DiagramNode {
  const byId = d.nodes.find((n) => n.id === ref);
  if (byId) return byId;
  const wanted = ref.trim().toLowerCase();
  const byText = d.nodes.filter((n) => n.text.trim().toLowerCase() === wanted);
  if (byText.length > 1) throw new OpError(409, `Mais de um retângulo com o texto "${ref}"; use o id.`);
  if (!byText[0]) throw new OpError(404, `Retângulo "${ref}" não encontrado.`);
  return byText[0];
}

function checkEdgeEnds(d: Diagram, from: string, to: string, ignoreId?: string) {
  for (const [k, id] of [['from', from], ['to', to]]) {
    if (typeof id !== 'string' || !d.nodes.some((n) => n.id === id)) throw new OpError(400, `"${k}": retângulo "${id}" não existe.`);
  }
  if (d.edges.some((e) => e.id !== ignoreId && e.from === from && e.to === to)) {
    throw new OpError(409, `Já existe uma seta de "${from}" para "${to}".`);
  }
}

// ---- retângulos ------------------------------------------------------------

export function addNode(d: Diagram, input: NewNode): DiagramEvent {
  const { id, ...patch } = input;
  checkFields(patch, NODE_FIELDS);
  checkNodePatch(patch);
  checkNewId(id, [...d.nodes, ...(d.groups ?? [])]);
  const slot = patch.x === undefined || patch.y === undefined ? freeSlot(d.nodes) : undefined;
  const node: DiagramNode = {
    id: id ?? nextId('n', d.nodes.map((n) => n.id)),
    text: patch.text?.trim() ?? 'Novo',
    x: patch.x ?? slot!.x,
    y: patch.y ?? slot!.y,
  };
  if (patch.active) node.active = true;
  const owner = patch.owner ? cleanOwner(patch.owner) : '';
  if (owner) node.owner = owner;
  d.nodes.push(node);
  return { type: 'node.added', node };
}

export function updateNode(d: Diagram, id: string, patch: NodePatch): DiagramEvent {
  checkFields(patch, NODE_FIELDS);
  checkNodePatch(patch);
  const n = getNode(d, id);
  if (patch.text !== undefined) n.text = patch.text.trim();
  if (patch.x !== undefined) n.x = patch.x;
  if (patch.y !== undefined) n.y = patch.y;
  if (patch.active !== undefined) {
    if (patch.active) n.active = true;
    else delete n.active;
  }
  if (patch.owner !== undefined) {
    const owner = patch.owner ? cleanOwner(patch.owner) : '';
    if (owner) n.owner = owner;
    else delete n.owner;
  }
  return { type: 'node.updated', node: n };
}

export function removeNode(d: Diagram, id: string): DiagramEvent {
  getNode(d, id);
  const edges = d.edges.filter((e) => e.from === id || e.to === id).map((e) => e.id);
  d.nodes = d.nodes.filter((n) => n.id !== id);
  d.edges = d.edges.filter((e) => !edges.includes(e.id));
  const groups = prune(d);
  if (groups) d.groups = groups.length ? groups : undefined;
  return { type: 'node.removed', id, edges, ...(groups ? { groups } : {}) };
}

// ---- setas -----------------------------------------------------------------

export function addEdge(d: Diagram, input: NewEdge): DiagramEvent {
  const { id, ...rest } = input;
  checkFields(rest, EDGE_FIELDS);
  checkNewId(id, d.edges);
  if (rest.text !== undefined && typeof rest.text !== 'string') throw new OpError(400, '"text" deve ser um texto.');
  checkAnimated(rest.animated);
  checkEdgeEnds(d, rest.from, rest.to);
  const edge: DiagramEdge = {
    id: id ?? nextId('e', d.edges.map((e) => e.id)),
    from: rest.from,
    to: rest.to,
    text: rest.text?.trim() ?? '',
  };
  if (rest.animated) edge.animated = true;
  d.edges.push(edge);
  return { type: 'edge.added', edge };
}

export function updateEdge(d: Diagram, id: string, patch: EdgePatch): DiagramEvent {
  checkFields(patch, EDGE_FIELDS);
  const e = getEdge(d, id);
  if (patch.text !== undefined && typeof patch.text !== 'string') throw new OpError(400, '"text" deve ser um texto.');
  checkAnimated(patch.animated);
  const from = patch.from ?? e.from;
  const to = patch.to ?? e.to;
  if (from !== e.from || to !== e.to) checkEdgeEnds(d, from, to, e.id);
  e.from = from;
  e.to = to;
  if (patch.text !== undefined) e.text = patch.text.trim();
  if (patch.animated !== undefined) {
    if (patch.animated) e.animated = true;
    else delete e.animated;
  }
  return { type: 'edge.updated', edge: e };
}

export function removeEdge(d: Diagram, id: string): DiagramEvent {
  getEdge(d, id);
  d.edges = d.edges.filter((e) => e.id !== id);
  return { type: 'edge.removed', id };
}

// ---- grupos ----------------------------------------------------------------

export type NewGroup = { id?: string; text: string; members: string[] };

const allIds = (d: Diagram) => [...d.nodes, ...(d.groups ?? [])];

const groupsEvent = (d: Diagram, groups: DiagramGroup[]): DiagramEvent => {
  d.groups = groups.length ? groups : undefined;
  return { type: 'groups.changed', groups };
};

export function getGroup(d: Diagram, id: string): DiagramGroup {
  const g = d.groups?.find((g) => g.id === id);
  if (!g) throw new OpError(404, `Grupo "${id}" não encontrado.`);
  return g;
}

/**
 * Agrupa retângulos e/ou grupos. Os membros precisam ter o mesmo pai (ou nenhum): o grupo novo ocupa o lugar deles.
 * `members` aceita ids de retângulos e de grupos.
 */
export function addGroup(d: Diagram, input: NewGroup): DiagramEvent {
  checkFields(input, ['id', 'text', 'members']);
  if (typeof input.text !== 'string' || !oneLine(input.text)) throw new OpError(400, '"text" deve ser o nome do grupo.');
  if (!Array.isArray(input.members) || !input.members.length) throw new OpError(400, '"members" deve listar ao menos um retângulo ou grupo.');
  checkNewId(input.id, allIds(d));
  const ids = [...new Set(input.members)];
  const members = ids.map((id) => {
    if (d.nodes.some((n) => n.id === id)) return { kind: 'node' as const, id };
    if (d.groups?.some((g) => g.id === id)) return { kind: 'group' as const, id };
    throw new OpError(400, `"members": "${id}" não existe.`);
  });
  const parents = parentIndex(d);
  const owners = new Set(ids.map((id) => parents.get(id) ?? ''));
  if (owners.size > 1) throw new OpError(409, 'Os itens escolhidos estão em grupos diferentes: agrupe só itens do mesmo nível.');
  const group: DiagramGroup = { id: input.id ?? nextId('g', allIds(d).map((x) => x.id)), text: oneLine(input.text), members };
  const next = insertGroup(d.groups ?? [], group, [...owners][0] || undefined);
  const errors = validateGroups({ nodes: d.nodes, groups: next });
  if (errors.length) throw new OpError(400, errors.join('; '));
  return groupsEvent(d, next);
}

/** Põe um retângulo no grupo `groupId` (ao lado dos irmãos). Usado quando um filho nasce dentro de um grupo. */
export function addToGroup(d: Diagram, nodeId: string, groupId: string): DiagramEvent {
  getNode(d, nodeId);
  getGroup(d, groupId);
  if (parentIndex(d).has(nodeId)) throw new OpError(409, `"${nodeId}" já está em um grupo.`);
  const next = d.groups!.map((g) => (g.id === groupId ? { ...g, members: [...g.members, { kind: 'node' as const, id: nodeId }] } : { ...g }));
  const errors = validateGroups({ nodes: d.nodes, groups: next });
  if (errors.length) throw new OpError(400, errors.join('; '));
  return groupsEvent(d, next);
}

export function updateGroup(d: Diagram, id: string, patch: { text?: string }): DiagramEvent {
  checkFields(patch, ['text']);
  getGroup(d, id);
  if (patch.text === undefined || typeof patch.text !== 'string' || !oneLine(patch.text)) throw new OpError(400, '"text" deve ser um nome não vazio.');
  return groupsEvent(d, d.groups!.map((g) => (g.id === id ? { ...g, text: oneLine(patch.text!) } : { ...g })));
}

/** Desagrupa: os membros sobem para o pai do grupo (ou ficam soltos); nada é apagado. */
export function removeGroup(d: Diagram, id: string): DiagramEvent {
  getGroup(d, id);
  return groupsEvent(d, dissolve(d.groups!, id));
}

// ---- diagrama inteiro ------------------------------------------------------

/** Monta um diagrama validando cada retângulo e seta com as mesmas regras das operações. */
export function buildDiagram(input: unknown): Diagram {
  const src = input as Partial<Diagram> | null;
  if (!src || !Array.isArray(src.nodes) || !Array.isArray(src.edges)) {
    throw new OpError(400, 'Esperado um objeto { "nodes": [...], "edges": [...] }.');
  }
  const d: Diagram = { nodes: [], edges: [] };
  for (const n of src.nodes) addNode(d, n);
  for (const e of src.edges) addEdge(d, e);
  if (src.groups !== undefined) {
    if (!Array.isArray(src.groups)) throw new OpError(400, '"groups" deve ser uma lista.');
    const groups = src.groups.map((g) => {
      if (!g || typeof g !== 'object' || typeof g.id !== 'string' || !ID_RE.test(g.id) || typeof g.text !== 'string' || !Array.isArray(g.members)) {
        throw new OpError(400, 'Cada grupo precisa de { id, text, members }.');
      }
      const members = g.members.map((m) => {
        if (!m || (m.kind !== 'node' && m.kind !== 'group') || typeof m.id !== 'string') throw new OpError(400, `Membro inválido no grupo "${g.id}".`);
        return { kind: m.kind, id: m.id };
      });
      return { id: g.id, text: oneLine(g.text), members };
    });
    const errors = validateGroups({ nodes: d.nodes, groups });
    if (errors.length) throw new OpError(400, `Hierarquia inválida: ${errors.join('; ')}.`);
    if (groups.length) d.groups = groups;
  }
  return d;
}

const clone = <T>(v: T): T => structuredClone(v);

/** Aplica um evento (vindo de outra cópia do diagrama) a `d`. */
export function applyEvent(d: Diagram, ev: DiagramEvent): Diagram {
  switch (ev.type) {
    case 'node.added':
    case 'node.updated': {
      const i = d.nodes.findIndex((n) => n.id === ev.node.id);
      if (i >= 0) d.nodes[i] = clone(ev.node);
      else d.nodes.push(clone(ev.node));
      return d;
    }
    case 'node.removed':
      d.nodes = d.nodes.filter((n) => n.id !== ev.id);
      d.edges = d.edges.filter((e) => !ev.edges.includes(e.id) && e.from !== ev.id && e.to !== ev.id);
      if (ev.groups) d.groups = ev.groups.length ? clone(ev.groups) : undefined;
      return d;
    case 'groups.changed':
      d.groups = ev.groups.length ? clone(ev.groups) : undefined;
      return d;
    case 'edge.added':
    case 'edge.updated': {
      const i = d.edges.findIndex((e) => e.id === ev.edge.id);
      if (i >= 0) d.edges[i] = clone(ev.edge);
      else d.edges.push(clone(ev.edge));
      return d;
    }
    case 'edge.removed':
      d.edges = d.edges.filter((e) => e.id !== ev.id);
      return d;
    case 'diagram.replaced':
      return clone(ev.diagram);
  }
}
