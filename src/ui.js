// Archipelago for Obsidian: the document UI (map and prose), one instance per open document.
//
// The view of a document: Map, Prose, LaTeX and PDF. An instance owns its state
// (several documents can be open), it lives in a shadow root (Obsidian's and other plugins' CSS
// cannot reach it), files are read and written through `host`, and the file is merged with changes
// made elsewhere instead of being overwritten (see "the file" below).
//
//   host.css                 the stylesheet text for the shadow root
//   host.settings()          { autosaveSeconds }
//   host.read()              the file's text
//   host.process(fn)         atomic read-modify-write; fn(current) returns the new text
//   host.imageURL(rel)       a URL the page can show for a figure path relative to the document, or null
//   host.pickImage()         choose a figure in the vault: { rel, name } or null
//   host.importImages(files) copy dropped image Files into the vault: [{ rel, name }]
//   host.isDark()            whether Obsidian is in dark mode
//   host.notice(text)        a message to the user
//   host.name()              the document's file name, for messages
//   host.figureTarget(rel)   the vault path a figure path points at (file or not); host.exists(path)
//   host.tidyFigures(a, b)   after a save: trash the images that text a used and text b does not; returns what it removed
//   host.restoreFigure(path, bytes)   put a trashed image back

function createApp(host, container) {
'use strict';
const C = Core;
const D = container.ownerDocument;
const win = () => D.defaultView;

// ---- small helpers ----

function h(tag, attrs, ...kids) {
  const el = D.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv; }
    else if (k === 'data') Object.assign(el.dataset, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c);
  return el;
}
function sv(tag, attrs) {
  const el = D.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, v);
  return el;
}
const icon = (d, size = 16) => {
  const s = sv('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  s.append(sv('path', { d }));
  return s;
};
const ICONS = {
  section: 'M1.5 3.5h13v9h-13zM5.8 3.5v9M10.2 3.5v9',
  claim: 'M2 4.5h12M2 8h12M2 11.5h7',
  figure: 'M1.5 3h13v10h-13zM1.5 11l3.5-3.5 3 3 2-2 4.5 4M10.5 6.2a.8.8 0 1 0 .01 0',
  table: 'M1.5 3h13v10h-13zM1.5 6.3h13M1.5 9.7h13M6 3v10M10.5 3v10',
  subsection: 'M1.5 2.5h13v11h-13zM4 6h8v6H4zM6 8.5h4',
  equation: 'M12 3H4l4.5 5L4 13h8',
  block: 'M1.5 2.5h13v11h-13zM4 5.5h4M4 8h3M4 10.5h4M10 5.5l2.5 5M12.5 5.5l-2.5 5',
  fit: 'M2 6V2h4M14 10v4h-4M2 2l4.5 4.5M14 14l-4.5-4.5',
};
const findLast = (a, f) => { for (let i = a.length - 1; i >= 0; i--) if (f(a[i])) return a[i]; return undefined; };
const isTextTarget = el => !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
const basename = p => p.slice(p.lastIndexOf('/') + 1);
const ext = p => { const b = basename(p), k = b.lastIndexOf('.'); return k > 0 ? b.slice(k + 1).toLowerCase() : ''; };

/** Muted hues: blue, green, orange, purple, teal, pink, yellow, sage (as "r, g, b"). */
const HUES = ['107, 153, 209', '117, 173, 133', '230, 158, 97', '158, 138, 199', '97, 168, 184', '214, 133, 163', '214, 184, 102', '143, 163, 128'];
const hue = i => HUES[i % HUES.length];
const BLOCK_HUE = '128, 138, 153', IDEA_HUE = '255, 149, 0', NOTE_HUE = '142, 142, 147';

/** Map geometry in world points. */
const L = { islandW: 300, pad: 14, header: 50, gap: 8, addH: 30, cardW: 272, blockW: 200, ideaW: 220,
  groupHeader: 26, groupInset: 6, groupBottom: 6, groupEmpty: 22 };


// ---- the view's DOM: a shadow root with a toolbar, the map or prose, and an overlay ----

const hostEl = D.createElement('div');
hostEl.className = 'apg-host';
const shadow = hostEl.attachShadow({ mode: 'open' });
const styleEl = D.createElement('style');
styleEl.textContent = host.css;
const rootEl = h('div', { class: 'root', tabindex: '-1' }, h('div', { id: 'toolbar' }), h('div', { id: 'body' }, h('div', { id: 'main' })), h('div', { id: 'overlay', hidden: true }));
const mathStyleEl = D.createElement('style');   // MathJax's rules (its fonts are the document's): see mathEl
shadow.append(styleEl, mathStyleEl, rootEl);
container.append(hostEl);


// ---- state ----

const S = {
  doc: C.newDoc(), level: 'map', status: '', pan: { x: 40, y: 40 }, zoom: 1, viewport: { w: 0, h: 0 },
  islandDrag: null, cardDrag: null, linkDrag: null, hovered: null, editing: null, editingTitle: null, editingGroup: null,
  linkingFrom: null, linkTarget: null, linkPointer: null, selectedLink: null, resizeDrag: null, editingCell: null,
  editingEquation: null, focusParagraph: null, focusClaim: null, focusSection: null, selection: new Set(), groupDrag: null, subDrag: null, marquee: null, templateDrag: null,
  startZoom: null, heights: {}, lastSection: null, needsFit: true, snapshotting: false,
  sourceOpen: new Set(), highlight: null, conflict: null, fade: false,
  // LaTeX and PDF: what the vault has for them (templates, .bib files), the last compile and the PDF shown
  tex: { info: null, templates: null, compiling: false, result: null, pdf: null, pdfFor: null, showLog: false, scrollTo: null,
    outside: false, report: null, syncing: false, preview: null, installing: false, pending: null },
};
let undoStack = [], redoStack = [], breakUndo = true, lastChange = 0, depth = 0;
let destroyed = false, fitTimer = null;

// ---- undo ----

/** Run `f` on the document and record one undo snapshot if it changed anything. Changes less
 *  than 1 s apart coalesce (typing), unless an action or an editing boundary starts a new entry. */
function change(f) {
  if (depth > 0) return f();
  const old = JSON.stringify(S.doc);
  depth++;
  try { f(); if (C.isV2(S.doc)) C.placeBlocks(S.doc); } finally { depth--; }   // a link on the Map has its marker in the text (core.js)
  if (old === JSON.stringify(S.doc)) return;
  const now = Date.now();
  if (breakUndo || now - lastChange > 1000 || !undoStack.length) {
    undoStack.push(old);
    if (undoStack.length > 200) undoStack.shift();
    redoStack = [];
    breakUndo = false;
  }
  lastChange = now;
  docChanged();
}

/** One undo entry for everything `f` changes, then a full redraw. */
function act(f) {
  if (depth === 0) breakUndo = true;
  change(f);
  if (depth === 0) breakUndo = true;
  requestRender();
}

function swapDoc(from, to) {
  if (!from.length) return;
  to.push(JSON.stringify(S.doc));
  S.doc = JSON.parse(from.pop());
  breakUndo = true;
  S.selectedLink = null;
  S.editing = null;
  docChanged();
  requestRender();
  restoreFigures();
}
const undo = () => swapDoc(undoStack, redoStack);
const redo = () => swapDoc(redoStack, undoStack);

function setEditing(id) { S.editing = id; breakUndo = true; requestRender(); }
function setEditingCell(ref) { S.editingCell = ref; breakUndo = true; requestRender(); }
function setEditingEquation(id) { S.editingEquation = id; breakUndo = true; requestRender(); }
const sameCell = (a, b) => !!a && !!b && a.id === b.id && a.r === b.r && a.c === b.c;

// ---- the file: load, save, and merge with changes made elsewhere ----
//
// The document is saved to its file by `host.process` and read back by `host.read`. The same file
// may be changed by someone else at any time (LiveSync, Syncthing, git, an editor). Obsidian's editor handles that the
// following way, and so does this (merge.js):
//   knownDisk  what the file held when we last read or wrote it: the version ours grew from,
//   ours       what is open now.
// When the file differs from knownDisk: it is what we hold (nothing to do), or we have nothing unsaved (take the file), or
// what was typed since the last write is patched into it (Merge.three). The merging between devices is the sync tool's.
// If a piece of that patch finds no place, the line merge of core.js (knownDisk, ours, file) decides, and what it cannot
// decide is asked. Nothing is guessed, and nothing is dropped without a word.

// readAs: the document as this version reads `knownDisk` (repaired, markers placed). It may differ from the file (another version of
// the plugin wrote it); that difference is not an edit of ours, so a change of the file is taken as it is, not merged with it.
let readAs = null;
let knownDisk = '', inflight = null, saveTimer = null, saving = false, failing = false, queue = Promise.resolve();
const graveyard = new Map();   // images moved to the trash after a save: path -> bytes, so that undo can bring one back

function setStatus(s) { S.status = s; renderStatus(); }

/** Parse `text` into the open document, keeping the in-memory ids of sections and claims that are
 *  still there, so selection, focus and measured heights survive. */
/** A subsection heading has no id in the file (only one that was expanded from a claim has), so it is told by where it is: its
 *  section, level, title, and how many headings before it in the section read the same. Called once per heading, in order. */
const headingKeys = s => {
  const seen = new Map();
  return p => { const k = `${s.sid}|${C.level(p)}|${C.groupName(p)}`, n = seen.get(k) || 0; seen.set(k, n + 1); return `${k}|${n}`; };
};

function adopt(text) {
  const old = S.doc, secIds = new Map(), paraIds = new Map(), ideaIds = new Map(), headIds = new Map();
  for (const s of old.sections) {
    if (s.sid) secIds.set(s.sid, s.id);
    for (const p of s.paragraphs) if (p.cid) paraIds.set(p.cid, p.id);
    if (s.sid) { const key = headingKeys(s); for (const p of s.paragraphs) if (C.kind(p) === 'group') headIds.set(key(p), p.id); }
  }
  for (const u of old.unplaced) if (u.cid) ideaIds.set(u.cid, u.id);
  const d = C.parse(text);
  C.repair(d);
  C.dropDangling(d);
  C.normalizeText(d);   // one text per heading (see core.js)
  // A document of format v1 placed its blocks by their place in the file: they get markers where they were (see core.js).
  const migrated = C.migrate(d);
  if (migrated) S.migrated = migrated; else C.placeBlocks(d);
  for (const s of d.sections) {
    if (s.sid && secIds.has(s.sid)) s.id = secIds.get(s.sid);
    for (const p of s.paragraphs) if (p.cid && paraIds.has(p.cid)) p.id = paraIds.get(p.cid);
    // The field of a subsection's text is told by its heading's id: with a new id after every change from elsewhere, the caret
    // would be gone from it (and what is selected, collapsed or measured with it).
    if (s.sid) { const key = headingKeys(s); for (const p of s.paragraphs) if (C.kind(p) === 'group') { const id = headIds.get(key(p)); if (id !== undefined && !(p.cid && paraIds.has(p.cid))) p.id = id; } }
  }
  for (const u of d.unplaced) if (u.cid && ideaIds.has(u.cid)) u.id = ideaIds.get(u.cid);
  S.doc = d;
  C.assignIDs(S.doc);
  autoLayout();
  const live = new Set([...d.sections.flatMap(s => [s.id, ...s.paragraphs.map(p => p.id)]), ...d.unplaced.map(u => u.id)]);
  S.selection = new Set([...S.selection].filter(id => live.has(id)));
  for (const k of ['editing', 'editingTitle', 'editingGroup', 'hovered', 'linkingFrom', 'linkTarget']) if (S[k] && !live.has(S[k])) S[k] = null;
  if (S.editingCell && !live.has(S.editingCell.id)) S.editingCell = null;
  if (S.editingEquation && !live.has(S.editingEquation)) S.editingEquation = null;
  S.sourceOpen = new Set([...S.sourceOpen].filter(id => live.has(id)));
  S.selectedLink = null; S.linkDrag = null; S.cardDrag = null; S.islandDrag = null; S.groupDrag = null; S.subDrag = null; S.resizeDrag = null;
  if (S.lastSection && !live.has(S.lastSection)) S.lastSection = null;
}

async function load() {
  const text = await host.read();
  if (destroyed) return;
  knownDisk = text;
  undoStack = []; redoStack = [];
  adopt(text);
  readAs = currentText();
  if (S.migrated) {
    const { twice, moved } = S.migrated, ids = a => a.slice(0, 6).join(', ') + (a.length > 6 ? ', …' : '');
    setStatus('Figures, tables and equations now stand in the text as {{id}} markers: move them in Prose'
      + (moved.length ? `; now in the text of the claim they are linked to: ${ids(moved)}` : '')
      + (twice.length ? `; linked to several claims, so in the paper once per claim: ${ids(twice)}` : ''));
    S.migrated = null;
  }
  S.needsFit = true;
  render();
  settleFit();
  docChanged();   // ids and positions added on open are saved by the next autosave
}

const autosaveMs = () => Math.max(300, (host.settings().autosaveSeconds ?? 2) * 1000);

/** Called after every change of the document. */
function docChanged() {
  if (destroyed || S.conflict) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; save(); }, autosaveMs());
}

function currentText() { C.assignIDs(S.doc); return C.serialize(S.doc); }

/** Write the document unless the file already holds it. A file that changed behind our back is merged first.
 *  The text is made inside the write, from the document as it is at that moment: a merge that lands while the
 *  write is waiting must not be overwritten by a text made before it. */
async function save() {
  if (saving || destroyed) return true;
  saving = true;
  let ok = true;
  try {
    for (let round = 0; round < 5 && !S.conflict; round++) {
      if (currentText() === knownDisk) break;
      let written = null, result;
      try {
        result = await host.process(disk => {
          if (disk !== knownDisk) return disk;
          written = currentText();
          inflight = written;
          return written;
        });
      } catch (e) {
        ok = false;
        if (host.gone && host.gone()) { setStatus('This document was deleted'); break; }   // not a failed save: there is nothing to save to
        if (!failing) host.notice('Archipelago: could not save ' + host.name() + '. Your changes are kept and it will try again.');
        failing = true;
        setStatus('Save failed');
        break;
      } finally {
        inflight = null;
      }
      failing = false;
      if (written !== null && result === written) {
        const before = knownDisk;
        knownDisk = written;
        // every write in the log (its hash), so that a version in a backup can be told to come from this computer; `reading`: it only
        // stores how this version reads the file, nothing was typed
        if (host.log) try { host.log({ kind: 'write', hash: logHash(written), lines: logLines(written), reading: written === readAs }); } catch { /* never breaks a save */ }
        readAs = null;
        // an image this document no longer uses goes to the trash, with a copy kept here for undo
        if (host.tidyFigures) host.tidyFigures(before, written).then(gone => { for (const g of gone) if (g.data) graveyard.set(g.path, g.data); }).catch(() => {});
        setStatus('Saved ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
        break;
      }
      mergeFromDisk(result);   // the file changed since we last saw it: merge, then write again
    }
  } finally {
    saving = false;
  }
  // Changes made while the write was under way, or a failed write: try again after the delay.
  if (!destroyed && !S.conflict && !(host.gone && host.gone()) && currentText() !== knownDisk) docChanged();
  return ok;
}

/** Write a pending autosave now (the view is closing, another tab came to the front, Obsidian quits). Gives up
 *  after a few seconds so that a write that never ends cannot keep a tab from closing. */
async function flush() {
  clearTimeout(saveTimer); saveTimer = null;
  const t0 = Date.now();
  for (let round = 0; round < 4 && !destroyed && !S.conflict && Date.now() - t0 < 6000; round++) {
    while (saving && Date.now() - t0 < 6000) await new Promise(r => setTimeout(r, 20));
    if (currentText() === knownDisk) return true;
    if (!(await save())) return false;
    clearTimeout(saveTimer); saveTimer = null;
  }
  return currentText() === knownDisk;
}

/** After undo or redo: a figure whose image was trashed after a save comes back with its block. */
async function restoreFigures() {
  if (!graveyard.size) return;
  let any = false;
  for (const s of S.doc.sections) for (const p of s.paragraphs) {
    const f = C.figure(p), target = f && host.figureTarget(f.path);
    if (target && graveyard.has(target) && !host.exists(target)) {
      try { await host.restoreFigure(target, graveyard.get(target)); any = true; } catch { /* leave the block with a missing image */ }
    }
  }
  if (any) requestRender();
}

/** What is open here, when a conflict is waiting and the view has to go: the text that would otherwise be lost. */
function unsavedText() { return S.conflict ? currentText() : null; }

/** Why a merge went the way it did, for the log outside the vault (see the plugin's `log`): what each side held, as hashes
 *  and line counts, never the text, except for the parts of a conflict (cut short). */
const logHash = t => { let h = 2166136261; for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619); return (h >>> 0).toString(36); };
const logLines = t => t.split(/\r?\n/).length;
const logCut = ls => ls.join('\n').slice(0, 300);
function logMerge(kind, v, extra) {
  if (!host.log) return;
  try {
    host.log(Object.assign({
      kind, delay: host.settings().autosaveSeconds ?? 2,
      saved: logHash(v.saved), ours: logHash(v.ours), disk: logHash(v.disk),
      lines: { saved: logLines(v.saved), ours: logLines(v.ours), disk: logLines(v.disk) },
    }, extra));
  } catch { /* the log must never break a merge */ }
}

/** The file holds `disk`, which we did not write. */
function mergeFromDisk(disk) {
  const saved = knownDisk;   // what we last wrote (or last read): the version ours grew from
  knownDisk = disk;
  const ours = currentText();
  const v = { saved, ours, disk };
  if (disk === ours) { logMerge('same', v); return; }
  if (ours === saved || ours === readAs) {
    // Nothing of ours that the file lacks: take the file as it is.
    adopt(disk);
    readAs = currentText();
    // the file as this version reads it is not the file: another version of the plugin (or another editor) wrote it
    logMerge('adopt', v, readAs === disk ? undefined : { readsOther: true });
    undoStack = []; redoStack = [];
    setStatus('Updated from the file');
    requestRender();
    return;
  }
  // What was typed since the last write goes into the file (merge.js): by lines and words where that decides, as Obsidian's
  // editor does it (patch) where it would ask. What neither can decide is asked.
  const r = Merge.reconcile(saved, ours, disk);
  if (r.how === 'asked') {
    // theirs is "all lines of ours" when the other side's part consists only of lines we hold: what the log is for.
    const mine = new Set([saved, ours].flatMap(t => t.split(/\r?\n/)));
    const hunks = r.segments.filter(x => x.type === 'conflict').slice(0, 10).map(x => ({
      heading: x.heading, claim: x.claim, base: logCut(x.base || []), ours: logCut(x.ours), theirs: logCut(x.theirs),
      theirsAllOurs: x.theirs.length > 0 && x.theirs.every(l => mine.has(l)),
    }));
    logMerge('conflict', v, { lost: r.lost, conflicts: r.conflicts, hunks });
    // Autosave stays off until the conflicts are decided.
    clearTimeout(saveTimer); saveTimer = null;
    S.conflict = { segments: r.segments, disk, eol: r.eol };
    requestRender();
    return;
  }
  if (r.text === ours) { logMerge('echo', v); docChanged(); return; }   // nothing in the file that we do not have: ours is written again
  logMerge(r.how === 'patch' ? 'patch' : 'merge', v);
  applyMerged(r.text, disk);
}

function applyMerged(text, disk) {
  adopt(text);
  readAs = null;
  const renamed = C.fixDuplicateIds(S.doc);   // two sides that made up the same id, one of them already saved
  undoStack = []; redoStack = [];   // an older snapshot would bring the other side's changes back out
  setStatus(renamed.length ? `Merged changes made elsewhere; cleaned up ${renamed.length} claim${renamed.length > 1 ? 's' : ''} that came twice` : 'Merged changes made elsewhere');
  requestRender();
  docChanged();
}

/** The file changed on disk (the shell calls this for every modify event, including our own writes). */
function diskChanged() {
  queue = queue.then(async () => {
    if (destroyed || S.conflict) return;
    let t;
    try { t = await host.read(); } catch { return; }
    if (destroyed || S.conflict || t === knownDisk || t === inflight) return;
    mergeFromDisk(t);
  }).catch(() => {});
  return queue;
}

function resolveConflicts() {
  const c = S.conflict;
  if (!c || c.segments.some(s => s.type === 'conflict' && !s.choice)) return;
  S.conflict = null;
  applyMerged(C.joinSegments(c.segments, c.eol), c.disk);
  diskChanged();   // anything that arrived while the dialog was open
}

/** Keep everything open here, or take everything from the file. */
function chooseAll(v) {
  if (!S.conflict) return;
  for (const s of S.conflict.segments) if (s.type === 'conflict') s.choice = v;
  renderOverlay();
}

/** Refit once card heights and images are measured, then leave the view alone. */
function settleFit() {
  if (fitTimer) return;
  fitTimer = setTimeout(() => {
    fitTimer = null;
    if (destroyed) return;
    if (S.level === 'map' && S.viewport.w > 0) {
      if (S.needsFit) { fitAll(); S.needsFit = false; }
      if (S.startZoom) { zoomBy(S.startZoom / S.zoom); S.startZoom = null; }
      layoutMap();
    }
  }, 300);
}

// ---- ids and layout ----

/** Islands without a position go in a row; blocks without one go below their island. */
function autoLayout() {
  const secs = S.doc.sections;
  let x = 40;
  for (const s of secs) x = Math.max(x, (s.island ? s.island.x : 0) + L.islandW + 80);
  if (secs.every(s => !s.island)) x = 40;
  for (const s of secs) {
    if (!s.island) { s.island = { x, y: 80 }; x += L.islandW + 80; }
    let y = s.island.y + L.header + s.paragraphs.filter(C.isCard).length * 76 + L.addH + 40;
    for (const p of s.paragraphs) {
      if (C.isBlock(p) && !p.pos) { p.pos = { x: s.island.x + 50, y }; y += 170; }
    }
  }
}

// ---- map geometry ----

const rect = (x, y, w, h) => ({ x, y, w, h });
const contains = (r, p) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
const inset = (r, d) => rect(r.x + d, r.y + d, r.w - 2 * d, r.h - 2 * d);
const intersects = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const midY = r => r.y + r.h / 2;
const ZERO = { w: 0, h: 0 };

const height = id => S.heights[id] ?? 60;
const offset = (id, d) => (d && d.id === id ? d.offset : ZERO);
const subOffset = id => (S.subDrag && S.subDrag.ids.has(id) ? S.subDrag.offset : ZERO);
const groupOffset = id => (S.groupDrag && S.selection.has(id) ? S.groupDrag : ZERO);

function islandOrigin(s) {
  const o = s.island || { x: 0, y: 0 }, d = offset(s.id, S.islandDrag), g = groupOffset(s.id);
  return { x: o.x + d.w + g.w, y: o.y + d.h + g.h };
}

/** Cards stack below the island header. A subsection (`##` to `#####`) is a region with a label row on top and its
 *  cards inset inside it; a deeper subsection is a region inside its parent's, inset once more. Everything in file order. */
function layout(s) {
  const r = { cards: new Map(), groups: [], height: 0 };
  const o = islandOrigin(s);
  let y = o.y + L.header;
  const stack = [];   // the open subsections: { id, level, top, empty }
  const closeOne = () => {
    const g = stack.pop(), d = stack.length + 1;   // depth of the region: 1 for `##`
    const bottom = g.empty ? g.top + L.groupHeader + L.groupEmpty : y - L.gap + L.groupBottom;
    const x = o.x + L.pad - L.groupInset + (d - 1) * L.groupInset, w = L.cardW + 2 * L.groupInset - 2 * (d - 1) * L.groupInset;
    r.groups.push({ id: g.id, level: g.level, depth: d, parent: stack.length ? stack[stack.length - 1].id : null,
      rect: rect(x, g.top, w, bottom - g.top), head: rect(x, g.top, w, L.groupHeader) });
    y = bottom + L.gap;
    if (stack.length) stack[stack.length - 1].empty = false;
  };
  const closeTo = lvl => { while (stack.length && stack[stack.length - 1].level >= lvl) closeOne(); };
  for (const p of s.paragraphs) {
    const k = C.kind(p);
    if (k === 'group') { closeTo(C.level(p)); stack.push({ id: p.id, level: C.level(p), top: y, empty: true }); y += L.groupHeader; }
    else if (k === 'groupEnd') closeTo(C.level(p));
    else if (k === 'prose' && !C.isText(p)) {
      const ins = stack.length * L.groupInset;
      r.cards.set(p.id, rect(o.x + L.pad + ins, y, L.cardW - 2 * ins, height(p.id)));
      y += height(p.id) + L.gap;
      for (const e of stack) e.empty = false;
    }
  }
  closeTo(0);
  r.height = y - o.y + L.addH + L.pad;
  return r;
}

function islandRect(s) {
  const o = islandOrigin(s);
  return rect(o.x, o.y, L.islandW, layout(s).height);
}

function blockWidth(p) {
  return Math.min(800, Math.max(120, (p.w ?? (C.kind(p) === 'table' ? 280 : L.blockW)) + offset(p.id, S.resizeDrag).w));
}

/** Live world frame of every card, block and idea, including in-flight drags. */
function frames() {
  const r = new Map();
  const moved = (id, f, free = true) => {
    const d = offset(id, S.cardDrag), g = free ? groupOffset(id) : subOffset(id);
    return rect(f.x + d.w + g.w, f.y + d.h + g.h, f.w, height(id));
  };
  for (const s of S.doc.sections) {
    const o = islandOrigin(s);
    const lay = layout(s);
    for (const [id, f] of lay.cards) r.set(id, moved(id, f, false));
    for (const g of lay.groups) { const hp = s.paragraphs.find(p => p.id === g.id); if (hp && hp.cid) { const so = subOffset(g.id); r.set(g.id, rect(g.head.x + so.w, g.head.y + so.h, g.head.w, g.head.h)); } }
    for (const p of s.paragraphs) {
      if (C.isBlock(p)) { const q = p.pos || o; r.set(p.id, moved(p.id, rect(q.x, q.y, blockWidth(p), 0))); }
    }
  }
  for (const i of S.doc.unplaced) r.set(i.id, moved(i.id, rect(i.pos.x, i.pos.y, L.ideaW, 0)));
  return r;
}

const toWorld = p => ({ x: (p.x - S.pan.x) / S.zoom, y: (p.y - S.pan.y) / S.zoom });

function zoomBy(f, at) {
  const p = at || { x: S.viewport.w / 2, y: S.viewport.h / 2 };
  const w = toWorld(p);
  S.zoom = Math.min(3, Math.max(0.15, S.zoom * f));
  S.pan = { x: p.x - w.x * S.zoom, y: p.y - w.y * S.zoom };
}

function fitAll() {
  if (!(S.viewport.w > 0)) return;
  const rs = [...S.doc.sections.map(islandRect), ...frames().values()];
  if (!rs.length) return;
  const x0 = Math.min(...rs.map(r => r.x)), y0 = Math.min(...rs.map(r => r.y));
  const x1 = Math.max(...rs.map(r => r.x + r.w)), y1 = Math.max(...rs.map(r => r.y + r.h));
  S.zoom = Math.min(1.4, Math.max(0.15, Math.min((S.viewport.w - 60) / (x1 - x0), (S.viewport.h - 110) / (y1 - y0))));
  S.pan = { x: S.viewport.w / 2 - (x0 + x1) / 2 * S.zoom, y: S.viewport.h / 2 - 18 - (y0 + y1) / 2 * S.zoom };
}

function centerIsland(id) {
  const s = S.doc.sections.find(q => q.id === id);
  if (!s || !(S.viewport.w > 0)) return;
  const r = islandRect(s);
  S.zoom = Math.max(S.zoom, 0.8);
  S.pan = { x: S.viewport.w / 2 - (r.x + r.w / 2) * S.zoom, y: S.viewport.h / 2 - midY(r) * S.zoom };
}

function setLevelInternal(l) {
  if (l === S.level) return;
  S.level = l;
  S.fade = true;
  if (l === 'map') { if (S.needsFit) settleFit(); else centerIsland(S.lastSection); }
  if (l === 'latex' || l === 'pdf') enterLatex();
  requestRender();
}

// ---- editing ----

function locate(id) {
  for (let si = 0; si < S.doc.sections.length; si++) {
    const pi = S.doc.sections[si].paragraphs.findIndex(p => p.id === id);
    if (pi >= 0) return [si, pi];
  }
  return null;
}
const paragraph = id => { const l = locate(id); return l ? S.doc.sections[l[0]].paragraphs[l[1]] : null; };
const section = id => S.doc.sections.find(s => s.id === id) || null;
const idea = id => S.doc.unplaced.find(i => i.id === id) || null;
const claimText = cid => { for (const s of S.doc.sections) for (const p of s.paragraphs) if (p.cid === cid) return p.claim; return ''; };

function setClaim(id, v) {
  change(() => {
    const p = paragraph(id), i = idea(id);
    if (p) p.claim = v;
    if (i) i.text = v;
  });
}

function endIslandDrag() {
  act(() => {
    const d = S.islandDrag, s = d && section(d.id);
    if (s) s.island = islandOrigin(s);
    S.islandDrag = null;
  });
}

/** Where a card dropped at height `y` goes: before an entry of the innermost subsection region it is dropped in (a card or a
 *  nested subsection), at the end of that region, or between the island's top-level entries. */
function slot(sid, y, excluding) {
  const s = section(sid);
  if (!s) return { kind: 'end' };
  const skip = excluding instanceof Set ? excluding : new Set([excluding]);
  const lay = layout(s), of = C.groupOf(s);
  const inside = lay.groups.filter(q => !skip.has(q.id) && q.rect.y <= y && y <= q.rect.y + q.rect.h).sort((a, b) => b.depth - a.depth)[0];
  const container = inside ? inside.id : null;
  const entries = [];
  s.paragraphs.forEach((p, k) => {
    if (skip.has(p.id)) return;
    const gr = C.kind(p) === 'group' && lay.groups.find(q => q.id === p.id);
    if (gr && gr.parent === container) entries.push([p.id, midY(gr.rect)]);
    if (C.isCard(p) && of[k] === container && lay.cards.has(p.id)) entries.push([p.id, midY(lay.cards.get(p.id))]);
  });
  const e = entries.find(q => q[1] > y);
  if (e) return { kind: 'before', id: e[0], group: container };
  return container ? { kind: 'endOfGroup', group: container } : { kind: 'end' };
}

/** Insert `p` at a slot. Subsections that are open at that point and are not the target are closed first with an end
 *  marker of the right level (the one level below the target, or the bare `<!-- endgroup -->` for the section). */
function insert(p, sid, sl) {
  const s = section(sid);
  if (!s) return;
  let idx = s.paragraphs.length, want = null;
  if (sl.kind === 'before') { const k = s.paragraphs.findIndex(q => q.id === sl.id); if (k >= 0) idx = k; want = sl.group; }
  else if (sl.kind === 'endOfGroup') { idx = C.endOfGroup(s, sl.group) ?? s.paragraphs.length; want = sl.group; }
  const items = [].concat(p), open = C.openAt(s, idx);
  if (want === null) { if (open.length) items.unshift(C.newParagraph({ text: C.endGroup })); }
  else {
    const ti = open.findIndex(e => e.id === want);
    if (ti >= 0 && ti < open.length - 1) items.unshift(C.newParagraph({ text: C.endMarker(open[ti].level + 1) }));
  }
  s.paragraphs.splice(idx, 0, ...items);
  C.normalizeGroups(s);
  S.lastSection = sid;
}

/** A dragged card lands: into an island (at the drop height), onto water, or back where it was. */
function endCardDrag() {
  act(() => {
    const d = S.cardDrag, f = d && frames().get(d.id);
    S.cardDrag = null;
    if (!f) return;
    const c = { x: f.x + f.w / 2, y: midY(f) }, origin = { x: f.x, y: f.y };
    const loc = locate(d.id);
    if (loc && C.isBlock(S.doc.sections[loc[0]].paragraphs[loc[1]])) { S.doc.sections[loc[0]].paragraphs[loc[1]].pos = origin; return; }
    const target = findLast(S.doc.sections, s => contains(inset(islandRect(s), -10), c));
    // Decide the slot before removing the card, so the layout it is judged against does not shift.
    const sl = target ? slot(target.id, c.y, d.id) : null;
    const ii = S.doc.unplaced.findIndex(i => i.id === d.id);
    if (ii >= 0) {
      if (!target) { S.doc.unplaced[ii].pos = origin; return; }
      const it = S.doc.unplaced.splice(ii, 1)[0];
      insert(C.newParagraph({ id: it.id, claim: it.text, cid: it.cid }), target.id, sl);
      return;
    }
    if (!loc) return;
    const src = S.doc.sections[loc[0]];
    if (target) {
      const p = src.paragraphs.splice(loc[1], 1)[0];
      insert(p, target.id, sl);
      C.normalizeGroups(src);
    } else if (C.trimmed(src.paragraphs[loc[1]].text) === '') {
      const p = src.paragraphs.splice(loc[1], 1)[0];
      S.doc.unplaced.push(C.newIdea({ id: p.id, cid: p.cid, text: p.claim, pos: origin }));
      C.normalizeGroups(src);
      dropRefs([p.cid]);
    } else {
      setStatus('Claims with prose stay on an island');
    }
  });
}

function move(id, sid) {
  act(() => {
    const loc = locate(id);
    if (!loc || !section(sid)) return;
    const src = S.doc.sections[loc[0]];
    const p = src.paragraphs.splice(loc[1], 1)[0];
    p.autoPlace = false;
    C.normalizeGroups(src);
    insert(p, sid, { kind: 'end' });
  });
}

function addClaim(sid, y) {
  if (!section(sid)) return;
  act(() => {
    const p = C.newParagraph({ claim: 'New claim' });
    insert(p, sid, y == null ? { kind: 'end' } : slot(sid, y, p.id));
    C.assignIDs(S.doc);
    S.editing = p.id;
    S.lastSection = sid;
  });
}

function addIdea(w) {
  act(() => {
    const i = C.newIdea({ pos: { x: w.x - L.ideaW / 2, y: w.y - 20 } });
    S.doc.unplaced.push(i);
    C.assignIDs(S.doc);
    S.editing = i.id;
  });
}

const addEquation = w => addBlock('New equation', '$$ y = f(x) $$', w);

/** A new block goes into the last section until the first link with a claim moves it. */
function addBlock(claim, text, w, src = '') {
  const secs = S.doc.sections;
  if (!secs.length) { setStatus('Add a section first'); return; }
  act(() => {
    insert(C.newParagraph({ claim, pos: { x: w.x, y: w.y }, text, src, autoPlace: true }), secs[secs.length - 1].id, { kind: 'end' });
    C.assignIDs(S.doc);
  });
}

const imageURL = rel => host.imageURL(rel);

/** A figure that the shell has put into the vault: `rel` is its path relative to the document. */
function addFigureRef(r, w, src = '') { addBlock(`What ${r.name} shows`, `![${r.name}](${r.rel})`, w, src); }

function tableText(rows) {
  const line = r => '| ' + r.map(c => (c === '' ? ' ' : C.oneLine(c).replaceAll('|', '/'))).join(' | ') + ' |';
  const ls = rows.map(line);
  ls.splice(1, 0, '|' + '---|'.repeat(rows[0].length));
  return ls.join('\n');
}
function setTable(id, rows) {
  const p = paragraph(id);
  if (!p || !rows.length) return;
  p.text = tableText(rows);
}

/** The rows of a table on the clipboard: a Markdown table, or cells separated by tabs (a spreadsheet); null if it is neither. */
function tableFromText(t) {
  t = String(t || '').replace(/\r/g, '').trim();
  if (!t) return null;
  let rows;
  if (C.kind({ text: t }) === 'table') rows = C.tableRows({ text: t });
  else if (t.includes('\t')) rows = t.split('\n').map(l => l.split('\t').map(c => c.trim().replace(/^"(.*)"$/s, '$1')));
  if (!rows || !rows.length) return null;
  const cols = Math.max(...rows.map(x => x.length));
  return cols ? rows.map(x => x.concat(Array(cols - x.length).fill(''))) : null;
}

/** The absolute file paths in a text (`/home/me/x.png`, `~/x`; one with `{a,b}` stands for its folder): [{ a, b, path }]. */
function pathsIn(text) {
  const out = [];
  for (const m of String(text).matchAll(/(^|[\s(;,])((?:~|\/)\/?[^\s;()]*[^\s;(),.:])/g)) {
    const path = m[2];
    if (path.length < 3 || /^\/\//.test(path)) continue;
    out.push({ a: m.index + m[1].length, b: m.index + m[0].length, path });
  }
  return out;
}

/** Show a file in the file manager (its folder, or the nearest folder that exists when it is not there any more). */
function revealPath(path) {
  try {
    const fs = window.require('fs'), os = window.require('os'), pa = window.require('path'), { shell } = window.require('electron');
    let q = path.replace(/^~(?=\/|$)/, os.homedir());
    const br = q.indexOf('{');
    if (br >= 0) q = pa.dirname(q.slice(0, br) + 'x');   // a list of names: the folder they are in
    for (let c = q; ; c = pa.dirname(c)) {
      if (fs.existsSync(c)) { if (c === q && fs.statSync(c).isFile()) shell.showItemInFolder(c); else shell.openPath(c); return; }
      if (pa.dirname(c) === c) break;
    }
    setStatus('Not found: ' + path);
  } catch { setStatus('Could not open the file manager'); }
}

/** The source (free text, not in the paper) of a block: a small window to read, copy and edit it. */
function openSource(id) {
  const p0 = paragraph(id);
  if (!p0) return;
  closeMenu();
  const ta = h('textarea', { class: 'srcta', rows: 4, placeholder: 'Where does this come from? (not in the paper)', value: p0.src || '' });
  const back = h('div', { class: 'srcback' });
  const close = () => { if (!back.isConnected) return; back.remove(); change(() => { const p = paragraph(id); if (p) p.src = C.trimmed(p.src || ''); }); requestRender(); };
  // Not being edited, the text is shown short: links by their text, file paths by their name, clickable with Ctrl (the whole
  // text in the tooltip). A plain click shows the full text to edit or to copy from.
  const view = h('div', { class: 'srcview', title: 'Click to edit · Ctrl+click a link to open it' }), wrap = h('div', { class: 'srcwrap' }, view, ta);
  const edit = () => { wrap.classList.add('editing'); ta.focus(); };
  const paint = () => {
    const nodes = [];
    for (const x of Rich.spans(ta.value)) {
      if (x.link) { nodes.push(h('span', { class: 'srcl', title: 'Ctrl+click to open', data: { link: x.link, url: x.url ? '1' : '' } }, x.t)); continue; }
      let at = 0;
      for (const f of pathsIn(x.t)) {
        if (f.a > at) nodes.push(D.createTextNode(x.t.slice(at, f.a)));
        nodes.push(h('span', { class: 'srcl', title: 'Ctrl+click: show in the file manager\n' + f.path, data: { path: f.path } }, f.path.replace(/\/+$/, '').split('/').pop() || f.path));
        at = f.b;
      }
      if (at < x.t.length) nodes.push(D.createTextNode(x.t.slice(at)));
    }
    view.replaceChildren(...nodes);
  };
  ta.addEventListener('input', () => { change(() => { const p = paragraph(id); if (p) p.src = ta.value; }); paint(); });
  ta.addEventListener('blur', () => { if (ta.value) wrap.classList.remove('editing'); paint(); });
  view.addEventListener('click', e => {
    const hit = e.target.closest && e.target.closest('.srcl');
    if (hit && (e.ctrlKey || e.metaKey)) { if (hit.dataset.path) revealPath(hit.dataset.path); else openLink({ link: hit.dataset.link, url: !!hit.dataset.url }); return; }
    edit();
  });
  ta.addEventListener('click', e => {
    if (!(e.ctrlKey || e.metaKey) || ta.selectionStart !== ta.selectionEnd) return;
    const l = linkAtOffset(ta.value, ta.selectionStart), f = pathsIn(ta.value).find(x => ta.selectionStart >= x.a && ta.selectionStart <= x.b);
    if (l) openLink(l); else if (f) revealPath(f.path);
  });
  ta.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  suggestable(ta);
  paint();
  back.addEventListener('click', e => { e.stopPropagation(); if (e.target === back) close(); });
  back.append(h('div', { class: 'srcbox' },
    h('div', { class: 'header' }, 'Source (not in the paper)'), wrap,
    h('div', { class: 'srcbtns' },
      h('button', { onclick: () => { ta.select(); win().navigator.clipboard.writeText(ta.value); setStatus('Source copied'); } }, 'Copy'),
      h('button', { onclick: close }, 'Done'))));
  rootEl.append(back);
  if (!ta.value) edit();   // with a text it is shown short (links to click); a click edits it
}

/** A small mark on a block that has a source; a click opens it. */
const srcDot = p => (p.src ? h('button', { class: 'srcdot', title: [...p.src].slice(0, 200).join(''), onclick: ev => { ev.stopPropagation(); openSource(p.id); } }, 'ⓘ') : null);

/** Apply a structural table edit (add/delete row or column) as one undo step. */
function editTable(id, f) {
  const p = paragraph(id);
  if (!p) return;
  const rows = f(C.tableRows(p));
  act(() => setTable(id, rows));
}

function setCell(ref, v) {
  change(() => {
    const p = paragraph(ref.id);
    if (!p) return;
    let rows = C.tableRows(p);
    if (ref.r >= rows.length) return;
    const cols = Math.max(0, ...rows.map(r => r.length));
    rows = rows.map(r => r.concat(Array(Math.max(0, cols - r.length)).fill('')));
    rows[ref.r][ref.c] = v;
    setTable(ref.id, rows);
  });
}

function setEquation(id, v) {
  change(() => { const p = paragraph(id); if (p) p.text = '$$ ' + C.oneLine(v) + ' $$'; });
}

/** What a new block holds: an image, an equation or a table (menu items, for a block at world point `w`). */
const blockItems = w => [
  { label: 'Image…', action: async () => { try { const r = await host.pickImage(); if (r) addFigureRef(r, w); } catch { setStatus('Could not add the image'); } } },
  { label: 'Equation', action: () => addEquation(w) },
  { label: 'Table', action: () => addBlock('Table', '|   |   |\n|---|---|\n|   |   |\n|   |   |', w) },
];

/** Create a palette object at a map-local point (`ev`: the pointer event, where a menu opens). */
async function create(t, local, ev) {
  const w = toWorld(local);
  if (t === 'section') addSection(w);
  else if (t === 'subsection') {
    const s = findLast(S.doc.sections, q => contains(islandRect(q), w));
    if (s) addSubsection(s.id, w.y); else setStatus('Drop a subsection onto an island');
  } else if (t === 'claim') {
    const s = findLast(S.doc.sections, q => contains(islandRect(q), w));
    if (s) addClaim(s.id, w.y); else addIdea(w);
  } else if (t === 'block') {
    // a block is on the Map only until it is linked to a claim: then its marker stands in that claim's text
    const r = mapEl.getBoundingClientRect();
    showMenu(ev ? ev.clientX : r.left + local.x, ev ? ev.clientY : r.top + local.y, [{ header: 'New block' }, ...blockItems(w)]);
  }
}

/** The link that cites `key` (to its literature note), or null: a citation is a claim that says it with such a link, so that it is
 *  shown as a link in Obsidian's own style. */
const citeLink = key => (host.suggest && host.suggest.noteLink ? host.suggest.noteLink(key) : null);

/** Every citation in the text of the document becomes a claim with a marker (new ones are, as they are typed). */
function convertCitations() {
  let n = 0;
  act(() => { n = C.absorbCitesAll(S.doc, citeLink); });
  setStatus(n ? `${n} citation${n > 1 ? 's' : ''} in the text or in claims turned into claims with links to their literature notes` : 'Nothing to turn into claims or links');
}

function deleteOne(id) { S.selection = new Set([id]); deleteSelection(); }

// ---- selection ----

function select(id, shift) {
  if (shift) { if (S.selection.has(id)) S.selection.delete(id); else S.selection.add(id); }
  else S.selection = new Set([id]);
}

function selectAll() {
  S.selection = new Set([
    ...S.doc.sections.flatMap(s => [s.id, ...s.paragraphs.filter(p => !C.isMarker(p)).map(p => p.id)]),
    ...S.doc.unplaced.map(i => i.id),
  ]);
}

// ---- groups ----

/** The ids of a subsection that move with it on the Map: its heading and the cards and subsections inside (blocks float free). */
function subtreeIds(s, gid) {
  const i = s.paragraphs.findIndex(p => p.id === gid), e = C.endOfGroup(s, gid);
  return new Set(i < 0 ? [] : s.paragraphs.slice(i, e).filter(p => !C.isBlock(p) && !C.isText(p) && C.kind(p) !== 'groupEnd').map(p => p.id));
}

/** A dragged subsection lands: with everything in it (text, claims, nested subsections, figures) into another place of its
 *  island or another island. It takes the level that fits where it lands, the subsections inside it shift with it. */
function endSubDrag() {
  act(() => {
    const d = S.subDrag;
    S.subDrag = null;
    const loc = d && locate(d.id);
    if (!loc) return;
    const src = S.doc.sections[loc[0]], i = loc[1], head = src.paragraphs[i];
    const g = layout(src).groups.find(q => q.id === d.id);
    if (!g) return;
    const c = { x: g.head.x + g.head.w / 2 + d.offset.w, y: g.head.y + g.head.h / 2 + d.offset.h };
    const target = findLast(S.doc.sections, s => contains(inset(islandRect(s), -10), c));
    if (!target) return;
    const gone = new Set(src.paragraphs.slice(i, C.subtreeEnd(src, d.id)).map(p => p.id));
    const sl = slot(target.id, c.y, gone);
    const into = sl.kind === 'end' ? null : sl.group, parent = into ? paragraph(into) : null;
    const lvl = parent ? C.level(parent) + 1 : 2, delta = lvl - C.level(head);
    if (delta && !C.shiftLevels(src, i, delta)) { setStatus('That subsection is nested too deep to go there'); return; }
    const items = src.paragraphs.splice(i, C.subtreeEnd(src, d.id) - i);
    if (!items.some((p, k) => k && C.kind(p) === 'groupEnd' && C.level(p) === lvl)) items.push(C.newParagraph({ text: C.endMarker(lvl) }));
    C.normalizeGroups(src);
    insert(items, target.id, sl);
  });
}

/** The island index and paragraph indices of the selection, if it is 2+ claim cards of one island. */
function groupableSelection() {
  if (S.selection.size < 2) return null;
  const locs = [...S.selection].map(locate);
  if (locs.some(l => !l)) return null;
  const si = locs[0][0];
  if (!locs.every(l => l[0] === si && C.isCard(S.doc.sections[si].paragraphs[l[1]]))) return null;
  return [si, locs.map(l => l[1]).sort((a, b) => a - b)];
}
const canGroup = () => groupableSelection() !== null;

/** Ctrl+G: a new subsection at the first selected card, holding the selected cards in order. Inside a subsection it nests
 *  one level deeper (down to LaTeX's \subparagraph, level 5). */
function groupSelection() {
  const g = groupableSelection();
  if (!g) {
    if (S.selection.size) setStatus('Select two or more claims of one island to group them');
    return;
  }
  const [si, idxs] = g;
  const s0 = S.doc.sections[si], open = C.openAt(s0, idxs[0]), lvl = (open.length ? open[open.length - 1].level : 1) + 1;
  if (lvl > C.MAX_LEVEL) { setStatus('LaTeX has no deeper level than \\subparagraph'); return; }
  act(() => {
    const s = S.doc.sections[si], first = idxs[0];
    const moved = idxs.map(k => s.paragraphs[k]);
    for (const k of idxs.slice().reverse()) s.paragraphs.splice(k, 1);
    const heading = C.newParagraph({ text: '#'.repeat(lvl) + ' Untitled group' });
    // An end marker keeps what followed the first selected card out of the new subsection.
    s.paragraphs.splice(first, 0, heading, ...moved, C.newParagraph({ text: C.endMarker(lvl) }));
    C.normalizeGroups(s);
    S.editingGroup = heading.id;
    S.lastSection = s.id;
  });
}

/** Expand a claim into a subsection: the claim becomes the heading (its text the title; its id and links stay with it), with an empty card inside. At section level this makes a `##` subsection. */
function expandClaim(id) {
  const loc = locate(id);
  if (!loc) return;
  const s0 = S.doc.sections[loc[0]], p0 = s0.paragraphs[loc[1]];
  if (!C.isCard(p0)) return;
  const open = C.openAt(s0, loc[1]), lvl = (open.length ? open[open.length - 1].level : 1) + 1;
  if (lvl > C.MAX_LEVEL) { setStatus('LaTeX has no deeper level than \\subparagraph'); return; }
  act(() => {
    C.assignIDs(S.doc);
    const s = S.doc.sections[loc[0]], k = s.paragraphs.findIndex(q => q.id === id), p = s.paragraphs[k];
    const head = C.newParagraph({ text: '#'.repeat(lvl) + ' ' + C.oneLine(C.trimmed(p.claim) || 'Untitled'), cid: p.cid, needs: p.needs, claim: '' });
    // inside: an empty card, for the claims of the subsection (its text is the field of its heading in Prose)
    s.paragraphs.splice(k, 1, head, C.newParagraph(), C.newParagraph({ text: C.endMarker(lvl) }));
    C.normalizeGroups(s);
    S.selection = new Set();
    S.lastSection = s.id;
  });
}

/** Remove a subsection heading: what is in it stays, one level up (its own subsections move up too). The claim the
 *  heading came from is gone with it, and so are the links to that claim. */
function removeGroup(gid) {
  const loc = locate(gid);
  if (!loc) return;
  const s = S.doc.sections[loc[0]], pi = loc[1], head = s.paragraphs[pi];
  if (C.kind(head) !== 'group') return;
  const lvl = C.level(head), end = C.endOfGroup(s, gid);
  // what is nested in it moves up a level
  for (const q of s.paragraphs.slice(pi + 1, end)) if (C.isMarker(q)) C.withLevel(q, C.level(q) - 1);
  // the end marker that closed exactly this subsection has nothing to close any more
  const closing = s.paragraphs[end];
  if (closing && C.kind(closing) === 'groupEnd' && C.level(closing) === lvl) s.paragraphs.splice(end, 1);
  // without a heading what follows would join a subsection that is still open at this point: an end marker stops that
  if (C.openAt(s, pi).some(e => e.level >= lvl)) s.paragraphs[pi] = C.newParagraph({ text: C.endMarker(lvl) }); else s.paragraphs.splice(pi, 1);
  C.normalizeGroups(s);
  if (head.cid) dropRefs([head.cid]);
  if (S.editingGroup === gid) S.editingGroup = null;
}
/** Remove a subsection heading; its cards stay where they are, one level up. */
const ungroup = gid => act(() => removeGroup(gid));

/** Delete a subsection with everything in it (after asking, when it holds prose). */
function deleteSubsection(gid) {
  const loc = locate(gid);
  if (!loc) return;
  const s = S.doc.sections[loc[0]], i = loc[1], e = C.subtreeEnd(s, gid);
  const gone = s.paragraphs.slice(i, e);
  const prose = gone.filter(C.isText).length;
  if (prose && !win().confirm(`Delete this subsection with ${gone.filter(C.isCard).length} claims and ${prose} paragraph${prose > 1 ? 's' : ''} of text?`)) return;
  act(() => {
    s.paragraphs.splice(i, e - i);
    C.normalizeGroups(s);
    dropRefs(gone.map(q => q.cid));
  });
}

/** Ctrl+Shift+G: remove the innermost subsection that holds each selected card. */
function ungroupSelection() {
  const gids = [];
  for (const s of S.doc.sections) {
    const of = C.groupOf(s);
    s.paragraphs.forEach((p, k) => {
      // a selected subsection itself, or the innermost one that holds a selected card
      const g = S.selection.has(p.id) && C.kind(p) === 'group' ? p.id : S.selection.has(p.id) ? of[k] : null;
      if (g && !gids.includes(g)) gids.push(g);
    });
  }
  act(() => gids.forEach(removeGroup));
}

function renameGroup(gid, name) {
  const p = paragraph(gid);
  if (!p || C.groupName(p) === name) return;
  act(() => C.setGroupName(p, name));
}

/** Everything whose map rect intersects a world rect. */
function objectsIn(r) {
  const out = S.doc.sections.filter(s => intersects(islandRect(s), r)).map(s => s.id);
  for (const [id, f] of frames()) { const hp = paragraph(id); if (intersects(f, r) && !(hp && C.kind(hp) === 'group')) out.push(id); }
  return out;
}

/** Delete the selection; a section takes its claims with it, links touching removed claims go too. */
function deleteSelection() {
  if (!S.selection.size) return;
  // a selected subsection goes with everything in it (as a selected island does)
  const sel = new Set(S.selection);
  let prose = 0, claims = 0;
  for (const s of S.doc.sections) {
    if (sel.has(s.id)) continue;
    for (const p of [...s.paragraphs]) {
      if (!S.selection.has(p.id) || C.kind(p) !== 'group') continue;
      for (const q of s.paragraphs.slice(s.paragraphs.indexOf(p), C.subtreeEnd(s, p.id) ?? s.paragraphs.length)) {
        if (!sel.has(q.id) && C.isCard(q)) claims++;
        if (!sel.has(q.id) && C.isText(q)) prose++;
        sel.add(q.id);
      }
    }
  }
  if (prose && !win().confirm(`Delete this subsection with ${claims} claims and ${prose} paragraph${prose > 1 ? 's' : ''} of text?`)) return;
  act(() => {
    const gone = new Set();
    for (const s of S.doc.sections) if (sel.has(s.id)) { s.paragraphs.forEach(p => gone.add(p.cid)); gone.add(s.sid); }
    S.doc.sections = S.doc.sections.filter(s => !sel.has(s.id));
    for (const s of S.doc.sections) {
      for (const p of s.paragraphs) if (sel.has(p.id)) gone.add(p.cid);
      s.paragraphs = s.paragraphs.filter(p => !sel.has(p.id));
      C.normalizeGroups(s);
    }
    for (const i of S.doc.unplaced) if (sel.has(i.id)) gone.add(i.cid);
    S.doc.unplaced = S.doc.unplaced.filter(i => !sel.has(i.id));
    dropRefs([...gone]);
  });
  S.selection = new Set();
}

/** Remove `needs` and note links that point at ids that are gone. */
function dropRefs(list) {
  const gone = new Set(list.filter(Boolean));
  C.removeMarkers(S.doc, gone);
  for (const s of S.doc.sections) for (const p of s.paragraphs) {
    if (p.needs.some(n => gone.has(n))) p.needs = p.needs.filter(n => !gone.has(n));
  }
  for (const i of S.doc.unplaced) if (C.tosOf(i).some(x => gone.has(x))) i.to = C.tosOf(i).filter(x => !gone.has(x)).join(',');
}

/** Islands, blocks and ideas in the selection move; claims move only with their island. */
function endGroupDrag() {
  const g = S.groupDrag;
  if (!g) return;
  act(() => {
    const add = p => (p ? { x: p.x + g.w, y: p.y + g.h } : p);
    for (const s of S.doc.sections) {
      if (S.selection.has(s.id)) s.island = add(s.island);
      for (const p of s.paragraphs) if (C.isBlock(p) && S.selection.has(p.id)) p.pos = add(p.pos);
    }
    for (const i of S.doc.unplaced) if (S.selection.has(i.id)) i.pos = add(i.pos);
    S.groupDrag = null;
  });
}

function endResize() {
  const d = S.resizeDrag;
  if (!d) return;
  act(() => {
    const p = paragraph(d.id);
    if (p) p.w = Math.round(blockWidth(p));
    S.resizeDrag = null;
  });
}

// ---- links ----

/** `to` now needs `from`. A new block follows the first placed claim or block linked to it into
 *  its section. From a note, `to` is the claim, block or section (island) the note points at. */
function addLink(from, to) {
  const note = idea(from);
  if (note) {
    act(() => {
      C.assignIDs(S.doc);
      const target = paragraph(to)?.cid || section(to)?.sid || '';
      if (target && !C.tosOf(note).includes(target)) note.to = [...C.tosOf(note), target].join(',');
    });
    return;
  }
  act(() => {
    C.assignIDs(S.doc);
    const src = paragraph(from), dst = paragraph(to);
    if (from === to || !src || !dst) return;
    if (!dst.needs.includes(src.cid)) dst.needs.push(src.cid);
    const fs = S.doc.sections[locate(from)[0]].id, ts = S.doc.sections[locate(to)[0]].id;
    // A block still waiting for its first link has no section of its own to share.
    if (src.autoPlace && !dst.autoPlace) move(from, ts);
    if (dst.autoPlace && !src.autoPlace) move(to, fs);
  });
}

/** The note's link to one target (the id of a claim or an island on the Map), or all of them. */
function removeNoteLink(id, dst) {
  const n = idea(id);
  if (!n) return;
  const t = dst ? paragraph(dst)?.cid || section(dst)?.sid : '';
  act(() => { n.to = t ? C.tosOf(n).filter(x => x !== t).join(',') : ''; });
}
function removeNeed(cid, id) { const p = paragraph(id); if (p) act(() => { p.needs = p.needs.filter(n => n !== cid); }); }
function removeLink(k) {
  const src = paragraph(k.src);
  if (src) removeNeed(src.cid, k.dst); else removeNoteLink(k.src, k.dst);
  S.selectedLink = null;
}

/** Every drawable dependency link, colored by the source island. */
function links() {
  const byCid = new Map();
  let order = 0;
  S.doc.sections.forEach((s, i) => {
    for (const p of s.paragraphs) if (p.cid) byCid.set(p.cid, { id: p.id, order: order++, hue: C.isBlock(p) ? BLOCK_HUE : hue(i) });
  });
  const r = [];
  for (const s of S.doc.sections) for (const p of s.paragraphs) for (const n of p.needs) {
    const src = byCid.get(n), dst = byCid.get(p.cid);
    if (!src || !dst || src.id === p.id) continue;
    r.push({ src: src.id, dst: p.id, hue: src.hue, backwards: src.order > dst.order, note: false });
  }
  // Note links run from the note to its claim, block or island, in a thin neutral line.
  const sids = new Map();
  for (const s of S.doc.sections) if (!sids.has(s.sid)) sids.set(s.sid, s.id);
  for (const n of S.doc.unplaced) {
    for (const to of C.tosOf(n)) {
      const dst = byCid.get(to)?.id ?? sids.get(to);
      if (dst) r.push({ src: n.id, dst, hue: NOTE_HUE, backwards: false, note: true });
    }
  }
  return r;
}

/** World frame of a link end: a card, block or note, or a whole island (a note linked to a section). */
function endFrame(id, fr) {
  if (fr.has(id)) return fr.get(id);
  const s = section(id);
  return s ? islandRect(s) : null;
}

/** The card under a world point. */
function cardAt(w) {
  for (const [id, f] of frames()) if (contains(f, w)) return id;
  return null;
}

/** Bezier control points of the noodle from card `a` to card `b`: leave toward the
 *  target's side; cards in one column loop out to the right. A link starts and ends at the port (the dot on a card's right
 *  edge, which covers the wire's end); `g` is the gap at a card's left edge, where there is no port. */
function noodleControls(a, b, g) {
  const aMax = a.x + a.w, bMax = b.x + b.w;
  if (b.x > aMax + 20) {
    const p0 = { x: aMax, y: midY(a) }, p3 = { x: b.x - g, y: midY(b) };
    const dx = Math.max(50, (p3.x - p0.x) * 0.5);
    return [p0, { x: p0.x + dx, y: p0.y }, { x: p3.x - dx, y: p3.y }, p3];
  } else if (bMax < a.x - 20) {
    const p0 = { x: a.x - g, y: midY(a) }, p3 = { x: bMax, y: midY(b) };
    const dx = Math.max(50, (p0.x - p3.x) * 0.5);
    return [p0, { x: p0.x - dx, y: p0.y }, { x: p3.x + dx, y: p3.y }, p3];
  }
  const p0 = { x: aMax, y: midY(a) }, p3 = { x: bMax, y: midY(b) };
  const x = Math.max(p0.x, p3.x) + 45 + Math.abs(p3.y - p0.y) * 0.3;
  return [p0, { x, y: p0.y }, { x, y: p3.y }, p3];
}

// ---- sections ----

/** A new, empty subsection at a slot of an island (`y`: the drop height, else the end of the island). One level below the
 *  subsection it lands in; its name is in edit mode. */
function addSubsection(sid, y, group) {
  const s = section(sid);
  if (!s) return;
  const sl = group ? { kind: 'endOfGroup', group } : y == null ? { kind: 'end' } : slot(sid, y, null);
  const into = sl.kind === 'end' ? null : sl.group, parent = into ? paragraph(into) : null;
  const lvl = (parent ? C.level(parent) : 1) + 1;
  if (lvl > C.MAX_LEVEL) { setStatus('LaTeX has no deeper level than \\subparagraph'); return; }
  act(() => {
    const heading = C.newParagraph({ text: '#'.repeat(lvl) + ' Untitled subsection' });
    insert(heading, sid, sl);
    const k = s.paragraphs.findIndex(q => q.id === heading.id);
    s.paragraphs.splice(k + 1, 0, C.newParagraph({ text: C.endMarker(lvl) }));   // what follows stays outside of it
    C.normalizeGroups(s);
    S.editingGroup = heading.id;
    S.lastSection = sid;
  });
}

/** A new claim at the end of subsection `gid`. */
function addClaimIn(sid, gid) {
  if (!section(sid)) return;
  act(() => {
    const p = C.newParagraph({ claim: 'New claim' });
    insert(p, sid, { kind: 'endOfGroup', group: gid });
    C.assignIDs(S.doc);
    S.editing = p.id;
    S.lastSection = sid;
  });
}

/** Prose: a new claim with its paragraph, after paragraph `afterId` or at the end of the section. The claim field has the focus. */
function addProseClaim(sid, afterId) {
  const s = section(sid);
  if (!s) return;
  act(() => {
    const p = C.newParagraph(), k = afterId ? s.paragraphs.findIndex(q => q.id === afterId) : -1;
    if (k < 0 || k + 1 >= s.paragraphs.length) insert(p, sid, { kind: 'end' });
    else insert(p, sid, { kind: 'before', id: s.paragraphs[k + 1].id, group: C.groupOf(s)[k] });
    S.focusClaim = p.id;
    S.lastSection = sid;
  });
}

/** Prose: move a claim (with its paragraph) one place up or down. It passes subsection headings and ends (so it moves in and out
 *  of a subsection), and at the edge of a section goes on into the neighbouring one. What is switched off is skipped. */
function moveProseClaim(id, dir) {
  const loc = locate(id);
  if (!loc) return;
  const pl = C.plan(S.doc), secs = S.doc.sections;
  act(() => {
    const [si, pi] = loc, from = secs[si].paragraphs;
    const [p] = from.splice(pi, 1);
    let s = si, k = pi + dir;
    for (;;) {
      const ps = secs[s].paragraphs;
      if (k >= 0 && k <= ps.length) {
        const nb = ps[dir < 0 ? k : k - 1];
        if (nb && pl.hidden.has(nb.id) && C.kind(nb) !== 'groupEnd') { k += dir; continue; }
        break;
      }
      s += dir;
      while (secs[s] && pl.secOff.has(secs[s].id)) s += dir;
      if (!secs[s]) { s -= dir; k = dir < 0 ? 0 : secs[s].paragraphs.length; break; }
      k = dir < 0 ? secs[s].paragraphs.length : 0;
      break;
    }
    secs[s].paragraphs.splice(Math.max(0, Math.min(k, secs[s].paragraphs.length)), 0, p);
    S.lastSection = secs[s].id;
  });
}

/** Prose: a new section after the last one. Its title has the focus. */
function addProseSection() {
  act(() => {
    const s = C.newSection('Untitled', null);
    S.doc.sections.push(s);
    autoLayout();
    S.focusSection = s.id;
    S.lastSection = s.id;
  });
}

function addSection(w) {
  act(() => {
    const s = C.newSection('Untitled', { x: w.x - L.islandW / 2, y: w.y - 20 });
    S.doc.sections.push(s);
    S.editingTitle = s.id;
    S.lastSection = s.id;
  });
}

function rename(sid, title) {
  const s = section(sid);
  if (!s || s.title === title) return;
  act(() => { s.title = title; });
}


// ======================================================================================
// UI
// ======================================================================================

/** Pointer drag with a movement threshold. The innermost element that starts a drag wins. */
function drag(el, o) {
  el.addEventListener('pointerdown', e => {
    if (e.button !== 0 || (o.filter && !o.filter(e))) return;
    e.stopPropagation();
    if (o.down) o.down(e);
    const x0 = e.clientX, y0 = e.clientY, thr = o.threshold ?? 3, tgt = e.target, W = win();
    let moved = false;
    const mv = ev => {
      const dx = ev.clientX - x0, dy = ev.clientY - y0;
      if (!moved) { if (Math.hypot(dx, dy) <= thr) return; moved = true; }
      if (o.move) o.move(ev, dx, dy);
    };
    const up = ev => {
      W.removeEventListener('pointermove', mv);
      W.removeEventListener('pointerup', up);
      W.removeEventListener('pointercancel', up);
      if (moved) { if (o.end) o.end(ev); } else if (ev.type === 'pointerup' && o.click) o.click(ev, tgt);
    };
    W.addEventListener('pointermove', mv);
    W.addEventListener('pointerup', up);
    W.addEventListener('pointercancel', up);
  });
}

let lastTap = { key: '', t: 0 };
function isDoubleTap(key) {
  const now = Date.now(), dbl = lastTap.key === key && now - lastTap.t < 450;
  lastTap = dbl ? { key: '', t: 0 } : { key, t: now };
  return dbl;
}

const FIELD_SIZING = win().CSS.supports('field-sizing', 'content');
function autosize(ta) {
  if (FIELD_SIZING || ta.tagName !== 'TEXTAREA') return;
  ta.style.height = 'auto';
  ta.style.height = ta.scrollHeight + 'px';
}
const autosizeAll = () => shadow.querySelectorAll('textarea').forEach(autosize);


// ---- rendering ----

let renderQueued = false, rendering = false;
function requestRender() {
  if (renderQueued || destroyed) return;
  renderQueued = true;
  queueMicrotask(() => { renderQueued = false; if (!destroyed) render(); });
}

/** Where a caret at `pos` of the text `a` is in the text `b` that came from it by changes made elsewhere (a merge): a change before
 *  it moves it, one behind it does not. Where the changes lie on both sides, the text before the caret is looked for. */
function mapCaret(a, b, pos) {
  if (typeof a !== 'string' || typeof b !== 'string' || a === b || pos == null) return pos;
  const m = Math.min(a.length, b.length);
  let p = 0; while (p < m && a[p] === b[p]) p++;
  let q = 0; while (q < m - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
  if (pos <= p) return pos;
  if (pos >= a.length - q) return pos + (b.length - a.length);
  const ctx = a.slice(Math.max(0, pos - 24), pos);
  let best = -1;
  for (let i = b.indexOf(ctx); i >= 0; i = b.indexOf(ctx, i + 1)) if (best < 0 || Math.abs(i + ctx.length - pos) < Math.abs(best - pos)) best = i + ctx.length;
  return best >= 0 ? best : Math.min(pos, b.length);
}
const restoreSelection = (el, sv) => { try { el.setSelectionRange(mapCaret(sv.v, el.value, sv.s), mapCaret(sv.v, el.value, sv.e)); } catch { /* not a text field */ } };

function render() {
  const a = shadow.activeElement;
  const saved = a && a.dataset && a.dataset.key ? { key: a.dataset.key, s: a.selectionStart, e: a.selectionEnd, v: a.value } : null;
  rendering = true;
  try {
    renderToolbar();
    renderOverlay();
    const main = shadow.getElementById('main');
    if (S.level === 'map') renderMap(main);
    else if (S.level === 'latex') renderLatex(main);
    else if (S.level === 'pdf') renderPdf(main);
    else renderProse(main);
  } finally {
    rendering = false;
  }
  autosizeAll();
  if (S.level === 'map') layoutMap();
  // Keyboard focus follows the editing state. A field that survives a redraw keeps its caret.
  const f = shadow.querySelector('[data-autofocus]');
  if (f) {
    f.focus({ preventScroll: S.level === 'map' });
    try {
      if (saved && saved.key === f.dataset.key) restoreSelection(f, saved);
      else if (f.dataset.autofocus === 'end') f.setSelectionRange(f.value.length, f.value.length);
      else f.select();
    } catch {}
  } else if (saved && shadow.activeElement !== a) {
    const n = shadow.querySelector(`[data-key="${CSS.escape(saved.key)}"]`);
    if (n) { n.focus({ preventScroll: true }); restoreSelection(n, saved); }
  }
  S.focusParagraph = null; S.focusClaim = null; S.focusSection = null;
  S.fade = false;
}

function renderStatus() {
  shadow.querySelectorAll('.status-text').forEach(el => { el.textContent = S.status; });
}

function zoomKey(f) { if (S.level === 'map') { zoomBy(f); layoutMap(); } }
function fitKey() { if (S.level === 'map') { fitAll(); layoutMap(); } }

// ---- menus ----

let openMenus = [];
function closeMenu(level = 0) {
  while (openMenus.length > level) openMenus.pop().remove();
}

/** A menu at a screen point. Items: {label, action, key, disabled, danger, submenu}, {sep}, {header}. */
function showMenu(x, y, items, level = 0, anchor = null) {
  closeMenu(level);
  const rr = rootEl.getBoundingClientRect();
  const m = h('div', { class: 'menu' });
  for (const it of items) {
    if (it.sep) { m.append(h('div', { class: 'sep' })); continue; }
    if (it.header != null) { m.append(h('div', { class: 'header' }, it.header)); continue; }
    if (it.node) { m.append(it.node); continue; }   // a row of its own controls; clicks in it keep the menu open
    const el = h('div', { class: 'item' + (it.disabled ? ' disabled' : '') + (it.danger ? ' danger' : '') },
      h('span', { class: 'label' }, it.label), (it.submenu || it.key) && h('span', { class: 'key' }, it.submenu ? '▸' : it.key));
    el.addEventListener('mouseenter', () => {
      m.querySelectorAll('.item.open').forEach(o => o.classList.remove('open'));
      if (it.submenu && !it.disabled) {
        const r = el.getBoundingClientRect();
        el.classList.add('open');
        showMenu(r.right - 2, r.top - 6, it.submenu, level + 1, r);
      } else closeMenu(level + 1);
    });
    el.addEventListener('click', () => {
      if (it.disabled || it.submenu || !it.action) return;
      closeMenu();
      it.action();
    });
    m.append(el);
  }
  m.addEventListener('mousedown', e => e.preventDefault());   // keeps the focus where it is
  m.addEventListener('contextmenu', e => e.preventDefault());
  rootEl.append(m);
  const w = m.offsetWidth, ht = m.offsetHeight;
  if (x - rr.left + w > rr.width - 4) x = anchor ? Math.max(rr.left + 4, anchor.left - w + 2) : Math.max(rr.left + 4, rr.right - w - 4);
  if (y - rr.top + ht > rr.height - 4) y = Math.max(rr.top + 4, rr.bottom - ht - 4);
  m.style.left = (x - rr.left) + 'px';
  m.style.top = (y - rr.top) + 'px';
  openMenus.push(m);
}

// ---- toolbar ----

function renderToolbar() {
  const center = h('div', { class: 'seg' });
  for (const [l, name] of [['map', 'Map'], ['prose', 'Prose'], ['latex', 'LaTeX'], ['pdf', 'PDF']]) {
    center.append(h('button', { class: S.level === l ? 'on' : '', onclick: () => setLevelInternal(l) }, name));
  }
  const right = h('div', { class: 'right' }, h('span', { class: 'status status-text' }, S.status));
  if (S.level === 'map') right.append(h('button', { class: 'tb', title: 'Fit all', onclick: fitKey }, icon(ICONS.fit)));
  shadow.getElementById('toolbar').replaceChildren(h('div', { class: 'left' }), center, right);
}

// ---- conflicts between this document and changes made elsewhere ----

/** A line of the document for the conflict dialog: comment brackets gone, the id and link fields dimmed. */
function conflictLine(l) {
  const m = l.match(/^\s*<!--\s*claim:\s*(.*?)(?:\s\|\s((?:id|needs|pos|w)=[^|]*?))?\s*-->\s*$/);
  if (m) return h('div', { class: 'cl' }, m[1] || '(no claim text)', m[2] && h('span', { class: 'meta' }, '  ' + m[2]));
  const c = l.match(/^\s*<!--\s*(.*?)\s*-->\s*$/);
  return h('div', { class: 'cl' }, c ? c[1] : l || '\u00a0');
}

function renderOverlay() {
  const el = shadow.getElementById('overlay');
  if (!S.conflict) { el.hidden = true; el.replaceChildren(); return; }
  el.replaceChildren(conflictCard(S.conflict));
  el.hidden = false;
}

function conflictCard(c) {
  const conflicts = c.segments.filter(s => s.type === 'conflict'), chosen = conflicts.filter(s => s.choice).length;
  const card = h('div', { class: 'ov-card wide' }, h('h2', {}, 'Changed in two places'),
    h('div', { class: 'p-text faint' }, 'The file was changed elsewhere, on lines you changed here too. Choose what to keep.'));
  const choose = (s, v) => { s.choice = v; renderOverlay(); };
  const pick = (s, v, label) => h('button', { class: 'p-seg' + (s.choice === v ? ' on' : ''), onclick: () => choose(s, v) }, label);
  for (const s of conflicts) {
    const where = [s.heading, s.claim].filter(Boolean).join(' › ');
    const col = (v, label, ls) => {
      const d = h('div', { class: 'cf-col' + (s.choice === v || s.choice === 'both' ? ' on' : '') },
        h('div', { class: 'cf-label' }, label), h('div', { class: 'cf-lines' }, ls.length ? ls.map(conflictLine) : h('div', { class: 'cl meta' }, '(nothing)')));
      d.addEventListener('click', () => choose(s, v));
      return d;
    };
    card.append(h('div', { class: 'cf' }, where && h('div', { class: 'cf-ctx' }, where),
      h('div', { class: 'cf-cols' }, col('ours', 'Mine', s.ours), col('theirs', 'Theirs', s.theirs)),
      h('div', { class: 'p-segs' }, pick(s, 'ours', 'Mine'), pick(s, 'theirs', 'Theirs'), pick(s, 'both', 'Both'))));
  }
  card.append(h('div', { class: 'ov-foot' },
    h('div', { class: 'p-row' }, h('button', { class: 'p-btn', onclick: () => chooseAll('ours') }, 'All mine'),
      h('button', { class: 'p-btn', onclick: () => chooseAll('theirs') }, 'All theirs')),
    h('span', { class: 'faint' }, `${chosen} of ${conflicts.length} chosen`),
    h('button', { class: 'p-btn primary', disabled: chosen < conflicts.length, onclick: resolveConflicts }, 'Apply')));
  return card;
}

// ---- map ----

let mapEl = null, worldA, worldB, noodleSvg, ghostEl, marqueeEl, stripEl, resizeObs = null, observed = new WeakSet();
const cardEls = new Map(), islandEls = new Map(), regionEls = new Map();

const local = e => { const r = mapEl.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

function mini(kind) {
  if (kind === 'section') return h('div', { class: 'mini section' }, h('i'), h('i'), h('i'));
  if (kind === 'claim') return h('div', { class: 'mini claim' }, h('i'));
  if (kind === 'subsection') return h('div', { class: 'mini subsection' }, h('i'));
  return h('div', { class: 'mini ' + kind }, icon(ICONS[kind], 14));
}

function buildStrip() {
  stripEl = h('div', { class: 'strip' });
  for (const t of ['section', 'subsection', 'claim', 'block']) {
    const name = t === 'block' ? 'Block (image, equation or table)' : t[0].toUpperCase() + t.slice(1);
    const b = h('div', { class: 'tpl', title: t === 'block' ? `${name}: drag onto the map, or click to add at the center` : `${name}: drag onto the map` }, icon(ICONS[t]));
    drag(b, {
      threshold: 4,
      move: ev => { S.templateDrag = { kind: t, x: ev.clientX, y: ev.clientY }; layoutMap(); },
      end: ev => {
        S.templateDrag = null;
        const p = local(ev), sr = stripEl.getBoundingClientRect();
        const overStrip = ev.clientX >= sr.left && ev.clientX <= sr.right && ev.clientY >= sr.top && ev.clientY <= sr.bottom;
        if (!overStrip && p.x >= 0 && p.y >= 0 && p.x <= S.viewport.w && p.y <= S.viewport.h) create(t, p, ev);
        layoutMap();
      },
      click: ev => { if (t === 'block') create(t, { x: S.viewport.w / 2, y: S.viewport.h / 2 }, ev); },
    });
    stripEl.append(b);
  }
  stripEl.addEventListener('pointerdown', e => e.stopPropagation());
  stripEl.addEventListener('dblclick', e => e.stopPropagation());
  return stripEl;
}

function buildMap(main) {
  worldA = h('div', { class: 'world' });
  worldB = h('div', { class: 'world' });
  noodleSvg = sv('svg', { id: 'noodles' });
  ghostEl = h('div', { class: 'ghost', style: { display: 'none' } });
  marqueeEl = h('div', { class: 'marquee', style: { display: 'none' } });
  mapEl = h('div', { id: 'map', class: S.fade ? 'fade' : '' }, worldA, noodleSvg, worldB, buildStrip(), ghostEl, marqueeEl);

  // Scroll pans, pinch or Ctrl+scroll zooms around the pointer.
  mapEl.addEventListener('wheel', e => {
    e.preventDefault();
    if (e.target.closest('.strip')) return;
    const k = e.deltaMode === 1 ? 16 : 1;
    if (e.ctrlKey || e.metaKey) {
      const dy = Math.max(-25, Math.min(25, e.deltaY * k));   // a mouse wheel notch is far larger than a pinch step
      zoomBy(Math.exp(-dy * 0.01), local(e));
    } else {
      S.pan = { x: S.pan.x - e.deltaX * k, y: S.pan.y - e.deltaY * k };
    }
    layoutMap();
  }, { passive: false });

  // Runs before any card or island handler: a click that is not on a card ends link mode
  // (a note in link mode can point at a whole island) and deselects the selected noodle.
  mapEl.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('.strip')) return;
    const onHit = e.target.classList && e.target.classList.contains('hit');
    if (S.selectedLink && !onHit) { S.selectedLink = null; layoutMap(); }
    if (S.linkingFrom && !e.target.closest('.card')) {
      const from = S.linkingFrom;
      S.linkingFrom = null; S.linkPointer = null;
      if (!onHit) {
        const w = toWorld(local(e));
        const s = findLast(S.doc.sections, q => contains(islandRect(q), w));
        if (s) addLink(from, s.id);
        e.stopPropagation();
      }
      layoutMap();
    }
  }, true);

  // Water: a drag pans, Shift+drag draws a marquee, a click clears the selection.
  let panStart = null, marqueeStart = null;
  drag(mapEl, {
    threshold: 2,
    filter: e => e.target === mapEl,
    down: e => { if (!e.shiftKey && S.selection.size) { S.selection = new Set(); layoutMap(); } panStart = null; marqueeStart = e.shiftKey ? local(e) : null; },
    move: (ev, dx, dy) => {
      if (marqueeStart) {
        const p = local(ev), m = marqueeStart;
        S.marquee = rect(Math.min(m.x, p.x), Math.min(m.y, p.y), Math.abs(p.x - m.x), Math.abs(p.y - m.y));
      } else {
        if (!panStart) panStart = { x: S.pan.x, y: S.pan.y };
        S.pan = { x: panStart.x + dx, y: panStart.y + dy };
      }
      layoutMap();
    },
    end: () => {
      if (S.marquee) {
        const r = S.marquee, a = toWorld({ x: r.x, y: r.y }), b = toWorld({ x: r.x + r.w, y: r.y + r.h });
        for (const id of objectsIn(rect(a.x, a.y, b.x - a.x, b.y - a.y))) S.selection.add(id);
      }
      S.marquee = null; marqueeStart = null; panStart = null;
      layoutMap();
    },
  });

  mapEl.addEventListener('dblclick', e => {
    if (e.target !== mapEl) return;
    const w = toWorld(local(e));
    if (e.altKey) addSection(w); else addIdea(w);
  });

  mapEl.addEventListener('contextmenu', e => {
    if (isTextTarget(e.target)) return;
    e.preventDefault();
    if (e.target !== mapEl) return;
    const w = toWorld(local(e));
    showMenu(e.clientX, e.clientY, [
      { label: 'New Section Here', action: () => addSection(w) },
      { label: 'New Note Here', action: () => addIdea(w) },
      { label: 'New Block Here', submenu: blockItems(w) },
      { sep: true },
      { label: 'Turn Citations in the Text into Claims', action: convertCitations },
    ]);
  });

  mapEl.addEventListener('pointermove', e => {
    S.pointerWorld = toWorld(local(e));
    if (S.linkingFrom) { S.linkPointer = toWorld(local(e)); layoutMap(); }
  });

  // Image files dropped from the file manager become figures.
  mapEl.addEventListener('dragover', e => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
  mapEl.addEventListener('drop', e => {
    e.preventDefault();
    const w = toWorld(local(e));
    const files = [...e.dataTransfer.files].filter(f => FIGURE_EXT.includes(ext(f.name)));
    if (files.length) host.importImages(files).then(rs => rs.forEach((r, k) => addFigureRef(r, { x: w.x + k * 30, y: w.y + k * 30 }, (files[k] && (filePath(files[k]) || files[k].name)) || '')))
      .catch(() => setStatus('Could not add the image'));
  });

  main.replaceChildren(mapEl);
  if (resizeObs) resizeObs.disconnect();
  observed = new WeakSet();
  resizeObs = new (win().ResizeObserver)(() => { if (mapEl && mapEl.isConnected && !rendering && !destroyed) layoutMap(); });
  resizeObs.observe(mapEl);
}

// ---- the switch of a block: in the paper or not ----

let mapPlan = null;   // what the paper shows (core.js `plan`), made at every render of the Map

/** The id the front matter keeps a block under: the island's `s…`, or the free-floating block's `c…`. */
function switchId(id, create) {
  if (create) C.assignIDs(S.doc);   // an island or block that has no id yet gets one, to be kept under
  const s = section(id);
  if (s) return s.sid;
  const p = paragraph(id);
  return p ? p.cid : '';
}
const isOn = id => { const k = switchId(id); return !k || !C.inactiveIds(S.doc).has(k); };

/** Put an island or a free-floating block into the paper, or leave it out (Prose and LaTeX do not show it). */
function setOn(id, on) {
  act(() => {
    const k = switchId(id, true);
    if (!k) return;
    const off = C.inactiveIds(S.doc);
    if (on) off.delete(k); else off.add(k);
    // only ids that are there still
    const live = new Set([...S.doc.sections.flatMap(s => [s.sid, ...s.paragraphs.map(p => p.cid)])]);
    Latex.setFront(S.doc, 'inactive', [...off].filter(x => live.has(x)).join(', '));
  });
}

/** The switch of an island or block. */
function switchEl(id) {
  const on = isOn(id);
  const b = h('button', { class: 'bsw' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(on),
    title: on ? 'In the paper. Click to leave it out of Prose and LaTeX (claims that a claim in the paper needs stay, below it).' : 'Not in the paper. Click to put it back.' }, h('i'));
  b.addEventListener('click', e => { e.stopPropagation(); setOn(id, !isOn(id)); });
  b.addEventListener('dblclick', e => e.stopPropagation());
  return b;
}

function renderMap(main) {
  mapPlan = C.plan(S.doc);
  if (!mapEl || !mapEl.isConnected) buildMap(main);
  cardEls.clear(); islandEls.clear(); regionEls.clear();
  worldA.replaceChildren(...S.doc.sections.map((s, i) => islandEl(s, i)));
  const cards = [];
  S.doc.sections.forEach((s, i) => {
    for (const p of s.paragraphs) if (!C.isMarker(p) && !C.isText(p)) cards.push(cardEl(p.id, p.claim, C.isBlock(p) ? BLOCK_HUE : hue(i), p));
  });
  for (const it of S.doc.unplaced) cards.push(cardEl(it.id, it.text, IDEA_HUE, null));
  // a block whose marker stands in no text is on the Map only (it is in the paper once it is linked to a claim)
  const placed = new Set(S.doc.sections.flatMap(s => s.paragraphs.filter(C.isText).flatMap(p => C.markersIn(p.text))));
  for (const el of cards) {
    const p = el.classList.contains('block') ? paragraph(el.dataset.id) : null;
    if (p && !placed.has(p.cid)) { el.classList.add('loose'); el.title = 'Not in the paper: link it to a claim to place it in that claim\'s text'; }
  }
  worldB.replaceChildren(...cards);
}

function islandEl(s, i) {
  const id = s.id;
  const el = h('div', { class: 'island', data: { id }, style: { '--hue': hue(i) } });
  const head = h('div', { class: 'head' });
  if (S.editingTitle === id) {
    const inp = h('input', { value: s.title, placeholder: 'Section title', data: { key: 'title:' + id, autofocus: '' } });
    const commit = () => {
      if (S.editingTitle !== id) return;
      S.editingTitle = null;
      rename(id, C.trimmed(inp.value) || 'Untitled');
      requestRender();
    };
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      if (e.key === 'Escape') { e.preventDefault(); S.editingTitle = null; requestRender(); }
    });
    inp.addEventListener('blur', () => { if (!rendering) commit(); });
    head.append(inp);
  } else {
    head.append(h('div', { class: 'title', title: 'Double-click to rename' }, s.title || 'Untitled'));
  }
  head.append(switchEl(id));
  if (mapPlan && mapPlan.secOff.has(id)) el.classList.add('off');
  el.append(head);
  for (const p of s.paragraphs) {
    if (C.kind(p) !== 'group') continue;
    const gid = p.id, region = h('div', { class: 'region', style: { '--level': C.level(p) } });
    if (S.editingGroup === gid) {
      const inp = h('input', { value: C.groupName(p), placeholder: 'Group name', data: { key: 'group:' + gid, autofocus: '' } });
      const commit = () => {
        if (S.editingGroup !== gid) return;
        S.editingGroup = null;
        renameGroup(gid, C.trimmed(inp.value) || 'Untitled group');
        requestRender();
      };
      inp.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); commit(); }
        if (e.key === 'Escape') { e.preventDefault(); S.editingGroup = null; requestRender(); }
      });
      inp.addEventListener('blur', () => { if (!rendering) commit(); });
      region.append(inp);
    } else {
      const label = h('div', { class: 'glabel', title: (p.claim ? p.claim + '\n' : '') + 'Click to select, double-click to rename, right-click for more', data: { gid } }, C.groupName(p) || 'Untitled group');
      label.addEventListener('contextmenu', e => {
        e.preventDefault(); e.stopPropagation();
        showMenu(e.clientX, e.clientY, [
          { label: 'Rename Subsection', action: () => { S.editingGroup = gid; requestRender(); } },
          { label: 'Remove Subsection (keep contents)', action: () => ungroup(gid) },
          { label: 'Delete Subsection with Contents', danger: true, action: () => deleteSubsection(gid) },
        ]);
      });
      // dragged by its label: the subsection moves with everything in it (the cards follow, as the card of an island does)
      drag(label, {
        threshold: 3,
        move: (ev, dx, dy) => {
          const sec = S.doc.sections.find(q => q.paragraphs.some(x => x.id === gid));
          if (!sec) return;
          if (!S.subDrag) S.subDrag = { id: gid, ids: subtreeIds(sec, gid), offset: ZERO };
          S.subDrag.offset = { w: dx / S.zoom, h: dy / S.zoom };
          S.lastSection = sec.id;
          layoutMap();
        },
        end: () => endSubDrag(),
        click: ev => {
          if (isDoubleTap('group:' + gid)) { S.editingGroup = gid; requestRender(); return; }
          select(gid, ev.shiftKey);
          layoutMap();
        },
      });
      region.append(label);
    }
    if (S.editingGroup !== gid) {
      const lvl = C.level(p);
      region.append(h('div', { class: 'gtools' },
        h('button', { title: 'Add a claim to this subsection', onclick: () => addClaimIn(id, gid) }, '+'),
        lvl < C.MAX_LEVEL && h('button', { title: 'Add a subsection inside this one', onclick: () => addSubsection(id, null, gid) }, '⊞')));
    }
    regionEls.set(gid, region);
    el.append(region);
  }
  const add = h('button', { class: 'add' }, '+ Add claim');
  add.addEventListener('click', () => addClaim(id));
  const addSub = h('button', { class: 'add sub', title: 'Add a subsection at the end of the section' }, '+ Add subsection');
  addSub.addEventListener('click', () => addSubsection(id, null));
  el.append(add, addSub);

  drag(el, {
    threshold: 2,
    filter: e => !e.target.closest('input, button'),
    move: (ev, dx, dy) => {
      S.lastSection = id;
      const d = { w: dx / S.zoom, h: dy / S.zoom };
      if (S.selection.has(id) && S.selection.size > 1) S.groupDrag = d; else S.islandDrag = { id, offset: d };
      layoutMap();
    },
    end: () => { if (S.groupDrag) endGroupDrag(); else endIslandDrag(); },
    click: (ev, tgt) => {
      // a click on a subsection's label selects it (Delete removes it with its contents, Ctrl+Shift+G keeps the contents); a double click renames it
      const label = tgt.closest && tgt.closest('.glabel');
      if (label) {
        const gid = label.dataset.gid;
        if (isDoubleTap('group:' + gid)) { S.editingGroup = gid; requestRender(); return; }
        select(gid, ev.shiftKey);
        layoutMap();
        return;
      }
      const onTitle = tgt.closest && tgt.closest('.head');
      if (onTitle && isDoubleTap('title:' + id)) { S.editingTitle = id; requestRender(); return; }
      if (!onTitle) isDoubleTap('');
      select(id, ev.shiftKey);
      layoutMap();
    },
  });
  islandEls.set(id, el);
  return el;
}

/** A claim inside an island, a free-floating figure/table/equation block, or a note (para == null).
 *  Hit layering, top to bottom: link port, resize handles (blocks), card body, island, water. */
function cardEl(id, text, hueStr, para) {
  const isPara = !!para, isBlock = isPara && C.isBlock(para);
  const el = h('div', { class: 'card ' + (isPara ? (isBlock ? 'block' : 'claim') : 'idea'), data: { id }, style: { '--hue': hueStr } });
  if (!isPara) el.append(h('div', { class: 'idea-label' }, 'NOTE'));
  if (isBlock) el.append(blockThumb(para));
  if (isBlock) el.append(switchEl(id));
  if (isBlock && para.src) el.append(srcDot(para));
  if (isPara && mapPlan) {
    if (mapPlan.hidden.has(id)) el.classList.add('off');
    for (const list of mapPlan.pulled.values()) if (list.includes(para)) { el.classList.add('pulled'); el.title = 'Its block is off. It is in the paper below the claim that needs it.'; }
  }
  const row = h('div', { class: 'row' });
  if (S.editing === id) {
    const ta = h('textarea', { rows: 1, placeholder: '(no claim)', value: text, data: { key: 'claim:' + id, autofocus: '' } });
    const done = () => { if (S.editing === id) setEditing(null); };
    ta.addEventListener('input', () => { setClaim(id, ta.value); autosize(ta); layoutMap(); });
    ta.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); done(); } });
    styleable(ta);
    ta.addEventListener('blur', () => { if (!rendering) done(); });
    row.append(ta);
  } else {
    row.append(h('div', { class: 'text' + (text ? '' : ' empty') }, ...(text ? richNodes(text) : ['(no claim)'])));
  }
  el.append(row);

  if (isBlock) {
    // Grab zones on a block's right edge, bottom edge (figures) and bottom-right corner.
    const fig = C.kind(para) === 'figure';
    for (const zone of fig ? ['e', 's', 'se'] : ['e', 'se']) {
      const z = h('div', { class: 'rs ' + zone });
      drag(z, {
        threshold: 1,
        move: (ev, dx, dy) => {
          const wx = dx / S.zoom, wy = dy / S.zoom;
          const img = el.querySelector('.thumb img');
          const aspect = fig && img && img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 1;
          const d = zone === 'e' ? wx : zone === 's' ? wy * aspect : (fig && Math.abs(wy * aspect) > Math.abs(wx) ? wy * aspect : wx);
          S.resizeDrag = { id, offset: { w: d, h: 0 } };
          layoutMap();
        },
        end: endResize,
      });
      el.append(z);
    }
  }

  // Drag from this dot onto another card (that card then depends on this one),
  // or click it to enter linking mode and click the target card.
  const port = h('div', { class: 'port', title: isPara
    ? 'Drag onto another card, or click then click a card: that card depends on this one'
    : 'Drag onto a section, claim or figure, or click then click one: this note points at it' }, h('i'));
  drag(port, {
    threshold: 3,
    move: ev => {
      const w = toWorld(local(ev));
      S.linkDrag = { from: id, to: w };
      const hit = cardAt(w);
      S.linkTarget = hit === null || hit === id || !paragraph(hit) ? null : hit;
      // A note can also point at a whole island.
      if (!isPara && S.linkTarget === null) S.linkTarget = findLast(S.doc.sections, s => contains(islandRect(s), w))?.id ?? null;
      layoutMap();
    },
    end: () => {
      const t = S.linkTarget;
      S.linkDrag = null; S.linkTarget = null;
      if (t) addLink(id, t);
      layoutMap();
    },
    click: () => { S.linkingFrom = S.linkingFrom === id ? null : id; S.linkPointer = null; layoutMap(); },
  });
  el.append(port);

  el.addEventListener('mouseenter', () => { if (!S.snapshotting) { S.hovered = id; layoutMap(); } });
  el.addEventListener('mouseleave', () => { if (S.hovered === id) { S.hovered = null; layoutMap(); } });
  el.addEventListener('contextmenu', e => {
    if (isTextTarget(e.target)) return;
    e.preventDefault(); e.stopPropagation();
    showMenu(e.clientX, e.clientY, cardMenu(id));
  });
  drag(el, {
    threshold: 3,
    filter: e => !e.target.closest('input, textarea, button, .port, .rs'),
    move: (ev, dx, dy) => {
      const d = { w: dx / S.zoom, h: dy / S.zoom };
      if (S.selection.has(id) && S.selection.size > 1) S.groupDrag = d; else S.cardDrag = { id, offset: d };
      const loc = locate(id);
      if (loc) S.lastSection = S.doc.sections[loc[0]].id;
      layoutMap();
    },
    end: () => { if (S.groupDrag) endGroupDrag(); else endCardDrag(); },
    click: (ev, tgt) => {
      const link = tgt.closest && tgt.closest('.r-link');
      if (link && (ev.ctrlKey || ev.metaKey)) { openLink({ link: link.dataset.link, url: !!link.dataset.url }); return; }
      const cell = tgt.closest && tgt.closest('.cell');
      if (cell && el.contains(cell)) { setEditingCell({ id, r: +cell.dataset.r, c: +cell.dataset.c }); return; }
      if (tgt.closest && tgt.closest('.eq') && el.contains(tgt)) { setEditingEquation(id); return; }
      if (S.linkingFrom) {
        const from = S.linkingFrom;
        S.linkingFrom = null; S.linkPointer = null;
        if (from !== id && isPara) addLink(from, id);
        layoutMap();
      } else if (S.selection.size === 1 && S.selection.has(id) && !ev.shiftKey) {
        setEditing(id);
      } else {
        select(id, ev.shiftKey);
        layoutMap();
      }
    },
  });
  cardEls.set(id, el);
  return el;
}

function cardMenu(id) {
  const para = paragraph(id), note = idea(id), items = [];
  const label = q => [...((C.kind(q) === 'group' ? C.groupName(q) : q.claim) || q.cid)].slice(0, 60).join('');
  if (S.selection.has(id) && canGroup()) items.push({ label: 'Group', action: groupSelection }, { sep: true });
  if (para) {
    const sub = [];
    for (const s of S.doc.sections) {
      sub.push({ header: s.title || 'Untitled' });
      for (const q of s.paragraphs) if (q.id !== id && q.cid) sub.push({ label: label(q), action: () => addLink(id, q.id) });
    }
    items.push({ label: 'Link to…', submenu: sub });
    if (para.needs.length) {
      items.push({ header: 'Depends on' });
      for (const cid of para.needs) {
        items.push({ label: `Remove link from ${cid}: ${[...claimText(cid)].slice(0, 40).join('')}`, action: () => removeNeed(cid, id) });
      }
    }
    items.push({ sep: true }, {
      label: C.isBlock(para) ? 'Place in Section…' : 'Move to Section',
      submenu: S.doc.sections.map(s => ({ label: s.title || 'Untitled', action: () => move(id, s.id) })),
    });
  }
  if (note) {
    const sub = [];
    for (const s of S.doc.sections) {
      sub.push({ header: s.title || 'Untitled' }, { label: 'Section: ' + (s.title || 'Untitled'), action: () => addLink(id, s.id) });
      for (const q of s.paragraphs) if (q.cid) sub.push({ label: label(q), action: () => addLink(id, q.id) });
    }
    items.push({ label: 'Link to…', submenu: sub });
    for (const to of C.tosOf(note)) {
      const q = S.doc.sections.flatMap(s => s.paragraphs).find(x => x.cid === to), sec = S.doc.sections.find(s => s.sid === to);
      const what = q ? [...(q.claim || q.cid)].slice(0, 40).join('') : sec ? 'section ' + (sec.title || 'Untitled') : to;
      items.push({ label: 'Remove link to ' + what, action: () => removeNoteLink(id, q ? q.id : sec && sec.id) });
    }
    items.push({ sep: true });
  }
  if (para && C.isCard(para)) {
    const loc = locate(id), open = loc ? C.openAt(S.doc.sections[loc[0]], loc[1]) : [], deepest = open.length && open[open.length - 1].level >= C.MAX_LEVEL;
    items.push({ label: 'Expand into Subsection', disabled: !!deepest, action: () => expandClaim(id) });
  }
  if ((para && !C.isBlock(para) && !C.isMarker(para)) || note) items.push({ label: 'Text Style', submenu: styleItems((k, a) => styleClaim(id, k, a)) });
  if (para && C.kind(para) === 'table') items.push({ label: 'Width in LaTeX', submenu: tableFitItems(id) });
  if (para && C.isBlock(para)) items.push({ label: para.src ? 'Source…' : 'Add source…', action: () => openSource(id) });
  items.push({ label: 'Edit Claim', action: () => setEditing(id) }, { label: 'Delete', danger: true, action: () => deleteOne(id) });
  return items;
}

const missing = path => h('div', { class: 'missing' }, path);

/** The first page of a PDF figure as a canvas (pdf.js draws it); `done` when it is there. */
function pdfFigure(url, done) {
  const c = D.createElement('canvas');
  (async () => {
    const pdfjs = await host.latex.pdfjs();
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(await (await win().fetch(url)).arrayBuffer()) }).promise;
    const page = await pdf.getPage(1), dpr = Math.min(win().devicePixelRatio || 1, 3);
    const vp0 = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: Math.min(3, 700 / vp0.width) * dpr });
    c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    if (typeof pdf.destroy === 'function') pdf.destroy();
    if (!destroyed) done();
  })().catch(() => { c.replaceWith(missing('PDF')); done(); });
  return c;
}
const isPdf = f => /\.pdf(?:[?#].*)?$/i.test(f.path);

/** Thumbnail of a figure, table or equation block. */
function blockThumb(p) {
  const k = C.kind(p), el = h('div', { class: 'thumb' });
  if (k === 'figure') {
    const f = C.figure(p), url = f && imageURL(f.path);
    if (url && isPdf(f)) el.append(pdfFigure(url, () => layoutMap()));
    else if (url) {
      const img = h('img', { src: url, draggable: 'false', alt: '' });
      img.addEventListener('load', () => layoutMap());
      img.addEventListener('error', () => { img.replaceWith(missing(f.path)); layoutMap(); });
      el.append(img);
    } else el.append(missing(f ? f.path : 'figure'));
  } else if (k === 'table') {
    el.append(tableGrid(p.id, C.tableRows(p), 10, false));
  } else if (k === 'equation') {
    el.append(equationField(p));
  }
  return el;
}

/** Equation source in monospace; click to edit it in place, click away to finish. */
function equationField(p) {
  const id = p.id;
  if (S.editingEquation !== id) return h('div', { class: 'eq', title: 'Click to edit the equation' }, mathEl(C.equation(p), true) || C.equation(p) || '(empty equation)');
  const ta = h('textarea', { rows: 1, placeholder: 'equation', value: C.equation(p), data: { key: 'eq:' + id, autofocus: '' } });
  const done = () => { if (S.editingEquation === id) setEditingEquation(null); };
  ta.addEventListener('input', () => { setEquation(id, ta.value); autosize(ta); layoutMap(); });
  ta.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); done(); } });
  ta.addEventListener('blur', () => { if (!rendering) done(); });
  return h('div', { class: 'eq' }, ta);
}

/** A table edited in place: click a cell to edit it, Tab / Shift+Tab / Enter move, Esc ends.
 *  Hovering shows "+" on the right (add column) and bottom (add row); right-click deletes. */
/** How a table is set in the LaTeX: the choices of the width (the block's `tab=`). */
function tableFitItems(id) {
  const cur = (paragraph(id) || {}).tab || '';
  return [['', 'Automatic (scaled down if too wide)'], ['full', 'Always the width of the line'], ['none', 'As it is (never scaled)'], ['small', 'Small type'], ['footnotesize', 'Smaller type']]
    .map(([v, label]) => ({ label: (cur === v ? '✓ ' : '') + label, action: () => act(() => { const q = paragraph(id); if (q) q.tab = v; }) }));
}

function tableGrid(id, rows, size, nativeClick) {
  const cols = Math.max(1, ...rows.map(r => r.length));
  const grid = h('div', { class: 'tgrid', style: { gridTemplateColumns: `repeat(${cols}, 1fr)`, fontSize: size + 'px' } });
  rows.forEach((row, r) => {
    for (let c = 0; c < cols; c++) {
      const ref = { id, r, c }, text = c < row.length ? row[c] : '';
      const cell = h('div', { class: 'cell' + (r === 0 ? ' r0' : '') + (c === 0 ? ' c0' : ''), data: { r, c } });
      if (sameCell(S.editingCell, ref)) cell.append(cellInput(ref, text, rows.length, cols)); else cell.textContent = text || ' ';
      if (nativeClick) cell.addEventListener('click', () => { if (!sameCell(S.editingCell, ref)) setEditingCell(ref); });
      cell.addEventListener('contextmenu', e => {
        // the cell's own menu, also while it is being edited (the text field has no use for the native one here)
        e.preventDefault(); e.stopPropagation();
        const fill = (x, n) => x.concat(Array(Math.max(0, n - x.length)).fill(''));
        const edit = f => { S.editingCell = null; editTable(id, rs => f(rs.map(x => fill(x, cols)))); };
        cell.classList.add('sel');
        showMenu(e.clientX, e.clientY, [
          { label: 'Insert Row Above', action: () => edit(rs => { rs.splice(r, 0, Array(cols).fill('')); return rs; }), disabled: r === 0 },
          { label: 'Insert Row Below', action: () => edit(rs => { rs.splice(r + 1, 0, Array(cols).fill('')); return rs; }) },
          { label: 'Insert Column Left', action: () => edit(rs => rs.map(x => { x.splice(c, 0, ''); return x; })) },
          { label: 'Insert Column Right', action: () => edit(rs => rs.map(x => { x.splice(c + 1, 0, ''); return x; })) },
          { sep: true },
          { label: 'Delete Row', danger: true, disabled: rows.length <= 1, action: () => edit(rs => { rs.splice(r, 1); return rs; }) },
          { label: 'Delete Column', danger: true, disabled: cols <= 1, action: () => edit(rs => rs.map(x => { x.splice(c, 1); return x; })) },
          { sep: true },
          { label: 'Width in LaTeX', submenu: tableFitItems(id) },
        ]);
      });
      grid.append(cell);
    }
  });
  const plus = (cls, title, f) => {
    const b = h('button', { class: 'plus ' + cls, title });
    b.addEventListener('click', e => { e.stopPropagation(); f(); });
    return b;
  };
  return h('div', { class: 'tgrid-wrap' }, grid,
    plus('col', 'Add column', () => editTable(id, rs => rs.map(x => x.concat(Array(Math.max(0, cols + 1 - x.length)).fill(''))))),
    plus('row', 'Add row', () => editTable(id, rs => { rs.push(Array(cols).fill('')); return rs; })));
}

function cellInput(ref, text, nrows, ncols) {
  const inp = h('input', { value: text, data: { key: `cell:${ref.id}:${ref.r}:${ref.c}`, autofocus: '' } });
  inp.addEventListener('input', () => { setCell(ref, inp.value); });
  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      setEditingCell(ref.r + 1 < nrows ? { id: ref.id, r: ref.r + 1, c: ref.c } : null);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setEditingCell(null);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const i = ref.r * ncols + ref.c + (e.shiftKey ? -1 : 1);
      setEditingCell(i >= 0 && i < nrows * ncols ? { id: ref.id, r: Math.floor(i / ncols), c: i % ncols } : null);
    }
  });
  inp.addEventListener('blur', () => { if (!rendering && sameCell(S.editingCell, ref)) setEditingCell(null); });
  return inp;
}

/** Position everything from the current state: card sizes are measured, islands, group regions,
 *  cards and noodles follow, including in-flight drags. Never rebuilds elements. */
function layoutMap() {
  if (!mapEl || !mapEl.isConnected || S.level !== 'map') return;
  S.viewport = { w: mapEl.clientWidth, h: mapEl.clientHeight };
  if (S.hovered && !cardEls.has(S.hovered)) S.hovered = null;
  for (const s of S.doc.sections) {
    const depth = C.pathOf(s).map(x => x.length);
    s.paragraphs.forEach((p, k) => {
      const el = cardEls.get(p.id);
      if (el) el.style.width = (C.isBlock(p) ? blockWidth(p) : L.cardW - 2 * depth[k] * L.groupInset) + 'px';
    });
  }
  for (const it of S.doc.unplaced) { const el = cardEls.get(it.id); if (el) el.style.width = L.ideaW + 'px'; }
  for (const [id, el] of cardEls) {
    S.heights[id] = el.offsetHeight;
    // A card grows or shrinks on its own (links rendered, fonts loaded): the noodles must follow.
    if (resizeObs && !observed.has(el)) { observed.add(el); resizeObs.observe(el); }
  }
  if (S.needsFit) { fitAll(); settleFit(); }

  const fr = frames();
  for (const s of S.doc.sections) {
    const el = islandEls.get(s.id);
    if (!el) continue;
    const lay = layout(s), o = islandOrigin(s);
    el.style.left = o.x + 'px'; el.style.top = o.y + 'px'; el.style.height = lay.height + 'px';
    el.classList.toggle('selected', S.selection.has(s.id) || S.linkTarget === s.id);
    el.classList.toggle('dragging', !!S.islandDrag && S.islandDrag.id === s.id);
    for (const g of lay.groups) {
      const rg = regionEls.get(g.id);
      if (!rg) continue;
      rg.classList.toggle('selected', S.selection.has(g.id));
      // The island's 1 px border shifts its children.
      const so = subOffset(g.id);
      rg.classList.toggle('dragging', so !== ZERO);
      rg.style.left = (g.rect.x + so.w - o.x - 1) + 'px'; rg.style.top = (g.rect.y + so.h - o.y - 1) + 'px';
      rg.style.width = g.rect.w + 'px'; rg.style.height = g.rect.h + 'px';
    }
  }
  for (const [id, el] of cardEls) {
    const f = fr.get(id);
    if (!f) continue;
    el.style.left = f.x + 'px'; el.style.top = f.y + 'px';
    const dragging = !!S.cardDrag && S.cardDrag.id === id;
    const target = S.linkTarget === id || (S.linkingFrom !== null && S.linkingFrom !== id && S.hovered === id);
    el.classList.toggle('selected', S.selection.has(id));
    el.classList.toggle('target', target);
    el.classList.toggle('lit', S.hovered === id || target);
    el.classList.toggle('dragging', dragging);
    el.lastElementChild.classList.toggle('active', S.linkingFrom === id);
  }
  const t = `translate(${S.pan.x}px, ${S.pan.y}px) scale(${S.zoom})`;
  worldA.style.transform = t; worldB.style.transform = t;
  mapEl.classList.toggle('linking', S.linkingFrom !== null);
  paintNoodles(fr);

  if (S.templateDrag) {
    const r = mapEl.getBoundingClientRect();
    if (ghostEl.dataset.kind !== S.templateDrag.kind) { ghostEl.replaceChildren(mini(S.templateDrag.kind)); ghostEl.dataset.kind = S.templateDrag.kind; }
    ghostEl.style.display = ''; ghostEl.style.left = (S.templateDrag.x - r.left) + 'px'; ghostEl.style.top = (S.templateDrag.y - r.top) + 'px';
  } else ghostEl.style.display = 'none';
  if (S.marquee) {
    const m = S.marquee;
    marqueeEl.style.display = ''; marqueeEl.style.left = m.x + 'px'; marqueeEl.style.top = m.y + 'px';
    marqueeEl.style.width = m.w + 'px'; marqueeEl.style.height = m.h + 'px';
  } else marqueeEl.style.display = 'none';
}

/** Every dependency link as a soft bezier, recomputed from live frames on every drag frame.
 *  Geometry is mapped to screen points before stroking, so widths are constant on screen. */
function paintNoodles(fr) {
  const T = p => ({ x: p.x * S.zoom + S.pan.x, y: p.y * S.zoom + S.pan.y });
  const out = [];
  for (const l of links()) {
    const a = endFrame(l.src, fr), b = endFrame(l.dst, fr);
    if (!a || !b) continue;
    const c = noodleControls(a, b, 0).map(T);
    const d = `M${c[0].x} ${c[0].y}C${c[1].x} ${c[1].y} ${c[2].x} ${c[2].y} ${c[3].x} ${c[3].y}`;
    const selected = !!S.selectedLink && S.selectedLink.src === l.src && S.selectedLink.dst === l.dst;
    const hv = S.hovered, lit = selected || hv === null || hv === l.src || hv === l.dst;
    const w = (selected ? 5 : hv !== null && lit ? 4 : 3) * (l.note ? 0.5 : 1);
    const color = `rgba(${l.hue}, ${lit ? (hv === null && !selected ? 0.7 : 0.95) : 0.15})`;
    if (selected) out.push(sv('path', { d, fill: 'none', stroke: `rgba(${l.hue}, 0.25)`, 'stroke-width': w + 10, 'stroke-linecap': 'round' }));
    out.push(sv('path', { d, fill: 'none', stroke: color, 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-dasharray': l.backwards ? '9 9' : null }));
    out.push(sv('circle', { cx: c[3].x, cy: c[3].y, r: 3.5, fill: color }));
    // A wide invisible stroke takes the clicks: select, then Delete, or right-click to remove.
    const hit = sv('path', { d, class: 'hit' });
    const key = { src: l.src, dst: l.dst };
    hit.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.stopPropagation();
      S.selectedLink = key; S.linkingFrom = null;
      layoutMap();
    });
    hit.addEventListener('contextmenu', e => {
      e.preventDefault(); e.stopPropagation();
      S.selectedLink = key;
      layoutMap();
      showMenu(e.clientX, e.clientY, [{ label: 'Remove Link', action: () => removeLink(key) }]);
    });
    out.push(hit);
  }
  let rubber = S.linkDrag ? [S.linkDrag.from, S.linkDrag.to] : null;
  if (!rubber && S.linkingFrom !== null && S.linkPointer) rubber = [S.linkingFrom, S.linkPointer];
  if (rubber && fr.has(rubber[0])) {
    const a = fr.get(rubber[0]), p0 = T({ x: a.x + a.w, y: midY(a) }), to = T(rubber[1]);
    const dx = Math.max(40, Math.abs(to.x - p0.x) * 0.45);
    out.push(sv('path', { d: `M${p0.x} ${p0.y}C${p0.x + dx} ${p0.y} ${to.x - dx} ${to.y} ${to.x} ${to.y}`, fill: 'none',
      stroke: 'var(--accent)', 'stroke-opacity': 0.8, 'stroke-width': 4, 'stroke-linecap': 'round', 'stroke-dasharray': '2 8' }));
  }
  noodleSvg.replaceChildren(...out);
}

// ---- prose ----

/** Markdown list line: indent, marker ("- ", "* " or "1. ") and content. */
function listLine(line) {
  const indent = line.match(/^ */)[0], rest = line.slice(indent.length);
  let marker;
  if (rest.length >= 2 && '-*•'.includes(rest[0]) && rest[1] === ' ') marker = rest.slice(0, 2);
  else {
    const dot = rest.indexOf('.');
    if (dot > 0 && /^\d+$/.test(rest.slice(0, dot)) && rest[dot + 1] === ' ') marker = rest.slice(0, dot + 2); else return null;
  }
  const number = /^\d+\. $/.test(marker) ? parseInt(marker, 10) : null;
  return { indent, marker, content: rest.slice(marker.length), number,
    nextMarker: number !== null ? `${number + 1}. ` : '• ', step: number === null ? '  ' : '   ' };
}
/** Bullets are stored as "- " (or "* ") and shown as "• ". Same length, so ranges map 1:1. */
const mapLines = (s, f) => s.split('\n').map(l => { const m = listLine(l), r = m ? f(m) : null; return r != null ? m.indent + r + m.content : l; }).join('\n');
const bulletsDisplay = md => mapLines(md, m => (m.number === null ? '• ' : null));
const bulletsMarkdown = shown => mapLines(shown, m => (m.marker === '• ' ? '- ' : null));

// ---- text styles (bold, italic, strike-through, highlight, colour, comment) ----

/** A text as DOM, styles shown and markers hidden (see richtext.js). */
function richNodes(text, base) {
  let pos = 0;
  return Rich.spans(text).flatMap(p => {
    const at = pos;
    pos += p.t.length;
    if (p.mk) return [];
    // `base`: where the text starts in the text field. Every piece then says where its source is (data-ss, length data-sl; data-plain:
    // what is shown is the source, character by character), so that a point in the shown text can be turned into a place in the source
    const mark = el => { if (base !== undefined) { el.dataset.ss = String(base + at); el.dataset.sl = String(p.t.length); if (!p.link && !p.pcite) el.dataset.plain = '1'; } return el; };
    // a citation in Pandoc's form, [@key]: shown as the chip of a citation, as the wiki links to literature notes are
    if (p.pcite) return [mark(h('span', { class: 'r-pcite', title: 'Citation: ' + p.pcite.join(', ') }, p.label))];
    if (p.link) {
      // a link to a note, a literature note (a citation) or a web page; Ctrl+click opens it (in Prose a plain click does)
      return [mark(h('span', { class: 'r-link' + (p.cite ? ' r-cite' : ''), title: (p.link.startsWith('#') ? 'Jump to ' + p.link.replace(/^#+/, '') : p.link) + ' (Ctrl+click to open)', data: { link: p.link, url: p.url ? '1' : '' } }, p.cite ? '@' + p.cite : p.label))];
    }
    const cls = [p.b && 'r-b', p.i && 'r-i', p.s && 'r-s', p.c && 'r-c', p.code && 'r-code', p.bg && 'r-hl'].filter(Boolean).join(' ');
    // `$…$` in plain text: the maths drawn (its source is one piece, as a link is)
    if (!cls && !p.color && p.t.includes('$')) {
      const parts = withMath(p.t, at, (el, off, len, whole) => {
        if (base !== undefined) { el.dataset.ss = String(base + at + off); el.dataset.sl = String(len ?? el.textContent.length); if (!whole) el.dataset.plain = '1'; }
        return el;
      });
      if (parts) return parts;
    }
    if (!cls && !p.color) return [base === undefined ? D.createTextNode(p.t) : mark(h('span', {}, p.t))];
    const el = h('span', { class: cls, title: p.c ? 'Comment' : null }, p.t);
    if (p.color) el.style.color = p.color;
    if (p.bg) el.style.background = p.bg;
    return [mark(el)];
  });
}

/** LaTeX maths drawn by Obsidian (MathJax), or null when it cannot be (then the source is shown). */
let mathSync = null;
function mathEl(src, display) {
  if (!host.renderMath || !C.trimmed(src)) return null;
  const el = host.renderMath(src, display);
  if (!el) return null;
  // its rules grow with each new glyph: they are read again once the drawing of this round is done
  if (!mathSync) mathSync = new Promise(r => setTimeout(r, 0)).then(async () => { const css = await host.mathStyles(); mathSync = null; if (css && css !== mathStyleEl.textContent) mathStyleEl.textContent = css; });
  return el;
}
/** Nodes for a plain piece of text with `$…$` in it: the maths drawn, each a piece of its own source (`ss`: where it starts). */
function withMath(t, ss, mark) {
  const out = [];
  let at = 0;
  for (const m of t.matchAll(/(?<![\\$])\$(?!\$)((?:\\.|[^$\n\\])+?)\$(?!\$)/g)) {
    const el = mathEl(m[1], false);
    if (!el) continue;
    if (m.index > at) out.push(mark(h('span', {}, t.slice(at, m.index)), at));
    const box = h('span', { class: 'r-math', title: m[0] }, el);
    out.push(mark(box, m.index, m[0].length, true));
    at = m.index + m[0].length;
  }
  if (!out.length) return null;
  if (at < t.length) out.push(mark(h('span', {}, t.slice(at)), at));
  return out;
}

/** Apply a style to the selection of a text field (or take it off), as one edit its own undo understands. */
function applyStyle(ta, kind, arg) {
  const v = ta.value, r = Rich.toggle(v, ta.selectionStart, ta.selectionEnd, kind, arg);
  if (r.text === v) return;
  let a = 0;
  while (a < v.length && a < r.text.length && v[a] === r.text[a]) a++;
  let b = 0;
  while (b < v.length - a && b < r.text.length - a && v[v.length - 1 - b] === r.text[r.text.length - 1 - b]) b++;
  replaceRange(ta, a, v.length - b, r.text.slice(a, r.text.length - b));
  ta.setSelectionRange(r.s, r.e);
}

const cap = w => w[0].toUpperCase() + w.slice(1);

/** The claim of a card (or an unplaced idea) in one style, as a whole. */
function styleClaim(id, kind, arg) {
  const p = paragraph(id), n = idea(id), text = p ? p.claim : n ? n.text : '';
  if (!text) return;
  const r = Rich.toggle(text, 0, text.length, kind, arg);
  if (r.text !== text) act(() => { if (p) p.claim = r.text; else n.text = r.text; });
}

/** The entries of the styles menu; `apply(kind, arg)` does the work (on a selection, or on a whole claim). */
function styleItems(apply) {
  const ap = (k, a) => () => apply(k, a);
  return [
    { label: 'Bold', key: 'Ctrl+B', action: ap('b') },
    { label: 'Italic', key: 'Ctrl+I', action: ap('i') },
    { label: 'Strikethrough', key: 'Ctrl+Shift+X', action: ap('s') },
    { sep: true },
    { label: 'Highlight', key: 'Ctrl+Shift+H', submenu: Object.keys(Rich.HIGHLIGHTS).map(n => ({ label: cap(n), action: ap('hl', n) })) },
    { label: 'Text color', submenu: Object.keys(Rich.TEXT_COLORS).map(n => ({ label: cap(n), action: ap('color', n) })) },
    { label: 'Comment', action: ap('c') },
    { sep: true },
    { label: 'Clear formatting', action: ap('clear') },
  ];
}

/** The misspelled word at the caret (or the selected word) with the spell checker's suggestions; null if fine or unavailable. */
function spellAt(ta) {
  let wf;
  try { wf = window.require('electron').webFrame; } catch { return null; }
  if (!wf || !wf.isWordMisspelled) return null;
  const v = ta.value, isW = c => /[\p{L}\p{M}'’-]/u.test(c || '');
  let a = ta.selectionStart, b = ta.selectionEnd;
  if (a === b) { while (a > 0 && isW(v[a - 1])) a--; while (b < v.length && isW(v[b])) b++; }
  const w = v.slice(a, b);
  if (!w || /\s/.test(w) || !wf.isWordMisspelled(w)) return null;
  return { a, b, sugg: wf.getWordSuggestions(w).slice(0, 6) };
}

/** Right-click on a selection offers the styles; Ctrl+B, Ctrl+I, Ctrl+Shift+X and Ctrl+Shift+H apply them. */
function styleable(ta) {
  ta.dataset.styleable = '1';
  ta.addEventListener('contextmenu', e => {
    const sp = spellAt(ta);
    if (ta.selectionStart === ta.selectionEnd && !sp) return;   // nothing selected, no misspelled word: the usual menu (copy, paste)
    e.preventDefault(); e.stopPropagation();
    const fix = sp ? [
      ...(sp.sugg.length ? sp.sugg.map(w => ({ label: w, action: () => replaceRange(ta, sp.a, sp.b, w) })) : [{ label: 'No suggestions', disabled: true }]),
      { sep: true },
    ] : [];
    if (ta.selectionStart === ta.selectionEnd) return showMenu(e.clientX, e.clientY, fix.slice(0, -1));
    const clip = [
      { label: 'Cut', key: 'Ctrl+X', action: () => { ta.focus(); D.execCommand('cut'); } },
      { label: 'Copy', key: 'Ctrl+C', action: () => { ta.focus(); D.execCommand('copy'); } },
      { label: 'Paste', key: 'Ctrl+V', action: async () => {
        ta.focus();
        let t = '';
        try { t = await win().navigator.clipboard.readText(); } catch { /* no permission: the browser's own paste */ }
        if (t) replaceRange(ta, ta.selectionStart, ta.selectionEnd, t); else D.execCommand('paste');
      } },
      { sep: true },
    ];
    showMenu(e.clientX, e.clientY, [...fix, ...clip, ...styleItems((k, a) => applyStyle(ta, k, a))]);
  });
  suggestable(ta);
  ta.addEventListener('keydown', e => {
    if (e.isComposing || !(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase(), kind = !e.shiftKey ? { b: 'b', i: 'i' }[k] : { x: 's', h: 'hl' }[k];
    if (!kind || ta.selectionStart === ta.selectionEnd) return;
    e.preventDefault(); e.stopPropagation();
    applyStyle(ta, kind);
  });
  return ta;
}

// ---- suggestions: links to notes, citation keys, LaTeX commands, words ----
// `[[` offers the notes of the vault (a literature note whose name starts with @ is inserted as `[[path|@key]]`, which is a
// citation), `[@` the keys of the bibliographies and literature notes, `\` inside $…$ LaTeX commands, and three letters of a
// word the words of the Completr plugin's list (when that plugin is in the vault). Tab or Enter takes the suggestion.

let sug = null;   // the open popup: { ta, items, sel, el }
const closeSuggest = () => { if (sug) { sug.el.remove(); sug = null; } };

/** Where the caret of a text field is, in client coordinates (a hidden copy of the text measures it). */
function caretPoint(ta) {
  const cs = win().getComputedStyle(ta), m = h('div');
  for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'boxSizing', 'tabSize', 'textAlign']) m.style[k] = cs[k];
  Object.assign(m.style, { position: 'fixed', visibility: 'hidden', top: '0', left: '0', width: ta.offsetWidth + 'px', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', border: '0' });
  m.textContent = ta.value.slice(0, ta.selectionStart);
  const mark = h('span', {}, '\u200b');
  m.append(mark);
  rootEl.append(m);
  const r = ta.getBoundingClientRect(), x = mark.offsetLeft, y = mark.offsetTop, lh = mark.offsetHeight || 16;
  m.remove();
  return { x: r.left + x, y: r.top + y - ta.scrollTop + lh };
}

const fuzzy = (hay, q) => { hay = hay.toLowerCase(); let i = 0; for (const ch of q) { i = hay.indexOf(ch, i); if (i < 0) return false; i++; } return true; };

/** The suggestions for the caret of `ta`: { items: [{ label, hint, text, start, end, caret }] } or null. */
async function suggestionsFor(ta) {
  const sg = host.suggest;
  if (!sg || ta.selectionStart !== ta.selectionEnd) return null;
  const v = ta.value, pos = ta.selectionStart, before = v.slice(0, pos), line = before.slice(before.lastIndexOf('\n') + 1);
  let m = before.match(/\[\[([^\[\]\n|]*)$/);
  if (m) {
    const q = m[1].toLowerCase().trim(), end = pos + (v.slice(pos, pos + 2) === ']]' ? 2 : 0), start = pos - m[0].length;
    const notes = (await sg.notes()).filter(n => !q || fuzzy(n.path, q));
    notes.sort((a, b) => (b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q)) || (b.name.toLowerCase().includes(q) - a.name.toLowerCase().includes(q)) || b.mtime - a.mtime);
    return { items: notes.slice(0, 8).map(n => ({ label: n.name, hint: n.dir, text: n.insert, start, end })) };
  }
  m = before.match(/(?:\[|;\s*)@([^\s,;\]\[@]*)$/);
  if (m) {
    const q = m[1].toLowerCase();
    const keys = (await sg.keys()).filter(k => !q || k.key.toLowerCase().includes(q));
    keys.sort((a, b) => (b.key.toLowerCase().startsWith(q) - a.key.toLowerCase().startsWith(q)));
    return { items: keys.slice(0, 8).map(k => ({ label: k.key, hint: k.hint, text: k.key, start: pos - m[1].length, end: pos })) };
  }
  const dollars = (line.replace(/\$\$/g, '').match(/\$/g) || []).length;
  m = dollars % 2 === 1 ? line.match(/\\[A-Za-z]*$/) : null;
  if (m) {
    const cmds = (await sg.latex()).filter(c => c.displayName.replace(/\.\.\.$/, '').startsWith(m[0]) && c.displayName.replace(/\.\.\.$/, '') !== m[0]);
    return { items: cmds.slice(0, 8).map(c => {
      const at = c.replacement.indexOf('~'), text = c.replacement.replace('~', '');
      return { label: c.displayName, hint: '', text, start: pos - m[0].length, end: pos, caret: at >= 0 ? at : null };
    }) };
  }
  m = before.match(/[\p{L}][\p{L}\p{N}_-]{2,}$/u);
  if (m && !/[\p{L}\p{N}]/u.test(v[pos] || '')) {
    const q = m[0].toLowerCase(), seen = new Set();
    const words = (await sg.words()).filter(w => w.length > m[0].length && w.toLowerCase().startsWith(q) && !seen.has(w) && seen.add(w));
    return { items: words.slice(0, 6).map(w => ({ label: w, hint: '', text: w, start: pos - m[0].length, end: pos })) };
  }
  return null;
}

function acceptSuggestion() {
  if (!sug) return;
  const { ta, items, sel } = sug, it = items[sel];
  closeSuggest();
  replaceRange(ta, it.start, it.end, it.text);
  const at = it.caret != null ? it.start + it.caret : it.start + it.text.length;
  ta.setSelectionRange(at, at);
}

let suggestToken = 0;
async function updateSuggest(ta) {
  const token = ++suggestToken;
  let r = null;
  try { r = await suggestionsFor(ta); } catch { r = null; }
  if (token !== suggestToken || destroyed || shadow.activeElement !== ta) return;
  if (!r || !r.items.length) { closeSuggest(); return; }
  closeSuggest();
  const el = h('div', { class: 'suggest' });
  r.items.forEach((it, k) => {
    const row = h('div', { class: 'si' + (k === 0 ? ' on' : '') }, h('span', { class: 'sl' }, it.label), it.hint && h('span', { class: 'sh' }, it.hint));
    row.addEventListener('mousedown', e => { e.preventDefault(); sug.sel = k; acceptSuggestion(); });
    el.append(row);
  });
  const pt = caretPoint(ta), rr = rootEl.getBoundingClientRect();
  rootEl.append(el);
  el.style.left = Math.max(4, Math.min(pt.x - rr.left, rr.width - el.offsetWidth - 4)) + 'px';
  el.style.top = Math.min(pt.y - rr.top + 2, rr.height - el.offsetHeight - 4) + 'px';
  sug = { ta, items: r.items, sel: 0, el };
}

function suggestable(ta) {
  ta.addEventListener('input', () => { updateSuggest(ta); });
  ta.addEventListener('blur', () => { suggestToken++; closeSuggest(); });
  ta.addEventListener('keydown', e => {
    if (!sug || sug.ta !== ta || e.isComposing) return;
    const move = d => {
      sug.sel = (sug.sel + d + sug.items.length) % sug.items.length;
      sug.items.forEach((_, k) => sug.el.children[k].classList.toggle('on', k === sug.sel));
    };
    if (e.key === 'ArrowDown') { e.preventDefault(); e.stopImmediatePropagation(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopImmediatePropagation(); move(-1); }
    else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); e.stopImmediatePropagation(); acceptSuggestion(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeSuggest(); }
  }, true);
  return ta;
}

/** The link that covers offset `off` of a text, as { link, url } or null. */
function linkAtOffset(text, off) {
  let at = 0;
  for (const p of Rich.spans(text)) {
    if (p.link && off >= at && off <= at + p.t.length) return { link: p.link, url: p.url };
    at += p.t.length;
  }
  return null;
}
/** The id of the section or subsection that a link `#Heading` names, or null. */
function headingNamed(link) {
  const want = link.replace(/^#+/, '').trim().toLowerCase();
  if (!want) return null;
  for (const s of S.doc.sections) {
    if (C.trimmed(s.title).toLowerCase() === want) return s.id;
    for (const p of s.paragraphs) if (C.kind(p) === 'group' && C.groupName(p).toLowerCase() === want) return p.id;
  }
  return null;
}
/** Show a section or subsection in Prose, lit up for a moment. */
function flashHeading(id) {
  const el = shadow.querySelector(`.sechead[data-id="${id}"], .ghead[data-id="${id}"]`);
  if (!el) return;
  el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1800);
}
/** A link to a heading of this document (`[[#Heading|text]]`) jumps there in Prose; true when it did. */
function jumpToHeading(link) {
  const id = headingNamed(link);
  if (!id) return false;
  if (S.level === 'prose') flashHeading(id); else { S.jump = id; setLevelInternal('prose'); }
  return true;
}
const openLink = l => {
  if (!l.url && String(l.link).startsWith('#') && jumpToHeading(l.link)) return;
  if (host.openLink) host.openLink(l.link, !!l.url);
};

/** Replace a range of a textarea in a way its own undo history understands. */
function replaceRange(ta, start, end, text) {
  ta.focus();
  ta.setSelectionRange(start, end);
  const ok = text === '' ? (start === end || D.execCommand('delete')) : D.execCommand('insertText', false, text);
  if (!ok) ta.setRangeText(text, start, end, 'end');
}

/** Paragraph editor with live list formatting. Grows with its content. */
/** The text of a section or subsection: one field for all of it, whatever the number of claims. A blank line makes a new
 *  paragraph (in the file: a paragraph of its own, without a claim, right under the heading). `ids`: the ids of what is
 *  shown beside it, to focus and light up the row. */
const drafts = new Map();   // what is typed in a field, with the blank lines at its end that the document cannot keep
function textEditor(sid, gid, ids) {
  const key = 'text:' + (gid || sid), s0 = section(sid), stored = s0 ? C.getText(s0, gid) : '';
  const raw = drafts.get(key), same = raw !== undefined && C.chunks(bulletsMarkdown(raw)).join('\n\n') === stored;
  const ta = h('textarea', { class: 'pedit', rows: 1, placeholder: 'Write the text of this ' + (gid ? 'subsection' : 'section') + '…', value: same ? raw : bulletsDisplay(stored), data: { key } });
  if (ids.includes(S.focusParagraph)) ta.dataset.autofocus = 'end';
  // Until it is focused, the text is shown with its styles (the text field, which has the markers, lies invisibly on top).
  const view = h('div', { class: 'pview' });
  // A click on a link of the shown text opens it (the invisible text field lies on top, so it is asked by position).
  ta.addEventListener('mousedown', e => {
    if (e.button === 0 && shadow.activeElement === ta) {
      // while it is edited, a marker (coloured on the backdrop) is taken the same way: a drag; a click puts the caret as it always did
      const mk = [...hl.querySelectorAll('.mk')].find(m => { const r = m.getBoundingClientRect(); return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom; });
      if (mk) { e.preventDefault(); dragMarker(e, mk, ta); }
      return;
    }
    if (e.button !== 0) return;
    // the field lies on top of the shown text, and of the blocks in it: a click on a block is the block's (a table cell, the image)
    const blk = shadow.elementsFromPoint(e.clientX, e.clientY).find(x => x !== ta && view.contains(x) && x.closest('.pblk'));
    if (blk) {
      e.preventDefault();
      if (/^(INPUT|TEXTAREA)$/.test(blk.tagName)) blk.focus(); else blk.click();
      return;
    }
    const chip = shadow.elementsFromPoint(e.clientX, e.clientY).find(x => x !== ta && view.contains(x) && x.classList.contains('pchip') && x.dataset.at !== undefined);
    if (chip) { e.preventDefault(); dragMarker(e, chip, ta); return; }
    const hit = [...view.querySelectorAll('.r-link')].find(l => [...l.getClientRects()].some(r => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom));
    if (hit) { e.preventDefault(); openLink({ link: hit.dataset.link, url: !!hit.dataset.url }); }
  });
  ta.addEventListener('contextmenu', e => {
    if (shadow.activeElement === ta) return;
    const blk = shadow.elementsFromPoint(e.clientX, e.clientY).find(x => x !== ta && view.contains(x) && x.closest('.pblk'));
    if (blk) { e.preventDefault(); blk.dispatchEvent(new (win().MouseEvent)('contextmenu', { bubbles: true, cancelable: true, composed: true, clientX: e.clientX, clientY: e.clientY })); }
  });
  ta.addEventListener('click', e => {
    if (!(e.ctrlKey || e.metaKey) || ta.selectionStart !== ta.selectionEnd) return;
    const l = linkAtOffset(ta.value, ta.selectionStart);
    if (l) openLink(l);
  });
  // Whether the edit that is coming takes a marker away on purpose: Backspace and Delete ask when it is the last marker of a citation.
  // Anything else (a cut, typing over a selection, a drag of the chip) is taken as a move and does not.
  let asking = false;
  const ph = ta.placeholder;
  // While the field is edited its markers are shown as what they are: a coloured backdrop (the field's text lies on top of it)
  const hl = h('div', { class: 'phl' });
  const paintHl = () => {
    const blocks = C.blocksById(S.doc);
    let at = 0;
    hl.replaceChildren(...C.splitMarkers(ta.value, blocks).flatMap(x => {
      const start = at;
      if (typeof x === 'string') { at += x.length; return x ? [h('span', { data: { ss: String(start), sl: String(x.length), plain: '1' } }, x)] : []; }
      const mk = C.markerOf(x.cid);
      at += mk.length;
      return [h('span', { class: 'mk' + (blocks.get(x.cid).cite ? ' cite' : ''), data: { cid: x.cid, at: String(start), len: String(mk.length) } }, mk)];
    }));
  };
  // while the field is edited, the blocks of its text stay in view below it (the field cannot show them between its lines)
  const dock = h('div', { class: 'pdock' });
  const paintDock = () => {
    const blocks = C.blocksById(S.doc), off = C.plan(S.doc).hidden;
    dock.replaceChildren(...[...new Set(C.markersIn(ta.value, blocks))].map(cid => [cid, blocks.get(cid)]).filter(([, it]) => !it.cite && !off.has(it.p.id)).map(([cid, it]) => {
      const el = proseBlock(it.p, C.kind(it.p), sid);
      el.dataset.cid = cid;
      el.addEventListener('mouseenter', () => setHot(cid));
      el.addEventListener('mouseleave', () => caretHot());
      return el;
    }));
  };
  // The marker that the caret or the pointer is on, and the block it stands for, are lit together: that is how a block below the field
  // is told from the place in the text.
  let hot = '';
  const applyHot = () => {
    for (const el of hl.querySelectorAll('.mk')) el.classList.toggle('hot', !!hot && el.dataset.cid === hot);
    for (const el of dock.children) el.classList.toggle('hot', !!hot && el.dataset.cid === hot);
  };
  const setHot = cid => { hot = cid; applyHot(); };
  const caretHot = () => {
    const pos = ta.selectionStart, r = shadow.activeElement === ta ? markerRanges(ta.value).find(m => pos >= m.a && pos <= m.b) : null;
    setHot(r ? r.cid : '');
  };
  const paint = () => { paintHl(); paintDock(); applyHot(); view.replaceChildren(...(ta.value ? markedNodes(ta.value, sid) : [h('span', { class: 'ph' }, ph)])); };
  for (const ev of ['keyup', 'mouseup', 'focus', 'input']) ta.addEventListener(ev, caretHot);
  ta.addEventListener('blur', () => setHot(''));
  ta.addEventListener('mousemove', e => {
    if (shadow.activeElement !== ta) return;
    const mk = [...hl.querySelectorAll('.mk')].find(m => { const r = m.getBoundingClientRect(); return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom; });
    if (mk) setHot(mk.dataset.cid); else caretHot();
  });
  paint();
  styleable(ta);
  const sync = () => {
    // "- " or "* " typed at a line start becomes a bullet.
    const shown = bulletsDisplay(bulletsMarkdown(ta.value));
    if (shown !== ta.value && shown.length === ta.value.length) {
      const a = ta.selectionStart, e = ta.selectionEnd;
      ta.value = shown;
      ta.setSelectionRange(a, e);
    }
    // the last marker of a citation taken out of the text (not cut: a cut is a move, the marker comes back where it is pasted):
    // the edit is not made, the claim is asked about
    const sec0 = section(sid);
    const ask = asking && !ta._noAsk;
    asking = false;
    if (ask && sec0 && C.isV2(S.doc)) {
      const lost = C.lostCites(S.doc, sec0, gid, bulletsMarkdown(ta.value));
      if (lost.length) {
        const keep = C.getText(sec0, gid);
        ta.value = bulletsDisplay(keep);
        drafts.set(key, ta.value);
        paint(); autosize(ta);
        askLostCites(lost);
        return;
      }
    }
    drafts.set(key, ta.value);
    let absorbed = null, caret = ta.selectionStart;
    change(() => {
      const q = section(sid);
      if (!q) return;
      let v = bulletsMarkdown(ta.value);
      // `$$ … $$`, an image or a table written here becomes a block with a claim of its own, linked to it; its marker stays
      if (C.isV2(S.doc)) {
        const r = C.absorbBlocks(S.doc, q, gid, v);
        if (r.made.length) { v = r.text; absorbed = r; caret = r.map(caret); autoLayout(); }
        // a citation written here ([@key], [[note|@key]]) becomes a claim with a marker, to be linked to other places too
        const c = C.absorbCites(S.doc, q, gid, v, { link: citeLink });
        if (c.made.length) { v = c.text; absorbed = c; caret = c.map(caret); }
      }
      C.setText(q, gid, v);
      // a marker typed, pasted or deleted here: the links of its block follow (see core.js)
      if (C.isV2(S.doc)) C.placeBlocks(S.doc, new Set([q.id + '|' + (gid || '')]));
    });
    if (absorbed) {
      ta.value = bulletsDisplay(absorbed.text);
      ta.setSelectionRange(caret, caret);   // where the caret was, carried over what was replaced (typing goes on where it was)
      drafts.set(key, ta.value);
      breakUndo = true;
      requestRender();   // the new claims in the margin, the block below the text
    }
    paint();
    autosize(ta);
  };
  ta.addEventListener('input', sync);
  // A marker is one thing: Backspace and Delete remove it whole, the arrow keys step over it, nothing is typed into it.
  ta.addEventListener('keydown', e => {
    if (e.key === 'Backspace' || e.key === 'Delete') asking = true;
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey || ta.selectionStart !== ta.selectionEnd) return;
    const pos = ta.selectionStart, ms = markerRanges(ta.value);
    const before = ms.find(r => pos > r.a && pos <= r.b), after = ms.find(r => pos >= r.a && pos < r.b);
    if (e.key === 'Backspace' && before) { e.preventDefault(); replaceRange(ta, before.a, before.b, ''); sync(); }
    else if (e.key === 'Delete' && after) { e.preventDefault(); replaceRange(ta, after.a, after.b, ''); sync(); }
    else if (e.key === 'ArrowLeft' && !e.shiftKey && before) { e.preventDefault(); ta.setSelectionRange(before.a, before.a); }
    else if (e.key === 'ArrowRight' && !e.shiftKey && after) { e.preventDefault(); ta.setSelectionRange(after.b, after.b); }
  });
  ta.addEventListener('beforeinput', e => {
    if (!String(e.inputType).startsWith('insert')) return;
    const a = ta.selectionStart, b = ta.selectionEnd, inside = x => markerRanges(ta.value).some(r => x > r.a && x < r.b);
    if (inside(a) || inside(b)) e.preventDefault();
  });
  ta.addEventListener('keydown', e => {
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key !== 'Enter' && e.key !== 'Tab') return;
    const v = ta.value, pos = ta.selectionStart;
    const ls = v.lastIndexOf('\n', pos - 1) + 1, nl = v.indexOf('\n', pos), le = nl < 0 ? v.length : nl;
    const line = v.slice(ls, le), m = listLine(line);
    if (e.key === 'Enter') {
      // Enter continues a list and ends it on an empty item; anywhere else it is a line break (two of them: a new paragraph).
      if (!m) return;
      e.preventDefault();
      if (C.trimmed(m.content) === '') replaceRange(ta, ls, le, ''); else replaceRange(ta, pos, ta.selectionEnd, '\n' + m.indent + m.nextMarker);
      sync();
    } else if (!e.shiftKey) {
      e.preventDefault();
      if (m) replaceRange(ta, ls, ls, m.step); else replaceRange(ta, pos, ta.selectionEnd, '\t');
      if (m) ta.setSelectionRange(pos + m.step.length, pos + m.step.length);
      sync();
    } else {
      e.preventDefault();
      if (m && m.indent.length) {
        const n = Math.min(m.indent.length, m.step.length);
        replaceRange(ta, ls, ls + n, '');
        ta.setSelectionRange(Math.max(ls, pos - n), Math.max(ls, pos - n));
        sync();
      }
    }
  });
  return h('div', { class: 'pwrap' }, hl, view, ta, dock);
}

/** Where the markers of blocks stand in a text: [{ a, b, cid }]. */
function markerRanges(text) {
  const blocks = C.blocksById(S.doc), r = [];
  for (const m of text.matchAll(C.MARK_RE)) if (blocks.has(m[1])) r.push({ a: m.index, b: m.index + m[0].length, cid: m[1] });
  return r;
}

/** A text as DOM (richNodes), with each block shown where its marker stands (a block that is switched off as a chip, struck
 *  through). Blanks next to a block are dropped: the block is a paragraph of its own. */
function markedNodes(text, sid) {
  const blocks = C.blocksById(S.doc), parts = C.splitMarkers(text, blocks), off = C.plan(S.doc).hidden;
  let at = 0;   // where the part starts in `text`
  return parts.flatMap((x, i) => {
    const start = at;
    if (typeof x === 'string') {
      at += x.length;
      // what follows a block starts on a line of its own: the blanks between are dropped
      const prev = parts[i - 1], afterBlock = i > 0 && prev && typeof prev !== 'string' && !blocks.get(prev.cid).cite;
      const s = afterBlock ? x.replace(/^\s+/, '') : x;
      return s ? richNodes(s, start + x.length - s.length) : [];
    }
    at += C.markerOf(x.cid).length;
    const it = blocks.get(x.cid), b = it.p;
    // a chip can be taken and put somewhere else in the text (or in the text of another heading)
    const grab = chip => { chip.dataset.cid = x.cid; chip.dataset.at = String(start); chip.dataset.len = String(C.markerOf(x.cid).length); return chip; };
    if (it.cite) return [grab(citeChip(b))];
    if (off.has(b.id)) return [grab(blockChip(b))];
    // the marker stays (a chip, where it stands in the text) and the block is shown right below it
    const el = proseBlock(b, C.kind(b), sid);
    el.classList.add('pblk');
    const rm = h('button', { class: 'pblk-x', title: 'Take this out of the text (the block stays on the Map)', onclick: ev => { ev.stopPropagation(); unplaceBlock(x.cid); } }, '×');
    el.append(rm);
    if (b.src) el.append(srcDot(b));
    el.addEventListener('contextmenu', ev => {
      if (isTextTarget(ev.target)) return;
      ev.preventDefault(); ev.stopPropagation();
      showMenu(ev.clientX, ev.clientY, [{ label: b.src ? 'Source…' : 'Add source…', action: () => openSource(b.id) }]);
    });
    return [grab(blockChip(b)), el];
  });
}

/** The place in the source of a text field for a point on the screen, in the shown text of `view`: { off, x, y, h } (the line at
 *  which the caret would stand), or null when there is no text. */
function sourceAt(view, px, py) {
  const walker = D.createTreeWalker(view, 4), range = D.createRange();   // 4: text nodes
  let best = null;
  const consider = (off, rects, side) => {
    for (const r of rects) {
      if (!r.height) continue;
      const dy = py < r.top ? r.top - py : py > r.bottom ? py - r.bottom : 0, x = side === 'l' ? r.left : r.right, d = dy * 1000 + Math.abs(px - x);
      if (!best || d < best.d) best = { d, off, x, y: r.top, h: r.height };
    }
  };
  for (let n; (n = walker.nextNode());) {
    const el = n.parentElement && n.parentElement.closest('[data-ss]');
    if (!el || !view.contains(el) || n.parentElement.closest('.pblk')) continue;
    const ss = +el.dataset.ss, sl = +el.dataset.sl;
    range.selectNodeContents(n);
    const box = range.getBoundingClientRect();
    if (py < box.top - 30 || py > box.bottom + 30) continue;
    if (el.dataset.plain === '1') {
      for (let i = 0; i < n.length; i++) {
        range.setStart(n, i); range.setEnd(n, i + 1);
        const rs = [...range.getClientRects()];
        consider(ss + i, rs, 'l');
        if (i === n.length - 1) consider(ss + i + 1, rs, 'r');
      }
    } else {
      range.selectNodeContents(n);
      const rs = [...range.getClientRects()];
      if (rs.length) { consider(ss, [rs[0]], 'l'); consider(ss + sl, [rs[rs.length - 1]], 'r'); }
    }
  }
  return best;
}

/** A marker chip of the shown text is taken with the pointer and put down in the text: of this field or of another one (the
 *  marker is put in first and taken out after, so that it is never gone: no question about deleting it). A click is a click. */
function dragMarker(e, chip, ta) {
  const x0 = e.clientX, y0 = e.clientY, W = win();
  let moved = false, target = null;
  const ghost = h('div', { class: 'pghost' }, chip.textContent), caret = h('div', { class: 'pcaret' });
  const aim = (ev, rr) => {
    // the text under the pointer: the shown text of a field, or the backdrop of the one that is edited (same layout)
    const hit = shadow.elementsFromPoint(ev.clientX, ev.clientY).find(x => x.classList && (x.classList.contains('pview') || (x.classList.contains('pedit') && x.tagName === 'TEXTAREA')));
    const tta = hit && (hit.tagName === 'TEXTAREA' ? hit : hit.parentElement.querySelector('textarea.pedit'));
    const lay = tta && (tta.parentElement.querySelector('.pview').offsetParent ? tta.parentElement.querySelector('.pview') : tta.parentElement.querySelector('.phl'));
    const at = lay ? sourceAt(lay, ev.clientX, ev.clientY) : null;
    target = at ? { ta: tta, off: at.off } : null;
    caret.style.display = at ? '' : 'none';
    if (at) { caret.style.left = at.x - rr.left + 'px'; caret.style.top = at.y - rr.top + 'px'; caret.style.height = at.h + 'px'; }
  };
  const mv = ev => {
    if (!moved) { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) <= 4) return; moved = true; rootEl.append(caret, ghost); }
    // in the coordinates of the view (a fixed position would be off wherever Obsidian shifts or scales what the view lies in)
    const rr = rootEl.getBoundingClientRect();
    ghost.style.left = ev.clientX - rr.left + 6 + 'px'; ghost.style.top = ev.clientY - rr.top + 6 + 'px';
    aim(ev, rr);
  };
  const up = ev => {
    W.removeEventListener('pointermove', mv); W.removeEventListener('pointerup', up); W.removeEventListener('pointercancel', up);
    ghost.remove(); caret.remove();
    const at = +chip.dataset.at, len = +chip.dataset.len;
    if (!moved) { ta.focus(); ta.setSelectionRange(at + len, at + len); return; }   // a click: the caret goes behind the marker
    if (ev.type !== 'pointerup' || !target) return;
    const mk = ta.value.slice(at, at + len), edit = (f, v) => { f._noAsk = true; f.value = v; f.dispatchEvent(new W.Event('input')); f._noAsk = false; };
    // the marker out of a text (with the one blank it leaves doubled)
    const without = (v, a) => { let s = a, e2 = a + len; if (v[s - 1] === ' ' && (e2 >= v.length || /\s/.test(v[e2]))) s--; else if (v[e2] === ' ' && (s === 0 || /\s/.test(v[s - 1]))) e2++; return v.slice(0, s) + v.slice(e2); };
    if (target.ta === ta) {
      if (target.off >= at && target.off <= at + len) return;
      const v = without(ta.value, at), shift = ta.value.length - v.length, to = target.off > at ? target.off - shift : target.off;
      edit(ta, v.slice(0, to) + mk + v.slice(to));
    } else {
      edit(target.ta, target.ta.value.slice(0, target.off) + mk + target.ta.value.slice(target.off));
      edit(ta, without(ta.value, at));
    }
  };
  W.addEventListener('pointermove', mv); W.addEventListener('pointerup', up); W.addEventListener('pointercancel', up);
}
/** The marker of a claim with a citation: neutral (not a hue of a section, not the colour of a block), with the keys it cites. */
function citeChip(p) {
  const text = p.claim !== undefined ? p.claim : p.text, keys = C.citeKeys(text), label = keys.map(k => '@' + k).join(', ');
  return h('span', { class: 'pchip cite', title: 'Cited here: ' + text + ' (' + p.cid + ')' }, label.length > 40 ? label.slice(0, 40) + '…' : label);
}

/** A dialog with buttons: resolves to the `value` of the one pressed ('cancel' for Escape). The last button has the focus. */
function askChoice(message, options) {
  return new Promise(resolve => {
    const done = v => { el.remove(); rootEl.removeEventListener('keydown', onKey, true); resolve(v); };
    const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done('cancel'); } };
    const btns = options.map(o => { const b = h('button', { class: o.danger ? 'danger' : '' }, o.label); b.addEventListener('click', () => done(o.value)); return b; });
    const el = h('div', { class: 'dlg-back' }, h('div', { class: 'dlg' }, h('div', { class: 'dlg-msg' }, message), h('div', { class: 'dlg-btns' }, ...btns)));
    rootEl.append(el);
    rootEl.addEventListener('keydown', onKey, true);
    btns[btns.length - 1].focus();
  });
}

/** The last marker of these claims was taken out of the text: the claim, or only its citation, or neither. */
async function askLostCites(cids) {
  for (const cid of cids) {
    const note = S.doc.unplaced.find(n => n.cid === cid);
    const p = note || S.doc.sections.flatMap(s => s.paragraphs).find(q => q.cid === cid);
    if (!p) continue;
    const full = note ? note.text : p.claim, heading = !note && C.kind(p) === 'group', pure = !note && C.isPureCite(p);
    const claim = [...full].length > 70 ? [...full].slice(0, 70).join('') + '…' : full;
    const options = [];
    if (note) {
      options.push({ label: 'Delete the note', value: 'note', danger: true }, { label: 'Only take it out of the paper (the note stays on the Map)', value: 'unlink' });
    } else {
      if (!heading) options.push({ label: pure ? 'Delete the claim' : 'Delete the whole claim', value: 'claim', danger: true });
      if (!pure) options.push({ label: 'Only remove the citation from the claim', value: 'cite' });
    }
    options.push({ label: 'Cancel', value: 'cancel' });
    const v = await askChoice(`That was the last place that cites “${claim}”. What should happen to it?`, options);
    if (destroyed) return;
    if (v === 'note') act(() => { S.doc.unplaced = S.doc.unplaced.filter(n => n.cid !== cid); S.selection.delete(p.id); dropRefs([cid]); });
    else if (v === 'unlink') act(() => { const n = S.doc.unplaced.find(q => q.cid === cid); if (n) n.to = ''; });
    else if (v === 'claim') act(() => {
      for (const s of S.doc.sections) { const k = s.paragraphs.findIndex(q => q.cid === cid); if (k >= 0) { s.paragraphs.splice(k, 1); C.normalizeGroups(s); } }
      dropRefs([cid]);
      S.selection.delete(p.id);
    });
    else if (v === 'cite') act(() => { const q = paragraph(p.id); if (q) q.claim = C.stripCites(q.claim); });
    else break;
  }
}

/** The marker of block `cid` out of the text it is in, and with it the link to the claim. */
function unplaceBlock(cid) {
  act(() => { C.removeMarkers(S.doc, [cid]); C.placeBlocks(S.doc, true); });
}
function blockChip(p) {
  const k = C.kind(p), f = C.figure(p);
  const label = k === 'figure' ? C.trimmed(f.caption) || f.path : k === 'table' ? 'Table' + (C.trimmed(p.claim) ? ': ' + C.trimmed(p.claim) : '') : C.equation(p);
  const short = [...label].length > 36 ? [...label].slice(0, 36).join('') + '…' : label;
  const off = C.plan(S.doc).hidden.has(p.id);
  return h('span', { class: 'pchip' + (off ? ' off' : ''), title: (off ? 'Switched off: not in the paper. ' : '') + label + ' (' + p.cid + ')' }, icon(ICONS[k], 11), short);
}

/** A claim field of Prose, shown with its styles and links until it is focused, as the paragraphs are: the text field lies
 *  invisibly on top, and a click on a link opens it. `cls` is given to the shown text too, so both look the same. */
function richClaim(ta, cls) {
  const view = h('div', { class: 'cview ' + (cls || '') });
  const paint = () => view.replaceChildren(...(ta.value ? richNodes(ta.value) : [h('span', { class: 'ph' }, ta.placeholder)]));
  paint();
  ta.addEventListener('input', paint);
  ta.addEventListener('mousedown', e => {
    if (e.button !== 0 || shadow.activeElement === ta) return;
    const hit = [...view.querySelectorAll('.r-link')].find(l => [...l.getClientRects()].some(r => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom));
    if (hit) { e.preventDefault(); openLink({ link: hit.dataset.link, url: !!hit.dataset.url }); }
  });
  return h('div', { class: 'cwrap' }, ta, view);   // the field first: a query for the field by its class finds it, not the view
}

const FIGURE_EXT = ['png', 'jpg', 'jpeg', 'gif', 'tiff', 'tif', 'svg', 'webp', 'bmp', 'pdf'];
const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/bmp': 'bmp', 'image/tiff': 'tiff', 'application/pdf': 'pdf' };

/** The image files on the clipboard (a screenshot, an image copied from a browser or an editor), named the way Obsidian names a
 *  pasted image when they have no name of their own. */
/** The absolute path of a file that comes from the disk (a drop, a copied file); its name if the shell does not tell. */
function filePath(f) {
  try { const p = window.require('electron').webUtils.getPathForFile(f); if (p) return p; } catch { /* older Electron */ }
  return f.path || '';
}

function clipboardImages(e) {
  const out = [], stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  for (const f of [...(e.clipboardData ? e.clipboardData.files : [])]) {
    const extn = IMAGE_TYPES[f.type];
    if (!extn) continue;
    const named = f.name && f.name !== 'image.png' && /\.[A-Za-z0-9]+$/.test(f.name);
    const g = named ? f : new (win().File)([f], `Pasted image ${stamp}${out.length ? '-' + out.length : ''}.${extn}`, { type: f.type });
    g.srcHint = filePath(f) || (named ? f.name : '');
    out.push(g);
  }
  return out;
}

/** Pasted images become figures: on the Map where the pointer last was (else the middle of the view), in Prose below the paragraph
 *  that has the focus (else at the end of the section that was touched last). */
/** Where an image copied from a browser came from: a web address on the clipboard. */
function urlHint(e) {
  const d = e.clipboardData;
  if (!d) return '';
  const u = (d.getData('text/uri-list').split('\n').find(l => /^https?:\/\//.test(l)) || '').trim();
  if (u) return u;
  const t = d.getData('text/plain').trim();
  if (/^https?:\/\/\S+$/.test(t)) return t;
  const m = /<img[^>]+src="(https?:[^"]+)"/i.exec(d.getData('text/html'));
  return m ? m[1] : '';
}

async function pasteImages(files, hint = '') {
  let rs;
  try { rs = await host.importImages(files); } catch { setStatus('Could not add the image'); return; }
  if (!rs.length || destroyed) return;
  if (S.level === 'map') {
    const c = S.pointerWorld || toWorld({ x: S.viewport.w / 2, y: S.viewport.h / 2 });
    rs.forEach((r, k) => addFigureRef(r, { x: c.x + k * 30, y: c.y + k * 30 }, files[k]?.srcHint || hint));
    return;
  }
  const md = rs.map(r => `![${r.name}](${r.rel})`);
  // the source is put on the figure once it is a block (a moment after the text has been read)
  const setSrc = () => change(() => { rs.forEach((r, k) => { const q = S.doc.sections.flatMap(x => x.paragraphs).find(x => C.kind(x) === 'figure' && C.figure(x).path === r.rel && !x.src); if (q) q.src = files[k]?.srcHint || hint; }); });
  // into the text field that has the caret: there the image becomes a block with a claim, and its marker stands at the caret
  const ta = shadow.activeElement;
  if (ta && ta.classList && ta.classList.contains('pedit')) {
    replaceRange(ta, ta.selectionStart, ta.selectionEnd, md.join(' '));
    if (ta.isConnected && ta.value.includes('![')) ta.dispatchEvent(new (win().Event)('input'));
    setSrc(); setTimeout(() => { if (!destroyed) { setSrc(); requestRender(); } }, 0);
    return;
  }
  const row = ta && ta.closest ? ta.closest('.prow') : null;
  const s = (row && section(row.dataset.sec)) || section(S.lastSection) || S.doc.sections[S.doc.sections.length - 1];
  if (!s) { setStatus('Add a section first'); return; }
  // else at the end of the text of the section
  act(() => {
    const v = C.getText(s, ''), r = C.absorbBlocks(S.doc, s, '', (C.trimmed(v) ? v + '\n\n' : '') + md.join('\n\n'));
    C.setText(s, '', r.text);
    autoLayout();
    S.lastSection = s.id;
    setSrc();
  });
}

/** A single-paragraph text field that grows: Enter does not insert a line break. */
/** A field that is found again after a redraw (the caret goes back into it): see render(). */
const keyed = (key, el) => { el.dataset.key = key; return el; };

function lineField(cls, value, placeholder, onInput) {
  const ta = h('textarea', { class: cls, rows: 1, placeholder, value });
  ta.addEventListener('keydown', e => { if (e.key === 'Enter') e.preventDefault(); });
  ta.addEventListener('input', () => { onInput(ta.value.replaceAll('\n', ' ')); autosize(ta); });
  return ta;
}

function setHighlight(id) {
  S.highlight = id;
  shadow.querySelectorAll('.prow.highlight').forEach(r => r.classList.remove('highlight'));
  if (id) { const r = shadow.querySelector(`.prow[data-id="${id}"], .prow[data-ids~="${id}"]`); if (r) r.classList.add('highlight'); }
}

/** The element of Prose to keep in place over a redraw: the field with the focus when it is in view, else the first field in view. */
function proseAnchor(sc) {
  const box = sc.getBoundingClientRect(), seen = el => { const r = el.getBoundingClientRect(); return r.bottom > box.top && r.top < box.bottom; };
  const a = shadow.activeElement;
  let el = a && a.dataset && a.dataset.key && sc.contains(a) && seen(a) ? a : null;
  if (!el) for (const x of sc.querySelectorAll('[data-key]')) { if (x.getBoundingClientRect().bottom > box.top) { el = x; break; } }
  return el ? { key: el.dataset.key, off: el.getBoundingClientRect().top - box.top } : null;
}

function renderProse(main) {
  mapEl = null;
  let sc = shadow.getElementById('prose');
  const fresh = !sc, top = sc ? sc.scrollTop : 0;
  // What is at the top of the view (or the field being typed in) stays where it is on the screen, whatever changed above it
  // (a merge with changes made elsewhere): its key and its distance from the top of the view.
  const anchor = fresh ? null : proseAnchor(sc);
  if (fresh) {
    sc = h('div', { id: 'prose', class: S.fade ? 'fade' : '' });
    // Whatever was touched last decides where the Map centers.
    sc.addEventListener('focusin', e => { const r = e.target.closest('[data-sec]'); if (r) S.lastSection = r.dataset.sec; });
    // Pinching and Ctrl+scroll do nothing in Prose.
    sc.addEventListener('wheel', e => { if (e.ctrlKey || e.metaKey) e.preventDefault(); }, { passive: false });
    main.replaceChildren(sc);
  }
  // cid -> (paragraph, section index), for dependency dots.
  const deps = new Map();
  S.doc.sections.forEach((s, i) => { for (const p of s.paragraphs) if (p.cid) deps.set(p.cid, [p.id, i]); });

  const numbers = C.numbering(S.doc);   // 1, 1.1, 1.1.1 … as LaTeX numbers them
  const pl = C.plan(S.doc);             // what is not shown (blocks that are switched off), and what is shown below another claim
  // The claim in the left margin, right-aligned toward the text, with one dot per dependency. `o.from`: the title of the block
  // that is off, when this claim is shown here because the claim above it needs it.
  const claimRow = (p, o) => {
    const id = p.id, kind = C.kind(p), sid = o.sid;
    const claimField = lineField('', p.claim, 'add claim', v => change(() => { const q = paragraph(id); if (q) q.claim = v; }));
    claimField.dataset.key = 'claim:' + id;
    styleable(claimField);
    if (S.focusClaim === id) claimField.dataset.autofocus = 'end';
    // Enter ends the claim and goes on to the paragraph
    claimField.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.isComposing) return;
      const t = shadow.querySelector(`.prow[data-ids~="${id}"] .pedit`);
      if (t) { e.preventDefault(); t.focus(); t.setSelectionRange(t.value.length, t.value.length); }
    });
    const note = h('div', { class: 'mnote', style: { '--hue': o.hu } }, o.from != null && h('div', { class: 'pulled-from', title: 'Shown here because the claim above needs it. Its block is switched off, so it is not in the paper anywhere else.' }, '↳ from ' + (o.from || 'a block')), richClaim(claimField));
    const dots = p.needs.filter(cid => deps.has(cid)).map(cid => {
      const [did, si] = deps.get(cid);
      const d = h('b', { title: 'Depends on ' + cid, style: { '--hue': hue(si) } });
      d.addEventListener('mouseenter', () => setHighlight(did));
      d.addEventListener('mouseleave', () => { if (S.highlight === did) setHighlight(null); });
      d.addEventListener('click', () => {
        const r = shadow.querySelector(`.mnote[data-id="${did}"], .prow[data-id="${did}"]`);
        if (r) r.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      return d;
    });
    if (dots.length) note.append(h('div', { class: 'dots' }, dots));
    if (o.from == null) {
      note.append(h('div', { class: 'padd-tools' },
        h('button', { class: 'padd-after', title: 'Move this claim up', onclick: () => moveProseClaim(id, -1) }, '↑'),
        h('button', { class: 'padd-after', title: 'Move this claim down', onclick: () => moveProseClaim(id, 1) }, '↓'),
        C.isCard(p) && h('button', { class: 'padd-after', title: 'Expand this claim into a subsection', onclick: () => expandClaim(id) }, '↳'),
        h('button', { class: 'padd-after', title: 'New claim below', onclick: () => addProseClaim(sid, id) }, '+')));
    }
    note.dataset.id = id;
    if (kind === 'prose') return note;   // the text is not the claim's: it is the heading's (see regionRow)
    const row = h('div', { class: 'prow' + (o.rail ? ' rail' : '') + (o.from != null ? ' pulled' : ''), data: { id, sec: sid }, style: { '--hue': o.hu, '--depth': o.depth } },
      h('div', { class: 'hl' }, ), note, proseBlock(p, kind, sid));
    return row;
  };

  // The claims of a section or subsection (a list in the margin) beside its text (one field), and below them whatever is
  // there as a block of its own. A claim's own prose does not exist any more: all text belongs to a heading.
  const regionRow = (s, gid, hu, rail, depth) => {
    const sid = s.id, of = C.groupOf(s), notes = [], ids = [];
    s.paragraphs.forEach((p, k) => {
      if ((of[k] || '') !== gid) return;
      if (C.isText(p)) { ids.push(p.id); return; }
      if (!C.isCard(p) || pl.hidden.has(p.id)) return;
      ids.push(p.id);
      notes.push(claimRow(p, { sid, hu, rail, depth }));
      // the claims of a block that is off that this claim needs, below it
      for (const q of pl.pulled.get(p.id) || []) {
        const qs = S.doc.sections.find(x => x.paragraphs.includes(q));
        notes.push(claimRow(q, { sid: qs.id, hu: hue(S.doc.sections.indexOf(qs)), rail: false, depth: 0, from: qs.title }));
      }
    });
    return h('div', { class: 'prow rgrow' + (rail ? ' rail' : ''), data: { ids: ids.join(' '), sec: sid }, style: { '--hue': hu, '--depth': depth } },
      h('div', { class: 'hl' }), h('div', { class: 'mcol' }, ...notes),
      h('div', { class: 'pblock' }, textEditor(sid, gid, ids)));
  };

  const inner = h('div', { class: 'inner' });
  inner.append(h('div', { class: 'top' },
    keyed('ptitle', lineField('ptitle', S.doc.title, 'Untitled paper', v => change(() => { S.doc.title = v; }))),
    keyed('pthesis', lineField('pthesis', S.doc.thesis, 'One sentence for the whole paper', v => change(() => { S.doc.thesis = v; })))));

  S.doc.sections.forEach((s, i) => {
    const sid = s.id, hu = hue(i), secOff = pl.secOff.has(sid);
    if (!secOff) {
      const title = h('input', { value: s.title, placeholder: 'Section title', data: { key: 'stitle:' + sid } });
      if (S.focusSection === sid) title.dataset.autofocus = 'select';
      title.addEventListener('input', () => change(() => { const q = section(sid); if (q) q.title = title.value; }));
      inner.append(h('div', { class: 'sechead', data: { id: sid, sec: sid }, style: { '--hue': hu } }, h('i'), h('span', { class: 'num' }, numbers.sections.get(sid)), title));
      inner.append(regionRow(s, '', hu, false, 0));
    }
    const of = C.groupOf(s), path = C.pathOf(s);
    s.paragraphs.forEach((p, k) => {
      const kind = C.kind(p), id = p.id, depth = Math.max(0, path[k].length - 1);
      if (kind === 'groupEnd' || pl.hidden.has(id)) return;
      if (kind === 'group') {
        // The title in the paper, and at the top of the rail the same title in small caps (both editable), or, for a subsection
        // that was expanded from a claim, that claim (with its dependency dots). Deeper subsections are indented.
        const b = h('input', { class: 'gt', value: C.groupName(p), placeholder: 'Subsection title', data: { key: 'gt:' + id } });
        const lvl = C.level(p), size = { 2: 17, 3: 15, 4: 13.5, 5: 13 }[lvl];
        b.style.fontSize = size + 'px';
        if (lvl >= 4) b.style.fontStyle = 'italic';
        const num = h('span', { class: 'num', style: { fontSize: size + 'px', fontStyle: lvl >= 4 ? 'italic' : null } }, numbers.headings.get(id));
        b.addEventListener('input', () => change(() => { const q = paragraph(id); if (q) C.setGroupName(q, b.value); }));
        let a;
        if (p.cid || p.claim) {
          const f = lineField('gm claim', p.claim, 'add claim', v => change(() => { const q = paragraph(id); if (q) q.claim = v; }));
          f.dataset.key = 'claim:' + id;
          styleable(f);
          a = richClaim(f, 'gm claim');
        } else {
          a = h('input', { class: 'gm', value: C.groupName(p), placeholder: 'group', data: { key: 'gm:' + id } });
          a.addEventListener('input', () => { change(() => { const q = paragraph(id); if (q) C.setGroupName(q, a.value); }); b.value = a.value; });
          b.addEventListener('input', () => { a.value = b.value; });
        }
        const del = h('button', { class: 'gdel', title: 'Remove this subsection (what is in it stays)', onclick: () => ungroup(id) }, '×');
        inner.append(h('div', { class: 'ghead rail', data: { id, sec: sid }, style: { '--hue': hu, '--depth': depth, '--level': C.level(p) } }, a, h('i'), num, b, del));
        inner.append(regionRow(s, id, hu, true, depth));
        return;
      }
      if (kind === 'prose') return;   // claims and text are in the row of their heading
      if (C.isBlock(p)) return;        // a block is where its markers are in the text (and below that text)
      inner.append(claimRow(p, { sid, hu, rail: !!of[k], depth }));
    });
    if (!secOff) inner.append(h('div', { class: 'padd', data: { sec: sid } }, h('button', { title: 'Add a claim with its paragraph to this section', onclick: () => addProseClaim(sid, null) }, '+ Add claim')));
  });
  inner.append(h('div', { class: 'padd sec' }, h('button', { title: 'Add a section', onclick: addProseSection }, '+ Add section')));
  sc.replaceChildren(h('div', { class: 'sheet' }, inner));
  autosizeAll();
  if (!fresh) {
    sc.scrollTop = top;
    const el = anchor && sc.querySelector(`[data-key="${CSS.escape(anchor.key)}"]`);
    if (el) sc.scrollTop += el.getBoundingClientRect().top - sc.getBoundingClientRect().top - anchor.off;
  } else if (S.lastSection) {
    const el = sc.querySelector(`.sechead[data-id="${S.lastSection}"]`);
    if (el) el.scrollIntoView({ block: 'start' });
  }
  if (S.jump) { const id = S.jump; S.jump = null; flashHeading(id); }
  // from the LaTeX view: the paragraph a line came from, lit up for a moment
  if (typeof S.tex.scrollTo === 'string') {
    const id = S.tex.scrollTo, el = sc.querySelector(`.prow[data-id="${id}"], .prow[data-ids~="${id}"]`);
    S.tex.scrollTo = null;
    if (el) {
      el.scrollIntoView({ block: 'center' });
      setHighlight(id);
      setTimeout(() => { if (S.highlight === id) setHighlight(null); }, 1600);
    }
  }
  if (S.highlight) setHighlight(S.highlight);
}

function proseBlock(p, kind, sid) {
  const id = p.id, el = h('div', { class: 'pblock' });
  if (kind === 'table') { el.append(tableGrid(id, C.tableRows(p), 13, true)); return el; }
  let shown;
  if (kind === 'figure') {
    const f = C.figure(p), url = f && imageURL(f.path);
    shown = h('div', { class: 'pfig' });
    if (url && isPdf(f)) shown.append(pdfFigure(url, () => {}));
    else if (url) {
      const img = h('img', { src: url, alt: '' });
      img.addEventListener('error', () => img.replaceWith(missing('Missing image ' + f.path)));
      shown.append(img);
    } else shown.append(missing('Missing image ' + (f ? f.path : '')));
    if (!S.sourceOpen.has(id)) shown.append(h('div', { class: 'cap' }, f ? f.caption : ''));   // while edited, the field below is the caption
  } else {
    shown = h('div', { class: 'peq' }, mathEl(C.equation(p), true) || C.equation(p));
  }
  shown.title = 'Click to edit the Markdown source';
  shown.addEventListener('click', () => {
    if (S.sourceOpen.has(id)) S.sourceOpen.delete(id); else S.sourceOpen.add(id);
    S.lastSection = sid;
    requestRender();
  });
  el.append(shown);
  if (S.sourceOpen.has(id) && kind === 'figure') {
    // a figure: only its caption is edited (the path stays hidden; its source is the ⓘ)
    const f = C.figure(p);
    const ta = h('textarea', { class: 'pcap', rows: 1, placeholder: 'Caption', value: f ? f.caption : '', data: { key: 'cap:' + id, autofocus: 'end' } });
    ta.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); ta.blur(); } });
    ta.addEventListener('input', () => {
      change(() => { const q = paragraph(id), g = q && C.figure(q); if (g) q.text = `![${C.oneLine(ta.value).replaceAll('](', '] (')}](${g.path})`; });
      autosize(ta);
    });
    ta.addEventListener('blur', () => { if (!rendering) { S.sourceOpen.delete(id); requestRender(); } });
    el.append(ta);
  } else if (S.sourceOpen.has(id)) {
    const ta = h('textarea', { class: 'psrc', rows: 1, value: p.text, data: { key: 'src:' + id } });
    ta.addEventListener('input', () => { change(() => { const q = paragraph(id); if (q) q.text = ta.value; }); autosize(ta); });
    // The rendered block above follows once the field is left.
    ta.addEventListener('blur', () => { if (!rendering) requestRender(); });
    el.append(ta);
  }
  return el;
}


// ---- LaTeX and PDF ----
// Both are made from the document and are read-only here: the text is edited in Map and Prose. The LaTeX is
// remade on every render (it is cheap), the PDF when asked for (Compile) and when the PDF view opens on a LaTeX
// text it has not been made from.

const time = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** The template the document asks for (front matter `latex:`), else "article", else the first there is. */
function templateOf() {
  const list = S.tex.templates || Latex.BUILTIN, want = Latex.front(S.doc, 'latex');
  return list.find(t => t.name === want) || list.find(t => t.name === 'article') || list[0];
}

/** The citation keys that are known: those of the folder's .bib files, and those the PDF is made with from the library (see
 *  `refreshPending`). Null when the folder has not been looked at yet. */
function knownKeys() {
  const info = S.tex.info;
  return info ? new Set([...info.bibKeys, ...(S.tex.pending ? S.tex.pending.found : [])]) : null;
}

let latexCache = { key: null, value: null };
/** The document as LaTeX now: { tex, warnings, cites, … } (see latex.js). */
function latexResult() {
  const info = S.tex.info, t = templateOf(), known = knownKeys();
  const key = [currentText(), t.name, t.text, info ? info.bibFiles.join(',') + '|' + [...known].join(',') : ''].join('\0');
  if (latexCache.key === key) return latexCache.value;
  const value = Latex.toLatex(S.doc, {
    template: t.text, figurePath: host.latex ? host.latex.figurePath : null, figureWidthIn: host.latex ? host.latex.figureWidthIn : null,
    bibFiles: info ? info.bibFiles : [], bibKeys: known,
  });
  latexCache = { key, value };
  return value;
}

/** The template this computer shows the PDF with, when it is not the document's: chosen in the PDF view, kept per computer and
 *  document (not in the note), so everyone may preview with a template of their own. The .tex in the folder, which goes to
 *  Overleaf and comes back from it, is always made with the document's template. */
function previewTemplateOf() {
  const want = S.tex.preview, list = S.tex.templates || Latex.BUILTIN;
  if (!want || want === templateOf().name) return null;
  return list.find(t => t.name === want) || null;
}
let previewCache = { key: null, tex: null };
/** The LaTeX the PDF is made from: the document's, or the same text in the preview template. */
function pdfTex() {
  const t = previewTemplateOf(), doc = latexResult().tex;
  if (!t) return doc;
  const key = doc + '\0' + t.name + '\0' + t.text;
  if (previewCache.key !== key) previewCache = { key, tex: Latex.toLatex(S.doc, { ...exportOpts(), template: t.text }).tex };
  return previewCache.tex;
}

/** Copy the entries the text cites from a Zotero export in the Archipelago folder into the document's .bib. */
async function syncBib() {
  if (!host.latex || !host.latex.syncBib) return;
  const cites = [...latexResult().cites];
  if (!cites.length) return;
  const r = await host.latex.syncBib(cites);
  if (r.added.length) { S.tex.info = await host.latex.info(); setStatus(`Added to the .bib: ${r.added.join(', ')}`); }
}

/** What the text cites that the folder's .bib lacks and the library can supply (a Zotero export, literature notes). The PDF is made
 *  with these entries from the cache; the .bib itself is only extended when the project is synced with Overleaf or zipped. */
async function refreshPending() {
  if (!host.latex || !host.latex.pendingBib) return;
  const cites = [...latexResult().cites];
  S.tex.pending = cites.length ? await host.latex.pendingBib(cites) : { found: [], entries: [], missing: [] };
}

/** Ask the vault for templates and .bib files again (they may have changed since), and compile for the PDF view. */
async function enterLatex() {
  if (!host.latex) return;
  try {
    const [templates, info] = await Promise.all([host.latex.templates(), host.latex.info()]);
    if (destroyed) return;
    S.tex.templates = templates;
    S.tex.info = info;
    await refreshPending();
    if (S.tex.preview === null && host.latex.previewTemplate) S.tex.preview = host.latex.previewTemplate.get() || '';
    // the .tex was changed outside (another editor) since Archipelago wrote it: offered to be taken over
    const file = await host.latex.readTex();
    S.tex.outside = !!(file.text && file.base && FromLatex.norm(file.text) !== FromLatex.norm(file.base) && FromLatex.norm(file.text) !== FromLatex.norm(latexResult().tex));
    if (S.level === 'pdf') {
      if (!S.tex.pdf) { const old = await host.latex.readPdf(); if (old && !S.tex.pdf) S.tex.pdf = old; }   // the last PDF while the new one is made
      if (S.tex.pdfFor !== pdfTex()) compile();
    }
  } catch (e) {
    setStatus('LaTeX: ' + (e.message || e));
  }
  requestRender();
}

/** Write the .tex and make the PDF. */
async function compile() {
  if (!host.latex || S.tex.compiling) return;
  if (!S.tex.info) { await enterLatex(); if (S.tex.compiling) return; }
  try { await refreshPending(); } catch { /* the warnings say what is missing */ }
  const src = pdfTex();   // the PDF is made in the cache: no file of the vault is written or asked about
  S.tex.compiling = true;
  setStatus(S.tex.installing ? 'Downloading Tectonic…' : 'Compiling…');
  requestRender();
  let res;
  try { res = await host.latex.compile(src, S.tex.pending && S.tex.pending.entries.length ? S.tex.pending.entries.join('\n\n') + '\n' : ''); } catch (e) { res = { ok: false, pdf: null, log: '', errors: [], message: String(e.message || e) }; }
  if (destroyed) return;
  S.tex.compiling = false;
  res.tex = src;
  res.errors = (res.errors || []).map(e => ({ ...e, key: e.line ? Latex.keyAtLine(src, e.line) : '' }));
  S.tex.result = res;
  if (res.ok && res.pdf) { S.tex.pdf = res.pdf; S.tex.pdfFor = src; }
  setStatus(res.ok ? 'PDF made ' + time() : res.needsTectonic ? 'Tectonic is not downloaded yet' : 'LaTeX failed');
  requestRender();
  // the document changed while it compiled: once more, so the PDF shows what is there
  if (S.level === 'pdf' && res.ok && pdfTex() !== src) compile();
}

/** Download the LaTeX engine (Tectonic) once, then compile. */
async function installEngine() {
  if (!host.latex || !host.latex.installTectonic || S.tex.installing) return;
  S.tex.installing = true;
  setStatus('Downloading Tectonic…');
  requestRender();
  try {
    await host.latex.installTectonic();
    S.tex.installing = false;
    setStatus('Tectonic is ready. The first PDF takes longer: it fetches the LaTeX packages it needs.');
    compile();
  } catch (e) {
    S.tex.installing = false;
    S.tex.result = { ok: false, pdf: null, log: '', errors: [], message: 'Tectonic could not be downloaded: ' + (e.message || e), tex: pdfTex() };
    setStatus('Download failed');
    requestRender();
  }
}

// ---- the way back: an edited .tex into the document ----

/** Take the edits of `theirs` (a .tex) over into the document, as one undo step; `base`: the .tex as last written, or null. */
const exportOpts = () => {
  const info = S.tex.info;
  return { template: templateOf().text, figurePath: host.latex.figurePath, figureWidthIn: host.latex.figureWidthIn, bibFiles: info ? info.bibFiles : [], bibKeys: knownKeys() };
};

function takeOver(theirs, base) {
  let res = { changed: 0, report: [] };
  act(() => { res = FromLatex.importTex(S.doc, { ...exportOpts(), theirs, base, citeLink }); C.normalizeText(S.doc); });
  S.tex.report = res.report.length ? res.report : null;
  return res;
}

const summary = res => {
  const n = k => res.report.filter(r => r.kind === k).length;
  return `${res.changed} change(s) taken over` + (n('skipped') ? `, ${n('skipped')} not` : '') + (n('conflict') ? `, ${n('conflict')} changed on both sides (the document's kept)` : '');
};

/** Take the edits of `theirs` over, asking first when its preamble (packages, macros, class) differs from the document's
 *  template: it becomes the template of this document (saved in latex_templates/), or the template replaces it. Nothing is
 *  changed when the user cancels, or when nobody can be asked (`auto`), or when the preamble cannot be a template: then null. */
async function takeOverAsking(theirs, base, auto) {
  const after = JSON.parse(JSON.stringify(S.doc));
  const dry = FromLatex.importTex(after, { ...exportOpts(), theirs, base });
  let template = null;
  if (dry.preamble != null) {
    if (auto) { setStatus('Auto-sync paused: the preamble differs from the template, sync by hand'); return null; }
    const c = await host.choose('The preamble was changed',
      "The packages and settings before the text (the preamble) differ from this document's template. Keep them as this document's template (saved in latex_templates/, other documents are not affected), or let the template replace them?",
      [{ label: 'Keep them as the template', value: 'keep', cta: true }, { label: 'Use the template', value: 'template', warning: true }]);
    if (!c) return null;
    if (c === 'keep') {
      template = FromLatex.templateFrom(after, theirs, exportOpts());
      if (!template) { host.notice('Archipelago: this preamble cannot be made a template (a {{…}} in it?). Put it into a file of latex_templates/ by hand.'); return null; }
    }
  }
  if (destroyed) return null;
  const name = template && await host.latex.saveTemplate(template);
  if (name) S.tex.templates = await host.latex.templates();
  const res = takeOver(theirs, base);
  if (name) act(() => Latex.setFront(S.doc, 'latex', name));
  return res;
}

/** The .tex in the document's folder was edited outside: its changes into the document, then the .tex written again from it
 *  (a version with changes that could not be taken over is kept beside it). */
async function takeOverFile() {
  const file = await host.latex.readTex();
  if (!file.text) { host.notice('Archipelago: there is no .tex yet'); return; }
  const res = await takeOverAsking(file.text, file.base, false);
  if (!res) return;
  if (res.report.some(r => r.kind !== 'applied')) await host.latex.keepCopy(file.text);
  await host.latex.writeTex(latexResult().tex);
  S.tex.outside = false;
  setStatus(summary(res));
  requestRender();
}

/** Before Archipelago writes the .tex (zip, sync; making a PDF writes nothing in the vault): if another editor changed it since, its changes are taken over first,
 *  or, when the user says so, it is overwritten (and kept beside it). False when the user cancels. */
async function guardOutside(auto) {
  const f = await host.latex.readTex(), norm = FromLatex.norm;
  if (!(f.text && f.base && norm(f.text) !== norm(f.base) && norm(f.text) !== norm(latexResult().tex))) return true;
  if (auto) return false;
  const c = await host.choose('The .tex was changed outside Archipelago',
    'Another editor changed the .tex since Archipelago wrote it. Take its changes over into the document first, or overwrite it with the document (a copy of it is kept as …_before_takeover.tex)?',
    [{ label: 'Take them over', value: 'take', cta: true }, { label: 'Overwrite it', value: 'overwrite', warning: true }]);
  if (c === 'take') { await takeOverFile(); return true; }
  if (c === 'overwrite') { await host.latex.keepCopy(f.text); S.tex.outside = false; return true; }
  return false;
}

const overleafProject = url => { const m = String(url).match(/git\.overleaf\.com\/([0-9a-f]{24})/i); return m ? 'https://www.overleaf.com/project/' + m[1] : null; };

async function connectOverleaf() {
  const input = await host.prompt('Connect to Overleaf',
    'The address of the Overleaf project (as the browser shows it) or its Git URL (Overleaf: Menu > Git). Start with "New Project > Upload Project" and the zip of this menu, or with an empty project.',
    'https://www.overleaf.com/project/…');
  if (input == null) return;
  const url = host.latex.overleafUrl(input);
  if (!url) { host.notice('Archipelago: that is not the address of an Overleaf project'); return; }
  change(() => Latex.setFront(S.doc, 'overleaf', url));
  await syncOverleaf();
}

/** Sync with the Overleaf project of the document (front matter `overleaf:`): the document's .tex goes up, Overleaf's edits
 *  come back into the document. */
async function syncOverleaf(auto = false) {
  const url = Latex.front(S.doc, 'overleaf');
  if (!url) return connectOverleaf();
  if (S.tex.syncing || !host.latex) return;
  const ol = host.latex.overleaf(url);
  if (!ol.lock()) { if (!auto) host.notice('Archipelago: this Overleaf project is being synced already (in another tab?)'); return; }
  S.tex.syncing = true;
  S.tex.lastSync = Date.now();
  // by itself (auto) nothing is asked: what needs a decision pauses until the user syncs by hand
  const ask = (...a) => (auto ? Promise.resolve(null) : host.choose(...a));
  const stop = () => setStatus(auto ? 'Auto-sync paused: it needs a decision, sync by hand' : 'Overleaf sync cancelled');
  const fail = (m, status) => { if (auto) setStatus('Auto-sync: ' + m); else { host.notice('Archipelago: ' + m); setStatus(status); } };
  setStatus('Syncing with Overleaf…');
  requestRender();
  try {
    await flush();
    if (!S.tex.info) await enterLatex();
    if (!(await guardOutside(auto))) { stop(); return; }
    await syncBib();
    // the view closed, or the file is in a conflict with a change from elsewhere: what is taken over would not be saved
    const gone = () => destroyed || S.conflict;
    if (gone()) { stop(); return; }
    let r = await ol.pull(latexResult().tex);
    if (r.ask === 'first') {
      const c = await ask('This Overleaf project has a text already',
        'It differs from this document. Take its text into the document (what can be taken over: text, titles, captions, tables, equations), or replace it on Overleaf with this document (Overleaf keeps the old one in its history)?',
        [{ label: "Take Overleaf's text", value: 'overleaf', cta: true }, { label: 'Replace it with this document', value: 'archipelago', warning: true }]);
      if (!c) { stop(); return; }
      r = await ol.pull(latexResult().tex, c);
    }
    if (r.ask === 'conflict') {
      const c = await ask('Changed here and on Overleaf',
        `The same lines of ${r.files.join(', ')} were changed in this document and on Overleaf since the last sync. Which should win where they collide? (Everything else of both is kept.)`,
        [{ label: "Overleaf's", value: 'theirs' }, { label: 'This document\'s', value: 'ours' }]);
      if (!c) { stop(); return; }
      r = await ol.pull(latexResult().tex, c);
    }
    if (r.error) { fail(r.error, 'Overleaf sync failed'); return; }
    if (r.ask) { stop(); return; }
    if (gone()) { await ol.rollback(); stop(); return; }
    let res = null;
    if (r.tex && FromLatex.norm(r.tex) !== FromLatex.norm(latexResult().tex)) {
      res = await takeOverAsking(r.tex, r.base, auto);
      if (!res) { await ol.rollback(); await host.latex.writeTex(latexResult().tex); if (!auto) stop(); return; }
    }
    await flush();
    await enterLatex();
    await syncBib();
    if (gone()) { await ol.rollback(); stop(); return; }
    const p = await ol.push(latexResult().tex);
    if (p.error) { fail(p.error, 'Overleaf sync failed'); return; }
    S.tex.outside = false;
    setStatus('Synced with Overleaf ' + time() + (res ? ': ' + summary(res) : ''));
    if (res && !auto && res.report.some(x => x.kind !== 'applied')) host.notice('Archipelago: ' + summary(res) + '. What was not taken over is listed in the LaTeX view; on Overleaf it is replaced by the document\'s version (Overleaf keeps the old one in its history).');
  } catch (e) {
    fail('the Overleaf sync failed: ' + (e.message || e), 'Overleaf sync failed');
  } finally {
    ol.unlock();
    S.tex.syncing = false;
    S.tex.lastSync = Date.now();
    requestRender();
  }
}

/** Write the project into the document's folder, as the zip and the Overleaf sync do first: the .tex, the .bib entries the library
 *  supplies, images from elsewhere and the latexmkrc. Making a PDF writes none of these; this is for working on the folder with
 *  other tools (latexmk, an editor). */
async function writeProjectFiles() {
  if (!host.latex) return;
  try {
    if (!(await enterLatexInfo()) || !(await guardOutside())) return;
    await syncBib();
    await host.latex.writeTex(latexResult().tex);
    S.tex.outside = false;
    host.notice('Archipelago: wrote the .tex, .bib and images into ' + S.tex.info.folder);
    setStatus('Project written ' + time());
  } catch (e) { host.notice('Archipelago: could not write the project files: ' + (e.message || e)); }
  requestRender();
}
/** The folder's .bib files and templates, looked at once. */
async function enterLatexInfo() {
  if (S.tex.info) return true;
  await enterLatex();
  return !!S.tex.info;
}

async function overleafZip() {
  try {
    if (!(await guardOutside())) return;
    await syncBib();
    const zip = await host.latex.exportZip(latexResult().tex);
    host.notice('Archipelago: ' + zip + '. At overleaf.com: New Project > Upload Project.');
    setStatus('Overleaf zip made ' + time());
  } catch (e) { host.notice('Archipelago: could not make the zip: ' + (e.message || e)); }
}

/** Every 20 s: the document with `overleaf-sync: <minutes>` in its front matter is synced when that long has passed (not while
 *  typing, not while another sync runs). */
function autoSyncTick() {
  const mins = S.doc && +Latex.front(S.doc, 'overleaf-sync');
  if (destroyed || !(mins > 0) || !host.latex || !host.latex.overleafUrl(Latex.front(S.doc, 'overleaf')) || S.tex.syncing) return;
  const now = Date.now();
  if (now - (S.tex.lastSync || 0) < mins * 60000 || now - lastChange < 8000 || S.conflict) return;
  syncOverleaf(true);
}
const autoSyncTimer = setInterval(autoSyncTick, 20000);

/** The menu row of auto-sync: a switch, and the interval when it is on (kept as `overleaf-sync: <minutes>` in the front matter). */
function autoSyncRow() {
  const row = h('div', { class: 'mrow autosync', title: 'Sync with Overleaf by itself while this note is open. It waits while you type and stops when it needs a decision (a conflict, a changed preamble); then sync by hand.' });
  const draw = () => {
    const mins = +Latex.front(S.doc, 'overleaf-sync') || 0;
    const set = v => { S.tex.lastSync = Date.now(); change(() => Latex.setFront(S.doc, 'overleaf-sync', v)); draw(); requestRender(); };
    const sw = h('input', { type: 'checkbox', class: 'sw' });
    sw.checked = mins > 0;
    sw.addEventListener('change', () => set(sw.checked ? '10' : ''));
    row.replaceChildren(h('label', { class: 'swl' }, sw, 'Auto-sync'));
    if (mins > 0) row.append(h('span', { class: 'mins' }, ...[5, 10, 15, 30, 60].map(m => h('button', { class: 'chip' + (m === mins ? ' on' : ''), onclick: () => set(String(m)) }, String(m))), ' min'));
  };
  draw();
  return row;
}

function overleafMenu(ev) {
  const url = Latex.front(S.doc, 'overleaf'), project = url && overleafProject(url);
  const items = url
    ? [{ label: S.tex.syncing ? 'Syncing…' : 'Sync with Overleaf', disabled: S.tex.syncing, action: () => syncOverleaf() },
      { node: autoSyncRow() },
      project && { label: 'Open the project on Overleaf', action: () => host.openLink(project, true) },
      { label: 'Disconnect from Overleaf', action: () => change(() => Latex.setFront(S.doc, 'overleaf', '')) }]
    : [{ label: 'Connect to Overleaf…', action: connectOverleaf }];
  const r = ev.currentTarget.getBoundingClientRect();
  showMenu(r.left, r.bottom + 2, [...items.filter(Boolean), { sep: true }, { label: 'Download a zip for Overleaf', action: overleafZip }]);
}

/** The paragraph or section a marker key names: `c12`, `s3`, or `s3/4` (a section's 4th paragraph). */
function byKey(key) {
  if (!key) return null;
  key = key.replace(/^cite:/, '');
  const m = key.match(/^(.+)\/(\d+)$/);
  for (const [si, s] of S.doc.sections.entries()) {
    const sk = s.sid || 's#' + (si + 1);
    if (sk === key) return { section: s };
    if (m && sk === m[1]) { const p = s.paragraphs[+m[2] - 1]; return p ? { section: s, p } : { section: s }; }
    const p = s.paragraphs.find(q => q.cid === key);
    if (p) return { section: s, p };
  }
  return null;
}

/** Show the paragraph (or section) of a marker key in Prose. */
function showInProse(key) {
  const f = byKey(key);
  if (!f) return;
  S.lastSection = f.section.id;
  S.tex.scrollTo = f.p ? f.p.id : null;
  if (f.p && C.kind(f.p) === 'prose') S.focusParagraph = f.p.id;
  setLevelInternal('prose');
}

/** A line of LaTeX with commands and comments marked. */
function colorLatex(l) {
  const out = [];
  let i = 0, buf = '';
  const push = (cls, t) => { if (buf) { out.push(buf); buf = ''; } out.push(h('span', { class: cls }, t)); };
  while (i < l.length) {
    if (l[i] === '%') { push('c', l.slice(i)); break; }
    if (l[i] === '\\') { const t = l.slice(i).match(/^\\([A-Za-z@]+\*?|.?)/)[0]; push('k', t); i += t.length; continue; }
    if (l[i] === '$') { push('m', '$'); i++; continue; }
    buf += l[i++];
  }
  if (buf) out.push(buf);
  return out;
}

/** Warnings of the export, the result of the last compile, and messages: clickable where they point somewhere. */
function latexNotes(r) {
  const res = S.tex.result, box = h('div', { class: 'texnotes' });
  const item = (cls, text, onClick, where) => {
    const el = h('div', { class: 'tn ' + cls + (onClick ? ' link' : '') }, h('span', { class: 'what' }, text), where && h('span', { class: 'where' }, where));
    if (onClick) el.addEventListener('click', onClick);
    box.append(el);
  };
  if (S.tex.outside) {
    item('outside', 'The .tex was changed outside Archipelago since it was written. Take its changes over into the document?', () => takeOverFile(), 'take over');
  }
  if (S.tex.report) {
    for (const x of S.tex.report) item(x.kind === 'applied' ? 'applied' : x.kind === 'conflict' ? 'error' : 'warn', x.text, x.key && byKey(x.key) ? () => showInProse(x.key) : null, x.key && byKey(x.key) ? 'show in Prose' : null);
    const done = h('div', { class: 'tn link where' }, 'Hide this list');
    done.addEventListener('click', () => { S.tex.report = null; requestRender(); });
    box.append(done);
  }
  for (const w of r.warnings) item('warn', w.text, w.key ? () => showInProse(w.key) : null, w.key ? 'show in Prose' : null);
  if (res && !res.ok) {
    if (res.needsTectonic) item('outside', S.tex.installing ? 'Downloading Tectonic…' : res.message, S.tex.installing ? null : () => installEngine(), S.tex.installing ? null : 'download and compile');
    else if (res.message) item('error pre', res.message);
    for (const e of res.errors) {
      const go = e.line && res.tex === r.tex ? () => { S.tex.scrollTo = { line: e.line }; if (S.level !== 'latex') setLevelInternal('latex'); else requestRender(); } : null;
      item('error', e.text, go, e.line ? 'line ' + e.line + (e.key ? ' · ' + e.key : '') : null);
      if (e.key && byKey(e.key)) box.lastChild.append(h('span', { class: 'where link', onclick: ev => { ev.stopPropagation(); showInProse(e.key); } }, 'show in Prose'));
    }
    if (res.log) {
      const t = h('div', { class: 'tn link where' }, S.tex.showLog ? 'Hide the log' : 'Show the log');
      t.addEventListener('click', () => { S.tex.showLog = !S.tex.showLog; requestRender(); });
      box.append(t);
      if (S.tex.showLog) box.append(h('pre', { class: 'texlog' }, res.log.split('\n').slice(-80).join('\n')));
    }
  }
  return box.childNodes.length ? box : null;
}

function latexBar(r, forPdf) {
  const L = host.latex, info = S.tex.info;
  const list = S.tex.templates || Latex.BUILTIN, cur = templateOf();
  // LaTeX view: the document's template (a change of the document, like any edit).
  // PDF view: the template this computer previews with. That choice changes nothing in the document, the vault or Overleaf; the
  // document's own template is the one marked. Only the button "Make it the document's template" (after a confirmation) does.
  const now = forPdf ? previewTemplateOf() : null;
  const sel = forPdf && L.previewTemplate
    ? h('select', { class: 'tsel', title: 'The template this computer shows the PDF with. The choice stays on this computer: the document, the .tex and Overleaf keep the document\'s template.' },
      list.map(t => h('option', { value: t.name, selected: t.name === (now ? now.name : cur.name) }, t.name === cur.name ? t.name + ' (the document\'s)' : 'Preview: ' + t.name)))
    : h('select', { class: 'tsel', title: 'LaTeX template (kept in the document as "latex:" in its front matter; your own are in latex_templates/)' },
      list.map(t => h('option', { value: t.name, selected: t.name === cur.name }, t.name)));
  if (forPdf && L.previewTemplate) sel.addEventListener('change', () => { S.tex.preview = sel.value === cur.name ? '' : sel.value; L.previewTemplate.set(S.tex.preview); compile(); });
  else sel.addEventListener('change', () => change(() => Latex.setFront(S.doc, 'latex', sel.value)));
  const adopt = now ? h('button', { class: 'tb', title: 'Make the preview template the document\'s template, for everyone who works on it', onclick: () => adoptPreview(now) }, 'Make it the document\'s template…') : null;
  const btn = (label, title, f, cls) => h('button', { class: 'tb' + (cls ? ' ' + cls : ''), title, onclick: f }, label);
  const right = h('div', { class: 'grp' });
  if (!forPdf) {
    right.append(...(S.tex.editing
      ? [btn('Apply', 'Take the edited LaTeX over into the document (one undo step; what cannot be taken over is listed)', applyEdit, 'primary'), btn('Cancel', 'Discard the edits', () => { S.tex.editing = false; S.tex.draft = null; requestRender(); })]
      : [btn('Edit', 'Edit the LaTeX here: Apply takes the text, titles, captions, tables and equations over into the document', () => { S.tex.editing = true; S.tex.draft = null; requestRender(); })]));
  }
  const auto = +Latex.front(S.doc, 'overleaf-sync') > 0;
  right.append(btn((S.tex.syncing ? 'Syncing…' : 'Overleaf') + (auto ? ' ⟳' : '') + ' ▾', Latex.front(S.doc, 'overleaf') ? 'Sync with Overleaf, auto-sync, or download a zip' : 'Connect to Overleaf, or download a zip to upload there', ev => overleafMenu(ev)));
  right.append(btn('⋯', 'More', ev => {
    const rr = ev.currentTarget.getBoundingClientRect();
    showMenu(rr.left, rr.bottom + 2, [
      { label: 'Copy the LaTeX', action: () => { win().navigator.clipboard.writeText(r.tex); setStatus('LaTeX copied'); } },
      { label: 'Write the project files into the folder (.tex, .bib, images)', action: () => writeProjectFiles() },
      { label: 'Save a clean copy (without %% apg comments)', action: async () => {
        const clean = Latex.toLatex(S.doc, { template: cur.text, figurePath: L.figurePath, figureWidthIn: L.figureWidthIn, bibFiles: info ? info.bibFiles : [], markers: false }).tex;
        await L.prepareProject();
        host.notice('Archipelago: saved ' + await L.saveClean(clean));
      } },
      ...(S.tex.pdf ? [{ label: 'Save a copy of the PDF in the document\'s folder', action: async () => host.notice('Archipelago: saved ' + await L.savePdf(S.tex.pdf)) }] : []),
      { sep: true },
      ...(info ? info.bibFiles.map(b => ({ label: `Open ${b}.bib (${info.bibKeys.size} entries)`, action: () => L.openPath(`${info.folder}/${b}.bib`) })) : []),
      { label: 'Show the folder', action: () => L.showFolder() },
    ]);
  }));
  right.append(btn(S.tex.compiling ? 'Compiling…' : forPdf ? 'Compile' : 'Compile ▸ PDF', 'Make the PDF (on this computer only: no file of the vault is written)', () => {
    if (!forPdf) setLevelInternal('pdf'); else compile();
  }, 'primary'));
  return h('div', { class: 'texbar' }, h('div', { class: 'grp' }, sel, adopt), right);
}

/** The preview template becomes the document's template, after the user has said yes: the note changes (`latex:`), so everyone who
 *  has the document gets it, and the next Overleaf sync brings its preamble there. */
async function adoptPreview(t) {
  const ok = await host.choose('Make "' + t.name + '" the document\'s template?',
    'The document and its .tex, which goes to Overleaf, would use this template from now on, for everyone who works on the document. '
    + 'The next Overleaf sync brings the new preamble to Overleaf. Everyone\'s own previews stay as they are.',
    [{ label: 'Make it the document\'s template', value: true, cta: true }]);
  if (ok !== true) return;
  S.tex.preview = '';
  host.latex.previewTemplate.set('');
  act(() => Latex.setFront(S.doc, 'latex', t.name));
  setStatus('The document\'s template is now ' + t.name);
  compile();
}

/** The edited LaTeX of the editor into the document. */
async function applyEdit() {
  const r = latexResult(), text = S.tex.draft == null ? r.tex : S.tex.draft;
  S.tex.editing = false; S.tex.draft = null;
  if (FromLatex.norm(text) === FromLatex.norm(r.tex)) { requestRender(); return; }
  const res = await takeOverAsking(text, r.tex, false);
  if (!res) { S.tex.editing = true; S.tex.draft = text; requestRender(); return; }   // back to the editor, nothing lost
  if (res.report.some(x => x.kind !== 'applied')) await host.latex.keepCopy(text);
  setStatus(summary(res));
  requestRender();
}

function renderLatex(main) {
  mapEl = null;
  if (!host.latex) { main.replaceChildren(h('div', { class: 'texempty' }, 'LaTeX is not available here.')); return; }
  const r = latexResult();
  let sc = shadow.getElementById('latex');
  const fresh = !sc, top = sc ? sc.scrollTop : 0;
  if (fresh) { sc = h('div', { id: 'latex', class: S.fade ? 'fade' : '' }); main.replaceChildren(sc); }
  if (S.tex.editing) {
    if (sc.querySelector('.texedit')) return;   // a redraw would take the text and the focus away
    const ta = h('textarea', { class: 'texedit', spellcheck: 'false', title: 'The marker lines (%% apg …) tell which paragraph a piece belongs to: keep them' });
    ta.value = S.tex.draft == null ? r.tex : S.tex.draft;
    ta.addEventListener('input', () => { S.tex.draft = ta.value; });
    sc.replaceChildren(latexBar(r, false), h('div', { class: 'texpage' }, latexNotes(r), ta));
    return;
  }
  const res = S.tex.result, errs = res && res.tex === r.tex ? res.errors : [];
  const errAt = new Map(errs.filter(e => e.line).map(e => [e.line, e.text]));
  const src = h('div', { class: 'texsrc', title: 'Double-click a line to edit its paragraph in Prose' });
  r.tex.split('\n').forEach((l, k) => {
    const n = k + 1;
    src.append(h('div', { class: 'tl' + (errAt.has(n) ? ' err' : '') + (l.startsWith('%% apg ') ? ' mk' : ''), data: { n: String(n) }, title: errAt.get(n) || null },
      h('span', { class: 'ln' }, String(n)), h('span', { class: 'tc' }, ...colorLatex(l))));
  });
  src.addEventListener('dblclick', e => {
    const row = e.target.closest('.tl');
    if (row) showInProse(Latex.keyAtLine(r.tex, +row.dataset.n));
  });
  sc.replaceChildren(latexBar(r, false), h('div', { class: 'texpage' }, latexNotes(r), src));
  if (S.tex.scrollTo && S.tex.scrollTo.line) {
    const row = src.querySelector(`.tl[data-n="${S.tex.scrollTo.line}"]`);
    S.tex.scrollTo = null;
    if (row) { row.scrollIntoView({ block: 'center' }); return; }
  }
  if (!fresh) sc.scrollTop = top;
}

let pdfShown = null, pdfJob = 0, pdfZoom = 1, pdfZoomTimer = null;

function renderPdf(main) {
  mapEl = null;
  if (!host.latex) { main.replaceChildren(h('div', { class: 'texempty' }, 'PDF is not available here.')); return; }
  const r = latexResult();
  let sc = shadow.getElementById('pdfview');
  if (!sc) {
    sc = h('div', { id: 'pdfview', class: S.fade ? 'fade' : '' }, h('div', { class: 'texbar' }), h('div', { class: 'pdfnotes' }), h('div', { class: 'pages' }));
    main.replaceChildren(sc);
    pdfShown = null;
  }
  sc.querySelector('.texbar').replaceWith(latexBar(r, true));
  const notes = latexNotes(r), stale = S.tex.pdf && S.tex.pdfFor !== pdfTex() && !S.tex.compiling;
  const pn = h('div', { class: 'pdfnotes' }, notes, stale && h('div', { class: 'tn stale' }, 'The document changed since this PDF was made. Compile to update it.'));
  sc.querySelector('.pdfnotes').replaceWith(pn);
  const pages = sc.querySelector('.pages');
  if (!S.tex.pdf) {
    pdfShown = null;
    pages.replaceChildren(h('div', { class: 'texempty' }, S.tex.compiling ? 'Making the PDF…' : 'No PDF yet.'));
  } else if (pdfShown !== S.tex.pdf) {
    drawPdf(sc, pages, S.tex.pdf);
  }
}

/** Draw every page of a PDF (with pdf.js, which Obsidian has) as wide as the view allows; the scroll position stays. */
async function drawPdf(sc, pages, data) {
  pdfShown = data;
  const job = ++pdfJob;
  try {
    const pdfjs = await host.latex.pdfjs();
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(data.slice(0)) }).promise;
    const width = Math.round(Math.max(300, Math.min(sc.clientWidth - 48, 1000)) * pdfZoom), dpr = Math.min(win().devicePixelRatio || 1, 3), out = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      if (job !== pdfJob || destroyed) return;
      const scale = width / page.getViewport({ scale: 1 }).width, vp = page.getViewport({ scale: scale * dpr });
      const c = D.createElement('canvas');
      c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      c.style.width = width + 'px'; c.style.height = Math.floor(vp.height / dpr) + 'px';
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      out.push(h('div', { class: 'page' }, c));
    }
    if (job !== pdfJob || destroyed) return;
    const top = sc.scrollTop, left = sc.scrollLeft;
    pages.replaceChildren(...out);
    sc.scrollTop = top; sc.scrollLeft = left;
    if (typeof pdf.destroy === 'function') pdf.destroy();
  } catch (e) {
    if (job === pdfJob) pages.replaceChildren(h('div', { class: 'texempty' }, 'The PDF cannot be shown: ' + (e.message || e)));
  }
}


// ---- keyboard ----

// Only while the focus is inside this view. Obsidian's own shortcuts see everything else.
rootEl.addEventListener('keydown', e => {
  const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase(), text = isTextTarget(shadow.activeElement);
  if (e.key === 'Escape' && openMenus.length) { closeMenu(); e.stopPropagation(); return; }
  if (S.conflict) return;
  const run = f => { e.preventDefault(); e.stopPropagation(); f(); };
  if (mod && (k === 'z' || k === 'y')) {
    // Text fields keep their own undo while focused.
    if (text) return;
    return run(() => (k === 'y' || e.shiftKey ? redo() : undo()));
  }
  if (S.level !== 'map' || text) return;
  if (e.key === 'Escape' && (S.linkingFrom !== null || S.selectedLink)) {
    return run(() => { S.linkingFrom = null; S.selectedLink = null; S.linkPointer = null; layoutMap(); });
  }
  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (S.selectedLink) return run(() => { removeLink(S.selectedLink); layoutMap(); });
    if (S.selection.size) return run(deleteSelection);
  }
  if (mod && k === 'a') return run(() => { selectAll(); layoutMap(); });
  // Ctrl+S, Ctrl+G and Ctrl+Shift+G are registered with the view's scope instead: Obsidian's own
  // Ctrl+S (save) and Ctrl+G (the graph) would take them before they reach this listener.
  // Zoom with the plain keys: Ctrl+= and Ctrl+- are Obsidian's own.
  if (!mod && !e.altKey && (e.key === '+' || e.key === '=')) return run(() => zoomKey(1.2));
  if (!mod && !e.altKey && e.key === '-') return run(() => zoomKey(1 / 1.2));
  if (!mod && !e.altKey && e.key === '0') return run(fitKey);
});
// Text fields keep their native menu; elsewhere the view has its own menus.
rootEl.addEventListener('contextmenu', e => { if (!isTextTarget(shadow.activeElement) || !isTextTarget(e.target)) e.preventDefault(); });
// Pinching and Ctrl+scroll must not zoom Obsidian itself. In the PDF they zoom the pages: at once by scaling what is drawn, then
// the pages are drawn again at the new size.
rootEl.addEventListener('wheel', e => {
  if (!(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  const sc = S.level === 'pdf' ? shadow.getElementById('pdfview') : null;
  if (!sc || !sc.contains(e.target)) return;
  const next = Math.min(4, Math.max(0.4, pdfZoom * Math.min(1.08, Math.max(1 / 1.08, Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.025 : 0.0015)))))), r = next / pdfZoom;
  if (r === 1) return;
  pdfZoom = next;
  const box = sc.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top;
  for (const c of sc.querySelectorAll('.page canvas')) { c.style.width = parseFloat(c.style.width) * r + 'px'; c.style.height = parseFloat(c.style.height) * r + 'px'; }
  sc.scrollTop = (sc.scrollTop + y) * r - y; sc.scrollLeft = (sc.scrollLeft + x) * r - x;
  clearTimeout(pdfZoomTimer);
  pdfZoomTimer = setTimeout(() => { if (!destroyed && S.level === 'pdf') { pdfShown = null; requestRender(); } }, 250);
}, { passive: false });
// Ctrl+V with an image on the clipboard adds a figure (Map and Prose). A clipboard with text, in a text field, pastes the text.
rootEl.addEventListener('paste', e => {
  if (S.conflict || (S.level !== 'map' && S.level !== 'prose')) return;
  const files = clipboardImages(e);
  if (!files.length) {
    // a table (Markdown, or cells from a spreadsheet) on the Map becomes a table block
    if (S.level !== 'map' || isTextTarget(e.target)) return;
    const rows = tableFromText(e.clipboardData.getData('text/plain'));
    if (!rows) return;
    e.preventDefault(); e.stopPropagation();
    addBlock('Table', tableText(rows), S.pointerWorld || toWorld({ x: S.viewport.w / 2, y: S.viewport.h / 2 }));
    return;
  }
  if (isTextTarget(e.target) && e.clipboardData.getData('text/plain')) return;
  e.preventDefault(); e.stopPropagation();
  pasteImages(files, urlHint(e));
});
// Image, SVG and PDF files dropped into Prose become figures the way a pasted image does (on the Map: see there).
rootEl.addEventListener('dragover', e => { if (S.level === 'prose' && [...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
rootEl.addEventListener('drop', e => {
  if (S.level !== 'prose' || S.conflict) return;
  const files = [...e.dataTransfer.files].filter(f => FIGURE_EXT.includes(ext(f.name)));
  if (!files.length) return;
  e.preventDefault(); e.stopPropagation();
  files.forEach(f => { f.srcHint = filePath(f) || f.name; });
  pasteImages(files);
});
// Ctrl+C with one table card selected on the Map copies it as a Markdown table (Ctrl+V pastes it again, here or in a note).
rootEl.addEventListener('copy', e => {
  if (S.level !== 'map' || isTextTarget(e.target) || isTextTarget(shadow.activeElement)) return;
  const ps = [...S.selection].map(paragraph).filter(q => q && C.kind(q) === 'table');
  if (ps.length !== 1 || S.selection.size !== 1) return;
  e.preventDefault(); e.stopPropagation();
  e.clipboardData.setData('text/plain', ps[0].text);
  setStatus('Table copied');
});
// A click on the map gives this view the keyboard focus (the map itself has no focusable element).
rootEl.addEventListener('pointerdown', e => {
  if (openMenus.length && !e.target.closest('.menu')) closeMenu();
  // a menu or a suggestion keeps the focus where it is (the text field being edited), or a map card would stop editing
  if (e.target.closest('.menu, .suggest')) return;
  if (!isTextTarget(e.target) && shadow.activeElement !== rootEl) rootEl.focus({ preventScroll: true });
}, true);

// ---- the view's handle on this app ----

function setLevel(l, quiet) {
  if (!['map', 'prose', 'latex', 'pdf'].includes(l)) return;
  if (quiet) { S.level = l; if (l === 'latex' || l === 'pdf') enterLatex(); return; }
  setLevelInternal(l);
}

function applyTheme() { hostEl.classList.toggle('dark', !!host.isDark()); }
applyTheme();

function destroy() {
  destroyed = true;
  clearTimeout(saveTimer); clearTimeout(fitTimer); clearInterval(autoSyncTimer);
  graveyard.clear();
  if (resizeObs) resizeObs.disconnect();
  closeMenu();
  hostEl.remove();
}

return {
  load, flush, destroy, diskChanged, applyTheme, setLevel, getLevel: () => S.level, fit: fitKey,
  compile: () => compile(), latexText: () => latexResult().tex, syncOverleaf: () => syncOverleaf(),
  /** A style shortcut (b, i, s, hl) pressed with the focus in a text field that has styles and a selection: true when applied. */
  styleKey: kind => {
    const a = shadow.activeElement;
    if (a && a.tagName === 'TEXTAREA' && a.dataset.styleable === '1' && a.selectionStart !== a.selectionEnd) { applyStyle(a, kind); return true; }
    // on the map, with one claim card selected and nothing being edited: the whole claim
    if (S.level === 'map' && !isTextTarget(a) && S.selection.size === 1) {
      const id = [...S.selection][0], p = paragraph(id), n = idea(id);
      if ((p && C.isCard(p) && p.claim) || (n && n.text)) { styleClaim(id, kind); return true; }
    }
    return false;
  },
  writeProject: writeProjectFiles,
  convertCitations,
  /** The text of the heading that the claim `cid` is under (for tests). */
  bodyOf: cid => { for (const s of S.doc.sections) { const k = s.paragraphs.findIndex(p => p.cid === cid); if (k >= 0) return C.getText(s, C.groupOf(s)[k] || ''); } return null; },
  group: groupSelection, ungroup: ungroupSelection, undo, redo, check: () => C.check(currentText()),
  hasConflict: () => !!S.conflict, resolveConflicts, chooseAll, saveNow: save,
  /** The open text when a conflict is waiting (to keep it somewhere before the view closes), else null. */
  unsavedText,
  /** Ctrl+S: write now. */
  saveKey: () => flush().then(() => setStatus('Saved ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))),
  /** Whether a keyboard shortcut for the map applies right now (a text field keeps its keys). */
  mapKeysApply: () => S.level === 'map' && !S.conflict && !isTextTarget(shadow.activeElement),
  // for tests
  testEdit: f => act(() => f(S.doc)),
  S, shadow, host,
};
}
