import type { Canvas, LifeView } from './canvas';
import { DIAGRAM } from './diagrams';
import { adopt, associate, birth, candidates, converge, createState, DEFAULTS, groupWeights, kill, planConverge, population, promote, tick, whyNotSpawn, type EvoState } from './evolution';
import type { Store } from './store';

/**
 * Painel do grafo evolutivo (REG): relógio lógico, reprodução manual, mortalidade em cascata e convergência.
 * O motor (evolution.ts) só decide; aqui os retângulos são criados e removidos pelo Store, como se fossem feitos à mão.
 * O estado fica no navegador (localStorage) e não vai para o servidor: é uma PoC, o diagrama continua Mermaid puro.
 */

const KEY = `mermaid-draw:evo:${DIAGRAM}`;
const TICK_MS = 1000;

export class EvolutionUI {
  state: EvoState = createState();
  private roots = new Set<string>();
  private busy = false;
  private timer: number | undefined;
  private root: HTMLElement;

  constructor(
    private store: Store,
    private canvas: Canvas,
    host: HTMLElement,
  ) {
    this.load();
    this.root = document.createElement('div');
    this.root.className = 'evo-bar';
    this.root.hidden = true;
    this.root.innerHTML = `
      <div class="evo-row">
        <button type="button" id="evo-play" title="Roda o relógio lógico (1 ciclo por segundo)">▶</button>
        <button type="button" id="evo-step" title="Avança um ciclo">⏭ Passo</button>
        <button type="button" id="evo-reset" title="Remove tudo que a evolução criou e zera o relógio">⟲ Reiniciar</button>
        <span id="evo-clock" class="evo-clock"></span>
      </div>
      <div class="evo-row">
        <label>TTL <input id="evo-ttl" type="number" min="1" max="999" value="${DEFAULTS.ttl}" /></label>
        <button type="button" id="evo-temp" title="O selecionado gera um filho temporário">+ temporário</button>
        <button type="button" id="evo-perm" title="O selecionado gera um filho permanente">+ permanente</button>
        <button type="button" id="evo-promote" title="Torna o selecionado permanente">tornar permanente</button>
      </div>
      <div class="evo-row">
        <button type="button" id="evo-suggest" title="Escolhe o par de nós de origens independentes mais próximo">sugerir convergência</button>
        <button type="button" id="evo-assoc" title="Associa os 2 escolhidos (Shift+clique): reforça a relevância se as origens são independentes">associar</button>
        <button type="button" id="evo-merge" title="Consolida os 2 escolhidos num nó permanente">consolidar</button>
      </div>
      <div id="evo-msg" class="evo-msg"></div>
      <ol id="evo-log" class="evo-log"></ol>`;
    host.appendChild(this.root);
    const $ = <T extends HTMLElement>(s: string) => this.root.querySelector<T>(s)!;
    $('#evo-play').addEventListener('click', () => this.toggle());
    $('#evo-step').addEventListener('click', () => this.step());
    $('#evo-reset').addEventListener('click', () => this.reset());
    $('#evo-temp').addEventListener('click', () => this.spawn('temporary'));
    $('#evo-perm').addEventListener('click', () => this.spawn('permanent'));
    $('#evo-promote').addEventListener('click', () => this.promoteSelected());
    $('#evo-suggest').addEventListener('click', () => this.suggest());
    $('#evo-assoc').addEventListener('click', () => this.associatePicked());
    $('#evo-merge').addEventListener('click', () => this.mergePicked());
    store.subscribe(() => this.onStore());
    this.onStore();
  }

  show(on: boolean) {
    this.root.hidden = !on;
    if (!on) this.pause();
    if (on) this.onStore();
  }

  // ---- estado ---------------------------------------------------------------

  private load() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null');
      if (raw?.state) {
        this.state = raw.state;
        this.roots = new Set(raw.roots);
      }
    } catch {}
  }

  private save() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ state: this.state, roots: [...this.roots] }));
    } catch {}
  }

  private label = (id: string) => this.store.node(id)?.text ?? this.state.dead[id]?.label ?? id;

  /** Nós criados fora do motor entram como raízes permanentes; os apagados à mão saem (com a cascata). */
  private onStore() {
    if (this.busy) return;
    const ids = this.store.diagram.nodes.map((n) => n.id);
    const fresh = ids.filter((i) => !this.state.life[i]);
    if (fresh.length) {
      this.state = adopt(this.state, fresh);
      for (const i of fresh) this.roots.add(i);
    }
    const gone = Object.keys(this.state.life).filter((i) => !ids.includes(i));
    if (gone.length) this.removeFromEngine(gone);
    this.render();
  }

  private removeFromEngine(ids: string[]) {
    const r = kill(this.state, ids, this.label);
    this.state = r.state;
    this.removeNodes(r.removed.filter((i) => !ids.includes(i)));
    for (const i of r.removed) this.roots.delete(i);
  }

  private removeNodes(ids: string[]) {
    this.busy = true;
    try {
      for (const id of ids) this.store.removeNode(id);
    } finally {
      this.busy = false;
    }
  }

  // ---- ações ----------------------------------------------------------------

  private say(msg: string) {
    this.root.querySelector('#evo-msg')!.textContent = msg;
  }

  private selectedNode() {
    const sel = this.store.selection;
    return sel?.kind === 'node' ? this.store.node(sel.id) : undefined;
  }

  private ttl() {
    const v = Number(this.root.querySelector<HTMLInputElement>('#evo-ttl')!.value);
    return Number.isFinite(v) && v >= 1 ? Math.floor(v) : DEFAULTS.ttl;
  }

  /** Lugar livre para um filho: logo abaixo do pai, alternando para os lados. */
  private slot(px: number, py: number) {
    const taken = this.store.diagram.nodes;
    for (let k = 0; k < 40; k++) {
      const x = px + (k === 0 ? 0 : (k % 2 ? -1 : 1) * Math.ceil(k / 2) * 190);
      if (!taken.some((n) => Math.abs(n.x - x) < 180 && Math.abs(n.y - (py + 120)) < 70)) return { x, y: py + 120 };
    }
    return { x: px, y: py + 120 };
  }

  spawn(kind: 'temporary' | 'permanent') {
    const parent = this.selectedNode();
    if (!parent) return this.say('Selecione o retângulo que vai gerar o filho.');
    const why = whyNotSpawn(this.state, parent.id);
    if (why) return this.say(why);
    const kids = Object.values(this.state.life).filter((l) => l.parentId === parent.id).length;
    const { x, y } = this.slot(parent.x, parent.y);
    this.busy = true;
    try {
      const node = this.store.addNode(x, y, `${parent.text}.${kids + 1}`);
      const edge = this.store.addEdge(parent.id, node.id);
      const r = birth(this.state, node.id, { kind, parent: parent.id, ttl: this.ttl(), edgeId: edge?.id, label: node.text });
      this.state = r.state;
      // Quem nasce dentro de um grupo fractal fica no grupo: é o que faz o peso dele crescer com os filhos.
      const home = (this.store.diagram.groups ?? []).find((g) => g.members.some((m) => m.kind === 'node' && m.id === parent.id));
      if (home) this.store.joinGroup(node.id, home.id);
      this.store.select({ kind: 'node', id: parent.id });
    } finally {
      this.busy = false;
    }
    this.say('');
    this.render();
  }

  promoteSelected() {
    const n = this.selectedNode();
    if (!n) return this.say('Selecione um retângulo.');
    this.state = promote(this.state, n.id, n.text);
    this.render();
  }

  step() {
    const r = tick(this.state, this.label);
    this.state = r.state;
    this.removeNodes(r.removed);
    this.say('');
    this.render();
  }

  toggle() {
    if (this.timer) this.pause();
    else {
      this.timer = window.setInterval(() => this.step(), TICK_MS);
      this.render();
    }
  }

  private pause() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.render();
  }

  reset() {
    this.pause();
    const made = Object.keys(this.state.life).filter((i) => !this.roots.has(i));
    this.removeNodes(made);
    this.state = adopt(createState(), [...this.roots].filter((i) => this.store.node(i)));
    this.say('');
    this.render();
  }

  private pos() {
    return Object.fromEntries(this.store.diagram.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
  }

  suggest() {
    const c = candidates(this.state, this.pos());
    if (!c.length) return this.say('Nenhum par de origens independentes está perto. Aproxime os nós no canvas.');
    const [a, b, d] = c[0];
    this.store.pick([a, b]);
    this.say(`Candidatos: ${this.label(a)} e ${this.label(b)} (a ${d}px). Associar ou consolidar?`);
  }

  private pair(): [string, string] | null {
    const ids = this.store.picked.filter((i) => this.store.node(i));
    if (ids.length !== 2) {
      this.say('Escolha exatamente dois retângulos (Shift+clique).');
      return null;
    }
    return [ids[0], ids[1]];
  }

  associatePicked() {
    const p = this.pair();
    if (!p) return;
    const r = associate(this.state, p[0], p[1], this.label);
    if (r.error) return this.say(r.error);
    this.state = r.state;
    this.busy = true;
    try {
      this.store.addEdge(p[0], p[1], '≈');
    } finally {
      this.busy = false;
    }
    this.say('Associados: os dois ganharam relevância pela origem nova do outro.');
    this.render();
  }

  mergePicked() {
    const p = this.pair();
    if (!p) return;
    const plan = planConverge(this.state, p[0], p[1]);
    if (!plan.ok) return this.say(plan.reason ?? 'Não é possível consolidar.');
    const a = this.store.node(p[0])!;
    const b = this.store.node(p[1])!;
    this.busy = true;
    let removed: string[] = [];
    try {
      const n = this.store.addNode((a.x + b.x) / 2, Math.max(a.y, b.y) + 130, `${a.text} ⊕ ${b.text}`);
      const edgeIds: Record<string, string> = {};
      for (const root of plan.provenance) {
        const e = this.store.addEdge(root, n.id, 'origem');
        if (e) edgeIds[root] = e.id;
      }
      const r = converge(this.state, plan, n.id, edgeIds, this.label);
      this.state = r.state;
      removed = r.removed;
      for (const id of removed) this.store.removeNode(id);
      this.store.select({ kind: 'node', id: n.id });
    } finally {
      this.busy = false;
    }
    this.say(`Consolidado a partir de ${plan.origins.length} origens independentes. A proveniência fica ligada às raízes.`);
    this.render();
  }

  // ---- desenho --------------------------------------------------------------

  private render() {
    this.save();
    const life = new Map<string, LifeView>();
    for (const [id, l] of Object.entries(this.state.life)) {
      if (!this.store.node(id)) continue;
      const remaining = l.expiresAt === null ? null : Math.max(0, l.expiresAt - this.state.clock);
      life.set(id, { kind: l.kind, consolidated: l.consolidated, remaining, frac: l.ttl ? Math.max(0, (remaining ?? 0) / l.ttl) : 1, relevance: l.relevance });
    }
    // Só desenha a vida quando houve evolução: um diagrama estático segue idêntico.
    const evolved = this.state.clock > 0 || this.state.log.length > 0;
    const weights = new Map<string, { weight: number; alive: number }>();
    if (evolved) for (const [id, w] of Object.entries(groupWeights(this.state, this.store.diagram.groups ?? []))) weights.set(id, w);
    this.canvas.setLife(evolved ? life : new Map(), weights);
    const pop = population(this.state);
    const $ = (s: string) => this.root.querySelector<HTMLElement>(s)!;
    $('#evo-clock').textContent = `t=${this.state.clock} · ${pop.permanent} perm · ${pop.consolidated} cons · ${pop.temporary} temp`;
    $('#evo-play').textContent = this.timer ? '⏸' : '▶';
    $('#evo-log').replaceChildren(
      ...this.state.log.slice(-5).map((e) => Object.assign(document.createElement('li'), { textContent: `t${e.t}: ${e.text}` })),
    );
  }
}
