import CryptoKit
import Foundation

enum Failure: Error { case invalid, unavailable }
typealias Object = [String: Any]
protocol ChannelTransport {
    func exchange(_ request: Data) throws -> Data
}

struct Evidence: Decodable {
    let before, value, after: String
}

extension Dictionary where Key == String, Value == Any {
    func data(_ name: String) throws -> Data {
        guard let s = self[name] as? String, let data = Data(base64Encoded: s) else { throw Failure.invalid }
        return data
    }

    func uuid(_ name: String) throws -> String {
        guard let s = self[name] as? String, let id = UUID(uuidString: s) else { throw Failure.invalid }
        return id.uuidString.lowercased()
    }
}

struct VaultReader {
    private static let suite = HPKE.Ciphersuite(kem: .P256_HKDF_SHA256, kdf: .HKDF_SHA256, aead: .chaChaPoly)
    private static let info = Data("ai-privacy-guard/vault/v1".utf8)
    let channel: ChannelTransport
    let vault: String

    static func fingerprint(_ key: Data) -> String {
        SHA256.hash(data: key).map { String(format: "%02x", $0) }.joined()
    }

    static func open<K: HPKEDiffieHellmanPrivateKey>(_ blob: Data, _ key: K, _ aad: Data) throws -> Data {
        guard blob.count == 113 else { throw Failure.invalid }
        var recipient = try HPKE.Recipient(privateKey: key, ciphersuite: suite, info: info,
                                            encapsulatedKey: Data(blob.prefix(65)))
        return try recipient.open(Data(blob.dropFirst(65)), authenticating: aad)
    }

    func call(_ op: String, _ params: Object) throws -> Object {
        try Task.checkCancellation()
        let id = UUID().uuidString.lowercased()
        let req: Object = ["version": 1, "id": id, "op": op, "params": params]
        let reply = try channel.exchange(JSONSerialization.data(withJSONObject: req))
        try Task.checkCancellation()
        guard reply.count <= 4194304,
              let frame = try JSONSerialization.jsonObject(with: reply) as? Object,
              frame.count == 5, frame["version"] as? Int == 1, frame["id"] as? String == id,
              frame["outcome"] as? String == "ok", frame["revision"] is UInt64,
              let result = frame["result"] as? Object else { throw Failure.invalid }
        return result
    }

    enum Action {
        case enroll
        case reveal(String)
        case approve(String, String)

        var wire: (String, Object) {
            switch self {
            case .enroll: return ("enroll", ["action": "enroll"])
            case .reveal(let id): return ("reveal/"+id, ["action":"reveal", "id":id])
            case let .approve(id, fp):
                return ("approve/"+id+"/"+fp, ["action":"approve", "request":id, "confirm":fp])
            }
        }
    }

    enum Response {
        case pending(String)
        case approved
        case visible(Evidence)
    }

    func authorize<K: HPKEDiffieHellmanPrivateKey>(_ action: Action, key: K) throws -> Response
        where K.PublicKey == P256.KeyAgreement.PublicKey {
        let pk = key.publicKey.x963Representation
        let fp = Self.fingerprint(pk)
        let (label, intent) = action.wire
        let c = try call("begin", ["vault":vault, "public":pk.base64EncodedString(), "intent":intent])
        let challenge = try c.uuid("challenge")
        let generation = try c.uuid("generation")
        let binding = "proof/v1/"+vault+"/"+generation+"/"+challenge+"/"+fp+"/"+label
        let proof = try Self.open(c.data("sealed"), key, Data(binding.utf8))
        var finish: Object = ["vault":vault, "challenge":challenge, "proof":proof.base64EncodedString()]
        let slot = "slot/v1/"+vault+"/"+generation+"/"
        func master(_ reply: Object) throws -> P256.KeyAgreement.PrivateKey {
            let bytes = try Self.open(reply.data("slot"), key, Data((slot+fp).utf8))
            return try P256.KeyAgreement.PrivateKey(rawRepresentation: bytes)
        }
        if case .approve(_, let expected) = action {
            guard let a = c["approval"] as? Object else { throw Failure.invalid }
            let target = try a.data("target")
            guard Self.fingerprint(target) == expected else { throw Failure.invalid }
            let m = try master(a)
            guard m.publicKey.x963Representation == (try a.data("master")) else { throw Failure.invalid }
            var sender = try HPKE.Sender(recipientKey:P256.KeyAgreement.PublicKey(x963Representation:target),
                                         ciphersuite:Self.suite, info:Self.info)
            let ciphertext = try sender.seal(m.rawRepresentation, authenticating:Data((slot+expected).utf8))
            finish["wrapped"] = (sender.encapsulatedKey + ciphertext).base64EncodedString()
        }
        let reply = try call("finish", finish)
        switch action {
        case .enroll:
            guard try reply.uuid("request") == challenge, reply["fingerprint"] as? String == fp else { throw Failure.invalid }
            return .pending(challenge)
        case .approve(_, let expected):
            guard try reply.uuid("id") == vault, let readers = reply["recipients"] as? [Object],
                  readers.contains(where: { $0["fingerprint"] as? String == expected }) else { throw Failure.invalid }
            return .approved
        case .reveal(let selected):
            let aad = try reply.data("aad")
            guard let scope = try JSONSerialization.jsonObject(with:aad) as? [Any],
                  scope.count == 4, scope[0] as? Int == 1, scope[1] as? String == vault,
                  scope[2] as? String == generation, let row = scope[3] as? Object,
                  try row.uuid("id") == selected, row["evidence"] as? Bool == true else { throw Failure.invalid }
            let blob = try reply.data("blob")
            let dek = try Self.open(Data(blob.prefix(113)), master(reply), aad)
            let body = try ChaChaPoly.SealedBox(combined:Data(blob.dropFirst(113)))
            let plain = try ChaChaPoly.open(body, using:SymmetricKey(data:dek), authenticating:aad)
            let result = try JSONDecoder().decode(Evidence.self, from:plain)
            guard result.value.utf8.count <= 524288, result.before.utf8.count <= 256,
                  result.after.utf8.count <= 256 else { throw Failure.invalid }
            return .visible(result)
        }
    }
}

// A mention requests only a value. A panel can select a bounded group.
struct Selection {
    let ids: [String]
    let matchOnly: Bool
    init(_ input: String) throws {
        guard input.utf8.count <= 1024 else { throw Failure.invalid }
        let text = input.trimmingCharacters(in:.whitespacesAndNewlines)
        matchOnly = text.hasPrefix("match:")
        let parts = text.dropFirst(matchOnly ? 6 : 0).split { $0 == "," || $0.isWhitespace }
        guard !parts.isEmpty, parts.count <= (matchOnly ? 1 : 16) else { throw Failure.invalid }
        ids = try parts.map {
            guard let id = UUID(uuidString:String($0)) else { throw Failure.invalid }
            return id.uuidString.lowercased()
        }
        guard Set(ids).count == ids.count else { throw Failure.invalid }
    }
}

struct Visibility {
    private(set) var ticket = UUID()
    mutating func cancel() { ticket = UUID() }
    func permits(_ reply: UUID, active: Bool) -> Bool { active && reply == ticket }
}
