#!/usr/bin/env node
// Several devices edit one Markdown document at the same time, synced the way Self-hosted LiveSync 1.0.42 does it, each with the
// plugin's own handling of a file that changed under it (ui.js: mergeFromDisk).
//   LiveSync: every write is a revision that knows the ones it grew from and reaches the other devices after a delay. A revision
//   that grew from the one on a device is written to its disk. Two that grew apart are merged by LiveSync's own code for .md files
//   (mergeSensibly, ported below line for line, from the newest revision both have); where that gives up LiveSync asks, and the
//   person keeps their own version ("Use Base").
//   The plugin: take the file when nothing was typed since it was read, else merge (merge.js), else ask.
// Every typed change carries a token of its own; every paragraph of the start document too. After the edits stop and the sync
// settles, a token that nobody deleted must be in the text exactly once. A missing or doubled token that no question was asked
// about is a silent error.
// Run: node test/sync-sim.js [runs] [seed] [file]    SCEN=<regex> picks scenarios, BUILDS=0.5.1,0.5.3 the builds compared.
// Takes minutes; not part of npm test.
'use strict';
const fs = require('fs');
const C = require('../src/core.js');
const Merge = require('../src/merge.js');
const DMP = require('../src/vendor/diff-match-patch.js');
const RUNS = +process.argv[2] || 5, SEED = +process.argv[3] || 11;
const FILE = process.argv[4] || require('path').join(__dirname, 'fixtures', 'example.apg');

let rs = SEED;
const rnd = () => (rs = (rs * 16807) % 2147483647) / 2147483647, int = n => Math.floor(rnd() * n), pick = a => a[int(a.length)];
const words = 'the network field loss distance surface material boundary gradient corner union intersection sample grid level set training'.split(' ');
const phrase = n => Array.from({ length: n }, () => pick(words)).join(' ');

// ---- LiveSync 1.0.42, ConflictManager.mergeSensibly (the merge of two revisions of a .md file), ported from its main.js ----
const DEL = -1, INS = 1, EQ = 0;
function splitDiffPiece(src) {
  const ret = [];
  do {
    const d = src.shift();
    if (d === undefined) return ret;
    const pieces = d[1].split(/([^\n]*\n)/).filter(f => f !== '');
    if (d[0] !== DEL) ret.push(...pieces.map(e => [d[0], e]));
    if (d[0] === DEL) {
      const nd = src.shift();
      if (nd !== undefined) {
        const piecesPair = nd[1].split(/([^\n]*\n)/).filter(f => f !== '');
        if (nd[0] === INS) {
          for (const pt of pieces) { ret.push([d[0], pt]); const pairP = piecesPair.shift(); if (pairP !== undefined) ret.push([INS, pairP]); }
          ret.push(...piecesPair.map(e => [nd[0], e]));
        } else { ret.push(...pieces.map(e => [d[0], e])); ret.push(...piecesPair.map(e => [nd[0], e])); }
      } else ret.push(...pieces.map(e => [0, e]));
    }
  } while (src.length > 0);
  return ret;
}
/** Returns the merged text, or false where LiveSync gives up (and shows its dialog). mtime: which side's insertion goes first. */
function mergeSensibly(base, left, right, leftMtime, rightMtime) {
  const dmp = new DMP();
  const mapLeft = dmp.diff_linesToChars_(base, left), diffLeftSrc = dmp.diff_main(mapLeft.chars1, mapLeft.chars2, false);
  dmp.diff_charsToLines_(diffLeftSrc, mapLeft.lineArray);
  const mapRight = dmp.diff_linesToChars_(base, right), diffRightSrc = dmp.diff_main(mapRight.chars1, mapRight.chars2, false);
  dmp.diff_charsToLines_(diffRightSrc, mapRight.lineArray);
  const diffLeft = splitDiffPiece(diffLeftSrc), diffRight = splitDiffPiece(diffRightSrc);
  let rightIdx = 0, leftIdx = 0, autoMerge = true;
  const merged = [];
  LOOP: do {
    if (leftIdx >= diffLeft.length && rightIdx >= diffRight.length) break;
    const leftItem = diffLeft[leftIdx] ?? [0, ''], rightItem = diffRight[rightIdx] ?? [0, ''];
    leftIdx++; rightIdx++;
    if (leftItem[0] !== EQ || rightItem[0] !== EQ || leftItem[1] !== rightItem[1]) {
      if (leftItem[0] === DEL && rightItem[0] === DEL && leftItem[1] === rightItem[1]) {
        const nl = diffLeft[leftIdx] ?? [0, ''], nr = diffRight[rightIdx] ?? [0, ''];
        const nli = nl[0] === INS, nri = nr[0] === INS;
        if (nli !== nri) { autoMerge = false; break; }
        if (nli && nri && nl[1] !== nr[1]) { autoMerge = false; break; }
        merged.push(leftItem); continue;
      }
      if (leftItem[0] !== INS || rightItem[0] !== INS) {
        if (leftItem[0] !== INS) {
          if (rightItem[0] !== INS) {
            if (rightItem[1] !== leftItem[1]) { autoMerge = false; break LOOP; }
            if (leftItem[0] === DEL) { if (rightItem[0] === EQ) { merged.push(leftItem); continue; } autoMerge = false; break LOOP; }
            if (rightItem[0] === DEL) { if (leftItem[0] === EQ) { merged.push(rightItem); continue; } autoMerge = false; break LOOP; }
            break LOOP;   // "Weird condition" (autoMerge stays true there)
          }
          leftIdx--; merged.push(rightItem);
        } else { rightIdx--; merged.push(leftItem); }
      } else {
        if (leftItem[1] === rightItem[1]) { merged.push(leftItem); continue; }
        if (leftMtime <= rightMtime) { merged.push(leftItem); merged.push(rightItem); continue; }
        merged.push(rightItem); merged.push(leftItem);
      }
    } else merged.push(leftItem);
  } while (leftIdx < diffLeft.length || rightIdx < diffRight.length);
  return autoMerge ? merged.filter(e => e[0] !== DEL).map(e => e[1]).join('') : false;
}

// ---- the plugin's reading of a file (ui.js: adopt) ----
// Two builds that read a file differently: the old one writes island lines with a trailing space, the new one takes it away. It
// stands for what happened on 3.12. (markers moved out of the text by one build and not by the other, a heading kept twice by one).
const oldForm = t => t.replace(/^(<!-- island:[^\n]*-->)$/gm, '$1 ');
const newForm = t => t.replace(/^(<!-- island:[^\n]*-->) $/gm, '$1');
function readDoc(text) {
  const d = C.parse(text);
  C.repair(d); C.dropDangling(d); C.normalizeText(d);
  if (!C.migrate(d)) C.placeBlocks(d);
  C.assignIDs(d);
  return d;
}
const write = (d, old) => { C.assignIDs(d); const t = C.serialize(d); return old ? oldForm(t) : newForm(t); };

/** The merge of 0.5.0 and 0.5.1: no check of what the merge gives. */
function reconcile051(saved, ours, disk) {
  const r = C.mergeDocs(saved, ours, disk, saved);
  if (!r.conflicts) return { how: 'lines', text: r.text };
  const m = Merge.three(saved, ours, disk);
  if (!m.lost) return { how: 'patch', text: m.text };
  return { how: 'asked', segments: r.segments, eol: r.eol };
}
/** The merge of 0.5.2: the line merge and the patch both checked (Merge.sane), else asked (the whole text when neither is sane). */
function reconcile052(saved, ours, disk) {
  const r = C.mergeDocs(saved, ours, disk, saved);
  if (!r.conflicts && Merge.sane(saved, ours, disk, r.text)) return { how: 'lines', text: r.text };
  const m = Merge.three(saved, ours, disk);
  if (!m.lost && Merge.sane(saved, ours, disk, m.text)) return { how: 'patch', text: m.text };
  if (r.conflicts) return { how: 'asked', segments: r.segments, eol: r.eol };
  const ls = t => t.split('\n');
  return { how: 'asked', eol: '\n', segments: [{ type: 'conflict', base: ls(saved), ours: ls(ours), theirs: ls(disk) }] };
}
// the plugin as each build handles a file that changed: its merge, whether the reading alone is an edit (before 0.5.1 it was), and
// whether a file that never saw our last writes is told (Merge.staleBase; not in the plugin, see merge.js)
const BUILDS = {
  '0.5.0': { reconcile: reconcile051, readAs: false, guard: false },
  '0.5.1': { reconcile: reconcile051, readAs: true, guard: false },
  '0.5.2': { reconcile: reconcile052, readAs: true, guard: false },
  '0.5.3': { reconcile: Merge.reconcile, readAs: true, guard: false },
  '0.5.3+guard': { reconcile: Merge.reconcile, readAs: true, guard: true },
};

/** Tokens a merge put in more often than either side had them. */
function doubledBy(a, b, out) { const x = tokensIn(a), y = tokensIn(b), z = tokensIn(out); let n = 0; for (const [k, c] of z) if (c > Math.max(x.get(k) || 0, y.get(k) || 0)) n++; return n; }
function tokensIn(t) { const m = new Map(); for (const x of t.matchAll(/\bZ[a-z]\d+\b/g)) m.set(x[0], (m.get(x[0]) || 0) + 1); return m; }

function run(start, build, opts) {
  let tok = 0;
  const made = new Set(), newTok = k => { const t = 'Z' + k + (++tok); made.add(t); return t; };
  // a token in every paragraph of the start document, so that a lost paragraph is seen
  const d0 = readDoc(start);
  for (const s of d0.sections) for (const gid of C.headingsOf(s)) {
    const t = C.getText(s, gid);
    if (!t) continue;
    C.setText(s, gid, C.chunks(t).map(c => (c.startsWith('{{') || c.startsWith('```') || c.startsWith('|') ? c : newTok('o') + ' ' + c)).join('\n\n'));
  }
  const first = write(d0, false);
  const deleted = new Set(), askedAbout = new Set();
  const stats = { merges: 0, patches: 0, asked: 0, adopts: 0, staleKept: 0, syncConflicts: 0, syncMerged: 0, syncDialogs: 0, dupBySync: 0, dupByPlugin: 0 };
  // revisions as LiveSync keeps them: each knows the ones it grew from
  const anc = new Map([[0, new Set()]]), revText = new Map([[0, first]]), revTime = new Map([[0, 0]]);
  let revN = 0;
  const newRev = (...from) => { const id = ++revN, a = new Set(); for (const f of from) { a.add(f); for (const x of anc.get(f)) a.add(x); } anc.set(id, a); return id; };
  const syncLost = new Set();   // what a LiveSync dialog dropped (the person chose their own version)
  const devices = Array.from({ length: opts.devices }, (_, i) => {
    const b = BUILDS[(opts.builds && opts.builds[i]) || build], old = !!(opts.builds && opts.builds[i] && opts.builds[i] !== build && opts.builds[i] < '0.5.1');
    const dv = { i, b, old, rev: 0, disk: first, knownDisk: first, doc: readDoc(first), readAs: null, dirty: false, saveAt: Infinity, nextEdit: int(3000), writes: [] };
    dv.readAs = write(dv.doc, old);
    // the view writes what it read on open (ui.js: load)
    if (dv.readAs !== first) { dv.dirty = true; dv.saveAt = 500 + int(1000); }
    return dv;
  });
  const inflight = [];   // { at, to, text, rev }
  const cur = dv => write(dv.doc, dv.old);
  const offline = (dv, t) => opts.offline && opts.offline.device === dv.i && t >= opts.offline.from && t < opts.offline.to;
  const send = (from, text, rev) => {
    for (const o of devices) if (o !== from) {
      let at = now + opts.latency[0] + int(opts.latency[1] - opts.latency[0]);
      if (offline(from, now) || offline(o, at)) at = Math.max(at, opts.offline.to + int(2000));
      inflight.push({ at, to: o.i, text, rev });
    }
  };

  function onDisk(dv, disk) {
    const saved = dv.knownDisk;
    dv.knownDisk = disk;
    const ours = cur(dv);
    if (disk === ours) return;
    let stale = dv.b.guard ? Merge.staleBase(dv.writes, ours, disk) : null, pre = null;
    if (stale) { pre = dv.b.reconcile(stale.base, ours, disk); if (pre.how === 'asked') { stale = null; pre = null; } }
    if (!stale && (ours === saved || (dv.b.readAs && ours === dv.readAs))) {
      stats.adopts++; dv.doc = readDoc(disk); dv.readAs = cur(dv);
      // a build that reads the file in another form writes that form (before 0.5.1 also when nothing was typed)
      if (!dv.b.readAs && dv.readAs !== disk) { dv.dirty = true; dv.saveAt = now + opts.autosave; } else { dv.dirty = false; dv.saveAt = Infinity; }
      return;
    }
    if (stale) stats.staleKept += stale.missing;
    const r = pre || dv.b.reconcile(saved, ours, disk);
    if (r.how === 'asked') {
      stats.asked++;
      // the person keeps what they typed: what the other side had there is lost, but visibly (a question was asked)
      for (const sg of r.segments) if (sg.type === 'conflict') { sg.choice = 'ours'; for (const k of tokensIn((sg.theirs || []).join('\n')).keys()) askedAbout.add(k); for (const k of tokensIn((sg.ours || []).join('\n')).keys()) askedAbout.add(k); }
      dv.doc = readDoc(C.joinSegments(r.segments, r.eol));
    } else {
      if (r.how === 'patch') stats.patches++; else stats.merges++;
      stats.dupByPlugin += doubledBy(ours, disk, r.text);
      dv.doc = readDoc(r.text);
    }
    dv.readAs = null; dv.dirty = true; dv.saveAt = now + opts.autosave;
  }

  function edit(dv) {
    const d = dv.doc, slots = [];
    for (const s of d.sections) for (const gid of C.headingsOf(s)) if (!gid || s.paragraphs.some(p => p.id === gid)) slots.push([s, gid]);
    const [s, gid] = pick(slots);
    const ch = C.chunks(C.getText(s, gid));
    const prose = ch.map((c, k) => k).filter(k => !/^(\{\{|```|\||\$\$|!\[)/.test(ch[k]));
    const r = rnd();
    if (!prose.length || r < 0.15) ch.splice(int(ch.length + 1), 0, newTok('n') + ' ' + phrase(8 + int(20)) + '.');   // a new paragraph
    else if (r < 0.22 && prose.length > 2) {   // a paragraph deleted
      const k = pick(prose);
      for (const t of tokensIn(ch[k]).keys()) deleted.add(t);
      ch.splice(k, 1);
    } else {   // typing in a paragraph: a few words at a place, or a word replaced
      const k = pick(prose), w = ch[k].split(' ');
      const at = 1 + int(Math.max(1, w.length - 1));
      if (rnd() < 0.7) w.splice(at, 0, newTok('t'), phrase(1 + int(4)));
      else if (!/^Z/.test(w[at] || 'Z')) w.splice(at, 1, newTok('r'));
      else w.splice(at, 0, newTok('t'));
      ch[k] = w.join(' ');
    }
    C.setText(s, gid, ch.join('\n\n'));
    C.placeBlocks(d, new Set([s.id + '|' + (gid || '')]));
    C.placeBlocks(d);
    dv.readAs = null; dv.dirty = true; dv.saveAt = now + opts.autosave;
  }

  let now = 0;
  const step = 100, wall = Date.now();
  for (; now < opts.duration + 90000 && Date.now() - wall < 90000; now += step) {
    const editing = now < opts.duration;
    // deliveries
    for (let k = inflight.length - 1; k >= 0; k--) {
      const m = inflight[k];
      if (m.at > now) continue;
      inflight.splice(k, 1);
      const dv = devices[m.to];
      if (m.rev === dv.rev || anc.get(dv.rev).has(m.rev)) continue;                 // older than what is here
      if (anc.get(m.rev).has(dv.rev)) { dv.rev = m.rev; dv.disk = m.text; onDisk(dv, m.text); continue; }   // grew from it: written
      // two revisions that grew apart: the same text is no conflict; else mergeSensibly from the newest revision both have
      if (m.text === dv.disk) { dv.rev = newRev(dv.rev, m.rev); revText.set(dv.rev, dv.disk); revTime.set(dv.rev, now); continue; }
      stats.syncConflicts++;
      const common = Math.max(...[...anc.get(dv.rev), dv.rev].filter(x => x === m.rev || anc.get(m.rev).has(x)));
      const lm = mergeSensibly(revText.get(common), dv.disk, m.text, revTime.get(dv.rev), revTime.get(m.rev));
      let text;
      if (lm !== false) { stats.syncMerged++; text = lm; stats.dupBySync += doubledBy(dv.disk, m.text, text); }
      else { stats.syncDialogs++; const mine = tokensIn(dv.disk); for (const k of tokensIn(m.text).keys()) if (!mine.has(k)) syncLost.add(k); text = dv.disk; }
      dv.rev = newRev(dv.rev, m.rev); revText.set(dv.rev, text); revTime.set(dv.rev, now);
      send(dv, text, dv.rev);
      if (text !== dv.disk) { dv.disk = text; onDisk(dv, text); }
    }
    for (const dv of devices) {
      if (editing && dv.i < opts.editors && now >= dv.nextEdit) { edit(dv); dv.nextEdit = now + opts.editGap[0] + int(opts.editGap[1] - opts.editGap[0]); }
      if (dv.dirty && now >= dv.saveAt) {
        const t = cur(dv);
        dv.dirty = false; dv.saveAt = Infinity;
        if (t === dv.disk) continue;
        dv.writes.push({ before: dv.knownDisk, own: t === dv.readAs ? [] : Merge.own(dv.knownDisk, t) });
        if (dv.writes.length > 100) dv.writes.shift();
        dv.readAs = null;
        const rev = newRev(dv.rev);
        revText.set(rev, t); revTime.set(rev, now);
        dv.disk = t; dv.knownDisk = t; dv.rev = rev;
        send(dv, t, rev);
      }
    }
    if (!editing && !inflight.length && devices.every(dv => !dv.dirty)) break;
  }
  // what each device ends with
  const finals = devices.map(dv => cur(dv));
  const silent = { lost: 0, doubled: 0 }, visible = { lost: 0, sync: 0 };
  const f = tokensIn(finals[0]);
  for (const k of made) {
    if (deleted.has(k)) continue;
    const c = f.get(k) || 0;
    if (c === 0) { if (askedAbout.has(k)) visible.lost++; else if (syncLost.has(k)) visible.sync++; else silent.lost++; }
    if (c > 1) silent.doubled++;
  }
  return { stats, silent, visible, converged: finals.every(t => newForm(t) === newForm(finals[0])), tokens: made.size };
}

function runAll(name, build, opts) {
  rs = SEED;
  const start = fs.readFileSync(FILE, 'utf8');
  const sum = { tokens: 0, silentLost: 0, silentDoubled: 0, askedLost: 0, syncDialogLost: 0, notConverged: 0 };
  const st = {};
  for (let r = 0; r < RUNS; r++) {
    const res = run(start, build, opts);
    sum.tokens += res.tokens; sum.silentLost += res.silent.lost; sum.silentDoubled += res.silent.doubled; sum.askedLost += res.visible.lost; sum.syncDialogLost += res.visible.sync;
    if (!res.converged) sum.notConverged++;
    for (const [k, v] of Object.entries(res.stats)) st[k] = (st[k] || 0) + v;
  }
  console.log('  ' + name.padEnd(12), JSON.stringify(sum), JSON.stringify(st));
  return sum;
}

const fast = { devices: 3, duration: 60000, editGap: [800, 3000], autosave: 2000, latency: [500, 3500] };
const scenarios = {
  'one editor, two readers': { ...fast, editors: 1 },
  'two editors, fast': { ...fast, editors: 2 },
  'two editors, slow sync': { ...fast, editors: 2, editGap: [1500, 5000], latency: [2000, 8000] },
  // 3.12., 11:15-11:34: one device writes on while the other does not get it (offline, sleeping, sync stuck), then comes back
  'two editors, one offline for 25 s': { ...fast, editors: 2, offline: { device: 1, from: 15000, to: 40000 } },
  // 3.12. morning: a device still on a build from before 0.5.1, reading only, with the document open
  'one editor, a reader on 0.5.0': { ...fast, editors: 1, builds: [null, null, '0.5.0'] },
  'two editors, a reader on 0.5.0': { ...fast, editors: 2, builds: [null, null, '0.5.0'] },
};
const only = process.env.SCEN ? new RegExp(process.env.SCEN) : null;
for (const [n, o] of Object.entries(scenarios)) {
  if (only && !only.test(n)) continue;
  console.log('\n' + n);
  for (const b of (process.env.BUILDS || '0.5.1,0.5.2,0.5.3,0.5.3+guard').split(',')) runAll(b, b, o);
}
