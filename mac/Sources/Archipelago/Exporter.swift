import AppKit
import CryptoKit
import Foundation
import JavaScriptCore
import Security

/// Export: quick LaTeX check, a fix pass by a small Claude model, a one-way push to Overleaf, then the full PDF.
/// The same steps as the Obsidian plugin (src/ui.js `exportPaper`). What the two share lives in src/latex.js
/// (LaTeX, fix prompt, applying the fixes, commit message); here are only the programs it starts and the UI state.
///
/// Files: the project folder `<doc dir>/<slug>_overleaf/` is what Overleaf gets (.tex, .bib, figures, latexmkrc).
/// The PDF is built in `~/.cache/archipelago-latex/<hash>/`, Overleaf's working copy is `~/.cache/archipelago-overleaf/<hash>`,
/// Tectonic is in `~/.cache/archipelago-tectonic/` (all shared with the plugin).
@MainActor @Observable
final class Exporter {
    struct TexError: Identifiable { let id = UUID(); let line: Int; let text: String }
    struct Template: Identifiable { var id: String { name }; let name: String; let text: String }

    @ObservationIgnored unowned let store: Store
    var tex = ""
    var warnings: [String] = []
    var errors: [TexError] = []
    var log = ""
    var pdf: Data?
    var busy: String?
    var lastFixes: [(old: String, new: String)] = []
    /// What the last Apply of an edited LaTeX did (FromLatex.importTex's report: applied, skipped, conflict).
    var report: [(kind: String, text: String)] = []
    /// The LaTeX view is being edited: the text being edited.
    var draft: String?

    init(store: Store) { self.store = store }

    static let tectonicVersion = "0.17.0"
    static let tectonicSHA = "a3f1cac7c5678f01661a92212f58480ae3b0634115d880dbc59e2953ded45667"   // aarch64-apple-darwin
    static let maxFixRounds = 2
    static var home: URL { FileManager.default.homeDirectoryForCurrentUser }
    static var tectonicHome: URL { home.appending(path: ".cache/archipelago-tectonic") }
    static var tectonicExe: URL { tectonicHome.appending(path: "\(tectonicVersion)/tectonic") }
    /// Your own templates (`<name>.tex`, and class or style files they need), next to the built-in ones.
    static var templateDir: URL { home.appending(path: "Library/Application Support/Archipelago/latex_templates") }

    // MARK: Shared core

    private var latex: JSValue { JSCore.shared.ctx.objectForKeyedSubscript("Latex") }
    private func js(_ fn: String, _ args: [Any]) -> JSValue? { try? JSCore.shared.call("Latex", fn, args) }

    var templates: [Template] {
        var out: [Template] = []
        let builtin = JSCore.shared.fromJS(latex.objectForKeyedSubscript("BUILTIN")) as? [[String: Any]] ?? []
        for t in builtin { if let n = t["name"] as? String, let x = t["text"] as? String { out.append(Template(name: n, text: x)) } }
        let files = (try? FileManager.default.contentsOfDirectory(at: Self.templateDir, includingPropertiesForKeys: nil)) ?? []
        for f in files.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) where f.pathExtension == "tex" {
            let name = f.deletingPathExtension().lastPathComponent
            guard let text = try? String(contentsOf: f, encoding: .utf8) else { continue }
            out.removeAll { $0.name == name }   // a file of the same name replaces the built-in one
            out.append(Template(name: name, text: text))
        }
        return out
    }

    func front(_ key: String) -> String { js("front", [store.doc.js, key])?.toString() ?? "" }
    func setFront(_ key: String, _ value: String) {
        var d = store.doc
        withJSDoc(&d) { obj in _ = latex.invokeMethod("setFront", withArguments: [obj, key, value]) }
        store.doc = d
    }
    var templateName: String {
        let want = front("latex"), list = templates
        return (list.first { $0.name == want } ?? list.first { $0.name == "article" } ?? list.first)?.name ?? "article"
    }

    var docDir: URL? { store.url?.deletingLastPathComponent() }
    var slug: String { js("fileSlug", [store.url?.deletingPathExtension().lastPathComponent ?? "document"])?.toString() ?? "document" }
    var projectDir: URL? { docDir?.appending(path: slug + "_overleaf") }
    var buildDir: URL {
        let key = js("hashOf", [store.url?.path ?? "untitled"])?.toString() ?? "x"
        return Self.home.appending(path: ".cache/archipelago-latex/mac-" + key)
    }
    /// The .bib files of the document's folder.
    var bibFiles: [URL] {
        guard let dir = docDir else { return [] }
        return ((try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []).filter { $0.pathExtension == "bib" }.sorted { $0.path < $1.path }
    }

    /// The citation keys of the .bib files of the document's folder.
    var bibKeys: [String] {
        bibFiles.compactMap { try? String(contentsOf: $0, encoding: .utf8) }
            .flatMap { t -> [String] in
                let f = JSCore.shared.ctx.evaluateScript("(function (t) { return [...Latex.bibKeys(t)]; })")!   // a Set in JS
                return JSCore.shared.fromJS(f.call(withArguments: [t])) as? [String] ?? []
            }
    }

    /// The options of src/latex.js `toLatex` for this document (template, figures, .bib), as a JS object; `figures` collects
    /// the figure paths the LaTeX uses.
    private func latexOptions(_ figures: UnsafeMutablePointer<[String]>?) -> JSValue {
        let ctx = JSCore.shared.ctx, dir = docDir
        let figurePath: @convention(block) (String) -> Any = { rel in
            guard let dir, FileManager.default.fileExists(atPath: dir.appending(path: rel).path) else { return NSNull() }
            figures?.pointee.append(rel)
            return rel
        }
        let make = ctx.evaluateScript("(function (template, figurePath, bibFiles, bibKeys) { return { template, figurePath, bibFiles, bibKeys: new Set(bibKeys) }; })")!
        return make.call(withArguments: [templates.first { $0.name == templateName }?.text ?? "", JSValue(object: figurePath, in: ctx)!,
                                         bibFiles.isEmpty ? [] : ["refs"], bibKeys])
    }

    /// The document as LaTeX now (made by src/latex.js), and the figures it uses (relative to the document's folder).
    @discardableResult
    func makeTex() -> [String] {
        var figures: [String] = []
        let ctx = JSCore.shared.ctx
        let f = ctx.evaluateScript("""
            (function (text, opts) {
              const d = Core.parse(text); Core.normalizeText(d);
              const r = Latex.toLatex(d, opts);
              return { tex: r.tex, warnings: r.warnings.map(w => w.text) };
            })
            """)!
        let r = withUnsafeMutablePointer(to: &figures) { f.call(withArguments: [Markdown.serialize(store.doc), latexOptions($0)]) }
        let out = r.flatMap { JSCore.shared.fromJS($0) } as? [String: Any] ?? [:]
        tex = out["tex"] as? String ?? ""
        warnings = out["warnings"] as? [String] ?? []
        return Array(Set(figures)).sorted()
    }

    // MARK: The way back: an edited LaTeX into the document (src/fromlatex.js)

    /// Take the edited LaTeX over into the document (one undo step). A changed preamble asks first: keep it as this document's
    /// template (saved in the templates folder), or let the template replace it. False when cancelled.
    @discardableResult
    func apply(_ theirs: String) -> Bool {
        let base = tex
        guard FromLatexNorm(theirs) != FromLatexNorm(base) else { return true }
        let ctx = JSCore.shared.ctx
        let f = ctx.evaluateScript("""
            (function (text, opts, theirs, base, keep) {
              const d = Core.parse(text); Core.normalizeText(d);
              const dry = JSON.parse(JSON.stringify(d)), r0 = FromLatex.importTex(dry, { ...opts, theirs, base });
              if (r0.preamble != null && keep === null) return { ask: true };
              const template = r0.preamble != null && keep ? FromLatex.templateFrom(dry, theirs, opts) : null;
              const r = FromLatex.importTex(d, { ...opts, theirs, base }); Core.normalizeText(d);
              return { text: Core.serialize(d), changed: r.changed, report: r.report.map(x => [x.kind, x.text]), template };
            })
            """)!
        let note = Markdown.serialize(store.doc)
        var out = f.call(withArguments: [note, latexOptions(nil), theirs, base, NSNull()]).flatMap { JSCore.shared.fromJS($0) } as? [String: Any] ?? [:]
        if out["ask"] as? Bool == true {
            let keep = Ask.choose("The preamble was changed", "The packages and settings before the text differ from this document's template. Keep them as this document's template, or let the template replace them?", ["Keep them as the template", "Use the template"])
            guard let keep else { return false }
            out = f.call(withArguments: [note, latexOptions(nil), theirs, base, keep.hasPrefix("Keep")]).flatMap { JSCore.shared.fromJS($0) } as? [String: Any] ?? [:]
        }
        guard let text = out["text"] as? String else { return false }
        if let t = out["template"] as? String {
            let name = slug + "_edited"
            try? FileManager.default.createDirectory(at: Self.templateDir, withIntermediateDirectories: true)
            try? t.write(to: Self.templateDir.appending(path: name + ".tex"), atomically: true, encoding: .utf8)
            store.replaceText(text)
            setFront("latex", name)
        } else {
            store.replaceText(text)
        }
        report = (out["report"] as? [[String]] ?? []).map { (kind: $0.first ?? "", text: $0.last ?? "") }
        store.status = "\((out["changed"] as? NSNumber)?.intValue ?? 0) change(s) taken over"
        makeTex()
        return true
    }

    private func FromLatexNorm(_ s: String) -> String { (try? JSCore.shared.call("FromLatex", "norm", [s]).toString()) ?? s }

    // MARK: Programs

    struct Run { let code: Int32; let out: String }

    /// Run a program to its end (stdout and stderr together), off the main thread.
    nonisolated static func run(_ exe: String, _ args: [String], cwd: URL? = nil, env: [String: String] = [:], timeout: TimeInterval = 600) async -> Run {
        await Task.detached {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: exe)
            p.arguments = args
            if let cwd { p.currentDirectoryURL = cwd }
            var e = ProcessInfo.processInfo.environment
            e["PATH"] = (e["PATH"] ?? "/usr/bin:/bin") + ":/opt/homebrew/bin:/usr/local/bin:/Library/TeX/texbin"
            for (k, v) in env { e[k] = v }
            p.environment = e
            let pipe = Pipe()
            p.standardOutput = pipe
            p.standardError = pipe
            p.standardInput = FileHandle.nullDevice
            do { try p.run() } catch { return Run(code: -1, out: "\(exe): \(error.localizedDescription)") }
            let timer = DispatchWorkItem { if p.isRunning { p.terminate() } }
            DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: timer)
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            p.waitUntilExit()
            timer.cancel()
            return Run(code: p.terminationStatus, out: String(decoding: data, as: UTF8.self))
        }.value
    }

    /// Download Tectonic once (checked against its SHA-256), as the plugin does.
    func installTectonic() async throws {
        if FileManager.default.isExecutableFile(atPath: Self.tectonicExe.path) { return }
        let name = "tectonic-\(Self.tectonicVersion)-aarch64-apple-darwin.tar.gz"
        let url = URL(string: "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%40\(Self.tectonicVersion)/\(name)")!
        let (data, _) = try await URLSession.shared.data(from: url)
        guard SHA256.hash(data: data).map({ String(format: "%02x", $0) }).joined() == Self.tectonicSHA else { throw Failure("Tectonic's download did not match its checksum") }
        let tmp = FileManager.default.temporaryDirectory.appending(path: "archipelago-tectonic-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
        try data.write(to: tmp.appending(path: name))
        let r = await Self.run("/usr/bin/tar", ["xzf", name], cwd: tmp)
        guard r.code == 0 else { throw Failure("Tectonic could not be unpacked: " + r.out) }
        try FileManager.default.createDirectory(at: Self.tectonicExe.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? FileManager.default.removeItem(at: Self.tectonicExe)
        try FileManager.default.moveItem(at: tmp.appending(path: "tectonic"), to: Self.tectonicExe)
    }

    struct Failure: Error, CustomStringConvertible { let description: String; init(_ s: String) { description = s } }

    /// Compile `tex` in the cache: `quick` = one pass, images as empty boxes, no PDF. Sets `errors` and `log`; returns success.
    func compile(_ tex: String, quick: Bool) async -> Bool {
        do { try await installTectonic() } catch { errors = [TexError(line: 0, text: "\(error)")]; return false }
        let fm = FileManager.default, build = quick ? buildDir.appending(path: "check") : buildDir
        try? fm.createDirectory(at: build, withIntermediateDirectories: true)
        for f in ["main.pdf", "main.log", "main.xdv"] { try? fm.removeItem(at: build.appending(path: f)) }
        // the .bib files of the folder as one (the .tex names `refs`)
        let refs = bibFiles.compactMap { try? String(contentsOf: $0, encoding: .utf8) }.joined(separator: "\n\n")
        try? refs.write(to: build.appending(path: "refs.bib"), atomically: true, encoding: .utf8)
        let pre = quick ? "\\PassOptionsToPackage{draft}{graphicx}" : ""   // on line 1: error line numbers stay the same
        try? (pre + tex).write(to: build.appending(path: "main.tex"), atomically: true, encoding: .utf8)
        var args = [build.appending(path: "main.tex").path, "--outdir", build.path, "--keep-logs", "--chatter", "minimal"]
        if quick { args += ["--outfmt", "xdv", "--reruns", "0"] }
        args += ["-Z", "search-path=\(build.path)", "-Z", "search-path=\(Self.templateDir.path)"]
        if let dir = docDir { args += ["-Z", "search-path=\(dir.path)"] }
        let r = await Self.run(Self.tectonicExe.path, args, cwd: docDir ?? build,
                               env: ["TECTONIC_CACHE_DIR": Self.tectonicHome.appending(path: "cache").path])
        log = (try? String(contentsOf: build.appending(path: "main.log"), encoding: .isoLatin1)) ?? r.out
        if r.code != 0 { log += "\n\n---- Tectonic ----\n" + r.out }
        let errs = js("logErrors", [log, "main.tex"]).flatMap { JSCore.shared.fromJS($0) } as? [[String: Any]] ?? []
        errors = errs.map { TexError(line: ($0["line"] as? NSNumber)?.intValue ?? 0, text: $0["text"] as? String ?? "") }
        if r.code != 0 && errors.isEmpty { errors = [TexError(line: 0, text: "LaTeX stopped. See the log.")] }
        if quick { return r.code == 0 && errors.isEmpty }
        pdf = try? Data(contentsOf: build.appending(path: "main.pdf"))
        return r.code == 0 && pdf != nil
    }

    /// The `claude` program (its installer puts it in ~/.local/bin).
    static var claude: String {
        for p in [home.appending(path: ".local/bin/claude").path, "/opt/homebrew/bin/claude", "/usr/local/bin/claude"] where FileManager.default.isExecutableFile(atPath: p) { return p }
        return "/usr/bin/env"
    }

    /// One fix pass: haiku answers with exact replacements in the note (src/latex.js `fixPrompt`, `applyFixes`).
    func fixPass() async -> Bool {
        let note = Markdown.serialize(store.doc)
        let res: [String: Any] = ["errors": errors.map { ["line": $0.line, "text": $0.text] }, "log": log]
        guard let prompt = js("fixPrompt", [note, res, tex])?.toString() else { return false }
        let exe = Self.claude
        let args = (exe == "/usr/bin/env" ? ["claude"] : []) + ["-p", prompt, "--model", "haiku", "--tools", "", "--output-format", "text", "--no-session-persistence"]
        let r = await Self.run(exe, args, timeout: 120)
        guard r.code == 0 else { store.status = "Fix pass: Claude did not run"; NSLog("claude: %@", r.out); return false }
        guard let out = js("applyFixes", [note, r.out]).flatMap({ JSCore.shared.fromJS($0) }) as? [String: Any],
              let text = out["text"] as? String, let done = out["done"] as? [[String: String]], !done.isEmpty else { return false }
        store.replaceText(text)
        lastFixes += done.map { (old: $0["old"] ?? "", new: $0["new"] ?? "") }
        return true
    }

    // MARK: Project folder and Overleaf

    /// Write the project folder: the .tex, one .bib, the figures the .tex uses, the template's support files, a latexmkrc.
    func writeProject(figures: [String]) throws {
        guard let dir = projectDir, let docDir else { throw Failure("Save the document first.") }
        let fm = FileManager.default
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        // the .tex names `refs`: the .bib files of the document's folder go there as one
        let refs = bibFiles.compactMap { try? String(contentsOf: $0, encoding: .utf8) }.joined(separator: "\n\n")
        if !refs.isEmpty { try refs.write(to: dir.appending(path: "refs.bib"), atomically: true, encoding: .utf8) }
        try tex.write(to: dir.appending(path: slug + ".tex"), atomically: true, encoding: .utf8)
        for rel in figures {
            let to = dir.appending(path: rel)
            try? fm.createDirectory(at: to.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? fm.removeItem(at: to)
            try? fm.copyItem(at: docDir.appending(path: rel), to: to)
        }
        for f in (try? fm.contentsOfDirectory(at: Self.templateDir, includingPropertiesForKeys: nil)) ?? [] where f.pathExtension != "tex" {
            try? fm.removeItem(at: dir.appending(path: f.lastPathComponent))
            try? fm.copyItem(at: f, to: dir.appending(path: f.lastPathComponent))
        }
        let rc = dir.appending(path: "latexmkrc")
        if !fm.fileExists(atPath: rc.path), let text = latex.objectForKeyedSubscript("LATEXMKRC")?.toString() { try text.write(to: rc, atomically: true, encoding: .utf8) }
    }

    /// The Git URL of an Overleaf project from what a user pastes (the browser address or the Git URL).
    static func overleafGitURL(_ input: String) -> String? {
        let t = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if let r = t.range(of: #"overleaf\.com/(?:project/)?[0-9a-fA-F]{24}"#, options: .regularExpression) {
            return "https://git.overleaf.com/" + String(t[r].suffix(24))
        }
        return t.range(of: #"^(https?|file)://\S+$"#, options: .regularExpression) != nil ? t : nil
    }
    static func isOverleaf(_ url: String) -> Bool { url.range(of: #"^https://git\.overleaf\.com/[0-9a-fA-F]{24}$"#, options: .regularExpression) != nil }

    enum Publish { case ok(String), unchanged, moved(first: Bool, log: String, stat: String) }

    /// The project folder to Overleaf, one way (src/overleaf.js `publish`): on top of what Overleaf has, the files made exactly the
    /// folder's. When Overleaf has commits this Mac did not push, nothing is pushed unless `overwrite`.
    func publish(_ url: String, overwrite: Bool) async throws -> Publish {
        guard let folder = projectDir else { throw Failure("Save the document first.") }
        if url.hasPrefix("http") && !Self.isOverleaf(url) { throw Failure("Only Overleaf projects (https://git.overleaf.com/…) can be exported to.") }
        let token = url.hasPrefix("http") ? Keychain.token : nil
        if url.hasPrefix("http") && token == nil { throw Failure("An Overleaf Git token is needed: Overleaf > Account settings > Git integration. Then Overleaf > Set Git Token… here.") }
        let fm = FileManager.default
        let mirror = Self.home.appending(path: ".cache/archipelago-overleaf/" + (js("hashOf", [url])?.toString() ?? "x"))
        var env = ["GIT_TERMINAL_PROMPT": "0", "GIT_AUTHOR_NAME": "Archipelago", "GIT_AUTHOR_EMAIL": "archipelago@localhost",
                   "GIT_COMMITTER_NAME": "Archipelago", "GIT_COMMITTER_EMAIL": "archipelago@localhost"]
        if let token {
            env["GIT_CONFIG_COUNT"] = "1"; env["GIT_CONFIG_KEY_0"] = "http.extraHeader"
            env["GIT_CONFIG_VALUE_0"] = "Authorization: Basic " + Data("git:\(token)".utf8).base64EncodedString()
        }
        let envFixed = env
        func git(_ args: String...) async -> Run { await Self.run("/usr/bin/git", args, cwd: mirror, env: envFixed, timeout: 120) }
        func fail(_ r: Run, _ what: String) -> Failure {
            if r.out.range(of: "Authentication failed|403|401|could not read Username", options: .regularExpression) != nil { return Failure("Overleaf refused the login: check the Git token.") }
            return Failure("\(what) failed: " + String(r.out.suffix(400)))
        }
        if !fm.fileExists(atPath: mirror.appending(path: ".git").path) {
            try fm.createDirectory(at: mirror.deletingLastPathComponent(), withIntermediateDirectories: true)
            let r = await Self.run("/usr/bin/git", ["clone", "--quiet", "--", url, mirror.path], cwd: Self.home, env: env, timeout: 120)
            if r.code != 0 { try? fm.removeItem(at: mirror); throw fail(r, "Cloning the Overleaf project") }
        }
        let f = await git("fetch", "--quiet", "origin")
        if f.code != 0 { throw fail(f, "Fetching from Overleaf") }
        let head = await git("symbolic-ref", "--quiet", "--short", "HEAD")
        let branch = head.code == 0 ? head.out.trimmingCharacters(in: .whitespacesAndNewlines) : "master"
        let remoteRef = "origin/" + branch
        let remote = (await git("rev-parse", "--verify", "--quiet", remoteRef)).out.trimmingCharacters(in: .whitespacesAndNewlines)
        let publishedFile = mirror.appending(path: ".git/archipelago-published")
        let last = (try? String(contentsOf: publishedFile, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !remote.isEmpty && remote != last && !overwrite {
            let log = await git("log", "--format=%h  %an, %ar: %s", "-n", "8", last.isEmpty ? remoteRef : "\(last)..\(remoteRef)")
            let stat = last.isEmpty ? "" : (await git("diff", "--stat", last, remoteRef)).out
            return .moved(first: last.isEmpty, log: log.out.trimmingCharacters(in: .whitespacesAndNewlines), stat: stat.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        if !remote.isEmpty { _ = await git("reset", "--quiet", "--hard", remoteRef) }
        let texName = slug + ".tex"
        let oldTex = (try? String(contentsOf: mirror.appending(path: texName), encoding: .utf8)) ?? ""
        // the working copy becomes exactly the project folder
        for f in Self.files(mirror) where !fm.fileExists(atPath: folder.appending(path: f).path) { try? fm.removeItem(at: mirror.appending(path: f)) }
        for f in Self.files(folder) {
            let to = mirror.appending(path: f)
            try? fm.createDirectory(at: to.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? fm.removeItem(at: to)
            try fm.copyItem(at: folder.appending(path: f), to: to)
        }
        _ = await git("add", "-A")
        if (await git("diff", "--cached", "--quiet")).code == 0 {
            if !remote.isEmpty { try? remote.write(to: publishedFile, atomically: true, encoding: .utf8) }
            return .unchanged
        }
        let stat = (await git("diff", "--cached", "--shortstat")).out
        let message = js("exportMessage", [oldTex, tex, stat])?.toString() ?? "Export"
        let c = await git("commit", "--quiet", "-m", message)
        if c.code != 0 { throw fail(c, "Committing") }
        let p = remote.isEmpty ? await git("push", "--quiet", "origin", "HEAD:" + branch)
                               : await git("push", "--quiet", "--force-with-lease=\(branch):\(remote)", "origin", "HEAD:" + branch)
        if p.code != 0 {
            if p.out.range(of: "rejected|stale info|fetch first|non-fast-forward", options: .regularExpression) != nil { throw Failure("Overleaf changed while exporting: export again.") }
            throw fail(p, "Pushing to Overleaf")
        }
        try? (await git("rev-parse", "HEAD")).out.trimmingCharacters(in: .whitespacesAndNewlines).write(to: publishedFile, atomically: true, encoding: .utf8)
        return .ok(message)
    }

    /// The files of a folder, relative to it, without hidden ones and without the PDF at its top.
    nonisolated static func files(_ dir: URL) -> [String] {
        guard let e = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: [.isRegularFileKey], options: [.skipsHiddenFiles]) else { return [] }
        let base = dir.standardizedFileURL.path + "/"
        return e.compactMap { $0 as? URL }.filter { (try? $0.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true }
            .map { $0.standardizedFileURL.path.replacingOccurrences(of: base, with: "") }
            .filter { !($0.hasSuffix(".pdf") && !$0.contains("/")) }
    }

    // MARK: The export

    /// Check, fix, push, compile. `ask` answers the questions on the way (Overleaf address, overwrite).
    /// Progress lines for `--export-test`.
    private func trace(_ s: String) { if Ask.auto { FileHandle.standardError.write(Data(("export: " + s + "\n").utf8)) } }

    func export() async {
        trace("start")
        guard busy == nil else { return }
        store.save()
        guard store.url != nil, !store.isUntitled else { store.status = "Save the document first"; return }
        trace("saved")
        var url = front("overleaf")
        trace("overleaf = " + url)
        if url.isEmpty {
            guard let input = Ask.text("Connect to Overleaf", "The address of the Overleaf project (as the browser shows it) or its Git URL. An empty project is best: Export replaces what is there."),
                  let u = Self.overleafGitURL(input) else { return }
            setFront("overleaf", u)
            store.save()
            url = u
        }
        if url.hasPrefix("http") && Keychain.token == nil { askToken(); if Keychain.token == nil { return } }
        lastFixes = []
        defer { busy = nil }
        // 1. quick check and the fix pass
        var round = 0
        while true {
            busy = round == 0 ? "Checking the LaTeX…" : "Checking again after fix \(round)…"
            makeTex()
            trace("tex \(tex.count) chars, checking")
            if await compile(tex, quick: true) { break }
            trace("errors: \(errors.map(\.text))")
            if round >= Self.maxFixRounds { store.status = "Export stopped: LaTeX errors"; store.setLevel(.latex); return }
            busy = "\(errors.count) LaTeX error(s), asking Claude for a fix…"
            guard await fixPass() else { store.status = "Export stopped: LaTeX errors the fix pass could not repair"; store.setLevel(.latex); return }
            store.save()
            round += 1
        }
        // 2. push, one way
        busy = "Pushing to Overleaf…"
        do {
            try writeProject(figures: makeTex())
            var r = try await publish(url, overwrite: false)
            if case .moved(let first, let log, let stat) = r {
                let what = first ? "The Overleaf project has content that Archipelago did not export (a new project's main.tex, an upload)."
                                 : "The Overleaf project was changed outside Archipelago since the last export. Edits made there are not taken over: this document is the only source."
                guard Ask.confirm("Overwrite the Overleaf project?", [what, log, stat, "Overleaf keeps the old version in its history."].filter { !$0.isEmpty }.joined(separator: "\n\n"), "Overwrite") else {
                    store.status = "Export cancelled"; return
                }
                r = try await publish(url, overwrite: true)
            }
            switch r {
            case .ok(let m): store.status = m
            case .unchanged: store.status = "Overleaf is up to date"
            case .moved: return
            }
        } catch {
            store.status = "Export failed"
            Ask.inform("Export failed", "\(error)")
            return
        }
        // 3. the full PDF, here
        busy = "Making the PDF…"
        if await compile(tex, quick: false) { store.setLevel(.pdf) } else { store.setLevel(.latex) }
    }

    /// Make the PDF only (the PDF view's Compile button).
    func compileOnly() async {
        guard busy == nil else { return }
        busy = "Making the PDF…"
        defer { busy = nil }
        makeTex()
        _ = await compile(tex, quick: false)
    }

    func askToken() {
        if let t = Ask.text("Overleaf Git token", "Overleaf > Account settings > Git integration > Generate token. It is kept in the macOS keychain.", secure: true), !t.isEmpty {
            Keychain.token = t
        }
    }
}

/// The Overleaf token in the keychain.
enum Keychain {
    static let service = "ch.taebersold.archipelago.overleaf"
    static var token: String? {
        get {
            let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecReturnData as String: true]
            var out: CFTypeRef?
            guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
            return String(data: d, encoding: .utf8)
        }
        set {
            let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
            SecItemDelete(q as CFDictionary)
            if let v = newValue { SecItemAdd(q.merging([kSecValueData as String: Data(v.utf8)]) { $1 } as CFDictionary, nil) }
        }
    }
}

/// Small modal questions.
@MainActor
enum Ask {
    /// Tests: no dialogs; confirm says yes, questions get no answer.
    static var auto = false
    static func text(_ title: String, _ message: String, secure: Bool = false) -> String? {
        if auto { return nil }
        let a = NSAlert()
        a.messageText = title
        a.informativeText = message
        let f: NSTextField = secure ? NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 360, height: 24)) : NSTextField(frame: NSRect(x: 0, y: 0, width: 360, height: 24))
        a.accessoryView = f
        a.addButton(withTitle: "OK")
        a.addButton(withTitle: "Cancel")
        a.window.initialFirstResponder = f
        return a.runModal() == .alertFirstButtonReturn ? f.stringValue : nil
    }
    static func confirm(_ title: String, _ message: String, _ yes: String) -> Bool {
        if auto { print("confirm: \(title)\n\(message)"); return true }
        let a = NSAlert()
        a.messageText = title
        a.informativeText = message
        a.alertStyle = .warning
        a.addButton(withTitle: yes).hasDestructiveAction = true
        a.addButton(withTitle: "Cancel")
        return a.runModal() == .alertFirstButtonReturn
    }
    static func choose(_ title: String, _ message: String, _ options: [String]) -> String? {
        if auto { return nil }
        let a = NSAlert()
        a.messageText = title
        a.informativeText = message
        let pop = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 240, height: 26))
        pop.addItems(withTitles: options)
        a.accessoryView = pop
        a.addButton(withTitle: "OK")
        a.addButton(withTitle: "Cancel")
        return a.runModal() == .alertFirstButtonReturn ? pop.titleOfSelectedItem : nil
    }
    static func inform(_ title: String, _ message: String) {
        if auto { print("\(title): \(message)"); return }
        let a = NSAlert()
        a.messageText = title
        a.informativeText = message
        a.runModal()
    }
}
