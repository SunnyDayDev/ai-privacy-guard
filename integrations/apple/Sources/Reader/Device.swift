import Foundation
import Security
import CryptoKit
import LocalAuthentication
import NIOSSH

struct Device {
    typealias Recipient = SecureEnclave.P256.KeyAgreement.PrivateKey
    typealias Signing = SecureEnclave.P256.Signing.PrivateKey
    let recipient, signing: Data

    // Persist only opaque Secure Enclave references. Refuse silent regeneration.
    static func load(create: Bool = false) throws -> Device {
        guard SecureEnclave.isAvailable else { throw Failure.unavailable }
        let defaults = UserDefaults.standard
        if let pair = defaults.array(forKey:"device-v1") as? [Data], pair.count == 2 {
            return Device(recipient:pair[0], signing:pair[1])
        }
        guard create, defaults.object(forKey:"device-v1") == nil,
              let policy = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                  [.privateKeyUsage,.biometryCurrentSet], nil)
        else { throw Failure.unavailable }
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics,error:nil)
        else { throw Failure.unavailable }
        let key = try Recipient(accessControl:policy,authenticationContext:context)
        let ssh = try Signing()
        let result = Device(recipient:key.dataRepresentation,signing:ssh.dataRepresentation)
        defaults.set([result.recipient,result.signing], forKey:"device-v1")
        return result
    }

    var publicKey: P256.KeyAgreement.PublicKey {
        get throws { try Recipient(dataRepresentation:recipient).publicKey }
    }
    var ssh: NIOSSHPrivateKey {
        get throws { try NIOSSHPrivateKey(secureEnclaveP256Key:Signing(dataRepresentation:signing)) }
    }

    func authorize(_ reader: VaultReader, _ action: VaultReader.Action, _ selection: Selection?) async throws -> [VaultReader.Response] {
        let context = LAContext()
        context.localizedFallbackTitle = ""
        context.touchIDAuthenticationAllowableReuseDuration = 0
        defer { context.invalidate() }
        guard try await context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics,
            localizedReason:"Authorize this Privacy Guard reader request.") else { throw Failure.unavailable }
        try Task.checkCancellation()
        let key = try Recipient(dataRepresentation:recipient,authenticationContext:context)
        guard let selection else { return [try reader.authorize(action,key:key)] }
        return try selection.ids.map { id in
            try Task.checkCancellation()
            guard case .visible(let result) = try reader.authorize(.reveal(id),key:key) else { throw Failure.invalid }
            return .visible(selection.matchOnly ? Evidence(before:"",value:result.value,after:"") : result)
        }
    }
}

#if os(macOS)
struct LocalCLI: ChannelTransport {
    func exchange(_ request: Data) throws -> Data {
        let process = Process()
        process.executableURL = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".local/bin/privacy-guard")
        process.arguments = ["vault","reader"]
        let input = Pipe(), output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        try process.run()
        let timer = DispatchWorkItem { if process.isRunning { process.terminate() } }
        DispatchQueue.global().asyncAfter(deadline:.now()+20,execute:timer)
        defer { timer.cancel() }
        try input.fileHandleForWriting.write(contentsOf:request)
        try input.fileHandleForWriting.close()
        var bytes = Data()
        while let piece = try output.fileHandleForReading.read(upToCount:65536), !piece.isEmpty {
            guard piece.count <= 4194304 - bytes.count else { process.terminate(); throw Failure.invalid }
            bytes.append(piece)
        }
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw Failure.unavailable }
        return bytes
    }
}
#endif
