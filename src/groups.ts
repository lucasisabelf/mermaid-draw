import type { Diagram, DiagramGroup, GroupMember } from './model.ts';

/**
 * Hierarquia de grupos: funções puras sobre o `Diagram`. Retângulos e grupos dividem o mesmo espaço de ids,
 * cada item tem no máximo um pai e a contenção não pode formar ciclos. O zoom nunca altera nada disto.
 */

/** Erros da hierarquia, em texto (vazio = válida). Nunca lança: serve ao parser e às operações. */
export function validateGroups(d: Pick<Diagram, 'nodes' | 'groups'>): string[] {
  const errors: string[] = [];
  const groups = d.groups ?? [];
  const nodeIds = new Set(d.nodes.map((n) => n.id));
  const groupIds = new Set<string>();
  for (const g of groups) {
    if (groupIds.has(g.id)) errors.push(`o id "${g.id}" aparece em mais de um grupo`);
    else if (nodeIds.has(g.id)) errors.push(`o grupo "${g.id}" usa o id de um retângulo`);
    groupIds.add(g.id);
    if (!g.text.trim()) errors.push(`o grupo "${g.id}" não tem nome`);
    if (!g.members.length) errors.push(`o grupo "${g.id}" está vazio`);
  }
  const parent = new Map<string, string>();
  for (const g of groups) {
    const seen = new Set<string>();
    for (const m of g.members) {
      const exists = m.kind === 'node' ? nodeIds.has(m.id) : groupIds.has(m.id);
      if (!exists) errors.push(`o grupo "${g.id}" cita "${m.id}", que não existe`);
      if (m.kind === 'group' && m.id === g.id) errors.push(`o grupo "${g.id}" contém a si mesmo`);
      if (seen.has(m.id)) errors.push(`o grupo "${g.id}" repete "${m.id}"`);
      seen.add(m.id);
      const other = parent.get(m.id);
      if (other && other !== g.id) errors.push(`"${m.id}" está nos grupos "${other}" e "${g.id}": só pode ter um pai`);
      parent.set(m.id, g.id);
    }
  }
  // Ciclo de contenção: subindo pelos pais, um grupo reaparece.
  for (const g of groups) {
    const path = new Set<string>();
    for (let cur: string | undefined = g.id; cur; cur = parent.get(cur)) {
      if (path.has(cur)) {
        errors.push(`ciclo de contenção envolvendo "${cur}"`);
        break;
      }
      path.add(cur);
    }
  }
  return [...new Set(errors)];
}

/** Id do item → id do grupo que o contém. */
export function parentIndex(d: Pick<Diagram, 'groups'>): Map<string, string> {
  const parent = new Map<string, string>();
  for (const g of d.groups ?? []) for (const m of g.members) parent.set(m.id, g.id);
  return parent;
}

export function groupById(d: Pick<Diagram, 'groups'>, id: string): DiagramGroup | undefined {
  return d.groups?.find((g) => g.id === id);
}

/** Ids dos retângulos dentro do grupo, em qualquer profundidade. */
export function descendantNodeIds(d: Pick<Diagram, 'groups'>, groupId: string): string[] {
  const out: string[] = [];
  const stack = [groupId];
  const seen = new Set<string>();
  while (stack.length) {
    const g = groupById(d, stack.pop()!);
    if (!g || seen.has(g.id)) continue;
    seen.add(g.id);
    for (const m of g.members) (m.kind === 'node' ? out.push(m.id) : stack.push(m.id));
  }
  return out;
}

/** Profundidade do grupo: 0 para um grupo só de retângulos, 1 + a maior dos filhos, e assim por diante. */
export function groupHeight(d: Pick<Diagram, 'groups'>, groupId: string, seen = new Set<string>()): number {
  const g = groupById(d, groupId);
  if (!g || seen.has(groupId)) return 0;
  seen.add(groupId);
  const kids = g.members.filter((m) => m.kind === 'group').map((m) => groupHeight(d, m.id, new Set(seen)));
  return kids.length ? 1 + Math.max(...kids) : 0;
}

/**
 * Tira da hierarquia o que deixou de existir (retângulos removidos) e os grupos que ficaram vazios,
 * em cascata. Devolve a nova lista; `undefined` se o diagrama não tem grupos.
 */
export function prune(d: Pick<Diagram, 'nodes' | 'groups'>): DiagramGroup[] | undefined {
  if (!d.groups) return undefined;
  const nodeIds = new Set(d.nodes.map((n) => n.id));
  let groups = d.groups.map((g) => ({ ...g, members: [...g.members] }));
  for (let changed = true; changed; ) {
    changed = false;
    const ids = new Set(groups.map((g) => g.id));
    for (const g of groups) {
      const keep = g.members.filter((m) => (m.kind === 'node' ? nodeIds.has(m.id) : ids.has(m.id)));
      if (keep.length !== g.members.length) {
        g.members = keep;
        changed = true;
      }
    }
    const next = groups.filter((g) => g.members.length);
    if (next.length !== groups.length) {
      groups = next;
      changed = true;
    }
  }
  return groups;
}

/** Cria o grupo `group` no lugar dos `members`, dentro do pai que todos compartilham (ou na raiz). Não valida ids. */
export function insertGroup(groups: DiagramGroup[], group: DiagramGroup, parentId: string | undefined): DiagramGroup[] {
  const moved = new Set(group.members.map((m) => m.id));
  const next = groups.map((g) => ({ ...g, members: [...g.members] }));
  if (parentId) {
    const p = next.find((g) => g.id === parentId)!;
    const at = Math.max(0, p.members.findIndex((m) => moved.has(m.id)));
    p.members = p.members.filter((m) => !moved.has(m.id));
    p.members.splice(at, 0, { kind: 'group', id: group.id });
  }
  return [...next, { ...group, members: [...group.members] }];
}

/** Desfaz o grupo: os membros passam para o pai dele (ou ficam soltos, se era de topo). */
export function dissolve(groups: DiagramGroup[], id: string): DiagramGroup[] {
  const g = groups.find((x) => x.id === id);
  if (!g) return groups;
  const rest = groups.filter((x) => x.id !== id).map((x) => ({ ...x, members: [...x.members] }));
  const p = rest.find((x) => x.members.some((m) => m.id === id));
  if (p) {
    const at = p.members.findIndex((m) => m.id === id);
    p.members.splice(at, 1, ...(g.members as GroupMember[]));
  }
  return rest;
}
