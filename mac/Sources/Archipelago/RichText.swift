import AppKit

/// Text styles of the common core (src/richtext.js): **bold**, *italic*, ~~strike~~, ==highlight==, %%comment%%,
/// <span style="color:…"> and <mark style="background:…">. Positions are UTF-16 offsets, as in NSString and JavaScript.
@MainActor
enum RichText {
    struct Span { let length: Int; let marker: Bool; let bold, italic, strike, comment: Bool; let color, background: NSColor? }

    static func spans(_ text: String) -> [Span] {
        guard let v = try? JSCore.shared.call("Rich", "spans", [text]), let a = JSCore.shared.fromJS(v) as? [[String: Any]] else { return [] }
        return a.map { d in
            Span(length: ((d["t"] as? String ?? "") as NSString).length, marker: d["mk"] as? Bool ?? false,
                 bold: d["b"] as? Bool ?? false, italic: d["i"] as? Bool ?? false, strike: d["s"] as? Bool ?? false,
                 comment: d["c"] as? Bool ?? false, color: (d["color"] as? String).flatMap(color), background: (d["bg"] as? String).flatMap(color))
        }
    }

    /// Toggle a style on the range s..<e: the new text and selection.
    static func toggle(_ text: String, _ s: Int, _ e: Int, _ kind: String, _ arg: String? = nil) -> (text: String, s: Int, e: Int)? {
        guard let v = try? JSCore.shared.call("Rich", "toggle", [text, s, e, kind, arg as Any? ?? NSNull()]),
              let d = JSCore.shared.fromJS(v) as? [String: Any], let t = d["text"] as? String else { return nil }
        return (t, (d["s"] as? NSNumber)?.intValue ?? s, (d["e"] as? NSNumber)?.intValue ?? e)
    }

    static func names(_ list: String) -> [String] {
        (JSCore.shared.fromJS(JSCore.shared.ctx.objectForKeyedSubscript("Rich").objectForKeyedSubscript(list)) as? [String: String] ?? [:]).keys.sorted()
    }

    static func color(_ hex: String) -> NSColor? {
        let h = hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        guard h.count == 6, let v = Int(h, radix: 16) else { return nil }
        return NSColor(srgbRed: CGFloat((v >> 16) & 255) / 255, green: CGFloat((v >> 8) & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: 1)
    }

    /// The Style menu (the plugin's styles menu): `apply(kind, arg)`.
    static func menu(_ apply: @escaping (String, String?) -> Void) -> NSMenu {
        let m = NSMenu(title: "Style")
        func item(_ title: String, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command, _ kind: String, _ arg: String? = nil) -> NSMenuItem {
            let i = ClosureMenuItem(title: title, keyEquivalent: key) { apply(kind, arg) }
            i.keyEquivalentModifierMask = mods
            return i
        }
        m.addItem(item("Bold", "b", .command, "b"))
        m.addItem(item("Italic", "i", .command, "i"))
        m.addItem(item("Strikethrough", "x", [.command, .shift], "s"))
        m.addItem(.separator())
        let hl = NSMenuItem(title: "Highlight", action: nil, keyEquivalent: ""), hm = NSMenu()
        for n in names("HIGHLIGHTS") { hm.addItem(item(n.capitalized, "", [], "hl", n)) }
        hl.submenu = hm
        m.addItem(hl)
        let tc = NSMenuItem(title: "Text Color", action: nil, keyEquivalent: ""), cm = NSMenu()
        for n in names("TEXT_COLORS") { cm.addItem(item(n.capitalized, "", [], "color", n)) }
        tc.submenu = cm
        m.addItem(tc)
        m.addItem(item("Comment", "", [], "c"))
        return m
    }
}

/// A menu item that runs a closure.
final class ClosureMenuItem: NSMenuItem {
    private let run: () -> Void
    init(title: String, keyEquivalent: String, _ run: @escaping () -> Void) {
        self.run = run
        super.init(title: title, action: #selector(fire), keyEquivalent: keyEquivalent)
        target = self
    }
    required init(coder: NSCoder) { fatalError() }
    @objc private func fire() { run() }
}

extension Store {
    /// Copy an image into `<doc dir>/figures/` (a free name): its path relative to the document, and a name for the caption.
    func importImage(data: Data?, file: URL?, ext: String) -> (rel: String, name: String)? {
        guard let dir = url?.deletingLastPathComponent() else { status = "Save the document first"; return nil }
        let figs = dir.appending(path: "figures")
        try? FileManager.default.createDirectory(at: figs, withIntermediateDirectories: true)
        if let file, file.path.hasPrefix(dir.path + "/") {   // already next to the document: used where it is
            return (String(file.path.dropFirst(dir.path.count + 1)), file.deletingPathExtension().lastPathComponent)
        }
        let f = DateFormatter(); f.dateFormat = "yyyyMMddHHmmss"
        var base = file?.deletingPathExtension().lastPathComponent ?? "Pasted image \(f.string(from: Date()))"
        var n = 1
        while FileManager.default.fileExists(atPath: figs.appending(path: base + "." + ext).path) { n += 1; base = (file?.deletingPathExtension().lastPathComponent ?? "Pasted image") + " \(n)" }
        let to = figs.appending(path: base + "." + ext)
        do {
            if let file { try FileManager.default.copyItem(at: file, to: to) } else if let data { try data.write(to: to) }
        } catch { status = "Could not add the image"; return nil }
        return ("figures/" + to.lastPathComponent, base)
    }

    /// Images (files or clipboard data) as figure blocks of heading `gid` of section `sid` (Prose), as the plugin does.
    func addImages(_ items: [(data: Data?, file: URL?, ext: String)], to sid: UUID, under gid: UUID?) {
        guard let si = sectionIndex(sid) else { return }
        let r0 = islandRect(doc.sections[si])
        for (k, it) in items.enumerated() {
            guard let r = importImage(data: it.data, file: it.file, ext: it.ext) else { continue }
            let p = Paragraph(claim: "What \(r.name) shows", pos: CGPoint(x: r0.maxX + 60, y: r0.minY + CGFloat(k) * 30), text: "![\(r.name)](\(r.rel))", autoPlace: true)
            doc.sections[si].paragraphs.insert(p, at: unitEnd(doc.sections[si], gid))
        }
        assignIDs()
    }

    /// The images on the clipboard: image files, or image data (a screenshot).
    static func pasteboardImages(_ pb: NSPasteboard) -> [(data: Data?, file: URL?, ext: String)] {
        let exts = ["png", "jpg", "jpeg", "gif", "webp", "pdf", "svg", "tiff", "bmp"]
        let files = (pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? [])
            .filter { exts.contains($0.pathExtension.lowercased()) }
        if !files.isEmpty { return files.map { (nil, $0, $0.pathExtension.lowercased()) } }
        if pb.string(forType: .string) != nil { return [] }   // text wins: a pasted text is text
        if let png = pb.data(forType: .png) { return [(png, nil, "png")] }
        if let tiff = pb.data(forType: .tiff), let rep = NSBitmapImageRep(data: tiff), let png = rep.representation(using: .png, properties: [:]) { return [(png, nil, "png")] }
        return []
    }
}
