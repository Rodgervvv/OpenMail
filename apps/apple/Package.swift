// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "OpenMailApple",
    platforms: [
        .macOS(.v15)
    ],
    products: [
        .library(name: "OpenMailApple", targets: ["OpenMailApple"]),
        .library(name: "OpenMailAppleSync", targets: ["OpenMailAppleSync"])
    ],
    targets: [
        .target(
            name: "OpenMailApple",
            path: "Sources/OpenMailApple",
            linkerSettings: [
                .linkedFramework("Security")
                // CommonCrypto is a module on macOS, not a linkable framework;
                // importing it is enough.
            ]
        ),
        .target(
            name: "OpenMailAppleSync",
            dependencies: ["OpenMailApple"],
            path: "Sources/OpenMailAppleSync"
        ),
        .testTarget(
            name: "OpenMailAppleTests",
            dependencies: ["OpenMailApple"],
            path: "Tests/OpenMailAppleTests"
        )
    ]
)
