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
