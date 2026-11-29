import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

func byteCount(_ count: Int) -> Data {
    var value = UInt32(count).bigEndian
    return withUnsafeBytes(of: &value) { Data($0) }
}

let chunks = [("icp4", 16), ("icp5", 32), ("icp6", 64), ("ic07", 128), ("ic08", 256),
          ("ic09", 512), ("ic10", 1024), ("ic11", 32), ("ic12", 64), ("ic13", 256), ("ic14", 512)]
var icon = Data()
for (type, pixels) in chunks {
    let unit = CGFloat(pixels) / 100
    let canvas = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0,
                           space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    canvas.setFillColor(red: 0.39, green: 0.29, blue: 0.90, alpha: 1)
    let body = CGRect(x: unit * 8, y: unit * 8, width: unit * 84, height: unit * 84)
    canvas.addPath(CGPath(roundedRect: body, cornerWidth: unit * 20, cornerHeight: unit * 20, transform: nil))
    canvas.fillPath()
    canvas.setStrokeColor(red: 1, green: 1, blue: 1, alpha: 1)
    canvas.setLineWidth(unit * 7.5)
    canvas.setLineCap(.round)
    canvas.setLineJoin(.round)
    canvas.move(to: CGPoint(x: unit * 29, y: unit * 48))
    canvas.addLine(to: CGPoint(x: unit * 44, y: unit * 34))
    canvas.addLine(to: CGPoint(x: unit * 72, y: unit * 65))
    canvas.strokePath()
    let data = NSMutableData()
    let writer = CGImageDestinationCreateWithData(data as CFMutableData, UTType.png.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(writer, canvas.makeImage()!, nil)
    guard CGImageDestinationFinalize(writer) else { fatalError("Could not encode the app icon.") }
    icon.append(Data(type.utf8))
    icon.append(byteCount(data.length + 8))
    icon.append(data as Data)
}
let file = URL(fileURLWithPath: CommandLine.arguments[1])
try (Data("icns".utf8) + byteCount(icon.count + 8) + icon).write(to: file)
