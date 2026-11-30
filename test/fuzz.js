#!/usr/bin/env node
// Two people change a thesis-like document at the same time (seeded, deterministic): what we typed (ours) goes into the file
// the other one changed (theirs), the way mergeFromDisk does it: Merge.three, then the line merge when a piece found no place.
// Counted: a typed change that is missing or that stands in the wrong place without a question (a silent error), and how
// often the line merge or a question was needed. Run: node test/fuzz.js [trials] [seed]
'use strict';
const Core = require('../src/core.js');
const Merge = require('../src/merge.js');
const TRIALS = +process.argv[2] || 1500, SEED = +process.argv[3] || 7;
let rs = SEED; const rnd = () => (rs = (rs * 16807) % 2147483647) / 2147483647, int = n => Math.floor(rnd() * n);
// a vocabulary of ~1500 invented words, the common ones drawn more often (prose is repetitive, but not that much)
const vocab = Array.from({ length: 1500 }, () => Array.from({ length: 3 + int(7) }, () => 'abcdefghijklmnopqrstuvwxyz'[int(26)]).join(''));
const WORDS = { length: 1500 }, pickWord = () => vocab[Math.floor(1500 * rnd() ** 2.2)];
const sentence = () => { const n = 6 + int(10); return Array.from({ length: n }, pickWord).join(' ') + '. '; };
const prose = len => { let t = ''; while (t.length < len) t += sentence(); return t.trim(); };

/** A document with long paragraphs (up to ~900 characters), claims that read alike, and a repeated sentence. */
function makeDoc() {
  const out = ['<!-- archipelago v1 -->'];
  let c = 1;
  for (let s = 1; s <= 4; s++) {
    out.push(`# Section ${s}`, `<!-- island: id=s${s} x=${s * 600} y=0 -->`);
    for (let k = 0; k < 6; k++) {
      out.push(`<!-- claim: Smooth operators trade exact distance for gradients ${k % 2 ? 'in training' : 'in rendering'}. | id=c${c++} -->`);
      out.push(prose(250 + int(650)), '');
    }
  }
  return out.join('\n') + '\n';
}
const isProse = l => l.length > 200 && !l.startsWith('<!--');
const mark = () => 'QX' + (1000 + int(8999));   // a marker that occurs nowhere else

/** What the other person does, as a function of the lines: the same on the original and on ours (an oracle for the result). */
function makeOp(lines, idx, target) {
  const kind = ['delete-above', 'insert-above', 'edit-other', 'insert-same-line', 'edit-claim', 'delete-below'][int(6)];
  const above = idx.filter(i => i < target), below = idx.filter(i => i > target), other = idx.filter(i => i !== target);
  const pick = a => a[int(a.length)];
  let op = null;
  if (kind === 'delete-above' && above.length) { const i = pick(above); op = ls => { ls.splice(i, 2); return ls; }; }
  else if (kind === 'insert-above' && above.length) { const i = pick(above), p = prose(300 + int(600)); op = ls => { ls.splice(i, 0, p, ''); return ls; }; }
  else if (kind === 'delete-below' && below.length) { const i = pick(below); op = ls => { ls.splice(i, 2); return ls; }; }
  else if (kind === 'edit-other') { const i = pick(other), p = int(lines[i].length), w = ' ZW' + (1000 + int(8999)) + ' '; op = ls => { ls[i] = ls[i].slice(0, p) + w + ls[i].slice(p); return ls; }; }
  else if (kind === 'insert-same-line') { const p = int(lines[target].length), w = ' ZW' + (1000 + int(8999)) + ' '; op = ls => { ls[target] = ls[target].slice(0, p) + w + ls[target].slice(p); return ls; }; op.same = { p, w }; }
  else if (kind === 'edit-claim') {
    const ci = lines.map((l, i) => l.startsWith('<!-- claim:') && i < target ? i : -1).filter(i => i >= 0);
    if (ci.length) { const i = pick(ci); op = ls => { ls[i] = ls[i].replace('exact distance', 'exact distance, they argue,'); return ls; }; }
  }
  return { kind, op };
}
const squash = t => t.replace(/ (QX|ZW)\d+ /g, ' ').replace(/ +/g, ' ');

let missing = 0, wrong = 0, caught = 0, asked = 0, clean = 0;
const by = {};
for (let t = 0; t < TRIALS; t++) {
  const base = makeDoc(), lines = base.split('\n');
  const idx = lines.map((l, i) => isProse(l) ? i : -1).filter(i => i >= 0);
  const target = idx[int(idx.length)], m = mark();
  const ol = lines.slice(), at = int(ol[target].length);
  ol[target] = ol[target].slice(0, at) + ' ' + m + ' ' + ol[target].slice(at);
  const ours = ol.join('\n');
  const { kind, op } = makeOp(lines, idx, target);
  if (!op) { t--; continue; }
  const theirs = op(lines.slice()).join('\n');
  let expected;
  if (op.same) {   // both typed into one line: the line with both, each at its own place in the original
    const { p, w } = op.same, o = lines[target], mm = ' ' + m + ' ', el = ol.slice();
    el[target] = p <= at ? o.slice(0, p) + w + o.slice(p, at) + mm + o.slice(at) : o.slice(0, at) + mm + o.slice(at, p) + w + o.slice(p);
    expected = el.join('\n');
  } else expected = op(ol.slice()).join('\n');
  const st = by[kind] || (by[kind] = { n: 0, caught: 0, asked: 0, missing: 0, wrong: 0 });
  st.n++;
  // what mergeFromDisk does
  const rec = Merge.reconcile(base, ours, theirs), text = rec.text, how = rec.how === 'patch' ? 'fallback' : rec.how === 'lines' ? 'patch' : 'asked';
  if (how === 'asked') { asked++; st.asked++; continue; }
  if (how === 'fallback') { caught++; st.caught++; }
  const same = kind === 'insert-same-line' ? squash(text) === squash(expected) && text.split(m).length === 2 : text === expected;
  if (same) clean++;
  else if (!text.includes(m)) { missing++; st.missing++; }
  else { wrong++; st.wrong++; }
}
console.log(`trials ${TRIALS}: right ${clean}, of them through the patch ${caught}, asked ${asked}, change missing ${missing}, wrong text or place ${wrong}`);
for (const [k, v] of Object.entries(by)) console.log(`  ${k.padEnd(18)} n=${v.n} patch=${v.caught} asked=${v.asked} missing=${v.missing} wrong=${v.wrong}`);
if (missing || (process.env.STRICT && wrong)) process.exit(1);
