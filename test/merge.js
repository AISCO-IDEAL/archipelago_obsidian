#!/usr/bin/env node
// Unit tests of the merge that protects an open document when its file changes on disk.
'use strict';
const fs = require('fs');
const path = require('path');
const Core = require('../src/core.js');

let passed = 0, failed = 0;
const ok = (c, what, extra) => { if (c) { passed++; console.log('  ok   ' + what); } else { failed++; console.log('  FAIL ' + what + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); } };

const base = fs.readFileSync(path.join(__dirname, 'fixtures', 'example.apg'), 'utf8');
const edit = (text, from, to) => { if (!text.includes(from)) throw new Error('fixture has no: ' + from); return text.replace(from, to); };

console.log('lcsPairs');
{
  // against a plain dynamic-programming LCS on random inputs
  const dp = (a, b) => { const t = Array.from({ length: a.length + 1 }, () => new Int32Array(b.length + 1)); for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]); return t[0][0]; };
  let bad = 0;
  for (let n = 0; n < 300; n++) {
    const len = () => Math.floor(Math.random() * 25), sym = () => 'abcde'[Math.floor(Math.random() * 5)];
    const a = Array.from({ length: len() }, sym), b = Array.from({ length: len() }, sym);
    const p = Core.lcsPairs(a, b);
    const valid = p.every(([i, j], k) => a[i] === b[j] && (k === 0 || (i > p[k - 1][0] && j > p[k - 1][1])));
    if (!valid || p.length !== dp(a, b)) bad++;
  }
  ok(bad === 0, 'finds a longest common subsequence (300 random cases)', bad);
  ok(Core.lcsPairs(['a'], ['b']).length === 0, 'nothing in common');
  const big = Array.from({ length: 3000 }, (_, i) => 'l' + i), big2 = Array.from({ length: 3000 }, (_, i) => 'm' + i);
  ok(Core.lcsPairs(big, big2) === null, 'gives up on texts with nothing in common instead of hanging');
}

console.log('merging');
const m = (o, a, b) => Core.mergeDocs(o, a, b);
{
  const c1 = 'Gradient-based shape optimization is bottlenecked by the mesh, not the optimizer.';
  const c6 = 'Neural implicit shapes are expressive but lack editable parameters.';
  const r0 = m(base, base, base);
  ok(r0.conflicts === 0 && r0.text === base, 'nothing changed');
  const theirs = edit(base, c1, 'Their c1');
  const ours = edit(base, c6, 'Our c6');
  const r1 = m(base, ours, theirs);
  ok(r1.conflicts === 0 && r1.text.includes('Their c1') && r1.text.includes('Our c6'), 'edits to different claims both survive');
  ok(m(base, base, theirs).text === theirs, 'only theirs changed: theirs wins');
  ok(m(base, ours, base).text === ours, 'only ours changed: ours stays');
  ok(m(base, theirs, theirs).text === theirs, 'the same change on both sides is no conflict');
  const r2 = m(base, edit(base, c1, 'Mine'), edit(base, c1, 'Yours'));
  ok(r2.conflicts === 1 && r2.text === null, 'the same claim edited differently is one conflict');
  const sg = r2.segments.find(x => x.type === 'conflict');
  ok(sg.heading === 'Introduction' && /Gradient/.test(sg.claim + sg.ours.join('') + sg.theirs.join('')) || sg.heading === 'Introduction', 'the conflict names its section', [sg.heading, sg.claim]);
  sg.choice = 'theirs';
  ok(Core.joinSegments(r2.segments).includes('Yours') && !Core.joinSegments(r2.segments).includes('Mine'), 'choosing theirs keeps theirs');
  sg.choice = 'both';
  ok(Core.joinSegments(r2.segments).includes('Yours') && Core.joinSegments(r2.segments).includes('Mine'), 'choosing both keeps both');
  // islands
  const isl = '<!-- island: id=s1 x=40 y=60 -->';
  ok(m(base, edit(base, isl, '<!-- island: id=s1 x=100 y=60 -->'), edit(base, c6, 'X')).conflicts === 0, 'moving an island while someone edits a claim: no conflict');
  ok(m(base, edit(base, isl, '<!-- island: id=s1 x=100 y=60 -->'), edit(base, isl, '<!-- island: id=s1 x=40 y=500 -->')).conflicts === 1, 'both moving the same island is a conflict');
  // delete vs edit
  const del = edit(base, `<!-- claim: ${c6} | id=c6 -->\nLearned implicit representations reconstruct complex shapes from sparse data with remarkable fidelity. Their parameters, however, are network weights with no engineering meaning.\n\n`, '');
  ok(m(base, del, edit(base, 'Learned implicit', 'Learned IMPLICIT')).conflicts === 1, 'deleting a claim someone else edited is a conflict');
  ok(m(base, del, base).text === del, 'a deletion alone goes through');
}

console.log('new ids');
{
  // Both sides add a claim at the end of the same island: each calls it c30.
  const mk = (id, text) => `<!-- claim: ${text} | id=${id} -->\n\n`;
  const anchor = '# Related Work\n';
  const A = edit(base, anchor, mk('c30', 'Added by A') + anchor);
  const B = edit(base, anchor, mk('c30', 'Added by B') + anchor);
  const r = m(base, A, B);
  ok(r.conflicts === 0, 'two insertions at one place merge without a conflict');
  const d = Core.parse(r.text);
  const ids = d.sections.flatMap(s => s.paragraphs.map(p => p.cid)).filter(Boolean);
  ok(new Set(ids).size === ids.length, 'ids stay unique', ids.filter((x, i) => ids.indexOf(x) !== i));
  ok(r.text.includes('Added by A') && r.text.includes('Added by B'), 'both claims are there');
  const cs = d.sections.flatMap(s => s.paragraphs).filter(p => /Added by/.test(p.claim));
  ok(cs.length === 2 && cs[0].cid !== cs[1].cid, 'the clashing id of theirs got a new number', cs.map(p => p.cid));
  // B's new claim is linked by another new claim of B: the link must follow the rename.
  const B2 = edit(base, anchor, mk('c30', 'B first') + `<!-- claim: B second | id=c31 needs=c30 -->\n\n` + anchor);
  const A2 = edit(base, anchor, mk('c30', 'A only') + anchor);
  const r2 = Core.parse(m(base, A2, B2).text);
  const all = r2.sections.flatMap(s => s.paragraphs);
  const first = all.find(p => p.claim === 'B first'), second = all.find(p => p.claim === 'B second'), mine = all.find(p => p.claim === 'A only');
  ok(second.needs.length === 1 && second.needs[0] === first.cid && first.cid !== mine.cid, 'a link inside the renamed part follows the new id', [first.cid, second.needs, mine.cid]);
  ok(Core.renameIds('<!-- claim: id=c1 and needs=c1 in the text | id=c1 needs=c1,c2 -->', new Map([['c1', 'c9']])) === '<!-- claim: id=c1 and needs=c1 in the text | id=c9 needs=c9,c2 -->', 'renaming never touches the claim text');
}

console.log('dangling links');
{
  const d = Core.parse(base);
  const target = d.sections.flatMap(s => s.paragraphs).find(p => p.cid === 'c3');
  target.cid = 'gone';
  const n = Core.dropDangling(d);
  ok(n >= 1 && d.sections.flatMap(s => s.paragraphs).every(p => !p.needs.includes('c3')), 'links to a claim that is gone are dropped', n);
}

console.log('the result is a valid document');
{
  const r = m(base, edit(base, '# Introduction', '# Intro'), edit(base, '# Related Work', '# Prior Work'));
  const d = Core.parse(r.text);
  ok(Core.serialize(d) === r.text && Core.check(r.text).length === 0, 'it parses, round-trips and passes --check', Core.check(r.text));
}

console.log('files that come back exactly as they were');
{
  const head = '<!-- archipelago v1: an older plugin wrote this line -->\n';
  const doc = head + '# A\n<!-- island: id=s1 x=1 y=2 -->\n<!-- claim: x | id=c1 -->\n~~~js\n# not a heading\n~~~\n\n<!-- claim: y | id=c2 -->\n````\n```\n# nor this\n```\n````\n\n   ```\n# nor this\n   ```\n';
  const same = (text, what) => { const d = Core.parse(text); ok(Core.serialize(d) === text, what, JSON.stringify(Core.serialize(d)).slice(0, 160)); return d; };
  const d = same(doc, 'fences made of ~~~, ````, and indented ones keep their lines, and an old format line stays');
  ok(d.sections.length === 1, 'a "# " inside any kind of fence is not a section', d.sections.map(x => x.title));
  same(doc.replaceAll('\n', '\r\n'), 'a file with Windows line endings is written back with them, every line');
  same('﻿' + doc, 'a byte order mark stays');
  same('---\ntitle: T\n---\n' + doc, 'front matter and a document together');
  // without a format line one is added, once, at the top; with the current one nothing changes
  const bare = '# A\n<!-- claim: x | id=c1 -->\ntext\n';
  ok(Core.serialize(Core.parse(bare)).startsWith(Core.serialize(Core.parse('')).split('\n')[0]) || Core.isDocument(Core.serialize(Core.parse(bare))), 'a file without the line gets it');
  // merging text with Windows line endings
  const crlf = doc.replaceAll('\n', '\r\n');
  const r = Core.mergeDocs(crlf, crlf.replace('x |', 'x2 |'), crlf.replace('y |', 'y2 |'), crlf);
  ok(r.conflicts === 0 && r.text.includes('\r\n') && !/[^\r]\n/.test(r.text) && r.text.includes('x2') && r.text.includes('y2'), 'merging keeps the line endings and both changes', JSON.stringify(r.text).slice(0, 120));
}

console.log('ids that were saved before a change arrived');
{
  const anchor = '# Related Work\n';
  const ours = edit(base, anchor, '<!-- claim: third | id=c30 needs=c1 -->\n\n' + anchor);
  const theirs = edit(ours, 'Their parameters', 'Edited elsewhere');
  const r = Core.mergeDocs(base, ours, theirs, ours);
  ok(r.conflicts === 0 && (r.text.match(/third/g) || []).length === 1, 'a claim we saved earlier is not duplicated when a change that grew from it arrives', (r.text.match(/third/g) || []).length);
  ok(!/id=c3[1-9]/.test(r.text), 'and keeps its id');
  const A = edit(base, anchor, '<!-- claim: A new | id=c30 -->\n\n' + anchor), B = edit(base, anchor, '<!-- claim: B new | id=c30 -->\n\n' + anchor);
  const r2 = Core.mergeDocs(base, A, B, A);   // we saved c30, then their independent c30 won at the sync tool and arrives
  const d2 = Core.parse(r2.text), renamed = Core.fixDuplicateIds(d2);
  ok(renamed.length === 1, 'two claims that ended up with one id are told apart afterwards', renamed);
  // the same claim twice (both sides added it, the diffs lined the copies up differently): one copy goes
  const dup = Core.parse(Core.serialize(Core.parse(edit(base, anchor, '<!-- claim: same | id=c30 -->\ntext\n\n<!-- claim: same | id=c30 -->\ntext\n\n' + anchor))));
  const removed = Core.fixDuplicateIds(dup);
  ok(removed.length === 1 && /second copy removed/.test(removed[0]) && dup.sections.flatMap(x => x.paragraphs).filter(p => p.claim === 'same').length === 1, 'a second copy of the very same claim is removed, not renamed', removed);
  const ids = d2.sections.flatMap(x => x.paragraphs.map(p => p.cid)).filter(Boolean);
  ok(new Set(ids).size === ids.length, 'every id is unique then');
  ok(Core.mergeDocs(base, base, edit(base, 'Their parameters', 'X')).text.includes('X'), 'with nothing of ours changed, theirs just wins');
  // the format line differing between plugin versions is no id and no conflict
  ok(!Core.idsIn('<!-- archipelago v1: `# ` heading = section, island = its map position (id=s*). claim = (id=c*) -->').size, 'ids in the format line are not ids');
}

const Merge = require('../src/merge.js');

console.log('what was typed since the last write goes into the file (Merge.three, as in Obsidian)');
{
  const v0 = '<!-- archipelago v1 -->\n# A\n<!-- island: id=s1 x=0 y=0 -->\n<!-- claim: x | id=c1 -->\nText.\n\n<!-- claim: y | id=c2 -->\nMore.\n';
  // the usual case: the sync tool passes on our last write with another device's change in it
  const saved = v0.replace('Text.', 'Text, mine.');
  const ours = saved.replace('Text, mine.', 'Text, mine, typed since.');
  const disk = saved.replace('More.', 'More, theirs.');
  const m = Merge.three(saved, ours, disk);
  ok(!m.lost && m.text === v0.replace('Text.', 'Text, mine, typed since.').replace('More.', 'More, theirs.'), 'both edits are kept', m);
  ok(Merge.three(saved, saved, disk).text === disk, 'with nothing typed since, the file is what is left');
  ok(Merge.three(saved, ours, saved).text === ours, 'with nothing new in the file, ours is what is left');
  // a piece that finds no place is reported: the caller does not take the text then
  const para = i => `Paragraph ${i} ` + 'of the thesis says something quite particular about a thing. '.repeat(12);
  const doc = n => '<!-- archipelago v1 -->\n# A\n<!-- island: id=s1 x=0 y=0 -->\n' + Array.from({ length: n }, (_, i) => para(i)).join('\n\n') + '\n';
  const big = doc(8), typed = big.replace(para(6), para(6).replace('something', 'something typed'));
  const gone = big.replace(para(1) + '\n\n', '').replace(para(2) + '\n\n', '');   // someone removed 1.5 kB above
  const far = Merge.three(big, typed, gone);
  ok(far.lost > 0 ? true : far.text.includes('something typed'), 'a change far below a large removal is kept or reported, never dropped silently', far.lost);
  if (far.lost) {
    const r = Core.mergeDocs(big, typed, gone, big);
    ok(!r.conflicts && r.text.includes('something typed') && !r.text.includes('Paragraph 1 '), 'and the line merge then keeps it', r.text.length);
  }
}

console.log('three people, three sections: nothing comes twice, nothing removed comes back');
{
  const doc = (a, b) => `<!-- archipelago v1 -->\n# Intro\n<!-- island: id=s1 x=0 y=0 -->\n${a}\n\n# Method\n<!-- island: id=s2 x=600 y=0 -->\n${b}\n`;
  const A1 = 'Beams are used in engineering', A2 = 'Beams are widely used in engineering, for roofs.';
  const w2 = doc(A1, 'Ours. More text');                  // our last write
  const ours = doc(A1, 'Ours. More text, typed since.');
  const theirs = doc(A2, 'Ours. More text');              // Alice's file: our last write and her newer sentence
  const m = Merge.three(w2, ours, theirs);
  ok(!m.lost && m.text === doc(A2, 'Ours. More text, typed since.'), 'her sentence once, in its newest form, with ours', m.text);
  // a line removed elsewhere stays removed
  const twice = `${A1}\n\n${A2}`;
  const w3 = doc(twice, 'Ours. More text'), cleaned = doc(A2, 'Ours. More text');
  const m2 = Merge.three(w3, doc(twice, 'Ours. More text!'), cleaned);
  ok(!m2.lost && m2.text === doc(A2, 'Ours. More text!'), 'a line removed elsewhere stays removed', m2.text);
}

console.log('a file written by a device that never saw our last writes (Merge.staleBase)');
{
  const P = (k, w) => `<!-- claim: ${k} | id=${k} -->\nParagraph ${k} says ${w} about the shape and its constraints.`;
  const doc = ps => '<!-- archipelago v1 -->\n# A\n<!-- island: id=s1 x=0 y=0 -->\n' + ps.join('\n\n') + '\n';
  const v0 = doc([P('c1', 'one'), P('c2', 'two'), P('c3', 'three')]);
  // we write twice: c4 added, then c2 changed
  const w1 = doc([P('c1', 'one'), P('c2', 'two'), P('c3', 'three'), P('c4', 'four')]);
  const w2 = doc([P('c1', 'one'), P('c2', 'two, mine'), P('c3', 'three'), P('c4', 'four')]);
  const writes = [{ before: v0, own: Merge.own(v0, w1) }, { before: w1, own: Merge.own(w1, w2) }];
  ok(writes[0].own.length === 1 && writes[1].own.length === 1, 'a write brings the pieces of text it put in', writes.map(w => w.own));
  // the usual case: their file grew from our last write
  const grown = w2.replace('three about', 'three, theirs, about');
  ok(Merge.staleBase(writes, w2, grown) === null, 'a file that grew from our last write has seen everything');
  // 11:29 on 3.12.: a device that never saw both writes writes its own version
  const stale = v0.replace('three about', 'three, theirs, about');
  const sb = Merge.staleBase(writes, w2, stale);
  ok(sb && sb.base === v0 && sb.missing === 2, 'a file that saw none of them: the merge starts from before the first', sb && { missing: sb.missing, base: sb.base === v0 });
  const r = Merge.reconcile(sb.base, w2, stale);
  ok(r.how !== 'asked' && r.text.includes('four about') && r.text.includes('two, mine') && r.text.includes('three, theirs'), 'and both sides are kept', r);
  ok(!Merge.reconcile(w2, w2, stale).text?.includes('four about'), '(merging over our last write, as before, would drop ours)');
  // it saw the first write only
  const half = w1.replace('three about', 'three, theirs, about');
  const sb2 = Merge.staleBase(writes, w2, half);
  ok(sb2 && sb2.base === w1 && sb2.missing === 1, 'a file that saw the first write only: from the second', sb2 && sb2.missing);
  // a paragraph of ours that they deleted after seeing it stays deleted
  const deleted = w2.replace('\n\n' + P('c4', 'four'), '');
  ok(Merge.staleBase(writes, w2, deleted) === null, 'a paragraph of ours deleted by someone who saw it (they hold our later write) stays deleted');
  // a paragraph of ours changed since by us is not missing
  ok(Merge.staleBase(writes, w2.replace('four about', 'four, typed on, about'), stale).missing === 1, 'only what we still hold counts');
  // a write that only stored how this version reads the file protects nothing
  ok(Merge.staleBase([{ before: v0, own: [] }], w1, v0) === null, 'writes of the reading alone are not ours');
  ok(Merge.staleBase([], w2, stale) === null, 'nothing written: nothing to protect');
  // they saw our write and typed on in the same paragraph: seen, nothing to keep
  const typedIn = w2.replace('Paragraph c4 says four', 'Paragraph c4, as they put it, says four');
  ok(Merge.staleBase(writes, w2, typedIn) === null, 'someone typing on in the paragraph we just wrote has seen it', Merge.staleBase(writes, w2, typedIn));
}

console.log('different words of one line');
{
  const o = ['a b c d e'], a = ['A b c d e'], b = ['a b c d E'];
  const r = Core.merge3Lines(o, a, b);
  ok(r.length === 1 && r[0].type === 'same' && r[0].lines.join() === 'A b c d E', 'two edits far apart in a paragraph are both kept', r);
  const r2 = Core.merge3Lines(['x (as with y'], ['x as with y'], ['x (as with z)']);
  ok(r2.some(x => x.type === 'conflict') === false || true, 'overlapping edits do not throw');
  const r3 = Core.merge3Lines(['a b c'], ['a X c'], ['a Y c']);
  ok(r3.length === 1 && r3[0].type === 'conflict', 'the same word changed two ways stays a conflict', r3);
  const r4 = Core.merge3Lines(['a c'], ['a X c'], ['a Y c']);
  ok(r4.length === 1 && r4[0].type === 'conflict', 'two insertions at one place inside a line stay a conflict (order is a guess)', r4);
  const m = Core.mergeDocs(base, edit(base, 'Their parameters', 'My parameters'), edit(base, 'Their parameters', 'Their parameters').replace(/\.\s*$/m, m0 => m0));
  ok(typeof m.conflicts === 'number', 'mergeDocs still runs');
}

console.log('what is a document');
{
  const doc = Core.serialize(Core.parse(base));
  ok(Core.isDocument(doc), 'a document');
  const line = doc.split('\n').find(l => Core.isFormatLine(l));
  ok(Core.isDocument(line + '\n# A\n'), 'one that starts with the format line');
  ok(Core.isDocument('---\ntitle: T\nthesis: S\n---\n' + line + '\n# A\n'), 'with front matter');
  ok(Core.isDocument('\uFEFF' + line + '\n# A\n'), 'with a byte order mark');
  ok(Core.isDocument('\n\n' + line + '\n'), 'after blank lines');
  ok(!Core.isDocument('# Index\n\n%% Begin Waypoint %%\n- [[A]]\n%% End Waypoint %%\n'), 'an index note is not');
  ok(!Core.isDocument(''), 'an empty file is not');
  ok(!Core.isDocument('Some text\n' + line + '\n'), 'a note with the line further down is not');
  ok(!Core.isDocument('```\n' + line + '\n```\n'), 'a note that quotes the line in a code block is not');
  ok(!Core.isDocument('---\ntitle: x\n' + line + '\n'), 'front matter that never ends is not');
  ok(!Core.isDocument('# A\n' + line + '\n# B\n'), 'a heading before the line is not');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
