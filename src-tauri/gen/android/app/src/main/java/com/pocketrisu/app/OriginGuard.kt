package com.pocketrisu.app

import java.net.URL

internal const val MAX_EXTERNAL_URL_LEN: Int = 4096

// Android WebView's allowedOriginRules does not support port wildcards (e.g. ":*"),
// and the Rust loopback bridge binds a dynamic per-backend port on IPv4 127.0.0.1 only
// (src-tauri/src/bridge.rs). Kotlin does not hold the Rust-bound port and does not override
// shouldOverrideUrlLoading; navigation fencing is enforced on the Rust side by Tauri's
// WebviewWindowBuilder::on_navigation (src-tauri/src/lib.rs). Use "*" here and enforce
// main-frame + exact http://127.0.0.1:<port> match against webView.url inside the callback.
internal val WEB_MESSAGE_LISTENER_ALLOWED_ORIGIN_RULES: Set<String> = setOf("*")

internal fun isAllowedWebMessageOrigin(
  sourceOrigin: String?,
  isMainFrame: Boolean,
  activePageUrl: String?,
): Boolean {
  if (!isMainFrame) return false
  val originUrl = parseHttpUrl(sourceOrigin) ?: return false
  // Require IPv4 literal 127.0.0.1 (not "localhost", which can resolve to [::1] on dual-stack hosts).
  if (!originUrl.protocol.equals("http", ignoreCase = true) || originUrl.host != "127.0.0.1") {
    return false
  }
  if (originUrl.path.isNotEmpty() && originUrl.path != "/") return false
  if (originUrl.query != null || originUrl.ref != null) return false
  val activeUrl = parseHttpUrl(activePageUrl) ?: return false
  return isSameOrigin(originUrl, activeUrl)
}

internal fun isAllowedExternalUrl(raw: String?): Boolean {
  if (raw.isNullOrEmpty() || raw.toByteArray(Charsets.UTF_8).size > MAX_EXTERNAL_URL_LEN) {
    return false
  }
  if (raw.any { it.code < 0x20 || it.code == 0x7f || it.isWhitespace() || it == '\\' || it == '"' || it == '\'' || it == '`' }) {
    return false
  }
  if (raw.startsWith("http:///", ignoreCase = true) || raw.startsWith("https:///", ignoreCase = true)) {
    return false
  }
  if (raw.startsWith("http://", ignoreCase = true) || raw.startsWith("https://", ignoreCase = true)) {
    return parseHttpUrl(raw) != null
  }
  if (raw.startsWith("mailto:", ignoreCase = true)) {
    val rest = raw.substring(7)
    if (rest.startsWith("/")) return false
    val addressPart = rest.substringBefore('?').substringBefore('#').trim()
    return addressPart.isNotEmpty() && addressPart.contains('@')
  }
  return false
}

internal fun parseHttpUrl(raw: String?): URL? {
  if (raw.isNullOrBlank()) return null
  if (raw.any { it.code < 0x20 || it.code == 0x7f }) return null
  val trimmed = raw.trim()
  val parsed = try {
    URL(trimmed)
  } catch (_: Exception) {
    return null
  }
  if (!parsed.protocol.equals("http", ignoreCase = true) &&
    !parsed.protocol.equals("https", ignoreCase = true)
  ) {
    return null
  }
  if (parsed.authority.isNullOrBlank() || parsed.authority.any { it.isWhitespace() || it == '\\' }) {
    return null
  }
  if (parsed.host.isNullOrBlank() || parsed.host.any { it.isWhitespace() || it == '\\' }) {
    return null
  }
  if (parsed.userInfo != null) return null
  if (parsed.port != -1 && parsed.port !in 1..65535) return null
  return parsed
}

internal fun effectivePort(url: URL): Int {
  if (url.port != -1) return url.port
  return if (url.protocol.equals("https", ignoreCase = true)) 443 else 80
}

internal fun isSameOrigin(a: URL, b: URL): Boolean {
  return a.protocol.equals(b.protocol, ignoreCase = true) &&
    a.host.equals(b.host, ignoreCase = true) &&
    effectivePort(a) == effectivePort(b)
}

internal fun isLoopbackHost(host: String?): Boolean {
  return host.equals("127.0.0.1", ignoreCase = true) ||
    host.equals("localhost", ignoreCase = true)
}

internal fun isAllowedDownloadUrl(downloadUrl: String?, activePageUrl: String?): Boolean {
  val dl = parseHttpUrl(downloadUrl) ?: return false
  val active = parseHttpUrl(activePageUrl) ?: return false
  if (isSameOrigin(dl, active)) return true
  return dl.protocol.equals(active.protocol, ignoreCase = true) &&
    isLoopbackHost(dl.host) &&
    isLoopbackHost(active.host) &&
    effectivePort(dl) == effectivePort(active)
}

internal fun isBridgeOrigin(target: String?, pageUrl: String?): Boolean {
  val parsed = parseHttpUrl(target) ?: return false
  return parsed.protocol.equals("http", ignoreCase = true) &&
    isLoopbackHost(parsed.host) &&
    isAllowedDownloadUrl(target, pageUrl)
}
