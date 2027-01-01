package com.bigdaddy.casino.data

import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

data class WalletSnapshot(val balance: String, val reservedBalance: String)

class WalletRepository(private val api: ApiClient) {
    suspend fun getWallet(token: String): WalletSnapshot {
        val wallet = api.get("/wallet/my-wallet", token).optJSONObject("wallet")
            ?: throw ApiException(502, "Wallet response did not include a wallet.")
        return WalletSnapshot(wallet.optString("balance", "0"), wallet.optString("reservedBalance", "0"))
    }
    suspend fun getLedger(token: String): JSONArray = api.get("/wallet/ledger", token).optJSONArray("entries") ?: JSONArray()
    suspend fun getTokenRequests(token: String): JSONArray = api.get("/requests/list", token).optJSONArray("requests") ?: JSONArray()
    suspend fun getWithdrawals(token: String): JSONArray = api.get("/withdrawals/list", token).optJSONArray("requests") ?: JSONArray()

    suspend fun createTokenRequest(token: String, amount: String, note: String): JSONObject {
        val body = JSONObject().put("amount", amount.trim())
        if (note.isNotBlank()) body.put("note", note.trim())
        return api.postAuthenticated("/requests/create", body, token)
    }

    suspend fun createWithdrawal(token: String, amount: String, upiId: String, upiNumber: String, note: String): JSONObject {
        val body = JSONObject().put("amount", amount.trim())
        if (upiId.isNotBlank()) body.put("upiId", upiId.trim())
        if (upiNumber.isNotBlank()) body.put("upiNumber", upiNumber.trim())
        if (note.isNotBlank()) body.put("note", note.trim())
        return api.postAuthenticated("/withdrawals/create", body, token,
            mapOf("Idempotency-Key" to UUID.randomUUID().toString()))
    }
}
