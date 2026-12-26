// swift-tools-version:5.7
import PackageDescription

let name = "tauri-plugin-mobile-account"
let package = Package(
  name: name,
  platforms: [.iOS(.v14)],
  products: [.library(name: name, type: .static, targets: [name])],
  dependencies: [.package(name: "Tauri", path: "../.tauri/tauri-api")],
  targets: [.target(name: name, dependencies: [.byName(name: "Tauri")], path: "Sources")]
)
