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
        if Markdown.trimmed(line).isEmpty {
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
        Self.style(tv)
        return tv
    }

    func updateNSView(_ tv: ListTextView, context: Context) {
        context.coordinator.parent = self
        if Bullets.markdown(tv.string) != text {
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
        ts.endEditing()
        tv.typingAttributes = [.font: font, .foregroundColor: NSColor.textColor]
        tv.invalidateIntrinsicContentSize()
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: ParagraphEditor
        init(_ p: ParagraphEditor) { parent = p }

        func textDidChange(_ n: Notification) {
            guard let tv = n.object as? NSTextView else { return }
            // "- " or "* " typed at a line start becomes a bullet.
            let shown = Bullets.display(Bullets.markdown(tv.string.replacingOccurrences(of: "\n* ", with: "\n- ")))
            if shown != tv.string, shown.count == tv.string.count {
                let sel = tv.selectedRanges
                tv.textStorage?.replaceCharacters(in: NSRange(location: 0, length: (tv.string as NSString).length), with: shown)
                tv.selectedRanges = sel
            }
            ParagraphEditor.style(tv)
            parent.text = Bullets.markdown(tv.string)
        }
    }
}
