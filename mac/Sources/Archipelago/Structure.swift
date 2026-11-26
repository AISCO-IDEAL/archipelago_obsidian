import Foundation

/// What the paper shows and how its headings are numbered (src/core.js `numbering` and `plan`).
struct PaperPlan {
    var sectionNumber: [UUID: String] = [:]
    var headingNumber: [UUID: String] = [:]
    /// Paragraphs not shown where they are (in an island that is off, or a block that is off).
    var hidden: Set<UUID> = []
    /// Islands that are off.
    var sectionsOff: Set<UUID> = []
    /// A claim -> claims of islands that are off, shown below it because they are linked to it.
    var pulled: [UUID: [UUID]] = [:]
}

extension Store {
    /// Numbering and the on/off plan, from the common core.
    var plan: PaperPlan {
        let core = JSCore.shared
        let f = core.ctx.evaluateScript("""
            (function (d) {
              const n = Core.numbering(d), p = Core.plan(d);
              return { sec: [...n.sections], head: [...n.headings], hidden: [...p.hidden], off: [...p.secOff],
                       pulled: [...p.pulled].map(([k, v]) => [k, v.map(q => q.id)]) };
            })
            """)!
        guard let r = f.call(withArguments: [core.toJS(doc.js)]).flatMap({ core.fromJS($0) }) as? [String: Any] else { return PaperPlan() }
        func pairs(_ k: String) -> [UUID: String] {
            Dictionary((r[k] as? [[Any]] ?? []).compactMap { e in (e.first as? String).flatMap(UUID.init).map { ($0, e.last as? String ?? "") } }, uniquingKeysWith: { a, _ in a })
        }
        func ids(_ k: String) -> Set<UUID> { Set((r[k] as? [String] ?? []).compactMap(UUID.init)) }
        var pulled: [UUID: [UUID]] = [:]
        for e in r["pulled"] as? [[Any]] ?? [] {
            if let k = (e.first as? String).flatMap(UUID.init) { pulled[k] = (e.last as? [String] ?? []).compactMap(UUID.init) }
        }
        return PaperPlan(sectionNumber: pairs("sec"), headingNumber: pairs("head"), hidden: ids("hidden"), sectionsOff: ids("off"), pulled: pulled)
    }

    // MARK: Switches (front matter `inactive: s4, c10`, as the plugin keeps them)

    /// The id a switch is kept under: an island's `sid`, a block's `cid`; nil for what has no switch.
    func switchID(_ id: UUID) -> String? {
        if let s = doc.sections.first(where: { $0.id == id }) { return s.sid.isEmpty ? nil : s.sid }
        if let p = paragraph(id), p.isBlock { return p.cid.isEmpty ? nil : p.cid }
        return nil
    }
    var inactive: Set<String> {
        let v = exporter.front("inactive")
        return Set(v.split(whereSeparator: { $0 == "," || $0 == " " }).map(String.init))
    }
    func isOn(_ id: UUID) -> Bool { switchID(id).map { !inactive.contains($0) } ?? true }
    func toggle(_ id: UUID) {
        assignIDs()
        guard let k = switchID(id) else { return }
        var off = inactive
        if off.contains(k) { off.remove(k) } else { off.insert(k) }
        let live = Set(doc.sections.map(\.sid) + doc.sections.flatMap { $0.paragraphs.map(\.cid) })
        exporter.setFront("inactive", off.filter { live.contains($0) }.sorted().joined(separator: ", "))
    }

    // MARK: Claims and subsections of a heading

    /// Where a new claim of heading `gid` goes: after its own paragraphs, before its first nested subsection.
    func unitEnd(_ s: DocSection, _ gid: UUID?) -> Int {
        let start = gid.flatMap { g in s.paragraphs.firstIndex { $0.id == g }.map { $0 + 1 } } ?? 0
        let end = gid.flatMap { s.endOfGroup($0) } ?? s.paragraphs.count
        return s.paragraphs[start..<end].firstIndex { $0.kind == .group } ?? end
    }

    func addClaim(to sid: UUID, under gid: UUID?) {
        guard let si = sectionIndex(sid) else { return }
        let p = Paragraph(claim: "New claim")
        doc.sections[si].paragraphs.insert(p, at: unitEnd(doc.sections[si], gid))
        assignIDs()
    }

    /// A new subsection at the end of heading `parent` (nil = the section), one level below it.
    func addSubsection(to sid: UUID, under parent: UUID?) {
        guard let si = sectionIndex(sid) else { return }
        let s = doc.sections[si]
        let lvl = parent.flatMap { g in s.paragraphs.first { $0.id == g }?.level }.map { $0 + 1 } ?? 2
        guard lvl <= 5 else { status = "LaTeX has no deeper level"; return }
        let at = parent.flatMap { s.endOfGroup($0) } ?? s.paragraphs.count
        doc.sections[si].paragraphs.insert(Paragraph(text: String(repeating: "#", count: lvl) + " New subsection"), at: at)
        doc.sections[si].normalizeGroups()
    }

    /// Delete subsection `gid` with everything in it (one undo step).
    func deleteSubsection(_ gid: UUID) {
        guard let (si, pi) = locate(gid) else { return }
        var s = doc.sections[si]
        s.paragraphs.removeSubrange(pi..<(s.endOfGroup(gid) ?? s.paragraphs.count))
        s.normalizeGroups()
        doc.sections[si] = s
    }
}
