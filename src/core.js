// Archipelago document model: parse, serialize, repair and check the .apg Markdown format.
// A line-by-line port of Sources/Archipelago/Model.swift. Runs in the browser and in Node.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Core = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  let counter = 0;
  const uid = () => 'n' + (++counter);

  const trimmed = s => s.trim();
  const oneLine = s => s.replaceAll('\n', ' ').replaceAll('-->', '->');
  // Swift's rounded() rounds half away from zero.
  const rnd = x => (Math.sign(x) * Math.round(Math.abs(x))) || 0;
  const num = s => (s != null && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s) ? Number(s) : null);
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  function newParagraph(o) {
    return Object.assign({
      id: uid(), claim: '', cid: '', needs: [], pos: null, w: null, src: '', tab: '', text: '',
      orig: { claim: '', cid: '', needs: [], pos: null, w: null, src: '', tab: '' }, origClaimLine: null,
      trailing: [''], autoPlace: false,
    }, o || {});
  }
  function newSection(title, island) {
    return {
      id: uid(), title, synopsis: '', island, origTitle: '', origSynopsis: '', origIsland: null,
      headerLines: ['# ' + title], paragraphs: [], sid: '', origSid: '',
    };
  }
  const newIdea = o => Object.assign({ id: uid(), cid: '', text: '', pos: { x: 0, y: 0 }, to: '' }, o || {});
  function newDoc() {
    return {
      title: '', thesis: '', origTitle: '', origThesis: '', unplaced: [], origUnplaced: [],
      frontLines: null, unplacedRange: null, notesLines: null, preamble: [], sections: [],
      eol: '\n', bom: false, formatLine: null,   // as read: line ending, byte order mark, and the format line (kept as it is)
    };
  }

  const metaOf = p => ({ claim: p.claim, cid: p.cid, needs: p.needs, pos: p.pos, w: p.w, src: p.src, tab: p.tab });

  const isHeading = l => l.startsWith('# ') || trimmed(l) === '#';
  // `##` to `#####` are subsections (LaTeX has \subsection down to \subparagraph); `# ` is a section.
  const MAX_LEVEL = 5;
  const isGroupHeading = l => !l.includes('\n') && /^#{2,5}(?:[ \t].*)?$/.test(l);
  const endGroup = '<!-- endgroup -->';
  /** `<!-- endgroup -->` closes a level-2 subsection (and what is nested in it), `<!-- endgroup ### -->` a level-3 one, … */
  const END_RE = /^<!--\s*endgroup(?:\s+(#{2,5}))?\s*-->$/;
  const isEndMarker = l => !l.includes('\n') && END_RE.test(trimmed(l));
  const endMarker = lvl => (lvl <= 2 ? endGroup : `<!-- endgroup ${'#'.repeat(lvl)} -->`);
  const isMarkerLine = l => isGroupHeading(l) || isEndMarker(l);

  // BlockKind: prose, figure, table, equation, group, groupEnd
  function kind(p) {
    const t = trimmed(p.text);
    if (isGroupHeading(t)) return 'group';
    if (isEndMarker(t)) return 'groupEnd';
    // only a whole block is one: what is being typed (`$$ x`, `![a](`, a table without its rule yet) is text until it is complete
    if (t.startsWith('![') && figure(p)) return 'figure';
    if (t.length >= 4 && t.startsWith('$$') && t.endsWith('$$')) return 'equation';
    if (t.startsWith('|') && t.split('\n').some(isRuleLine)) return 'table';
    return 'prose';
  }
  /** The rule line of a Markdown table: `|---|:--:|`. */
  const isRuleLine = l => /^\|(?:[ \t]*:?-+:?[ \t]*\|)+$/.test(trimmed(l));
  const isBlock = p => ['figure', 'table', 'equation'].includes(kind(p));
  const isMarker = p => { const k = kind(p); return k === 'group' || k === 'groupEnd'; };
  /** A paragraph of the text of a heading: prose that belongs to no claim. The text of a section or subsection is one field in
   *  Prose; in the file it is these paragraphs, next to each other right under the heading. */
  const isText = p => kind(p) === 'prose' && !p.claim && !p.cid && trimmed(p.text) !== '';
  /** A claim of the Map (a card): prose that is not text of a heading. */
  const isCard = p => kind(p) === 'prose' && !isText(p);
  /** 2 to 5 for a subsection heading or the end marker that closes that level, null for anything else. */
  function level(p) {
    const t = trimmed(p.text);
    if (isGroupHeading(t)) return t.match(/^#+/)[0].length;
    const m = t.match(END_RE);
    return m && !t.includes('\n') ? (m[1] ? m[1].length : 2) : null;
  }
  const groupName = p => trimmed(trimmed(p.text).replace(/^#+/, ''));
  const setGroupName = (p, v) => { p.text = '#'.repeat(level(p) || 2) + ' ' + oneLine(v); };
  /** The heading or end marker of paragraph `p` moved to another level (a heading's title is kept). */
  function withLevel(p, lvl) {
    if (kind(p) === 'group') p.text = '#'.repeat(lvl) + ' ' + groupName(p);
    else if (kind(p) === 'groupEnd') p.text = endMarker(lvl);
  }

  function figure(p) {
    const t = trimmed(p.text), mid = t.indexOf('](');
    if (!t.startsWith('![') || mid < 0 || !t.endsWith(')')) return null;
    return { caption: t.slice(2, mid), path: t.slice(mid + 2, -1) };
  }
  function tableRows(p) {
    return p.text.split('\n').map(trimmed)
      .filter(l => l.startsWith('|') && !(l.includes('-') && [...l].every(ch => '|-: '.includes(ch))))
      .map(l => l.split('|').slice(1, -1).map(trimmed));
  }
  const equation = p => trimmed(p.text.replaceAll('$$', ''));

  // ---- groups ----

  // ---- the text of a heading ----

  /** Where the text of a heading goes in `s.paragraphs`: right under its heading (`gid`; '' for the section itself). */
  function textSlot(s, gid) {
    if (!gid) return 0;
    const k = s.paragraphs.findIndex(p => p.id === gid);
    return k < 0 ? s.paragraphs.length : k + 1;
  }
  /** The indexes of the text paragraphs that belong to heading `gid` ('' = the section, before its first subsection). */
  function textIndexes(s, gid) {
    const of = groupOf(s), r = [];
    s.paragraphs.forEach((p, k) => { if (isText(p) && (of[k] || '') === (gid || '')) r.push(k); });
    return r;
  }
  const SPLIT = /\n[ \t]*\n\s*/;
  /** The paragraphs of a field's text: split at blank lines, trimmed, empty ones dropped. */
  const chunks = v => String(v || '').split(SPLIT).map(c => c.replace(/^\s+|\s+$/g, '')).filter(Boolean);
  /** The text of heading `gid` as it is in the field: its paragraphs, a blank line between them. */
  const getText = (s, gid) => textIndexes(s, gid).map(k => s.paragraphs[k].text).join('\n\n');
  /** Write `value` as the text of heading `gid`: the paragraphs that are there are reused in order (so their places in the file
   *  and their keys in LaTeX stay), more are added after the last, surplus ones removed. Returns whether something changed. */
  function setText(s, gid, value) {
    const want = chunks(value), at = textIndexes(s, gid), ps = at.map(k => s.paragraphs[k]);
    if (want.length === ps.length && want.every((c, i) => c === ps[i].text)) return false;
    const n = Math.min(want.length, ps.length);
    for (let i = 0; i < n; i++) ps[i].text = want[i];
    for (const p of ps.slice(n)) s.paragraphs.splice(s.paragraphs.indexOf(p), 1);
    if (want.length > n) {
      const after = n ? s.paragraphs.indexOf(ps[n - 1]) + 1 : textSlot(s, gid);
      s.paragraphs.splice(after, 0, ...want.slice(n).map(t => newParagraph({ text: t })));
    }
    return true;
  }
  /** Bring the document to the form of one text per heading: what claims carry as paragraphs, and text that lies between the
   *  claims or after a subsection, becomes text paragraphs right under their heading (the claims stay, without prose). Nothing
   *  changes in a document that is in that form. Returns whether something changed. */
  function normalizeText(d) {
    let changed = false;
    for (const s of d.sections) {
      const of = groupOf(s), by = new Map(), moved = new Set();
      s.paragraphs.forEach((p, k) => {
        if (kind(p) !== 'prose' || trimmed(p.text) === '') return;
        const g = of[k] || '';
        if (!by.has(g)) by.set(g, []);
        if (p.claim || p.cid) { by.get(g).push(newParagraph({ text: p.text })); p.text = ''; changed = true; }
        else { by.get(g).push(p); moved.add(p); }
      });
      if (!by.size) continue;
      const out = [], put = g => { for (const t of by.get(g) || []) out.push(t); };
      put('');
      for (const p of s.paragraphs) { if (moved.has(p)) continue; out.push(p); if (kind(p) === 'group') put(p.id); }
      if (out.length !== s.paragraphs.length || out.some((p, i) => p !== s.paragraphs[i])) { s.paragraphs = out; changed = true; }
    }
    return changed;
  }

  // ---- blocks placed in the text (format v2) ----
  // A figure, table or equation is a block of its own on the Map. It is in the paper where a marker `{{c12}}` (its id) stands in
  // the text of a heading, and a marker stands there for every link between the block and a claim of that heading (a claim's
  // `needs`, either way): the link says to which text the block belongs, the marker where in it. A block without a link is on
  // the Map only. A document of format v1 placed its blocks by their place in the file; it is brought to v2 by `migrate`.

  const MARK_RE = /\{\{([A-Za-z0-9_-]+)\}\}/g;
  const markerOf = cid => '{{' + cid + '}}';
  /** Whether a document places its blocks by markers (format v2 or later). A new document is. */
  const isV2 = d => (d.formatLine ? /archipelago v(?:[2-9]|\d{2,})\b/.test(d.formatLine) : !d.sections.length);
  // What a marker can stand for: a block, or a claim with a citation (`cite: true`: `\cite{…}` stands where the marker is).
  const WIKI_KEY = t => {
    const bar = t.indexOf('|'), target = (bar >= 0 ? t.slice(0, bar) : t).replace(/#.*$/, ''), alias = bar >= 0 ? trimmed(t.slice(bar + 1)) : '';
    const name = target.slice(target.lastIndexOf('/') + 1).replace(/\.md$/i, '');
    for (const c of [name, alias]) if (/^@[^\s,{}@]+$/.test(c)) return c.slice(1);
    return name.startsWith('@') ? noteKey(target) : null;
  };
  // A literature note named by its title (`@Constructive Solid Geometry…`) has its key in its front matter: the app says which.
  let noteKeyFn = null;
  const setNoteKey = f => { noteKeyFn = f || null; };
  const noteKey = target => { try { return noteKeyFn ? noteKeyFn(target) || null : null; } catch { return null; } };
  const wikiKeys = text => { const r = []; for (const m of String(text || '').matchAll(/\[\[([^\]\n]+)\]\]/g)) { const k = WIKI_KEY(m[1]); if (k && !r.includes(k)) r.push(k); } return r; };
  let citeKeysFn = wikiKeys;
  /** The keys a text cites. latex.js installs its own reader (which also knows `[@a; @b]`); this one reads the wiki links. */
  const setCiteKeys = f => { citeKeysFn = f || wikiKeys; };
  const citeKeys = text => citeKeysFn(text);
  /** A claim (a card, or the claim a subsection was expanded from) whose text cites. */
  const isCiteClaim = p => !!p.cid && (isCard(p) || kind(p) === 'group') && citeKeys(p.claim).length > 0;
  /** A claim's text without its citations. */
  function stripCites(text) {
    return String(text || '').replace(/\[\[([^\]\n]+)\]\]/g, (m, t) => (WIKI_KEY(t) ? '' : m))
      .replace(/\[[^\[\]\n]*@[^\[\]\n]*\](?!\()/g, m => (citeKeysFn(m).length ? '' : m))
      .replace(/[ \t]+([,.;:])/g, '$1').replace(/[ \t]{2,}/g, ' ').trim();
  }
  /** Whether a claim says nothing but its citations. */
  const isPureCite = p => /^[\s,;.]*$/.test(stripCites(p.claim));
  /** The ids a note points at (`to=c7,c9`: claims, blocks, sections). */
  const tosOf = n => String(n.to || '').split(',').filter(Boolean);
  /** Where the claims and sections that a note points at are in the text: [{ id, s, gid }], gid of the heading that the claim is under
   *  ('' for the section itself). What does not resolve (a block, an id that is gone) is left out. */
  function noteTargets(d, n) {
    const r = [];
    for (const id of tosOf(n)) {
      outer: for (const s of d.sections) {
        if (s.sid && s.sid === id) { r.push({ id, s, gid: '' }); break; }
        const of = groupOf(s);
        for (let k = 0; k < s.paragraphs.length; k++) {
          const p = s.paragraphs[k];
          if (p.cid !== id) continue;
          if (kind(p) === 'group') { r.push({ id, s, gid: p.id }); break outer; }
          if (isCard(p)) { r.push({ id, s, gid: of[k] || '' }); break outer; }
        }
      }
    }
    return r;
  }
  /** The things a marker can stand for, by id: cid -> { p, s } for a block, { p, s, cite: true } for a claim with a citation, and
   *  { p, s: null, cite: true, note: true } for a note with a citation that is linked to a claim or a section: it is in the paper. */
  function blocksById(d) {
    const r = new Map();
    for (const s of d.sections) for (const p of s.paragraphs) {
      if (!p.cid || r.has(p.cid)) continue;
      if (isBlock(p)) r.set(p.cid, { p, s });
      else if (isCiteClaim(p)) r.set(p.cid, { p, s, cite: true });
    }
    for (const n of d.unplaced) if (n.cid && n.to && !r.has(n.cid) && citeKeys(n.text).length && noteTargets(d, n).length) r.set(n.cid, { p: n, s: null, cite: true, note: true });
    return r;
  }
  /** The ids of the blocks a text has markers of, in order, once per marker (`blocks`: from blocksById; without it every marker). */
  function markersIn(text, blocks) {
    const r = [];
    for (const m of String(text || '').matchAll(MARK_RE)) if (!blocks || blocks.has(m[1])) r.push(m[1]);
    return r;
  }
  /** A text in pieces: strings, and { cid } for each marker of a block of `blocks`. */
  function splitMarkers(text, blocks) {
    const out = [];
    let at = 0;
    for (const m of String(text || '').matchAll(MARK_RE)) {
      if (blocks && !blocks.has(m[1])) continue;
      out.push(text.slice(at, m.index), { cid: m[1] });
      at = m.index + m[0].length;
    }
    out.push(String(text || '').slice(at));
    return out;
  }
  const linked = (q, b) => q.needs.includes(b.cid) || (!!q.cid && b.needs.includes(q.cid));
  /** The claims of heading `gid` ('' = the section) that a block can be linked to: its cards, and the heading itself when it is
   *  the claim a subsection was expanded from. In the order of the document. */
  function claimsOf(s, gid) {
    const of = groupOf(s), r = [];
    s.paragraphs.forEach((p, k) => {
      if ((of[k] || '') !== (gid || '')) return;
      if (isCard(p) || (kind(p) === 'group' && p.id === gid && p.cid)) r.push(p);
    });
    return r;
  }
  /** The headings of a section: '' (the section itself), then the ids of its subsection headings. */
  const headingsOf = s => ['', ...s.paragraphs.filter(p => kind(p) === 'group').map(p => p.id)];
  const IDS = d => new Set([...d.sections.map(s => s.sid), ...d.sections.flatMap(s => s.paragraphs.map(p => p.cid)), ...d.unplaced.map(u => u.cid)]);

  /** A new claim for block `b` in heading `gid` of `s`, after the heading's last claim (else after its text). */
  function newClaimFor(d, s, gid, b) {
    const of = groupOf(s);
    let at = -1;
    s.paragraphs.forEach((p, k) => { if ((of[k] || '') === (gid || '') && (isCard(p) || isText(p))) at = k; });
    if (at < 0) at = textSlot(s, gid) - 1;
    const f = figure(b), kd = kind(b);
    const text = kd === 'figure' ? (trimmed(f.caption) || 'Figure') : kd === 'table' ? (trimmed(b.claim) || 'Table') : 'Equation';
    const q = newParagraph({ claim: text, cid: randomId('c', IDS(d)) });
    s.paragraphs.splice(at + 1, 0, q);
    return q;
  }

  /** The ids of the claims with a citation that are linked to another claim (either one `needs` the other): they are cited there,
   *  not where they stand. */
  function routedCites(d, blocks) {
    const r = new Set(), ids = new Set(d.sections.flatMap(s => s.paragraphs.filter(p => p.cid && !isBlock(p)).map(p => p.cid)));
    for (const s of d.sections) for (const p of s.paragraphs) {
      if (!p.cid || isBlock(p)) continue;
      for (const n of p.needs) {
        const it = blocks.get(n);
        if (it && it.cite && n !== p.cid) r.add(n);
        if (ids.has(n) && n !== p.cid && blocks.has(p.cid) && blocks.get(p.cid).cite) r.add(p.cid);
      }
    }
    return r;
  }
  /** Make markers and links agree, heading by heading. `textFirst`: the headings (`<section id>|<heading id or ''>`) whose text
   *  decides, or true for all: a marker without a link gets one (to the first claim of the heading that has none with that block,
   *  else, for a block, to a new claim), a link without a marker is removed. Everywhere else the links decide: a marker is added at
   *  the end of the text for a link that has none, a marker without a link is removed. A block linked for the first time that was
   *  waiting for its first link (autoPlace) is kept in that section.
   *  A claim with a citation is cited where a claim that depends on it stands (`needs`), and, when none does, in the text of its own
   *  heading: there it always has a marker (one that is deleted comes back at the end). Returns whether something changed. */
  function placeBlocks(d, textFirst) {
    const blocks = blocksById(d);
    let changed = false;
    // a marker of a claim that cites no more (the citation was taken out of it) is no marker
    const claimIds = new Set([...d.sections.flatMap(s => s.paragraphs.filter(p => p.cid && !isBlock(p)).map(p => p.cid)), ...d.unplaced.map(n => n.cid).filter(Boolean)]);
    const looksCite = t => /\[\[[^\]\n|]*\/?@[^\]\n]*\]\]|\[[^\[\]\n]*@[^\[\]\n]*\]/.test(String(t || ''));
    const mayCite = new Set([...d.sections.flatMap(s => s.paragraphs.filter(p => p.cid && looksCite(p.claim)).map(p => p.cid)), ...d.unplaced.filter(n => n.cid && looksCite(n.text)).map(n => n.cid)]);
    for (const s of d.sections) for (const gid of headingsOf(s)) {
      if (gid && !s.paragraphs.some(p => p.id === gid)) continue;
      const text = getText(s, gid);
      if (!text.includes('{{')) continue;
      let next = text;
      // (one whose literature note is not known yet, as before the app has read the front matter, keeps its marker where it is)
      for (const m of text.matchAll(MARK_RE)) if (claimIds.has(m[1]) && !blocks.has(m[1]) && !mayCite.has(m[1])) next = dropMarker(next, m[1]);
      if (next !== text) { setText(s, gid, next); changed = true; }
    }
    if (!blocks.size) return changed;
    const routed = routedCites(d, blocks), home = new Map();
    for (const s of d.sections) { const of = groupOf(s); s.paragraphs.forEach((p, k) => { const it = p.cid && blocks.get(p.cid); if (it && it.cite && it.p === p) home.set(p.cid, s.id + '|' + (of[k] || '')); }); }
    for (const s of d.sections) {
      for (const gid of headingsOf(s)) {
        if (gid && !s.paragraphs.some(p => p.id === gid)) continue;
        const text = getText(s, gid), have = new Map(), claims = claimsOf(s, gid), at = s.id + '|' + (gid || '');
        for (const cid of markersIn(text, blocks)) have.set(cid, (have.get(cid) || 0) + 1);
        const fromText = textFirst === true || (textFirst && textFirst.has(at));
        let next = text;
        for (const [cid, it] of blocks) {
          if (it.note) {
            // a note is cited in the text of each heading that a link of it points at, once
            const n = it.p, mine = noteTargets(d, n).filter(t => t.s === s && t.gid === (gid || '')), h = have.get(cid) || 0, e = mine.length ? 1 : 0;
            if (h === e) continue;
            changed = true;
            if (fromText && h > e) {
              const q = e ? null : claims.find(c => c.cid), add = id => { n.to = [...tosOf(n), id].join(','); };
              if (e) next = dropMarker(next, cid);                // one marker too many where it is cited already
              else if (q) add(q.cid);                             // put into the text of another claim's heading: it points at that claim too
              else if (!gid && s.sid) add(s.sid);                 // into the text of a section that has no claim: it points at the section
              else next = dropMarker(next, cid);                  // a subsection without a claim has nothing to point at
            } else if (fromText) n.to = tosOf(n).filter(id => !mine.some(t => t.id === id)).join(',');   // taken out of this text: the links into it go
            else if (h < e) next = (trimmed(next) ? next + '\n\n' : '') + markerOf(cid);
            else next = dropMarker(next, cid);
            continue;
          }
          const b = it.p, h = have.get(cid) || 0, cite = !!it.cite;
          const ls = claims.filter(q => q !== b && linked(q, b));
          const implicit = cite && !routed.has(cid) && home.get(cid) === at ? 1 : 0, e = ls.length + implicit;
          if (h === e) continue;
          changed = true;
          if (fromText && h > e) {
            for (let n = e; n < h; n++) {
              if (cite) {
                const q = claims.find(c => c !== b && !linked(c, b));
                if (q) q.needs.push(cid);
                else if (!routed.has(cid) && home.get(cid) !== at && isCard(b)) {
                  // nothing in this heading to cite it for: the claim goes here, where its citation is wanted
                  it.s.paragraphs.splice(it.s.paragraphs.indexOf(b), 1);
                  normalizeGroups(it.s);
                  const of = groupOf(s);
                  let k = -1;
                  s.paragraphs.forEach((p, j) => { if ((of[j] || '') === (gid || '') && (isCard(p) || isText(p))) k = j; });
                  if (k < 0) k = textSlot(s, gid) - 1;
                  s.paragraphs.splice(k + 1, 0, b);
                  it.s = s; home.set(cid, at); claims.push(b);
                } else next = dropMarker(next, cid);
                continue;
              }
              const q = claims.find(c => c !== b && !linked(c, b)) || newClaimFor(d, s, gid, b);
              if (!claims.includes(q)) claims.push(q);
              q.needs.push(cid);
            }
            const from = it.s;
            if (!cite && b.autoPlace) { b.autoPlace = false; if (from !== s) { from.paragraphs.splice(from.paragraphs.indexOf(b), 1); s.paragraphs.push(b); normalizeGroups(from); } }
          } else if (fromText && cite && implicit) {
            next = (trimmed(next) ? next + '\n\n' : '') + markerOf(cid);   // the marker of a claim that is cited where it stands comes back
          } else if (fromText) {
            for (const q of ls.slice(h)) { q.needs = q.needs.filter(x => x !== cid); if (q.cid) b.needs = b.needs.filter(x => x !== q.cid); }
          } else if (h < e) {
            next = (trimmed(next) ? next + '\n\n' : '') + Array.from({ length: e - h }, () => markerOf(cid)).join('\n\n');
          } else {
            for (let n = e; n < h; n++) next = dropMarker(next, cid);
          }
        }
        if (next !== text) setText(s, gid, next);
      }
    }
    return changed;
  }
  /** The claims with a citation whose last marker `newText` (the text of heading `gid` of `s`, as it is going to be) would take away:
   *  the ones that are not cited anywhere else. */
  function lostCites(d, s, gid, newText) {
    const blocks = blocksById(d), lost = [];
    const total = new Map();
    for (const q of d.sections) for (const g of headingsOf(q)) for (const cid of markersIn(getText(q, g), blocks)) total.set(cid, (total.get(cid) || 0) + 1);
    const before = new Map(), after = new Map();
    for (const cid of markersIn(getText(s, gid), blocks)) before.set(cid, (before.get(cid) || 0) + 1);
    for (const cid of markersIn(newText, blocks)) after.set(cid, (after.get(cid) || 0) + 1);
    for (const [cid, n] of before) {
      const it = blocks.get(cid), a = after.get(cid) || 0;
      if (it.cite && a < n && (total.get(cid) || 0) - n + a === 0) lost.push(cid);
    }
    return lost;
  }
  /** `text` without its last marker of `cid` (and a blank that it leaves doubled). */
  function dropMarker(text, cid) {
    const m = markerOf(cid), i = text.lastIndexOf(m);
    if (i < 0) return text;
    let a = i, b = i + m.length;
    if (text[a - 1] === ' ' && (b >= text.length || /\s/.test(text[b]))) a--;
    else if (text[b] === ' ' && (a === 0 || /\s/.test(text[a - 1]))) b++;
    return text.slice(0, a) + text.slice(b);
  }
  /** Remove every marker of the blocks `cids` (that are deleted) from the texts. */
  function removeMarkers(d, cids) {
    const gone = new Set(cids);
    if (!gone.size) return;
    for (const s of d.sections) for (const gid of headingsOf(s)) {
      const text = getText(s, gid);
      let next = text;
      for (const cid of markersIn(text)) if (gone.has(cid)) next = dropMarker(next, cid);
      if (next !== text) setText(s, gid, next);
    }
  }

  /** Where a caret at a place of the old text is in the new text, when the parts `segs` ({ from, to, len }: replaced by `len` characters)
   *  were replaced: after a part it is shifted, inside one it goes behind it. */
  const caretMap = segs => pos => {
    let delta = 0;
    for (const g of segs) {
      if (pos >= g.to) delta += g.len - (g.to - g.from);
      else if (pos > g.from) return g.from + delta + g.len;
      else break;
    }
    return pos + delta;
  };
  /** Display math (`$$ … $$`), images (`![caption](path)`) and tables (a paragraph of `|` lines with a rule) written into the
   *  text of heading `gid` become blocks of their own: each is replaced by its marker, and gets a new claim of the heading,
   *  linked to it. Returns { text, made: [{ p, at, end }] } (`at`..`end`: where the marker stands in `text`). */
  function absorbBlocks(d, s, gid, value, only) {
    const used = IDS(d), made = [];
    const found = [];
    if (!only) for (const m of value.matchAll(/\$\$([^]*?)\$\$/g)) if (trimmed(m[1])) found.push({ at: m.index, end: m.index + m[0].length, text: m[1].includes('\n') ? '$$\n' + trimmed(m[1]) + '\n$$' : '$$ ' + trimmed(m[1]) + ' $$' });
    if (!only) for (const m of value.matchAll(/!\[([^\]\n]*)\]\(([^)\s]+)\)/g)) found.push({ at: m.index, end: m.index + m[0].length, text: m[0] });
    let off = 0;
    for (const c of value.split(/(\n[ \t]*\n)/)) {
      const ls = c.split('\n').filter(l => trimmed(l) !== '');
      // the same test as kind(): what would be read as a table is one, so a text paragraph is never a block in disguise
      if (ls.length && trimmed(ls[0]).startsWith('|') && ls.some(isRuleLine)) {
        const a = off + c.indexOf(ls[0]);
        found.push({ at: a, end: a + trimmed(c.slice(c.indexOf(ls[0]))).length, text: ls.map(trimmed).join('\n') });
      }
      off += c.length;
    }
    found.sort((x, y) => x.at - y.at);
    let text = '', at = 0;
    const segs = [];   // what was replaced, to carry a caret over
    for (const f of found) {
      if (f.at < at) continue;   // inside one found before (an image in a table, say)
      // its card on the Map says what it is (a table without a `Table:` line has it as its caption)
      const kd = kind(newParagraph({ text: f.text })), fg = figure(newParagraph({ text: f.text }));
      const b = newParagraph({ text: f.text, cid: randomId('c', used), claim: kd === 'figure' ? (trimmed(fg.caption) || 'Figure') : kd === 'table' ? 'Table' : 'Equation' });
      s.paragraphs.push(b);
      const mk = markerOf(b.cid);
      text += value.slice(at, f.at);
      made.push({ p: b, at: text.length, end: text.length + mk.length });
      segs.push({ from: f.at, to: f.end, len: mk.length });
      text += mk;
      at = f.end;
    }
    text += value.slice(at);
    for (const m of made) { const q = newClaimFor(d, s, gid, m.p); used.add(q.cid); q.needs.push(m.p.cid); }
    return { text, made, map: caretMap(segs) };
  }

  // ---- citations in the text become claims ----
  // A citation in the text (`[@key]`, `[@a; @b]`, `[see @a, p. 3]`, `[[note|@key]]`) is a claim with a marker, as a figure is a block: the
  // claim can then be linked to other places on the Map. Typed or pasted into Prose, or coming back from Overleaf, it is turned into
  // one at once; `absorbCitesAll` does it for what is in a document already.

  /** The text with what is not text for the reader of citations (code, raw LaTeX, maths, markers) replaced by blanks, place for place. */
  function maskedForCites(v) {
    let out = '', fence = '';
    for (const line of v.split('\n')) {
      const was = fence;
      fence = fenceAfter(fence, line);
      out += (was || fence ? line.replace(/[^\n]/g, ' ') : line) + '\n';
    }
    out = out.slice(0, -1);
    const blank = m => m.replace(/[^\n]/g, ' ');
    return out.replace(/\$\$[^]*?\$\$/g, blank).replace(/`[^`\n]*`/g, blank).replace(/\$[^\s$][^$\n]*\$/g, blank).replace(/\{\{[A-Za-z0-9_-]+\}\}/g, blank);
  }
  /** The citations in a text, in order: [{ at, end, text, keys }]. */
  function citesInText(v) {
    const m = maskedForCites(v), found = [];
    for (const x of m.matchAll(/\[\[([^\]\n]+)\]\]/g)) if (WIKI_KEY(x[1])) found.push({ at: x.index, end: x.index + x[0].length });
    for (const x of m.matchAll(/\[[^\[\]\n]*@[^\[\]\n]*\](?!\()/g)) if (citeKeysFn(x[0]).length) found.push({ at: x.index, end: x.index + x[0].length });
    found.sort((a, b) => a.at - b.at);
    const r = [];
    for (const f of found) if (!r.length || f.at >= r[r.length - 1].end) r.push({ ...f, text: v.slice(f.at, f.end), keys: citeKeysFn(v.slice(f.at, f.end)) });
    return r;
  }
  /** Whether a citation says more than its keys (`[see @a, p. 3]`: a word before it, a place after it). */
  const hasLocator = text => /[^\[\];,\s]/.test(text.replace(/\[\[[^\]]*\]\]/g, '').replace(/-?@[A-Za-z0-9_][\w:.#$%&+?<>~/-]*/g, ''));

  /** Turn the citations of `value` (the text of heading `gid` of `s`) into claims of that heading, each with its marker where the
   *  citation stood. A claim that cites the same keys already, is linked to something else (so it is cited there, and stays so) and
   *  has a claim in this heading to be linked to, is used again: it is linked to that claim, and its marker stands here too.
   *  `fresh`: the ids of claims made earlier in the same pass (they are not used again). Returns { text, made: [{ cid, at, end }], reused }
   *  (`at`..`end` where the marker stands in `text`). */
  function absorbCites(d, s, gid, value, opts) {
    const fresh = opts && opts.fresh;
    const found = citesInText(value);
    if (!found.length) return { text: value, made: [], reused: 0, map: p => p };
    const link = preferring(d, opts && opts.link);
    const used = IDS(d), blocks = blocksById(d), routed = routedCites(d, blocks), made = [], claims = claimsOf(s, gid);
    const made0 = fresh || new Set();
    const segs = [];
    let text = '', at = 0, reused = 0;
    for (const f of found) {
      let cid = null;
      if (!hasLocator(f.text)) {
        for (const [id, it] of blocks) {
          if (!it.cite || it.note || made0.has(id) || !routed.has(id) || !isCard(it.p) || !isPureCite(it.p) || hasLocator(it.p.claim)) continue;
          if (citeKeysFn(it.p.claim).join() !== f.keys.join()) continue;
          const t = claims.find(c => c !== it.p && c.cid && !isCiteClaim(c) && !linked(c, it.p));
          if (!t) continue;
          t.needs.push(id);
          cid = id; reused++;
          break;
        }
      }
      if (!cid) {
        const q = newParagraph({ claim: linkedCite(f, link), cid: randomId('c', used) });
        // after the last claim or paragraph of this heading
        const of = groupOf(s);
        let k = -1;
        s.paragraphs.forEach((p, j) => { if ((of[j] || '') === (gid || '') && (isCard(p) || isText(p))) k = j; });
        if (k < 0) k = textSlot(s, gid) - 1;
        s.paragraphs.splice(k + 1, 0, q);
        claims.push(q);
        made0.add(q.cid);
        cid = q.cid;
      }
      text += value.slice(at, f.at);
      const mk = markerOf(cid);
      made.push({ cid, at: text.length, end: text.length + mk.length });
      segs.push({ from: f.at, to: f.end, len: mk.length });
      text += mk;
      at = f.end;
    }
    text += value.slice(at);
    return { text, made, reused, map: caretMap(segs) };
  }
  /** `absorbCites` for the text of every heading of a document. Returns the number of citations that were turned into claims. */
  function absorbCitesAll(d, link) {
    let n = 0;
    const fresh = new Set();
    for (const s of d.sections) for (const gid of headingsOf(s)) {
      if (gid && !s.paragraphs.some(p => p.id === gid)) continue;
      const text = getText(s, gid), r = absorbCites(d, s, gid, text, { fresh, link });
      if (r.made.length) { setText(s, gid, r.text); n += r.made.length; }
    }
    return n + linkCiteClaims(d, link);
  }
  /** The links of the document that cite a key, as written (`[[note|@key]]`): key -> link. A key that is cited by a link already is linked to
   *  that note again, not to another note of the same key (a library often has copies). */
  function existingCiteLinks(d) {
    const r = new Map();
    const scan = text => { for (const m of String(text || '').matchAll(/\[\[([^\]\n]+)\]\]/g)) { const k = WIKI_KEY(m[1]); if (k && !r.has(k)) r.set(k, m[0]); } };
    for (const s of d.sections) for (const p of s.paragraphs) scan(p.claim), scan(p.text);
    for (const u of d.unplaced) scan(u.text);
    return r;
  }
  /** `link` (key -> link or null) that gives the link the document has already for a key first. */
  function preferring(d, link) {
    if (!link) return null;
    const have = existingCiteLinks(d);
    return k => have.get(k) || link(k);
  }
  /** What a citation says as the text of a claim: `[@a; @b]` as links to the literature notes (`[[note|@a]] [[note|@b]]`, Obsidian's own form, which
   *  is shown as links in the claims), when `link` (key -> `[[…|@key]]` or null) finds a note for every key and the citation has no words
   *  around its keys; else as it was written. */
  function linkedCite(f, link) {
    if (!link || !f.text.startsWith('[') || f.text.startsWith('[[') || hasLocator(f.text)) return f.text;
    const links = f.keys.map(k => link(k));
    return links.every(Boolean) ? links.join(' ') : f.text;
  }
  /** The claims that cite in Pandoc's form (`[@key]`) say it as links to the literature notes where there are such notes. Returns how many. */
  function linkCiteClaims(d, link0) {
    const link = preferring(d, link0);
    if (!link) return 0;
    let n = 0;
    for (const s of d.sections) for (const p of s.paragraphs) {
      if (!p.cid || !(isCard(p) || kind(p) === 'group') || !/\[@|\[[^\[\]]*@/.test(p.claim)) continue;
      const parts = citesInText(p.claim);
      if (!parts.length) continue;
      let out = '', at = 0;
      for (const f of parts) { out += p.claim.slice(at, f.at) + linkedCite(f, link); at = f.end; }
      out += p.claim.slice(at);
      if (out !== p.claim) { p.claim = out; n++; }
    }
    for (const u of d.unplaced) {
      if (!u.cid || !/\[[^\[\]]*@/.test(u.text)) continue;
      let out = '', at = 0;
      for (const f of citesInText(u.text)) { out += u.text.slice(at, f.at) + linkedCite(f, link); at = f.end; }
      out += u.text.slice(at);
      if (out !== u.text) { u.text = out; n++; }
    }
    return n;
  }


  /** Bring a document of format v1 to v2: every block that is linked to no claim is linked to the claim before it in its heading
   *  (else the first after it, the heading's own claim, or a new claim), and every link gets its marker at the end of the text
   *  of its heading. A block that is linked keeps its links, so it is in the paper where they are (which may be another text than
   *  the one it stood after). Returns { twice: ids of the blocks in the paper more than once now (linked to several claims),
   *  moved: ids of the blocks that are in another text now }, or null when there was nothing to do. */
  function migrate(d) {
    if (isV2(d)) return null;
    assignIDs(d);
    const home = new Map();   // block id -> the heading it stood in: `<section id>|<heading id>`
    for (const s of d.sections) { const of = groupOf(s); s.paragraphs.forEach((b, k) => { if (isBlock(b)) home.set(b.cid, s.id + '|' + (of[k] || '')); }); }
    const all = d.sections.flatMap(s => s.paragraphs.filter(q => isCard(q) || (kind(q) === 'group' && q.cid)));
    for (const s of d.sections) {
      const of = groupOf(s);
      s.paragraphs.forEach((b, k) => {
        if (!isBlock(b) || all.some(q => linked(q, b))) return;
        const gid = of[k] || '', mine = s.paragraphs.map((q, j) => [q, j]).filter(([q, j]) => (of[j] || '') === gid && isCard(q));
        const before = mine.filter(([, j]) => j < k).pop(), after = mine.find(([, j]) => j > k);
        const head = gid ? s.paragraphs.find(q => q.id === gid) : null;
        const q = (before || after || [])[0] || (head && head.cid ? head : null) || newClaimFor(d, s, gid, b);
        q.needs.push(b.cid);
      });
    }
    d.formatLine = formatLine;
    placeBlocks(d);
    const count = new Map(), at = new Map();
    for (const s of d.sections) for (const gid of headingsOf(s)) for (const cid of markersIn(getText(s, gid))) {
      count.set(cid, (count.get(cid) || 0) + 1);
      if (!at.has(cid)) at.set(cid, new Set());
      at.get(cid).add(s.id + '|' + gid);
    }
    return { twice: [...count].filter(([, n]) => n > 1).map(([cid]) => cid), moved: [...home].filter(([cid, h]) => at.has(cid) && !at.get(cid).has(h)).map(([cid]) => cid) };
  }

  /** The headings that are open after paragraphs[0 .. i-1], outermost first: [{ id, level }]. A heading closes every open
   *  heading of its own level or deeper, an end marker of level L closes those of level L or deeper. */
  function openAt(s, i) {
    const st = [];
    for (let k = 0; k < i && k < s.paragraphs.length; k++) {
      const p = s.paragraphs[k], kd = kind(p);
      if (kd === 'group') { const l = level(p); while (st.length && st[st.length - 1].level >= l) st.pop(); st.push({ id: p.id, level: l }); }
      else if (kd === 'groupEnd') { const l = level(p); while (st.length && st[st.length - 1].level >= l) st.pop(); }
    }
    return st;
  }

  /** For each paragraph, the id of the innermost subsection heading it belongs to (null outside any). A heading is in itself. */
  function groupOf(s) {
    const r = [], st = [];
    for (const p of s.paragraphs) {
      const kd = kind(p);
      if (kd === 'group') { const l = level(p); while (st.length && st[st.length - 1].level >= l) st.pop(); st.push({ id: p.id, level: l }); }
      else if (kd === 'groupEnd') { const l = level(p); while (st.length && st[st.length - 1].level >= l) st.pop(); }
      r.push(st.length ? st[st.length - 1].id : null);
    }
    return r;
  }
  /** For each paragraph, the ids of the headings it is in, outermost first (a heading is in its own path). */
  function pathOf(s) {
    const r = [], st = [];
    for (const p of s.paragraphs) {
      const kd = kind(p);
      if (kd === 'group') { const l = level(p); while (st.length && st[st.length - 1].level >= l) st.pop(); st.push({ id: p.id, level: l }); }
      else if (kd === 'groupEnd') { const l = level(p); while (st.length && st[st.length - 1].level >= l) st.pop(); }
      r.push(st.map(e => e.id));
    }
    return r;
  }
  /** The innermost subsection an item inserted at index i falls into (null: the section itself). */
  function groupAt(s, i) {
    const st = openAt(s, i);
    return st.length ? st[st.length - 1].id : null;
  }
  /** Index just past the last member of subsection g, with the subsections nested in it: up to the next heading or end
   *  marker of its own level or a higher one (that end marker is not part of it). */
  function endOfGroup(s, g) {
    let i = s.paragraphs.findIndex(p => p.id === g);
    if (i < 0) return null;
    const l = level(s.paragraphs[i]);
    i += 1;
    while (i < s.paragraphs.length && !(isMarker(s.paragraphs[i]) && level(s.paragraphs[i]) <= l)) i += 1;
    return i;
  }
  /** The last index of the subtree of heading g, counting its closing end marker when that closes exactly g. */
  function subtreeEnd(s, g) {
    const e = endOfGroup(s, g);
    if (e === null) return null;
    const p = s.paragraphs[e];
    return p && kind(p) === 'groupEnd' && level(p) === level(s.paragraphs.find(q => q.id === g)) ? e + 1 : e;
  }
  /** Move the heading at index i and everything nested in it down (or up) by `delta` levels. False, and nothing changed,
   *  when that would leave 2..5. */
  function shiftLevels(s, i, delta) {
    const e = subtreeEnd(s, s.paragraphs[i].id);   // with the end marker that closes exactly this subsection
    const items = s.paragraphs.slice(i, e).filter(isMarker);
    if (items.some(p => { const l = level(p) + delta; return l < 2 || l > MAX_LEVEL; })) return false;
    for (const p of items) withLevel(p, level(p) + delta);
    return true;
  }
  /** The deepest level that a heading inside subsection g (or the subtree of heading g) reaches, relative to g. */
  function depthBelow(s, g) {
    const i = s.paragraphs.findIndex(p => p.id === g), e = endOfGroup(s, g);
    if (i < 0) return 0;
    return Math.max(0, ...s.paragraphs.slice(i + 1, e).filter(p => kind(p) === 'group').map(p => level(p) - level(s.paragraphs[i])));
  }
  /** The numbers LaTeX gives the headings: { sections: Map(section id -> '2'), headings: Map(heading paragraph id -> '2.1.3') }. A skipped
   *  level counts as 0, as in LaTeX. */
  function numbering(d) {
    const sections = new Map(), headings = new Map(), pl = plan(d);
    let n = 0;
    d.sections.forEach(s => {
      if (pl.secOff.has(s.id)) return;   // a block that is switched off has no number: it is not in the paper
      n++;
      sections.set(s.id, String(n));
      const c = [0, 0, 0, 0, 0, 0];
      for (const p of s.paragraphs) {
        if (kind(p) !== 'group') continue;
        const l = level(p);
        c[l]++;
        for (let k = l + 1; k <= MAX_LEVEL; k++) c[k] = 0;
        headings.set(p.id, [n, ...c.slice(2, l + 1)].join('.'));
      }
    });
    return { sections, headings };
  }

  // ---- blocks that are switched off ----
  // Every block of the Map (an island, or a free-floating figure, table or equation) has a switch. One that is off is not in
  // the paper: not in Prose, not in the LaTeX. The ids of the ones that are off are in the front matter, `inactive: s4, c10`
  // (so that a plugin that does not know the switch leaves them alone). Of an island that is off, only the claims that a claim
  // of a block that is on is linked to (either depends on the other, `needs`) are shown, each below the claim it is linked to.

  /** The ids (of islands and blocks) that are switched off. */
  function inactiveIds(d) {
    const fl = d.frontLines || [];
    for (let k = 1; k < fl.length - 1; k++) {
      const m = fl[k].match(/^inactive:\s*(.*)$/);
      if (m) return new Set(m[1].replace(/^(["'])(.*)\1$/, '$2').split(/[\s,]+/).filter(Boolean));
    }
    return new Set();
  }

  /** What the paper shows. Returns { off (ids), secOff (ids of the islands that are off), hidden (ids of the paragraphs that are
   *  not shown where they are), pulled (id of a paragraph -> the paragraphs of islands that are off that are shown below it) }. */
  function plan(d) {
    const off = inactiveIds(d), hidden = new Set(), secOff = new Set(), pulled = new Map(), where = new Map();
    for (const s of d.sections) for (const p of s.paragraphs) if (p.cid) where.set(p.cid, { p, s });
    for (const s of d.sections) {
      const sOff = !!s.sid && off.has(s.sid);
      if (sOff) secOff.add(s.id);
      for (const p of s.paragraphs) {
        if (isBlock(p)) { if (p.cid && off.has(p.cid)) hidden.add(p.id); }   // a block has a switch of its own
        else if (sOff) hidden.add(p.id);
      }
    }
    if (secOff.size) {
      // the claims of the islands that are off that depend on a claim (cid -> them), in the order of the document
      const dependents = new Map();
      for (const s of d.sections) if (secOff.has(s.id)) for (const q of s.paragraphs) {
        if (!isCard(q)) continue;
        for (const n of q.needs) { if (!dependents.has(n)) dependents.set(n, []); dependents.get(n).push(q); }
      }
      const shown = new Set();   // each claim of an island that is off is shown once, below the first claim it is linked to
      for (const s of d.sections) for (const p of s.paragraphs) {
        if (hidden.has(p.id) || isBlock(p) || !p.cid && !p.needs.length) continue;
        // what this claim needs, then what needs this claim
        const linked = [...p.needs.map(n => (where.get(n) || {}).p), ...(dependents.get(p.cid) || [])];
        for (const q of linked) {
          if (!q || q === p || !hidden.has(q.id) || !isCard(q) || shown.has(q.id)) continue;
          shown.add(q.id);
          if (!pulled.has(p.id)) pulled.set(p.id, []);
          pulled.get(p.id).push(q);
        }
      }
    }
    return { off, hidden, secOff, pulled };
  }
  /** Drop end markers that close nothing or sit right before another marker or the section end. */
  function normalizeGroups(s) {
    const out = [], st = [];
    s.paragraphs.forEach((p, k) => {
      const kd = kind(p), l = kd === 'group' || kd === 'groupEnd' ? level(p) : null;
      if (kd === 'group') { while (st.length && st[st.length - 1] >= l) st.pop(); st.push(l); }
      if (kd === 'groupEnd') {
        const next = s.paragraphs[k + 1];
        // closes nothing / is the last paragraph / the next heading or end marker closes the same (or more)
        if (!st.some(x => x >= l) || !next || (isMarker(next) && level(next) <= l)) return;
        while (st.length && st[st.length - 1] >= l) st.pop();
      }
      out.push(p);
    });
    if (out.length !== s.paragraphs.length) s.paragraphs = out;
  }

  // ---- line syntax ----

  /** Value of `<!-- key: value -->`, or null. */
  function comment(line, key) {
    const t = trimmed(line);
    if (!t.startsWith('<!--') || !t.endsWith('-->') || [...t].length < 7) return null;
    const inner = trimmed(t.slice(4, -3));
    if (!inner.startsWith(key + ':')) return null;
    return trimmed(inner.slice(key.length + 1));
  }

  /** `k=v k2=v2` tokens, or null if any token is not of that form. */
  function tokens(s) {
    const r = {}; let n = 0;
    for (const t of s.split(' ').filter(Boolean)) {
      const e = t.indexOf('=');
      if (e <= 0) return null;
      r[t.slice(0, e)] = t.slice(e + 1); n++;
    }
    return n ? r : null;
  }

  function point(s) {
    if (s == null) return null;
    const p = s.split(',').filter(Boolean);
    if (p.length !== 2) return null;
    const x = num(p[0]), y = num(p[1]);
    return x === null || y === null ? null : { x, y };
  }

  const metaKeys = ['id', 'needs', 'pos', 'w', 'src', 'tab'];
  const unesc = t => { try { return decodeURIComponent(t); } catch { return t; } };

  function meta(claim, kv) {
    return {
      claim, cid: kv.id ?? '', needs: (kv.needs ?? '').split(',').filter(Boolean),
      pos: point(kv.pos), w: num(kv.w), src: kv.src ? unesc(kv.src) : '', tab: kv.tab || '',
    };
  }

  /** Split `text | id=c3 needs=c1,c2 pos=10,20` into text and metadata. */
  function claimMeta(s0) {
    const s = ' ' + s0;   // the leading space lets an empty claim (`| id=c3`) find its bar too
    const bar = s.lastIndexOf(' | ');
    const kv = bar >= 0 ? tokens(s.slice(bar + 3)) : null;
    // a key this version does not know (a newer one wrote it) is not part of the claim's text: the line is kept as it is unless the claim changes
    if (!kv || !Object.keys(kv).every(k => metaKeys.includes(k) || /^[a-z]{2,8}$/.test(k))) {
      return { claim: trimmed(s), cid: '', needs: [], pos: null, w: null, src: '', tab: '' };
    }
    return meta(trimmed(s.slice(0, bar)), kv);
  }

  function claimLine(m, key = 'claim') {
    const md = [];
    if (m.cid) md.push('id=' + m.cid);
    if (m.needs.length) md.push('needs=' + m.needs.join(','));
    if (m.pos) md.push(`pos=${rnd(m.pos.x)},${rnd(m.pos.y)}`);
    if (m.w != null) md.push('w=' + rnd(m.w));
    if (m.src) md.push('src=' + encodeURIComponent(m.src));
    if (m.tab) md.push('tab=' + m.tab);
    const parts = (m.claim ? [oneLine(m.claim)] : []).concat(md.length ? ['|', ...md] : []);
    return `<!-- ${key}:` + parts.map(x => ' ' + x).join('') + ' -->';
  }

  /** The text of a claim comment or a subsection comment (`<!-- subsection: text | id=c5 needs=c1 -->`, the claim an expanded
   *  subsection came from), or null. */
  const claimComment = l => { const c = comment(l, 'claim'); return c !== null ? c : comment(l, 'subsection'); };

  /** The `k=v` pairs of one metadata segment of a claim comment (metaKeys only, in order), or null. */
  function metaPairs(seg) {
    const r = [];
    for (const t of trimmed(seg).split(' ').filter(Boolean)) {
      const e = t.indexOf('=');
      if (e <= 0 || !metaKeys.includes(t.slice(0, e))) return null;
      r.push([t.slice(0, e), t.slice(e + 1)]);
    }
    return r.length ? r : null;
  }

  /** A claim comment's text and its trailing metadata segments (normally one). */
  function claimParts(c) {
    const segs = c.split('|'), groups = [];
    while (segs.length > 1) {
      const m = metaPairs(segs[segs.length - 1]);
      if (!m) break;
      groups.unshift(m);
      segs.pop();
    }
    return { text: trimmed(segs.join('|')), groups };
  }

  /** Written right after the front matter so a reader (or an LLM) learns the comment syntax. Never parsed. */
  const formatLine = '<!-- archipelago v2: `# ` heading = section, island = its map position (id=s*). '
    + 'claim = one-line summary card of the paragraph below it (id=c*), needs = ids it depends on, '
    + 'pos/w = floating figure/table/equation card on the map, {{c*}} in the text = that block (or the citation of that claim) is placed there, `## ` to `##### ` = subsection (nested, closed by <!-- endgroup --> or <!-- endgroup ### -->), '
    + '`<!-- subsection: -->` under a heading = the claim it was expanded from (id, needs). '
    + 'Notes at the end = loose notes on the map, not in the paper (id=u*), to = section or claim a note points at. -->';
  const isFormatLine = l => trimmed(l).startsWith('<!-- archipelago v');

  /** Whether `text` is an Archipelago document, as opposed to an ordinary Markdown note. Every document
   *  has the format line as its first line after the front matter (and blank lines); a note that merely
   *  quotes the line further down, in a code block say, is not one. */
  function isDocument(text) {
    const lines = text.replace(/^\uFEFF/, '').slice(0, 20000).split('\n');
    let i = 0;
    if (lines.length > 1 && trimmed(lines[0]) === '---') {
      const end = lines.findIndex((l, k) => k >= 1 && trimmed(l) === '---');
      if (end < 0) return false;
      i = end + 1;
    }
    while (i < lines.length && trimmed(lines[i]) === '') i++;
    return i < lines.length && isFormatLine(lines[i]);
  }

  const notesMarker = '<!-- notes: loose notes on the map, not part of the paper -->';

  /** `- text <!-- id=u1 to=c3 pos=10,20 -->`: one note of the notes block. A bare `- text` is a note too. */
  function noteItem(line) {
    const t = trimmed(line);
    if (!t.startsWith('- ')) return null;
    let text = t.slice(2), kv = {};
    const open = text.lastIndexOf('<!--');
    const m = t.endsWith('-->') && open >= 0 ? tokens(trimmed(text.slice(open + 4, -3))) : null;
    if (m) {
      kv = m;
      text = text.slice(0, open);
      if (text.endsWith(' ')) text = text.slice(0, -1);   // only the separator, so the text keeps its own spaces
    } else {
      text = trimmed(text);
    }
    return newIdea({ cid: kv.id ?? '', text, pos: point(kv.pos) ?? { x: 0, y: 0 }, to: kv.to ?? '' });
  }

  function noteLine(n) {
    const md = [];
    if (n.cid) md.push('id=' + n.cid);
    if (n.to) md.push('to=' + n.to);
    md.push(`pos=${rnd(n.pos.x)},${rnd(n.pos.y)}`);
    return ['-', ...(n.text ? [oneLine(n.text)] : []), '<!--', ...md, '-->'].join(' ');
  }

  function islandLine(sid, p) {
    const kv = [];
    if (sid) kv.push('id=' + sid);
    if (p) kv.push('x=' + rnd(p.x), 'y=' + rnd(p.y));
    return kv.length ? '<!-- island: ' + kv.join(' ') + ' -->' : null;
  }

  function keyValue(line) {
    const r = line.indexOf(':');
    if (r < 0) return null;
    const k = trimmed(line.slice(0, r));
    let v = trimmed(line.slice(r + 1));
    if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
      v = v.slice(1, -1).replaceAll('\\"', '"');
    }
    return [k, v];
  }

  function yamlValue(v) {
    const q = v.includes(': ') || v.includes('#') || v.startsWith('"') || v.startsWith("'")
      || v.startsWith('[') || v.startsWith('{') || v.startsWith('-');
    return q ? '"' + v.replaceAll('"', '\\"') + '"' : v;
  }
  const yamlLine = (k, v) => `${k}: ${yamlValue(v)}`;

  // ---- parse ----

  /** The fence a Markdown line leaves us in: '' outside a fence, else the opening run (``` or ~~~ or longer). */
  function fenceAfter(state, line) {
    const m = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (!state) return m && !(m[1][0] === '`' && m[2].includes('`')) ? m[1] : '';
    return m && m[1][0] === state[0] && m[1].length >= state.length && trimmed(m[2]) === '' ? '' : state;
  }

  function parse(text) {
    const d = newDoc();
    if (text.charCodeAt(0) === 0xFEFF) { d.bom = true; text = text.slice(1); }
    if (text.includes('\r\n')) d.eol = '\r\n';
    const lines = text.split(d.eol === '\r\n' ? /\r?\n/ : '\n');
    let i = 0;
    const end = lines.length > 1 && trimmed(lines[0]) === '---'
      ? lines.findIndex((l, k) => k >= 1 && trimmed(l) === '---') : -1;
    if (end >= 1) {
      const fl = lines.slice(0, end + 1);
      d.frontLines = fl;
      let k = 1;
      while (k < fl.length - 1) {
        const l = fl[k], kv = l.startsWith(' ') ? null : keyValue(l);
        if (kv) {
          const [key, v] = kv;
          if (key === 'title') d.title = v;
          if (key === 'thesis') d.thesis = v;
          if (key === 'unplaced') {
            let j = k + 1;
            const items = [];
            while (j < fl.length - 1 && (fl[j].startsWith(' ') || fl[j].startsWith('-') || trimmed(fl[j]) === '')) {
              let t = trimmed(fl[j]);
              if (t.startsWith('- ')) { items.push({}); t = t.slice(2); }
              const ikv = keyValue(t);
              if (ikv && items.length) items[items.length - 1][ikv[0]] = ikv[1];
              j += 1;
            }
            d.unplaced = items.map(it => newIdea({
              cid: it.id ?? '', text: it.text ?? '', pos: { x: num(it.x ?? '') ?? 0, y: num(it.y ?? '') ?? 0 }, to: it.to ?? '',
            }));
            d.unplacedRange = [k, j];
            k = j;
            continue;
          }
        }
        k += 1;
      }
      d.origTitle = d.title;
      d.origThesis = d.thesis;
      i = end + 1;
    }
    // The notes block runs from its marker to the end of the file.
    let body = lines.slice(i);
    let fence = '';
    for (let k = 0; k < body.length; k++) {
      fence = fenceAfter(fence, body[k]);
      if (!fence && comment(body[k], 'notes') !== null) {
        d.notesLines = body.slice(k);
        d.unplaced = d.unplaced.concat(body.slice(k + 1).map(noteItem).filter(Boolean));
        body = body.slice(0, k);
        break;
      }
    }
    d.origUnplaced = JSON.parse(JSON.stringify(d.unplaced));
    const chunks = [];
    let current = [], seenHeading = false, inFence = '';
    for (const l of body) {
      inFence = fenceAfter(inFence, l);
      if (!inFence && isHeading(l)) {
        if (seenHeading) chunks.push(current); else d.preamble = current;
        current = [l];
        seenHeading = true;
      } else {
        current.push(l);
      }
    }
    if (seenHeading) chunks.push(current); else d.preamble = current;
    const f = d.preamble.findIndex(isFormatLine);
    if (f >= 0) { d.formatLine = d.preamble[f]; d.preamble.splice(f, 1); }
    d.sections = chunks.map(parseSection);
    return d;
  }

  function parseSection(ls) {
    const title = trimmed(ls[0].slice(1));
    let j = 1, syn = '', island = null, sid = '';
    const dropped = [];   // indexes of island lines after the first
    while (j < ls.length) {
      if (trimmed(ls[j]) === '') { j += 1; continue; }
      const s = comment(ls[j], 'synopsis');
      if (s !== null) { syn = s; j += 1; continue; }
      const isl = comment(ls[j], 'island'), kv = isl !== null ? tokens(isl) : null;
      if (kv) {
        // A second island line (two edits that were merged) must not win over the first, which is the one that is rewritten
        // when the island moves: it would put the island back where it was. Only the first is kept.
        if (island === null && !sid) { island = point(`${kv.x ?? ''},${kv.y ?? ''}`); sid = kv.id ?? ''; } else dropped.push(j);
        j += 1; continue;
      }
      break;
    }
    const header = ls.slice(0, j).filter((_, k) => !dropped.includes(k));
    const paras = [];
    while (j < ls.length) {
      const p = newParagraph({ trailing: [] });
      let textLines = [];
      if (isMarkerLine(ls[j])) {
        // `## Subsection` and `<!-- endgroup -->` are paragraphs of their own. A heading may be followed by
        // `<!-- subsection: text | id= needs= -->`, the claim it was expanded from.
        textLines = [ls[j]]; j += 1;
        const sub = isGroupHeading(textLines[0]) && j < ls.length ? comment(ls[j], 'subsection') : null;
        if (sub !== null) {
          p.orig = claimMeta(sub);
          Object.assign(p, JSON.parse(JSON.stringify(p.orig)));
          p.origClaimLine = ls[j]; j += 1;
        }
      } else {
        const c = comment(ls[j], 'claim');
        if (c !== null) {
          p.orig = claimMeta(c);
          Object.assign(p, JSON.parse(JSON.stringify(p.orig)));
          p.origClaimLine = ls[j]; j += 1;
        }
        let inFence = '';
        while (j < ls.length && trimmed(ls[j]) !== '' && comment(ls[j], 'claim') === null && (inFence || !isMarkerLine(ls[j]))) {
          inFence = fenceAfter(inFence, ls[j]);
          textLines.push(ls[j]); j += 1;
        }
      }
      while (j < ls.length && trimmed(ls[j]) === '') { p.trailing.push(ls[j]); j += 1; }
      p.text = textLines.join('\n');
      paras.push(p);
    }
    return {
      id: uid(), title, synopsis: syn, island, origTitle: title, origSynopsis: syn, origIsland: island,
      headerLines: header, paragraphs: paras, sid, origSid: sid,
    };
  }

  // ---- serialize ----

  function setKey(fl, key, value) {
    for (let k = 1; k < fl.length - 1; k++) {
      if (!fl[k].startsWith(' ') && (keyValue(fl[k]) || [])[0] === key) { fl[k] = yamlLine(key, value); return; }
    }
    fl.splice(fl.length - 1, 0, yamlLine(key, value));
  }

  function linesOf(p) {
    let r = [];
    if (kind(p) === 'group') {
      // the heading, then the subsection comment when it came from a claim
      r.push(p.text);
      if (p.origClaimLine !== null && eq(metaOf(p), p.orig)) r.push(p.origClaimLine);
      else if (p.origClaimLine !== null || p.claim || p.cid) r.push(claimLine(metaOf(p), 'subsection'));
      return r.concat(p.trailing);
    }
    if (p.origClaimLine !== null && eq(metaOf(p), p.orig)) r.push(p.origClaimLine);
    else if (p.origClaimLine !== null || p.claim || p.cid) r.push(claimLine(metaOf(p)));
    // Blank lines would split the paragraph on reload, so they are dropped.
    if (p.text) r = r.concat(p.text.split('\n').filter(l => trimmed(l) !== ''));
    return r.concat(p.trailing);
  }

  /** Replace (or insert after the heading, or drop) the `<!-- key: ... -->` header line. */
  function setComment(h, key, line) {
    const k = h.findIndex((l, i) => i >= 1 && comment(l, key) !== null);
    if (k >= 0) { if (line !== null) h[k] = line; else h.splice(k, 1); }
    else if (line !== null) h.splice(1, 0, line);
  }

  function serialize(d) {
    let out = [];
    if (d.frontLines) {
      const fl = d.frontLines.slice();
      // Old files kept the notes in the front matter. They now go at the end.
      if (d.unplacedRange) fl.splice(d.unplacedRange[0], d.unplacedRange[1] - d.unplacedRange[0]);
      if (d.title !== d.origTitle) setKey(fl, 'title', oneLine(d.title));
      if (d.thesis !== d.origThesis) setKey(fl, 'thesis', oneLine(d.thesis));
      out = out.concat(fl);
    } else if (d.title || d.thesis) {
      out.push('---', yamlLine('title', oneLine(d.title)), yamlLine('thesis', oneLine(d.thesis)), '---');
    }
    out.push(d.formatLine || formatLine);   // a line that is there is kept: another plugin version must not make every open a change
    out = out.concat(d.preamble);
    for (const s of d.sections) {
      const h = s.headerLines.slice();
      if (s.title !== s.origTitle) h[0] = '# ' + oneLine(s.title);
      if (s.synopsis !== s.origSynopsis) setComment(h, 'synopsis', s.synopsis ? `<!-- synopsis: ${oneLine(s.synopsis)} -->` : null);
      if (!eq(s.island, s.origIsland) || s.sid !== s.origSid) setComment(h, 'island', islandLine(s.sid, s.island));
      out = out.concat(h);
      let prevEndsBlank = true, prevMarker = false;
      for (const p of s.paragraphs) {
        const ls = linesOf(p);
        if (!ls.length) continue;
        // A claim-less paragraph glued to the previous block would merge on reparse.
        // Group markers always parse as their own paragraph, so they never merge.
        if (!prevEndsBlank && !prevMarker && !isMarker(p) && (p.origClaimLine === null && !p.claim && !p.cid)) out.push('');
        out = out.concat(ls);
        prevEndsBlank = trimmed(ls[ls.length - 1]) === '';
        prevMarker = isMarker(p);
      }
    }
    if (d.notesLines && !d.unplacedRange && eq(d.unplaced, d.origUnplaced)) {
      out = out.concat(d.notesLines);
    } else if (d.unplaced.length) {
      if (out.length && trimmed(out[out.length - 1]) !== '') out.push('');
      // Lines in the notes block that are not notes are kept after them (--check reports them).
      const other = (d.notesLines || []).slice(1).filter(l => trimmed(l) !== '' && noteItem(l) === null);
      out = out.concat([notesMarker], d.unplaced.map(noteLine), other, ['']);
    }
    return (d.bom ? '\uFEFF' : '') + out.join(d.eol || '\n');
  }

  // ---- repair and check ----

  const dupKeys = pairs => new Set(pairs.map(p => p[0])).size < pairs.length;

  /** Rewrite a claim comment whose metadata repeats, when the repeats agree. Returns one line per fix. */
  function repair(d) {
    const fixed = [];
    for (const s of d.sections) {
      for (const p of s.paragraphs) {
        const c = p.origClaimLine !== null ? claimComment(p.origClaimLine) : null;
        if (c === null) continue;
        const { text, groups } = claimParts(c);
        const pairs = groups.flat();
        if (!(groups.length > 1 || dupKeys(pairs))) continue;
        const kv = {}; let agree = true;
        for (const [k, v] of pairs) {
          if (k in kv && kv[k] !== v) agree = false;
          kv[k] = v;
        }
        if (!agree) continue;
        const m = meta(text, kv);
        Object.assign(p, JSON.parse(JSON.stringify(m)));
        p.orig = m;
        p.origClaimLine = claimLine(m, kind(p) === 'group' ? 'subsection' : 'claim');
        fixed.push(`claim ${m.cid}: merged repeated metadata into ${p.origClaimLine}`);
      }
      // the same heading twice in a row with nothing between (a merge of two copies of the file can make it): one of them, the one
      // without a claim of its own (or with the same one)
      for (let k = 0; k + 1 < s.paragraphs.length; k++) {
        const p = s.paragraphs[k], q = s.paragraphs[k + 1];
        if (kind(p) !== 'group' || kind(q) !== 'group' || level(p) !== level(q) || groupName(p) !== groupName(q)) continue;
        const pc = p.cid || trimmed(p.claim), qc = q.cid || trimmed(q.claim);
        if (pc && qc && (p.cid !== q.cid || p.claim !== q.claim)) continue;
        s.paragraphs.splice(pc ? k + 1 : k, 1);
        fixed.push(`heading "${groupName(p)}": a copy right after it was removed`);
        k--;
      }
    }
    return fixed;
  }

  /** Problems worth fixing by hand. */
  function check(text) {
    const r = [];
    text.split('\n').forEach((l, k) => {
      const c = claimComment(l);
      if (c === null) return;
      const g = claimParts(c).groups;
      if (g.length > 1 || dupKeys(g.flat())) r.push(`line ${k + 1}: malformed claim comment (metadata repeated): ${trimmed(l)}`);
    });
    const d = parse(text);
    repair(d);
    const quote = s => { const a = [...s]; return '"' + (a.length > 50 ? a.slice(0, 50).join('') + '…' : s) + '"'; };
    const seen = {};
    const id = (i, what, prefix) => {
      if (!i) return;
      if (i in seen) r.push(`duplicate id ${i}: ${seen[i]} and ${what}`); else seen[i] = what;
      if ('scu'.includes(i[0]) && i[0] !== prefix) r.push(`${what}: id ${i} has the prefix of another kind (${prefix}* expected)`);
    };
    const cids = new Set(d.sections.flatMap(s => s.paragraphs.map(p => p.cid)).filter(Boolean));
    const targets = new Set([...cids, ...d.sections.map(s => s.sid).filter(Boolean)]);
    for (const s of d.sections) {
      id(s.sid, `section ${quote(s.title)}`, 's');
      for (const p of s.paragraphs) {
        if (p.origClaimLine === null) continue;
        const what = `claim ${p.cid ? p.cid + ' ' : ''}${quote(p.claim)} in ${quote(s.title)}`;
        id(p.cid, what, 'c');
        if (trimmed(p.claim) === '' && kind(p) !== 'group') r.push(`${what}: empty claim text`);
        if (trimmed(p.claim) === 'New claim') r.push(`${what}: placeholder text`);
        for (const n of p.needs) if (!cids.has(n)) r.push(`${what}: needs unknown id ${n}`);
      }
    }
    // a subsection should sit one level below the one it is in
    for (const sec of d.sections) {
      const st = [];
      for (const p of sec.paragraphs) {
        const kd = kind(p), l = kd === 'group' || kd === 'groupEnd' ? level(p) : null;
        if (kd === 'group') {
          while (st.length && st[st.length - 1] >= l) st.pop();
          const parent = st.length ? st[st.length - 1] : 1;
          if (l > parent + 1) r.push(`${quote(sec.title)}: ${quote(groupName(p))} is level ${l} but follows level ${parent} (skips a level)`);
          st.push(l);
        } else if (kd === 'groupEnd') {
          if (!st.some(x => x >= l)) r.push(`${quote(sec.title)}: an end marker of level ${l} closes nothing`);
          while (st.length && st[st.length - 1] >= l) st.pop();
        }
      }
    }
    for (const n of d.unplaced) {
      const what = `note ${n.cid ? n.cid + ' ' : ''}${quote(n.text)}`;
      id(n.cid, what, 'u');
      for (const t of tosOf(n)) if (!targets.has(t)) r.push(`${what}: to= unknown section or claim id ${t}`);
    }
    for (const l of (d.notesLines || []).slice(1)) {
      if (trimmed(l) !== '' && noteItem(l) === null) r.push('notes block: not a `- note` line: ' + trimmed(l));
    }
    return r;
  }

  /** Give every section, claim, block and note an id: s/c/u plus the smallest unused integer. */
  /** A new id: the prefix (`s`, `c`, `u`) and 6 random characters (a-z, 0-9), not in `used` (which it is added to). Ids made up
   *  at the same time on two devices ("c13" on both, with a counter) cannot clash that way; ids already in a file stay as they are. */
  let random = Math.random;
  const setRandom = f => { random = f || Math.random; };
  function randomId(prefix, used) {
    for (;;) {
      let id = prefix;
      for (let i = 0; i < 6; i++) id += 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(random() * 36)];
      if (!used.has(id)) { used.add(id); return id; }
    }
  }

  function assignIDs(d) {
    const used = new Set([...d.sections.map(s => s.sid), ...d.sections.flatMap(s => s.paragraphs.map(p => p.cid)), ...d.unplaced.map(u => u.cid)]);
    const next = prefix => randomId(prefix, used);
    for (const s of d.sections) if (!s.sid) s.sid = next('s');
    for (const s of d.sections) for (const p of s.paragraphs) {
      if (!p.cid && (p.origClaimLine !== null || p.claim || isBlock(p))) p.cid = next('c');
    }
    for (const u of d.unplaced) if (!u.cid) u.cid = next('u');
  }

  // ---- merging two versions of one document ----
  // Used when the file changes on disk while it is open (a sync tool, another person's edit):
  // base = the last text shared with the other side, ours = what is open, theirs = the file now.

  /** Matching line pairs [i, j] of a longest common subsequence (Myers), or null when the
   *  texts differ too much to be worth comparing. */
  function lcsPairs(a, b, maxD = 1500) {
    let s = 0;
    while (s < a.length && s < b.length && a[s] === b[s]) s++;
    let ea = a.length, eb = b.length;
    while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
    const pairs = [];
    for (let i = 0; i < s; i++) pairs.push([i, i]);
    const A = a.slice(s, ea), B = b.slice(s, eb), n = A.length, m = B.length;
    if (n && m) {
      const max = Math.min(n + m, maxD), off = max + 1, trace = [];
      let v = new Int32Array(2 * max + 3), done = false;
      for (let d = 0; d <= max && !done; d++) {
        trace.push(v.slice());
        for (let k = -d; k <= d; k += 2) {
          let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
          let y = x - k;
          while (x < n && y < m && A[x] === B[y]) { x++; y++; }
          v[off + k] = x;
          if (x >= n && y >= m) { done = true; break; }
        }
      }
      if (!done) return null;
      const mid = [];
      let x = n, y = m;
      for (let d = trace.length - 1; d >= 0; d--) {
        const pv = trace[d], k = x - y;
        const pk = (k === -d || (k !== d && pv[off + k - 1] < pv[off + k + 1])) ? k + 1 : k - 1;
        const px = pv[off + pk], py = px - pk;
        while (x > px && y > py) { mid.push([s + x - 1, s + y - 1]); x--; y--; }
        if (d > 0) { x = px; y = py; }
      }
      mid.reverse();
      for (const p of mid) pairs.push(p);
    }
    for (let i = 0; i < a.length - ea; i++) pairs.push([ea + i, eb + i]);
    return pairs;
  }

  const sameLines = (x, y) => x.length === y.length && x.every((l, i) => l === y[i]);

  /** The same lines changed on both sides: a three-way merge by words and spaces. The lines, or null when the changes touch
   *  the same words (or sit at the same place, where the order of two insertions would be a guess). */
  function mergeWords(oR, aR, bR) {
    const tok = ls => ls.join('\n').split(/(\s+)/).filter(x => x !== '');
    const segs = merge3Lines(tok(oR), tok(aR), tok(bR), false);
    if (segs.some(x => x.type === 'conflict')) return null;
    return segs.flatMap(x => x.lines).join('').split('\n');
  }

  /** Three-way merge by lines. Segments: { type: 'same', lines } and { type: 'conflict', ours, theirs }.
   *  A change on one side only, the same change on both sides, two insertions at one place
   *  (kept both, ours first) and changes of different words of one line of text (a paragraph, not a comment line) merge on their own. */
  function merge3Lines(o, a, b, fine = true) {
    const pa = lcsPairs(o, a), pb = lcsPairs(o, b);
    if (!pa || !pb) return [{ type: 'conflict', base: o, ours: a, theirs: b }];
    const ma = new Int32Array(o.length).fill(-1), mb = new Int32Array(o.length).fill(-1);
    for (const [i, j] of pa) ma[i] = j;
    for (const [i, j] of pb) mb[i] = j;
    const segs = [];
    const same = ls => {
      if (!ls.length) return;
      if (!segs.length || segs[segs.length - 1].type !== 'same') segs.push({ type: 'same', lines: [] });
      segs[segs.length - 1].lines.push(...ls);
    };
    let io = 0, ia = 0, ib = 0;
    for (let i = 0; i <= o.length; i++) {
      if (i < o.length && !(ma[i] >= 0 && mb[i] >= 0)) continue;
      const ja = i === o.length ? a.length : ma[i], jb = i === o.length ? b.length : mb[i];
      const oR = o.slice(io, i), aR = a.slice(ia, ja), bR = b.slice(ib, jb);
      if (sameLines(aR, oR)) same(bR);
      else if (sameLines(bR, oR) || sameLines(aR, bR)) same(aR);
      else if (!oR.length && fine) { same(aR); same(bR); }
      else {
        // Both sides changed the same lines: if they changed different words of them, take both.
        const m = fine && oR.length === 1 && aR.length === 1 && bR.length === 1 && !/^\s*<!--/.test(oR[0]) ? mergeWords(oR, aR, bR) : null;
        if (m) same(m); else segs.push({ type: 'conflict', base: oR, ours: aR, theirs: bR });
      }
      if (i < o.length) same([o[i]]);
      io = i + 1; ia = ja + 1; ib = jb + 1;
    }
    return segs;
  }

  /** Ids (`c3`, `s2`, `u1`) in the metadata of a text: `id=`, `needs=` and `to=` values. */
  const ID_RE = /\b(id|needs|to)=([A-Za-z0-9,]+)/g;
  function idsIn(text) {
    const r = new Set();
    for (const l of text.split(/\r?\n/)) if (!isFormatLine(l) && (/^\s*<!--/.test(l) || /<!--[^]*-->\s*$/.test(l))) {
      for (const m of l.matchAll(ID_RE)) if (m[1] === 'id') r.add(m[2]);
    }
    return r;
  }
  function renameIds(text, map) {
    if (!map.size) return text;
    return text.split('\n').map(l => {
      const i = l.lastIndexOf('<!--');
      if (i < 0 || !/-->\s*$/.test(l)) return l;
      // In a claim comment only the part after the last " | " is metadata, never the claim text.
      const claim = /^\s*<!-- (?:claim|subsection):/.test(l), bar = claim ? l.lastIndexOf(' | ') : -1;
      const from = claim ? (bar >= 0 ? bar : l.length) : i;
      return l.slice(0, from) + l.slice(from).replace(ID_RE, (all, k, v) => `${k}=${v.split(',').map(x => map.get(x) ?? x).join(',')}`);
    }).join('\n');
  }

  /** Merge two versions of a document that grew from `base`. Ids that both sides made up for
   *  different things (each picks the smallest unused number) are renamed on theirs first.
   *  `saved` is the text we last wrote: an id in it has been out there, so a `theirs` that has it
   *  most likely grew from it, and only ids we made up since can clash with theirs.
   *  Returns { text, conflicts, segments, eol }: `text` when nothing is left to decide, else `segments`
   *  for the resolver (conflicts carry the section and claim they sit in). */
  function mergeDocs(base, ours, theirs, saved = base) {
    const eol = ours.includes('\r\n') ? '\r\n' : '\n';
    const baseIds = idsIn(base), oursIds = idsIn(ours), theirsIds = idsIn(theirs), savedIds = idsIn(saved);
    const clash = [...theirsIds].filter(id => !baseIds.has(id) && !savedIds.has(id) && oursIds.has(id));
    if (clash.length) {
      const used = new Set([...baseIds, ...oursIds, ...theirsIds]), map = new Map();
      for (const id of clash) map.set(id, randomId(id[0], used));
      theirs = renameIds(theirs, map);
    }
    const lines = t => t.split(/\r?\n/);
    const segs = merge3Lines(lines(base), lines(ours), lines(theirs));
    let heading = '', claim = '';
    for (const sg of segs) {
      if (sg.type === 'same') {
        for (const l of sg.lines) {
          if (/^# /.test(l)) { heading = l.slice(2).trim(); claim = ''; }
          const c = trimmed(l).match(/^<!-- claim:(.*?)(?: \| [^|]*)?-->$/);
          if (c) claim = c[1].trim();
        }
      } else { sg.heading = heading; sg.claim = claim; }
    }
    const conflicts = segs.filter(x => x.type === 'conflict').length;
    return { conflicts, segments: segs, eol, text: conflicts ? null : joinSegments(segs, eol) };
  }

  /** The merged text once every conflict has a choice ('ours', 'theirs' or 'both'). */
  function joinSegments(segs, eol = '\n') {
    const out = [];
    for (const sg of segs) {
      if (sg.type === 'same') out.push(...sg.lines);
      else out.push(...(sg.choice === 'ours' ? sg.ours : sg.choice === 'theirs' ? sg.theirs : [...sg.ours, ...sg.theirs]));
    }
    return out.join(eol);
  }

  /** Clean up an id that two things have, which is what a line merge leaves when both sides added the same claim
   *  and the diffs lined the two copies up differently, or when two sides made up one id after one of them was
   *  saved. A later copy that is the same claim (same text, links, position) is removed; one that is a different
   *  claim gets a new id (links keep pointing at the first). Returns what was done, one line each. */
  function fixDuplicateIds(d) {
    const used = new Set([...d.sections.map(s => s.sid), ...d.sections.flatMap(s => s.paragraphs.map(p => p.cid)), ...d.unplaced.map(u => u.cid)]);
    const seen = new Map(), done = [];
    const fresh = prefix => randomId(prefix, used);
    const same = (p, q) => p.claim === q.claim && p.text === q.text && eq(p.needs, q.needs) && eq(p.pos, q.pos) && p.w === q.w && p.src === q.src && p.tab === q.tab;
    for (const s of d.sections) {
      if (s.sid) { if (seen.has(s.sid)) { done.push(`${s.sid} -> ${s.sid = fresh('s')}`); } seen.set(s.sid, s); }
      for (let k = 0; k < s.paragraphs.length; k++) {
        const p = s.paragraphs[k];
        if (!p.cid) continue;
        const first = seen.get(p.cid);
        if (!first) { seen.set(p.cid, p); continue; }
        if (first.id !== undefined && first.text !== undefined && same(first, p)) { s.paragraphs.splice(k--, 1); done.push(`${p.cid} (a second copy removed)`); }
        else { done.push(`${p.cid} -> ${p.cid = fresh('c')}`); seen.set(p.cid, p); }
      }
    }
    for (const u of d.unplaced) {
      if (!u.cid) continue;
      const first = seen.get(u.cid);
      if (!first) { seen.set(u.cid, u); continue; }
      done.push(`${u.cid} -> ${u.cid = fresh('u')}`); seen.set(u.cid, u);
    }
    return done;
  }

  /** Drop `needs` and note links that point at ids that no longer exist (one side deleted what the other linked). */
  function dropDangling(d) {
    const ids = new Set([...d.sections.map(s => s.sid), ...d.sections.flatMap(s => s.paragraphs.map(p => p.cid))]);
    let n = 0;
    for (const s of d.sections) for (const p of s.paragraphs) {
      const keep = p.needs.filter(x => ids.has(x));
      if (keep.length !== p.needs.length) { n += p.needs.length - keep.length; p.needs = keep; }
    }
    for (const u of d.unplaced) { const keep = tosOf(u).filter(x => ids.has(x)); if (keep.length !== tosOf(u).length) { n += tosOf(u).length - keep.length; u.to = keep.join(','); } }
    return n;
  }

  return {
    uid, trimmed, oneLine, eq, newParagraph, newSection, newIdea, newDoc,
    absorbCites, absorbCitesAll, linkCiteClaims, citesInText, hasLocator, tosOf, noteTargets, MARK_RE, markerOf, isV2, blocksById, markersIn, splitMarkers, claimsOf, placeBlocks, lostCites, setCiteKeys, citeKeys, stripCites, isPureCite, isCiteClaim, routedCites, removeMarkers, absorbBlocks, headingsOf, setNoteKey, noteKey, migrate, formatLine,
    kind, isBlock, isMarker, isCard, isText, textSlot, textIndexes, getText, setText, normalizeText, chunks, groupName, setGroupName, figure, tableRows, equation,
    groupOf, groupAt, endOfGroup, normalizeGroups, numbering, plan, inactiveIds, endGroup, endMarker, level, withLevel, openAt, pathOf, subtreeEnd, shiftLevels, depthBelow, MAX_LEVEL,
    parse, serialize, repair, check, assignIDs, isDocument, isFormatLine,
    lcsPairs, merge3Lines, mergeDocs, randomId, setRandom, joinSegments, renameIds, idsIn, dropDangling, fixDuplicateIds, fenceAfter,
  };
});
