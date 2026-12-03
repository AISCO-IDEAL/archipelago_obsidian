import AppKit
import SwiftUI

/// What is done (front matter `done:`) is drawn as a ghost: faint, dashed hairline, no shadow; it rises when hovered.
enum Ghost {
    static let faint = 0.2, lifted = 0.6
    /// In Prose (struck through as well, so it can be fainter than inactive yet stay readable).
    static let prose = 0.3
    static func opacity(_ lifted: Bool) -> Double { lifted ? Self.lifted : faint }
}

/// The small check circle that marks something done (or not done again), shown on hover.
struct DoneButton: View {
    let store: Store
    let ids: Set<UUID>
    let done: Bool
    let size: CGFloat
    var body: some View {
        Button { store.toggleDone(ids) } label: {
            Image(systemName: done ? "checkmark.circle.fill" : "checkmark.circle").font(.system(size: size))
        }
        .buttonStyle(.plain).foregroundStyle(.secondary)
        .help(done ? "Mark not done (Cmd+Return)" : "Mark done: it fades on the map, nothing changes in the paper (Cmd+Return)")
    }
}

struct IslandView: View {
    let store: Store
    let section: DocSection
    let hue: Color
    let rect: CGRect
    /// Group headings with their world rects.
    var groups: [(Paragraph, CGRect)] = []
    /// Done (a ghost), and whether the pointer is on it or on one of its cards.
    var ghost = false
    var lifted = false
    var ghosts: Set<UUID> = []
    @StateVar private var draft = ""
    @FocusState private var focused: Bool

    var body: some View {
        let z = store.zoom
        let shape = RoundedRectangle(cornerRadius: 14 * z, style: .continuous)
        let content = column(z)
            .overlay(alignment: .topLeading) {
                // own top-leading stack: regions of different sizes (nested subsections) must not center on each other
                ZStack(alignment: .topLeading) {
                    ForEach(groups, id: \.0.id) { g, r in
                        GroupRegion(store: store, heading: g, sectionID: section.id, hue: hue, z: z,
                                    ghost: !ghost && ghosts.contains(g.id), lifted: lifted)
                            .frame(width: r.width * z, height: r.height * z)
                            .offset(x: (r.minX - rect.minX) * z, y: (r.minY - rect.minY) * z)
                    }
                }
            }
        content
            .frame(width: rect.width * z, height: rect.height * z)
            .opacity(ghost || store.isOn(section.id) ? 1 : 0.45)
            .background(Hue.island)
            .clipShape(shape)
            .overlay(shape.stroke(Hue.hairline, style: StrokeStyle(lineWidth: 1, dash: ghost ? [4 * z, 3 * z] : [])))
            .shadow(color: .black.opacity(ghost ? 0 : store.islandDrag?.id == section.id ? 0.16 : 0.06), radius: 8 * z, y: 2 * z)
            .opacity(ghost ? Ghost.opacity(lifted) : 1)
            .overlay { if store.selection.contains(section.id) || store.linkTarget == section.id { shape.stroke(Color.accentColor, lineWidth: 2) } }
            .contentShape(shape)
            .onHover { h in
                if store.snapshotting { return }
                if h { store.hoveredIsland = section.id } else if store.hoveredIsland == section.id { store.hoveredIsland = nil }
            }
            .contextMenu {
                Button(ghost ? "Mark Not Done" : "Mark Done") { store.toggleDone(store.selection.contains(section.id) ? store.selection : [section.id]) }
            }
            .offset(x: rect.minX * z, y: rect.minY * z)
            .onTapGesture { store.select(section.id) }
            .gesture(DragGesture(minimumDistance: 2, coordinateSpace: .global).onChanged { v in
                store.lastSection = section.id
                let d = CGSize(width: v.translation.width / store.zoom, height: v.translation.height / store.zoom)
                if store.selection.contains(section.id) && store.selection.count > 1 { store.groupDrag = d }
                else { store.islandDrag = Drag(id: section.id, offset: d) }
            }.onEnded { _ in
                if store.groupDrag != nil { store.endGroupDrag() } else { store.endIslandDrag() }
            })
    }

    private func column(_ z: CGFloat) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                if store.editingTitle == section.id {
                    TextField("Section title", text: $draft)
                        .textFieldStyle(.plain).focused($focused)
                        .onAppear { draft = section.title; focused = true }
                        .onSubmit { commit() }
                        .onExitCommand { store.editingTitle = nil }
                        .onChange(of: focused) { if !focused, store.editingTitle == section.id { commit() } }
                } else {
                    Text(section.title.isEmpty ? "Untitled" : section.title).lineLimit(1)
                        .onTapGesture(count: 2) { store.editingTitle = section.id }
                        .help("Double-click to rename")
                    Spacer(minLength: 0)
                }
            }
            .font(Paper.serif(15 * z, .semibold))
            .overlay(alignment: .trailing) {
                HStack(spacing: 6 * z) {
                    if store.hoveredIsland == section.id { DoneButton(store: store, ids: [section.id], done: ghost, size: 13 * z) }
                    // in the paper or not (front matter `inactive:`, as the plugin keeps it)
                    Toggle("", isOn: Binding(get: { store.isOn(section.id) }, set: { _ in store.toggle(section.id) }))
                        .toggleStyle(.switch).controlSize(.mini).labelsHidden().scaleEffect(z)
                }
                    .padding(.trailing, 10 * z)
                    .help(store.isOn(section.id) ? "In the paper. Switch off to leave it out of Prose and LaTeX." : "Not in the paper. Switch on to put it back.")
            }
            .padding(.horizontal, 16 * z).frame(height: L.header * z)
            .background(hue.opacity(0.12))
            Spacer(minLength: 0)
            HStack(spacing: 0) {
                Button { store.addClaim(to: section.id) } label: {
                    Label("Add claim", systemImage: "plus").font(.system(size: 10 * z))
                        .frame(maxWidth: .infinity).frame(height: L.addH * z).contentShape(Rectangle())
                }
                Button { store.addSubsection(to: section.id, under: nil) } label: {
                    Label("Add subsection", systemImage: "plus").font(.system(size: 10 * z))
                        .frame(maxWidth: .infinity).frame(height: L.addH * z).contentShape(Rectangle())
                }
            }
            .buttonStyle(.plain).foregroundStyle(hue.opacity(0.9))
            .padding(.bottom, (L.pad - 6) * z)
        }
    }

    private func commit() {
        store.editingTitle = nil
        store.rename(section.id, Markdown.trimmed(draft).isEmpty ? "Untitled" : Markdown.trimmed(draft))
    }
}

/// A claim group on the map: a lighter nested region inside the island, with its name as a label
/// on top. Click the label to rename (Enter commits, Esc cancels); right-click to ungroup.
/// The region itself takes no hits, so drags on it still move the island.
struct GroupRegion: View {
    let store: Store
    let heading: Paragraph
    let sectionID: UUID
    let hue: Color
    let z: CGFloat
    /// Done (a ghost; an island that is done fades it as a whole instead), and whether the pointer is on its island.
    var ghost = false
    var lifted = false
    @StateVar private var draft = ""
    @StateVar private var hover = false
    @FocusState private var focused: Bool

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 10 * z, style: .continuous)
        ZStack(alignment: .topLeading) {
            shape.fill(Hue.group).overlay(shape.fill(hue.opacity(0.07)))
                .overlay(shape.stroke(hue.opacity(ghost ? 0.6 : 0.28), style: StrokeStyle(lineWidth: 1, dash: ghost ? [4 * z, 3 * z] : [])))
                .allowsHitTesting(false)
            HStack(spacing: 6 * z) {
                label
                if hover { DoneButton(store: store, ids: [heading.id], done: store.isDone(heading.id), size: 11 * z) }
            }
                .font(.system(size: 11 * z, weight: .semibold))
                .foregroundStyle(hue.opacity(0.95))
                .padding(.horizontal, 10 * z)
                .frame(height: L.groupHeader * z)
                .onHover { hover = $0 }
        }
        .opacity(ghost ? Ghost.opacity(lifted || hover) : 1)
    }

    @ViewBuilder private var label: some View {
        if store.editingGroup == heading.id {
            TextField("Group name", text: $draft)
                .textFieldStyle(.plain).focused($focused)
                .frame(width: (L.cardW - 20) * z)
                .onAppear { draft = heading.groupName; focused = true }
                .onSubmit { commit() }
                .onExitCommand { store.editingGroup = nil }
                .onChange(of: focused) { if !focused, store.editingGroup == heading.id { commit() } }
        } else {
            Text(heading.groupName.isEmpty ? "Untitled group" : heading.groupName).lineLimit(1)
                .contentShape(Rectangle())
                .onTapGesture { store.editingGroup = heading.id }
                .help("Click to rename")
                .contextMenu {
                    Button("Rename Subsection") { store.editingGroup = heading.id }
                    Button(store.isDone(heading.id) ? "Mark Not Done" : "Mark Done") { store.toggleDone([heading.id]) }
                    Button("Add Subsection Inside") { store.addSubsection(to: sectionID, under: heading.id) }
                    Button("Remove Heading, Keep Contents") { store.ungroup(heading.id) }
                    Button("Delete Subsection and Contents", role: .destructive) { store.deleteSubsection(heading.id) }
                }
        }
    }

    private func commit() {
        store.editingGroup = nil
        let t = Markdown.trimmed(draft)
        store.renameGroup(heading.id, t.isEmpty ? "Untitled group" : t)
    }
}

/// A claim inside an island, a free-floating figure/table/equation block, or an unplaced idea (para == nil).
///
/// Hit layering, top to bottom: link port, resize handles (blocks), card body (tap/drag/menu),
/// then the island underneath, then the water (pan).
struct CardView: View {
    @Bindable var store: Store
    let id: UUID
    let text: String
    let frame: CGRect
    let hue: Color
    let para: Paragraph?
    /// Done (or in an island or subsection that is done): drawn as a ghost; lifted when the pointer is on it or its island.
    var ghost = false
    var lifted = false
    @FocusState private var focused: Bool

    var body: some View {
        let isBlock = para?.isBlock ?? false
        let dragging = store.cardDrag?.id == id
        let target = store.linkTarget == id || (store.linkingFrom != nil && store.linkingFrom != id && store.hovered == id)
        let lit = store.hovered == id || target
        let selected = store.selection.contains(id)
        let z = store.zoom
        let radius: CGFloat = (isBlock ? 10 : 8) * z
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        VStack(alignment: .leading, spacing: 6 * z) {
            if para == nil {
                Text("UNPLACED IDEA").font(.system(size: 9 * z, weight: .semibold)).foregroundStyle(.orange.opacity(0.8))
            }
            if let para, isBlock {
                BlockThumb(store: store, p: para, z: z)
            }
            HStack(alignment: .firstTextBaseline, spacing: 6 * z) {
                if store.editing == id {
                    TextField("(no claim)", text: store.claimBinding(id), axis: .vertical)
                        .textFieldStyle(.plain).focused($focused)
                        .onAppear { focused = true }
                        .onSubmit { store.editing = nil }
                        .onChange(of: focused) { if !focused, store.editing == id { store.editing = nil } }
                } else {
                    Text(text.isEmpty ? "(no claim)" : text)
                        .foregroundStyle(text.isEmpty ? .tertiary : .primary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                if let para, !isBlock, Markdown.trimmed(para.text).isEmpty {
                    Image(systemName: "circle.dashed").font(.system(size: 9 * z)).foregroundStyle(.tertiary)
                        .help("No prose yet")
                }
            }
            .font(.system(size: (isBlock ? 12 : 13) * z))
        }
        .padding(.horizontal, 12 * z).padding(.vertical, 8 * z)
        .frame(width: frame.width * z, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
        .background(shape.fill(para == nil ? Hue.idea : Hue.paper))
        .overlay(shape.stroke(target || selected ? Color.accentColor : Hue.hairline,
                              style: StrokeStyle(lineWidth: target || selected ? 2 : 1, dash: ghost && !(target || selected) ? [4 * z, 3 * z] : [])))
        .overlay(alignment: .topTrailing) {
            if store.hovered == id, para == nil || para?.cid.isEmpty == false {
                DoneButton(store: store, ids: store.selection.contains(id) ? store.selection : [id], done: store.isDone(id), size: 11 * z)
                    .padding(4 * z)
            }
        }
        .shadow(color: .black.opacity(ghost ? 0 : dragging ? 0.2 : lit ? 0.12 : 0.04), radius: (dragging ? 12 : lit ? 6 : 2) * z,
                y: (dragging ? 6 : lit ? 3 : 1) * z)
        .offset(y: lit && !dragging ? -1 : 0)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { store.heights[id] = $0 / store.zoom }
        .contentShape(shape)
        .onTapGesture { tapped() }
        .onHover { h in
            if store.snapshotting { return }
            if h { store.hovered = id } else if store.hovered == id { store.hovered = nil }
        }
        .gesture(DragGesture(minimumDistance: 3, coordinateSpace: .global).onChanged { v in
            let d = CGSize(width: v.translation.width / store.zoom, height: v.translation.height / store.zoom)
            if store.selection.contains(id) && store.selection.count > 1 { store.groupDrag = d }
            else { store.cardDrag = Drag(id: id, offset: d) }
            if let (si, _) = store.locate(id) { store.lastSection = store.doc.sections[si].id }
        }.onEnded { _ in
            if store.groupDrag != nil { store.endGroupDrag() } else { store.endCardDrag() }
        })
        .opacity(ghost ? Ghost.opacity(lifted || store.hovered == id) : isBlock && !store.isOn(id) ? 0.45 : 1)
        .contextMenu { menu }
        .overlay { if let para, isBlock { ResizeHandles(store: store, p: para) } }
        .overlay(alignment: .trailing) { port }
        .zIndex(dragging ? 1 : 0)
        .offset(x: frame.minX * z, y: frame.minY * z)
    }

    private func tapped() {
        if let from = store.linkingFrom {
            if from != id, para != nil { store.addLink(from: from, to: id) }
            store.linkingFrom = nil
            store.linkPointer = nil
        } else if store.selection == [id], !NSEvent.modifierFlags.contains(.shift) {
            store.editing = id
        } else {
            store.select(id)
        }
    }

    /// Drag from this dot onto another card (that card then depends on this one),
    /// or click it to enter linking mode and click the target card.
    private var port: some View {
        let active = store.linkingFrom == id
        return Circle().fill(active ? Color.accentColor : hue)
            .frame(width: active ? 13 : 9, height: active ? 13 : 9)
            .overlay(Circle().stroke(.white, lineWidth: 2))
            .shadow(color: active ? Color.accentColor.opacity(0.6) : .clear, radius: 5)
            .frame(width: 22, height: 22)
            .contentShape(Circle())
            .offset(x: 11)
            .highPriorityGesture(DragGesture(minimumDistance: 0, coordinateSpace: .global).onChanged { v in
                guard hypot(v.translation.width, v.translation.height) > 3 else { return }
                let w = store.toWorld(CGPoint(x: v.location.x - store.viewport.minX, y: v.location.y - store.viewport.minY))
                store.linkDrag = (id, w)
                let hit = store.card(at: w)
                store.linkTarget = hit == id || store.paragraph(hit ?? id) == nil ? nil : hit
                // A note can also point at a whole island.
                if para == nil, store.linkTarget == nil {
                    store.linkTarget = store.doc.sections.last { store.islandRect($0).contains(w) }?.id
                }
            }.onEnded { v in
                if hypot(v.translation.width, v.translation.height) <= 3 {
                    store.linkingFrom = active ? nil : id
                    store.linkPointer = nil
                } else if let t = store.linkTarget {
                    store.addLink(from: id, to: t)
                }
                store.linkDrag = nil
                store.linkTarget = nil
            })
            .help(para == nil ? "Drag onto a section, claim or figure, or click then click one: this note points at it"
                              : "Drag onto another card, or click then click a card: that card depends on this one")
    }

    @ViewBuilder private var menu: some View {
        if store.selection.contains(id), store.canGroup {
            Button("Group") { store.groupSelection() }
            Divider()
        }
        if para?.isBlock == true {
            Button(store.isOn(id) ? "Leave Out of the Paper" : "Put Back into the Paper") { store.toggle(id) }
        }
        Button(store.isDone(id) ? "Mark Not Done" : "Mark Done") { store.toggleDone(store.selection.contains(id) ? store.selection : [id]) }
        Divider()
        if let para {
            Menu("Link to…") {
                ForEach(store.doc.sections) { s in
                    Section(s.title) {
                        ForEach(s.paragraphs.filter { $0.id != id && !$0.cid.isEmpty }) { q in
                            Button(String((q.claim.isEmpty ? q.cid : q.claim).prefix(60))) { store.addLink(from: id, to: q.id) }
                        }
                    }
                }
            }
            if !para.needs.isEmpty {
                Section("Depends on") {
                    ForEach(para.needs, id: \.self) { cid in
                        Button("Remove link from \(cid): \(store.claimText(cid).prefix(40))") {
                            store.removeLink(cid, from: id)
                        }
                    }
                }
            }
            Divider()
            Menu(para.isBlock ? "Place in Section…" : "Move to Section") {
                ForEach(store.doc.sections) { s in Button(s.title) { store.move(id, toSection: s.id) } }
            }
        }
        if para == nil, let note = store.doc.unplaced.first(where: { $0.id == id }) {
            Menu("Link to…") {
                ForEach(store.doc.sections) { s in
                    Section(s.title) {
                        Button("Section: \(s.title)") { store.addLink(from: id, to: s.id) }
                        ForEach(s.paragraphs.filter { !$0.cid.isEmpty }) { q in
                            Button(String((q.claim.isEmpty ? q.cid : q.claim).prefix(60))) { store.addLink(from: id, to: q.id) }
                        }
                    }
                }
            }
            if !note.to.isEmpty {
                Button("Remove link to \(note.to)") { store.removeNoteLink(id) }
            }
            Divider()
        }
        Button("Edit Claim") { store.editing = id }
        Button("Delete", role: .destructive) { store.delete(id) }
    }
}

/// Grab zones on a block's right edge, bottom edge (figures) and bottom-right corner.
struct ResizeHandles: View {
    let store: Store
    let p: Paragraph

    var body: some View {
        let fig = p.kind == .figure
        ZStack(alignment: .bottomTrailing) {
            zone(.trailing).frame(width: 10).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .trailing)
            if fig { zone(.bottom).frame(height: 10).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom) }
            zone(.bottomTrailing).frame(width: 16, height: 16)
                .overlay(Image(systemName: "line.diagonal").font(.system(size: 8)).rotationEffect(.degrees(90))
                    .foregroundStyle(.tertiary).allowsHitTesting(false))
        }
    }

    private func zone(_ pos: FrameResizePosition) -> some View {
        Color.clear.contentShape(Rectangle())
            .pointerStyle(.frameResize(position: pos))
            .highPriorityGesture(DragGesture(minimumDistance: 1, coordinateSpace: .global).onChanged { v in
                let dx = v.translation.width / store.zoom, dy = v.translation.height / store.zoom
                var aspect: CGFloat = 1
                if let f = p.figure, let s = store.image(f.path)?.size, s.height > 0 { aspect = s.width / s.height }
                let d: CGFloat = switch pos {
                case .trailing: dx
                case .bottom: dy * aspect
                default: p.kind == .figure && abs(dy * aspect) > abs(dx) ? dy * aspect : dx
                }
                store.resizeDrag = Drag(id: p.id, offset: CGSize(width: d, height: 0))
            }.onEnded { _ in store.endResize() })
    }
}

/// Thumbnail of a figure, table or equation block.
struct BlockThumb: View {
    let store: Store
    let p: Paragraph
    let z: CGFloat
    var body: some View {
        switch p.kind {
        case .figure:
            if let f = p.figure, let img = store.image(f.path) {
                Image(nsImage: img).resizable().aspectRatio(contentMode: .fit)
                    .frame(maxWidth: .infinity).clipShape(RoundedRectangle(cornerRadius: 6 * z))
            } else {
                Label(p.figure?.path ?? "figure", systemImage: "photo").font(.system(size: 11 * z)).foregroundStyle(.secondary)
            }
        case .table:
            TableGrid(store: store, id: p.id, rows: p.tableRows, size: 10 * z, z: z)
        case .equation:
            EquationField(store: store, p: p, size: 11 * z)
                .frame(maxWidth: .infinity).padding(6 * z)
                .background(RoundedRectangle(cornerRadius: 6 * z).fill(Hue.well))
        case .prose, .group, .groupEnd:
            EmptyView()
        }
    }
}

/// Equation source, rendered in monospace; click to edit it in place, click away to finish.
struct EquationField: View {
    let store: Store
    let p: Paragraph
    let size: CGFloat
    @FocusState private var focused: Bool

    var body: some View {
        if store.editingEquation == p.id {
            TextField("equation", text: store.equationBinding(p.id), axis: .vertical)
                .textFieldStyle(.plain).font(.system(size: size, design: .monospaced))
                .focused($focused)
                .onAppear { focused = true }
                .onSubmit { store.editingEquation = nil }
                .onExitCommand { store.editingEquation = nil }
                .onChange(of: focused) { if !focused, store.editingEquation == p.id { store.editingEquation = nil } }
        } else {
            Text(p.equation.isEmpty ? "(empty equation)" : p.equation)
                .font(.system(size: size, design: .monospaced)).foregroundStyle(.secondary)
                .contentShape(Rectangle())
                .onTapGesture { store.editingEquation = p.id }
                .help("Click to edit the equation")
        }
    }
}

struct CellRef: Hashable { let id: UUID, r: Int, c: Int }

/// A table edited in place: click a cell to edit it, Tab / Shift+Tab / Enter move, Esc ends.
/// Hovering shows "+" on the right (add column) and bottom (add row); right-click deletes.
struct TableGrid: View {
    let store: Store
    let id: UUID
    let rows: [[String]]
    let size: CGFloat
    let z: CGFloat
    @StateVar private var hover = false

    var body: some View {
        let cols = max(1, rows.map(\.count).max() ?? 1)
        VStack(alignment: .leading, spacing: 2 * z) {
            Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                    ForEach(rows.indices, id: \.self) { r in
                        GridRow { ForEach(0..<cols, id: \.self) { c in cell(r, c) } }
                        if r < rows.count - 1 { Divider().gridCellUnsizedAxes(.horizontal) }
                    }
                }
                .background(Hue.paper)
                .clipShape(RoundedRectangle(cornerRadius: 4 * z))
                .overlay(RoundedRectangle(cornerRadius: 4 * z).stroke(Hue.hairline))
                .overlay(alignment: .trailing) {
                    if hover {
                        plus("Add column") { store.editTable(id) { r in r = r.map { $0 + Array(repeating: "", count: max(0, cols + 1 - $0.count)) } } }
                            .offset(x: max(9, size) + 4)
                    }
                }
                .overlay(alignment: .bottom) {
                    if hover { plus("Add row") { store.editTable(id) { r in r.append(Array(repeating: "", count: cols)) } }.offset(y: max(9, size) + 4) }
                }
        }
        .onHover { hover = $0 }
    }

    private func plus(_ help: String, _ f: @escaping () -> Void) -> some View {
        Button(action: f) { Image(systemName: "plus.circle.fill").font(.system(size: max(9, size))) }
            .buttonStyle(.plain).foregroundStyle(Color.accentColor.opacity(0.8)).help(help)
    }

    private func cell(_ r: Int, _ c: Int) -> some View {
        let text = c < rows[r].count ? rows[r][c] : ""
        let ref = CellRef(id: id, r: r, c: c)
        return Group {
            if store.editingCell == ref {
                CellField(store: store, ref: ref, rows: rows.count, cols: max(1, rows.map(\.count).max() ?? 1))
            } else {
                Text(text.isEmpty ? " " : text).lineLimit(1)
            }
        }
        .font(.system(size: size, weight: r == 0 ? .semibold : .regular))
        .padding(.horizontal, 6 * z).padding(.vertical, 3 * z)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(r == 0 ? Hue.well : .clear)
        .contentShape(Rectangle())
        .onTapGesture { store.editingCell = ref }
        .contextMenu {
            Button("Delete Row") { store.editTable(id) { $0.remove(at: r) } }.disabled(rows.count <= 1)
            Button("Delete Column") { store.editTable(id) { rs in rs = rs.map { var x = $0; if c < x.count { x.remove(at: c) }; return x } } }
        }
    }
}

struct CellField: View {
    let store: Store
    let ref: CellRef
    let rows: Int
    let cols: Int
    @FocusState private var focused: Bool

    var body: some View {
        TextField("", text: store.cellBinding(ref))
            .textFieldStyle(.plain).focused($focused)
            .onAppear { focused = true }
            .onSubmit { move(ref.r + 1 < rows ? CellRef(id: ref.id, r: ref.r + 1, c: ref.c) : nil) }
            .onExitCommand { move(nil) }
            .onKeyPress(keys: [.tab, KeyEquivalent("\u{19}")]) { k in
                let i = ref.r * cols + ref.c + (k.modifiers.contains(.shift) || k.key == KeyEquivalent("\u{19}") ? -1 : 1)
                move(i >= 0 && i < rows * cols ? CellRef(id: ref.id, r: i / cols, c: i % cols) : nil)
                return .handled
            }
            .onChange(of: focused) { if !focused, store.editingCell == ref { store.editingCell = nil } }
    }

    private func move(_ to: CellRef?) { store.editingCell = to }
}
