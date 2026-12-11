import { describe, expect, it } from 'vitest';
import { descendantNodeIds, groupHeight, prune, validateGroups } from './groups';
import { parseMermaid, toMermaid, type Diagram } from './model';
import * as ops from './ops';
import { OpError } from './ops';

/** O exemplo da proposta: A{A1{a1,a2,a3}, A2{a4,a5,a6}} e B{B1{b1,b2,b3}, B2{b4,b5,b6}}, em três níveis. */
export function fractal(): Diagram {
  const d: Diagram = { nodes: [], edges: [] };
  const row = (names: string[], x0: number, y: number) => names.forEach((id, i) => ops.addNode(d, { id, text: id.toUpperCase(), x: x0 + i * 160, y }));
  row(['a1', 'a2', 'a3'], 100, 100);
  row(['a4', 'a5', 'a6'], 700, 100);
  row(['b1', 'b2', 'b3'], 1400, 100);
  row(['b4', 'b5', 'b6'], 2000, 100);
  for (const [f, t] of [['a1', 'a2'], ['a2', 'a3'], ['a4', 'a5'], ['a5', 'a6'], ['a3', 'a4'], ['b1', 'b2'], ['b2', 'b3'], ['b4', 'b5'], ['b5', 'b6'], ['b3', 'b4'], ['a5', 'b2']]) {
    ops.addEdge(d, { id: `${f}_${t}`, from: f, to: t });
  }
  ops.addGroup(d, { id: 'A1', text: 'Grupo A1', members: ['a1', 'a2', 'a3'] });
  ops.addGroup(d, { id: 'A2', text: 'Grupo A2', members: ['a4', 'a5', 'a6'] });
  ops.addGroup(d, { id: 'B1', text: 'Grupo B1', members: ['b1', 'b2', 'b3'] });
  ops.addGroup(d, { id: 'B2', text: 'Grupo B2', members: ['b4', 'b5', 'b6'] });
  ops.addGroup(d, { id: 'A', text: 'Módulo A', members: ['A1', 'A2'] });
  ops.addGroup(d, { id: 'B', text: 'Módulo B', members: ['B1', 'B2'] });
  ops.addGroup(d, { id: 'S', text: 'Sistema', members: ['A', 'B'] });
  return d;
}

const status = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof OpError) return e.status;
    throw e;
  }
  return 'ok';
};

describe('hierarquia', () => {
  it('monta três níveis e calcula descendentes e altura', () => {
    const d = fractal();
    expect(validateGroups(d)).toEqual([]);
    expect(descendantNodeIds(d, 'A').sort()).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6']);
    expect([groupHeight(d, 'A1'), groupHeight(d, 'A'), groupHeight(d, 'S')]).toEqual([0, 1, 2]);
  });

  it('agrupar itens de pais diferentes é recusado; do mesmo pai, o grupo novo ocupa o lugar deles', () => {
    const d = fractal();
    expect(status(() => ops.addGroup(d, { text: 'Misto', members: ['a1', 'b1'] }))).toBe(409);
    ops.addGroup(d, { id: 'X', text: 'Par', members: ['a1', 'a2'] });
    expect(d.groups!.find((g) => g.id === 'A1')!.members).toEqual([{ kind: 'group', id: 'X' }, { kind: 'node', id: 'a3' }]);
  });

  it('valida referências, ids repetidos, vazio e nome', () => {
    const d = fractal();
    expect(status(() => ops.addGroup(d, { text: 'X', members: ['nao-existe'] }))).toBe(400);
    expect(status(() => ops.addGroup(d, { text: 'X', members: [] }))).toBe(400);
    expect(status(() => ops.addGroup(d, { text: '  ', members: ['a1'] }))).toBe(400);
    expect(status(() => ops.addGroup(d, { id: 'a1', text: 'X', members: ['a2'] }))).toBe(409);
    expect(status(() => ops.addNode(d, { id: 'A1', text: 'colide com o grupo' }))).toBe(409);
  });

  it('detecta ciclo e pai duplo em hierarquias montadas à mão', () => {
    const nodes = [{ id: 'a', text: 'a', x: 0, y: 0 }, { id: 'b', text: 'b', x: 0, y: 0 }];
    const ciclo = validateGroups({ nodes, groups: [{ id: 'G', text: 'G', members: [{ kind: 'group', id: 'H' }] }, { id: 'H', text: 'H', members: [{ kind: 'group', id: 'G' }] }] });
    expect(ciclo.join(' ')).toMatch(/ciclo/);
    const pais = validateGroups({ nodes, groups: [{ id: 'G', text: 'G', members: [{ kind: 'node', id: 'a' }] }, { id: 'H', text: 'H', members: [{ kind: 'node', id: 'a' }] }] });
    expect(pais.join(' ')).toMatch(/um pai/);
    expect(validateGroups({ nodes, groups: [{ id: 'G', text: 'G', members: [{ kind: 'group', id: 'G' }] }] }).join(' ')).toMatch(/si mesmo/);
    expect(() => ops.buildDiagram({ nodes, edges: [], groups: [{ id: 'G', text: 'G', members: [] }] })).toThrow(OpError);
  });

  it('desagrupar sobe os membros para o pai e não apaga nada', () => {
    const d = fractal();
    ops.removeGroup(d, 'A1');
    expect(d.groups!.find((g) => g.id === 'A')!.members.map((m) => m.id)).toEqual(['a1', 'a2', 'a3', 'A2']);
    expect(d.nodes).toHaveLength(12);
    ops.removeGroup(d, 'S');
    expect(d.groups!.some((g) => g.id === 'S')).toBe(false);
    expect(validateGroups(d)).toEqual([]);
  });

  it('remover retângulos esvazia e remove grupos em cascata', () => {
    const d = fractal();
    for (const id of ['a1', 'a2', 'a3']) ops.removeNode(d, id);
    expect(d.groups!.some((g) => g.id === 'A1')).toBe(false);
    expect(d.groups!.find((g) => g.id === 'A')!.members.map((m) => m.id)).toEqual(['A2']);
    for (const id of ['a4', 'a5', 'a6']) ops.removeNode(d, id);
    expect(d.groups!.some((g) => g.id === 'A')).toBe(false);
    expect(validateGroups(d)).toEqual([]);
    expect(prune(d)).toEqual(d.groups);
  });

  it('applyEvent reproduz as mudanças em outra cópia', () => {
    const a = fractal();
    const b = structuredClone(a);
    for (const ev of [ops.removeNode(a, 'a1'), ops.updateGroup(a, 'A', { text: 'Novo nome' }), ops.removeGroup(a, 'B1')]) ops.applyEvent(b, ev);
    expect(b).toEqual(a);
  });

  it('diagrama antigo, sem grupos, segue igual', () => {
    const d: Diagram = { nodes: [], edges: [] };
    ops.addNode(d, { text: 'x', x: 1, y: 2 });
    expect(d.groups).toBeUndefined();
    expect(toMermaid(d)).not.toContain('@group');
    expect(parseMermaid(toMermaid(d)).diagram.groups).toBeUndefined();
  });
});

describe('Mermaid ↔ JSON', () => {
  it('ida e volta preserva a hierarquia, os textos e as posições', () => {
    const d = fractal();
    const code = toMermaid(d);
    expect(code).toContain('%% @group S A,B Sistema');
    const { diagram, errors } = parseMermaid(code);
    expect(errors).toEqual([]);
    expect(diagram.groups).toEqual(d.groups);
    expect(diagram.nodes.map((n) => [n.id, n.x, n.y])).toEqual(d.nodes.map((n) => [n.id, n.x, n.y]));
    expect(toMermaid(diagram)).toBe(code);
  });

  it('o parser reporta hierarquia inválida', () => {
    const { errors } = parseMermaid('flowchart LR\n    a("A")\n%% @group G a,zzz Grupo');
    expect(errors.join(' ')).toMatch(/não existe/);
  });
});
