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
    /// Line range of the `unplaced:` block inside frontLines.
    var unplacedRange: Range<Int>? = nil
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

    /// Split `text | id=c3 needs=c1,c2 pos=10,20` into text and metadata.
    static func claimMeta(_ s: String) -> Paragraph.Meta {
        guard let bar = s.range(of: " | ", options: .backwards),
              let kv = tokens(String(s[bar.upperBound...])),
              Set(kv.keys).isSubset(of: ["id", "needs", "pos", "w"]) else { return .init(claim: s) }
        return .init(claim: trimmed(String(s[..<bar.lowerBound])), cid: kv["id"] ?? "",
                     needs: (kv["needs"] ?? "").split(separator: ",").map(String.init), pos: point(kv["pos"]),
                     w: kv["w"].flatMap(Double.init).map { CGFloat($0) })
    }

    static func claimLine(_ m: Paragraph.Meta) -> String {
        var meta: [String] = []
        if !m.cid.isEmpty { meta.append("id=" + m.cid) }
        if !m.needs.isEmpty { meta.append("needs=" + m.needs.joined(separator: ",")) }
        if let p = m.pos { meta.append("pos=\(Int(p.x.rounded())),\(Int(p.y.rounded()))") }
        if let w = m.w { meta.append("w=\(Int(w.rounded()))") }
        return "<!-- claim: \(oneLine(m.claim))" + (meta.isEmpty ? "" : " | " + meta.joined(separator: " ")) + " -->"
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
                                 pos: CGPoint(x: Double($0["x"] ?? "") ?? 0, y: Double($0["y"] ?? "") ?? 0))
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
            d.origUnplaced = d.unplaced
            i = end + 1
        }
        var chunks: [[String]] = []
        var current: [String] = []
        var seenHeading = false
        var inFence = false
        for l in lines[i...] {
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
        d.sections = chunks.map(parseSection)
        return d
    }

    static func parseSection(_ ls: [String]) -> DocSection {
        let title = trimmed(String(ls[0].dropFirst(1)))
        var j = 1
        var syn = ""
        var island: CGPoint? = nil
        while j < ls.count {
            if trimmed(ls[j]).isEmpty { j += 1; continue }
            if let s = comment(ls[j], "synopsis") { syn = s; j += 1; continue }
            if let s = comment(ls[j], "island"), let kv = tokens(s) {
                island = point("\(kv["x"] ?? ""),\(kv["y"] ?? "")"); j += 1; continue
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
                          origIsland: island, headerLines: header, paragraphs: paras)
    }

    // MARK: Serialize

    static func setKey(_ fl: inout [String], _ key: String, _ value: String) {
        if let k = fl.indices.dropFirst().dropLast().first(where: { !fl[$0].hasPrefix(" ") && keyValue(fl[$0])?.0 == key }) {
            fl[k] = yamlLine(key, value)
        } else {
            fl.insert(yamlLine(key, value), at: fl.count - 1)
        }
    }

    static func unplacedLines(_ ideas: [Idea]) -> [String] {
        guard !ideas.isEmpty else { return [] }
        return ["unplaced:"] + ideas.flatMap {
            ["  - id: " + $0.cid, "    text: " + yamlValue(oneLine($0.text)),
             "    x: \(Int($0.pos.x.rounded()))", "    y: \(Int($0.pos.y.rounded()))"]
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
            if d.unplaced != d.origUnplaced {
                let r = d.unplacedRange ?? (fl.count - 1)..<(fl.count - 1)
                fl.replaceSubrange(r, with: unplacedLines(d.unplaced))
            }
            if d.title != d.origTitle { setKey(&fl, "title", oneLine(d.title)) }
            if d.thesis != d.origThesis { setKey(&fl, "thesis", oneLine(d.thesis)) }
            out += fl
        } else if !d.title.isEmpty || !d.thesis.isEmpty || !d.unplaced.isEmpty {
            out += ["---", yamlLine("title", oneLine(d.title)), yamlLine("thesis", oneLine(d.thesis))]
                + unplacedLines(d.unplaced) + ["---"]
        }
        out += d.preamble
        for s in d.sections {
            var h = s.headerLines
            if s.title != s.origTitle { h[0] = "# " + oneLine(s.title) }
            if s.synopsis != s.origSynopsis {
                setComment(&h, "synopsis", s.synopsis.isEmpty ? nil : "<!-- synopsis: \(oneLine(s.synopsis)) -->")
            }
            if s.island != s.origIsland {
                setComment(&h, "island", s.island.map { "<!-- island: x=\(Int($0.x.rounded())) y=\(Int($0.y.rounded())) -->" })
            }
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
        return out.joined(separator: "\n")
    }
}
