import AppKit
import SwiftUI

/// Markdown list line: indent, marker ("- ", "* " or "1. ") and content.
struct ListLine {
    let indent: String, marker: String, content: String
    init?(_ line: String) {
        let indent = String(line.prefix { $0 == " " })
        let rest = line.dropFirst(indent.count)
        if let f = rest.first, "-*•".contains(f), rest.dropFirst().first == " " {
            marker = String(rest.prefix(2))
        } else if let dot = rest.firstIndex(of: "."), rest[..<dot].allSatisfy(\.isNumber), !rest[..<dot].isEmpty,
                  rest[rest.index(after: dot)...].first == " " {
            marker = String(rest[...rest.index(after: dot)])
        } else { return nil }
        self.indent = indent
        content = String(rest.dropFirst(marker.count))
    }
    var number: Int? { Int(marker.dropLast(2)) }
    var nextMarker: String { number.map { "\($0 + 1). " } ?? "• " }
    var step: String { number == nil ? "  " : "   " }
}

/// Bullets are stored as "- " (or "* ") and shown as "• ". Same length, so ranges map 1:1.
enum Bullets {
    static func map(_ s: String, _ f: (ListLine) -> String?) -> String {
        s.components(separatedBy: "\n").map { l in ListLine(l).flatMap { m in f(m).map { m.indent + $0 + m.content } } ?? l }
            .joined(separator: "\n")
    }
    static func display(_ md: String) -> String { map(md) { $0.number == nil ? "• " : nil } }
    static func markdown(_ shown: String) -> String { map(shown) { $0.marker == "• " ? "- " : nil } }
}

final class ListTextView: NSTextView {
    var onSplit: (() -> Void)?
    /// The text of a whole heading: a blank line starts a new paragraph (no split into another editor).
    var blankLines = false
    /// Citation keys to suggest after `[@` (the .bib files of the document's folder).
    var citationKeys: (() -> [String])?
    var citationKeysEmpty: Bool { citationKeys?().isEmpty ?? true }

    /// After `[@` or `; @`: the keys that start with what is typed.
    override func completions(forPartialWordRange r: NSRange, indexOfSelectedItem i: UnsafeMutablePointer<Int>) -> [String]? {
        let ns = string as NSString
        guard r.location > 0, ns.substring(with: NSRange(location: r.location - 1, length: 1)) == "@", let keys = citationKeys?() else {
            return super.completions(forPartialWordRange: r, indexOfSelectedItem: i)
        }
        let typed = ns.substring(with: r).lowercased()
        return keys.filter { typed.isEmpty || $0.lowercased().hasPrefix(typed) }.sorted()
    }
    /// The word being completed may hold the characters of a citation key.
    override var rangeForUserCompletion: NSRange {
        let ns = string as NSString, end = selectedRange().location
        var a = end
        let ok = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "_-:.+/"))
        while a > 0, let u = Unicode.Scalar(ns.character(at: a - 1)), ok.contains(u) { a -= 1 }
        if a > 0, ns.substring(with: NSRange(location: a - 1, length: 1)) == "@" { return NSRange(location: a, length: end - a) }
        return super.rangeForUserCompletion
    }

    /// Images pasted or dropped here (section editors): they become figure blocks of the heading.
    var onImages: (([(data: Data?, file: URL?, ext: String)]) -> Void)?

    /// Toggle a text style on the selection (src/richtext.js), one undo step.
    func applyStyle(_ kind: String, _ arg: String? = nil) {
        let sel = selectedRange(), md = Bullets.markdown(string)
        guard sel.length > 0, let r = RichText.toggle(md, sel.location, NSMaxRange(sel), kind, arg), r.text != md else { return }
        let all = NSRange(location: 0, length: (string as NSString).length), shown = Bullets.display(r.text)
        guard shouldChangeText(in: all, replacementString: shown) else { return }
        textStorage?.replaceCharacters(in: all, with: shown)
        didChangeText()
        setSelectedRange(NSRange(location: r.s, length: r.e - r.s))
    }

    override func performKeyEquivalent(with e: NSEvent) -> Bool {
        guard window?.firstResponder === self, e.modifierFlags.contains(.command) else { return super.performKeyEquivalent(with: e) }
        let shift = e.modifierFlags.contains(.shift), k = e.charactersIgnoringModifiers?.lowercased()
        switch (k, shift) {
        case ("b", false): applyStyle("b"); return true
        case ("i", false): applyStyle("i"); return true
        case ("x", true): applyStyle("s"); return true
        case ("h", true): applyStyle("hl", "yellow"); return true
        default: return super.performKeyEquivalent(with: e)
        }
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        let m = super.menu(for: event) ?? NSMenu()
        if selectedRange().length > 0 {
            let style = NSMenuItem(title: "Style", action: nil, keyEquivalent: "")
            style.submenu = RichText.menu { [weak self] k, a in self?.applyStyle(k, a) }
            m.insertItem(style, at: 0)
            m.insertItem(.separator(), at: 1)
        }
        return m
    }

    override func paste(_ sender: Any?) {
        if let onImages { let imgs = Store.pasteboardImages(.general); if !imgs.isEmpty { onImages(imgs); return } }
        super.paste(sender)
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        if let onImages { let imgs = Store.pasteboardImages(sender.draggingPasteboard); if !imgs.isEmpty { onImages(imgs); return true } }
        return super.performDragOperation(sender)
    }

    override func setFrameSize(_ s: NSSize) {
        super.setFrameSize(s)
        textContainer?.containerSize = NSSize(width: s.width, height: .greatestFiniteMagnitude)
    }

    private var currentLine: (range: NSRange, text: String) {
        let ns = string as NSString
        var r = ns.lineRange(for: NSRange(location: selectedRange().location, length: 0))
        if r.length > 0, ns.substring(with: NSRange(location: NSMaxRange(r) - 1, length: 1)) == "\n" { r.length -= 1 }
        return (r, ns.substring(with: r))
    }

    /// Enter continues a list, ends it on an empty item, never makes a blank line inside the
    /// paragraph, and splits off a new paragraph when pressed on an empty last line.
    override func insertNewline(_ sender: Any?) {
        let (r, line) = currentLine
        if let m = ListLine(line) {
            if Markdown.trimmed(m.content).isEmpty {
                insertText("", replacementRange: r)
            } else {
                insertText("\n" + m.indent + m.nextMarker, replacementRange: selectedRange())
            }
            return
        }
        if Markdown.trimmed(line).isEmpty && !blankLines {
            if NSMaxRange(r) == (string as NSString).length {
                if r.location > 0 { insertText("", replacementRange: NSRange(location: r.location - 1, length: 1)) }
                onSplit?()
            }
            return
        }
        super.insertNewline(sender)
    }

    override func insertTab(_ sender: Any?) {
        let (r, line) = currentLine
        guard let m = ListLine(line) else { return super.insertTab(sender) }
        insertText(m.step, replacementRange: NSRange(location: r.location, length: 0))
    }

    override func insertBacktab(_ sender: Any?) {
        let (r, line) = currentLine
        guard let m = ListLine(line), !m.indent.isEmpty else { return }
        insertText("", replacementRange: NSRange(location: r.location, length: min(m.indent.count, m.step.count)))
    }
}

/// Paragraph editor with live list formatting (bullets with hanging indent). Grows with its content.
struct ParagraphEditor: NSViewRepresentable {
    @Binding var text: String
    let id: UUID
    let store: Store
    /// One text field for a whole heading (paragraphs split at blank lines), as in the plugin.
    var section = false
    /// Pasted or dropped images (section editors).
    var onImages: (([(data: Data?, file: URL?, ext: String)]) -> Void)? = nil

    /// The text as paragraphs: what is stored for a heading (blank lines between paragraphs collapse to one).
    static func paragraphs(_ t: String) -> String {
        t.components(separatedBy: "\n").split(whereSeparator: { Markdown.trimmed($0).isEmpty })
            .map { $0.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: "\n\n")
    }
    static let font: NSFont = {
        let f = NSFont.systemFont(ofSize: 13)
        return NSFont(descriptor: f.fontDescriptor.withDesign(.serif) ?? f.fontDescriptor, size: 13) ?? f
    }()

    func makeNSView(context: Context) -> ListTextView {
        let tv = ListTextView(usingTextLayoutManager: false)
        tv.delegate = context.coordinator
        tv.isRichText = false
        tv.allowsUndo = true
        tv.drawsBackground = false
        tv.isVerticallyResizable = false
        tv.textContainerInset = NSSize(width: 0, height: 2)
        tv.textContainer?.lineFragmentPadding = 5
        tv.textContainer?.widthTracksTextView = false
        tv.isHorizontallyResizable = false
        tv.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
        tv.string = Bullets.display(text)
        tv.onSplit = { [store, id] in store.splitParagraph(after: id) }
        tv.blankLines = section
        tv.onImages = onImages
        tv.citationKeys = { [store] in store.exporter.bibKeys }
        Self.style(tv)
        return tv
    }

    func updateNSView(_ tv: ListTextView, context: Context) {
        context.coordinator.parent = self
        tv.onImages = onImages
        let shown = Bullets.markdown(tv.string)
        // a section's field keeps the blank lines being typed: only a change of its paragraphs replaces it
        if section ? Self.paragraphs(shown) != Self.paragraphs(text) : shown != text {
            tv.string = Bullets.display(text)
            Self.style(tv)
        }
        if store.focusParagraph == id {
            DispatchQueue.main.async {
                tv.window?.makeFirstResponder(tv)
                tv.setSelectedRange(NSRange(location: (tv.string as NSString).length, length: 0))
                store.focusParagraph = nil
            }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView tv: ListTextView, context: Context) -> CGSize? {
        guard let w = proposal.width, w.isFinite, w < 5000, let tc = tv.textContainer, let lm = tv.layoutManager else { return nil }
        let old = tc.containerSize
        tc.containerSize = NSSize(width: w, height: .greatestFiniteMagnitude)
        lm.ensureLayout(for: tc)
        let h = ceil(max(lm.usedRect(for: tc).height, Self.font.pointSize * 1.35)) + 4
        if abs(old.width - tv.frame.width) < 1 || tv.frame.width == 0 { tc.containerSize = old }
        return CGSize(width: w, height: h)
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    /// Serif 13 pt at 1.35 line height; list lines hang their wrapped lines under the text.
    static func style(_ tv: NSTextView) {
        guard let ts = tv.textStorage else { return }
        let ns = ts.string as NSString
        ts.beginEditing()
        ts.setAttributes([.font: font, .foregroundColor: NSColor.textColor], range: NSRange(location: 0, length: ns.length))
        var loc = 0
        while loc <= ns.length {
            let r = ns.lineRange(for: NSRange(location: loc, length: 0))
            let ps = NSMutableParagraphStyle()
            ps.lineHeightMultiple = 1.35
            if let m = ListLine(ns.substring(with: r)) {
                ps.headIndent = ((m.indent + m.marker) as NSString).size(withAttributes: [.font: font]).width
            }
            ts.addAttribute(.paragraphStyle, value: ps, range: r.length > 0 ? r : NSRange(location: loc, length: 0))
            if NSMaxRange(r) <= loc { break }
            loc = NSMaxRange(r)
        }
        // text styles (src/richtext.js): markers dimmed, styled text shown styled
        var at = 0
        for sp in RichText.spans(ts.string) {
            let r = NSRange(location: at, length: sp.length)
            at += sp.length
            guard NSMaxRange(r) <= ns.length else { break }
            if sp.marker {
                ts.addAttribute(.foregroundColor, value: NSColor.tertiaryLabelColor, range: r)
                // the long HTML tags of colours are folded away (still in the text: the cursor steps over them)
                if sp.length > 2 { ts.addAttributes([.font: NSFont.systemFont(ofSize: 0.5), .foregroundColor: NSColor.clear], range: r) }
                continue
            }
            var traits: NSFontDescriptor.SymbolicTraits = []
            if sp.bold { traits.insert(.bold) }
            if sp.italic || sp.comment { traits.insert(.italic) }
            if !traits.isEmpty { ts.addAttribute(.font, value: NSFont(descriptor: font.fontDescriptor.withSymbolicTraits(traits), size: font.pointSize) ?? font, range: r) }
            if sp.strike { ts.addAttribute(.strikethroughStyle, value: NSUnderlineStyle.single.rawValue, range: r) }
            if let c = sp.color { ts.addAttribute(.foregroundColor, value: c, range: r) }
            if sp.comment { ts.addAttribute(.foregroundColor, value: NSColor.secondaryLabelColor, range: r) }
            if let b = sp.background { ts.addAttribute(.backgroundColor, value: b.withAlphaComponent(0.6), range: r) }
        }
        ts.endEditing()
        tv.typingAttributes = [.font: font, .foregroundColor: NSColor.textColor]
        tv.invalidateIntrinsicContentSize()
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: ParagraphEditor
        init(_ p: ParagraphEditor) { parent = p }

        func textDidChange(_ n: Notification) {
            guard let tv = n.object as? ListTextView else { return }
            // "- " or "* " typed at a line start becomes a bullet.
            let shown = Bullets.display(Bullets.markdown(tv.string.replacingOccurrences(of: "\n* ", with: "\n- ")))
            if shown != tv.string, shown.count == tv.string.count {
                let sel = tv.selectedRanges
                tv.textStorage?.replaceCharacters(in: NSRange(location: 0, length: (tv.string as NSString).length), with: shown)
                tv.selectedRanges = sel
            }
            ParagraphEditor.style(tv)
            parent.text = Bullets.markdown(tv.string)
            // `[@` or `; @` just typed: suggest citation keys
            let at = tv.selectedRange().location, ns = tv.string as NSString
            if at >= 2, ["[@", " @"].contains(ns.substring(with: NSRange(location: at - 2, length: 2))), !(tv.citationKeysEmpty) {
                DispatchQueue.main.async { tv.complete(nil) }
            }
        }
    }
}
