import type { Diagram } from './model';
import * as ops from './ops';
import { OpError, type DiagramEvent, type EdgePatch, type NodePatch } from './ops';

export type Selection = { kind: 'node' | 'edge' | 'group'; id: string } | null;
export type Mode = 'select' | 'arrow';
/** De onde veio a mudança: `local` (canvas), `code` (painel de código) ou `remote` (servidor, ex.: um curl). */
export type Source = 'local' | 'code' | 'remote';
/**
 * `view`: só seleção/modo mudou. Os demais trazem o evento exato, para atualizar só o que mudou.
 * Em atualizações locais, `patch` diz quais campos mudaram (é o que vai no PATCH ao servidor).
 */
export type Change = { source: 'view' } | { source: Source; event: DiagramEvent; patch?: NodePatch | EdgePatch };

/** Id gerado no navegador: aleatório, para não colidir com o de outra aba criando ao mesmo tempo. */
function localId(prefix: string, taken: { id: string }[]) {
  let id: string;
  do id = prefix + Math.random().toString(36).slice(2, 6);
  while (taken.some((x) => x.id === id));
  return id;
}

export class Store {
  selection: Selection = null;
  /** Seleção múltipla (Shift+clique): ids de retângulos e/ou grupos, para agrupar. Vazia = só vale `selection`. */
  picked: string[] = [];
  mode: Mode = 'select';
  private listeners: ((change: Change) => void)[] = [];

  constructor(public diagram: Diagram) {}

  subscribe(fn: (change: Change) => void) {
    this.listeners.push(fn);
  }

  emit(change: Change) {
    for (const fn of this.listeners) fn(change);
  }

  node(id: string) {
    return this.diagram.nodes.find((n) => n.id === id);
  }

  edge(id: string) {
    return this.diagram.edges.find((e) => e.id === id);
  }

  group(id: string) {
    return this.diagram.groups?.find((g) => g.id === id);
  }

  select(selection: Selection) {
    this.selection = selection;
    this.picked = [];
    this.emit({ source: 'view' });
  }

  /** Shift+clique: junta o item aos escolhidos (ou o tira). O primeiro clique leva junto o que já estava selecionado. */
  togglePick(id: string) {
    const sel = this.selection;
    if (!this.picked.length && sel && sel.kind !== 'edge' && sel.id !== id) this.picked = [sel.id];
    this.picked = this.picked.includes(id) ? this.picked.filter((x) => x !== id) : [...this.picked, id];
    if (!this.picked.length) this.selection = null;
    else this.selection = { kind: this.group(this.picked.at(-1)!) ? 'group' : 'node', id: this.picked.at(-1)! };
    this.emit({ source: 'view' });
  }

  /** Define os escolhidos de uma vez (como vários Shift+cliques). */
  pick(ids: string[]) {
    this.picked = ids.filter((i) => this.node(i) || this.group(i));
    this.selection = this.picked.length ? { kind: 'node', id: this.picked.at(-1)! } : null;
    this.emit({ source: 'view' });
  }

  /** Quem entra num grupo novo: os escolhidos com Shift ou, sem eles, o selecionado. */
  get groupable(): string[] {
    if (this.picked.length) return this.picked;
    const sel = this.selection;
    return sel && sel.kind !== 'edge' ? [sel.id] : [];
  }

  setMode(mode: Mode) {
    this.mode = mode;
    this.emit({ source: 'view' });
  }

  /** Aplica uma operação local e avisa; operações inválidas (ex.: seta duplicada) são ignoradas. */
  private run(op: (d: Diagram) => DiagramEvent, source: Source = 'local', patch?: NodePatch | EdgePatch): DiagramEvent | undefined {
    let ev: DiagramEvent;
    try {
      ev = op(this.diagram);
    } catch (err) {
      if (err instanceof OpError) return;
      throw err;
    }
    if (ev.type === 'diagram.replaced') this.diagram = ev.diagram;
    this.keepSelection();
    this.emit({ source, event: ev, patch });
    return ev;
  }

  /** Tira a seleção se o elemento selecionado deixou de existir. */
  private keepSelection() {
    const sel = this.selection;
    const exists = (kind: string, id: string) => (kind === 'node' ? this.node(id) : kind === 'group' ? this.group(id) : this.edge(id));
    if (sel && !exists(sel.kind, sel.id)) this.selection = null;
    this.picked = this.picked.filter((id) => this.node(id) || this.group(id));
  }

  replace(diagram: Diagram, source: Source) {
    this.run(() => ({ type: 'diagram.replaced', diagram }), source);
  }

  /** Evento vindo do servidor. */
  applyRemote(ev: DiagramEvent) {
    this.diagram = ops.applyEvent(this.diagram, ev);
    this.keepSelection();
    this.emit({ source: 'remote', event: ev });
  }

  addNode(x: number, y: number, text = 'Novo') {
    const ev = this.run((d) => ops.addNode(d, { id: localId('n', d.nodes), text, x, y }));
    if (ev?.type !== 'node.added') throw new Error('falha ao criar retângulo');
    this.select({ kind: 'node', id: ev.node.id });
    return ev.node;
  }

  updateNode(id: string, patch: NodePatch) {
    this.run((d) => ops.updateNode(d, id, patch), 'local', patch);
  }

  toggleActive(id: string) {
    const n = this.node(id);
    if (n) this.updateNode(id, { active: !n.active });
  }

  addEdge(from: string, to: string, text = '') {
    const ev = this.run((d) => ops.addEdge(d, { id: localId('e', d.edges), from, to, text }));
    if (ev?.type !== 'edge.added') return;
    this.select({ kind: 'edge', id: ev.edge.id });
    return ev.edge;
  }

  toggleAnimated(id: string) {
    const e = this.edge(id);
    if (e) this.updateEdge(id, { animated: !e.animated });
  }

  updateEdge(id: string, patch: EdgePatch) {
    this.run((d) => ops.updateEdge(d, id, patch), 'local', patch);
  }

  /** Agrupa os itens escolhidos num grupo novo e o seleciona. Devolve o grupo, ou `undefined` se a operação foi recusada. */
  groupSelected(text = 'Grupo') {
    const members = this.groupable;
    if (members.length < 2) return;
    let id = '';
    const ev = this.run((d) => ops.addGroup(d, { id: (id = localId('g', [...d.nodes, ...(d.groups ?? [])])), text, members }));
    if (ev?.type !== 'groups.changed') return;
    this.select({ kind: 'group', id });
    return this.group(id);
  }

  /** Desfaz o grupo: os membros sobem para o pai dele. Nada é apagado. */
  ungroup(id: string) {
    this.run((d) => ops.removeGroup(d, id));
  }

  renameGroup(id: string, text: string) {
    this.run((d) => ops.updateGroup(d, id, { text }));
  }

  /** O retângulo passa a ser membro do grupo (o filho de quem está num grupo nasce no mesmo grupo). */
  joinGroup(nodeId: string, groupId: string) {
    this.run((d) => ops.addToGroup(d, nodeId, groupId));
  }

  /** Remove um retângulo (e as setas dele) sem mexer na seleção de quem chamou. */
  removeNode(id: string) {
    if (this.node(id)) this.run((d) => ops.removeNode(d, id));
  }

  removeSelected() {
    const sel = this.selection;
    if (!sel) return;
    if (sel.kind === 'group') return this.ungroup(sel.id);
    this.run((d) => (sel.kind === 'node' ? ops.removeNode(d, sel.id) : ops.removeEdge(d, sel.id)));
  }
}
