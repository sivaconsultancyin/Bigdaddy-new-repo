package com.bigdaddy.casino.data

import org.json.JSONObject

data class NativeSession(
    val token: String,
    val user: JSONObject,
    val wallet: JSONObject?
) {
    val username: String get() = user.optString("username", "Player")
    val role: String get() = user.optString("role", "UNKNOWN")
}

class AuthRepository(
    private val api: ApiClient,
    private val tokenStore: SecureTokenStore
) {
    suspend fun login(username: String, password: String): NativeSession {
        val response = api.post("/auth/login", JSONObject()
            .put("username", username.trim())
            .put("password", password))
        val token = response.optString("token")
        val user = response.optJSONObject("user")
            ?: throw ApiException(502, "Login response did not include a user.")
        if (token.isBlank() || user.optString("id").isBlank() || user.optString("role").isBlank()) {
            throw ApiException(502, "Login response was incomplete.")
        }
        tokenStore.save(token)
        return NativeSession(token, user, response.optJSONObject("wallet"))
    }

    suspend fun restoreSession(): NativeSession? {
        val token = tokenStore.read() ?: return null
        return try {
            val response = api.get("/auth/me", token)
            val user = response.optJSONObject("user")
                ?: throw ApiException(502, "Session response did not include a user.")
            if (user.optString("id").isBlank() || user.optString("role").isBlank()) {
                throw ApiException(502, "Session response was incomplete.")
            }
            NativeSession(token, user, response.optJSONObject("wallet"))
        } catch (error: ApiException) {
            if (error.status == 401 || error.status == 403 || error.status == 404) {
                tokenStore.clear()
                null
            } else {
                throw error
            }
        }
    }

    suspend fun refreshWallet(token: String): JSONObject {
        val response = api.get("/wallet/my-wallet", token)
        return response.optJSONObject("wallet")
            ?: throw ApiException(502, "Wallet response did not include a wallet.")
    }

    fun logout() = tokenStore.clear()
}
