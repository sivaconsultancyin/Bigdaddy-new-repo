package com.bigdaddy.casino.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.json.JSONObject

@Composable
fun ProfileScreen(user: JSONObject, onBack: () -> Unit) {
    val fields = listOf(
        "Full name" to user.optString("fullName"),
        "Username" to user.optString("username"),
        "Email" to user.optString("email"),
        "Phone" to user.optString("phone"),
        "Role" to user.optString("role"),
        "Referral code" to user.optString("referralCode")
    ).filter { it.second.isNotBlank() && it.second != "null" }

    Column(
        modifier = Modifier.fillMaxSize().background(Color(0xFF050608))
            .verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text("My Profile", color = Color(0xFFF4C45E), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Button(onClick = onBack) { Text("Back") }
        }
        Card(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(14.dp),
            colors = CardDefaults.cardColors(containerColor = Color(0xFF15171C))
        ) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                if (fields.isEmpty()) {
                    Text("Profile details are not available in the current session response.", color = Color(0xFFA1A1AA))
                } else {
                    fields.forEach { (label, value) ->
                        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text(label, color = Color(0xFFA1A1AA), style = MaterialTheme.typography.labelMedium)
                            Text(value, color = Color.White, style = MaterialTheme.typography.bodyLarge)
                        }
                    }
                }
            }
        }
        Spacer(Modifier.height(4.dp))
        Text(
            "These details are read from your authenticated BigDaddy account. Profile editing will be enabled after the existing backend update contract is verified.",
            color = Color(0xFFA1A1AA), style = MaterialTheme.typography.bodySmall
        )
    }
}
