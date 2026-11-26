import AppKit
import SwiftUI

enum Paper {
    static func serif(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight, design: .serif)
    }
    static let body = serif(13)
    static let surround = Hue.water
}

struct ContentView: View {
    @Bindable var store: Store

    var body: some View {
        ZStack {
            if store.url == nil && !store.isUntitled {
                Paper.surround.ignoresSafeArea()
                WelcomeView(store: store)
            } else if store.level == .map {
                MapView(store: store).transition(.opacity)
            } else {
                ProseView(store: store).transition(.opacity)
            }
        }
        .preferredColorScheme(CommandLine.arguments.contains("--light") ? .light : nil)
        .navigationTitle(store.url?.lastPathComponent ?? (store.isUntitled ? "Untitled" : appName))
        .toolbar {
            // The welcome window shows only the icon, name, buttons and recents: no level control.
            let hasDoc = store.url != nil || store.isUntitled
            ToolbarItem(placement: .principal) {
                if hasDoc {
                    Picker("Level", selection: Binding(get: { store.level }, set: { store.setLevel($0) })) {
                        ForEach(Level.allCases) { Text($0.name).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .frame(width: 180)
                }
            }
            ToolbarItemGroup(placement: .automatic) {
                if hasDoc && store.level == .map {
                    Button { store.fitAll() } label: { Label("Fit All", systemImage: "arrow.up.left.and.arrow.down.right") }
                        .help("Fit all (Cmd+0)")
                }
                if !store.status.isEmpty { Text(store.status).font(.caption).foregroundStyle(.secondary) }
            }
        }
        .fileImporter(isPresented: $store.showImporter, allowedContentTypes: [.archipelagoDoc, .markdownFile, .plainText]) { r in
            if case .success(let u) = r { store.open(u) }
        }
        .onChange(of: store.doc) { store.docChanged() }
    }
}

struct WelcomeView: View {
    let store: Store
    var body: some View {
        VStack(spacing: 14) {
            Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 96, height: 96)
            Text(appName).font(Paper.serif(40, .semibold))
            HStack(spacing: 12) {
                Button("New Document") { store.newDocument() }
                Button("Open…") { store.showImporter = true }.keyboardShortcut(.defaultAction)
            }
            .controlSize(.large)
            .padding(.top, 4)
            if !store.status.isEmpty { Text(store.status).font(.caption).foregroundStyle(.red) }
            if !store.recents.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Recent").font(.caption).foregroundStyle(.secondary).padding(.leading, 8).padding(.bottom, 2)
                    ForEach(store.recents, id: \.self) { RecentRow(url: $0) { store.open($0) } }
                }
                .frame(width: 360)
                .padding(.top, 18)
            }
        }
    }
}

struct RecentRow: View {
    let url: URL
    let action: (URL) -> Void
    @StateVar private var hover = false
    var body: some View {
        Button { action(url) } label: {
            HStack(spacing: 8) {
                Image(systemName: "doc.text").foregroundStyle(.secondary)
                VStack(alignment: .leading, spacing: 1) {
                    Text(url.lastPathComponent).lineLimit(1)
                    Text((url.deletingLastPathComponent().path as NSString).abbreviatingWithTildeInPath)
                        .font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 8).padding(.vertical, 5)
            .contentShape(Rectangle())
            .background(RoundedRectangle(cornerRadius: 6).fill(hover ? Color.primary.opacity(0.07) : .clear))
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .help(url.path)
    }
}

// MARK: Prose

struct ProseView: View {
    @Bindable var store: Store
    @StateVar private var highlight: UUID?
    static let margin: CGFloat = 200, gutter: CGFloat = 22

    var body: some View {
        // cid -> (paragraph, section index), for dependency dots.
        var deps: [String: (UUID, Int)] = [:]
        for (i, s) in store.doc.sections.enumerated() { for p in s.paragraphs where !p.cid.isEmpty { deps[p.cid] = (p.id, i) } }
        return ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    VStack(spacing: 8) {
                        TextField("Untitled paper", text: $store.doc.title, axis: .vertical)
                            .textFieldStyle(.plain).font(Paper.serif(26, .semibold))
                        TextField("One sentence for the whole paper", text: $store.doc.thesis, axis: .vertical)
                            .textFieldStyle(.plain).font(Paper.serif(14)).italic().foregroundStyle(.secondary)
                    }
                    .multilineTextAlignment(.center)
                    .padding(.leading, Self.margin + Self.gutter).padding(.bottom, 24)
                    ForEach(Array($store.doc.sections.enumerated()), id: \.element.id) { i, $s in
                        HStack(alignment: .center, spacing: 10) {
                            RoundedRectangle(cornerRadius: 2).fill(Hue.of(i)).frame(width: 3, height: 20)
                            TextField("Section title", text: $s.title).textFieldStyle(.plain)
                        }
                        .font(Paper.serif(17, .semibold))
                        .padding(.leading, Self.margin + Self.gutter - 14)
                        .padding(.top, 26).padding(.bottom, 8)
                        .id(s.id)
                        let of = s.groupOf
                        ForEach(Array($s.paragraphs.enumerated()), id: \.element.id) { k, $p in
                            if p.kind == .group {
                                GroupHeading(p: $p, hue: Hue.of(i)).id(p.id)
                            } else if p.kind == .groupEnd {
                                Color.clear.frame(height: 0)
                            } else {
                                HStack(alignment: .top, spacing: Self.gutter) {
                                    MarginNote(p: $p, hue: Hue.of(i), deps: deps, highlight: $highlight) { id in
                                        withAnimation { proxy.scrollTo(id, anchor: .center) }
                                    }
                                    ProseBlock(store: store, sectionID: s.id, p: $p)
                                }
                                .padding(.vertical, 3)
                                .background(RoundedRectangle(cornerRadius: 6)
                                    .fill(highlight == p.id ? Hue.of(i).opacity(0.12) : .clear)
                                    .padding(.leading, Self.margin + Self.gutter - 8).padding(.trailing, -8))
                                .padding(.bottom, 9)
                                .background(alignment: .leading) { if of[k] != nil { GroupRail(hue: Hue.of(i)) } }
                                .id(p.id)
                            }
                        }
                    }
                }
                .frame(maxWidth: 640 + Self.margin + Self.gutter, alignment: .leading)
                .padding(.leading, 36).padding(.trailing, 72).padding(.vertical, 64)
                .background(RoundedRectangle(cornerRadius: 2).fill(Hue.paper).shadow(color: .black.opacity(0.06), radius: 12, y: 2))
                .padding(.vertical, 36).padding(.horizontal, 24)
                .frame(maxWidth: .infinity)
            }
            .task {
                // Editors pull the scroll view while laying out; jump once they settle.
                try? await Task.sleep(for: .milliseconds(200))
                if let id = store.lastSection { proxy.scrollTo(id, anchor: .top) }
            }
        }
        .background(Paper.surround)
    }
}

/// The thin bar down the left margin beside every paragraph of a claim group.
struct GroupRail: View {
    let hue: Color
    var body: some View {
        // Opaque and overlapping its neighbours by a point, so row segments join without seams.
        Rectangle().fill(hue.mix(with: Hue.paper, by: 0.45)).frame(width: 2).padding(.vertical, -0.5).padding(.leading, 2)
    }
}

/// A `## Group` heading in Prose: the group name in small caps at the top of the rail in the
/// margin, and as a subsection title beside a thinner bar in the section's hue. Both are editable.
struct GroupHeading: View {
    @Binding var p: Paragraph
    let hue: Color

    var body: some View {
        HStack(alignment: .center, spacing: 0) {
            TextField("group", text: $p.groupName)
                .textFieldStyle(.plain)
                .font(.system(size: 10, weight: .semibold).smallCaps())
                .tracking(0.6)
                .foregroundStyle(hue.opacity(0.9))
                .padding(.leading, 12)
                .frame(width: ProseView.margin + ProseView.gutter - 14, alignment: .leading)
            RoundedRectangle(cornerRadius: 1).fill(hue.opacity(0.8)).frame(width: 2, height: 15)
                .padding(.leading, 0.5).padding(.trailing, 10.5)
            TextField("Group title", text: $p.groupName).textFieldStyle(.plain)
                .font(Paper.serif(14, .semibold))
        }
        .padding(.top, 4).padding(.bottom, 12)
        .background(alignment: .leading) { GroupRail(hue: hue) }
        .padding(.top, 8)
    }
}

/// The claim in the left margin, right-aligned toward the text, with one dot per dependency.
struct MarginNote: View {
    @Binding var p: Paragraph
    let hue: Color
    let deps: [String: (UUID, Int)]
    @Binding var highlight: UUID?
    let jump: (UUID) -> Void
    @StateVar private var hover = false

    var body: some View {
        VStack(alignment: .trailing, spacing: 5) {
            TextField("", text: $p.claim, prompt: Text(hover ? "add claim" : "").foregroundStyle(.tertiary), axis: .vertical)
                .textFieldStyle(.plain)
                .font(.system(size: 11))
                .foregroundStyle(hue.opacity(0.8))
                .multilineTextAlignment(.trailing)
            if !p.needs.isEmpty {
                HStack(spacing: 5) {
                    ForEach(p.needs, id: \.self) { cid in
                        if let (id, si) = deps[cid] {
                            Circle().fill(Hue.of(si)).frame(width: 7, height: 7)
                                .padding(2).contentShape(Circle())
                                .onHover { highlight = $0 ? id : (highlight == id ? nil : highlight) }
                                .onTapGesture { jump(id) }
                                .help("Depends on \(cid)")
                        }
                    }
                }
            }
        }
        .padding(.top, 4)
        // Leaves room for the group rail at the far left of the margin.
        .frame(width: ProseView.margin - 16, alignment: .trailing)
        .padding(.leading, 16)
        .onHover { hover = $0 }
    }
}

struct ProseBlock: View {
    let store: Store
    let sectionID: UUID
    @Binding var p: Paragraph
    @StateVar private var source = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if p.kind == .prose {
                ParagraphEditor(text: $p.text, id: p.id, store: store)
                    .overlay(alignment: .topLeading) {
                        if p.text.isEmpty {
                            Text("Write this paragraph…").font(Paper.serif(13)).foregroundStyle(.tertiary)
                                .padding(.leading, 5).padding(.top, 3).allowsHitTesting(false)
                        }
                    }
            } else if p.kind == .table {
                TableGrid(store: store, id: p.id, rows: p.tableRows, size: 13, z: 1).padding(.horizontal, 5)
            } else {
                rendered
                    .frame(maxWidth: .infinity)
                    .contentShape(Rectangle())
                    .onTapGesture { source.toggle(); store.lastSection = sectionID }
                    .help("Click to edit the Markdown source")
                if source { GrowingEditor(text: $p.text, font: .system(size: 12, design: .monospaced), spacing: 2) }
            }
        }
    }

    @ViewBuilder private var rendered: some View {
        switch p.kind {
        case .figure:
            VStack(spacing: 6) {
                if let f = p.figure, let img = store.image(f.path) {
                    Image(nsImage: img).resizable().aspectRatio(contentMode: .fit).frame(maxHeight: 300)
                } else {
                    Label("Missing image \(p.figure?.path ?? "")", systemImage: "photo").foregroundStyle(.secondary)
                }
                Text(p.figure?.caption ?? "").font(Paper.serif(13)).italic().foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            .padding(.vertical, 6)
        case .table:
            Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                ForEach(Array(p.tableRows.enumerated()), id: \.offset) { r, row in
                    GridRow {
                        ForEach(Array(row.enumerated()), id: \.offset) { _, c in
                            Text(c).font(Paper.serif(13, r == 0 ? .semibold : .regular))
                                .padding(.horizontal, 12).padding(.vertical, 5)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(r == 0 ? Hue.well : .clear)
                        }
                    }
                    if r < p.tableRows.count - 1 { Divider().gridCellUnsizedAxes(.horizontal) }
                }
            }
            .overlay(Rectangle().stroke(Color.black.opacity(0.15)))
            .padding(.horizontal, 5)
        case .equation:
            Text(p.equation).font(.system(size: 14, design: .monospaced))
                .frame(maxWidth: .infinity).padding(.vertical, 12)
                .background(RoundedRectangle(cornerRadius: 4).fill(Hue.well))
                .padding(.horizontal, 5)
        case .prose, .group, .groupEnd:
            EmptyView()
        }
    }
}

/// TextEditor that grows with its content instead of scrolling.
struct GrowingEditor: View {
    @Binding var text: String
    var font: Font = Paper.body
    var spacing: CGFloat = 5
    var placeholder = "Write this paragraph…"
    var body: some View {
        ZStack(alignment: .topLeading) {
            Text(text.isEmpty ? " " : text + " ")
                .font(font).lineSpacing(spacing)
                .padding(.horizontal, 5)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
                .hidden()
            if text.isEmpty {
                Text(placeholder)
                    .font(font).foregroundStyle(.tertiary)
                    .padding(.horizontal, 5)
                    .allowsHitTesting(false)
            }
            TextEditor(text: $text)
                .font(font).lineSpacing(spacing)
                .scrollDisabled(true)
                .scrollContentBackground(.hidden)
                .background(.clear)
        }
    }
}
