import AppKit
import SwiftUI
import UniformTypeIdentifiers

enum Hue {
    /// Muted Pages/Keynote-like hues: blue, green, orange, purple, teal, pink, yellow, sage.
    static let palette: [Color] = [
        Color(red: 0.42, green: 0.60, blue: 0.82), Color(red: 0.46, green: 0.68, blue: 0.52),
        Color(red: 0.90, green: 0.62, blue: 0.38), Color(red: 0.62, green: 0.54, blue: 0.78),
        Color(red: 0.38, green: 0.66, blue: 0.72), Color(red: 0.84, green: 0.52, blue: 0.64),
        Color(red: 0.84, green: 0.72, blue: 0.40), Color(red: 0.56, green: 0.64, blue: 0.50),
    ]
    static func of(_ i: Int) -> Color { palette[i % palette.count] }
    static let block = Color(red: 0.50, green: 0.54, blue: 0.60)
    static let water = dynamic(NSColor(white: 0.961, alpha: 1), NSColor(white: 0.12, alpha: 1))
    static let paper = Color(nsColor: .textBackgroundColor)
    static let island = dynamic(NSColor(white: 0.99, alpha: 1), NSColor(white: 0.17, alpha: 1))
    /// A claim group's nested region inside an island.
    static let group = dynamic(NSColor(white: 1, alpha: 1), NSColor(white: 0.21, alpha: 1))
    static let hairline = Color(nsColor: .separatorColor)
    static let idea = dynamic(NSColor(red: 1, green: 0.97, blue: 0.86, alpha: 1), NSColor(red: 0.28, green: 0.25, blue: 0.16, alpha: 1))
    static let well = Color.primary.opacity(0.05)
    static func dynamic(_ light: NSColor, _ dark: NSColor) -> Color {
        Color(nsColor: NSColor(name: nil) { $0.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light })
    }
}

/// A dependency: `dst` needs `src`.
struct LinkKey: Hashable { let src: UUID, dst: UUID }

struct Link: Identifiable {
    var id: LinkKey { key }
    let key: LinkKey, color: Color, backwards: Bool
    /// From an unplaced note to what it points at (`to=`), drawn thinner.
    var note = false
}

/// Bezier control points of the noodle from card `a` to card `b`: leave toward the
/// target's side; cards in one column loop out to the right.
func noodleControls(_ a: CGRect, _ b: CGRect, gap g: CGFloat = 6) -> [CGPoint] {
    if b.minX > a.maxX + 20 {
        let p0 = CGPoint(x: a.maxX + g, y: a.midY), p3 = CGPoint(x: b.minX - g, y: b.midY)
        let dx = max(50, (p3.x - p0.x) * 0.5)
        return [p0, CGPoint(x: p0.x + dx, y: p0.y), CGPoint(x: p3.x - dx, y: p3.y), p3]
    } else if b.maxX < a.minX - 20 {
        let p0 = CGPoint(x: a.minX - g, y: a.midY), p3 = CGPoint(x: b.maxX + g, y: b.midY)
        let dx = max(50, (p0.x - p3.x) * 0.5)
        return [p0, CGPoint(x: p0.x - dx, y: p0.y), CGPoint(x: p3.x + dx, y: p3.y), p3]
    }
    let p0 = CGPoint(x: a.maxX + g, y: a.midY), p3 = CGPoint(x: b.maxX + g, y: b.midY)
    let x = max(p0.x, p3.x) + 45 + abs(p3.y - p0.y) * 0.3
    return [p0, CGPoint(x: x, y: p0.y), CGPoint(x: x, y: p3.y), p3]
}

/// Retains a closure as the target of an NSMenuItem.
final class MenuAction: NSObject {
    let run: () -> Void
    init(_ run: @escaping () -> Void) { self.run = run }
    @objc func fire() { run() }
}

struct MapView: View {
    @Bindable var store: Store
    @StateVar private var panStart: CGPoint?
    @StateVar private var marqueeStart: CGPoint?
    @StateVar private var monitor: Any?

    var body: some View {
        let fr = store.frames()
        // what is done is a ghost; the island under the pointer (or of the claim under it) lifts its ghosts
        let ghosts = store.ghosts
        let lifted = store.hoveredIsland ?? store.hovered.flatMap { h in store.locate(h).map { store.doc.sections[$0.0].id } }
        ZStack(alignment: .topLeading) {
            Hue.water
                .contentShape(Rectangle())
                .gesture(DragGesture(minimumDistance: 2).onChanged { v in
                    // Shift at drag start draws a marquee, otherwise the drag pans.
                    if marqueeStart == nil, panStart == nil {
                        if NSEvent.modifierFlags.contains(.shift) { marqueeStart = v.startLocation } else { panStart = store.pan }
                    }
                    if let m = marqueeStart {
                        store.marquee = CGRect(x: min(m.x, v.location.x), y: min(m.y, v.location.y),
                                               width: abs(v.location.x - m.x), height: abs(v.location.y - m.y))
                    } else if let s = panStart {
                        store.pan = CGPoint(x: s.x + v.translation.width, y: s.y + v.translation.height)
                    }
                }.onEnded { _ in
                    if let r = store.marquee {
                        let a = store.toWorld(r.origin), b = store.toWorld(CGPoint(x: r.maxX, y: r.maxY))
                        store.selection.formUnion(store.objects(in: CGRect(x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y)))
                    }
                    store.marquee = nil
                    marqueeStart = nil
                    panStart = nil
                })
                .simultaneousGesture(SpatialTapGesture(count: 2).onEnded { v in
                    let w = store.toWorld(v.location)
                    if NSEvent.modifierFlags.contains(.option) { store.addSection(at: w) } else { store.addIdea(at: w) }
                })
                .onDrop(of: [.zoomTemplate, .fileURL], isTargeted: nil) { providers, loc in
                    store.drop(providers, at: store.toWorld(loc))
                }
            world {
                ForEach(Array(store.doc.sections.enumerated()), id: \.element.id) { i, s in
                    let lay = store.layout(s)
                    IslandView(store: store, section: s, hue: Hue.of(i), rect: store.islandRect(s),
                               groups: lay.groups.compactMap { g in s.paragraphs.first { $0.id == g.id }.map { ($0, g.rect) } },
                               ghost: ghosts.contains(s.id), lifted: lifted == s.id, ghosts: ghosts)
                }
            }
            // Drawn between islands and cards, and never hit-tested: clicks on noodles are
            // resolved by the event monitor below, cards and islands keep their own gestures.
            Noodles(store: store, frames: fr, ghosts: ghosts).allowsHitTesting(false)
            world {
                ForEach(Array(store.doc.sections.enumerated()), id: \.element.id) { i, s in
                    ForEach(s.paragraphs) { p in
                        if let f = fr[p.id] {
                            CardView(store: store, id: p.id, text: p.claim, frame: f,
                                     hue: p.isBlock ? Hue.block : Hue.of(i), para: p,
                                     ghost: ghosts.contains(p.id), lifted: !p.isBlock && lifted == s.id)
                        }
                    }
                }
                ForEach(store.doc.unplaced) { idea in
                    if let f = fr[idea.id] {
                        CardView(store: store, id: idea.id, text: idea.text, frame: f, hue: .orange, para: nil, ghost: ghosts.contains(idea.id))
                    }
                }
            }
            TemplateStrip(store: store)
            if let t = store.templateDrag {
                TemplateMini(kind: t.kind).scaleEffect(1.4).opacity(0.85)
                    .position(x: t.point.x - store.viewport.minX, y: t.point.y - store.viewport.minY)
                    .allowsHitTesting(false)
            }
            if let r = store.marquee {
                Rectangle().fill(Color.accentColor.opacity(0.12))
                    .overlay(Rectangle().stroke(Color.accentColor.opacity(0.8), lineWidth: 1))
                    .frame(width: r.width, height: r.height).offset(x: r.minX, y: r.minY)
                    .allowsHitTesting(false)
            }
        }
        .clipped()
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: {
            store.viewport = $0
            if store.needsFit { store.fitAll() }
        }
        .onContinuousHover { phase in
            if case .active(let p) = phase {
                store.pointer = p
                if store.linkingFrom != nil { store.linkPointer = store.toWorld(p) }
            } else {
                store.pointer = nil
            }
        }
        .pointerStyle(store.linkingFrom != nil ? .rectSelection : nil)
        .task(id: store.url) {
            // Refit once card heights are measured after opening a file.
            try? await Task.sleep(for: .milliseconds(300))
            if store.needsFit { store.fitAll(); store.needsFit = false }
            if let z = store.startZoom { store.zoomBy(z / store.zoom); store.startZoom = nil }
        }
        .onAppear(perform: installMonitor)
        .onDisappear { if let m = monitor { NSEvent.removeMonitor(m) }; monitor = nil }
    }

    /// Children laid out at screen size (positions, sizes and fonts times the zoom, so text is
    /// re-laid-out and stays vector-crisp; no scaleEffect or rasterizing group), then panned.
    private func world<C: View>(@ViewBuilder _ content: () -> C) -> some View {
        ZStack(alignment: .topLeading) { content() }
            .frame(width: 1, height: 1, alignment: .topLeading)
            .offset(x: store.pan.x, y: store.pan.y)
    }

    /// Runs before any SwiftUI gesture: scroll pans, pinch or Cmd+scroll zooms around the pointer,
    /// clicks near a noodle (and not on a card or port) select it, right-click on
    /// a noodle or open water shows a menu, Delete removes the selected link, Esc cancels.
    private func installMonitor() {
        guard monitor == nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(
            matching: [.scrollWheel, .magnify, .leftMouseDown, .rightMouseDown, .keyDown]) { e in
            guard store.level == .map else { return e }
            if e.type == .keyDown {
                if NSApp.keyWindow?.firstResponder is NSText { return e }
                if e.keyCode == 53, store.linkingFrom != nil || store.selectedLink != nil {
                    store.linkingFrom = nil; store.selectedLink = nil; store.linkPointer = nil
                    return nil
                }
                if e.keyCode == 51 || e.keyCode == 117 {
                    if let k = store.selectedLink { store.removeLink(k); return nil }
                    if !store.selection.isEmpty { store.deleteSelection(); return nil }
                }
                // Cmd+V with an image on the clipboard: a figure where the pointer is (else the middle of the view)
                if e.modifierFlags.contains(.command), e.charactersIgnoringModifiers == "v" {
                    let imgs = Store.pasteboardImages(.general)
                    if !imgs.isEmpty {
                        let c = store.toWorld(store.pointer ?? CGPoint(x: store.viewport.width / 2, y: store.viewport.height / 2))
                        for (k, it) in imgs.enumerated() {
                            if let r = store.importImage(data: it.data, file: it.file, ext: it.ext) {
                                store.addBlock(claim: "What \(r.name) shows", text: "![\(r.name)](\(r.rel))", at: CGPoint(x: c.x + CGFloat(k) * 30, y: c.y + CGFloat(k) * 30))
                            }
                        }
                        return nil
                    }
                }
                // Cmd+Return marks the selection done, or not done again (keyCode 36 = Return)
                if e.keyCode == 36, e.modifierFlags.contains(.command), !store.selection.isEmpty {
                    store.toggleDone(store.selection)
                    return nil
                }
                if e.modifierFlags.contains(.command), e.charactersIgnoringModifiers == "a" {
                    store.selectAll()
                    return nil
                }
                // Cmd+G groups the selected claims, Cmd+Shift+G ungroups their groups (keyCode 5 = G).
                if e.keyCode == 5, e.modifierFlags.contains(.command), !e.modifierFlags.contains(.option) {
                    if e.modifierFlags.contains(.shift) { store.ungroupSelection() } else { store.groupSelection() }
                    return nil
                }
                return e
            }
            guard let m = store.pointer,
                  !store.stripRect.contains(CGPoint(x: m.x + store.viewport.minX, y: m.y + store.viewport.minY)) else { return e }
            switch e.type {
            case .magnify:
                store.zoomBy(1 + e.magnification, at: m)
                return nil
            case .scrollWheel:
                if e.modifierFlags.contains(.command) {
                    store.zoomBy(exp(e.scrollingDeltaY * 0.01), at: m)
                } else {
                    let k: CGFloat = e.hasPreciseScrollingDeltas ? 1 : 10
                    store.pan.x += e.scrollingDeltaX * k
                    store.pan.y += e.scrollingDeltaY * k
                }
                return nil
            default:
                let w = store.toWorld(m)
                if store.card(at: w, slack: 14 / store.zoom) != nil { return e }
                let hit = store.link(at: w)
                if e.type == .leftMouseDown {
                    store.selectedLink = hit
                    if hit != nil { store.linkingFrom = nil; return nil }
                    if let f = store.linkingFrom {
                        // A note in link mode can point at a whole island.
                        if let s = store.doc.sections.last(where: { store.islandRect($0).contains(w) }) { store.addLink(from: f, to: s.id) }
                        store.linkingFrom = nil; store.linkPointer = nil; return nil
                    }
                    let onIsland = store.doc.sections.contains { store.islandRect($0).contains(w) }
                    if !onIsland, !e.modifierFlags.contains(.shift) { store.selection = [] }
                    return e
                }
                if let hit {
                    store.selectedLink = hit
                    popUp([("Remove Link", { store.removeLink(hit) })], e)
                    return nil
                }
                if store.doc.sections.contains(where: { store.islandRect($0).contains(w) }) { return e }
                popUp([("New Section Here", { store.addSection(at: w) }),
                       ("New Idea Here", { store.addIdea(at: w) }),
                       ("New Equation Here", { store.addEquation(at: w) })], e)
                return nil
            }
        }
    }

    private func popUp(_ items: [(String, () -> Void)], _ e: NSEvent) {
        guard let v = e.window?.contentView else { return }
        let menu = NSMenu()
        for (title, f) in items {
            let a = MenuAction(f)
            let it = NSMenuItem(title: title, action: #selector(MenuAction.fire), keyEquivalent: "")
            it.target = a
            it.representedObject = a
            menu.addItem(it)
        }
        NSMenu.popUpContextMenu(menu, with: e, for: v)
    }
}

/// Every dependency link as a soft bezier, recomputed from live frames on every drag frame.
struct Noodles: View {
    let store: Store
    let frames: [UUID: CGRect]
    /// What is done: a noodle touching it fades with it.
    var ghosts: Set<UUID> = []

    var body: some View {
        let links = store.links()
        // Link ends resolved up front (an island for a note linked to a section).
        var ends = frames
        for l in links where ends[l.key.dst] == nil { ends[l.key.dst] = store.endFrame(l.key.dst, frames) }
        let hovered = store.hovered, sel = store.selectedLink, fr = ends, zoom = store.zoom
        var rubber: (UUID, CGPoint)? = store.linkDrag.map { ($0.from, $0.to) }
        if rubber == nil, let f = store.linkingFrom, let p = store.linkPointer { rubber = (f, p) }
        let t = CGAffineTransform(translationX: store.pan.x, y: store.pan.y).scaledBy(x: zoom, y: zoom)
        // Geometry is mapped to screen points before stroking, so widths are constant on screen.
        return Canvas { ctx, _ in
            let k: CGFloat = 1
            for l in links {
                guard let a = fr[l.key.src], let b = fr[l.key.dst] else { continue }
                let c = noodleControls(a, b, gap: 6 / zoom).map { $0.applying(t) }
                var path = Path()
                path.move(to: c[0])
                path.addCurve(to: c[3], control1: c[1], control2: c[2])
                let selected = sel == l.key
                let lit = selected || hovered == nil || hovered == l.key.src || hovered == l.key.dst
                let w: CGFloat = (selected ? 5 : hovered != nil && lit ? 4 : 3) * k * (l.note ? 0.5 : 1)
                var color = l.color.opacity(lit ? (hovered == nil && !selected ? 0.7 : 0.95) : 0.15)
                if !selected, ghosts.contains(l.key.src) || ghosts.contains(l.key.dst) {
                    color = l.color.opacity(Ghost.opacity(hovered == l.key.src || hovered == l.key.dst))
                }
                let dash: [CGFloat] = l.backwards ? [9 * k, 9 * k] : []
                if selected {
                    ctx.stroke(path, with: .color(l.color.opacity(0.25)), style: StrokeStyle(lineWidth: w + 10 * k, lineCap: .round))
                }
                ctx.stroke(path, with: .color(color), style: StrokeStyle(lineWidth: w, lineCap: .round, dash: dash))
                let r = 3.5 * k
                ctx.fill(Path(ellipseIn: CGRect(x: c[3].x - r, y: c[3].y - r, width: 2 * r, height: 2 * r)), with: .color(color))
            }
            if let (from, w) = rubber, let a = fr[from] {
                let p0 = CGPoint(x: a.maxX, y: a.midY).applying(t), to = w.applying(t)
                var path = Path()
                path.move(to: p0)
                let dx = max(40, abs(to.x - p0.x) * 0.45)
                path.addCurve(to: to, control1: CGPoint(x: p0.x + dx, y: p0.y), control2: CGPoint(x: to.x - dx, y: to.y))
                ctx.stroke(path, with: .color(.accentColor.opacity(0.8)),
                           style: StrokeStyle(lineWidth: 4 * k, lineCap: .round, dash: [2 * k, 8 * k]))
            }
        }
    }
}

// MARK: Templates

enum Template: String, CaseIterable, Identifiable {
    case section = "Section", claim = "Claim", figure = "Figure", table = "Table"
    var id: String { rawValue }
    var symbol: String {
        switch self {
        case .section: "rectangle.split.3x1"
        case .claim: "text.quote"
        case .figure: "photo"
        case .table: "tablecells"
        }
    }
}

/// Miniature of an object, used in the palette and as the drag ghost.
struct TemplateMini: View {
    let kind: Template
    var body: some View {
        Group {
            switch kind {
            case .section:
                RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Hue.of(0).opacity(0.22))
                    .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).stroke(Hue.of(0).opacity(0.6)))
                    .overlay(VStack(spacing: 3) {
                        ForEach(0..<3, id: \.self) { _ in RoundedRectangle(cornerRadius: 2).fill(Hue.paper).frame(height: 5) }
                    }.padding(.horizontal, 6).padding(.top, 8), alignment: .top)
            case .claim:
                RoundedRectangle(cornerRadius: 4).fill(Hue.paper).frame(height: 16)
                    .overlay(RoundedRectangle(cornerRadius: 4).stroke(Color.black.opacity(0.15)))
                    .overlay(Capsule().fill(Color.secondary.opacity(0.4)).frame(height: 2.5).padding(.horizontal, 6))
            case .figure, .table:
                RoundedRectangle(cornerRadius: 7, style: .continuous).fill(Hue.paper)
                    .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).stroke(Color.black.opacity(0.15)))
                    .overlay(Image(systemName: kind == .figure ? "photo" : "tablecells").font(.system(size: 13))
                        .foregroundStyle(Hue.block))
            }
        }
        .frame(width: 40, height: 30)
    }
}

/// Strip of object templates at the top right of the map. Drag one onto the map to create it
/// there (a manual DragGesture with a ghost; toolbar-hosted drags proved unreliable). Figure and
/// Table can also be clicked to add at the center.
struct TemplateStrip: View {
    let store: Store
    var body: some View {
        HStack(spacing: 4) {
            ForEach(Template.allCases) { t in
                Image(systemName: t.symbol).font(.system(size: 14)).foregroundStyle(.secondary)
                    .frame(width: 32, height: 24)
                .contentShape(Rectangle())
                .highPriorityGesture(DragGesture(minimumDistance: 0, coordinateSpace: .global).onChanged { v in
                    if hypot(v.translation.width, v.translation.height) > 4 { store.templateDrag = (t, v.location) }
                }.onEnded { v in
                    store.templateDrag = nil
                    let local = CGPoint(x: v.location.x - store.viewport.minX, y: v.location.y - store.viewport.minY)
                    if hypot(v.translation.width, v.translation.height) <= 4 {
                        if t == .figure || t == .table { store.create(t, at: CGPoint(x: store.viewport.width / 2, y: store.viewport.height / 2)) }
                    } else if !store.stripRect.contains(v.location), CGRect(origin: .zero, size: store.viewport.size).contains(local) {
                        store.create(t, at: local)
                    }
                })
                .help(t == .figure || t == .table ? "\(t.rawValue): drag onto the map, or click to add at the center"
                                                  : "\(t.rawValue): drag onto the map")
            }
        }
        .padding(.horizontal, 8).padding(.vertical, 4)
        .background(.bar, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(Hue.hairline))
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { store.stripRect = $0 }
        .padding(8)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
    }
}

extension UTType {
    /// Same identifier as `$BUNDLE_ID.template` in make-app.sh.
    static let zoomTemplate = UTType(exportedAs: "ch.taebersold.archipelago.template")
}
