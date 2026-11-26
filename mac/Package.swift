// swift-tools-version:6.0
import PackageDescription

let package = Package(
    name: "Archipelago",
    platforms: [.macOS(.v15)],
    targets: [
        .executableTarget(name: "Archipelago", path: "Sources/Archipelago")
    ]
)
