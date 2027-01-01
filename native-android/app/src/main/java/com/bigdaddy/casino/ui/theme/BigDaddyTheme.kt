package com.bigdaddy.casino.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val BigDaddyColors = darkColorScheme(
    primary = Color(0xFFF4C45E),
    onPrimary = Color(0xFF17130A),
    background = Color(0xFF050608),
    surface = Color(0xFF111318),
    secondary = Color(0xFF28C76F)
)

@Composable
fun BigDaddyTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = BigDaddyColors,
        content = content
    )
}
