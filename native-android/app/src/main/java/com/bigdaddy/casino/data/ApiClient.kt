package com.bigdaddy.casino.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

class ApiException(val status: Int, override val message: String) : Exception(message)

class ApiClient(
    private val baseUrl: String = ApiConfig.BASE_URL,
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .callTimeout(35, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()
) {
    suspend fun post(path: String, body: JSONObject): JSONObject =
        execute(path, "POST", body, null, emptyMap())

    suspend fun postAuthenticated(path: String, body: JSONObject, bearerToken: String, headers: Map<String, String> = emptyMap()): JSONObject =
        execute(path, "POST", body, bearerToken, headers)

    suspend fun get(path: String, bearerToken: String): JSONObject =
        execute(path, "GET", null, bearerToken, emptyMap())

    private suspend fun execute(
        path: String,
        method: String,
        body: JSONObject?,
        bearerToken: String?,
        headers: Map<String, String> = emptyMap()
    ): JSONObject = withContext(Dispatchers.IO) {
        val requestBuilder = Request.Builder()
            .url("${baseUrl.trimEnd('/')}/api/${path.trimStart('/')}")
            .header("Accept", "application/json")
            .header("X-Client-Platform", "android-native")
        if (!bearerToken.isNullOrBlank()) {
            requestBuilder.header("Authorization", "Bearer $bearerToken")
        }
        headers.forEach { (name, value) -> requestBuilder.header(name, value) }
        if (method == "POST") {
            requestBuilder.post(
                (body ?: JSONObject()).toString().toRequestBody(JSON_MEDIA_TYPE)
            ).header("Content-Type", "application/json")
        } else {
            requestBuilder.get()
        }

        try {
            client.newCall(requestBuilder.build()).execute().use { response ->
                val raw = response.body?.string().orEmpty()
                val json = try {
                    if (raw.isBlank()) JSONObject() else JSONObject(raw)
                } catch (_: Exception) {
                    JSONObject()
                }
                if (!response.isSuccessful) {
                    val message = json.optString("message")
                        .ifBlank { json.optString("error") }
                        .ifBlank { "Server request failed (HTTP ${response.code})." }
                    throw ApiException(response.code, message)
                }
                json
            }
        } catch (error: ApiException) {
            throw error
        } catch (error: IOException) {
            throw IOException("Unable to reach BigDaddy server. Check your internet connection.", error)
        }
    }

    private companion object {
        val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
    }
}
