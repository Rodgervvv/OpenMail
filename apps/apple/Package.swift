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
                .linkedFramework("Security"),
                .linkedFramework("Network"),
                .linkedLibrary("sqlite3")
            ]
        ),
        .target(
            name: "OpenMailAppleSync",
            dependencies: ["OpenMailApple"],
            path: "Sources/OpenMailAppleSync"
        ),
        .target(
            name: "OpenMailAppleUI",
            dependencies: ["OpenMailApple"],
            path: "Sources/OpenMailAppleUI"
        ),
        .executableTarget(
            name: "OpenMailApp",
            dependencies: ["OpenMailApple", "OpenMailAppleUI"],
            path: "Sources/OpenMailApp"
        ),
        .testTarget(
            name: "OpenMailAppleTests",
            dependencies: ["OpenMailApple"],
            path: "Tests/OpenMailAppleTests"
        )
    ]
)
