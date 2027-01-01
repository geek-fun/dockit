import StoreKit
import Tauri
import UIKit

// All replies go to Rust. Only a signal, never a receipt, leaves on the update channel.
@available(iOS 15.0, *)
@MainActor
final class AppleBilling {
  static let shared = AppleBilling()

  private struct Request: Decodable {
    let kind: String
    let handler: Channel?
    let skus: [String]?
    let sku: String?
    let price: String?
    let region: String?
    let accountToken: UUID?
    let reference: UUID?
  }

  private struct Offer: Encodable {
    let sku: String
    let name: String
    let price: String
  }

  private struct Receipt: Encodable {
    let reference = UUID()
    let sku: String
    let proof: String
    let environment: String
    var currentOnly: Bool

    init(_ transaction: StoreKit.Transaction, proof: String, currentOnly: Bool = false) {
      sku = transaction.productID
      self.proof = proof
      self.currentOnly = currentOnly
      if #available(iOS 16.0, *) {
        environment = transaction.environment.rawValue
      } else {
        environment = transaction.environmentStringRepresentation
      }
    }
  }

  private struct Reply: Encodable {
    let status: String
    var region: String?
    var products: [Offer]?
    var receipts: [Receipt]?
  }

  private struct Entry {
    let transaction: StoreKit.Transaction
    let receipt: Receipt
  }

  private var observer: Task<Void, Never>?
  private var channel: Channel?
  private var outstanding = [UInt64: Entry]()
  private let group = "22739628"

  func observe() {
    guard observer == nil else { return }
    observer = Task {
      for await result in StoreKit.Transaction.updates {
        if remember(result) != nil {
          channel?.send(.dictionary([:]))
        }
      }
    }
  }

  private func verified(_ result: VerificationResult<StoreKit.Transaction>) -> StoreKit.Transaction? {
    guard case .verified(let transaction) = result,
          transaction.productType == .autoRenewable,
          transaction.subscriptionGroupID == group else { return nil }
    return transaction
  }

  private func remember(_ result: VerificationResult<StoreKit.Transaction>) -> Receipt? {
    guard let transaction = verified(result) else { return nil }
    let proof = result.jwsRepresentation
    if let existing = outstanding[transaction.id], existing.receipt.proof == proof {
      return existing.receipt
    }
    let receipt = Receipt(transaction, proof: proof)
    outstanding[transaction.id] = Entry(transaction: transaction, receipt: receipt)
    return receipt
  }

  private func collect(includeCurrent: Bool) async -> Reply {
    var unverified = false
    for await result in StoreKit.Transaction.unfinished {
      if case .unverified = result { unverified = true }
      _ = remember(result)
    }
    // A failed explicit restore must not enqueue already-finished purchases for silent retries.
    var current = [UInt64: Receipt]()
    if includeCurrent {
      for await result in StoreKit.Transaction.currentEntitlements {
        if case .unverified = result { unverified = true }
        guard let transaction = verified(result) else { continue }
        current[transaction.id] = Receipt(transaction, proof: result.jwsRepresentation,
                                          currentOnly: true)
      }
    }
    // Updates may arrive during iteration. Prefer their finishable references for overlapping IDs.
    for (id, entry) in outstanding { current[id] = entry.receipt }
    if current.isEmpty && unverified { return Reply(status: "billing_unverified") }
    return Reply(status: "ok", receipts: Array(current.values))
  }

  private func products(_ ids: [String]) async throws -> [Product] {
    try await Product.products(for: ids).filter { product in
      guard product.type == .autoRenewable, let info = product.subscription,
            info.subscriptionGroupID == group, info.subscriptionPeriod.value == 1 else { return false }
      switch info.subscriptionPeriod.unit {
      case .month: return product.id.hasSuffix(".monthly")
      case .year: return product.id.hasSuffix(".yearly")
      default: return false
      }
    }
  }

  private func checkoutBlock() async -> Reply? {
    for await result in StoreKit.Transaction.currentEntitlements {
      guard case .verified(let transaction) = result else { return Reply(status: "billing_unverified") }
      if transaction.subscriptionGroupID == group { return Reply(status: "billing_restore_required") }
    }
    return nil
  }

  private func purchase(_ request: Request, scene: UIWindowScene?) async throws -> Reply {
    guard let sku = request.sku, let token = request.accountToken, AppStore.canMakePayments,
          let product = try await products([sku]).first, product.id == sku,
          product.displayPrice == request.price,
          let region = await Storefront.current?.countryCode, region == request.region else {
      return Reply(status: "billing_changed")
    }
    if let block = await checkoutBlock() { return block }
    guard let scene, scene.activationState == .foregroundActive else { return Reply(status: "unavailable") }
    let result: Product.PurchaseResult
    if #available(iOS 17.0, *) {
      result = try await product.purchase(confirmIn: scene, options: [.appAccountToken(token)])
    } else {
      result = try await product.purchase(options: [.appAccountToken(token)])
    }
    switch result {
    case .success(let result):
      guard let receipt = remember(result) else { return Reply(status: "billing_unverified") }
      return Reply(status: "ok", receipts: [receipt])
    case .pending:
      return Reply(status: "pending")
    case .userCancelled:
      return Reply(status: "cancelled")
    @unknown default:
      return Reply(status: "unavailable")
    }
  }

  private func perform(_ request: Request, scene: UIWindowScene?) async throws -> Reply {
    switch request.kind {
    case "observe":
      observe()
      channel = request.handler
      if !outstanding.isEmpty { channel?.send(.dictionary([:])) }
    case "storefront":
      guard let region = await Storefront.current?.countryCode else { return Reply(status: "unavailable") }
      return Reply(status: "ok", region: region)
    case "products":
      if let block = await checkoutBlock() { return block }
      guard AppStore.canMakePayments else { return Reply(status: "ok", products: []) }
      let available = try await products(request.skus ?? [])
      return Reply(status: "ok", products: available.map {
        Offer(sku: $0.id, name: $0.displayName, price: $0.displayPrice)
      })
    case "purchase":
      return try await purchase(request, scene: scene)
    case "restore":
      try await AppStore.sync()
      return await collect(includeCurrent: true)
    case "resume":
      return await collect(includeCurrent: false)
    case "finish":
      // A later revocation or renewal must not be removed by an older server response.
      guard let reference = request.reference,
            let entry = outstanding.values.first(where: { $0.receipt.reference == reference }) else {
        return Reply(status: "billing_changed")
      }
      await entry.transaction.finish()
      if outstanding[entry.transaction.id]?.receipt.reference == reference {
        outstanding[entry.transaction.id] = nil
      }
    case "manage":
      guard let scene, scene.activationState == .foregroundActive else {
        return Reply(status: "unavailable")
      }
      if #available(iOS 17.0, *) {
        try await AppStore.showManageSubscriptions(in: scene, subscriptionGroupID: group)
      } else {
        try await AppStore.showManageSubscriptions(in: scene)
      }
    case "terms":
      guard let url = URL(string: "https://www.apple.com/legal/internet-services/itunes/dev/stdeula/"),
            await UIApplication.shared.open(url) else { return Reply(status: "unavailable") }
    default:
      return Reply(status: "unavailable")
    }
    return Reply(status: "ok")
  }

  func handle(_ invoke: Invoke, scene: UIWindowScene?) async {
    do {
      let request = try invoke.parseArgs(Request.self)
      invoke.resolve(try await perform(request, scene: scene))
    } catch StoreKitError.userCancelled {
      invoke.resolve(Reply(status: "cancelled"))
    } catch {
      invoke.reject("StoreKit unavailable")
    }
  }
}
