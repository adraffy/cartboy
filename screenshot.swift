// Saves one picture from the Chromatic's camera as a PNG: swift screenshot.swift <file.png> <times>
// The PNG is that many times the size of the Game Boy's screen, 160x144.
// It looks for ModRetro's USB vendor number, so it can never use the Mac's own camera.
// Exit codes: 2 the picture could not be saved, 3 no Chromatic camera, 4 the user said no to cameras,
// 5 no picture arrived, 6 macOS refused without asking the user.
import AVFoundation
import CoreImage
import ImageIO

let vendor = "VendorID_14158"
let file = URL(fileURLWithPath: CommandLine.arguments[1])
let times = Int(CommandLine.arguments[2])!

struct Problem: LocalizedError { let errorDescription: String? }

// The camera sends the screen doubled, and blends the color of every second column with the next pixel.
// So this keeps the first of each pair, which is exact, and repeats it.
func save(_ picture: CIImage, to file: URL, times: Int) throws {
    let width = Int(picture.extent.width), height = Int(picture.extent.height), step = width / 160
    guard step > 0, width == 160 * step, height == 144 * step else { throw Problem(errorDescription: "the camera sent an unexpected size, \(width)x\(height)") }
    let sRGB = CGColorSpace(name: CGColorSpace.sRGB)!
    var pixels = [UInt32](repeating: 0, count: width * height)
    CIContext().render(picture, toBitmap: &pixels, rowBytes: width * 4, bounds: picture.extent, format: .RGBA8, colorSpace: sRGB)
    var big = [UInt32](repeating: 0, count: 160 * times * 144 * times)
    for y in 0..<144 * times { for x in 0..<160 * times { big[y * 160 * times + x] = pixels[y / times * step * width + x / times * step] } }
    let data = big.withUnsafeBytes { Data($0) } as CFData
    guard let image = CGImage(width: 160 * times, height: 144 * times, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: 160 * times * 4, space: sRGB,
                              bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue), provider: CGDataProvider(data: data)!,
                              decode: nil, shouldInterpolate: false, intent: .defaultIntent),
          let png = CGImageDestinationCreateWithURL(file as CFURL, "public.png" as CFString, 1, nil) else { throw Problem(errorDescription: "macOS could not make \(file.path)") }
    CGImageDestinationAddImage(png, image, nil)
    guard CGImageDestinationFinalize(png) else { throw Problem(errorDescription: "macOS could not write \(file.path)") }
}

final class Camera: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    var skip = 10                       // the first few can be blank while it starts
    func captureOutput(_ output: AVCaptureOutput, didOutput sample: CMSampleBuffer, from connection: AVCaptureConnection) {
        skip -= 1
        guard skip == 0, let pixels = CMSampleBufferGetImageBuffer(sample) else { return }
        do {
            try save(CIImage(cvPixelBuffer: pixels), to: file, times: times)
            exit(0)
        } catch {
            FileHandle.standardError.write(Data(error.localizedDescription.utf8))
            exit(2)
        }
    }
}

let cameras = AVCaptureDevice.DiscoverySession(deviceTypes: [.external], mediaType: .video, position: .unspecified).devices
guard let chromatic = cameras.first(where: { $0.modelID.contains(vendor) }) else { exit(3) }
guard await AVCaptureDevice.requestAccess(for: .video) else {
    exit(AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined ? 6 : 4)
}
guard let input = try? AVCaptureDeviceInput(device: chromatic) else { exit(5) }

let camera = Camera()
let output = AVCaptureVideoDataOutput()
output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
output.setSampleBufferDelegate(camera, queue: DispatchQueue(label: "camera"))
let session = AVCaptureSession()
session.addInput(input)
session.addOutput(output)
session.startRunning()
try await Task.sleep(for: .seconds(5))
exit(5)
