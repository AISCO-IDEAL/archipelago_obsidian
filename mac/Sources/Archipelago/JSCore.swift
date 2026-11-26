import Foundation
import JavaScriptCore

/// The common core (`src/core.js`, `latex.js`, `fromlatex.js`, `richtext.js` of the repo) run in JavaScriptCore.
/// The Obsidian plugin runs the same files, so both apps read, write and export a document the same way.
/// The Swift structs mirror the JS objects field by field; they cross as JSON.
@MainActor
final class JSCore {
    static let shared = JSCore()

    let ctx: JSContext
    private(set) var loadError: String?

    /// The folder with the JS files: inside the app (make-app.sh copies them), else `src/` of the repo this file is in.
    static var sourceDir: URL {
        if let r = Bundle.main.resourceURL?.appendingPathComponent("core"), FileManager.default.fileExists(atPath: r.appendingPathComponent("core.js").path) { return r }
        return URL(fileURLWithPath: #filePath).deletingLastPathComponent()   // Sources/Archipelago
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()   // mac/.. = repo
            .appendingPathComponent("src")
    }

    private init() {
        ctx = JSContext()!
        var errors: [String] = []
        ctx.exceptionHandler = { _, e in errors.append(e?.toString() ?? "JS error") }
        ctx.evaluateScript("var self = this;")
        for f in ["core.js", "richtext.js", "latex.js", "fromlatex.js"] {
            let url = Self.sourceDir.appendingPathComponent(f)
            guard let src = try? String(contentsOf: url, encoding: .utf8) else { errors.append("missing \(url.path)"); continue }
            ctx.evaluateScript(src, withSourceURL: url)
        }
        ctx.exceptionHandler = { _, e in NSLog("Archipelago JS: %@", e?.toString() ?? "?") }
        loadError = errors.isEmpty ? nil : errors.joined(separator: "\n")
        if let loadError { NSLog("Archipelago JS core: %@", loadError) }
    }

    /// `Module.fn(args…)`; arguments are JSON-able Swift values. Throws with the JS message.
    @discardableResult
    func call(_ module: String, _ fn: String, _ args: [Any]) throws -> JSValue {
        var thrown: String?
        ctx.exceptionHandler = { _, e in thrown = e?.toString() }
        defer { ctx.exceptionHandler = { _, e in NSLog("Archipelago JS: %@", e?.toString() ?? "?") } }
        guard let f = ctx.objectForKeyedSubscript(module)?.objectForKeyedSubscript(fn), !f.isUndefined else {
            throw CoreError.js("\(module).\(fn) is not there" + (loadError.map { ": " + $0 } ?? ""))
        }
        let r = f.call(withArguments: args.map(toJS))!
        if let thrown { throw CoreError.js(thrown) }
        return r
    }

    /// A Swift value as a JS value (dictionaries and arrays via JSON, so nested numbers and nulls are exact).
    func toJS(_ v: Any) -> JSValue {
        if v is NSNull { return JSValue(nullIn: ctx) }
        if v is [String: Any] || v is [Any], let data = try? JSONSerialization.data(withJSONObject: v),
           let s = String(data: data, encoding: .utf8) {
            return ctx.objectForKeyedSubscript("JSON").invokeMethod("parse", withArguments: [s])
        }
        return JSValue(object: v, in: ctx)
    }

    /// A JS value as Foundation objects (via JSON).
    func fromJS(_ v: JSValue) -> Any? {
        guard !v.isUndefined, !v.isNull else { return nil }
        guard let s = ctx.objectForKeyedSubscript("JSON").invokeMethod("stringify", withArguments: [v])?.toString(),
              let data = s.data(using: .utf8) else { return nil }
        return try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
    }

    enum CoreError: Error, CustomStringConvertible {
        case js(String)
        var description: String { if case .js(let m) = self { return m }; return "" }
    }
}

// MARK: - PaperDoc <-> JS document

private func pt(_ p: CGPoint?) -> Any { p.map { ["x": Double($0.x), "y": Double($0.y)] as [String: Any] } ?? NSNull() }
private func ptFrom(_ v: Any?) -> CGPoint? {
    guard let d = v as? [String: Any], let x = (d["x"] as? NSNumber)?.doubleValue, let y = (d["y"] as? NSNumber)?.doubleValue else { return nil }
    return CGPoint(x: x, y: y)
}
private func num(_ v: CGFloat?) -> Any { v.map { Double($0) as Any } ?? NSNull() }
private func numFrom(_ v: Any?) -> CGFloat? { (v as? NSNumber).map { CGFloat($0.doubleValue) } }
private func str(_ v: Any?) -> String { v as? String ?? "" }
private func strs(_ v: Any?) -> [String] { v as? [String] ?? [] }
private func uuid(_ v: Any?) -> UUID { (v as? String).flatMap(UUID.init(uuidString:)) ?? UUID() }

extension Paragraph.Meta {
    var js: [String: Any] { ["claim": claim, "cid": cid, "needs": needs, "pos": pt(pos), "w": num(w)] }
    init(js d: [String: Any]) { self.init(claim: str(d["claim"]), cid: str(d["cid"]), needs: strs(d["needs"]), pos: ptFrom(d["pos"]), w: numFrom(d["w"])) }
}

extension Paragraph {
    var js: [String: Any] {
        ["id": id.uuidString, "claim": claim, "cid": cid, "needs": needs, "pos": pt(pos), "w": num(w), "text": text,
         "orig": orig.js, "origClaimLine": origClaimLine as Any? ?? NSNull(), "trailing": trailing, "autoPlace": autoPlace]
    }
    init(js d: [String: Any]) {
        self.init(id: uuid(d["id"]), claim: str(d["claim"]), cid: str(d["cid"]), needs: strs(d["needs"]), pos: ptFrom(d["pos"]),
                  w: numFrom(d["w"]), text: str(d["text"]), orig: Meta(js: d["orig"] as? [String: Any] ?? [:]),
                  origClaimLine: d["origClaimLine"] as? String, trailing: strs(d["trailing"]), autoPlace: d["autoPlace"] as? Bool ?? false)
    }
}

extension DocSection {
    var js: [String: Any] {
        ["id": id.uuidString, "title": title, "synopsis": synopsis, "island": pt(island), "origTitle": origTitle,
         "origSynopsis": origSynopsis, "origIsland": pt(origIsland), "headerLines": headerLines,
         "paragraphs": paragraphs.map(\.js), "sid": sid, "origSid": origSid]
    }
    init(js d: [String: Any]) {
        self.init(id: uuid(d["id"]), title: str(d["title"]), synopsis: str(d["synopsis"]), island: ptFrom(d["island"]),
                  origTitle: str(d["origTitle"]), origSynopsis: str(d["origSynopsis"]), origIsland: ptFrom(d["origIsland"]),
                  headerLines: strs(d["headerLines"]), paragraphs: (d["paragraphs"] as? [[String: Any]] ?? []).map(Paragraph.init(js:)),
                  sid: str(d["sid"]), origSid: str(d["origSid"]))
    }
}

extension Idea {
    var js: [String: Any] { ["id": id.uuidString, "cid": cid, "text": text, "pos": pt(pos), "to": to] }
    init(js d: [String: Any]) { self.init(id: uuid(d["id"]), cid: str(d["cid"]), text: str(d["text"]), pos: ptFrom(d["pos"]) ?? .zero, to: str(d["to"])) }
}

extension PaperDoc {
    var js: [String: Any] {
        ["title": title, "thesis": thesis, "origTitle": origTitle, "origThesis": origThesis,
         "unplaced": unplaced.map(\.js), "origUnplaced": origUnplaced.map(\.js),
         "frontLines": frontLines as Any? ?? NSNull(),
         "unplacedRange": unplacedRange.map { [$0.lowerBound, $0.upperBound] } as Any? ?? NSNull(),
         "notesLines": notesLines as Any? ?? NSNull(), "preamble": preamble, "sections": sections.map(\.js),
         "eol": eol, "bom": bom, "formatLine": formatLine as Any? ?? NSNull()]
    }
    init(js d: [String: Any]) {
        self.init()
        title = str(d["title"]); thesis = str(d["thesis"]); origTitle = str(d["origTitle"]); origThesis = str(d["origThesis"])
        unplaced = (d["unplaced"] as? [[String: Any]] ?? []).map(Idea.init(js:))
        origUnplaced = (d["origUnplaced"] as? [[String: Any]] ?? []).map(Idea.init(js:))
        frontLines = d["frontLines"] as? [String]
        if let r = d["unplacedRange"] as? [Int], r.count == 2 { unplacedRange = r[0]..<r[1] }
        notesLines = d["notesLines"] as? [String]
        preamble = strs(d["preamble"])
        sections = (d["sections"] as? [[String: Any]] ?? []).map(DocSection.init(js:))
        eol = d["eol"] as? String ?? "\n"; bom = d["bom"] as? Bool ?? false; formatLine = d["formatLine"] as? String
    }
}

/// Run a JS function that changes a document in place; the changed document comes back.
@MainActor
func withJSDoc<T>(_ d: inout PaperDoc, _ body: (JSValue) throws -> T) rethrows -> T {
    let core = JSCore.shared, obj = core.toJS(d.js)
    let r = try body(obj)
    if let back = core.fromJS(obj) as? [String: Any] { d = PaperDoc(js: back) }
    return r
}
