package com.bigdaddy.casino

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import com.bigdaddy.casino.ui.BigDaddyApp
import com.bigdaddy.casino.ui.theme.BigDaddyTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            BigDaddyTheme {
                BigDaddyApp()
            }
        }
    }
}
