# Mobile account checks

The avatar menu and settings open the same in-app account sheet. Local workflows remain available when signed out. Login and registration use the native session bridge. The web view receives a local session reference. Desktop authentication is unchanged.

## Build configuration

- Use a signed device build for login. Simulator hardware identifiers are unsuitable for device verification.
- Serve the verification document from the configured HTTPS Console origin with the widget site key and matching frame policy. The frame accepts a message port and the requested action from the packaged app origin. It receives no email, password or session credential. Check both login and registration with the real widget.
- In Xcode, enable Sign in with Apple on the app identifier and target, regenerate the provisioning profile and check the signed entitlement `com.apple.developer.applesignin` contains `Default`. Only then set the Boolean `GEEKFUNAppleSignIn` in the target Info.plist to true. The configured audience must match the installed bundle identifier.
- For Google on iOS, add the reversed iOS OAuth client ID to `CFBundleURLTypes` under `CFBundleURLSchemes`. Google login requires an enabled Apple option on iOS. For Android, register the application ID and signing certificate with Google, configure the server audience for Credential Manager and verify the device model classification.
- Keep signing secrets and provider private keys out of both apps. Recheck provider availability after changing the signing identity or distribution channel.

### Preparing generated projects

Use Python 3.8+ and the project Tauri CLI. Run these steps from the app root after initialization.
The preparation script regenerates mobile icons from `app-icon.png` and writes an opt-in link
configuration in the generated project. It leaves desktop assets alone.

```sh
# iOS on macOS
npm run tauri -- ios init
python3 scripts/prepare-mobile.py ios --profile "$IOS_PROFILE"
npm run tauri -- ios build --debug --export-method debugging --config src-tauri/gen/apple/account.conf.json

# Android
npm run tauri -- android init
python3 scripts/prepare-mobile.py android
npm run tauri -- android build --debug --target aarch64 --apk --aab --config src-tauri/gen/android/account.conf.json
```

Set `APPLE_DEVELOPMENT_TEAM` and `IOS_PROFILE` to the signing team and matching profile path.
Set `GOOGLE_CLIENT_ID_DOCKIT_IOS` to the public iOS OAuth client ID to register the callback.
The script checks the profile and writes the Apple sign-in entitlement, capability flag and local
network purpose string. Select the same signing team and profile in Xcode. Check the **signed**
bundle after building. Pass the generated configuration on every build so the deep-link plugin
keeps the app scheme, Google callback and verified HTTPS path.

Set `ANDROID_PACKAGE_DOCKIT` to the Play package for Android. Check the packaged manifest,
the signed app links and the native libraries on a 16 KB device. Test Google sign-in using a
Play-signed package. A debug build cannot verify the Play signing identity. Keep generated
projects, profiles and signing material out of version control.

## Account management

Open the existing account sheet from the avatar or settings. The signed-in view uses the current account and entitlement stores. It reloads the server profile after device changes and discards the view when the login changes.

- Verify the current account before a sensitive operation. Linking also requires a fresh credential from the new provider. Only configured providers can be used for verification. A revoked Apple authorization cannot serve as a fallback when removing another method.
- Verify a new email address with the separate six-digit code within ten minutes. Setting an initial password requires a verified, reachable address. Changes to a sign-in method require a new login on all devices.
- The signed-in account survives a merge. Authenticate the second account independently. Review both masked contacts, sign-in methods, devices and billing history. Only eligible linked identities move. A blocked preview cannot be confirmed. Explicit confirmation is required within three minutes. Closing an eligible preview requests cancellation.
- The native bridge keeps server challenges in memory and binds their short-lived references to the current login. Do not log request bodies or persist the form, passwords or preview in the web view.

### Device checks

The phone and tablet slots are shared across apps that identify the same device. Check with two apps on a single device and one on a second device. Verify that the current device is marked and cannot be selected for remote sign-out.

1. Sign out a selected remote phone or tablet and check that every app on that device loses access. Local files remain.
2. Sign out all other devices. Check that apps on this device stay signed in, other mobile, web and desktop sessions end, and the desktop activation count is unchanged.
3. Deactivate a computer separately. Check that the seat is released, its session cannot renew and the current mobile login stays active. Previously cached offline access can last until the next check.
4. Replace a device after opening the list, then submit the old selection. The replacement must remain active. Return to the refreshed list and verify again.
5. Retry a wrong email code. Cancel a provider sheet and a merge preview. Test a conflicting sign-in method, a paid second account and a changed preview. Confirm that no blocked operation signs the user out or transfers ownership.

## Acceptance

Exercise both form modes with the keyboard open on phone and tablet. Check expired email codes, password recovery, verification failure and retry. Confirm that an interrupted provider sheet leaves the user signed out, an existing identity conflict requires authentication and first use requires consent. Test Apple private email, the Google redirect and cold start. Verify replacement of a device of the same class leaves the other class active. Sign out offline and relaunch.

Use disposable accounts for deletion. Verify the impact message, reauthentication, cancellation and final removal across devices. Store subscription renewal is managed separately. Verify purchases, restoration and account linking independently before distributing a build.

## iOS store environments

Use the same signed build for [TestFlight](https://developer.apple.com/help/app-store-connect/test-a-beta-version/testing-subscriptions-and-in-app-purchases-in-testflight/) and [App Review](https://developer.apple.com/help/app-review/before-submitting-for-review/configure-in-app-purchases). Both use Apple's sandbox for purchases. Sign in with the designated test account using its email and password. Normal device limits apply. A phone and a tablet can stay signed in together. Verify that switching phones requires confirmation and leaves the tablet signed in. Use a separate Sandbox Apple Account for StoreKit testing. Never include credentials in a screenshot or a test log.

The native bridge checks the verified app transaction on iOS 16 and later. On iOS 15 or when the app transaction is unavailable, the receipt location supplies a routing hint. Only a nonempty local receipt can select production through this fallback. An unverified transaction or an unknown environment stops account access. No setting in the web view selects an environment. The client keeps the same route for sign-in, token rotation, entitlements, purchase preparation, recovery and sign-out. StoreKit verification and a matching server response are required before the client finishes a transaction.

The sandbox account screen offers password sign-in, device replacement, purchase, restore and sign-out. It hides registration, sign-in codes, account changes and workspace sync. The native bridge blocks password reset and workspace sync before sending any data. Entitlement caches are scoped to the store and the Keychain login. A legacy cache without a matching login identifier requires a fresh entitlement response. Sign out while a response is in flight, sign in as a different user and verify that the old response cannot grant access.

Keep a signed-in session open across renewal with StoreKit updates delayed. The app refreshes account access at expiry and retries after one minute and then five more minutes if the new term is still missing. Repeat while a longer trial still grants cloud access. Check the paid expiry separately and verify that fallback to the trial keeps renewal retries running. Verify that the check does not launch Restore or clear a pending purchase. Background the app before expiry and confirm it rechecks on return. Sign out during a retry and verify that the next account sees its own access.

On signed iPhone and iPad installations, check both plans, cancellation, interrupted checkout, restore and revocation. Check that a different app account cannot enter the review flow or claim the original purchase. Switching between TestFlight and a public install must keep their sessions and cached benefits separate. Test a network failure before and after purchase. The app must not retry against the other environment.
