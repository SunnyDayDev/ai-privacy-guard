// Test adapter only. Use the existing Apple client with one ephemeral software key.
import CryptoKit
import Foundation

private struct Scenario: Decodable {
    let vault, request, confirm, finding, expected: String
}

private struct Pipe: ChannelTransport {
    func receive() throws -> Data {
        guard let line = readLine(), line.utf8.count <= 4_194_304 else { throw Failure.unavailable }
        return Data(line.utf8)
    }

    func exchange(_ request: Data) throws -> Data {
        try FileHandle.standardOutput.write(contentsOf: request + Data([10]))
        return try receive()
    }
}

@main
struct Probe {
    static func main() {
        do {
            let channel = Pipe()
            let test = try JSONDecoder().decode(Scenario.self, from: channel.receive())
            let reader = VaultReader(channel: channel, vault: test.vault)
            let key = P256.KeyAgreement.PrivateKey()
            guard case .pending = try reader.authorize(.enroll, key: key),
                  case .approved = try reader.authorize(.approve(test.request, test.confirm), key: key),
                  case let .visible(e) = try reader.authorize(.reveal(test.finding), key: key),
                  e.value == test.expected else { throw Failure.invalid }
        } catch {
            exit(2)
        }
    }
}
