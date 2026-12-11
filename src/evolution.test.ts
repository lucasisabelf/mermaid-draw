import { describe, expect, it } from 'vitest';
import { groupWeights, adopt, associate, birth, candidates, converge, createState, depth, independent, kill, planConverge, population, promote, tick, whyNotSpawn, DEFAULTS, type EvoState } from './evolution';

const born = (s: EvoState, id: string, parent: string | null, kind: 'temporary' | 'permanent' = 'temporary', ttl?: number) => {
  const r = birth(s, id, { kind, parent, ttl });
  if (r.error) throw new Error(r.error);
  return r.state;
};
const run = (s: EvoState, n: number) => {
  let removed: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = tick(s);
    s = r.state;
    removed = [...removed, ...r.removed];
  }
  return { s, removed };
};

describe('ciclo de vida', () => {
  it('um temporário vivo gera outro temporário', () => {
    let s = adopt(createState(), ['A']);
    s = born(s, 'A1', 'A', 'temporary', 30);
    s = born(s, 'A11', 'A1', 'temporary', 10);
    expect(depth(s, 'A11')).toBe(2);
    expect(s.life.A11.originIds).toEqual(['A']);
  });

  it('o TTL passa com o relógio e o nó expira', () => {
    let s = adopt(createState(), ['A']);
    s = born(s, 'B', 'A', 'temporary', 3);
    const r = run(s, 3);
    expect(r.removed).toEqual(['B']);
    expect(r.s.dead.B.diedAt).toBe(3);
    expect(Object.keys(r.s.life)).toEqual(['A']);
  });

  it('a morte do ancestral leva os descendentes temporários, mesmo com TTL sobrando', () => {
    let s = adopt(createState(), ['A']);
    s = born(s, 'B', 'A', 'temporary', 2);
    s = born(s, 'D', 'B', 'temporary', 100);
    s = born(s, 'E', 'B', 'temporary', 100);
    const r = run(s, 2);
    expect(r.removed.sort()).toEqual(['B', 'D', 'E']);
  });

  it('um descendente permanente é fronteira: sobrevive e leva a própria descendência', () => {
    let s = adopt(createState(), ['A']);
    s = born(s, 'B', 'A', 'temporary', 2);
    s = born(s, 'P', 'B', 'permanent');
    s = born(s, 'Q', 'P', 'temporary', 100);
    const r = run(s, 2);
    expect(r.removed).toEqual(['B']);
    expect(r.s.life.P.parentId).toBeNull();
    expect(r.s.life.Q.parentId).toBe('P');
    expect(r.s.log.some((e) => e.text.includes('sobreviveu'))).toBe(true);
  });

  it('respeita os limites de população, profundidade e nascimentos por ciclo', () => {
    let s = adopt(createState(), ['A']);
    for (let i = 0; i < DEFAULTS.maxBirthsPerTick; i++) s = born(s, `c${i}`, 'A');
    expect(whyNotSpawn(s, 'A')).toMatch(/nascimentos/);
    s = tick(s).state;
    expect(whyNotSpawn(s, 'A')).toBeNull();
    let d = adopt(createState(), ['R']);
    let parent = 'R';
    for (let i = 0; i < DEFAULTS.maxDepth; i++) {
      d = born(d, `n${i}`, parent);
      parent = `n${i}`;
      d = tick(d).state;
    }
    expect(whyNotSpawn(d, parent)).toMatch(/Profundidade/);
    expect(whyNotSpawn(createState(), 'x')).toMatch(/não está vivo/);
  });

  it('promover torna permanente e tira o TTL', () => {
    let s = adopt(createState(), ['A']);
    s = born(s, 'B', 'A', 'temporary', 2);
    s = promote(s, 'B');
    expect(run(s, 5).s.life.B.kind).toBe('permanent');
  });

  it('é determinístico: a mesma sequência dá o mesmo estado', () => {
    const play = () => {
      let s = adopt(createState(), ['A', 'B']);
      s = born(s, 'A1', 'A', 'temporary', 4);
      s = born(s, 'B1', 'B', 'temporary', 6);
      s = run(s, 5).s;
      return JSON.stringify(s);
    };
    expect(play()).toBe(play());
  });
});

describe('convergência de linhagens', () => {
  const dois = () => {
    let s = adopt(createState(), ['A', 'B']);
    s = born(s, 'A1', 'A', 'temporary', 20);
    s = born(s, 'B1', 'B', 'temporary', 20);
    s = tick(s).state;
    s = born(s, 'A2', 'A1', 'temporary', 20);
    s = born(s, 'B2', 'B1', 'temporary', 20);
    return s;
  };

  it('origens são independentes só se disjuntas', () => {
    const s = dois();
    expect(independent(s, 'A2', 'B2')).toBe(true);
    expect(independent(s, 'A1', 'A2')).toBe(false); // mesma raiz
  });

  it('repetições da mesma origem não contam como evidência independente', () => {
    const s = dois();
    expect(associate(s, 'A1', 'A2').error).toMatch(/Mesma origem/);
    expect(planConverge(s, 'A1', 'A2').ok).toBe(false);
  });

  it('associação reforça uma vez por par; repetir não conta de novo', () => {
    let s = dois();
    const r = associate(s, 'A2', 'B2');
    expect(r.error).toBeUndefined();
    s = r.state;
    expect(s.life.A2.relevance).toBe(1 + DEFAULTS.w1);
    expect(associate(s, 'B2', 'A2').error).toMatch(/já foi contada/);
  });

  it('relevância suficiente promove o temporário', () => {
    let s = adopt(createState(), ['A', 'B', 'C']);
    s = born(s, 'A1', 'A');
    s = born(s, 'B1', 'B');
    s = born(s, 'C1', 'C');
    s = tick(s).state;
    s = associate(s, 'A1', 'B1').state; // A1: 1+2
    s = associate(s, 'A1', 'C1').state; // A1: 1+2+2 = 5
    s = born(s, 'D', 'A1'); // outro descendente da mesma raiz não conta como origem nova
    expect(s.life.A1.relevance).toBe(5);
    s = { ...s, life: { ...s.life, A1: { ...s.life.A1, relevance: 6 } } };
    const t = tick(s).state;
    expect(t.life.A1.kind).toBe('permanent');
  });

  it('consolida: o nó permanece depois da morte das linhagens e liga às raízes', () => {
    let s = dois();
    const plan = planConverge(s, 'A2', 'B2');
    expect(plan).toMatchObject({ ok: true, origins: ['A', 'B'], provenance: ['A', 'B'], replaced: ['A2', 'B2'] });
    const r = converge(s, plan, 'C', { A: 'eA', B: 'eB' });
    s = r.state;
    expect(r.removed.sort()).toEqual(['A2', 'B2']);
    expect(s.life.C).toMatchObject({ kind: 'permanent', consolidated: true, originIds: ['A', 'B'] });
    expect(s.edges).toMatchObject({ eA: 'provenance', eB: 'provenance' });
    s = born(s, 'D', 'C', 'permanent');
    // as linhagens temporárias (A1, B1) expiram; A, B, C e D ficam
    const end = run(s, 25).s;
    expect(Object.keys(end.life).sort()).toEqual(['A', 'B', 'C', 'D']);
    expect(population(end)).toEqual({ permanent: 3, consolidated: 1, temporary: 0 });
  });

  it('candidatos: independentes e próximos, do mais perto ao mais longe', () => {
    const s = dois();
    const pos = { A2: { x: 0, y: 0 }, B2: { x: 100, y: 0 }, A1: { x: 50, y: 10 }, B1: { x: 900, y: 0 } };
    const c = candidates(s, pos);
    expect(c.map(([a, b]) => `${a}-${b}`)).toEqual(['A1-B2', 'A2-B2']);
    expect(c.every(([a, b]) => independent(s, a, b))).toBe(true);
  });

  it('a morte de um nó some com ele e guarda o histórico para a proveniência', () => {
    let s = dois();
    const r = kill(s, ['A1']);
    s = r.state;
    expect(r.removed.sort()).toEqual(['A1', 'A2']);
    expect(s.dead.A1).toBeDefined();
    expect(s.life.B2.originIds).toEqual(['B']);
  });
});

describe('peso dos grupos fractais', () => {
  const grp = (id: string, members: string[], kind: 'node' | 'group' = 'node') => ({ id, members: members.map((m) => ({ kind, id: m })) });

  it('cresce com a quantidade de filhos vivos', () => {
    let s = adopt(createState(), ['A']);
    s = born(s, 'a1', 'A');
    const w1 = groupWeights(s, [grp('g', ['A', 'a1'])]).g.weight;
    s = born(s, 'a2', 'A');
    const w2 = groupWeights(s, [grp('g', ['A', 'a1', 'a2'])]).g.weight;
    expect(w2).toBeGreaterThan(w1);
    expect(groupWeights(s, [grp('g', ['A', 'a1', 'a2'])]).g).toMatchObject({ alive: 3, origins: 1 });
  });

  it('diversidade de origens pesa mais que quantidade da mesma raiz', () => {
    let s = adopt(createState(), ['A', 'B']);
    for (const id of ['a1', 'a2', 'a3']) s = tick(born(s, id, 'A')).state;
    const mesma = groupWeights(s, [grp('g', ['a1', 'a2', 'a3'])]).g.weight;
    s = born(s, 'b1', 'B');
    const diversa = groupWeights(s, [grp('g', ['a1', 'a2', 'b1'])]).g.weight;
    expect(diversa).toBeGreaterThan(mesma);
  });

  it('inclui grupos aninhados e some o que morre, sem o zoom interferir', () => {
    let s = adopt(createState(), ['A']);
    s = born(s, 'x', 'A', 'temporary', 2);
    const groups = [grp('in', ['x']), { id: 'out', members: [{ kind: 'group' as const, id: 'in' }, { kind: 'node' as const, id: 'A' }] }];
    expect(groupWeights(s, groups).out.alive).toBe(2);
    const after = run(s, 2).s;
    expect(groupWeights(after, groups).out.alive).toBe(1);
    expect(groupWeights(after, groups).in.alive).toBe(0);
  });
});
