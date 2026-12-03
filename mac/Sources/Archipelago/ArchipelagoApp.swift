import AppKit
import SwiftUI
import UniformTypeIdentifiers

@main
struct ArchipelagoApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateVar private var store = Store()

    init() {
        // `<app> --roundtrip file.apg`: check lossless parse/serialize, then exit.
        let args = CommandLine.arguments
        if let i = args.firstIndex(of: "--roundtrip"), i + 1 < args.count {
            let path = args[i + 1]
            guard let text = try? String(contentsOfFile: path, encoding: .utf8) else { print("cannot read"); exit(2) }
            let out = Markdown.serialize(Markdown.parse(text))
            if ProcessInfo.processInfo.environment["RT_DUMP"] != nil { print(out) }
            let a = text.components(separatedBy: "\n"), b = out.components(separatedBy: "\n")
            if let k = zip(a, b).enumerated().first(where: { $0.element.0 != $0.element.1 })?.offset ?? (a.count != b.count ? min(a.count, b.count) : nil) {
                print("roundtrip MISMATCH at line \(k + 1):\n< \(k < a.count ? a[k] : "<eof>")\n> \(k < b.count ? b[k] : "<eof>")")
            } else { print("roundtrip OK") }
            exit(out == text ? 0 : 1)
        }
        // `<app> --mirror-test file.apg`: the Swift mirrors of the structure helpers agree with src/core.js.
        if let i = args.firstIndex(of: "--mirror-test"), i + 1 < args.count {
            guard let text = try? String(contentsOfFile: args[i + 1], encoding: .utf8) else { print("cannot read"); exit(2) }
            exit(MainActor.assumeIsolated { mirrorTest(text) } ? 0 : 1)
        }
        // `<app> --ops-test`: the structure operations on test/fixtures/nested.apg (nested subsections, switches).
        if args.contains("--ops-test") { Task { @MainActor in exit(await opsTest() ? 0 : 1) }; RunLoop.main.run() }
        // `<app> --check file.apg`: print problems worth fixing, exit 1 if there are any.
        if let i = args.firstIndex(of: "--check"), i + 1 < args.count {
            guard let text = try? String(contentsOfFile: args[i + 1], encoding: .utf8) else { print("cannot read"); exit(2) }
            let problems = Markdown.check(text)
            for p in problems { print(p) }
            print(problems.isEmpty ? "check OK" : "\(problems.count) problem(s)")
            exit(problems.isEmpty ? 0 : 1)
        }
        // `<app> --upgrade file.apg`: load and save in place as the app does (repair, ids, current format).
        if let i = args.firstIndex(of: "--upgrade"), i + 1 < args.count {
            let path = args[i + 1]
            guard let text = try? String(contentsOfFile: path, encoding: .utf8) else { print("cannot read"); exit(2) }
            var d = Markdown.parse(text)
            for r in Markdown.repair(&d) { print("repaired " + r) }
            d.assignIDs()
            let out = Markdown.serialize(d)
            if out == text { print("already current"); exit(0) }
            do { try out.write(toFile: path, atomically: true, encoding: .utf8) } catch { print("cannot write"); exit(2) }
            print("upgraded \(path)")
            exit(0)
        }
        NSApplication.shared.setActivationPolicy(.regular)
    }

    var body: some Scene {
        WindowGroup(appName) {
            ContentView(store: store)
                .onAppear {
                    store.bootstrap()
                    NSApp.activate(ignoringOtherApps: true)
                }
        }
        .defaultSize(width: 1000, height: 820)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("New Document") { store.newDocument() }.keyboardShortcut("n")
                Button("Open…") { store.showImporter = true }.keyboardShortcut("o")
                Menu("Open Recent") {
                    ForEach(store.recents, id: \.self) { u in
                        Button(u.lastPathComponent) { store.open(u) }
                    }
                    if !store.recents.isEmpty { Divider() }
                    Button("Clear Menu") { store.clearRecents() }.disabled(store.recents.isEmpty)
                }
            }
            CommandGroup(replacing: .saveItem) {
                Button("Save") { store.save() }.keyboardShortcut("s")
            }
            // Text fields keep their own undo while focused, otherwise Undo/Redo act on the document.
            CommandGroup(replacing: .undoRedo) {
                Button("Undo") {
                    if NSApp.keyWindow?.firstResponder is NSText {
                        NSApp.sendAction(Selector(("undo:")), to: nil, from: nil)
                    } else { store.undo() }
                }.keyboardShortcut("z")
                Button("Redo") {
                    if NSApp.keyWindow?.firstResponder is NSText {
                        NSApp.sendAction(Selector(("redo:")), to: nil, from: nil)
                    } else { store.redo() }
                }.keyboardShortcut("z", modifiers: [.command, .shift])
            }
            CommandGroup(before: .toolbar) {
                Button("Map") { store.setLevel(.map) }.keyboardShortcut("1")
                Button("Prose") { store.setLevel(.prose) }.keyboardShortcut("2")
                Button("LaTeX") { store.setLevel(.latex) }.keyboardShortcut("3")
                Button("PDF") { store.setLevel(.pdf) }.keyboardShortcut("4")
                Divider()
                // Zooming only acts on the Map. Levels switch only via the toolbar and Cmd+1 / Cmd+2.
                Button("Zoom In") { if store.level == .map { store.zoomBy(1.2) } }.keyboardShortcut("=")
                Button("Zoom Out") { if store.level == .map { store.zoomBy(1 / 1.2) } }.keyboardShortcut("-")
                Button("Fit All") { store.fitAll() }.keyboardShortcut("0")
                Divider()
            }
        }
    }
}

/// The app's display name. The only place Swift names the app: it comes from CFBundleName
/// (set by `APP_NAME` in make-app.sh), with this fallback for a bare `swift run`.
let appName = Bundle.main.object(forInfoDictionaryKey: "CFBundleName") as? String ?? "Archipelago"

/// Receives files opened from Finder ("Open With", drag onto the Dock icon, `open -a Archipelago f.apg`).
/// Before the window exists they are queued in `pending`, afterwards they go straight to the store.
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    static var pending: [URL] = []
    static var handler: ((URL) -> Void)?

    func application(_ application: NSApplication, open urls: [URL]) {
        guard let u = urls.last(where: \.isFileURL) else { return }
        if let h = Self.handler { h(u); NSApp.activate(ignoringOtherApps: true) } else { Self.pending.append(u) }
    }

    /// One window, one file: closing the window quits, so a later Finder open starts fresh.
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

extension UTType {
    static let markdownFile = UTType(filenameExtension: "md") ?? .plainText
    /// The app's own `.apg` file (Markdown inside). Same identifier as `$BUNDLE_ID.doc` in make-app.sh.
    static let archipelagoDoc = UTType(exportedAs: "ch.taebersold.archipelago.doc")
}

/// The CLT toolchain ships no SwiftUIMacros plugin, so `@State` (now a macro in
/// the macOS 26 SDK) cannot expand. A typealias selects the property wrapper.
typealias StateVar = SwiftUI.State

/// Compare the Swift structure helpers with the common core on one document (after the plugin's normalizeText).
@MainActor func mirrorTest(_ text: String) -> Bool {
    let core = JSCore.shared
    let f = core.ctx.evaluateScript("""
        (function (text) {
          const d = Core.parse(text); Core.normalizeText(d); Core.assignIDs(d);
          return { text: Core.serialize(d), sections: d.sections.map(s => {
            const of = Core.groupOf(s);
            return { of: of.map(g => g ? s.paragraphs.findIndex(p => p.id === g) : -1),
                     text: [null, ...s.paragraphs.filter(p => Core.kind(p) === 'group')].map(g => Core.getText(s, g ? g.id : '')),
                     kinds: s.paragraphs.map(p => Core.isText(p) ? 'text' : Core.isCard(p) ? 'card' : Core.kind(p)),
                     levels: s.paragraphs.map(p => Core.level(p)) };
          }) };
        })
        """)!
    guard let r = core.fromJS(f.call(withArguments: [text])) as? [String: Any], let norm = r["text"] as? String,
          let secs = r["sections"] as? [[String: Any]] else { print("JS failed"); return false }
    let d = Markdown.parse(norm)
    var bad = 0
    for (k, s) in d.sections.enumerated() {
        let js = secs[k], of = s.groupOf.map { g in g.flatMap { id in s.paragraphs.firstIndex { $0.id == id } } ?? -1 }
        let texts = ([nil] + s.paragraphs.filter { $0.kind == .group }.map { Optional($0.id) }).map { s.text(of: $0) }
        let kinds = s.paragraphs.map { $0.isText ? "text" : $0.isCard ? "card" : "\($0.kind)" }
        let levels = s.paragraphs.map { $0.level.map { $0 as Any } ?? NSNull() as Any }
        func same(_ a: Any?, _ b: Any) -> Bool { (try? JSONSerialization.data(withJSONObject: [a ?? NSNull()])) == (try? JSONSerialization.data(withJSONObject: [b])) }
        for (name, a, b) in [("groupOf", js["of"], of as Any), ("text", js["text"], texts as Any), ("kinds", js["kinds"], kinds as Any), ("levels", js["levels"], levels as Any)] where !same(a, b) {
            print("section \(k + 1) \(name) differs:\n  js    \(a ?? "nil")\n  swift \(b)"); bad += 1
        }
    }
    print(bad == 0 ? "mirror OK (\(d.sections.count) sections)" : "\(bad) difference(s)")
    return bad == 0
}

@MainActor func opsTest() async -> Bool {
    let url = JSCore.sourceDir.deletingLastPathComponent().appending(path: "test/fixtures/nested.apg")
    guard let text = try? String(contentsOf: url, encoding: .utf8) else { print("no fixture"); return false }
    var fails = 0
    func ok(_ c: Bool, _ what: String) { print((c ? "  ok   " : "  FAIL ") + what); if !c { fails += 1 } }
    func fresh() -> Store { let st = Store(); var d = Markdown.parse(text); Markdown.prepare(&d); st.doc = d; st.assignIDs(); return st }
    func id(_ st: Store, _ cid: String) -> UUID { st.doc.sections[0].paragraphs.first { $0.cid == cid }!.id }
    func heading(_ st: Store, _ name: String) -> UUID? { st.doc.sections[0].paragraphs.first { $0.kind == .group && $0.groupName == name }?.id }
    func groupName(_ st: Store, _ cid: String) -> String? {
        let s = st.doc.sections[0], k = s.paragraphs.firstIndex { $0.cid == cid }!
        return s.groupOf[k].flatMap { g in s.paragraphs.first { $0.id == g }?.groupName }
    }
    func roundtrip(_ st: Store) -> Bool { let t = Markdown.serialize(st.doc); return Markdown.serialize(Markdown.parse(t)) == t }

    var st = fresh()
    st.ungroup(heading(st, "Projection step")!)
    ok(groupName(st, "c6") == "Formulation" && groupName(st, "c10") == "Box constraints" && groupName(st, "c8") == nil, "ungroup: the claims go to the parent, a nested subsection stays")
    ok(roundtrip(st), "ungroup: the file reads back the same")

    st = fresh()
    st.deleteSubsection(heading(st, "Projection step")!)
    ok(heading(st, "Box constraints") == nil && !st.doc.sections[0].paragraphs.contains { $0.cid == "c6" || $0.cid == "c10" } && groupName(st, "c7") == "Formulation", "delete: the subsection goes with what is in it")

    st = fresh()
    st.addSubsection(to: st.doc.sections[0].id, under: heading(st, "Formulation"))
    let added = st.doc.sections[0].paragraphs.first { $0.groupName == "New subsection" }
    ok(added?.level == 3 && groupName(st, "c8") == nil, "add subsection: one level down, at the end of its parent")

    st = fresh()
    st.addClaim(to: st.doc.sections[0].id, under: heading(st, "Formulation"))
    let nc = st.doc.sections[0].paragraphs.first { $0.claim == "New claim" }!.cid
    ok(groupName(st, nc) == "Formulation", "add claim: in the subsection it was added to")

    st = fresh()
    st.selection = [id(st, "c1"), id(st, "c7")]
    st.groupSelection()
    ok(groupName(st, "c1") == "Untitled subsection" && groupName(st, "c7") == "Untitled subsection" && groupName(st, "c8") == nil
       && st.doc.sections[0].paragraphs.first { $0.groupName == "Untitled subsection" }?.level == 3, "Cmd+G inside a subsection: a subsection one level down")
    ok(roundtrip(st), "Cmd+G: the file reads back the same")

    st = fresh()
    st.toggle(st.doc.sections[0].id)
    ok(st.exporter.front("inactive") == "s3" && st.plan.sectionsOff.contains(st.doc.sections[0].id), "switch off an island: kept as inactive: s3")
    st.exporter.makeTex()
    ok(!st.exporter.tex.contains("Formulation"), "an island that is off is not in the LaTeX")
    st.toggle(st.doc.sections[0].id)
    ok(st.exporter.front("inactive").isEmpty, "switch it on again")
    // done (front matter `done:`): a ghost on the map, nothing changes in the paper
    st = fresh()
    st.exporter.makeTex()
    let texBefore = st.exporter.tex
    st.toggleDone([id(st, "c7")])
    ok(st.exporter.front("done") == "c7" && st.isDone(id(st, "c7")) && st.ghosts == [id(st, "c7")], "mark a claim done: kept as done: c7")
    st.exporter.makeTex()
    ok(st.exporter.tex == texBefore, "done changes nothing in the LaTeX")
    ok(roundtrip(st) && Markdown.parse(Markdown.serialize(st.doc)).frontLines?.contains("done: c7") == true, "done: the file reads back the same")
    st.toggleDone([id(st, "c7")])
    ok(st.exporter.front("done").isEmpty && st.ghosts.isEmpty, "mark it not done again")
    st.undo()
    ok(st.exporter.front("done") == "c7", "Undo brings the mark back")
    st.toggleDone([st.doc.sections[0].id])
    ok(st.ghosts.contains(id(st, "c1")) && st.ghosts.contains(heading(st, "Projection step")!), "an island that is done fades with everything in it")
    st.toggle(st.doc.sections[0].id)
    ok(st.exporter.front("done").contains("s3") && st.exporter.front("inactive") == "s3" && !st.isOn(st.doc.sections[0].id) && st.isDone(st.doc.sections[0].id), "done and inactive on the same island")
    st = fresh()
    st.toggleDone([heading(st, "Formulation")!])
    let fcid = st.paragraph(heading(st, "Formulation")!)?.cid ?? ""
    ok(fcid.hasPrefix("c") && st.exporter.front("done") == fcid && Markdown.serialize(st.doc).contains("<!-- subsection: | id=\(fcid) -->") && roundtrip(st),
       "a subsection without a claim gets the next free id when marked done (\(fcid))")
    ok(st.ghosts.contains(id(st, "c1")) && st.ghosts.contains(id(st, "c10")), "and what is nested in it fades with it")
    st = fresh()
    st.addIdea(at: CGPoint(x: 0, y: 0))
    let idea = st.doc.unplaced.last
    st.selection = [id(st, "c1"), id(st, "c10"), idea?.id ?? UUID()]
    st.toggleDone(st.selection)
    let ucid = idea?.cid ?? ""
    ok(ucid.hasPrefix("u") && st.exporter.front("done") == ["c1", "c10", ucid].sorted().joined(separator: ", ") && st.isDone(idea!.id) && st.ghosts.contains(idea!.id),
       "a selection is marked done at once, an unplaced idea too (\(ucid))")
    ok(roundtrip(st) && Markdown.parse(Markdown.serialize(st.doc)).unplaced.last?.cid == ucid, "a done idea: the file reads back the same")
    // images pasted into Prose: a file in figures/, a figure block in the heading that has the focus
    st = fresh()
    let tmp = FileManager.default.temporaryDirectory.appending(path: "apg-ops-\(UUID().uuidString)")
    try? FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
    st.url = tmp.appending(path: "nested.apg")
    let png = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 4, pixelsHigh: 4, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!.representation(using: .png, properties: [:])!
    st.addImages([(png, nil, "png")], to: st.doc.sections[0].id, under: heading(st, "Projection step"))
    let fig = st.doc.sections[0].paragraphs.first { $0.kind == .figure }
    let rel = fig?.figure?.path ?? ""
    ok(rel.hasPrefix("figures/Pasted image") && FileManager.default.fileExists(atPath: tmp.appending(path: rel).path) && fig.map { groupName(st, $0.cid) } == "Projection step",
       "pasted image: saved in figures/, a figure block of the heading")
    st.exporter.makeTex()
    ok(st.exporter.tex.contains("\\includegraphics") && st.exporter.tex.contains(rel), "the figure is in the LaTeX")
    // a style on a selection (src/richtext.js)
    let r = RichText.toggle("hello world", 0, 5, "b")
    ok(r?.text == "**hello** world" && RichText.toggle("hello world", 6, 11, "color", "red")?.text == "hello <span style=\"color:#e03131\">world</span>", "styles are the plugin's Markdown")
    // citations: keys from the .bib of the folder, unknown ones warned about, the bibliography compiles
    try? "@article{smith2020,\n  author = {Smith, Ann},\n  title = {A Paper},\n  journal = {J},\n  year = {2020}\n}\n".write(to: tmp.appending(path: "refs.bib"), atomically: true, encoding: .utf8)
    if let (si, pi) = st.locate(st.doc.sections[0].paragraphs.first { $0.isText && $0.text.hasPrefix("Text of c6") }!.id) {
        st.doc.sections[si].paragraphs[pi].text = "Text of c6, see [@smith2020] and [@nokey]."
    }
    st.exporter.makeTex()
    ok(st.exporter.bibKeys == ["smith2020"], "citation keys come from the .bib of the folder")
    ok(st.exporter.warnings.contains { $0.contains("nokey") } && !st.exporter.warnings.contains { $0.contains("smith2020") }, "an unknown key is warned about")
    ok(st.exporter.tex.contains("\\cite{smith2020}") && st.exporter.tex.contains("\\bibliography{refs}"), "the citation and the bibliography are in the LaTeX")
    let compiled = await st.exporter.compile(st.exporter.tex, quick: false)
    ok(compiled && (st.exporter.pdf?.count ?? 0) > 1000 && !st.exporter.log.contains("Citation `smith2020' undefined"), "the paper with its bibliography compiles, smith2020 resolved (\(st.exporter.errors.map(\.text)))")
    // the way back: an edit of the LaTeX view goes into the note
    let edited = st.exporter.tex.replacingOccurrences(of: "Text of c1.", with: "Text of c1, edited in the LaTeX view.")
    ok(st.exporter.apply(edited) && st.doc.sections[0].text(of: heading(st, "Formulation")).contains("edited in the LaTeX view"), "Apply: the edit is in the note (\(st.exporter.report.map(\.text)))")
    print(fails == 0 ? "ops OK" : "\(fails) failed")
    return fails == 0
}
