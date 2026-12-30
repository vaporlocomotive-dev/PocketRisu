package com.pocketrisu.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OriginRulesTest {
  /**
   * Mirrors Android WebView / Chromium OriginMatcher rules accepted by
   * WebViewCompat.addWebMessageListener(allowedOriginRules):
   * - "*" alone is valid.
   * - Otherwise <scheme>://<host>[:<exact-port>] with no path/query/fragment/userinfo/whitespace.
   * - Port wildcards (e.g. ":*") throw IllegalArgumentException on Android WebView (PR #96 crash).
   * - Host wildcards are only allowed as a leading "*." on domain names (not IP literals).
   */
  private fun isValidAndroidAllowedOriginRule(rule: String): Boolean {
    if (rule == "*") return true
    if (rule.isBlank() || rule.any { it.isWhitespace() || it.code < 0x20 || it.code == 0x7f || it == '\\' }) {
      return false
    }
    val schemeSep = rule.indexOf("://")
    if (schemeSep <= 0) return false
    val scheme = rule.substring(0, schemeSep)
    if (!scheme.equals("http", ignoreCase = true) && !scheme.equals("https", ignoreCase = true)) {
      return false
    }
    val authority = rule.substring(schemeSep + 3)
    if (authority.isEmpty() || authority.contains('/') || authority.contains('?') || authority.contains('#') || authority.contains('@')) {
      return false
    }
    val host: String
    val portText: String?
    if (authority.startsWith("[")) {
      val closeBracket = authority.indexOf(']')
      if (closeBracket <= 1) return false
      host = authority.substring(0, closeBracket + 1)
      val rest = authority.substring(closeBracket + 1)
      portText = when {
        rest.isEmpty() -> null
        rest.startsWith(":") -> rest.substring(1)
        else -> return false
      }
    } else {
      val colon = authority.lastIndexOf(':')
      if (colon >= 0) {
        if (authority.indexOf(':') != colon) return false
        host = authority.substring(0, colon)
        portText = authority.substring(colon + 1)
      } else {
        host = authority
        portText = null
      }
    }
    if (host.isEmpty() || host == "*") return false
    if (host.contains("*")) {
      if (!host.startsWith("*.") || host.indexOf('*', 1) >= 0) return false
      val domain = host.substring(2)
      if (domain.isEmpty() || domain.all { it.isDigit() || it == '.' }) return false
    }
    if (portText != null) {
      val port = portText.toIntOrNull() ?: return false
      if (port !in 1..65535) return false
    }
    return true
  }

  @Test fun productionAllowedOriginRulesUseValidWildcardInsteadOfPortWildcard() {
    assertEquals(setOf("*"), WEB_MESSAGE_LISTENER_ALLOWED_ORIGIN_RULES)
    assertTrue(WEB_MESSAGE_LISTENER_ALLOWED_ORIGIN_RULES.isNotEmpty())
    assertTrue(WEB_MESSAGE_LISTENER_ALLOWED_ORIGIN_RULES.all { isValidAndroidAllowedOriginRule(it) })
  }

  @Test fun allowedOriginRuleValidatorRejectsChromiumInvalidRules() {
    // Regression cases from PR #96 Galaxy A33 FATAL crash.
    assertFalse(isValidAndroidAllowedOriginRule("http://127.0.0.1:*"))
    assertFalse(isValidAndroidAllowedOriginRule("http://localhost:*"))
    assertFalse(isValidAndroidAllowedOriginRule("https://example.com:*"))

    assertFalse(isValidAndroidAllowedOriginRule(""))
    assertFalse(isValidAndroidAllowedOriginRule("   "))
    assertFalse(isValidAndroidAllowedOriginRule("http://*"))
    assertFalse(isValidAndroidAllowedOriginRule("*://127.0.0.1"))
    assertFalse(isValidAndroidAllowedOriginRule("http://*.127.0.0.1"))
    assertFalse(isValidAndroidAllowedOriginRule("http://127.0.0.1:0"))
    assertFalse(isValidAndroidAllowedOriginRule("http://127.0.0.1:65536"))
    assertFalse(isValidAndroidAllowedOriginRule("http://127.0.0.1:abc"))
    assertFalse(isValidAndroidAllowedOriginRule("http://user@127.0.0.1:31000"))
    assertFalse(isValidAndroidAllowedOriginRule("http://127.0.0.1:31000/path"))
    assertFalse(isValidAndroidAllowedOriginRule("http://127.0.0.1:31000?q=1"))
    assertFalse(isValidAndroidAllowedOriginRule("http://127.0.0.1:31000#frag"))

    assertTrue(isValidAndroidAllowedOriginRule("*"))
    assertTrue(isValidAndroidAllowedOriginRule("http://127.0.0.1:31000"))
    assertTrue(isValidAndroidAllowedOriginRule("http://localhost:31000"))
    assertTrue(isValidAndroidAllowedOriginRule("https://example.com"))
    assertTrue(isValidAndroidAllowedOriginRule("https://*.example.com"))
    assertTrue(isValidAndroidAllowedOriginRule("http://[::1]:31000"))
  }

  @Test fun webMessageOriginAllowsOnlyMainFrameActiveLoopbackHttpBridge() {
    val active = "http://127.0.0.1:31000/chat/1?force_app=1"
    assertTrue(isAllowedWebMessageOrigin("http://127.0.0.1:31000", true, active))
    assertTrue(isAllowedWebMessageOrigin("http://127.0.0.1:31000/", true, active))
    assertTrue(isAllowedWebMessageOrigin("HTTP://127.0.0.1:31000", true, active))
    assertTrue(isAllowedWebMessageOrigin("http://127.0.0.1:65535", true, "http://127.0.0.1:65535/"))
  }

  @Test fun webMessageOriginRejectsSubframesMismatchedPortsSchemesAndSpoofs() {
    val active = "http://127.0.0.1:31000/"

    // Subframes must never invoke the native bridge.
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.1:31000", false, active))

    // Null / opaque / non-HTTP origins.
    assertFalse(isAllowedWebMessageOrigin(null, true, active))
    assertFalse(isAllowedWebMessageOrigin("", true, active))
    assertFalse(isAllowedWebMessageOrigin("   ", true, active))
    assertFalse(isAllowedWebMessageOrigin("null", true, active))
    assertFalse(isAllowedWebMessageOrigin("about:blank", true, active))
    assertFalse(isAllowedWebMessageOrigin("file:///android_asset/index.html", true, active))
    assertFalse(isAllowedWebMessageOrigin("data:text/html,<h1>x</h1>", true, active))
    assertFalse(isAllowedWebMessageOrigin("javascript:alert(1)", true, active))

    // Missing active page URL fails closed, matching download-listener guard.
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.1:31000", true, null))
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.1:31000", true, ""))
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.1:31000", true, "   "))

    // HTTPS and cross-port loopback origins are rejected.
    assertFalse(isAllowedWebMessageOrigin("https://127.0.0.1:31000", true, "https://127.0.0.1:31000/"))
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.1:31001", true, active))
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.1:31000", true, "http://127.0.0.1:31001/"))
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.1", true, active))
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.1:31000", true, "https://evil.example/"))

    // "localhost" is not treated as equivalent to IPv4-only 127.0.0.1 (dual-stack [::1] risk).
    assertFalse(isAllowedWebMessageOrigin("http://localhost:31000", true, active))
    assertFalse(isAllowedWebMessageOrigin("http://LOCALHOST:31000", true, active))
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.1:31000", true, "http://localhost:31000/"))
    assertFalse(isAllowedWebMessageOrigin("http://localhost:31000", true, "http://localhost:31000/"))

    // Non-loopback, IPv6 loopback (bridge binds IPv4 127.0.0.1 only), and spoofed hosts.
    assertFalse(isAllowedWebMessageOrigin("http://[::1]:31000", true, "http://[::1]:31000/"))
    assertFalse(isAllowedWebMessageOrigin("http://::1:31000", true, active))
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.2:31000", true, "http://127.0.0.2:31000/"))
    assertFalse(isAllowedWebMessageOrigin("http://0.0.0.0:31000", true, "http://0.0.0.0:31000/"))
    assertFalse(isAllowedWebMessageOrigin("http://10.0.2.2:31000", true, "http://10.0.2.2:31000/"))
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.1.evil.com:31000", true, "http://127.0.0.1.evil.com:31000/"))
    assertFalse(isAllowedWebMessageOrigin("http://localhost.evil.com:31000", true, "http://localhost.evil.com:31000/"))
    assertFalse(isAllowedWebMessageOrigin("http://sub.localhost:31000", true, "http://sub.localhost:31000/"))
    assertFalse(isAllowedWebMessageOrigin("http://localhost.:31000", true, "http://localhost.:31000/"))

    // Userinfo, control chars, backslashes, and invalid ports.
    assertFalse(isAllowedWebMessageOrigin("http://user:pass@127.0.0.1:31000", true, active))
    assertFalse(isAllowedWebMessageOrigin("http://evil@127.0.0.1:31000", true, active))
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.1:31000@evil.com", true, active))
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.1:31000\r\n", true, active))
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.1:31000\\@evil.com", true, active))
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.1:0", true, "http://127.0.0.1:0/"))
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.1:65536", true, "http://127.0.0.1:65536/"))
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.1:99999", true, active))

    // Non-origin path/query/fragment are rejected.
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.1:31000/sub", true, active))
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.1:31000?a=1", true, active))
    assertFalse(isAllowedWebMessageOrigin("http://127.0.0.1:31000#frag", true, active))
  }

  @Test fun parseHttpUrlEnforcesValidTcpPortRangeAndSafeAuthority() {
    assertNull(parseHttpUrl("http://127.0.0.1:0/"))
    assertNull(parseHttpUrl("http://127.0.0.1:65536/"))
    assertNull(parseHttpUrl("https://example.com:99999/"))
    assertNull(parseHttpUrl("http://127.0.0.1:31000\\@evil.com"))
    assertFalse(isAllowedExternalUrl("https://example.com:65536/"))
    assertTrue(parseHttpUrl("http://127.0.0.1:65535/") != null)
  }
}
