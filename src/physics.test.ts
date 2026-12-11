import { describe, expect, it } from 'vitest';
import { midpoint, MIN_GAP, routeEdge, ropePath, separate, type Rect } from './physics';

const r = (id: string, x: number, y: number, w = 120, h = 44): Rect => ({ id, x, y, w, h });
const apply = (rs: Rect[], m: Map<string, { x: number; y: number }>) => rs.map((q) => ({ ...q, ...(m.get(q.id) ?? {}) }));
const gapOf = (a: Rect, b: Rect) => Math.max(Math.abs(a.x - b.x) - (a.w + b.w) / 2, Math.abs(a.y - b.y) - (a.h + b.h) / 2);

describe('separate: retângulos sólidos', () => {
  it('quem não se toca não se mexe', () => {
    expect(separate([r('a', 0, 0), r('b', 400, 0)]).size).toBe(0);
  });

  it('dois sobrepostos ficam com a folga mínima', () => {
    const rs = [r('a', 0, 0), r('b', 10, 5)];
    const out = apply(rs, separate(rs));
    expect(gapOf(out[0], out[1])).toBeGreaterThanOrEqual(MIN_GAP - 1);
  });

  it('o fixo não sai do lugar e o outro leva o deslocamento todo', () => {
    const rs = [r('a', 0, 0), r('b', 30, 0)];
    const m = separate(rs, ['a']);
    expect(m.has('a')).toBe(false);
    expect(gapOf(rs[0], { ...rs[1], ...m.get('b')! })).toBeGreaterThanOrEqual(MIN_GAP - 1);
  });

  it('empurra em cadeia sem deixar nenhum par encostado', () => {
    const rs = [r('a', 0, 0), r('b', 40, 0), r('c', 80, 0), r('d', 120, 0)];
    const out = apply(rs, separate(rs, ['a']));
    for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) expect(gapOf(out[i], out[j])).toBeGreaterThanOrEqual(MIN_GAP - 1);
    expect(out[0].x).toBe(0);
  });

  it('o mesmo ponto não trava: o novo sai por baixo e é determinístico', () => {
    const rs = [r('a', 0, 0), r('n', 0, 0)];
    const m1 = separate(rs, ['a']);
    expect(JSON.stringify([...m1])).toBe(JSON.stringify([...separate(rs, ['a'])]));
    expect(m1.get('n')!.y).toBeGreaterThan(0);
  });
});

describe('routeEdge: a seta contorna o que está no caminho', () => {
  const crosses = (pts: { x: number; y: number }[], o: Rect) => {
    for (let i = 1; i < pts.length; i++) {
      for (let k = 0; k <= 100; k++) {
        const t = k / 100;
        const x = pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t;
        const y = pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t;
        if (Math.abs(x - o.x) < o.w / 2 - 1 && Math.abs(y - o.y) < o.h / 2 - 1) return true;
      }
    }
    return false;
  };

  it('livre: reta', () => {
    expect(routeEdge({ x: 0, y: 0 }, { x: 400, y: 0 }, [r('o', 200, 200)])).toHaveLength(2);
  });

  it('com um retângulo no meio: dá a volta e não o atravessa', () => {
    const o = r('o', 200, 0);
    const pts = routeEdge({ x: 0, y: 0 }, { x: 400, y: 0 }, [o]);
    expect(pts.length).toBeGreaterThan(2);
    expect(crosses(pts, o)).toBe(false);
    expect(pts[0]).toEqual({ x: 0, y: 0 });
    expect(pts.at(-1)).toEqual({ x: 400, y: 0 });
  });

  it('dois obstáculos em fila: contorna os dois', () => {
    const os = [r('o1', 150, 0), r('o2', 300, 10)];
    const pts = routeEdge({ x: 0, y: 0 }, { x: 450, y: 0 }, os);
    expect(os.some((o) => crosses(pts, o))).toBe(false);
  });

  it('a corda tem cantos arredondados e o rótulo fica no meio', () => {
    const pts = routeEdge({ x: 0, y: 0 }, { x: 400, y: 0 }, [r('o', 200, 0)]);
    expect(ropePath(pts)).toContain('Q');
    const m = midpoint(pts);
    expect(m.x).toBeGreaterThan(100);
    expect(m.x).toBeLessThan(300);
  });
});
