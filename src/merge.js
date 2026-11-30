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
   *  exact where it can decide (other lines, other words), so it goes first. Where it would ask (the same words, the same
   *  place of a line) the patch decides, as in Obsidian: a patch that fits anywhere may fit in the wrong place when the text
   *  moved a lot, the line merge never does. A patch with a piece that found no place is not taken; then it is asked.
   *  Returns { how: 'lines' | 'patch', text } or { how: 'asked', segments, eol, conflicts, lost }. */
  function reconcile(saved, ours, disk) {
    const r = C.mergeDocs(saved, ours, disk, saved);
    if (!r.conflicts) return { how: 'lines', text: r.text };
    const m = three(saved, ours, disk);
    if (!m.lost) return { how: 'patch', text: m.text };
    return { how: 'asked', segments: r.segments, eol: r.eol, conflicts: r.conflicts, lost: m.lost };
  }
  return { three, reconcile };
}));
