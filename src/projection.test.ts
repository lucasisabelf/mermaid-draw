import { describe, expect, it } from 'vitest';
import { fractal } from './groups.test';
import { collapsedGroups, project, type Measure } from './projection';

const measure: Measure = (i) => ({ w: 120, h: i.owner ? 58 : 44 });
const ids = (p: ReturnType<typeof project>) => p.nodes.map((n) => n.id).sort();

describe('projeção', () => {
  it('sem colapsos devolve o grafo original, com molduras para os grupos abertos', () => {
    const d = fractal();
    const p = project(d, new Set(), measure);
    expect(ids(p)).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6']);
    expect(p.edges).toHaveLength(d.edges.length);
    expect(p.edges.every((e) => e.single)).toBe(true);
    expect(p.frames.map((f) => f.id).sort()).toEqual(['A', 'A1', 'A2', 'B', 'B1', 'B2', 'S']);
  });

  it('um grupo colapsado vira um retângulo e as setas internas somem', () => {
    const d = fractal();
    const p = project(d, new Set(['A1']), measure);
    expect(ids(p)).toContain('A1');
    expect(ids(p)).not.toContain('a1');
    expect(p.internal).toEqual(new Set(['a1_a2', 'a2_a3']));
    // a3 → a4 passa a ser A1 → a4 (sem perder a original)
    const e = p.edges.find((x) => x.ids.includes('a3_a4'))!;
    expect([e.from, e.to, e.single]).toEqual(['A1', 'a4', true]);
    expect(p.nodes.find((n) => n.id === 'A1')).toMatchObject({ kind: 'group', text: 'Grupo A1', hidden: 3 });
  });

  it('A2.2 → B1.2 vira A2 → B1 e depois A → B', () => {
    const d = fractal();
    let p = project(d, new Set(['A1', 'A2', 'B1', 'B2']), measure);
    expect(ids(p)).toEqual(['A1', 'A2', 'B1', 'B2']);
    let e = p.edges.find((x) => x.ids.includes('a5_b2'))!;
    expect([e.from, e.to]).toEqual(['A2', 'B1']);
    p = project(d, new Set(['A1', 'A2', 'B1', 'B2', 'A', 'B']), measure);
    expect(ids(p)).toEqual(['A', 'B']);
    e = p.edges.find((x) => x.ids.includes('a5_b2'))!;
    expect([e.from, e.to, e.ids]).toEqual(['A', 'B', ['a5_b2']]);
    // as demais setas ficaram internas a A ou a B
    expect(p.internal.size).toBe(d.edges.length - 1);
  });

  it('três níveis: Sistema colapsa tudo em um retângulo, sem lógica por nível', () => {
    const d = fractal();
    const p = project(d, new Set(['A1', 'A2', 'B1', 'B2', 'A', 'B', 'S']), measure);
    expect(ids(p)).toEqual(['S']);
    expect(p.edges).toEqual([]);
    expect(p.nodes[0].hidden).toBe(12);
  });

  it('o colapso mais externo vence, mesmo que o interno também esteja na lista', () => {
    const d = fractal();
    expect(ids(project(d, new Set(['A', 'A1']), measure))).toEqual(['A', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6']);
  });

  it('agrega setas de mesma origem e destino, com direção, ids e quantidade', () => {
    const d = fractal();
    d.edges.push({ id: 'x1', from: 'a1', to: 'b1', text: '' }, { id: 'x2', from: 'a2', to: 'b2', text: '' }, { id: 'volta', from: 'b3', to: 'a3', text: '' });
    const p = project(d, new Set(['A', 'B']), measure);
    const ab = p.edges.find((e) => e.from === 'A' && e.to === 'B')!;
    const ba = p.edges.find((e) => e.from === 'B' && e.to === 'A')!;
    expect(ab.ids).toEqual(['a5_b2', 'x1', 'x2']);
    expect([ab.count, ab.single, ab.text]).toEqual([3, false, '']);
    expect(ba.ids).toEqual(['volta']);
    expect(p.edgeOf.get('x2')).toBe(ab.id);
  });

  it('preserva laços de retângulos visíveis e esconde os de retângulos escondidos', () => {
    const d = fractal();
    d.edges.push({ id: 'laco_a1', from: 'a1', to: 'a1', text: '' }, { id: 'laco_b1', from: 'b1', to: 'b1', text: '' });
    const p = project(d, new Set(['A1']), measure);
    expect(p.internal.has('laco_a1')).toBe(true);
    const loop = p.edges.find((e) => e.ids.includes('laco_b1'))!;
    expect([loop.from, loop.to]).toEqual(['b1', 'b1']);
  });

  it('a projeção não altera o diagrama', () => {
    const d = fractal();
    const antes = structuredClone(d);
    project(d, new Set(['A', 'B', 'S']), measure);
    expect(d).toEqual(antes);
  });

  it('posição do grupo colapsado: o centro da caixa dos retângulos originais', () => {
    const d = fractal();
    const g = project(d, new Set(['A1']), measure).nodes.find((n) => n.id === 'A1')!;
    expect([g.x, g.y]).toEqual([260, 100]);
  });
});

describe('quando colapsar (zoom)', () => {
  it('quanto mais longe, mais grupos colapsam, nível a nível', () => {
    const d = fractal();
    const at = (k: number, prev?: Set<string>) => [...collapsedGroups(d, k, measure, prev)].sort();
    expect(at(1)).toEqual([]);
    expect(at(0.45)).toEqual(['A1', 'A2', 'B1', 'B2']);
    expect(at(0.2)).toEqual(['A', 'A1', 'A2', 'B', 'B1', 'B2']);
    expect(at(0.09)).toEqual(['A', 'A1', 'A2', 'B', 'B1', 'B2', 'S']);
  });

  it('histerese: perto do limiar, o estado anterior se mantém', () => {
    const d = fractal();
    const k = 250 / 440; // entre COLLAPSE_BELOW (220) e EXPAND_ABOVE (280)
    expect(collapsedGroups(d, k, measure, new Set()).has('A1')).toBe(false);
    expect(collapsedGroups(d, k, measure, new Set(['A1'])).has('A1')).toBe(true);
  });
});

describe('molduras aninhadas', () => {
  it('cada moldura envolve as dos filhos com folga, sem repetir o canto (os nomes não se sobrepõem)', () => {
    const p = project(fractal(), new Set(), measure);
    const f = (id: string) => p.frames.find((x) => x.id === id)!;
    for (const [pai, filho] of [['S', 'A'], ['A', 'A1'], ['B', 'B2']]) {
      expect(f(pai).x).toBeLessThan(f(filho).x);
      expect(f(pai).y).toBeLessThan(f(filho).y);
      expect(f(pai).x + f(pai).w).toBeGreaterThan(f(filho).x + f(filho).w);
    }
  });
});
