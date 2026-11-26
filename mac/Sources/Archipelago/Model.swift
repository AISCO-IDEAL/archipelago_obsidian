import Foundation

/// `group` is a subsection heading (`##` to `#####`), `groupEnd` an `<!-- endgroup -->` marker that closes one early.
/// The structural helpers below mirror src/core.js line by line (they run every frame, so they are not bridged);
/// everything else about the document goes through the common core (JSCore.swift).
enum BlockKind { case prose, figure, table, equation, group, groupEnd }

/// One paragraph: a one-line claim plus its prose. Original raw lines are kept
/// so that untouched parts serialize byte-for-byte identical.
struct Paragraph: Identifiable, Equatable {
    var id = UUID()
    var claim = ""
    var cid = ""
    var needs: [String] = []
    /// Canvas position, used only by figure/table/equation blocks (mini-islands).
    var pos: CGPoint? = nil
    /// Width of a block mini-island, nil = default.
    var w: CGFloat? = nil
    var text = ""
    var orig = Meta()
    var origClaimLine: String? = nil
    /// Blank lines that followed the paragraph in the source.
    var trailing: [String] = [""]
    /// In-memory only: a new block still waiting to follow the first claim linked to it.
    var autoPlace = false

    struct Meta: Equatable { var claim = "", cid = "", needs: [String] = [], pos: CGPoint? = nil, w: CGFloat? = nil }
    var meta: Meta { Meta(claim: claim, cid: cid, needs: needs, pos: pos, w: w) }

    var kind: BlockKind {
        let t = Markdown.trimmed(text)
        if Markdown.isGroupHeading(t) { return .group }
        if Markdown.isEndMarker(t) { return .groupEnd }
        if t.hasPrefix("![") { return .figure }
        if t.hasPrefix("$$") { return .equation }
        if t.hasPrefix("|") { return .table }
        return .prose
    }
    /// Figure, table or equation (a free-floating mini-island on the map).
    var isBlock: Bool { [.figure, .table, .equation].contains(kind) }
    /// Subsection heading or end marker: structure only, no card.
    var isMarker: Bool { kind == .group || kind == .groupEnd }
    /// A paragraph of the text of a heading: prose that belongs to no claim (one text field per heading in Prose).
    var isText: Bool { kind == .prose && claim.isEmpty && cid.isEmpty && !Markdown.trimmed(text).isEmpty }
    /// A claim card on the map.
    var isCard: Bool { kind == .prose && !isText }
    /// 2 to 5 for a subsection heading or the end marker that closes that level, nil otherwise.
    var level: Int? {
        let t = Markdown.trimmed(text)
        if Markdown.isGroupHeading(t) { return t.prefix(while: { $0 == "#" }).count }
        return Markdown.endMarkerLevel(t)
    }

    /// Title of a subsection heading (the level is kept when it is renamed).
    var groupName: String {
        get { Markdown.trimmed(String(Markdown.trimmed(text).drop(while: { $0 == "#" }))) }
        set { text = String(repeating: "#", count: level ?? 2) + " " + Markdown.oneLine(newValue) }
    }

    /// (caption, path) of a `![caption](path)` block.
    var figure: (caption: String, path: String)? {
        let t = Markdown.trimmed(text)
        guard t.hasPrefix("!["), let mid = t.range(of: "]("), t.hasSuffix(")") else { return nil }
        return (String(t[t.index(t.startIndex, offsetBy: 2)..<mid.lowerBound]),
                String(t[mid.upperBound..<t.index(before: t.endIndex)]))
    }
    var tableRows: [[String]] {
        text.components(separatedBy: "\n").map(Markdown.trimmed)
            .filter { $0.hasPrefix("|") && !($0.contains("-") && $0.allSatisfy { "|-: ".contains($0) }) }
            .map { $0.split(separator: "|", omittingEmptySubsequences: false).dropFirst().dropLast().map { Markdown.trimmed(String($0)) } }
    }
    var equation: String {
        Markdown.trimmed(text.replacingOccurrences(of: "$$", with: ""))
    }
}

struct DocSection: Identifiable, Equatable {
    var id = UUID()
    var title: String
    var synopsis: String
    var island: CGPoint?
    var origTitle: String
    var origSynopsis: String
    var origIsland: CGPoint?
    /// Heading line, synopsis/island comments and blank lines before the first paragraph.
    var headerLines: [String]
    var paragraphs: [Paragraph]
    /// Stable id (`s3`), stored in the island comment. Notes link to it.
    var sid = ""
    var origSid = ""
}

extension DocSection {
    /// For each paragraph, the innermost subsection heading it is in (nil outside any). A heading is in itself.
    var groupOf: [UUID?] { pathOf.map(\.last) }

    /// For each paragraph, the headings it is in, outermost first (a heading is in its own path).
    var pathOf: [[UUID]] {
        var r: [[UUID]] = [], st: [(id: UUID, level: Int)] = []
        for p in paragraphs {
            if p.kind == .group, let l = p.level { while let t = st.last, t.level >= l { st.removeLast() }; st.append((p.id, l)) }
            else if p.kind == .groupEnd, let l = p.level { while let t = st.last, t.level >= l { st.removeLast() } }
            r.append(st.map(\.id))
        }
        return r
    }

    /// The innermost subsection an item inserted at index `i` falls into.
    func group(at i: Int) -> UUID? {
        var st: [(id: UUID, level: Int)] = []
        for p in paragraphs.prefix(i) {
            if p.kind == .group, let l = p.level { while let t = st.last, t.level >= l { st.removeLast() }; st.append((p.id, l)) }
            else if p.kind == .groupEnd, let l = p.level { while let t = st.last, t.level >= l { st.removeLast() } }
        }
        return st.last?.id
    }

    /// Index just past the last member of subsection `g`, with what is nested in it.
    func endOfGroup(_ g: UUID) -> Int? {
        guard var i = paragraphs.firstIndex(where: { $0.id == g }), let l = paragraphs[i].level else { return nil }
        i += 1
        while i < paragraphs.count, !(paragraphs[i].isMarker && (paragraphs[i].level ?? 0) <= l) { i += 1 }
        return i
    }

    /// The text of heading `gid` (nil = the section itself): its text paragraphs, a blank line between them.
    func text(of gid: UUID?) -> String {
        let of = groupOf
        return paragraphs.indices.filter { paragraphs[$0].isText && of[$0] == gid }.map { paragraphs[$0].text }.joined(separator: "\n\n")
    }

    /// Write the text of heading `gid`: existing paragraphs are reused in order, more go after the last, surplus ones go.
    mutating func setText(of gid: UUID?, _ value: String) {
        let want = value.components(separatedBy: "\n").split(whereSeparator: { Markdown.trimmed($0).isEmpty })
            .map { $0.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        let of = groupOf
        let at = paragraphs.indices.filter { paragraphs[$0].isText && of[$0] == gid }
        let ids = at.map { paragraphs[$0].id }
        if want.count == at.count && zip(want, at).allSatisfy({ $0 == paragraphs[$1].text }) { return }
        let n = min(want.count, at.count)
        for i in 0..<n { paragraphs[at[i]].text = want[i] }
        paragraphs.removeAll { ids.dropFirst(n).contains($0.id) }
        if want.count > n {
            let after = n > 0 ? (paragraphs.firstIndex { $0.id == ids[n - 1] }! + 1)
                              : (gid.flatMap { g in paragraphs.firstIndex { $0.id == g }.map { $0 + 1 } } ?? 0)
            paragraphs.insert(contentsOf: want[n...].map { Paragraph(text: $0) }, at: after)
        }
    }

    /// Drop end markers that close nothing, are last, or sit right before a marker that closes the same or more.
    mutating func normalizeGroups() {
        var out: [Paragraph] = [], st: [Int] = []
        for (k, p) in paragraphs.enumerated() {
            if p.kind == .group, let l = p.level { while let t = st.last, t >= l { st.removeLast() }; st.append(l) }
            if p.kind == .groupEnd, let l = p.level {
                let next = k + 1 < paragraphs.count ? paragraphs[k + 1] : nil
                if !st.contains(where: { $0 >= l }) || next == nil || (next!.isMarker && (next!.level ?? 0) <= l) { continue }
                while let t = st.last, t >= l { st.removeLast() }
            }
            out.append(p)
        }
        if out.map(\.id) != paragraphs.map(\.id) { paragraphs = out }
    }
}

/// A claim on open water: in no section, excluded from Prose.
struct Idea: Identifiable, Equatable {
    var id = UUID()
    var cid: String
    var text: String
    var pos: CGPoint
    /// Optional link to a section (`s3`) or claim/block (`c40`) id, "" = floats free.
    var to = ""
}

struct PaperDoc: Equatable {
    var title = ""
    var thesis = ""
    var origTitle = ""
    var origThesis = ""
    var unplaced: [Idea] = []
    var origUnplaced: [Idea] = []
    /// Front matter lines including both `---` delimiters, nil if absent.
    var frontLines: [String]? = nil
    /// Line range of an old-format `unplaced:` block inside frontLines. The writer drops it and
    /// writes the notes at the end instead.
    var unplacedRange: Range<Int>? = nil
    /// The trailing notes block as read (marker line to end of file), nil if absent.
    var notesLines: [String]? = nil
    /// Anything between the front matter and the first `# ` heading.
    var preamble: [String] = []
    var sections: [DocSection] = []
    /// As read: line ending, byte order mark, and the format line (kept as it is).
    var eol = "\n"
    var bom = false
    var formatLine: String? = nil
}

enum Markdown {
    static func trimmed(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }

    static func isHeading(_ l: String) -> Bool { l.hasPrefix("# ") || trimmed(l) == "#" }

    /// `##` to `#####`: a subsection heading (single line).
    static func isGroupHeading(_ l: String) -> Bool { !l.contains("\n") && l.range(of: #"^#{2,5}(?:[ \t].*)?$"#, options: .regularExpression) != nil }
    static let endGroup = "<!-- endgroup -->"
    /// `<!-- endgroup -->` closes a level-2 subsection, `<!-- endgroup ### -->` a level-3 one, …
    static func endMarker(_ level: Int) -> String { level <= 2 ? endGroup : "<!-- endgroup \(String(repeating: "#", count: level)) -->" }
    static func endMarkerLevel(_ t: String) -> Int? {
        guard !t.contains("\n"), let r = t.range(of: #"^<!--\s*endgroup(?:\s+(#{2,5}))?\s*-->$"#, options: .regularExpression) else { return nil }
        let hashes = t[r].filter { $0 == "#" }.count
        return hashes == 0 ? 2 : hashes
    }
    static func isEndMarker(_ t: String) -> Bool { endMarkerLevel(trimmed(t)) != nil }

    static func oneLine(_ s: String) -> String {
        s.replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "-->", with: "->")
    }

    // MARK: The common core (src/core.js via JavaScriptCore): the same reader and writer as the Obsidian plugin

    @MainActor static func parse(_ text: String) -> PaperDoc {
        guard let v = try? JSCore.shared.call("Core", "parse", [text]), let d = JSCore.shared.fromJS(v) as? [String: Any] else { return PaperDoc() }
        return PaperDoc(js: d)
    }

    @MainActor static func serialize(_ d: PaperDoc) -> String {
        (try? JSCore.shared.call("Core", "serialize", [d.js]).toString()) ?? ""
    }

    /// Repair breakage that has one obvious reading, never content. Returns one line per fix.
    @MainActor static func repair(_ d: inout PaperDoc) -> [String] {
        withJSDoc(&d) { obj in (try? JSCore.shared.ctx.objectForKeyedSubscript("Core").invokeMethod("repair", withArguments: [obj]).toArray() as? [String]) ?? [] } ?? []
    }

    /// As the plugin does when it opens a document (ui.js `adopt`): repair, drop links to ids that are gone, and bring the text into
    /// the form of one text per heading (claims keep no prose of their own).
    @MainActor static func prepare(_ d: inout PaperDoc) {
        withJSDoc(&d) { obj in
            let core = JSCore.shared.ctx.objectForKeyedSubscript("Core")!
            for f in ["repair", "dropDangling", "normalizeText"] { _ = core.invokeMethod(f, withArguments: [obj]) }
        }
    }

    /// Problems worth fixing by hand (malformed comments, duplicate or dangling ids, …).
    @MainActor static func check(_ text: String) -> [String] {
        (try? JSCore.shared.call("Core", "check", [text]).toArray() as? [String]) ?? ["the common core did not load: " + (JSCore.shared.loadError ?? "?")]
    }
}

extension PaperDoc {
    /// Give every section, claim, block and note an id: `s`/`c`/`u` plus the smallest unused integer.
    @MainActor mutating func assignIDs() {
        withJSDoc(&self) { obj in _ = JSCore.shared.ctx.objectForKeyedSubscript("Core").invokeMethod("assignIDs", withArguments: [obj]) }
    }
}
