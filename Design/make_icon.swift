// Renders icon.png (1024 x 1024): a white capital "A" in New York (the system serif, the font of
// the app name in the welcome window) on a near-black rounded square. Usage: swift make_icon.swift OUT.png
// rsvg-convert has no New York, so the glyph is drawn with AppKit/CoreText.
import AppKit

let args = CommandLine.arguments
let out = args.count > 1 ? args[1] : "icon.png"
/// Font spec: `ny:OPSZ:WGHT` picks an instance of the variable New York (opsz 12 to 256, wght 400
/// to 1000; the named cuts like NewYorkSmall-Black are not installed as fonts), anything else
/// is a PostScript name. Default: New York at the small optical size, black weight, so the
/// hairline stroke of the A stays heavy.
let spec = args.count > 2 ? args[2] : "ny:20:600"
let size = 1024
guard let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0,
                          space: CGColorSpace(name: CGColorSpace.sRGB)!,
                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { fatalError("no context") }
NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: false)

// Apple icon grid: an 824 px tile centred on the canvas, corner radius about 22.5 % of the tile.
let tile = CGRect(x: 100, y: 100, width: 824, height: 824)
let shape = NSBezierPath(roundedRect: tile, xRadius: 185, yRadius: 185)
// Soft drop shadow outside the tile only, like the system icons.
NSGraphicsContext.saveGraphicsState()
let shadow = NSShadow()
shadow.shadowColor = NSColor.black.withAlphaComponent(0.28)
shadow.shadowBlurRadius = 20
shadow.shadowOffset = NSSize(width: 0, height: -10)
shadow.set()
NSColor(srgbRed: 0x1C / 255.0, green: 0x1C / 255.0, blue: 0x1E / 255.0, alpha: 1).setFill()
shape.fill()
NSGraphicsContext.restoreGraphicsState()

func makeFont(_ pt: CGFloat) -> NSFont {
    let p = spec.split(separator: ":")
    guard p.count == 3, p[0] == "ny", let opsz = Double(p[1]), let wght = Double(p[2]) else {
        guard let f = NSFont(name: spec, size: pt) else { fatalError("no font \(spec)") }
        return f
    }
    let base = NSFont.systemFont(ofSize: pt).fontDescriptor.withDesign(.serif)!
    // Axis tags as 4-byte integers: 'opsz' and 'wght'. Fixing opsz also stops automatic optical sizing.
    let d = CTFontDescriptorCreateCopyWithAttributes(base as CTFontDescriptor, [
        kCTFontVariationAttribute: [0x6F70_737A: opsz, 0x7767_6874: wght],
        kCTFontOpticalSizeAttribute: opsz,
    ] as CFDictionary)
    return CTFontCreateWithFontDescriptor(d, pt, nil) as NSFont
}

// Letter height about 58 % of the canvas: size the font so the cap height hits that.
let probe = makeFont(100)
let font = makeFont(100 * 0.58 * CGFloat(size) / probe.capHeight)

// Centre the glyph's ink bounds, then nudge it up a little so it sits optically centred.
let line = CTLineCreateWithAttributedString(NSAttributedString(string: "A", attributes: [.font: font, .foregroundColor: NSColor.white]))
let ink = CTLineGetBoundsWithOptions(line, .useGlyphPathBounds)
let lift = 0.015 * CGFloat(size)
let origin = CGPoint(x: CGFloat(size) / 2 - ink.midX, y: CGFloat(size) / 2 - ink.midY + lift)
ctx.textPosition = origin   // CTLineDraw advances it, so measurements below use `origin`
CTLineDraw(line, ctx)

// Measure the thin strokes: the left diagonal (perpendicular width, from horizontal runs on
// two rows above the crossbar) and the crossbar (vertical run through the glyph centre).
let px = ctx.data!.assumingMemoryBound(to: UInt8.self), bpr = ctx.bytesPerRow
func white(_ x: Int, _ yUp: Int) -> Bool { px[(size - 1 - yUp) * bpr + 4 * x] > 128 }
let top = origin.y + ink.maxY, bottom = origin.y + ink.minY, gh = top - bottom
func runs(_ yUp: Int) -> [(start: Int, width: Int)] {
    var r: [(Int, Int)] = [], x = 0
    while x < size {
        if white(x, yUp) { let s = x; while x < size, white(x, yUp) { x += 1 }; r.append((s, x - s)) } else { x += 1 }
    }
    return r
}
let yA = Int(top - 0.40 * gh), yB = Int(top - 0.50 * gh)
if let a = runs(yA).first, let b = runs(yB).first {
    let dx = Double((b.start + b.width / 2) - (a.start + a.width / 2)), dy = Double(yA - yB)
    let perp = Double(a.width + b.width) / 2 * dy / (dx * dx + dy * dy).squareRoot()
    // Crossbar: a column halfway between the two legs, just below the bar, scanned upward.
    var bar = 0, y = Int(top - 0.80 * gh)
    let legs = runs(y)
    let cx = legs.count >= 2 ? (legs[0].start + legs[0].width + legs[1].start) / 2 : Int(origin.x + ink.midX)
    while y < Int(top - 0.3 * gh) {
        if white(cx, y) { var h = 0; while white(cx, y) { h += 1; y += 1 }; bar = max(bar, h) } else { y += 1 }
    }
    print(String(format: "strokes: left diagonal %.0f px (perpendicular), crossbar %d px", perp, bar))
}

guard let img = ctx.makeImage(),
      let data = NSBitmapImageRep(cgImage: img).representation(using: .png, properties: [:]) else { fatalError("no image") }
try! data.write(to: URL(fileURLWithPath: out))
print("Wrote \(out): \(font.fontName) \(Int(font.pointSize)) pt")
