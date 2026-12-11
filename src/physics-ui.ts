import { nodeSize, type Canvas } from './canvas';
import { MIN_GAP, separate, type Pt, type Rect } from './physics';
import type { Change, Store } from './store';

/**
 * Liga a física (physics.ts) ao diagrama: os retângulos são sólidos e mantêm uma distância mínima entre si.
 *  - Ao arrastar, o retângulo arrastado é fixo e empurra os vizinhos.
 *  - Ao criar um retângulo novo, os que já estavam lá ficam parados e o novo vai para o lugar livre mais próximo.
 * Só reage a mudanças locais (arrastar, criar): abrir um diagrama ou receber uma edição remota não reorganiza nada.
 */

const KEY = 'mermaid-draw:physics';
const SETTLE_FRAMES = 10;

export class PhysicsUI {
  enabled = true;
  private settling = false;

  constructor(
    private store: Store,
    private canvas: Canvas,
    private button: HTMLButtonElement,
  ) {
    try {
      this.enabled = localStorage.getItem(KEY) !== 'off';
    } catch {}
    button.addEventListener('click', () => this.set(!this.enabled));
    store.subscribe((c) => this.onChange(c));
    this.paint();
    canvas.setPhysics(this.enabled);
  }

  set(on: boolean) {
    this.enabled = on;
    try {
      localStorage.setItem(KEY, on ? 'on' : 'off');
    } catch {}
    this.paint();
    this.canvas.setPhysics(on);
  }

  private paint() {
    this.button.setAttribute('aria-pressed', String(this.enabled));
    this.button.title = this.enabled
      ? `Física ligada: retângulos sólidos (folga de ${MIN_GAP}px) e setas que contornam. Clique para desligar`
      : 'Física desligada. Clique para ligar';
  }

  private rects(): Rect[] {
    return this.store.diagram.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y, ...nodeSize(n) }));
  }

  private onChange(c: Change) {
    if (!this.enabled || this.settling || c.source !== 'local' || !('event' in c)) return;
    const ev = c.event;
    if (ev.type === 'node.added') {
      const others = this.store.diagram.nodes.filter((n) => n.id !== ev.node.id).map((n) => n.id);
      this.settle(separate(this.rects(), others), true);
    } else if (ev.type === 'node.updated' && c.patch && ('x' in c.patch || 'y' in c.patch) && !this.canvas.draggingGroup) {
      this.settle(separate(this.rects(), [ev.node.id]), false);
    }
  }

  /** Aplica os deslocamentos; os de um nascimento deslizam em alguns quadros, os de um arrasto são imediatos. */
  private settle(moves: Map<string, Pt>, animate: boolean) {
    if (!moves.size) return;
    const from = new Map([...moves.keys()].map((id) => [id, { x: this.store.node(id)!.x, y: this.store.node(id)!.y }]));
    const put = (t: number) => {
      this.settling = true;
      try {
        for (const [id, to] of moves) {
          const f = from.get(id)!;
          if (this.store.node(id)) this.store.updateNode(id, { x: Math.round(f.x + (to.x - f.x) * t), y: Math.round(f.y + (to.y - f.y) * t) });
        }
      } finally {
        this.settling = false;
      }
    };
    if (!animate) return put(1);
    let frame = 0;
    const step = () => {
      frame++;
      const t = frame / SETTLE_FRAMES;
      put(1 - (1 - t) ** 3); // desacelera ao chegar
      if (frame < SETTLE_FRAMES) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
}
