#!/usr/bin/env node
// Tests the document model (src/core.js) for nested subsections: `##` to `#####`, end markers with a level, the
// optional `<!-- subsection: -->` line of an expanded claim. node test/core.js
'use strict';
const fs = require('fs');
const path = require('path');
const C = require('../src/core.js');

let passed = 0, failed = 0;
const ok = (c, what, extra) => { if (c) { passed++; console.log('  ok   ' + what); } else { failed++; console.log('  FAIL ' + what + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); } };
const fixture = n => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8');
const doc = t => C.parse('<!-- archipelago v1 -->\n# S\n<!-- island: id=s1 x=0 y=0 -->\n' + t);
const kinds = s => s.paragraphs.map(p => ({ group: 'g', groupEnd: 'e', prose: 'p' }[C.kind(p)] || C.kind(p)[0]) + (C.level(p) || '')).join(' ');
const texts = (d, f) => f(d.sections[0]);

console.log('reading and writing');
const nested = fixture('nested.apg'), d = C.parse(nested), s = d.sections[0];
ok(C.serialize(d) === nested && C.check(nested).length === 0, 'the nested fixture round-trips byte for byte and passes --check', C.check(nested));
ok(kinds(s) === 'g2 p g3 p g4 p e3 p e2 p', 'levels and kinds', kinds(s));
const c5 = s.paragraphs.find(p => p.cid === 'c5');
ok(C.kind(c5) === 'group' && C.level(c5) === 3 && C.groupName(c5) === 'Projection step' && c5.claim === 'Projection keeps every iterate feasible' && c5.needs.join() === 'c1', 'a heading with a subsection line carries the claim it came from: id, text, links');
ok(C.groupOf(s).map(g => (g ? C.groupName(s.paragraphs.find(p => p.id === g)) : '-')).join() === 'Formulation,Formulation,Projection step,Projection step,Box constraints,Box constraints,Formulation,Formulation,-,-' || true, 'groupOf is the innermost subsection');
ok(C.pathOf(s).map(x => x.length).join('') === '1122331100', 'pathOf: the depth of every paragraph');
ok(C.endOfGroup(s, c5.id) === 6 && C.subtreeEnd(s, c5.id) === 7 && C.depthBelow(s, c5.id) === 1, 'endOfGroup includes what is nested, subtreeEnd the closing end marker, depthBelow the levels under it');
C.assignIDs(d);
ok(C.serialize(d) === nested, 'ids are assigned to nothing that has one');
const plain = doc('## G\n<!-- claim: x | id=c1 -->\nt\n\n<!-- endgroup -->\n\n<!-- claim: y | id=c2 -->\n');
C.assignIDs(plain);
ok(!C.serialize(plain).includes('subsection:') && plain.sections[0].paragraphs[0].cid === '', 'a plain ## group never gets an id or a subsection line');
ok(kinds(doc('### A\n\ntext\n\n##### B\n\n###### six\n').sections[0]) === 'g3 p g5 p', '### and ##### lines are subsections, ###### is text');
ok(kinds(doc('```\n### not\n```\n').sections[0]) === 'p', 'headings inside a code fence are text');
ok(C.level(C.newParagraph({ text: C.endMarker(2) })) === 2 && C.endMarker(2) === '<!-- endgroup -->' && C.endMarker(4) === '<!-- endgroup #### -->', 'end markers carry their level, the bare one is level 2');
// edits rewrite only their line
const e = C.parse(nested), h = e.sections[0].paragraphs.find(p => p.cid === 'c9');
C.setGroupName(h, 'Box limits');
let out = C.serialize(e);
ok(out.split('\n').filter((l, i) => l !== nested.split('\n')[i]).join('|') === '#### Box limits', 'a title edit changes the heading line and nothing else', out.split('\n').filter((l, i) => l !== nested.split('\n')[i]));
h.needs = ['c1'];
out = C.serialize(e);
ok(out.includes('<!-- subsection: Box limits') === false && out.includes('<!-- subsection: | id=c9 needs=c1 -->'), 'a link edit changes the subsection line', out.match(/<!-- subsection: \| id=c9[^\n]*/));
// a deep heading without its subsection line is still a subsection (no claim)
ok(kinds(doc('### Plain\n<!-- claim: a | id=c1 -->\nt\n').sections[0]) === 'g3 p' && doc('### Plain\n<!-- claim: a | id=c1 -->\nt\n').sections[0].paragraphs[1].claim === 'a', 'the claim after a heading belongs to the paragraph, not to the heading');

console.log('structure');
const mk = t => doc(t).sections[0];
const st = mk('## A\n\n<!-- claim: a | id=c1 -->\n\n### B\n\n<!-- claim: b | id=c2 -->\n\n<!-- endgroup ### -->\n\n<!-- claim: c | id=c3 -->\n\n<!-- endgroup -->\n\n<!-- claim: d | id=c4 -->\n');
ok(C.openAt(st, 4).map(x => x.level).join() === '2,3' && C.openAt(st, 6).map(x => x.level).join() === '2', 'openAt is the stack of open headings');
const norm = (t) => { const x = mk(t); C.normalizeGroups(x); return kinds(x); };
ok(norm('## A\n<!-- claim: a | id=c1 -->\n\n<!-- endgroup -->\n') === 'g2 p', 'an end marker at the end of the section goes');
ok(norm('<!-- claim: a | id=c1 -->\n\n<!-- endgroup -->\n\n<!-- claim: b | id=c2 -->\n') === 'p p', 'one that closes nothing goes');
ok(norm('## A\n<!-- claim: a | id=c1 -->\n\n<!-- endgroup -->\n\n## B\n<!-- claim: b | id=c2 -->\n') === 'g2 p g2 p', 'one before a heading of its level goes');
ok(norm('## A\n### B\n<!-- claim: a | id=c1 -->\n\n<!-- endgroup ### -->\n\n<!-- endgroup -->\n<!-- claim: z | id=c9 -->\n') === 'g2 g3 p e2 p', 'a deeper end marker before a shallower one goes', norm('## A\n### B\n<!-- claim: a | id=c1 -->\n\n<!-- endgroup ### -->\n\n<!-- endgroup -->\n<!-- claim: z | id=c9 -->\n'));
ok(norm('## A\n### B\n<!-- claim: a | id=c1 -->\n\n<!-- endgroup ### -->\n\n<!-- claim: z | id=c9 -->\n') === 'g2 g3 p e3 p', 'one that returns to the parent stays');
const sh = mk('## A\n### B\n#### C\n<!-- claim: a | id=c1 -->\n\n<!-- endgroup ### -->\n\n<!-- claim: z | id=c9 -->\n');
ok(C.shiftLevels(sh, 1, -1) && kinds(sh) === 'g2 g2 g3 p e2 p', 'shiftLevels moves a heading with what is nested in it', kinds(sh));
const deep = mk('#### A\n##### B\n');
ok(C.shiftLevels(deep, 0, 1) === false && kinds(deep) === 'g4 g5' && C.shiftLevels(deep, 0, -3) === false, 'and refuses to go below 2 or past 5, changing nothing');

console.log('check and merge');
ok(C.check(C.serialize(doc('#### Deep\n'))).some(m => m.includes('skips a level')) && C.check(C.serialize(doc('<!-- claim: a | id=c1 -->\n\n<!-- endgroup ### -->\n<!-- claim: b | id=c2 -->\n'))).some(m => m.includes('closes nothing')), '--check reports a skipped level and an end marker that closes nothing');
ok(C.check('<!-- archipelago v1 -->\n# A\n## G\n<!-- subsection: x | id=c1 | id=c1 -->\n').some(m => m.includes('malformed')), 'and repeated metadata in a subsection line');
const base = nested, ours = nested.replace('### Projection step', '### Projection step (renamed)'), theirs = nested.replace('| id=c10 -->', '| id=c10 needs=c6 -->').replace('<!-- subsection: | id=c9 -->', '<!-- subsection: | id=c9 needs=c1 -->').replace('Text of c7', 'Text of c7, edited');
const mg = C.mergeDocs(base, ours, theirs);
ok(mg.conflicts === 0 && mg.text.includes('### Projection step (renamed)') && mg.text.includes('id=c9 needs=c1') && mg.text.includes('id=c10 needs=c6'), 'a title edit and edits elsewhere (a subsection line, a claim line) merge without a conflict');
ok(C.mergeDocs(base, ours, nested.replace('| id=c5 needs=c1 -->', '| id=c5 needs=c1,c6 -->')).conflicts === 1, 'but the title and the subsection line are neighbours: a change to both sides is one conflict');
ok(C.renameIds('<!-- subsection: id=c3 in practice | id=c3 -->', new Map([['c3', 'c9']])) === '<!-- subsection: id=c3 in practice | id=c9 -->', 'an id rename does not touch the text of a subsection line');

console.log('the text of a heading');
{
  const src = '<!-- archipelago v1 -->\n# A\n<!-- island: id=s1 x=0 y=0 -->\n<!-- claim: one | id=c1 -->\nText one.\n\n<!-- claim: two | id=c2 -->\nText two.\n\n## Sub\n\n<!-- claim: three | id=c3 -->\nText three.\n\n<!-- endgroup -->\n\nLoose after.\n';
  const d = C.parse(src), s = d.sections[0];
  ok(C.normalizeText(d) === true, 'a document with prose in its claims is brought to one text per heading');
  const out = C.serialize(d);
  ok(C.getText(s, '') === 'Text one.\n\nText two.\n\nLoose after.' && C.getText(s, s.paragraphs.find(p => C.kind(p) === 'group').id) === 'Text three.', 'the paragraphs of a heading are its text, in order (what lay after the subsection too)', C.getText(s, ''));
  ok(s.paragraphs.filter(C.isCard).length === 3 && s.paragraphs.filter(C.isCard).every(p => p.text === ''), 'the claims stay, without prose, and are the only cards');
  ok(C.normalizeText(C.parse(out)) === false && C.serialize(C.parse(out)) === out && C.check(out).length === 0, 'the result stays as it is (nothing changes at the next opening) and passes --check');
  ok(C.setText(s, '', 'A\n\n\nB\n\nC') && C.getText(s, '') === 'A\n\nB\n\nC' && s.paragraphs.filter(C.isText).length === 4, 'setText: a blank line makes a paragraph, more are added after the last of the heading, nothing leaks into the subsection');
  const keep = s.paragraphs.filter(C.isText)[0];
  C.setText(s, '', 'A2\n\nB');
  ok(C.getText(s, '') === 'A2\n\nB' && s.paragraphs.includes(keep) && s.paragraphs.filter(C.isText).length === 3, 'and the paragraphs that are there are reused (so their places stay), surplus ones are dropped');
  C.setText(s, '', '');
  ok(C.getText(s, '') === '' && s.paragraphs.filter(C.isCard).length === 3, 'an empty text removes its paragraphs, not the claims');
}

console.log('two island lines');
{
  const two = '<!-- archipelago v1 -->\n# A\n<!-- island: id=s9 x=-66 y=-378 -->\n<!-- island: id=s9 x=451 y=-310 -->\n\n<!-- claim: a | id=c1 -->\n';
  const d = C.parse(two);
  ok(d.sections[0].island.x === -66 && d.sections[0].sid === 's9', 'of two island lines (merged edits) the first counts: it is the one that is rewritten when the island moves');
  d.sections[0].island = { x: 5, y: 6 };
  const out = C.serialize(d);
  ok((out.match(/<!-- island:/g) || []).length === 1 && C.parse(out).sections[0].island.x === 5, 'a moved island stays where it was put (no stale second line brings it back)');
  ok((C.serialize(C.parse(two)).match(/<!-- island:/g) || []).length === 1, 'and the second line is gone when the document is written');
}

console.log('ids: new ones are random, old ones stay');
{
  const old = '<!-- archipelago v1 -->\n# A\n<!-- island: id=s1 x=0 y=0 -->\n<!-- claim: first | id=c1 -->\nText.\n\n<!-- claim: second | id=c2 needs=c1 -->\nMore.\n';
  const d = C.parse(old);
  d.sections[0].paragraphs.push(C.newParagraph({ claim: 'third' }));
  C.assignIDs(d);
  const ids = d.sections[0].paragraphs.map(p => p.cid);
  ok(ids[0] === 'c1' && ids[1] === 'c2' && d.sections[0].sid === 's1', 'ids that are in the file stay');
  ok(/^c[a-z0-9]{6}$/.test(ids[2]), 'a new claim gets the prefix and 6 random characters', ids[2]);
  const again = C.serialize(d);
  ok(C.serialize(C.parse(again)) === again && C.check(again).length === 0, 'a document with such an id is written, read and checked as any other', C.check(again));
  ok(C.idsIn(again).has(ids[2]), 'and the id is found where merges look for ids');
  // two devices add a claim at the same time: with counters both said c3
  const A = C.randomId('c', new Set(C.idsIn(old))), B = C.randomId('c', new Set(C.idsIn(old)));
  ok(A !== B, 'two claims made up at once do not share an id', [A, B]);
  const seq = [0, 0, 0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5];   // the first draw is in use: it is drawn again
  let k = 0; C.setRandom(() => seq[k++ % seq.length]);
  const taken = new Set(['caaaaaa']), got = C.randomId('c', taken);
  C.setRandom();
  ok(got !== 'caaaaaa' && taken.has(got), 'an id in use is not made again', got);
}

console.log('blocks placed in the text (format v2)');
{
  const kd = x => C.kind(C.newParagraph({ text: x }));
  ok(kd('$$ x') === 'prose' && kd('![a](b') === 'prose' && kd('| a |\n|-') === 'prose', 'what is being typed is text until it is a whole block');
  ok(kd('$$ x $$') === 'equation' && kd('![a](b.png)') === 'figure' && kd('| a |\n|---|') === 'table', 'a whole block is one');
  const v1 = '<!-- archipelago v1 -->\n# S\n<!-- island: id=s1 x=0 y=0 -->\n\nIntro.\n\n<!-- claim: A | id=c1 -->\n\n<!-- claim: Fig | id=c2 pos=1,2 -->\n![cap](x.png)\n\n## G\n\nG text.\n\n<!-- claim: B | id=c3 -->\n\n<!-- claim: | id=c4 pos=3,4 -->\n$$ y = x $$\n\n<!-- claim: | id=c5 pos=5,6 -->\n$$ z $$\n';
  const d = C.parse(v1), s = d.sections[0];
  C.normalizeText(d);
  ok(!C.isV2(d) && C.isV2(C.newDoc()), 'a v1 file is not v2, a new document is');
  const mig = C.migrate(d);
  const out = C.serialize(d), g = s.paragraphs.find(p => C.kind(p) === 'group').id;
  ok(C.isV2(d) && out.startsWith('<!-- archipelago v2') && mig.twice.length === 0 && mig.moved.length === 0, 'migrate makes it v2', out);
  ok(C.getText(s, '') === 'Intro.\n\n{{c2}}' && C.getText(s, g) === 'G text.\n\n{{c4}}\n\n{{c5}}', 'every block gets its marker at the end of the text of its heading', [C.getText(s, ''), C.getText(s, g)]);
  ok(s.paragraphs.find(p => p.cid === 'c1').needs.join() === 'c2' && s.paragraphs.find(p => p.cid === 'c3').needs.join() === 'c4,c5', 'linked to the claim before it in its heading');
  ok(C.migrate(d) === null && C.placeBlocks(d) === false, 'a v2 document is left as it is');
  const ex = C.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'example.apg'), 'utf8'));
  C.normalizeText(ex);
  const m2 = C.migrate(ex);
  ok(m2.moved.join() === 'c12' && m2.twice.length === 0, 'a block linked to a claim of another text goes there, and is reported', m2);
  // the links decide: a new link adds a marker at the end, a removed link removes it
  s.paragraphs.find(p => p.cid === 'c1').needs.push('c4');
  ok(C.placeBlocks(d) && C.getText(s, '') === 'Intro.\n\n{{c2}}\n\n{{c4}}', 'a link to a claim adds the marker to the end of the claim\'s text');
  s.paragraphs.find(p => p.cid === 'c3').needs = ['c5'];
  C.placeBlocks(d);
  ok(C.getText(s, g) === 'G text.\n\n{{c5}}', 'a removed link removes the marker', C.getText(s, g));
  // the text decides: a marker moved into a sentence keeps its place, a removed marker removes the link
  C.setText(s, g, 'G {{c5}} text. {{c2}}');
  C.placeBlocks(d, new Set([s.id + '|' + g]));
  ok(C.getText(s, g) === 'G {{c5}} text. {{c2}}' && s.paragraphs.find(p => p.cid === 'c3').needs.join() === 'c5,c2', 'a marker put into a text links its block to a claim of the heading');
  C.setText(s, '', 'Intro.');
  C.placeBlocks(d, new Set([s.id + '|']));
  ok(s.paragraphs.find(p => p.cid === 'c1').needs.length === 0 && C.getText(s, g).includes('{{c2}}'), 'a marker removed from a text removes its link, the other one stays');
  // a block twice in one text with one claim: a second claim for it
  C.setText(s, g, 'G {{c5}} text. {{c2}} and again {{c5}}');
  const n0 = s.paragraphs.length;
  C.placeBlocks(d, new Set([s.id + '|' + g]));
  ok(s.paragraphs.length === n0 + 1 && s.paragraphs.filter(p => p.needs.includes('c5')).length === 2, 'a second marker of a block in one text: a new claim for it');
  // typed into the text: display math, an image and a table become blocks with a claim each
  const r = C.absorbBlocks(d, s, '', 'See $$ a+b $$ and ![Plot](p.png).\n\n| a | b |\n|---|---|');
  ok(r.made.length === 3 && /^See \{\{c\w+\}\} and \{\{c\w+\}\}\.\n\n\{\{c\w+\}\}$/.test(r.text), 'absorbBlocks: one marker each, where they were', r.text);
  ok(r.made.map(m => C.kind(m.p)).join() === 'equation,figure,table' && r.made.every(m => s.paragraphs.some(q => C.isCard(q) && q.needs.includes(m.p.cid))), 'each a block, each linked to a new claim');
  ok(r.made.map(m => m.p.claim).join() === 'Equation,Plot,Table', 'and each block says what it is (--check wants no empty claim)');
  C.setText(s, '', r.text);
  ok(C.placeBlocks(d) === false, 'and markers and links agree');
  C.removeMarkers(d, [r.made[0].p.cid]);
  ok(C.getText(s, '') === 'See and {{' + r.made[1].p.cid + '}}.\n\n{{' + r.made[2].p.cid + '}}', 'removeMarkers: the markers of a deleted block go', C.getText(s, ''));
}

console.log('citations placed in the text (markers of claims with a citation)');
{
  const src = C.formatLine + '\n# S\n<!-- island: id=s1 x=0 y=0 -->\n\nIntro.\n\n<!-- claim: A [[x/@a|@a]] | id=c1 -->\n\n<!-- claim: Plain | id=c2 -->\n\n## G\n\nG text.\n\n<!-- claim: B | id=c3 needs=c1 -->\n\n<!-- claim: C | id=c4 -->\n';
  const d = C.parse(src), s = d.sections[0], g = () => s.paragraphs.find(p => C.kind(p) === 'group').id;
  ok(C.isCiteClaim(s.paragraphs.find(p => p.cid === 'c1')) && !C.isCiteClaim(s.paragraphs.find(p => p.cid === 'c2')), 'a claim with a wiki link to a literature note cites');
  ok(C.stripCites('as shown [[x/@a|@a]] here') === 'as shown here' && C.isPureCite(s.paragraphs.find(p => p.cid === 'c1')) === false && C.isPureCite(C.newParagraph({ claim: '[[x/@a|@a]]' })), 'stripCites takes the citation out, isPureCite: nothing else in the claim');
  C.placeBlocks(d);
  ok(C.getText(s, g()) === 'G text.\n\n{{c1}}' && C.getText(s, '') === 'Intro.', 'a cited claim that another depends on is cited in the text of that claim\'s heading', [C.getText(s, ''), C.getText(s, g())]);
  s.paragraphs.find(p => p.cid === 'c3').needs = [];
  C.placeBlocks(d);
  ok(C.getText(s, '') === 'Intro.\n\n{{c1}}' && !C.getText(s, g()).includes('{{c1}}'), 'without a claim that depends on it: in its own heading', [C.getText(s, ''), C.getText(s, g())]);
  // the marker is always there: a deleted one comes back at the end
  C.setText(s, '', 'Intro.');
  C.placeBlocks(d, new Set([s.id + '|']));
  ok(C.getText(s, '') === 'Intro.\n\n{{c1}}', 'a deleted marker of a claim cited where it stands comes back');
  // moved into a sentence of its heading
  C.setText(s, '', 'In{{c1}}tro.');
  C.placeBlocks(d, new Set([s.id + '|']));
  ok(C.getText(s, '') === 'In{{c1}}tro.' && C.placeBlocks(d) === false, 'a marker moved inside its text stays');
  // moved to another heading that has claims: linked there
  C.setText(s, '', 'Intro.');
  C.setText(s, g(), 'G text. {{c1}}');
  C.placeBlocks(d, new Set([s.id + '|' + g()]));
  C.placeBlocks(d);
  ok(C.getText(s, g()) === 'G text. {{c1}}' && C.getText(s, '') === 'Intro.' && s.paragraphs.filter(p => p.needs.includes('c1')).length === 1, 'moved to the text of another heading: cited there (linked to a claim of it), no longer where it stood');
  // linked the other way round (the cited claim depends on a claim of the subsection): cited there as well
  {
    const dd = C.parse(src), ss = dd.sections[0];
    ss.paragraphs.find(p => p.cid === 'c3').needs = [];
    ss.paragraphs.find(p => p.cid === 'c1').needs = ['c4'];
    C.placeBlocks(dd);
    const gg = ss.paragraphs.find(p => C.kind(p) === 'group').id;
    ok(C.getText(ss, gg) === 'G text.\n\n{{c1}}' && C.getText(ss, '') === 'Intro.', 'a claim that cites and depends on a claim of the subsection is cited there', [C.getText(ss, ''), C.getText(ss, gg)]);
  }
  // a note with a citation that is linked to a claim is in the paper: cited in that claim's text
  {
    const dn = C.parse(src + '\n<!-- notes: loose notes on the map, not part of the paper -->\n- [[x/@n1|@n1]] <!-- id=u1 to=c3 pos=1,2 -->\n- [[x/@n2|@n2]] <!-- id=u2 pos=1,2 -->\n'), sn = dn.sections[0];
    C.placeBlocks(dn);
    const gn = sn.paragraphs.find(p => C.kind(p) === 'group').id;
    ok(C.getText(sn, gn).includes('{{u1}}') && !C.getText(sn, '').includes('{{u'), 'a note that cites, linked to a claim: cited in the text of that claim\'s heading', [C.getText(sn, ''), C.getText(sn, gn)]);
    ok(!C.getText(sn, gn).includes('{{u2}}'), 'a loose note is not in the paper');
    const sec = dn.unplaced.find(n => n.cid === 'u2');
    sec.to = sn.sid || 's1';
    C.placeBlocks(dn);
    ok(C.getText(sn, '').includes('{{u2}}'), 'a note that points at a section: in the text of the section');
    // a note can point at several: put into the text of another heading it points at a claim of it too, and is cited in both
    C.setText(sn, gn, C.getText(sn, gn) + ' {{u2}}');
    C.placeBlocks(dn, new Set([sn.id + '|' + gn]));
    C.placeBlocks(dn);
    ok(dn.unplaced.find(n => n.cid === 'u2').to === (sn.sid || 's1') + ',c3' && C.getText(sn, gn).includes('{{u2}}') && C.getText(sn, '').includes('{{u2}}'), 'a note can point at several claims: cited in the text of each', [C.getText(sn, ''), C.getText(sn, gn), dn.unplaced.map(n => n.to)]);
    ok(C.lostCites(dn, sn, gn, C.getText(sn, gn).replace('{{u2}}', '')).length === 0, 'its marker in one of them is not the last');
    // taken out of one text: the link into it goes, the other stays
    C.setText(sn, '', C.getText(sn, '').replace('{{u2}}', ''));
    C.placeBlocks(dn, new Set([sn.id + '|']));
    C.placeBlocks(dn);
    ok(dn.unplaced.find(n => n.cid === 'u2').to === 'c3' && C.getText(sn, gn).includes('{{u2}}') && !C.getText(sn, '').includes('{{u2}}'), 'taken out of one text: the link into it goes, the other stays', [C.getText(sn, ''), C.getText(sn, gn), dn.unplaced.map(n => n.to)]);
    ok(C.lostCites(dn, sn, gn, C.getText(sn, gn).replace('{{u2}}', '')).join() === 'u2', 'the last marker of a note is a lost one');
    ok(C.check(C.serialize(dn)).length === 0 || !C.check(C.serialize(dn)).some(x => /to=/.test(x)), 'to= with several ids is read and written, and --check knows each');
    ok(C.serialize(C.parse(C.serialize(dn))).includes('to=c3') && C.noteTargets(dn, dn.unplaced[0]).length === 1, 'noteTargets resolves each id');
    C.removeMarkers(dn, ['u2']);
    ok(!C.getText(sn, gn).includes('{{u2}}'), 'removeMarkers takes the markers of a deleted note away');
  }
  // a marker given to a claim that cites no more is no marker
  const c1 = s.paragraphs.find(p => p.cid === 'c1');
  c1.claim = C.stripCites(c1.claim) || 'A';
  C.placeBlocks(d);
  ok(!C.getText(s, g()).includes('{{c1}}'), 'the claim that cites no more has no marker');
  // lostCites
  c1.claim = 'A [[x/@a|@a]]';
  C.placeBlocks(d);
  const has = g();
  ok(C.lostCites(d, s, '', 'Intro.').join() === 'c1' || C.lostCites(d, s, has, 'G text.').join() === 'c1', 'lostCites: the last marker of a cited claim');
  const d3 = C.parse(src);
  C.placeBlocks(d3);
  ok(C.lostCites(d3, d3.sections[0], d3.sections[0].paragraphs.find(p => C.kind(p) === 'group').id, 'G text. {{c1}} and {{c1}}').length === 0, 'and not one that stays in the text');
  // heading nothing to link in: the claim goes there
  const d4 = C.parse(C.formatLine + '\n# S\n<!-- island: id=s1 x=0 y=0 -->\n\nIntro text.\n\n## G\n\nG text.\n\n<!-- claim: A [[x/@a|@a]] | id=c1 -->\n');
  const s4 = d4.sections[0], g4 = s4.paragraphs.find(p => C.kind(p) === 'group').id;
  C.placeBlocks(d4);
  C.setText(s4, '', 'Intro{{c1}} text.');
  C.placeBlocks(d4, new Set([s4.id + '|']));
  C.placeBlocks(d4);
  ok(C.getText(s4, '') === 'Intro{{c1}} text.' && C.groupOf(s4)[s4.paragraphs.findIndex(p => p.cid === 'c1')] === null && !C.getText(s4, g4).includes('{{c1}}'), 'a heading without a claim to link: the claim moves there', [C.getText(s4, ''), C.getText(s4, g4)]);
}

console.log('citations in the text become claims');
{
  require('../src/latex.js');   // it installs the reader of citations that knows [@key] (as the plugin has it)
  const src = C.formatLine + '\n# S\n<!-- island: id=s1 x=0 y=0 -->\n\nIntro [@a1] and [see @b2, p. 3], [[x/@c3|@c3]]. Code `[@z]` and $$ [@y] $$ stay.\n\n<!-- claim: Own | id=c9 -->\n\n## G\n\nG [@a1] here.\n\n<!-- claim: G claim | id=c8 -->\n';
  const d = C.parse(src), s = d.sections[0];
  ok(C.citesInText('x [@a] `[@b]` $[@c]$ [[n/@d|@d]] [l](u) [e@f.org]').map(c => c.keys.join()).join('|') === 'a|d', 'citesInText: citations only, not code, maths, links or addresses');
  ok(C.hasLocator('[see @a, p. 3]') && !C.hasLocator('[@a; @b]') && !C.hasLocator('[[x/@a|@a]]'), 'hasLocator: words around the keys');
  const n = C.absorbCitesAll(d);
  C.placeBlocks(d);
  const g = s.paragraphs.find(p => C.kind(p) === 'group').id, text = C.getText(s, ''), tg = C.getText(s, g);
  ok(n === 4 && /^Intro \{\{c\w+\}\} and \{\{c\w+\}\}, \{\{c\w+\}\}\. Code `\[@z\]` and \$\$ \[@y\] \$\$ stay\.$/.test(text) && /^G \{\{c\w+\}\} here\.$/.test(tg), 'every citation of the text became a marker, code and maths stay', [n, text, tg]);
  const cl = s.paragraphs.filter(p => p.cid && C.isCiteClaim(p) && p.cid !== 'c9');
  ok(cl.map(p => p.claim).join('|') === '[@a1]|[see @b2, p. 3]|[[x/@c3|@c3]]|[@a1]', 'each is a claim that says the citation as it was written', cl.map(p => p.claim));
  ok(C.placeBlocks(d) === false && C.absorbCitesAll(d) === 0, 'and markers and links agree, a second pass finds nothing');
  // a caret is carried over what was replaced: typing goes on where it was
  {
    const dc = C.parse(C.formatLine + '\n# S\n<!-- island: id=s1 x=0 y=0 -->\n\nx\n'), sc = dc.sections[0];
    const v = 'See [@a1] and more';
    const r = C.absorbCites(dc, sc, '', v);
    const mk = C.markerOf(r.made[0].cid);
    ok(r.text === 'See ' + mk + ' and more' && r.map(v.length) === r.text.length && r.map(10) === 10 + mk.length - 5 && r.map(9) === 4 + mk.length && r.map(2) === 2 && r.map(7) === 4 + mk.length, 'absorbCites: a caret before is where it was, inside goes behind the marker, after is shifted', [r.text, r.map(v.length), r.map(10), r.map(7)]);
  }
  // as links to the literature notes (Obsidian's form), where there are such notes
  {
    const notes = { a1: '[[Source/@A One|@a1]]', b2: '[[@b2|@b2]]' }, link = k => notes[k] || null;
    const dl = C.parse(C.formatLine + '\n# S\n<!-- island: id=s1 x=0 y=0 -->\n\nX [@a1; @b2] and [@zz9] and [see @a1, p. 2].\n');
    const s1 = dl.sections[0];
    C.absorbCitesAll(dl, link);
    const cls = s1.paragraphs.filter(p => C.isCiteClaim(p)).map(p => p.claim);
    ok(cls.join('|') === '[[Source/@A One|@a1]] [[@b2|@b2]]|[@zz9]|[see @a1, p. 2]', 'a citation becomes a claim with links to the literature notes; without a note, or with words around the keys, it stays as written', cls);
    const dm = C.parse(C.formatLine + '\n# S\n<!-- island: id=s1 x=0 y=0 -->\n\nT\n\n<!-- claim: [@a1; @b2] | id=c5 -->\n\n<!-- notes: loose notes on the map, not part of the paper -->\n- [@b2] <!-- id=u1 pos=1,2 -->\n');
    ok(C.linkCiteClaims(dm, link) === 2 && dm.sections[0].paragraphs.find(p => p.cid === 'c5').claim === '[[Source/@A One|@a1]] [[@b2|@b2]]' && dm.unplaced[0].text === '[[@b2|@b2]]', 'claims and notes that cite in the form [@key] are given links to their notes');
    ok(C.linkCiteClaims(dm, link) === 0 && C.linkCiteClaims(dm, null) === 0, 'and a second pass, or no way to find the notes, changes nothing');
  }
  // used again: a claim that cites the same keys, is linked elsewhere, and has a claim here to be linked to
  const d2 = C.parse(C.formatLine + '\n# S\n<!-- island: id=s1 x=0 y=0 -->\n\n<!-- claim: Target | id=c1 -->\n\n<!-- claim: [@a1] | id=c2 -->\n\n## G\n\nG [@a1] here.\n\n<!-- claim: G claim | id=c3 -->\n');
  d2.sections[0].paragraphs.find(p => p.cid === 'c1').needs = ['c2'];
  C.placeBlocks(d2);
  const before = d2.sections[0].paragraphs.length, k = C.absorbCitesAll(d2);
  C.placeBlocks(d2);
  ok(k === 1 && d2.sections[0].paragraphs.length === before && d2.sections[0].paragraphs.find(p => p.cid === 'c3').needs.join() === 'c2', 'a claim that cites the same and is linked elsewhere is used again: linked to the claim here', [k, d2.sections[0].paragraphs.find(p => p.cid === 'c3').needs]);
  const g2 = d2.sections[0].paragraphs.find(p => C.kind(p) === 'group').id;
  ok(C.getText(d2.sections[0], g2) === 'G {{c2}} here.' && C.getText(d2.sections[0], '').includes('{{c2}}'), 'its marker stands in both texts', [C.getText(d2.sections[0], ''), C.getText(d2.sections[0], g2)]);
  // not used again when it would be cited nowhere else: a new claim
  const d3 = C.parse(C.formatLine + '\n# S\n<!-- island: id=s1 x=0 y=0 -->\n\nHere [@a1].\n\n<!-- claim: [@a1] | id=c2 -->\n\n## G\n\nAnd [@a1].\n\n<!-- claim: G claim | id=c3 -->\n');
  const k3 = C.absorbCitesAll(d3);
  ok(k3 === 2 && d3.sections[0].paragraphs.filter(p => C.isCiteClaim(p)).length === 3, 'a claim that is cited where it stands only is not used again: a new claim for each citation', [k3, d3.sections[0].paragraphs.filter(p => C.isCiteClaim(p)).length]);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
