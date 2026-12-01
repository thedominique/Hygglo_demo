// Decodes QR codes in a PNG with macOS CoreImage (no network, no package). Prints one payload per line.
import CoreImage
import Foundation
let url = URL(fileURLWithPath: CommandLine.arguments[1])
guard let image = CIImage(contentsOf: url) else { FileHandle.standardError.write("unreadable image\n".data(using: .utf8)!); exit(2) }
let detector = CIDetector(ofType: CIDetectorTypeQRCode, context: nil, options: [CIDetectorAccuracy: CIDetectorAccuracyHigh])!
let found = detector.features(in: image).compactMap { ($0 as? CIQRCodeFeature)?.messageString }
if found.isEmpty { exit(1) }
found.forEach { print($0) }
