// Saves one picture from the Chromatic's camera as a PNG: swift screenshot.swift <file.png>
// It looks for ModRetro's USB vendor number, so it can never use the Mac's own camera.
// Exit codes: 2 the picture could not be saved, 3 no Chromatic camera, 4 the user said no to cameras,
// 5 no picture arrived, 6 macOS refused without asking the user.
import AVFoundation
import CoreImage

let vendor = "VendorID_14158"
let file = URL(fileURLWithPath: CommandLine.arguments[1])

final class Camera: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    var skip = 10                       // the first few can be blank while it starts
    func captureOutput(_ output: AVCaptureOutput, didOutput sample: CMSampleBuffer, from connection: AVCaptureConnection) {
        skip -= 1
        guard skip == 0, let pixels = CMSampleBufferGetImageBuffer(sample) else { return }
        let picture = CIImage(cvPixelBuffer: pixels)
        do {
            try CIContext().writePNGRepresentation(of: picture, to: file, format: .RGBA8, colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!)
            print("\(Int(picture.extent.width))x\(Int(picture.extent.height))")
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
