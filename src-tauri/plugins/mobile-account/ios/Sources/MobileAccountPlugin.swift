import AuthenticationServices
import CryptoKit
import Security
import StoreKit
import Tauri
import UIKit

// Sandbox installations can lack a receipt until the first purchase.
// Never select the live account service from an empty receipt location.
private func receiptRoute(_ url: URL?) -> String? {
  guard let url, url.isFileURL else { return nil }
  if url.lastPathComponent == "sandboxReceipt" { return "Sandbox" }
  guard url.lastPathComponent == "receipt",
        let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
        attributes[.type] as? FileAttributeType == .typeRegular,
        let size = attributes[.size] as? NSNumber, size.intValue > 0 else { return nil }
  return "Production"
}

private struct SessionArgs: Decodable {
  let sandbox: Bool
  let value: String?
}

private final class MobileAccountPlugin: Plugin {
  private var appleRequest: Invoke?
  private var webAuth: ASWebAuthenticationSession?
  private var anchor: UIWindow?

  override init() {
    super.init()
    if #available(iOS 15.0, *) {
      Task { @MainActor in AppleBilling.shared.observe() }
    }
  }

  @objc func appleBilling(_ invoke: Invoke) {
    guard #available(iOS 15.0, *) else { invoke.reject("StoreKit unavailable"); return }
    Task { @MainActor in
      await AppleBilling.shared.handle(invoke, scene: self.window()?.windowScene)
    }
  }

  @objc func storeEnvironment(_ invoke: Invoke) {
    Task {
      if #available(iOS 16.0, *) {
        do {
          let result = try await AppTransaction.shared
          guard case .verified(let transaction) = result,
                transaction.bundleID == Bundle.main.bundleIdentifier else {
            invoke.reject("Unverified app transaction")
            return
          }
          switch transaction.environment {
          case .sandbox: invoke.resolve(["environment": "Sandbox"])
          case .production: invoke.resolve(["environment": "Production"])
          default: invoke.reject("Unsupported store environment")
          }
          return
        } catch {
          // The signed app transaction may be unavailable offline. Never refresh
          // the receipt or ask for Apple credentials during session restoration.
        }
      }
      // Also used on iOS 15. A receipt path is a routing hint, never proof of purchase.
      guard let route = receiptRoute(Bundle.main.appStoreReceiptURL) else {
        invoke.reject("Unknown store environment")
        return
      }
      invoke.resolve(["environment": route])
    }
  }

  private func item(sandbox: Bool) -> [String: Any]? {
    guard let bundle = Bundle.main.bundleIdentifier, !bundle.isEmpty else { return nil }
    return [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: bundle + ".account",
      kSecAttrAccount as String: sandbox ? "mobile-session-sandbox-v1" : "mobile-session-v1",
      kSecAttrSynchronizable as String: false
    ]
  }

  @objc func readSession(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SessionArgs.self)
    guard var query = item(sandbox: args.sandbox) else { invoke.reject("Keychain unavailable"); return }
    query[kSecReturnData as String] = true
    var data: CFTypeRef?
    let result = SecItemCopyMatching(query as CFDictionary, &data)
    if result == errSecItemNotFound {
      invoke.resolve(["value": ""])
    } else if result == errSecSuccess, let bytes = data as? Data, let text = String(data: bytes, encoding: .utf8) {
      invoke.resolve(["value": text])
    } else {
      invoke.reject("Keychain unavailable")
    }
  }

  @objc func writeSession(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SessionArgs.self)
    guard let value = args.value, let query = item(sandbox: args.sandbox) else { invoke.reject("Keychain unavailable"); return }
    let changes: [String: Any] = [
      kSecValueData as String: Data(value.utf8),
      kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    ]
    var result = SecItemUpdate(query as CFDictionary, changes as CFDictionary)
    if result == errSecItemNotFound {
      result = SecItemAdd(query.merging(changes) { _, new in new } as CFDictionary, nil)
    }
    guard result == errSecSuccess else { invoke.reject("Keychain unavailable"); return }
    invoke.resolve(["saved": true])
  }

  @objc func device(_ invoke: Invoke) {
    DispatchQueue.main.async {
      guard let vendorID = UIDevice.current.identifierForVendor else {
        invoke.reject("Unlock device first")
        return
      }
      var info = utsname()
      uname(&info)
      let model = withUnsafeBytes(of: &info.machine) { raw in
        String(decoding: raw.prefix { $0 != 0 }, as: UTF8.self)
      }
      let digest = SHA256.hash(data: Data(("geekfun.device.v1:" + vendorID.uuidString).utf8))
      invoke.resolve([
        "brand": "Apple", "model": model,
        "deviceKey": digest.map { String(format: "%02x", $0) }.joined()
      ])
    }
  }
}

@_cdecl("init_plugin_mobile_account")
public func initMobileAccount() -> Plugin {
  MobileAccountPlugin()
}

private struct ProviderArgs: Decodable {
  let clientId: String
}
private struct AppleArgs: Decodable {
  let nonce: String
  let state: String
}
private struct LegalArgs: Decodable {
  let document: String
}

extension MobileAccountPlugin: ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding, ASWebAuthenticationPresentationContextProviding {
  @objc func legal(_ invoke: Invoke) throws {
    let doc = try invoke.parseArgs(LegalArgs.self).document
    guard ["privacy", "terms"].contains(doc), let url = URL(string: "https://console.geekfun.club/legal/" + doc) else {
      invoke.reject("Invalid document"); return
    }
    DispatchQueue.main.async {
      UIApplication.shared.open(url, options: [:]) { opened in
        if opened { invoke.resolve(["opened": true]) } else { invoke.reject("Unable to open link") }
      }
    }
  }

  private func window() -> UIWindow? {
    UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
      .filter { $0.activationState == .foregroundActive }
      .flatMap { $0.windows }.first { $0.isKeyWindow }
  }

  func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
    anchor ?? ASPresentationAnchor()
  }
  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    anchor ?? ASPresentationAnchor()
  }

  @objc func capabilities(_ invoke: Invoke) {
    let entries = Bundle.main.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]] ?? []
    let schemes = entries.flatMap { $0["CFBundleURLSchemes"] as? [String] ?? [] }
    invoke.resolve(["bundle": Bundle.main.bundleIdentifier ?? "", "schemes": schemes,
      "apple": Bundle.main.object(forInfoDictionaryKey: "GEEKFUNAppleSignIn") as? Bool == true])
  }

  @objc func apple(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(AppleArgs.self)
    DispatchQueue.main.async {
      guard let window = self.window(), self.appleRequest == nil else { invoke.reject("Not ready"); return }
      self.anchor = window
      self.appleRequest = invoke
      let request = ASAuthorizationAppleIDProvider().createRequest()
      request.requestedScopes = [.email, .fullName]
      request.nonce = args.nonce
      request.state = args.state
      let controller = ASAuthorizationController(authorizationRequests: [request])
      controller.delegate = self
      controller.presentationContextProvider = self
      controller.performRequests()
    }
  }

  func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization auth: ASAuthorization) {
    defer { appleRequest = nil; anchor = nil }
    guard let credential = auth.credential as? ASAuthorizationAppleIDCredential,
          let data = credential.authorizationCode, let code = String(data: data, encoding: .utf8) else {
      appleRequest?.reject("Invalid authorization"); return
    }
    let name = credential.fullName.map { PersonNameComponentsFormatter().string(from: $0) } ?? ""
    appleRequest?.resolve(["code": code, "name": name, "state": credential.state ?? ""])
  }

  func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
    if (error as? ASAuthorizationError)?.code == .canceled {
      appleRequest?.resolve(["cancelled": true])
    } else {
      appleRequest?.reject("Apple sign-in unavailable")
    }
    appleRequest = nil
    anchor = nil
  }

  @objc func google(_ invoke: Invoke) throws {
    let client = try invoke.parseArgs(ProviderArgs.self).clientId
    guard client.hasSuffix(".apps.googleusercontent.com") else { invoke.reject("Invalid client"); return }
    let scheme = client.split(separator: ".").reversed().joined(separator: ".")
    let redirect = scheme + ":/oauthredirect"
    let verifier = UUID().uuidString + UUID().uuidString
    let challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64EncodedString()
      .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
    let state = UUID().uuidString
    var url = URLComponents(string: "https://accounts.google.com/o/oauth2/v2/auth")!
    url.queryItems = ["client_id":client, "redirect_uri":redirect, "response_type":"code",
      "scope":"openid email profile", "code_challenge":challenge, "code_challenge_method":"S256",
      "state":state,"prompt":"select_account"].map { URLQueryItem(name:$0.key, value:$0.value) }
    guard let authorize = url.url else { invoke.reject("Invalid request"); return }
    DispatchQueue.main.async {
      guard let window = self.window(), self.webAuth == nil else { invoke.reject("Not ready"); return }
      self.anchor = window
      let session = ASWebAuthenticationSession(url: authorize, callbackURLScheme: scheme) { callback, error in
        self.webAuth = nil
        self.anchor = nil
        if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
          invoke.resolve(["cancelled": true]); return
        }
        guard let callback = callback, callback.scheme?.lowercased() == scheme.lowercased(),
              (callback.host ?? "").isEmpty, callback.user == nil, callback.password == nil,
              callback.port == nil, callback.path == "/oauthredirect",
              let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems,
              items.first(where: { $0.name == "state" })?.value == state,
              let code = items.first(where: { $0.name == "code" })?.value, !code.isEmpty else {
          invoke.reject("Invalid authorization"); return
        }
        invoke.resolve(["code":code, "verifier":verifier, "redirect":redirect])
      }
      self.webAuth = session
      session.presentationContextProvider = self
      if !session.start() { self.webAuth = nil; self.anchor = nil; invoke.reject("Not ready") }
    }
  }
}
