// swift-tools-version: 5.10
import PackageDescription

let package = Package(
    name: "PrivacyReader",
    platforms: [.macOS(.v14), .iOS(.v17)],
    products: [.library(name: "Reader", targets: ["Reader"])],
    dependencies: [
        .package(url: "https://github.com/apple/swift-nio-ssh.git", exact: "0.15.5"),
        .package(url: "https://github.com/apple/swift-nio.git", from: "2.90.0")
    ],
    targets: [
        .target(name: "Reader", dependencies: [
            .product(name: "NIOSSH", package: "swift-nio-ssh"),
            .product(name: "NIOCore", package: "swift-nio"),
            .product(name: "NIOPosix", package: "swift-nio")
        ]),
        .executableTarget(name:"PrivacyReaderApp", dependencies:["Reader"], path:"App"),
        .testTarget(name: "ReaderTests", dependencies: ["Reader"])
    ]
)
