// Draws Voxa's app icon (build/icon.icns via iconutil) and menu bar template icons.
// Usage: swift scripts/make-icons.swift   (run from the voxa folder)
import AppKit

let bars: [CGFloat] = [0.42, 1.0, 0.72, 0.34]

func png(_ size: Int, to path: String, draw: (CGContext, CGFloat) -> Void) {
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8,
        samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
        bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    draw(NSGraphicsContext.current!.cgContext, CGFloat(size))
    NSGraphicsContext.restoreGraphicsState()
    try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: path))
}

func drawBars(_ ctx: CGContext, center: CGPoint, height: CGFloat, color: CGColor) {
    let width = height * 0.13
    let gap = height * 0.12
    let total = CGFloat(bars.count) * width + CGFloat(bars.count - 1) * gap
    var x = center.x - total / 2
    ctx.setFillColor(color)
    for ratio in bars {
        let h = max(width, height * ratio)
        let rect = CGRect(x: x, y: center.y - height / 2, width: width, height: h)
        ctx.addPath(CGPath(roundedRect: rect, cornerWidth: width / 2, cornerHeight: width / 2, transform: nil))
        ctx.fillPath()
        x += width + gap
    }
}

func appIcon(_ ctx: CGContext, _ s: CGFloat) {
    // macOS icon grid: 824/1024 body with ~185/1024 corner radius.
    let inset = s * 100 / 1024
    let body = CGRect(x: inset, y: inset, width: s - inset * 2, height: s - inset * 2)
    let radius = s * 185 / 1024
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -s * 0.01), blur: s * 0.03, color: NSColor(white: 0, alpha: 0.25).cgColor)
    ctx.addPath(CGPath(roundedRect: body, cornerWidth: radius, cornerHeight: radius, transform: nil))
    ctx.setFillColor(NSColor(srgbRed: 0.114, green: 0.114, blue: 0.122, alpha: 1).cgColor)
    ctx.fillPath()
    ctx.restoreGState()
    drawBars(ctx, center: CGPoint(x: s / 2, y: s / 2), height: s * 0.36, color: NSColor(white: 0.97, alpha: 1).cgColor)
}

func trayIcon(_ ctx: CGContext, _ s: CGFloat) {
    drawBars(ctx, center: CGPoint(x: s / 2, y: s / 2), height: s * 0.62, color: NSColor.black.cgColor)
}

let fm = FileManager.default
let iconset = "build/icon.iconset"
try? fm.removeItem(atPath: iconset)
try! fm.createDirectory(atPath: iconset, withIntermediateDirectories: true)
for base in [16, 32, 128, 256, 512] {
    png(base, to: "\(iconset)/icon_\(base)x\(base).png", draw: appIcon)
    png(base * 2, to: "\(iconset)/icon_\(base)x\(base)@2x.png", draw: appIcon)
}
png(1024, to: "build/icon.png", draw: appIcon)
png(18, to: "renderer/iconTemplate.png", draw: trayIcon)
png(36, to: "renderer/iconTemplate@2x.png", draw: trayIcon)
print("icons written")
