package com.bigdaddy.casino.data

import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.TimeUnit

class ApiClient(
    private val baseUrl: String = ApiConfig.BASE_URL,
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()
) {
    fun healthCheck(): Request = Request.Builder()
        .url("${baseUrl.trimEnd('/')}/api/health")
        .get()
        .build()

    fun httpClient(): OkHttpClient = client
}
