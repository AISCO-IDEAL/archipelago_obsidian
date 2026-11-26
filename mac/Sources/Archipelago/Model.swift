import Foundation

/// `group` is a `## Name` heading that opens a claim group, `groupEnd` the `<!-- endgroup -->`
/// marker that closes one early (so ungrouped claims can follow a group).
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
        if t == Markdown.endGroup { return .groupEnd }
        if t.hasPrefix("![") { return .figure }
        if t.hasPrefix("$$") { return .equation }
        if t.hasPrefix("|") { return .table }
        return .prose
    }
    /// Figure, table or equation (a free-floating mini-island on the map).
    var isBlock: Bool { [.figure, .table, .equation].contains(kind) }
    /// Group heading or group end: structure only, no card.
    var isMarker: Bool { kind == .group || kind == .groupEnd }
    /// A claim card that stacks inside its island.
    var isCard: Bool { kind == .prose }

    /// Name of a `## Name` group heading.
    var groupName: String {
        get { Markdown.trimmed(String(Markdown.trimmed(text).dropFirst(2))) }
        set { text = "## " + Markdown.oneLine(newValue) }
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
    /// For each paragraph, the id of the group heading it belongs to (nil outside any group).
    /// A heading belongs to its own group, an end marker to none.
    var groupOf: [UUID?] {
        var r: [UUID?] = [], g: UUID? = nil
        for p in paragraphs {
            if p.kind == .group { g = p.id } else if p.kind == .groupEnd { g = nil }
            r.append(g)
        }
        return r
    }

    /// The group an item inserted at index `i` falls into.
    func group(at i: Int) -> UUID? { i == 0 ? nil : paragraphs[i - 1].kind == .groupEnd ? nil : groupOf[i - 1] }

    /// Index just past the last member of group `g` (its closing marker, the next heading or the end).
    func endOfGroup(_ g: UUID) -> Int? {
        guard var i = paragraphs.firstIndex(where: { $0.id == g }) else { return nil }
        i += 1
        while i < paragraphs.count, !paragraphs[i].isMarker { i += 1 }
        return i
    }

    /// Drop end markers that close nothing or sit right before another marker or the section end.
    mutating func normalizeGroups() {
        var out: [Paragraph] = [], g: UUID? = nil
        for (k, p) in paragraphs.enumerated() {
            if p.kind == .group { g = p.id }
            if p.kind == .groupEnd {
                if g == nil || k + 1 == paragraphs.count || paragraphs[k + 1].isMarker { continue }
                g = nil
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
}

enum Markdown {
    static func trimmed(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }

    static func isHeading(_ l: String) -> Bool { l.hasPrefix("# ") || trimmed(l) == "#" }

    /// `## Name`: a claim group inside a section (single line).
    static func isGroupHeading(_ l: String) -> Bool { !l.contains("\n") && (l.hasPrefix("## ") || trimmed(l) == "##") }
    static let endGroup = "<!-- endgroup -->"
    /// Lines that always form a paragraph of their own.
    static func isMarkerLine(_ l: String) -> Bool { isGroupHeading(l) || trimmed(l) == endGroup }

    /// Value of `<!-- key: value -->`, or nil.
    static func comment(_ line: String, _ key: String) -> String? {
        let t = trimmed(line)
        guard t.hasPrefix("<!--"), t.hasSuffix("-->"), t.count >= 7 else { return nil }
        let inner = trimmed(String(t.dropFirst(4).dropLast(3)))
        guard inner.hasPrefix(key + ":") else { return nil }
        return trimmed(String(inner.dropFirst(key.count + 1)))
    }

    /// `k=v k2=v2` tokens, or nil if any token is not of that form.
    static func tokens(_ s: String) -> [String: String]? {
        var r: [String: String] = [:]
        for t in s.split(separator: " ") {
            guard let eq = t.firstIndex(of: "="), eq != t.startIndex else { return nil }
            r[String(t[..<eq])] = String(t[t.index(after: eq)...])
        }
        return r.isEmpty ? nil : r
    }

    static func point(_ s: String?) -> CGPoint? {
        guard let p = s?.split(separator: ","), p.count == 2, let x = Double(p[0]), let y = Double(p[1]) else { return nil }
        return CGPoint(x: x, y: y)
    }

    static let metaKeys: Set<String> = ["id", "needs", "pos", "w"]

    /// Split `text | id=c3 needs=c1,c2 pos=10,20` into text and metadata.
    static func claimMeta(_ s: String) -> Paragraph.Meta {
        // The leading space lets an empty claim (`| id=c3`) find its bar too.
        let s = " " + s
        guard let bar = s.range(of: " | ", options: .backwards),
              let kv = tokens(String(s[bar.upperBound...])),
              Set(kv.keys).isSubset(of: metaKeys) else { return .init(claim: trimmed(s)) }
        return meta(trimmed(String(s[..<bar.lowerBound])), kv)
    }

    static func meta(_ claim: String, _ kv: [String: String]) -> Paragraph.Meta {
        .init(claim: claim, cid: kv["id"] ?? "", needs: (kv["needs"] ?? "").split(separator: ",").map(String.init),
              pos: point(kv["pos"]), w: kv["w"].flatMap(Double.init).map { CGFloat($0) })
    }

    static func claimLine(_ m: Paragraph.Meta) -> String {
        var meta: [String] = []
        if !m.cid.isEmpty { meta.append("id=" + m.cid) }
        if !m.needs.isEmpty { meta.append("needs=" + m.needs.joined(separator: ",")) }
        if let p = m.pos { meta.append("pos=\(Int(p.x.rounded())),\(Int(p.y.rounded()))") }
        if let w = m.w { meta.append("w=\(Int(w.rounded()))") }
        let parts = (m.claim.isEmpty ? [] : [oneLine(m.claim)]) + (meta.isEmpty ? [] : ["|"] + meta)
        return "<!-- claim:" + parts.map { " " + $0 }.joined() + " -->"
    }

    /// The `k=v` pairs of one metadata segment of a claim comment (metaKeys only, in order), or nil.
    static func metaPairs(_ seg: String) -> [(String, String)]? {
        var r: [(String, String)] = []
        for t in trimmed(seg).split(separator: " ") {
            guard let eq = t.firstIndex(of: "="), eq != t.startIndex, metaKeys.contains(String(t[..<eq])) else { return nil }
            r.append((String(t[..<eq]), String(t[t.index(after: eq)...])))
        }
        return r.isEmpty ? nil : r
    }

    /// A claim comment's text and its trailing metadata segments (normally one).
    static func claimParts(_ c: String) -> (text: String, groups: [[(String, String)]]) {
        var segs = c.components(separatedBy: "|"), groups: [[(String, String)]] = []
        while segs.count > 1, let m = metaPairs(segs.last!) {
            groups.insert(m, at: 0)
            segs.removeLast()
        }
        return (trimmed(segs.joined(separator: "|")), groups)
    }

    // MARK: Format line and notes

    /// Written right after the front matter so a reader (or an LLM) learns the comment syntax. Never parsed.
    static let formatLine = "<!-- archipelago v1: `# ` heading = section, island = its map position (id=s*). "
        + "claim = one-line summary card of the paragraph below it (id=c*), needs = ids it depends on, "
        + "pos/w = floating figure/table/equation card on the map, `## ` = claim group. "
        + "Notes at the end = loose notes on the map, not in the paper (id=u*), to = section or claim a note points at. -->"
    static func isFormatLine(_ l: String) -> Bool { trimmed(l).hasPrefix("<!-- archipelago v") }

    /// Starts the notes block at the end of the file. Everything after it is notes.
    static let notesMarker = "<!-- notes: loose notes on the map, not part of the paper -->"

    /// `- text <!-- id=u1 to=c3 pos=10,20 -->`: one note of the notes block. A bare `- text` is a note too.
    static func noteItem(_ line: String) -> Idea? {
        let t = trimmed(line)
        guard t.hasPrefix("- ") else { return nil }
        var text = String(t.dropFirst(2)), kv: [String: String] = [:]
        if t.hasSuffix("-->"), let open = text.range(of: "<!--", options: .backwards),
           let m = tokens(trimmed(String(text[open.upperBound...].dropLast(3)))) {
            kv = m
            text = String(text[..<open.lowerBound])
            if text.hasSuffix(" ") { text.removeLast() }   // only the separator, so the text keeps its own spaces
        } else {
            text = trimmed(text)
        }
        return Idea(cid: kv["id"] ?? "", text: text, pos: point(kv["pos"]) ?? .zero, to: kv["to"] ?? "")
    }

    static func noteLine(_ n: Idea) -> String {
        var meta: [String] = []
        if !n.cid.isEmpty { meta.append("id=" + n.cid) }
        if !n.to.isEmpty { meta.append("to=" + n.to) }
        meta.append("pos=\(Int(n.pos.x.rounded())),\(Int(n.pos.y.rounded()))")
        return (["-"] + (n.text.isEmpty ? [] : [oneLine(n.text)]) + ["<!--"] + meta + ["-->"]).joined(separator: " ")
    }

    static func islandLine(_ sid: String, _ p: CGPoint?) -> String? {
        var kv: [String] = []
        if !sid.isEmpty { kv.append("id=" + sid) }
        if let p { kv += ["x=\(Int(p.x.rounded()))", "y=\(Int(p.y.rounded()))"] }
        return kv.isEmpty ? nil : "<!-- island: " + kv.joined(separator: " ") + " -->"
    }

    static func keyValue(_ line: String) -> (String, String)? {
        guard let r = line.range(of: ":") else { return nil }
        let k = trimmed(String(line[..<r.lowerBound]))
        var v = trimmed(String(line[r.upperBound...]))
        if v.count >= 2, (v.hasPrefix("\"") && v.hasSuffix("\"")) || (v.hasPrefix("'") && v.hasSuffix("'")) {
            v = String(v.dropFirst().dropLast()).replacingOccurrences(of: "\\\"", with: "\"")
        }
        return (k, v)
    }

    static func yamlValue(_ v: String) -> String {
        let needsQuote = v.contains(": ") || v.contains("#") || v.hasPrefix("\"") || v.hasPrefix("'")
            || v.hasPrefix("[") || v.hasPrefix("{") || v.hasPrefix("-")
        return needsQuote ? "\"" + v.replacingOccurrences(of: "\"", with: "\\\"") + "\"" : v
    }
    static func yamlLine(_ k: String, _ v: String) -> String { "\(k): \(yamlValue(v))" }

    static func oneLine(_ s: String) -> String {
        s.replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "-->", with: "->")
    }

    // MARK: Parse

    static func parse(_ text: String) -> PaperDoc {
        let lines = text.components(separatedBy: "\n")
        var d = PaperDoc()
        var i = 0
        if lines.count > 1, trimmed(lines[0]) == "---",
           let end = lines[1...].firstIndex(where: { trimmed($0) == "---" }) {
            let fl = Array(lines[0...end])
            d.frontLines = fl
            var k = 1
            while k < fl.count - 1 {
                let l = fl[k]
                if !l.hasPrefix(" "), let (key, v) = keyValue(l) {
                    if key == "title" { d.title = v }
                    if key == "thesis" { d.thesis = v }
                    if key == "unplaced" {
                        var j = k + 1
                        var items: [[String: String]] = []
                        while j < fl.count - 1, fl[j].hasPrefix(" ") || fl[j].hasPrefix("-") || trimmed(fl[j]).isEmpty {
                            var t = trimmed(fl[j])
                            if t.hasPrefix("- ") { items.append([:]); t = String(t.dropFirst(2)) }
                            if let (ik, iv) = keyValue(t), !items.isEmpty { items[items.count - 1][ik] = iv }
                            j += 1
                        }
                        d.unplaced = items.map {
                            Idea(cid: $0["id"] ?? "", text: $0["text"] ?? "",
                                 pos: CGPoint(x: Double($0["x"] ?? "") ?? 0, y: Double($0["y"] ?? "") ?? 0), to: $0["to"] ?? "")
                        }
                        d.unplacedRange = k..<j
                        k = j
                        continue
                    }
                }
                k += 1
            }
            d.origTitle = d.title
            d.origThesis = d.thesis
            i = end + 1
        }
        // The notes block runs from its marker to the end of the file.
        var body = Array(lines[i...])
        var fence = false
        for k in body.indices {
            if body[k].hasPrefix("```") { fence.toggle() }
            if !fence, comment(body[k], "notes") != nil {
                d.notesLines = Array(body[k...])
                d.unplaced += body[(k + 1)...].compactMap(noteItem)
                body = Array(body[..<k])
                break
            }
        }
        d.origUnplaced = d.unplaced
        var chunks: [[String]] = []
        var current: [String] = []
        var seenHeading = false
        var inFence = false
        for l in body {
            if l.hasPrefix("```") { inFence.toggle() }
            if !inFence && isHeading(l) {
                if seenHeading { chunks.append(current) } else { d.preamble = current }
                current = [l]
                seenHeading = true
            } else {
                current.append(l)
            }
        }
        if seenHeading { chunks.append(current) } else { d.preamble = current }
        if let k = d.preamble.firstIndex(where: isFormatLine) { d.preamble.remove(at: k) }
        d.sections = chunks.map(parseSection)
        return d
    }

    static func parseSection(_ ls: [String]) -> DocSection {
        let title = trimmed(String(ls[0].dropFirst(1)))
        var j = 1
        var syn = ""
        var island: CGPoint? = nil
        var sid = ""
        while j < ls.count {
            if trimmed(ls[j]).isEmpty { j += 1; continue }
            if let s = comment(ls[j], "synopsis") { syn = s; j += 1; continue }
            if let s = comment(ls[j], "island"), let kv = tokens(s) {
                island = point("\(kv["x"] ?? ""),\(kv["y"] ?? "")"); sid = kv["id"] ?? ""; j += 1; continue
            }
            break
        }
        let header = Array(ls[0..<j])
        var paras: [Paragraph] = []
        while j < ls.count {
            var p = Paragraph(trailing: [])
            var textLines: [String] = []
            if isMarkerLine(ls[j]) {
                // `## Group` and `<!-- endgroup -->` are one-line paragraphs of their own.
                textLines = [ls[j]]; j += 1
            } else {
                if let c = comment(ls[j], "claim") {
                    p.orig = claimMeta(c)
                    (p.claim, p.cid, p.needs, p.pos, p.w) = (p.orig.claim, p.orig.cid, p.orig.needs, p.orig.pos, p.orig.w)
                    p.origClaimLine = ls[j]; j += 1
                }
                var inFence = false
                while j < ls.count, !trimmed(ls[j]).isEmpty, comment(ls[j], "claim") == nil, inFence || !isMarkerLine(ls[j]) {
                    if ls[j].hasPrefix("```") { inFence.toggle() }
                    textLines.append(ls[j]); j += 1
                }
            }
            while j < ls.count, trimmed(ls[j]).isEmpty { p.trailing.append(ls[j]); j += 1 }
            p.text = textLines.joined(separator: "\n")
            paras.append(p)
        }
        return DocSection(title: title, synopsis: syn, island: island, origTitle: title, origSynopsis: syn,
                          origIsland: island, headerLines: header, paragraphs: paras, sid: sid, origSid: sid)
    }

    // MARK: Serialize

    static func setKey(_ fl: inout [String], _ key: String, _ value: String) {
        if let k = fl.indices.dropFirst().dropLast().first(where: { !fl[$0].hasPrefix(" ") && keyValue(fl[$0])?.0 == key }) {
            fl[k] = yamlLine(key, value)
        } else {
            fl.insert(yamlLine(key, value), at: fl.count - 1)
        }
    }

    static func lines(of p: Paragraph) -> [String] {
        var r: [String] = []
        if let orig = p.origClaimLine, p.meta == p.orig {
            r.append(orig)
        } else if p.origClaimLine != nil || !p.claim.isEmpty || !p.cid.isEmpty {
            r.append(claimLine(p.meta))
        }
        // Blank lines would split the paragraph on reload, so they are dropped.
        if !p.text.isEmpty { r += p.text.components(separatedBy: "\n").filter { !trimmed($0).isEmpty } }
        return r + p.trailing
    }

    /// Replace (or insert after the heading, or drop) the `<!-- key: ... -->` header line.
    static func setComment(_ h: inout [String], _ key: String, _ line: String?) {
        if let k = h.indices.dropFirst().first(where: { comment(h[$0], key) != nil }) {
            if let line { h[k] = line } else { h.remove(at: k) }
        } else if let line {
            h.insert(line, at: 1)
        }
    }

    static func serialize(_ d: PaperDoc) -> String {
        var out: [String] = []
        if var fl = d.frontLines {
            // Old files kept the notes in the front matter. They now go at the end.
            if let r = d.unplacedRange { fl.removeSubrange(r) }
            if d.title != d.origTitle { setKey(&fl, "title", oneLine(d.title)) }
            if d.thesis != d.origThesis { setKey(&fl, "thesis", oneLine(d.thesis)) }
            out += fl
        } else if !d.title.isEmpty || !d.thesis.isEmpty {
            out += ["---", yamlLine("title", oneLine(d.title)), yamlLine("thesis", oneLine(d.thesis)), "---"]
        }
        out.append(formatLine)
        out += d.preamble
        for s in d.sections {
            var h = s.headerLines
            if s.title != s.origTitle { h[0] = "# " + oneLine(s.title) }
            if s.synopsis != s.origSynopsis {
                setComment(&h, "synopsis", s.synopsis.isEmpty ? nil : "<!-- synopsis: \(oneLine(s.synopsis)) -->")
            }
            if s.island != s.origIsland || s.sid != s.origSid { setComment(&h, "island", islandLine(s.sid, s.island)) }
            out += h
            var prevEndsBlank = true, prevMarker = false
            for p in s.paragraphs {
                let ls = lines(of: p)
                if ls.isEmpty { continue }
                // A claim-less paragraph glued to the previous block would merge on reparse.
                // Group markers always parse as their own paragraph, so they never merge.
                if !prevEndsBlank && !prevMarker && !p.isMarker && (p.origClaimLine == nil && p.claim.isEmpty && p.cid.isEmpty) {
                    out.append("")
                }
                out += ls
                prevEndsBlank = trimmed(ls.last!).isEmpty
                prevMarker = p.isMarker
            }
        }
        if let nl = d.notesLines, d.unplacedRange == nil, d.unplaced == d.origUnplaced {
            out += nl
        } else if !d.unplaced.isEmpty {
            if let l = out.last, !trimmed(l).isEmpty { out.append("") }
            // Lines in the notes block that are not notes are kept after them (--check reports them).
            let other = (d.notesLines ?? []).dropFirst().filter { !trimmed($0).isEmpty && noteItem($0) == nil }
            out += [notesMarker] + d.unplaced.map(noteLine) + other + [""]
        }
        return out.joined(separator: "\n")
    }

    // MARK: Repair and check

    /// Repair breakage that has one obvious reading, never content: a claim comment whose metadata
    /// is repeated (`<!-- claim: | id=c30 | id=c30 -->`, left by older versions for empty claims)
    /// is rewritten once when the repeats agree. Returns one line per fix.
    static func repair(_ d: inout PaperDoc) -> [String] {
        var fixed: [String] = []
        for si in d.sections.indices {
            for pi in d.sections[si].paragraphs.indices {
                let p = d.sections[si].paragraphs[pi]
                guard let line = p.origClaimLine, let c = comment(line, "claim") else { continue }
                let (text, groups) = claimParts(c)
                let pairs = groups.flatMap { $0 }
                guard groups.count > 1 || Set(pairs.map(\.0)).count < pairs.count else { continue }
                var kv: [String: String] = [:], agree = true
                for (k, v) in pairs {
                    if let old = kv[k], old != v { agree = false }
                    kv[k] = v
                }
                guard agree else { continue }
                let m = meta(text, kv)
                var q = p
                (q.claim, q.cid, q.needs, q.pos, q.w) = (m.claim, m.cid, m.needs, m.pos, m.w)
                q.orig = m
                q.origClaimLine = claimLine(m)
                d.sections[si].paragraphs[pi] = q
                fixed.append("claim \(m.cid): merged repeated metadata into \(q.origClaimLine!)")
            }
        }
        return fixed
    }

    /// Problems worth fixing by hand: malformed claim comments, duplicate or dangling ids, empty or
    /// placeholder claims, ids with another kind's prefix (s = section, c = claim, u = note).
    static func check(_ text: String) -> [String] {
        var r: [String] = []
        let lines = text.components(separatedBy: "\n")
        for (k, l) in lines.enumerated() {
            guard let c = comment(l, "claim") else { continue }
            let pairs = claimParts(c).groups.flatMap { $0 }
            if claimParts(c).groups.count > 1 || Set(pairs.map(\.0)).count < pairs.count {
                r.append("line \(k + 1): malformed claim comment (metadata repeated): \(trimmed(l))")
            }
        }
        var d = parse(text)
        _ = repair(&d)
        func quote(_ s: String) -> String { "\"" + (s.count > 50 ? s.prefix(50) + "…" : s) + "\"" }
        var seen: [String: String] = [:]
        func id(_ id: String, _ what: String, _ prefix: Character) {
            guard !id.isEmpty else { return }
            if let w = seen[id] { r.append("duplicate id \(id): \(w) and \(what)") } else { seen[id] = what }
            if let p = id.first, "scu".contains(p), p != prefix { r.append("\(what): id \(id) has the prefix of another kind (\(prefix)* expected)") }
        }
        let cids = Set(d.sections.flatMap { $0.paragraphs.map(\.cid) }).subtracting([""])
        let targets = cids.union(d.sections.map(\.sid)).subtracting([""])
        for s in d.sections {
            id(s.sid, "section \(quote(s.title))", "s")
            for p in s.paragraphs where p.origClaimLine != nil {
                let what = "claim \(p.cid.isEmpty ? "" : p.cid + " ")\(quote(p.claim)) in \(quote(s.title))"
                id(p.cid, what, "c")
                if trimmed(p.claim).isEmpty { r.append("\(what): empty claim text") }
                if trimmed(p.claim) == "New claim" { r.append("\(what): placeholder text") }
                for n in p.needs where !cids.contains(n) { r.append("\(what): needs unknown id \(n)") }
            }
        }
        for n in d.unplaced {
            let what = "note \(n.cid.isEmpty ? "" : n.cid + " ")\(quote(n.text))"
            id(n.cid, what, "u")
            if !n.to.isEmpty, !targets.contains(n.to) { r.append("\(what): to= unknown section or claim id \(n.to)") }
        }
        for l in (d.notesLines ?? []).dropFirst() where !trimmed(l).isEmpty && noteItem(l) == nil {
            r.append("notes block: not a `- note` line: \(trimmed(l))")
        }
        return r
    }
}

extension PaperDoc {
    /// Give every section, claim, block and note an id: `s`/`c`/`u` plus the smallest unused integer.
    mutating func assignIDs() {
        var used = Set(sections.map(\.sid) + sections.flatMap { $0.paragraphs.map(\.cid) } + unplaced.map(\.cid))
        func next(_ prefix: String) -> String {
            var n = 1
            while used.contains(prefix + "\(n)") { n += 1 }
            used.insert(prefix + "\(n)")
            return prefix + "\(n)"
        }
        for si in sections.indices where sections[si].sid.isEmpty { sections[si].sid = next("s") }
        for si in sections.indices {
            for pi in sections[si].paragraphs.indices {
                let p = sections[si].paragraphs[pi]
                if p.cid.isEmpty, p.origClaimLine != nil || !p.claim.isEmpty || p.isBlock {
                    sections[si].paragraphs[pi].cid = next("c")
                }
            }
        }
        for i in unplaced.indices where unplaced[i].cid.isEmpty { unplaced[i].cid = next("u") }
    }
}
