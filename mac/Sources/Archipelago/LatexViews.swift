import PDFKit
import SwiftUI

/// The LaTeX level: the .tex the document makes (src/latex.js), with compile errors marked and the warnings above it.
struct LatexPane: View {
    @Bindable var store: Store
    var ex: Exporter { store.exporter }

    var body: some View {
        let bad = Dictionary(ex.errors.filter { $0.line > 0 }.map { ($0.line, $0.text) }, uniquingKeysWith: { a, _ in a })
        VStack(spacing: 0) {
            LatexBar(store: store)
            Notes(ex: ex)
            if let draft = ex.draft {
                // editing: Apply takes text, titles, captions, tables and equations back into the document
                TextEditor(text: Binding(get: { draft }, set: { ex.draft = $0 }))
                    .font(.system(size: 12, design: .monospaced))
                    .padding(8)
            } else {
                TexTextView(text: ex.tex, bad: bad)
            }
        }
        .onAppear { if ex.busy == nil, ex.draft == nil { ex.makeTex() } }
        .onChange(of: store.doc) { if ex.busy == nil, ex.draft == nil { ex.makeTex() } }
    }
}

/// Warnings, errors and the changes of the last fix pass.
private struct Notes: View {
    let ex: Exporter
    var body: some View {
        let items = ex.errors.map { ("xmark.octagon.fill", Color.red, ($0.line > 0 ? "line \($0.line): " : "") + $0.text) }
            + ex.warnings.map { ("exclamationmark.triangle.fill", Color.orange, $0) }
            + ex.lastFixes.map { ("wand.and.stars", Color.green, "Fixed: “\($0.old.prefix(60))” → “\($0.new.prefix(60))” (Cmd+Z undoes it)") }
            + ex.report.map { ($0.kind == "applied" ? "checkmark.circle" : $0.kind == "conflict" ? "xmark.octagon.fill" : "exclamationmark.triangle.fill",
                               $0.kind == "applied" ? Color.green : $0.kind == "conflict" ? Color.red : Color.orange, $0.text) }
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, it in
                    Label { Text(it.2).textSelection(.enabled) } icon: { Image(systemName: it.0).foregroundStyle(it.1) }
                        .font(.callout)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(10)
            .background(.bar)
        }
    }
}

/// Template, compile and export, above the LaTeX and PDF levels.
struct LatexBar: View {
    @Bindable var store: Store
    var ex: Exporter { store.exporter }
    var body: some View {
        HStack(spacing: 10) {
            Picker("Template", selection: Binding(get: { ex.templateName }, set: { ex.setFront("latex", $0); ex.makeTex() })) {
                ForEach(ex.templates) { Text($0.name).tag($0.name) }
            }
            .frame(width: 200)
            .help("The LaTeX template (kept in the document as `latex:`). Your own: \(Exporter.templateDir.path)")
            Spacer()
            if store.level == .latex {
                if ex.draft != nil {
                    Button("Cancel") { ex.draft = nil }
                    Button("Apply") { if let d = ex.draft, ex.apply(d) { ex.draft = nil } }
                        .keyboardShortcut(.return, modifiers: .command)
                        .help("Take the edited LaTeX over into the document (one undo step; what cannot be taken over is listed)")
                } else {
                    Button("Edit") { ex.report = []; ex.draft = ex.tex }
                        .help("Edit the LaTeX here: Apply takes the text, titles, captions, tables and equations over into the document")
                }
            }
            if let b = ex.busy { ProgressView().controlSize(.small); Text(b).font(.caption).foregroundStyle(.secondary) }
            Button("Compile") { Task { await ex.compileOnly(); store.setLevel(.pdf) } }.disabled(ex.busy != nil)
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
        .background(.bar)
    }
}

/// The PDF level: the last PDF made here.
struct PdfPane: View {
    @Bindable var store: Store
    var body: some View {
        VStack(spacing: 0) {
            LatexBar(store: store)
            Notes(ex: store.exporter)
            if let data = store.exporter.pdf {
                PDFKitView(data: data)
            } else {
                Text(store.exporter.busy ?? "No PDF yet. Compile, or Export.").foregroundStyle(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task { if store.exporter.pdf == nil, store.exporter.busy == nil, store.url != nil { await store.exporter.compileOnly() } }
    }
}

struct PDFKitView: NSViewRepresentable {
    let data: Data
    func makeNSView(context: Context) -> PDFView {
        let v = PDFView()
        v.autoScales = true
        v.displayMode = .singlePageContinuous
        v.document = PDFDocument(data: data)
        return v
    }
    func updateNSView(_ v: PDFView, context: Context) {
        guard v.document?.dataRepresentation() != data else { return }
        let page = v.currentPage.flatMap { v.document?.index(for: $0) } ?? 0
        v.document = PDFDocument(data: data)
        if let p = v.document?.page(at: min(page, (v.document?.pageCount ?? 1) - 1)) { v.go(to: p) }   // keep the place
    }
}

/// Export and the Overleaf menu, in the toolbar.
struct ExportButtons: View {
    @Bindable var store: Store
    var ex: Exporter { store.exporter }
    var body: some View {
        let url = ex.front("overleaf")
        Menu {
            if url.isEmpty {
                Button("Connect to Overleaf and Export…") { Task { await ex.export() } }
            } else {
                if let m = url.range(of: #"[0-9a-fA-F]{24}$"#, options: .regularExpression) {
                    Button("Open the Project on Overleaf") { NSWorkspace.shared.open(URL(string: "https://www.overleaf.com/project/" + url[m])!) }
                }
                Button("Disconnect from Overleaf") { ex.setFront("overleaf", "") }
            }
            Button("Set Git Token…") { ex.askToken() }
            if let dir = ex.projectDir { Button("Show the Project Folder") { NSWorkspace.shared.activateFileViewerSelecting([dir]) } }
        } label: { Label("Overleaf", systemImage: "leaf") }
        .help("Overleaf project, token and project folder")
        Button { Task { await ex.export() } } label: { Label(ex.busy == nil ? "Export" : "Exporting…", systemImage: "paperplane") }
            .disabled(ex.busy != nil)
            .keyboardShortcut("e")
            .help("Check the LaTeX (a small model fixes errors in the note), commit and push to Overleaf, then make the PDF here (Cmd+E). Overleaf's own edits are overwritten.")
    }
}

/// The .tex, read-only: line numbers, marker comments dimmed, error lines red, long lines wrapped.
struct TexTextView: NSViewRepresentable {
    let text: String
    let bad: [Int: String]

    func makeNSView(context: Context) -> NSScrollView {
        let sv = NSTextView.scrollableTextView()
        let tv = sv.documentView as! NSTextView
        tv.isEditable = false
        tv.isRichText = true
        tv.textContainerInset = NSSize(width: 12, height: 12)
        tv.textContainer?.widthTracksTextView = true   // soft wrap at the view's width, like Overleaf's editor
        return sv
    }

    func updateNSView(_ sv: NSScrollView, context: Context) {
        let key = text + "\u{0}" + bad.keys.sorted().map(String.init).joined(separator: ",")
        guard let tv = sv.documentView as? NSTextView, context.coordinator.shown != key else { return }
        context.coordinator.shown = key
        let font = NSFont.monospacedSystemFont(ofSize: 12, weight: .regular)
        // a wrapped line continues under its text, not under the line number
        let para = NSMutableParagraphStyle()
        para.headIndent = ("00000  " as NSString).size(withAttributes: [.font: font]).width
        para.lineBreakMode = .byWordWrapping
        let out = NSMutableAttributedString()
        for (k, l) in text.components(separatedBy: "\n").enumerated() {
            let n = k + 1
            var attrs: [NSAttributedString.Key: Any] = [.font: font, .paragraphStyle: para, .foregroundColor: l.hasPrefix("%% apg ") ? NSColor.tertiaryLabelColor : NSColor.labelColor]
            if bad[n] != nil { attrs[.backgroundColor] = NSColor.systemRed.withAlphaComponent(0.18); attrs[.toolTip] = bad[n] }
            out.append(NSAttributedString(string: String(format: "%5d  ", n), attributes: [.font: font, .paragraphStyle: para, .foregroundColor: NSColor.tertiaryLabelColor]))
            out.append(NSAttributedString(string: l + "\n", attributes: attrs))
        }
        tv.textStorage?.setAttributedString(out)
        // the first error, else the top
        let loc = bad.keys.min().map { (out.string as NSString).range(of: String(format: "%5d  ", $0)).location } ?? 0
        tv.scrollRangeToVisible(NSRange(location: loc == NSNotFound ? 0 : loc, length: 0))
    }

    func makeCoordinator() -> Coordinator { Coordinator() }
    final class Coordinator { var shown: String? }
}
