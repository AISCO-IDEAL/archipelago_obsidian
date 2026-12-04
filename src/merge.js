// Archipelago: what is typed in the open document is merged into the file that changed under it, the way Obsidian's editor
// does it (diff-match-patch): the patch from the text we last had on disk to ours is applied to the new file. The sync tool
// (LiveSync) has already merged between devices; this only carries over what was typed since the last write.
// Obsidian itself drops what a patch could not be applied to without a word. Here the pieces that were not applied are
// counted, and the caller falls back to the line merge in core.js (and, when that cannot decide either, a question).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'), require('./vendor/diff-match-patch.js'));
  else root.Merge = factory(root.Core, root.Dmp);
}(typeof self !== 'undefined' ? self : this, function (C, DMP) {
  'use strict';
  const dmp = new DMP();
  // Obsidian's settings
  dmp.Match_Threshold = 0.5; dmp.Match_Distance = 1000; dmp.Patch_DeleteThreshold = 0.5; dmp.Patch_Margin = 4; dmp.Match_MaxBits = 32;
  dmp.Diff_Timeout = 1;

  /** Apply what changed from `base` to `ours` onto `theirs`. `lost` is how many pieces of the patch found no place:
   *  when it is not 0, `text` lacks something of ours and must not be taken as it is. */
  function three(base, ours, theirs) {
    const diffs = dmp.diff_main(base, ours, true);
    dmp.diff_cleanupSemantic(diffs); dmp.diff_cleanupEfficiency(diffs);
    const [text, applied] = dmp.patch_apply(dmp.patch_make(base, diffs), theirs);
    return { text, lost: applied.filter(a => !a).length };
  }

  /** What was typed (`ours`, grown from `saved`) and the file that changed (`disk`), in one text. The line merge of core.js is
   *  exact where it can decide (other lines, other words), so it goes first and is taken as it is. Where it would ask (the same
   *  words, the same place of a line) the patch decides, as in Obsidian. A patch may fit in the wrong place when the text moved a
   *  lot: one with a piece that found no place, or that puts a paragraph in twice or loses one (sane), is not taken; then it is
   *  asked. (0.5.2 checked the line merge the same way: in the simulation with LiveSync's own merge that asked several times as
   *  often and kept no more text from coming twice: what doubles there is LiveSync's line merge.)
   *  Returns { how: 'lines' | 'patch', text } or { how: 'asked', segments, eol, conflicts, lost }. */
  function reconcile(saved, ours, disk) {
    const r = C.mergeDocs(saved, ours, disk, saved);
    if (!r.conflicts) return { how: 'lines', text: r.text };
    const m = three(saved, ours, disk);
    if (!m.lost && sane(saved, ours, disk, m.text)) return { how: 'patch', text: m.text };
    return { how: 'asked', segments: r.segments, eol: r.eol, conflicts: r.conflicts, lost: m.lost };
  }

  /** Whether a merged text is one that a merge of these two sides can give: no paragraph more often than either side has it (a hunk
   *  put in twice), and none gone that all three have (a paragraph lost in the shuffle). Paragraphs: the blocks between blank lines. */
  function sane(saved, ours, disk, text) {
    const s = count(saved), o = count(ours), d = count(disk), r = count(text);
    for (const [k, n] of r) if (n > Math.max(o.get(k) || 0, d.get(k) || 0)) return false;
    for (const [k, n] of s) if (o.has(k) && d.has(k) && (r.get(k) || 0) < Math.min(n, o.get(k), d.get(k))) return false;
    return true;
  }
  /** The paragraphs of a text (blocks between blank lines, trimmed, 25 characters or more) and how often each comes. */
  function count(t) { const m = new Map(); for (const c of String(t).split(/\r?\n[ \t]*\r?\n/)) { const k = c.trim(); if (k.length >= 25) m.set(k, (m.get(k) || 0) + 1); } return m; }

  /** What a write of this device brought into the file: each piece of text it put in, with as much of the text around it as makes it
   *  at least 24 characters and not a piece of `before` (the file it was written over). A piece stays a piece of the file when
   *  someone types elsewhere in its paragraph, so it tells whether a later file has seen the write. At most 20 pieces. */
  function own(before, text) {
    const diffs = dmp.diff_main(before, text, false);
    dmp.diff_cleanupSemantic(diffs);
    const out = [];
    let at = 0;
    for (const [op, s] of diffs) {
      if (op === -1) continue;
      if (op === 1 && out.length < 20) {
        let a = at, b = at + s.length;
        while ((b - a < 24 || before.includes(text.slice(a, b))) && (a > 0 || b < text.length) && b - a < 400) { a = Math.max(0, a - 8); b = Math.min(text.length, b + 8); }
        const piece = text.slice(a, b);
        if (piece.length >= 24 && !before.includes(piece)) out.push(piece);
      }
      at += s.length;
    }
    return out;
  }

  // staleBase is not used by the plugin. It would keep what a view wrote when a file arrives that never saw it, but it also undoes a
  // version restored on purpose (from a backup, by hand) while the document is open elsewhere: the open views write theirs back.
  // test/sync-sim.js measures it ("0.5.1+guard").
  /** A file that changed under us may have been written by a device that never saw our last writes: one that was offline, one whose
   *  sync lagged, one that merged over an older version. Taking it as it is (nothing typed here since the write) or merging over our
   *  last write would then drop what we wrote, without a word. Our writes tell it: each put pieces of text in (`own`). The file has
   *  seen the newest write of which it holds a piece; the pieces of the writes after it that the file lacks and that we still hold
   *  were never seen there. Then the merge has to start from the text the first of those writes was made over.
   *  `writes`: oldest first, { before, own } (own: [] for a write that only stored how this version reads the file).
   *  Returns { base, missing } or null when the file has seen all we wrote. What the other side deleted of ours after seeing it
   *  stays deleted: that write is seen, through it or through a later one. */
  function staleBase(writes, ours, disk) {
    let seen = -1;
    for (let i = writes.length - 1; i >= 0 && seen < 0; i--) if (writes[i].own.some(k => disk.includes(k))) seen = i;
    let first = -1, missing = 0;
    for (let i = seen + 1; i < writes.length; i++) {
      const lost = writes[i].own.filter(k => ours.includes(k) && !disk.includes(k)).length;
      if (lost && first < 0) first = i;
      missing += lost;
    }
    return first < 0 ? null : { base: writes[first].before, missing };
  }
  return { three, reconcile, sane, own, staleBase };
}));
