import SwiftUI

// MARK: Prose (the plugin's model): one text per section and subsection, its claims in the margin beside it

struct ProseView: View {
    @Bindable var store: Store
    @StateVar private var highlight: UUID?
    static let margin: CGFloat = 200, gutter: CGFloat = 22

    var body: some View {
        let plan = store.plan, ghosts = store.ghosts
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
                    ForEach(Array(store.doc.sections.enumerated()), id: \.element.id) { i, s in
                        if !plan.sectionsOff.contains(s.id) {
                            SectionProse(store: store, si: i, plan: plan, deps: deps, ghosts: ghosts, highlight: $highlight) { id in
                                withAnimation { proxy.scrollTo(id, anchor: .center) }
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
                try? await Task.sleep(for: .milliseconds(200))
                if let id = store.lastSection { proxy.scrollTo(id, anchor: .top) }
            }
        }
        .background(Paper.surround)
    }
}

/// One section: its heading and text, then each subsection with its heading and text. Claims sit in the margin beside the
/// text of the heading they belong to.
struct SectionProse: View {
    @Bindable var store: Store
    let si: Int
    let plan: PaperPlan
    let deps: [String: (UUID, Int)]
    /// What is done (or in what is done): drawn faded and struck through.
    var ghosts: Set<UUID> = []
    @Binding var highlight: UUID?
    let jump: (UUID) -> Void

    var body: some View {
        let s = store.doc.sections[si], hue = Hue.of(si), of = s.groupOf
        let units: [UUID?] = [nil] + s.paragraphs.filter { $0.kind == .group }.map { Optional($0.id) }
        VStack(alignment: .leading, spacing: 0) {
            ForEach(units, id: \.self) { gid in
                let heading = gid.flatMap { g in s.paragraphs.first { $0.id == g } }
                let level = heading?.level ?? 1
                let mine = s.paragraphs.indices.filter { of[$0] == gid && !plan.hidden.contains(s.paragraphs[$0].id) }
                let claims = mine.map { s.paragraphs[$0] }.filter(\.isCard)
                let blocks = mine.map { s.paragraphs[$0] }.filter(\.isBlock)
                if let heading {
                    SubsectionHeading(store: store, sid: s.id, p: heading, number: plan.headingNumber[heading.id] ?? "", hue: hue, ghost: ghosts.contains(heading.id))
                        .padding(.leading, CGFloat(level - 2) * 14)
                        .id(heading.id)
                } else {
                    HStack(alignment: .center, spacing: 10) {
                        RoundedRectangle(cornerRadius: 2).fill(hue).frame(width: 3, height: 20)
                        Text(plan.sectionNumber[s.id] ?? "").foregroundStyle(.secondary)
                        TextField("Section title", text: $store.doc.sections[si].title).textFieldStyle(.plain)
                            .strikethrough(ghosts.contains(s.id))
                    }
                    .opacity(ghosts.contains(s.id) ? Ghost.prose : 1)
                    .font(Paper.serif(17, .semibold))
                    .padding(.leading, ProseView.margin + ProseView.gutter - 14)
                    .padding(.top, 26).padding(.bottom, 8)
                    .id(s.id)
                }
                HStack(alignment: .top, spacing: ProseView.gutter) {
                    VStack(alignment: .trailing, spacing: 14) {
                        ForEach(claims) { c in
                            if let k = store.doc.sections[si].paragraphs.firstIndex(where: { $0.id == c.id }) {
                                MarginNote(p: $store.doc.sections[si].paragraphs[k], hue: hue, deps: deps, ghost: ghosts.contains(c.id), highlight: $highlight, jump: jump)
                                    .id(c.id)
                                ForEach(plan.pulled[c.id] ?? [], id: \.self) { q in
                                    if let qp = store.paragraph(q) {
                                        Text(qp.claim).font(.system(size: 11)).italic().foregroundStyle(.tertiary)
                                            .multilineTextAlignment(.trailing).frame(width: ProseView.margin - 16, alignment: .trailing)
                                            .help("From an island that is switched off, shown because it is linked to the claim above")
                                    }
                                }
                            }
                        }
                        Button("+ claim") { store.addClaim(to: s.id, under: gid) }
                            .buttonStyle(.plain).font(.system(size: 10)).foregroundStyle(.tertiary)
                            .frame(width: ProseView.margin - 16, alignment: .trailing)
                    }
                    .frame(width: ProseView.margin)
                    VStack(alignment: .leading, spacing: 12) {
                        ParagraphEditor(text: Binding(get: { store.doc.sections[si].text(of: gid) },
                                                      set: { store.doc.sections[si].setText(of: gid, $0) }),
                                        id: gid ?? s.id, store: store, section: true,
                                        onImages: { store.addImages($0, to: s.id, under: gid) })
                            .overlay(alignment: .topLeading) {
                                if s.text(of: gid).isEmpty {
                                    Text(gid == nil ? "Write this section…" : "Write this subsection…").font(Paper.serif(13)).foregroundStyle(.tertiary)
                                        .padding(.leading, 5).padding(.top, 3).allowsHitTesting(false)
                                }
                            }
                        ForEach(blocks) { b in
                            if let k = store.doc.sections[si].paragraphs.firstIndex(where: { $0.id == b.id }) {
                                ProseBlock(store: store, sectionID: s.id, p: $store.doc.sections[si].paragraphs[k])
                                    .opacity(ghosts.contains(b.id) ? Ghost.prose : 1).id(b.id)
                            }
                        }
                    }
                }
                .padding(.bottom, 14)
                .background(alignment: .leading) { if gid != nil { GroupRail(hue: hue) } }
            }
        }
    }
}

/// A subsection heading: number and title, with its name in small caps at the top of the margin rail.
struct SubsectionHeading: View {
    @Bindable var store: Store
    let sid: UUID
    let p: Paragraph
    let number: String
    let hue: Color
    var ghost = false

    var body: some View {
        let name = Binding(get: { store.paragraph(p.id)?.groupName ?? "" },
                           set: { v in if let (si, pi) = store.locate(p.id) { store.doc.sections[si].paragraphs[pi].groupName = v } })
        HStack(alignment: .center, spacing: 0) {
            Text(p.groupName.uppercased())
                .font(.system(size: 10, weight: .semibold)).tracking(0.6)
                .foregroundStyle(hue.opacity(0.9)).lineLimit(1)
                .padding(.leading, 12)
                .frame(width: ProseView.margin + ProseView.gutter - 14, alignment: .leading)
            RoundedRectangle(cornerRadius: 1).fill(hue.opacity(0.8)).frame(width: 2, height: 15)
                .padding(.leading, 0.5).padding(.trailing, 10.5)
            Text(number).foregroundStyle(.secondary).padding(.trailing, 8)
            TextField("Subsection title", text: name).textFieldStyle(.plain).strikethrough(ghost).opacity(ghost ? Ghost.prose : 1)
            Menu {
                Button("Add Subsection Inside") { store.addSubsection(to: sid, under: p.id) }
                Button("Remove Heading, Keep Contents") { store.ungroup(p.id) }
                Button("Delete Subsection and Contents", role: .destructive) { store.deleteSubsection(p.id) }
            } label: { Image(systemName: "ellipsis") }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().foregroundStyle(.tertiary)
        }
        .font(Paper.serif(14, .semibold))
        .padding(.top, 12).padding(.bottom, 8)
        .background(alignment: .leading) { GroupRail(hue: hue) }
    }
}
