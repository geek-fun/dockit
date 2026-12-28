import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

// The iOS asset catalog needs RGB renditions. Preserve transparency on other platforms.
let source = URL(fileURLWithPath: CommandLine.arguments[1])
let catalog = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
guard let input = CGImageSourceCreateWithURL(source as CFURL, nil),
      let image = (0..<CGImageSourceGetCount(input))
        .compactMap({ CGImageSourceCreateImageAtIndex(input, $0, nil) })
        .max(by: { $0.width * $0.height < $1.width * $1.height }),
      let space = CGColorSpace(name: CGColorSpace.sRGB) else {
  fatalError("Cannot read the DocKit icon")
}
let icons = try FileManager.default.contentsOfDirectory(at: catalog, includingPropertiesForKeys: nil)
  .filter { $0.pathExtension == "png" }
guard !icons.isEmpty else { fatalError("Missing iOS icon set") }
for icon in icons {
  guard let rendition = CGImageSourceCreateWithURL(icon as CFURL, nil),
        let size = CGImageSourceCreateImageAtIndex(rendition, 0, nil),
        size.width == size.height,
        let ctx = CGContext(data: nil, width: size.width, height: size.height, bitsPerComponent: 8,
                            bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue),
        let output = CGImageDestinationCreateWithURL(icon as CFURL, UTType.png.identifier as CFString, 1, nil) else {
    fatalError("Invalid iOS icon rendition")
  }
  let square = CGRect(x: 0, y: 0, width: size.width, height: size.height)
  ctx.setFillColor(CGColor(gray: 1, alpha: 1))
  ctx.fill(square)
  ctx.interpolationQuality = .high
  ctx.draw(image, in: square)
  guard let opaque = ctx.makeImage() else { fatalError("Cannot render icon") }
  CGImageDestinationAddImage(output, opaque, nil)
  guard CGImageDestinationFinalize(output) else { fatalError("Cannot save icon") }
}
