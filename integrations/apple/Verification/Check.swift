import Foundation
import CryptoKit

// Run the actual CLI with a synthetic software key in an isolated home.
struct Harness: ChannelTransport {
    let binary, home: URL
    func run(_ args: [String], _ input: Data = Data(), _ status: Int32 = 0) throws -> Data {
        let task = Process()
        task.executableURL = binary
        task.currentDirectoryURL = home
        task.environment = ["HOME":home.path, "PATH":"/usr/bin:/bin"]
        task.arguments = args
        let inbound = Pipe()
        let outbound = Pipe()
        task.standardInput = inbound
        task.standardOutput = outbound
        task.standardError = FileHandle.nullDevice
        try task.run()
        try inbound.fileHandleForWriting.write(contentsOf: input)
        try inbound.fileHandleForWriting.close()
        let result = outbound.fileHandleForReading.readDataToEndOfFile()
        task.waitUntilExit()
        guard task.terminationStatus == status else { throw Failure.unavailable }
        return result
    }
    func exchange(_ request: Data) throws -> Data { try run(["vault","reader"],request) }
}

@main
struct Check {
    static func main() throws {
        try verifySelection()
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at:home,withIntermediateDirectories:false)
        defer { try? fm.removeItem(at:home) }
        let transport = Harness(binary:URL(fileURLWithPath:CommandLine.arguments[1]).standardizedFileURL,home:home)
        let a = P256.KeyAgreement.PrivateKey()
        let b = P256.KeyAgreement.PrivateKey()
        let data = Data(a.publicKey.pemRepresentation.utf8)
        try data.write(to:home.appendingPathComponent("reader.pub"))
        let state = try transport.run(["vault","init","--public-key","reader.pub","--confirm",
                                       VaultReader.fingerprint(a.publicKey.x963Representation)])
        let vault = try (JSONSerialization.jsonObject(with:state) as! Object).uuid("id")
        let marker = UUID().uuidString.replacingOccurrences(of:"-",with:"")
        _ = try transport.run(["scan","--record"],Data(("token="+marker).utf8),1)
        let page = try JSONSerialization.jsonObject(with:transport.run(["vault","list"])) as! Object
        let id = try (page["records"] as! [Object])[0].uuid("id")
        let reader = VaultReader(channel:transport,vault:vault)
        guard case let .pending(request) = try reader.authorize(.enroll,key:b) else { throw Failure.invalid }
        let fp = VaultReader.fingerprint(b.publicKey.x963Representation)
        guard case .approved = try reader.authorize(.approve(request,fp),key:a),
              case let .visible(e) = try reader.authorize(.reveal(id),key:b), e.value == marker
        else { throw Failure.invalid }
        print("Verified Rust and CryptoKit enrollment, approval and reveal")
    }
}

private func verifySelection() throws {
    let a = UUID().uuidString.lowercased()
    let b = UUID().uuidString.lowercased()
    guard try Selection("match:" + a).matchOnly,
          try Selection(a + "," + b).ids == [a,b],
          (try? Selection("match:" + a + " " + b)) == nil else { throw Failure.invalid }
    var gate = Visibility()
    let ticket = gate.ticket
    gate.cancel()
    guard !gate.permits(ticket,active:true), !gate.permits(gate.ticket,active:false) else { throw Failure.invalid }
}
