import AppKit
import SwiftUI
import UniformTypeIdentifiers

enum Level: Int, CaseIterable, Identifiable {
    case map, prose, latex, pdf
    var id: Int { rawValue }
    var name: String { ["Map", "Prose", "LaTeX", "PDF"][rawValue] }
}

/// Map geometry in world points.
enum L {
    static let islandW: CGFloat = 300, pad: CGFloat = 14, header: CGFloat = 50, gap: CGFloat = 8
    static let addH: CGFloat = 30, cardW: CGFloat = 272, blockW: CGFloat = 200, ideaW: CGFloat = 220
    /// Group region: label row height, inset of its cards, bottom padding, height when empty.
    static let groupHeader: CGFloat = 26, groupInset: CGFloat = 6, groupBottom: CGFloat = 6, groupEmpty: CGFloat = 22
}

/// World rects of an island's claim cards and group regions, and its total height.
struct IslandLayout {
    var cards: [UUID: CGRect] = [:]
    var groups: [(id: UUID, rect: CGRect)] = []
    var height: CGFloat = 0
}

struct Drag: Equatable { var id: UUID; var offset: CGSize }

@MainActor @Observable
final class Store {
    var doc = PaperDoc() { didSet { recordUndo(oldValue) } }
    var url: URL?
    /// A New Document that has no file yet. Its first autosave (or Cmd+S) asks where to save it.
    var isUntitled = false
    /// Opened from a file that is not `.apg` (say a `.md`). Saving asks for a new `.apg` instead of overwriting it.
    var isImport = false
    @ObservationIgnored private var askedToSave = false
    var level: Level = .map
    /// LaTeX, PDF and the export to Overleaf (Exporter.swift).
    @ObservationIgnored lazy var exporter = Exporter(store: self)
    var showImporter = false
    var status = ""
    // Map view state. Everything the noodle Canvas needs lives here, so it redraws every drag frame.
    var pan = CGPoint(x: 40, y: 40)
    var zoom: CGFloat = 1
    var viewport = CGRect.zero
    var islandDrag: Drag?
    var cardDrag: Drag?
    var linkDrag: (from: UUID, to: CGPoint)?
    var hovered: UUID?
    /// Island under the pointer (lifts what is done in it).
    var hoveredIsland: UUID?
    var editing: UUID? { didSet { breakUndo = true } }
    /// Island whose title is being edited inline.
    var editingTitle: UUID?
    /// Group heading whose map label is being edited inline.
    var editingGroup: UUID?
    // Linking: click-to-link mode source, drag target under the pointer, pointer (world) in link mode.
    var linkingFrom: UUID?
    var linkTarget: UUID?
    var linkPointer: CGPoint?
    var selectedLink: LinkKey?
    var resizeDrag: Drag?
    var editingCell: CellRef? { didSet { breakUndo = true } }
    var editingEquation: UUID? { didSet { breakUndo = true } }
    /// Prose paragraph editor that should take keyboard focus.
    var focusParagraph: UUID?
    /// Map selection (sections, claims, blocks, ideas). Not persisted.
    var selection: Set<UUID> = []
    /// World offset while a multi-object selection is dragged.
    var groupDrag: CGSize?
    /// Shift-drag marquee in map-local coordinates.
    var marquee: CGRect?
    /// Template being dragged from the strip, at a global point.
    var templateDrag: (kind: Template, point: CGPoint)?
    @ObservationIgnored var stripRect = CGRect.zero
    /// `--zoom Z`: zoom applied (around the center) after the first fit.
    @ObservationIgnored var startZoom: CGFloat?
    /// Pointer in map-local coordinates, nil when outside the map.
    @ObservationIgnored var pointer: CGPoint?
    @ObservationIgnored private var undoStack: [PaperDoc] = []
    @ObservationIgnored private var redoStack: [PaperDoc] = []
    @ObservationIgnored private var suppressUndo = false
    @ObservationIgnored private var breakUndo = true
    @ObservationIgnored private var lastChange = Date.distantPast
    var heights: [UUID: CGFloat] = [:]
    var lastSection: UUID?
    var needsFit = true
    /// Hover is ignored while taking a --snapshot, so the pointer position does not dim the picture.
    var snapshotting = false
    @ObservationIgnored private var images: [String: NSImage] = [:]
    @ObservationIgnored private var lastSaved = ""
    @ObservationIgnored private var saveTask: Task<Void, Never>?
    @ObservationIgnored private var booted = false
    static let recentsKey = "recentFiles"
    static let maxRecents = 10
    /// Recently opened files, newest first (UserDefaults `recentFiles`). Missing files are dropped.
    var recents: [URL] = Store.loadRecents()

    // MARK: Files

    func bootstrap() {
        guard !booted else { return }
        booted = true
        let args = CommandLine.arguments
        func arg(_ name: String) -> String? {
            guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
            return args[i + 1]
        }
        // Files handed over by Finder before the window appeared win over `--file`.
        // With neither, the welcome window shows Open… and the recent files.
        if let u = AppDelegate.pending.last {
            open(u)
        } else if let f = arg("--file") {
            open(URL(fileURLWithPath: (f as NSString).expandingTildeInPath))
        }
        AppDelegate.pending = []
        AppDelegate.handler = { [weak self] u in self?.open(u) }
        if let l = arg("--level"), let lv = Level.allCases.first(where: { $0.name.lowercased() == l.lowercased() }) {
            level = lv
        }
        if let n = arg("--section").flatMap(Int.init), doc.sections.indices.contains(n - 1) {
            lastSection = doc.sections[n - 1].id
        }
        startZoom = arg("--zoom").flatMap(Double.init).map { CGFloat($0) }
        if args.contains("--ghost") { templateDrag = (.section, CGPoint(x: 600, y: 400)) }
        // `--file f.apg --export-test`: run Export without questions (Overwrite = yes), print what happened, quit.
        if args.contains("--export-test") {
            Ask.auto = true
            Task {
                try? await Task.sleep(for: .seconds(1))
                let t0 = Date()
                await exporter.export()
                print("status: \(status)")
                print("level: \(level.name)  seconds: \(String(format: "%.1f", Date().timeIntervalSince(t0)))")
                for e in exporter.errors { print("error: line \(e.line): \(e.text)") }
                for f in exporter.lastFixes { print("fixed: \(f.old) -> \(f.new)") }
                print("pdf bytes: \(exporter.pdf?.count ?? 0)")
                if let snap = arg("--snapshot") { Self.snapshot(to: snap) }
                fflush(stdout)
                exit(0)
            }
            return
        }
        if let snap = arg("--snapshot") {
            snapshotting = true
            Task {
                try? await Task.sleep(for: .seconds(2.5))
                Self.snapshot(to: snap)
                if args.contains("--dump-menu") {
                    for m in NSApp.mainMenu?.items ?? [] {
                        print(m.title + ": " + (m.submenu?.items.map { $0.isSeparatorItem ? "|" : $0.title }.joined(separator: ", ") ?? ""))
                    }
                }
                NSApp.terminate(nil)
            }
        }
    }

    func open(_ url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        do {
            let text = try String(contentsOf: url, encoding: .utf8)
            saveTask?.cancel()
            lastSaved = text
            suppressUndo = true
            defer { suppressUndo = false }
            undoStack = []
            redoStack = []
            var d = Markdown.parse(text)
            Markdown.prepare(&d)
            doc = d
            self.url = url
            isUntitled = false
            isImport = url.pathExtension.lowercased() != "apg"
            askedToSave = false
            images = [:]
            status = ""
            assignIDs()
            autoLayout()
            needsFit = true
            noteRecent(url)
            docChanged()   // what opening changed (ids, the one-text-per-heading form) is saved by the next autosave
        } catch {
            status = "Could not open \(url.lastPathComponent)"
        }
    }

    private static func loadRecents() -> [URL] {
        (UserDefaults.standard.stringArray(forKey: recentsKey) ?? [])
            .filter { FileManager.default.fileExists(atPath: $0) }
            .map { URL(fileURLWithPath: $0) }
    }

    private func noteRecent(_ url: URL) {
        let u = url.standardizedFileURL
        recents = Array(([u] + recents.filter { $0.standardizedFileURL != u }).prefix(Self.maxRecents))
        UserDefaults.standard.set(recents.map(\.path), forKey: Self.recentsKey)
        NSDocumentController.shared.noteNewRecentDocumentURL(u)
    }

    func clearRecents() {
        recents = []
        UserDefaults.standard.removeObject(forKey: Self.recentsKey)
        NSDocumentController.shared.clearRecentDocuments(nil)
    }

    /// An untitled document with one empty section, saved nowhere until the save panel picks a file.
    func newDocument() {
        saveTask?.cancel()
        suppressUndo = true
        defer { suppressUndo = false }
        undoStack = []
        redoStack = []
        doc = PaperDoc(sections: [DocSection(title: "Untitled", synopsis: "", island: CGPoint(x: 40, y: 80), origTitle: "",
                                             origSynopsis: "", origIsland: nil, headerLines: ["# Untitled"], paragraphs: [])])
        url = nil
        isUntitled = true
        isImport = false
        askedToSave = false
        lastSaved = ""
        images = [:]
        status = ""
        selection = []
        level = .map
        needsFit = true
        // the paper's LaTeX template first (the LaTeX level changes it later)
        let names = exporter.templates.map(\.name)
        if names.count > 1, !CommandLine.arguments.contains("--new"),
           let t = Ask.choose("New paper", "Which LaTeX template? You can change it later in the LaTeX view.", names) {
            exporter.setFront("latex", t)
            undoStack = []
        }
    }

    /// Replace the whole text (the fix pass of an export): one undo step, ids and selection kept where they survive.
    func replaceText(_ text: String) {
        breakUndo = true
        var d = Markdown.parse(text)
        Markdown.prepare(&d)
        let ids = Dictionary(doc.sections.flatMap { s in s.paragraphs.filter { !$0.cid.isEmpty }.map { ($0.cid, $0.id) } }, uniquingKeysWith: { a, _ in a })
        let sids = Dictionary(doc.sections.filter { !$0.sid.isEmpty }.map { ($0.sid, $0.id) }, uniquingKeysWith: { a, _ in a })
        for si in d.sections.indices {
            if let id = sids[d.sections[si].sid] { d.sections[si].id = id }
            for pi in d.sections[si].paragraphs.indices { if let id = ids[d.sections[si].paragraphs[pi].cid] { d.sections[si].paragraphs[pi].id = id } }
        }
        doc = d
        breakUndo = true
    }

    func docChanged() {
        guard (url != nil && !isImport) || ((isUntitled || isImport) && !askedToSave) else { return }
        saveTask?.cancel()
        saveTask = Task {
            try? await Task.sleep(for: .milliseconds(700))
            if Task.isCancelled { return }
            save()
        }
    }

    /// Write the file. An untitled or imported (`.md`) document asks for a `.apg` location first:
    /// on its first autosave, and on every Cmd+S until it has one.
    func save() {
        if isUntitled || isImport {
            askedToSave = true
            let panel = NSSavePanel()
            panel.allowedContentTypes = [.archipelagoDoc]
            panel.nameFieldStringValue = (url?.deletingPathExtension().lastPathComponent ?? "Untitled") + ".apg"
            if let dir = url?.deletingLastPathComponent() { panel.directoryURL = dir }
            guard panel.runModal() == .OK, let u = panel.url else { return }
            url = u
            isUntitled = false
            isImport = false
            lastSaved = ""   // the new file is empty, so write even an unchanged import
            noteRecent(u)
        }
        guard let url else { return }
        suppressUndo = true
        assignIDs()
        suppressUndo = false
        let text = Markdown.serialize(doc)
        if text == lastSaved { return }
        do {
            try text.write(to: url, atomically: true, encoding: .utf8)
            lastSaved = text
            status = "Saved " + Date().formatted(date: .omitted, time: .shortened)
        } catch {
            status = "Save failed"
        }
    }

    func image(_ path: String) -> NSImage? {
        guard let dir = url?.deletingLastPathComponent() else { return nil }
        if let i = images[path] { return i }
        let i = NSImage(contentsOf: dir.appending(path: path))
        images[path] = i
        return i
    }

    // MARK: Ids and layout

    func assignIDs() { doc.assignIDs() }

    /// Islands without a position go in a row; blocks without one go below their island.
    func autoLayout() {
        var x: CGFloat = 40
        for s in doc.sections {
            x = max(x, (s.island?.x ?? 0) + L.islandW + 80)
        }
        if doc.sections.allSatisfy({ $0.island == nil }) { x = 40 }
        for si in doc.sections.indices {
            if doc.sections[si].island == nil {
                doc.sections[si].island = CGPoint(x: x, y: 80)
                x += L.islandW + 80
            }
            let s = doc.sections[si]
            var y = s.island!.y + L.header + CGFloat(s.paragraphs.filter(\.isCard).count) * 76 + L.addH + 40
            for pi in s.paragraphs.indices where s.paragraphs[pi].isBlock && s.paragraphs[pi].pos == nil {
                doc.sections[si].paragraphs[pi].pos = CGPoint(x: s.island!.x + 50, y: y)
                y += 170
            }
        }
    }

    // MARK: Undo

    /// Snapshot the document before each change. Changes less than 1 s apart coalesce
    /// (typing), unless an action or an editing session boundary starts a new entry.
    private func recordUndo(_ old: PaperDoc) {
        guard !suppressUndo, old != doc else { return }
        let now = Date()
        if breakUndo || now.timeIntervalSince(lastChange) > 1 || undoStack.isEmpty {
            undoStack.append(old)
            if undoStack.count > 200 { undoStack.removeFirst() }
            redoStack = []
            breakUndo = false
        }
        lastChange = now
    }

    /// One undo entry for everything `f` changes.
    func act(_ f: () -> Void) {
        breakUndo = true
        f()
        breakUndo = true
    }

    func undo() { swapDoc(from: &undoStack, to: &redoStack) }
    func redo() { swapDoc(from: &redoStack, to: &undoStack) }

    private func swapDoc(from: inout [PaperDoc], to: inout [PaperDoc]) {
        guard let d = from.popLast() else { return }
        to.append(doc)
        suppressUndo = true
        doc = d
        suppressUndo = false
        breakUndo = true
        selectedLink = nil
        editing = nil
    }

    // MARK: Map geometry

    func height(_ id: UUID) -> CGFloat { heights[id] ?? 60 }

    func offset(_ id: UUID, _ drag: Drag?) -> CGSize { drag?.id == id ? drag!.offset : .zero }

    func groupOffset(_ id: UUID) -> CGSize {
        guard let g = groupDrag, selection.contains(id) else { return .zero }
        return g
    }

    func islandOrigin(_ s: DocSection) -> CGPoint {
        let o = s.island ?? .zero, d = offset(s.id, islandDrag), g = groupOffset(s.id)
        return CGPoint(x: o.x + d.width + g.width, y: o.y + d.height + g.height)
    }

    func islandRect(_ s: DocSection) -> CGRect {
        CGRect(origin: islandOrigin(s), size: CGSize(width: L.islandW, height: layout(s).height))
    }

    /// Cards stack below the island header. A group is a region with a label row on top and
    /// its cards inset inside it, placed in file order among the ungrouped cards.
    func layout(_ s: DocSection) -> IslandLayout {
        var r = IslandLayout()
        let o = islandOrigin(s)
        var y = o.y + L.header
        // open subsections, outermost first; a region nested at depth d is inset 2*(d-1) steps more than one at depth 1
        var open: [(id: UUID, level: Int, top: CGFloat, empty: Bool)] = []
        func close() {
            guard let g = open.popLast() else { return }
            let d = CGFloat(open.count)   // depth - 1
            let bottom = g.empty ? g.top + L.groupHeader + L.groupEmpty : y - L.gap + L.groupBottom
            r.groups.append((g.id, CGRect(x: o.x + L.pad - L.groupInset + d * 2 * L.groupInset, y: g.top,
                                          width: L.cardW + 2 * L.groupInset - d * 4 * L.groupInset, height: bottom - g.top)))
            y = bottom + L.gap
            if !open.isEmpty { open[open.count - 1].empty = false }
        }
        for p in s.paragraphs {
            switch p.kind {
            case .group:
                let l = p.level ?? 2
                while let g = open.last, g.level >= l { close() }
                if !open.isEmpty { open[open.count - 1].empty = false }
                open.append((p.id, l, y, true))
                y += L.groupHeader
            case .groupEnd:
                let l = p.level ?? 2
                while let g = open.last, g.level >= l { close() }
            case .prose where p.isCard:
                let inset = open.isEmpty ? 0 : L.groupInset * CGFloat(2 * open.count - 1)
                r.cards[p.id] = CGRect(x: o.x + L.pad + inset, y: y, width: L.cardW - 2 * inset, height: height(p.id))
                y += height(p.id) + L.gap
                if !open.isEmpty { open[open.count - 1].empty = false }
            default:
                break
            }
        }
        while !open.isEmpty { close() }
        r.groups.sort { $0.rect.width > $1.rect.width }   // outer regions first, so nested ones draw on top
        r.height = y - o.y + L.addH + L.pad
        return r
    }

    /// Live world frame of every card, block and idea, including in-flight drags.
    func frames() -> [UUID: CGRect] {
        var r: [UUID: CGRect] = [:]
        func moved(_ id: UUID, _ f: CGRect, free: Bool = true) -> CGRect {
            let d = offset(id, cardDrag), g = free ? groupOffset(id) : .zero
            return CGRect(x: f.minX + d.width + g.width, y: f.minY + d.height + g.height, width: f.width, height: height(id))
        }
        for s in doc.sections {
            let o = islandOrigin(s)
            for (id, f) in layout(s).cards { r[id] = moved(id, f, free: false) }
            for p in s.paragraphs where p.isBlock {
                r[p.id] = moved(p.id, CGRect(origin: p.pos ?? o, size: CGSize(width: blockWidth(p), height: 0)))
            }
        }
        for i in doc.unplaced { r[i.id] = moved(i.id, CGRect(origin: i.pos, size: CGSize(width: L.ideaW, height: 0))) }
        return r
    }

    func blockWidth(_ p: Paragraph) -> CGFloat {
        min(800, max(120, (p.w ?? (p.kind == .table ? 280 : L.blockW)) + offset(p.id, resizeDrag).width))
    }

    func endResize() {
        guard let d = resizeDrag else { return }
        act {
            if let (si, pi) = locate(d.id) {
                doc.sections[si].paragraphs[pi].w = blockWidth(doc.sections[si].paragraphs[pi]).rounded()
            }
            resizeDrag = nil
        }
    }

    func toWorld(_ screen: CGPoint) -> CGPoint {
        CGPoint(x: (screen.x - pan.x) / zoom, y: (screen.y - pan.y) / zoom)
    }

    func zoomBy(_ f: CGFloat, at p: CGPoint? = nil) {
        let p = p ?? CGPoint(x: viewport.width / 2, y: viewport.height / 2)
        let w = toWorld(p)
        zoom = min(3, max(0.15, zoom * f))
        pan = CGPoint(x: p.x - w.x * zoom, y: p.y - w.y * zoom)
    }

    func fitAll() {
        guard viewport.width > 0 else { return }
        let all = frames().values.reduce(doc.sections.map(islandRect).reduce(CGRect.null) { $0.union($1) }) { $0.union($1) }
        guard !all.isNull else { return }
        zoom = min(1.4, max(0.15, min((viewport.width - 60) / all.width, (viewport.height - 110) / all.height)))
        pan = CGPoint(x: viewport.width / 2 - all.midX * zoom, y: viewport.height / 2 - 18 - all.midY * zoom)
    }

    func centerIsland(_ id: UUID?) {
        guard let s = doc.sections.first(where: { $0.id == id }), viewport.width > 0 else { return }
        let r = islandRect(s)
        zoom = max(zoom, 0.8)
        pan = CGPoint(x: viewport.width / 2 - r.midX * zoom, y: viewport.height / 2 - r.midY * zoom)
    }

    // MARK: Zoom levels

    func setLevel(_ l: Level) {
        guard l != level else { return }
        withAnimation(.easeInOut(duration: 0.35)) { level = l }
        if l == .map { centerIsland(lastSection) }
    }

    // MARK: Editing

    func locate(_ id: UUID) -> (Int, Int)? {
        for (si, s) in doc.sections.enumerated() {
            if let pi = s.paragraphs.firstIndex(where: { $0.id == id }) { return (si, pi) }
        }
        return nil
    }

    func paragraph(_ id: UUID) -> Paragraph? { locate(id).map { doc.sections[$0.0].paragraphs[$0.1] } }

    func sectionIndex(_ id: UUID) -> Int? { doc.sections.firstIndex { $0.id == id } }

    func claimText(_ cid: String) -> String {
        doc.sections.lazy.flatMap(\.paragraphs).first { $0.cid == cid }?.claim ?? ""
    }

    /// The claim text of a card, whether it sits on an island or on the water.
    func claimBinding(_ id: UUID) -> Binding<String> {
        Binding(get: { [self] in
            paragraph(id)?.claim ?? doc.unplaced.first { $0.id == id }?.text ?? ""
        }, set: { [self] v in
            if let (si, pi) = locate(id) { doc.sections[si].paragraphs[pi].claim = v }
            if let i = doc.unplaced.firstIndex(where: { $0.id == id }) { doc.unplaced[i].text = v }
        })
    }

    func endIslandDrag() {
        act {
            guard let d = islandDrag, let si = sectionIndex(d.id) else { islandDrag = nil; return }
            doc.sections[si].island = islandOrigin(doc.sections[si])
            islandDrag = nil
        }
    }

    /// A dragged card lands: into an island (at the drop height), onto water, or back where it was.
    func endCardDrag() {
        act {
            guard let d = cardDrag, let f = frames()[d.id] else { cardDrag = nil; return }
            cardDrag = nil
            let c = CGPoint(x: f.midX, y: f.midY)
            if let (si, pi) = locate(d.id), doc.sections[si].paragraphs[pi].isBlock {
                doc.sections[si].paragraphs[pi].pos = f.origin
                return
            }
            let target = doc.sections.last(where: { islandRect($0).insetBy(dx: -10, dy: -10).contains(c) })
            // Decide the slot before removing the card, so the layout it is judged against does not shift.
            let slot = target.map { slot(in: $0.id, atY: c.y, excluding: d.id) }
            if let ii = doc.unplaced.firstIndex(where: { $0.id == d.id }) {
                guard let target, let slot else { doc.unplaced[ii].pos = f.origin; return }
                let idea = doc.unplaced.remove(at: ii)
                insert(Paragraph(id: idea.id, claim: idea.text, cid: idea.cid), into: target.id, slot)
                return
            }
            guard let (si, pi) = locate(d.id) else { return }
            if let target, let slot {
                let p = doc.sections[si].paragraphs.remove(at: pi)
                insert(p, into: target.id, slot)
                doc.sections[si].normalizeGroups()
            } else if Markdown.trimmed(doc.sections[si].paragraphs[pi].text).isEmpty {
                let p = doc.sections[si].paragraphs.remove(at: pi)
                doc.unplaced.append(Idea(id: p.id, cid: p.cid, text: p.claim, pos: f.origin))
                doc.sections[si].normalizeGroups()
                dropRefs([p.cid])
            } else {
                status = "Claims with prose stay on an island"
            }
        }
    }

    /// Where a card dropped at height `y` goes: before a paragraph, at the end of a group, or at
    /// the end of the island, and whether it lands in a group.
    enum Slot { case before(UUID, group: UUID?), endOfGroup(UUID), end }

    /// A drop inside a group region joins that group between its cards. Elsewhere the card lands
    /// between the island's top-level entries (ungrouped cards and whole groups).
    func slot(in sid: UUID, atY y: CGFloat, excluding id: UUID) -> Slot {
        guard let si = sectionIndex(sid) else { return .end }
        let s = doc.sections[si], lay = layout(s), of = s.groupOf
        if let g = lay.groups.filter({ $0.rect.minY <= y && y <= $0.rect.maxY }).min(by: { $0.rect.width < $1.rect.width }) {   // the innermost
            let member = s.paragraphs.indices.first { k in
                let p = s.paragraphs[k]
                return p.isCard && p.id != id && of[k] == g.id && (lay.cards[p.id].map { $0.midY > y } ?? false)
            }
            return member.map { .before(s.paragraphs[$0].id, group: g.id) } ?? .endOfGroup(g.id)
        }
        var entries: [(UUID, CGFloat)] = []
        let path = s.pathOf
        for (k, p) in s.paragraphs.enumerated() where p.id != id {
            if p.kind == .group, path[k].count == 1, let r = lay.groups.first(where: { $0.id == p.id }) { entries.append((p.id, r.rect.midY)) }
            if p.isCard, of[k] == nil, let r = lay.cards[p.id] { entries.append((p.id, r.midY)) }
        }
        return entries.first { $0.1 > y }.map { .before($0.0, group: nil) } ?? .end
    }

    /// Insert `p` at a slot, closing an open group first when it should land outside it.
    private func insert(_ p: Paragraph, into sid: UUID, _ slot: Slot) {
        guard let si = sectionIndex(sid) else { return }
        let s = doc.sections[si]
        var idx: Int, want: UUID?
        switch slot {
        case .before(let a, let g): idx = s.paragraphs.firstIndex { $0.id == a } ?? s.paragraphs.count; want = g
        case .endOfGroup(let g): idx = unitEnd(s, g); want = g   // after its own claims, before nested subsections
        case .end: idx = s.paragraphs.count; want = nil
        }
        var items = [p]
        if want == nil, s.group(at: idx) != nil { items.insert(Paragraph(text: Markdown.endGroup), at: 0) }
        doc.sections[si].paragraphs.insert(contentsOf: items, at: idx)
        doc.sections[si].normalizeGroups()
        lastSection = sid
    }

    func move(_ id: UUID, toSection sid: UUID) {
        act {
            guard let (si, pi) = locate(id), sectionIndex(sid) != nil else { return }
            var p = doc.sections[si].paragraphs.remove(at: pi)
            p.autoPlace = false
            doc.sections[si].normalizeGroups()
            insert(p, into: sid, .end)
        }
    }

    func addClaim(to sid: UUID, atY y: CGFloat? = nil) {
        guard sectionIndex(sid) != nil else { return }
        act {
            let p = Paragraph(claim: "New claim")
            insert(p, into: sid, y.map { slot(in: sid, atY: $0, excluding: p.id) } ?? .end)
            assignIDs()
            editing = p.id
            lastSection = sid
        }
    }

    func addIdea(at world: CGPoint) {
        act {
            let i = Idea(cid: "", text: "", pos: CGPoint(x: world.x - L.ideaW / 2, y: world.y - 20))
            doc.unplaced.append(i)
            assignIDs()
            editing = i.id
        }
    }

    func addFigure(_ file: URL, at world: CGPoint) {
        guard let dir = url?.deletingLastPathComponent() else { return }
        var rel = file.path
        if rel.hasPrefix(dir.path + "/") {
            rel = String(rel.dropFirst(dir.path.count + 1))
        } else {
            rel = "figures/" + file.lastPathComponent
            try? FileManager.default.createDirectory(at: dir.appending(path: "figures"), withIntermediateDirectories: true)
            try? FileManager.default.copyItem(at: file, to: dir.appending(path: rel))
        }
        let name = file.deletingPathExtension().lastPathComponent
        addBlock(claim: "What \(name) shows", text: "![\(name)](\(rel))", at: world)
    }

    func addEquation(at w: CGPoint) { addBlock(claim: "New equation", text: "$$ y = f(x) $$", at: w) }

    /// A new block goes into the last section until the first link with a claim moves it.
    func addBlock(claim: String, text: String, at w: CGPoint) {
        guard !doc.sections.isEmpty else { status = "Add a section first"; return }
        act {
            insert(Paragraph(claim: claim, pos: w, text: text, autoPlace: true), into: doc.sections[doc.sections.count - 1].id, .end)
            assignIDs()
        }
    }

    /// Apply a structural table edit (add/delete row or column) as one undo step.
    func editTable(_ id: UUID, _ f: (inout [[String]]) -> Void) {
        guard var rows = paragraph(id)?.tableRows else { return }
        f(&rows)
        act { setTable(id, rows) }
    }

    func cellBinding(_ ref: CellRef) -> Binding<String> {
        Binding(get: { [self] in
            let rows = paragraph(ref.id)?.tableRows ?? []
            return ref.r < rows.count && ref.c < rows[ref.r].count ? rows[ref.r][ref.c] : ""
        }, set: { [self] v in
            guard var rows = paragraph(ref.id)?.tableRows, ref.r < rows.count else { return }
            let cols = rows.map(\.count).max() ?? 0
            rows = rows.map { $0 + Array(repeating: "", count: max(0, cols - $0.count)) }
            rows[ref.r][ref.c] = v
            setTable(ref.id, rows)
        })
    }

    /// The equation without its `$$` delimiters.
    func equationBinding(_ id: UUID) -> Binding<String> {
        Binding(get: { [self] in paragraph(id)?.equation ?? "" }, set: { [self] v in
            if let (si, pi) = locate(id) { doc.sections[si].paragraphs[pi].text = "$$ " + Markdown.oneLine(v) + " $$" }
        })
    }

    func setTable(_ id: UUID, _ rows: [[String]]) {
        guard let (si, pi) = locate(id), !rows.isEmpty else { return }
        let line = { (r: [String]) in "| " + r.map { $0.isEmpty ? " " : Markdown.oneLine($0).replacingOccurrences(of: "|", with: "/") }.joined(separator: " | ") + " |" }
        var ls = rows.map(line)
        ls.insert("|" + String(repeating: "---|", count: rows[0].count), at: 1)
        doc.sections[si].paragraphs[pi].text = ls.joined(separator: "\n")
    }

    /// Create a palette object at a map-local point.
    func create(_ t: Template, at local: CGPoint) {
        let w = toWorld(local)
        switch t {
        case .section: addSection(at: w)
        case .claim:
            if let s = doc.sections.last(where: { islandRect($0).contains(w) }) { addClaim(to: s.id, atY: w.y) } else { addIdea(at: w) }
        case .table:
            addBlock(claim: "", text: "|   |   |\n|---|---|\n|   |   |\n|   |   |", at: w)
        case .figure:
            Task { @MainActor in
                let panel = NSOpenPanel()
                panel.allowedContentTypes = [.png, .jpeg, .pdf, .image]
                if panel.runModal() == .OK, let u = panel.url { self.addFigure(u, at: w) }
            }
        }
    }

    /// Drop from the toolbar templates or image files from Finder.
    func drop(_ providers: [NSItemProvider], at w: CGPoint) -> Bool {
        let local = CGPoint(x: w.x * zoom + pan.x, y: w.y * zoom + pan.y)
        var ok = false
        for (k, pr) in providers.enumerated() {
            if pr.hasItemConformingToTypeIdentifier(UTType.zoomTemplate.identifier) {
                ok = true
                _ = pr.loadDataRepresentation(forTypeIdentifier: UTType.zoomTemplate.identifier) { data, _ in
                    guard let data, let t = Template(rawValue: String(decoding: data, as: UTF8.self)) else { return }
                    Task { @MainActor in self.create(t, at: local) }
                }
            } else if pr.canLoadObject(ofClass: URL.self) {
                ok = true
                _ = pr.loadObject(ofClass: URL.self) { u, _ in
                    guard let u, ["png", "jpg", "jpeg", "gif", "pdf", "tiff"].contains(u.pathExtension.lowercased()) else { return }
                    Task { @MainActor in self.addFigure(u, at: CGPoint(x: w.x + CGFloat(k) * 30, y: w.y + CGFloat(k) * 30)) }
                }
            }
        }
        return ok
    }

    func delete(_ id: UUID) {
        selection = [id]
        deleteSelection()
    }

    // MARK: Selection

    func select(_ id: UUID) {
        if NSEvent.modifierFlags.contains(.shift) {
            if selection.contains(id) { selection.remove(id) } else { selection.insert(id) }
        } else {
            selection = [id]
        }
    }

    func selectAll() {
        selection = Set(doc.sections.flatMap { [$0.id] + $0.paragraphs.filter { !$0.isMarker }.map(\.id) } + doc.unplaced.map(\.id))
    }

    // MARK: Groups

    /// The island index and paragraph indices of the selection, if it is 2+ claim cards of one island.
    private func groupableSelection() -> (Int, [Int])? {
        guard selection.count >= 2 else { return nil }
        let locs = selection.compactMap(locate)
        guard locs.count == selection.count, let si = locs.first?.0, locs.allSatisfy({ $0.0 == si }),
              locs.allSatisfy({ doc.sections[si].paragraphs[$0.1].isCard }) else { return nil }
        return (si, locs.map(\.1).sorted())
    }

    var canGroup: Bool { groupableSelection() != nil }

    /// Cmd+G: a new subsection at the first selected card, holding the selected cards in order, one level below the
    /// subsection that card is in (at the deepest level, 5, it starts right after that subsection instead).
    func groupSelection() {
        guard let (si, idxs) = groupableSelection() else {
            if !selection.isEmpty { status = "Select two or more claims of one island to group them" }
            return
        }
        act {
            var s = doc.sections[si]
            let outer = s.groupOf[idxs[0]], first = idxs[0]
            let outerLevel = outer.flatMap { g in s.paragraphs.first { $0.id == g }?.level } ?? 1
            let moved = idxs.map { s.paragraphs[$0] }
            for k in idxs.reversed() { s.paragraphs.remove(at: k) }
            let nest = outerLevel < 5
            let lvl = nest ? outerLevel + 1 : outerLevel
            let heading = Paragraph(text: String(repeating: "#", count: lvl) + " Untitled subsection")
            let at = nest ? min(first, s.paragraphs.count) : (outer.flatMap { s.endOfGroup($0) } ?? first)
            // An end marker of its level keeps the cards that followed the first selected one out of the new subsection.
            let tail = [Paragraph(text: Markdown.endMarker(lvl))]
            s.paragraphs.insert(contentsOf: [heading] + moved + tail, at: at)
            s.normalizeGroups()
            doc.sections[si] = s
            editingGroup = heading.id
            lastSection = s.id
        }
    }

    /// Remove a group heading; its cards stay where they are, outside any group.
    func ungroup(_ gid: UUID) { act { removeGroup(gid) } }

    private func removeGroup(_ gid: UUID) {
        guard let (si, pi) = locate(gid), doc.sections[si].paragraphs[pi].kind == .group else { return }
        var s = doc.sections[si]
        // Without a heading the cards would join an open subsection of the same level or deeper before it; an end marker of
        // its level stops that, so they belong to the parent.
        let l = s.paragraphs[pi].level ?? 2
        let before = s.group(at: pi).flatMap { g in s.paragraphs.first { $0.id == g }?.level } ?? 1
        if before >= l { s.paragraphs[pi] = Paragraph(text: Markdown.endMarker(l)) } else { s.paragraphs.remove(at: pi) }
        s.normalizeGroups()
        doc.sections[si] = s
        if editingGroup == gid { editingGroup = nil }
    }

    /// Cmd+Shift+G: ungroup every group that holds a selected card.
    func ungroupSelection() {
        var gids: [UUID] = []
        for s in doc.sections {
            let of = s.groupOf
            for (k, p) in s.paragraphs.enumerated() where selection.contains(p.id) {
                if let g = of[k], !gids.contains(g) { gids.append(g) }
            }
        }
        act { for g in gids { removeGroup(g) } }
    }

    func renameGroup(_ gid: UUID, _ name: String) {
        guard let (si, pi) = locate(gid), doc.sections[si].paragraphs[pi].groupName != name else { return }
        act { doc.sections[si].paragraphs[pi].groupName = name }
    }

    /// Everything whose map rect intersects a world rect.
    func objects(in r: CGRect) -> Set<UUID> {
        Set(doc.sections.filter { islandRect($0).intersects(r) }.map(\.id) + frames().filter { $0.value.intersects(r) }.map(\.key))
    }

    /// Delete the selection; a section takes its claims with it, links touching removed claims go too.
    func deleteSelection() {
        guard !selection.isEmpty else { return }
        act {
            var gone = Set<String>()
            for s in doc.sections where selection.contains(s.id) { gone.formUnion(s.paragraphs.map(\.cid) + [s.sid]) }
            doc.sections.removeAll { selection.contains($0.id) }
            for si in doc.sections.indices {
                for p in doc.sections[si].paragraphs where selection.contains(p.id) { gone.insert(p.cid) }
                doc.sections[si].paragraphs.removeAll { selection.contains($0.id) }
                doc.sections[si].normalizeGroups()
            }
            doc.unplaced.removeAll { selection.contains($0.id) }
            dropRefs(gone)
        }
        selection = []
    }

    /// Remove `needs` and note links that point at ids that are gone.
    private func dropRefs(_ gone: Set<String>) {
        let gone = gone.subtracting([""])
        for si in doc.sections.indices {
            for pi in doc.sections[si].paragraphs.indices where doc.sections[si].paragraphs[pi].needs.contains(where: gone.contains) {
                doc.sections[si].paragraphs[pi].needs.removeAll { gone.contains($0) }
            }
        }
        for i in doc.unplaced.indices where gone.contains(doc.unplaced[i].to) { doc.unplaced[i].to = "" }
    }

    /// Islands, blocks and ideas in the selection move; claims move only with their island.
    func endGroupDrag() {
        guard let g = groupDrag else { return }
        act {
            func add(_ p: CGPoint?) -> CGPoint? { p.map { CGPoint(x: $0.x + g.width, y: $0.y + g.height) } }
            for si in doc.sections.indices {
                if selection.contains(doc.sections[si].id) { doc.sections[si].island = add(doc.sections[si].island) }
                for pi in doc.sections[si].paragraphs.indices
                where doc.sections[si].paragraphs[pi].isBlock && selection.contains(doc.sections[si].paragraphs[pi].id) {
                    doc.sections[si].paragraphs[pi].pos = add(doc.sections[si].paragraphs[pi].pos)
                }
            }
            for i in doc.unplaced.indices where selection.contains(doc.unplaced[i].id) { doc.unplaced[i].pos = add(doc.unplaced[i].pos)! }
            groupDrag = nil
        }
    }

    /// `to` now needs `from`. A new block follows the first placed claim or block linked to it into
    /// its section. From a note, `to` is the claim, block or section (island) the note points at.
    func addLink(from: UUID, to: UUID) {
        if let ni = doc.unplaced.firstIndex(where: { $0.id == from }) {
            act {
                assignIDs()
                let target = paragraph(to)?.cid ?? doc.sections.first { $0.id == to }?.sid ?? ""
                if !target.isEmpty { doc.unplaced[ni].to = target }
            }
            return
        }
        act {
            assignIDs()
            guard from != to, let (fs, fp) = locate(from), let (ts, tp) = locate(to) else { return }
            let src = doc.sections[fs].paragraphs[fp]
            if !doc.sections[ts].paragraphs[tp].needs.contains(src.cid) {
                doc.sections[ts].paragraphs[tp].needs.append(src.cid)
            }
            let dst = doc.sections[ts].paragraphs[tp]
            // A block still waiting for its first link has no section of its own to share.
            if src.autoPlace, !dst.autoPlace { move(from, toSection: doc.sections[ts].id) }
            if dst.autoPlace, !src.autoPlace { move(to, toSection: doc.sections[fs].id) }
        }
    }

    func removeNoteLink(_ id: UUID) {
        guard let i = doc.unplaced.firstIndex(where: { $0.id == id }) else { return }
        act { doc.unplaced[i].to = "" }
    }

    func removeLink(_ cid: String, from id: UUID) {
        guard let (si, pi) = locate(id) else { return }
        act { doc.sections[si].paragraphs[pi].needs.removeAll { $0 == cid } }
    }

    func removeLink(_ k: LinkKey) {
        if let src = paragraph(k.src) { removeLink(src.cid, from: k.dst) } else { removeNoteLink(k.src) }
        selectedLink = nil
    }

    /// Every drawable dependency link, colored by the source island.
    func links() -> [Link] {
        var byCid: [String: (id: UUID, order: Int, color: Color)] = [:]
        var order = 0
        for (i, s) in doc.sections.enumerated() {
            for p in s.paragraphs where !p.cid.isEmpty {
                byCid[p.cid] = (p.id, order, p.isBlock ? Hue.block : Hue.of(i))
                order += 1
            }
        }
        var r: [Link] = []
        for s in doc.sections {
            for p in s.paragraphs {
                for n in p.needs {
                    guard let src = byCid[n], let dst = byCid[p.cid], src.id != p.id else { continue }
                    r.append(Link(key: LinkKey(src: src.id, dst: p.id), color: src.color, backwards: src.order > dst.order))
                }
            }
        }
        // Note links run from the note to its claim, block or island, in a thin neutral line.
        let sections = Dictionary(doc.sections.map { ($0.sid, $0.id) }, uniquingKeysWith: { a, _ in a })
        for n in doc.unplaced where !n.to.isEmpty {
            guard let dst = byCid[n.to]?.id ?? sections[n.to] else { continue }
            r.append(Link(key: LinkKey(src: n.id, dst: dst), color: .gray, backwards: false, note: true))
        }
        return r
    }

    /// World frame of a link end: a card, block or note, or a whole island (a note linked to a section).
    func endFrame(_ id: UUID, _ fr: [UUID: CGRect]) -> CGRect? {
        fr[id] ?? doc.sections.first { $0.id == id }.map(islandRect)
    }

    /// The card (or its port) under a world point.
    func card(at w: CGPoint, slack: CGFloat = 0) -> UUID? {
        frames().first { $0.value.insetBy(dx: -slack, dy: -slack).contains(w) }?.key
    }

    /// The link whose curve passes within 8 screen points of a world point.
    func link(at w: CGPoint) -> LinkKey? {
        let fr = frames(), tol = 8 / zoom
        var best: (LinkKey, CGFloat)?
        for l in links() {
            guard let a = endFrame(l.key.src, fr), let b = endFrame(l.key.dst, fr) else { continue }
            let c = noodleControls(a, b, gap: 6 / zoom)
            var prev = c[0]
            for i in 1...40 {
                let t = CGFloat(i) / 40, u = 1 - t
                let q = CGPoint(x: u*u*u*c[0].x + 3*u*u*t*c[1].x + 3*u*t*t*c[2].x + t*t*t*c[3].x,
                                y: u*u*u*c[0].y + 3*u*u*t*c[1].y + 3*u*t*t*c[2].y + t*t*t*c[3].y)
                let d = segmentDistance(w, prev, q)
                if d < tol, d < (best?.1 ?? .infinity) { best = (l.key, d) }
                prev = q
            }
        }
        return best?.0
    }

    private func segmentDistance(_ p: CGPoint, _ a: CGPoint, _ b: CGPoint) -> CGFloat {
        let dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy
        let t = l2 == 0 ? 0 : max(0, min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2))
        return hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
    }

    /// Double Enter at the end of a paragraph: start a new paragraph after it.
    func splitParagraph(after id: UUID) {
        guard let (si, pi) = locate(id) else { return }
        act {
            let p = Paragraph()
            doc.sections[si].paragraphs.insert(p, at: pi + 1)
            focusParagraph = p.id
        }
    }

    // MARK: Sections

    func addSection(at w: CGPoint) {
        act {
            let s = DocSection(title: "Untitled", synopsis: "", island: CGPoint(x: w.x - L.islandW / 2, y: w.y - 20),
                               origTitle: "", origSynopsis: "", origIsland: nil, headerLines: ["# Untitled"], paragraphs: [])
            doc.sections.append(s)
            editingTitle = s.id
            lastSection = s.id
        }
    }

    func rename(_ sid: UUID, _ title: String) {
        guard let si = sectionIndex(sid), doc.sections[si].title != title else { return }
        act { doc.sections[si].title = title }
    }

    // MARK: Snapshot (for docs / CI; no screen-recording permission needed)

    static func snapshot(to path: String) {
        guard let w = NSApp.windows.first(where: { $0.isVisible }),
              let v = w.contentView?.superview ?? w.contentView,
              let rep = v.bitmapImageRepForCachingDisplay(in: v.bounds) else { return }
        v.cacheDisplay(in: v.bounds, to: rep)
        try? rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: path))
    }
}
