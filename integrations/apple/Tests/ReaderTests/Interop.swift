import XCTest
import CryptoKit
@testable import Reader

final class Interop: XCTestCase {
    func testInvalidEnvelope() throws {
        let device = P256.KeyAgreement.PrivateKey()
        XCTAssertThrowsError(try VaultReader.open(Data(), device, Data()))
    }
}

final class ReaderStateTests: XCTestCase {
    func testMatchOnlyAndGroupSelection() throws {
        let a = UUID().uuidString.lowercased()
        let b = UUID().uuidString.lowercased()
        let value = try Selection("match:" + a)
        XCTAssertTrue(value.matchOnly)
        XCTAssertEqual(try Selection(a + ", " + b).ids, [a,b])
        XCTAssertThrowsError(try Selection("match:" + a + "," + b))
        XCTAssertThrowsError(try Selection(a + " " + a))
        XCTAssertThrowsError(try Selection(""))
    }
    func testExpiredOrCancelledRepliesStayHidden() {
        var gate = Visibility()
        let previous = gate.ticket
        gate.cancel()
        XCTAssertFalse(gate.permits(previous, active:true))
        XCTAssertFalse(gate.permits(gate.ticket, active:false))
        XCTAssertTrue(gate.permits(gate.ticket, active:true))
    }
}
