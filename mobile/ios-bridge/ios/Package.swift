// swift-tools-version:5.3
// The Swift half of the plugin, built by the Rust crate's build script (tauri-plugin) against Tauri's Swift API.
import PackageDescription

let package = Package(
  name: "tauri-plugin-dotany",
  platforms: [
    .iOS(.v14)
  ],
  products: [
    .library(name: "tauri-plugin-dotany", type: .static, targets: ["tauri-plugin-dotany"])
  ],
  dependencies: [
    .package(name: "Tauri", path: "../.tauri/tauri-api")
  ],
  targets: [
    .target(name: "tauri-plugin-dotany", dependencies: [.byName(name: "Tauri")], path: "Sources")
  ]
)
