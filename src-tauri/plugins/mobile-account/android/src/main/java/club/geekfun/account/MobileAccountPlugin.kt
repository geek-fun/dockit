package club.geekfun.account

import android.app.Activity
import android.content.Intent
import android.net.Uri
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import kotlinx.coroutines.launch
import android.os.Build
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@InvokeArg
class SessionArgs { lateinit var value: String }

@InvokeArg
class ProviderArgs { lateinit var clientId: String }

@InvokeArg
class LegalArgs { lateinit var document: String }

@TauriPlugin
class MobileAccountPlugin(private val host: Activity) : Plugin(host) {
    private val signingIn = AtomicBoolean()
    private val alias = "geekfun.mobile-session.v1"
    private val file by lazy { AtomicFile(File(host.noBackupFilesDir, alias)) }

    private fun key(): SecretKey {
        val vault = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (vault.getKey(alias, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(KeyGenParameterSpec.Builder(alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        return generator.generateKey()
    }

    private fun readVault(): String {
        if (!file.baseFile.exists()) return ""
        val bytes = file.readFully()
        // AES-GCM requires a 12-byte nonce and at least a 16-byte tag.
        if (bytes.size >= 28) {
            try {
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, 12))
                return String(cipher.doFinal(bytes, 12, bytes.size - 12), Charsets.UTF_8)
            } catch (_: KeyPermanentlyInvalidatedException) {
                KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(alias)
            } catch (_: AEADBadTagException) {
                // The ciphertext is unusable. Keep the existing key.
            }
        }
        // Transient I/O and provider errors propagate without removing the vault.
        file.delete()
        return ""
    }

    @Command
    fun readSession(invoke: Invoke) {
        try {
            val value = readVault()
            invoke.resolve(JSObject().apply { put("value", value) })
        } catch (_: Exception) { invoke.reject("Keystore unavailable") }
    }

    @Command
    fun writeSession(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(SessionArgs::class.java)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key())
            val bytes = cipher.iv + cipher.doFinal(args.value.toByteArray(Charsets.UTF_8))
            val output = file.startWrite()
            try {
                output.write(bytes)
                file.finishWrite(output)
            } catch (error: Exception) {
                file.failWrite(output)
                throw error
            }
            invoke.resolve(JSObject().apply { put("saved", true) })
        } catch (_: Exception) { invoke.reject("Keystore unavailable") }
    }

    @Command
    fun device(invoke: Invoke) {
        val id = Settings.Secure.getString(host.contentResolver, Settings.Secure.ANDROID_ID)
        if (id.isNullOrBlank()) { invoke.reject("Device unavailable"); return }
        val digest = MessageDigest.getInstance("SHA-256").digest("geekfun.device.v1:$id".toByteArray())
        invoke.resolve(JSObject().apply {
            put("deviceKey", digest.joinToString("") { "%02x".format(it) })
            put("brand", Build.BRAND)
            put("model", Build.MODEL)
        })
    }
    @Command
    fun legal(invoke: Invoke) {
        val doc = invoke.parseArgs(LegalArgs::class.java).document
        if (doc !in listOf("privacy", "terms")) { invoke.reject("Invalid document"); return }
        val url = Uri.parse("https://console.geekfun.club/legal/$doc")
        try {
            host.startActivity(Intent(Intent.ACTION_VIEW, url))
            invoke.resolve(JSObject().apply { put("opened", true) })
        } catch (_: Exception) { invoke.reject("Unable to open link") }
    }

    @Command
    fun google(invoke: Invoke) {
        val client = invoke.parseArgs(ProviderArgs::class.java).clientId
        if (!client.endsWith(".apps.googleusercontent.com") || client.substringBefore('.').isBlank()) {
            invoke.reject("Invalid client"); return
        }
        (host as LifecycleOwner).lifecycleScope.launch {
            if (!signingIn.compareAndSet(false, true)) {
                invoke.reject("Already signing in"); return@launch
            }
            try {
                val option = GetSignInWithGoogleOption.Builder(client).build()
                val request = GetCredentialRequest.Builder().addCredentialOption(option).build()
                val result = CredentialManager.create(host).getCredential(context = host, request = request)
                val credential = result.credential
                if (credential.type != GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
                    invoke.reject("Invalid credential"); return@launch
                }
                val idToken = GoogleIdTokenCredential.createFrom(credential.data).idToken
                invoke.resolve(JSObject().apply { put("idToken", idToken) })
            } catch (_: GetCredentialCancellationException) {
                invoke.resolve(JSObject().apply { put("cancelled", true) })
            } catch (_: Exception) {
                invoke.reject("Google unavailable")
            } finally {
                signingIn.set(false)
            }
        }
    }
}
