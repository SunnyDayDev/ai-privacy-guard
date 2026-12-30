import Foundation
import SwiftUI
import NIOSSH
import CryptoKit

private typealias ReaderState<T> = State<T>

public struct ReaderView: View {
    @Environment(\.scenePhase) private var phase
    @AppStorage("vault") private var vault = ""
    @AppStorage("server") private var server = ""
    @AppStorage("user") private var user = ""
    @AppStorage("hostKey") private var hostKey = ""
    @ReaderState private var keys = ""
    @ReaderState private var finding = ""
    @ReaderState private var pending = ""
    @ReaderState private var expected = ""
    @ReaderState private var message = ""
    @ReaderState private var evidence: [Evidence]?
    @ReaderState private var gate = Visibility()
    @ReaderState private var work: Task<Void, Never>?
    @ReaderState private var confirming = false
    public init() {}

    public var body: some View {
        Form {
            Section("Device") {
                if keys.isEmpty {
                    Button("Create protected device keys") { load(true) }
                } else {
                    DisclosureGroup("Public keys and fingerprint") {
                        Text(keys).font(.system(.caption,design:.monospaced)).textSelection(.enabled)
                    }
                }
            }
            Group {
                Section("Vault") {
                    TextField("Vault UUID", text:$vault)
                    #if os(macOS)
                    Text("Leave the host empty to use the installed local CLI.")
                    #endif
                    TextField("SSH host", text:$server)
                    TextField("SSH user", text:$user)
                    TextField("Verified OpenSSH host public key", text:$hostKey)
                    Button("Request registration") { start(.enroll) }
                }
                Section("Read a Finding") {
                    TextField("Finding IDs or match:UUID", text:$finding)
                    Text("Separate up to 16 selected IDs with commas.")
                    Button("Reveal for ten seconds") {
                        guard let selection = try? Selection(finding) else { message = "Check the Finding ID."; return }
                        start(.reveal(selection.ids[0]), selection:selection)
                    }
                }
                Section("Approve another device") {
                    TextField("Request UUID", text:$pending)
                    TextField("Verified fingerprint", text:$expected)
                    Button("Review registration") { confirming = true }
                        .confirmationDialog("Grant access to all retained and future evidence?", isPresented:$confirming) {
                            Button("Approve this fingerprint") {
                                guard let id = UUID(uuidString:pending), expected.count == 64 else {
                                    message = "Check the request and fingerprint."; return
                                }
                                start(.approve(id.uuidString.lowercased(),expected))
                            }
                            Button("Cancel", role:.cancel) {}
                        } message: { Text(expected) }
                }
            }.disabled(keys.isEmpty || work != nil)
            if let results = evidence, phase == .active {
                Section("Temporary evidence") {
                    ForEach(results.indices, id: \.self) { i in
                        let e = results[i]
                        (Text(e.before)+Text(e.value).bold().foregroundColor(.orange)+Text(e.after))
                        .privacySensitive().textSelection(.disabled)
                    }
                }
            }
            if !message.isEmpty { Text(message).textSelection(.enabled) }
            if work != nil { Button(evidence == nil ? "Cancel" : "Hide") { hide() } }
        }
        .formStyle(.grouped)
        .onAppear { load(false) }
        .onDisappear { hide() }
        .onChange(of:phase) { _, value in
            if value == .background || (value != .active && evidence != nil) { hide() }
        }
        #if os(macOS)
        .frame(minWidth:480,minHeight:620)
        .onReceive(NotificationCenter.default.publisher(for:NSApplication.didResignActiveNotification)) { _ in
            if evidence != nil { hide() }
        }
        #else
        .textInputAutocapitalization(.never).autocorrectionDisabled()
        #endif
    }

    private func load(_ create: Bool) {
        do {
            let device = try Device.load(create:create)
            let pub = try device.publicKey
            let ssh = try String(openSSHPublicKey:device.ssh.publicKey)
            keys = [VaultReader.fingerprint(pub.x963Representation),pub.pemRepresentation,ssh].joined(separator:"\n\n")
            message = ""
        } catch { message = "Device key unavailable. Check biometric enrollment and hardware support." }
    }

    private func hide() {
        gate.cancel()
        work?.cancel()
        work = nil
        evidence = nil
        message = ""
        confirming = false
    }

    private func start(_ action: VaultReader.Action, selection: Selection? = nil) {
        hide()
        guard let id = UUID(uuidString:vault) else { message = "Check the vault ID."; return }
        let ticket = gate.ticket
        message = "Waiting for authorization…"
        work = Task { @MainActor in
            do {
                let device = try Device.load()
                var channel: ChannelTransport = SSH(server:server,user:user,hostKey:hostKey,key:try device.ssh)
                #if os(macOS)
                if server.isEmpty { channel = LocalCLI() }
                #endif
                let reader = VaultReader(channel:channel,vault:id.uuidString.lowercased())
                let replies = try await device.authorize(reader,action,selection)
                guard let reply = replies.first else { throw Failure.invalid }
                guard ticket == gate.ticket, !Task.isCancelled else { return }
                message = ""
                switch reply {
                case .approved: message = "Reader approved."
                case .pending(let request): message = "Confirm on another reader within five minutes. Request " + request
                case .visible:
                    guard gate.permits(ticket,active:phase == .active) else { hide(); return }
                    evidence = replies.compactMap {
                        if case let .visible(e) = $0 { return e }
                        return nil
                    }
                    try await Task.sleep(for:.seconds(10))
                    if gate.ticket == ticket { hide() }
                    return
                }
                work = nil
            } catch {
                guard ticket == gate.ticket else { return }
                hide()
                message = "Request unavailable or cancelled. Verify the device, host and selection, then retry."
            }
        }
    }
}
