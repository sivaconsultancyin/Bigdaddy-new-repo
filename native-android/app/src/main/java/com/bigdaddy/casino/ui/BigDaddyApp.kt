package com.bigdaddy.casino.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
fun BigDaddyApp() {
    Surface(
        modifier = Modifier.fillMaxSize(),
        color = Color(0xFF050608)
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .background(Color(0xFF050608))
                .padding(24.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Text(
                text = "BIGDADDY",
                color = Color(0xFFF4C45E),
                fontSize = 30.sp,
                fontWeight = FontWeight.Black
            )
            Text(
                text = "NATIVE ANDROID",
                color = Color(0xFFE4E4E7),
                style = MaterialTheme.typography.titleMedium
            )
            Spacer(Modifier.height(20.dp))
            Text(
                text = "Native app foundation is ready.",
                color = Color.White,
                style = MaterialTheme.typography.bodyLarge
            )
            Spacer(Modifier.height(8.dp))
            Text(
                text = "Next: connect the existing authentication and build role-based native screens.",
                color = Color(0xFFA1A1AA),
                style = MaterialTheme.typography.bodyMedium
            )
        }
    }
}
