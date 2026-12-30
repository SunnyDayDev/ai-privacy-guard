import Foundation
import NIOCore
import NIOPosix
import NIOSSH
import CryptoKit

private final class Identity: NIOSSHClientServerAuthenticationDelegate, NIOSSHClientUserAuthenticationDelegate {
    let host: NIOSSHPublicKey
    let user: String
    var signing: NIOSSHPrivateKey?

    init(_ host: NIOSSHPublicKey, _ user: String, _ key: NIOSSHPrivateKey) {
        self.host = host
        self.user = user
        self.signing = key
    }

    func validateHostKey(hostKey: NIOSSHPublicKey, validationCompletePromise: EventLoopPromise<Void>) {
        if host == hostKey { validationCompletePromise.succeed(()) }
        else { validationCompletePromise.fail(Failure.invalid) }
    }

    func nextAuthenticationType(availableMethods: NIOSSHAvailableUserAuthenticationMethods,
                                nextChallengePromise: EventLoopPromise<NIOSSHUserAuthenticationOffer?>) {
        guard availableMethods.contains(.publicKey), let key = signing else {
            nextChallengePromise.succeed(nil)
            return
        }
        signing = nil
        nextChallengePromise.succeed(.init(username:user, serviceName:"",
            offer:.privateKey(.init(privateKey:key))))
    }
}

// One session, one bounded request on stdin. The command is fixed.
private final class Exchange: ChannelDuplexHandler {
    typealias InboundIn = SSHChannelData
    typealias OutboundIn = SSHChannelData
    typealias OutboundOut = SSHChannelData
    let input: Data
    var data = Data()
    var status: Int?
    var result: EventLoopPromise<Data>?

    init(_ input: Data, _ result: EventLoopPromise<Data>) {
        self.input = input
        self.result = result
    }

    func channelActive(context: ChannelHandlerContext) {
        let request = SSHChannelRequestEvent.ExecRequest(command:"privacy-guard vault reader", wantReply:false)
        let channel = context.channel
        context.triggerUserOutboundEvent(request).whenFailure { _ in channel.close(promise:nil) }
        let bytes = SSHChannelData(type:.channel, data:.byteBuffer(ByteBuffer(bytes:input)))
        context.writeAndFlush(wrapOutboundOut(bytes)).whenComplete { result in
            switch result {
            case .success: channel.close(mode:.output,promise:nil)
            case .failure: channel.close(promise:nil)
            }
        }
    }

    func userInboundEventTriggered(context: ChannelHandlerContext, event: Any) {
        if let exit = event as? SSHChannelRequestEvent.ExitStatus { status = exit.exitStatus }
        else { context.fireUserInboundEventTriggered(event) }
    }

    func channelRead(context: ChannelHandlerContext, data packet: NIOAny) {
        let frame = unwrapInboundIn(packet)
        guard case .channel = frame.type, case let .byteBuffer(bytes) = frame.data,
              bytes.readableBytes <= 4194304 - data.count else {
            errorCaught(context:context,error:Failure.invalid)
            return
        }
        data.append(contentsOf:bytes.readableBytesView)
    }

    func errorCaught(context: ChannelHandlerContext, error: Error) {
        result?.fail(Failure.unavailable)
        result = nil
        context.close(promise:nil)
    }

    func handlerRemoved(context: ChannelHandlerContext) {
        if status == 0 { result?.succeed(data) }
        else { result?.fail(Failure.unavailable) }
        result = nil
    }
}

struct SSH: ChannelTransport {
    let server, user, hostKey: String
    let key: NIOSSHPrivateKey

    func exchange(_ request: Data) throws -> Data {
        guard !server.isEmpty, !user.isEmpty, request.count <= 4194304 else { throw Failure.invalid }
        let trusted = try NIOSSHPublicKey(openSSHPublicKey:hostKey)
        let group = MultiThreadedEventLoopGroup(numberOfThreads:1)
        defer { try? group.syncShutdownGracefully() }
        let bootstrap = ClientBootstrap(group:group).connectTimeout(.seconds(5)).channelInitializer { channel in
            channel.eventLoop.makeCompletedFuture {
                let identity = Identity(trusted, user, key)
                let config = SSHClientConfiguration(userAuthDelegate:identity, serverAuthDelegate:identity)
                let handler = NIOSSHHandler(role:.client(config), allocator:channel.allocator,
                                            inboundChildChannelInitializer:nil)
                try channel.pipeline.syncOperations.addHandler(handler)
            }
        }
        let channel = try bootstrap.connect(host:server,port:22).wait()
        let timer = channel.eventLoop.scheduleTask(in:.seconds(20)) { channel.close(promise:nil) }
        defer {
            timer.cancel()
            try? channel.close().wait()
        }
        let output = channel.eventLoop.makePromise(of:Data.self)
        let created = channel.eventLoop.makePromise(of:Channel.self)
        channel.eventLoop.execute {
            do {
                let handler = try channel.pipeline.syncOperations.handler(type:NIOSSHHandler.self)
                handler.createChannel(created) { child, _ in
                    child.eventLoop.makeCompletedFuture {
                        try child.pipeline.syncOperations.addHandler(Exchange(request,output))
                    }
                }
            } catch { created.fail(Failure.unavailable) }
        }
        do { _ = try created.futureResult.wait() }
        catch { output.fail(Failure.unavailable); throw Failure.unavailable }
        return try output.futureResult.wait()
    }
}
