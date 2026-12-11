import mermaid from 'mermaid';
import './style.css';
import { Canvas, DND_TYPE, type Tool } from './canvas';
import { DIAGRAM } from './diagrams';
import { EvolutionUI } from './evolution-ui';
import { PhysicsUI } from './physics-ui';
import { downloadPng, downloadSvg } from './export';
import { DiagramMenu } from './menu';
import { parseMermaid, toMermaid, type Diagram } from './model';
import { Store } from './store';
import { ServerSync } from './sync';

// Cópia local do código, por diagrama.
const STORAGE_KEY = `mermaid-draw:code:${DIAGRAM}`;

const SAMPLE = `flowchart LR
    n1("Início")
    n2("Meio")
    n3("Fim")
    n1 -->|"processa"| n2
    n2 -->|"finaliza"| n3

%% @pos n1 140 120
%% @pos n2 380 120
%% @pos n3 620 120`;

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const codeEl = $<HTMLTextAreaElement>('#code');
const errorsEl = $('#errors');
const previewEl = $('#preview');
const hintEl = $('#hint');

function loadInitial(): Diagram {
  let code = SAMPLE;
  try {
    code = localStorage.getItem(STORAGE_KEY) ?? SAMPLE;
  } catch {}
  return parseMermaid(code).diagram;
}

const store = new Store(loadInitial());
const canvas = new Canvas($('#canvas'), store);

// ---- barra do canvas: selecionar/mão, zoom, ver tudo e zoom no selecionado ----

const toolButtons = document.querySelectorAll<HTMLButtonElement>('[data-canvas-tool]');
const zoomLabel = $('#ct-zoom-reset');
const focusButton = $<HTMLButtonElement>('#ct-focus');
canvas.onView = () => {
  for (const b of toolButtons) b.setAttribute('aria-pressed', String(b.dataset.canvasTool === canvas.tool));
  zoomLabel.textContent = `${Math.round(canvas.zoom * 100)}%`;
  focusButton.disabled = !canvas.hasSelection;
};
for (const b of toolButtons) b.addEventListener('click', () => canvas.setTool(b.dataset.canvasTool as Tool));
$('#ct-zoom-out').addEventListener('click', () => canvas.zoomBy(1 / 1.25));
$('#ct-zoom-in').addEventListener('click', () => canvas.zoomBy(1.25));
zoomLabel.addEventListener('click', () => canvas.resetZoom());
$('#ct-fit').addEventListener('click', () => canvas.fitAll());
focusButton.addEventListener('click', () => canvas.zoomToSelection());
const groupButton = $<HTMLButtonElement>('#ct-group');
const ungroupButton = $<HTMLButtonElement>('#ct-ungroup');
function updateGroupButtons() {
  groupButton.disabled = store.groupable.length < 2;
  ungroupButton.disabled = store.selection?.kind !== 'group';
}
/** Agrupa os escolhidos e já abre o nome do grupo para digitar. */
function groupNow() {
  const g = store.groupSelected('Grupo');
  if (g) canvas.edit('group', g.id);
}
function ungroupNow() {
  if (store.selection?.kind === 'group') store.ungroup(store.selection.id);
}
groupButton.addEventListener('click', groupNow);
ungroupButton.addEventListener('click', ungroupNow);
canvas.onView();

// ---- física: retângulos sólidos e setas como cordas ----
new PhysicsUI(store, canvas, $<HTMLButtonElement>('#ct-physics'));

// ---- grafo evolutivo (PoC): painel com relógio, TTL, reprodução e convergência ----
const evo = new EvolutionUI(store, canvas, $('#canvas'));
const evoButton = $<HTMLButtonElement>('#ct-evo');
evoButton.addEventListener('click', () => {
  const on = evoButton.getAttribute('aria-pressed') !== 'true';
  evoButton.setAttribute('aria-pressed', String(on));
  evo.show(on);
});

mermaid.initialize({
  startOnLoad: false,
  theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'default',
  flowchart: { htmlLabels: true },
});

let renderSeq = 0;
async function renderPreview(code: string) {
  const seq = ++renderSeq;
  try {
    const { svg } = await mermaid.render(`preview-${seq}`, code);
    if (seq === renderSeq) previewEl.innerHTML = svg;
  } catch (err) {
    if (seq === renderSeq) previewEl.textContent = `Erro no Mermaid: ${(err as Error).message}`;
  }
}

function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number) {
  let t: number | undefined;
  return (...args: A) => {
    clearTimeout(t);
    t = window.setTimeout(() => fn(...args), ms);
  };
}

const schedulePreview = debounce(renderPreview, 200);

function save(code: string) {
  try {
    localStorage.setItem(STORAGE_KEY, code);
  } catch {}
}

function updateHint() {
  updateGroupButtons();
  hintEl.textContent = canvas.connecting
    ? 'Clique (ou solte) sobre o retângulo de destino. Esc cancela.'
    : store.mode === 'arrow'
      ? 'Modo seta: arraste de um retângulo até outro. Esc volta ao modo seleção.'
      : store.selection?.kind === 'edge'
        ? 'Seta selecionada: M liga/desliga a animação, P manda uma mensagem por ela, duplo clique edita o texto, Delete remove.'
        : 'Arraste os componentes para o canvas. Duplo clique edita o texto. A bolinha à esquerda (ou a tecla A) ativa/inativa. R define quem cuida da etapa. Delete remove. Arraste o fundo (ou segure Espaço) para mover a vista; Ctrl+roda dá zoom, F mostra tudo e Z dá zoom no selecionado. Shift+clique escolhe vários e G agrupa: ao afastar o zoom, o grupo vira um retângulo só.';
  document.querySelector('[data-tool="arrow"]')!.classList.toggle('active', store.mode === 'arrow');
}

// ---- sincronização com o servidor (API em server/api.ts) -------------------

const sync = new ServerSync(store, (msg) => canvas.pulseEdge(msg.id, msg.label));
new DiagramMenu();

/** Atualiza o que depende do diagrama inteiro: painel de código, preview e cópia local. */
function refreshDerived(fromCode: boolean) {
  const code = toMermaid(store.diagram);
  if (!fromCode) {
    codeEl.value = code;
    errorsEl.replaceChildren();
  }
  save(code);
  schedulePreview(code);
}

// Sem nada desenhado não há o que exportar.
function updateExportButtons() {
  for (const id of ['#btn-svg', '#btn-png']) $<HTMLButtonElement>(id).disabled = !store.diagram.nodes.length;
}

store.subscribe((change) => {
  updateHint();
  if (change.source !== 'view') {
    refreshDerived(change.source === 'code');
    updateExportButtons();
  }
});

// ---- código → canvas -----------------------------------------------------

codeEl.addEventListener(
  'input',
  debounce(() => {
    const { diagram, errors } = parseMermaid(codeEl.value, store.diagram);
    errorsEl.replaceChildren(
      ...errors.map((msg) => Object.assign(document.createElement('div'), { textContent: msg })),
    );
    if (!errors.length) store.replace(diagram, 'code');
  }, 300),
);

// ---- paleta ----------------------------------------------------------------

for (const tool of document.querySelectorAll<HTMLElement>('[data-tool]')) {
  const kind = tool.dataset.tool!;
  tool.addEventListener('dragstart', (e) => {
    e.dataTransfer!.setData(DND_TYPE, kind);
    e.dataTransfer!.effectAllowed = 'copy';
  });
  const activate = () => {
    if (kind === 'arrow') {
      store.setMode(store.mode === 'arrow' ? 'select' : 'arrow');
    } else {
      const r = $('#canvas').getBoundingClientRect();
      const n = store.addNode(r.width / 2 + (Math.random() - 0.5) * 80, r.height / 2 + (Math.random() - 0.5) * 80);
      canvas.edit('node', n.id);
    }
  };
  tool.addEventListener('click', activate);
  tool.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      activate();
    }
  });
}

// ---- teclado e barra superior ----------------------------------------------

document.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  if (t.matches('input, textarea')) return;
  if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault();
    store.removeSelected();
  } else if (e.key.toLowerCase() === 'm' && store.selection?.kind === 'edge' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    store.toggleAnimated(store.selection.id);
  } else if (e.key.toLowerCase() === 'p' && store.selection?.kind === 'edge' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    // O pulso passa pelo servidor: todas as abas abertas veem a mensagem.
    if (!sync.pulse(store.selection.id)) canvas.pulseEdge(store.selection.id);
  } else if (e.key.toLowerCase() === 'g' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    // G agrupa os escolhidos (Shift+clique); Shift+G desagrupa o grupo selecionado.
    e.preventDefault();
    if (e.shiftKey) ungroupNow();
    else groupNow();
  } else if (e.key.toLowerCase() === 'a' && store.selection?.kind === 'node' && !e.ctrlKey && !e.metaKey) {
    store.toggleActive(store.selection.id);
  } else if (e.key.toLowerCase() === 'r' && store.selection?.kind === 'node' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault(); // senão a letra cairia no campo que acabou de abrir
    canvas.edit('owner', store.selection.id);
  } else if (!e.ctrlKey && !e.metaKey && !e.altKey && ['v', 'h', 'f', 'z', '+', '=', '-'].includes(e.key.toLowerCase())) {
    // Câmera: V seleciona, H mão, F ver tudo, Z zoom no selecionado, + e − zoom.
    const k = e.key.toLowerCase();
    if (k === 'v') canvas.setTool('select');
    else if (k === 'h') canvas.setTool('pan');
    else if (k === 'f') canvas.fitAll();
    else if (k === 'z') canvas.zoomToSelection();
    else canvas.zoomBy(k === '-' ? 1 / 1.25 : 1.25);
  } else if (e.key === 'Escape') {
    if (canvas.connecting) canvas.cancel();
    else if (store.mode === 'arrow') store.setMode('select');
    else store.select(null);
  }
});

$('#btn-copy').addEventListener('click', async () => {
  const btn = $('#btn-copy');
  try {
    await navigator.clipboard.writeText(codeEl.value);
    btn.textContent = 'Copiado!';
  } catch {
    codeEl.select();
    btn.textContent = 'Selecionado — Ctrl+C';
  }
  setTimeout(() => (btn.textContent = 'Copiar código'), 1500);
});

$('#btn-svg').addEventListener('click', () => {
  const out = canvas.exportSvg();
  if (out) downloadSvg(out.svg);
});

$('#btn-png').addEventListener('click', async () => {
  const out = canvas.exportSvg();
  if (!out) return;
  try {
    await downloadPng(out.svg, out.width, out.height);
  } catch (err) {
    alert(`Não foi possível exportar o PNG: ${(err as Error).message}`);
  }
});

$('#btn-clear').addEventListener('click', () => {
  if (store.diagram.nodes.length && !confirm('Apagar todo o diagrama?')) return;
  store.replace({ nodes: [], edges: [] }, 'local');
});

updateHint();
updateExportButtons();
refreshDerived(false);
