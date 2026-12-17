import AVFoundation
import Capacitor

/// EXPERIMENT: camera exposure compensation on iPhone.
///
/// The live picture comes from the web view (getUserMedia), and iOS's web engine
/// runs that camera capture in a process of its own. Web content can't change
/// the exposure, so this plugin changes the exposure bias of the same physical
/// camera from the app's own process. Whether the web view's picture follows it
/// is exactly what needs testing on a real iPhone (the Simulator has no camera).
/// If it doesn't, delete this file, BridgeViewController in CapacitorView.swift
/// and src/exposure-ios.ts.
@objc(ExposurePlugin)
public class ExposurePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ExposurePlugin"
    public let jsName = "Exposure"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "range", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setBias", returnType: CAPPluginReturnPromise),
    ]

    /// Every camera facing that way, including the "virtual" multi-lens ones,
    /// since we can't tell which of them the web view opened.
    private func cameras(facing: String?) -> [AVCaptureDevice] {
        let position: AVCaptureDevice.Position = facing == "user" ? .front : .back
        let types: [AVCaptureDevice.DeviceType] = [
            .builtInTripleCamera, .builtInDualWideCamera, .builtInDualCamera,
            .builtInWideAngleCamera, .builtInUltraWideCamera, .builtInTelephotoCamera,
            .builtInTrueDepthCamera,
        ]
        return AVCaptureDevice.DiscoverySession(deviceTypes: types, mediaType: .video, position: position).devices
    }

    /// { supported, min, max, value } in EV for the camera facing `facing` ("user" | "environment").
    @objc func range(_ call: CAPPluginCall) {
        guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized,
              let device = cameras(facing: call.getString("facing")).first else {
            call.resolve(["supported": false])
            return
        }
        call.resolve([
            "supported": true,
            "min": Double(device.minExposureTargetBias),
            "max": Double(device.maxExposureTargetBias),
            "value": Double(device.exposureTargetBias),
        ])
    }

    /// Sets the exposure bias (EV) on every camera facing that way. Resolves with
    /// what each camera reports afterwards, or the error it gave, for testing.
    @objc func setBias(_ call: CAPPluginCall) {
        let value = Float(call.getDouble("value") ?? 0)
        var applied: [String: Any] = [:]
        for device in cameras(facing: call.getString("facing")) {
            do {
                try device.lockForConfiguration()
                let bias = min(max(value, device.minExposureTargetBias), device.maxExposureTargetBias)
                device.setExposureTargetBias(bias, completionHandler: nil)
                device.unlockForConfiguration()
                applied[device.localizedName] = Double(device.exposureTargetBias)
            } catch {
                applied[device.localizedName] = error.localizedDescription
            }
        }
        call.resolve(["applied": applied])
    }
}
