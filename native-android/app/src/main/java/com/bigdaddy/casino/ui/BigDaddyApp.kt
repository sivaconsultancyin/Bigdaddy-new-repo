package com.bigdaddy.casino.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.bigdaddy.casino.data.ApiClient
import com.bigdaddy.casino.data.ApiException
import com.bigdaddy.casino.data.AuthRepository
import com.bigdaddy.casino.data.NativeSession
import com.bigdaddy.casino.data.SecureTokenStore
import kotlinx.coroutines.launch

@Composable
fun BigDaddyApp() {
    val context = LocalContext.current
    val repository = remember { AuthRepository(ApiClient(), SecureTokenStore(context)) }
    var session by remember { mutableStateOf<NativeSession?>(null) }
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(true) }
    var submitting by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(Unit) {
        try {
            session = repository.restoreSession()
        } catch (error: Exception) {
            errorMessage = error.message ?: "Could not verify your session. Try again."
        } finally {
            loading = false
        }
    }

    Surface(modifier = Modifier.fillMaxSize(), color = Color(0xFF050608)) {
        when {
            loading -> Column(
                modifier = Modifier.fillMaxSize(),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center
            ) {
                CircularProgressIndicator(color = Color(0xFFF4C45E))
                Spacer(Modifier.height(12.dp))
                Text("Checking secure session…", color = Color.White)
            }
            session != null -> SignedInHome(
                session = session!!,
                onLogout = {
                    repository.logout()
                    session = null
                    password = ""
                    errorMessage = null
                }
            )
            else -> LoginScreen(
                username = username,
                password = password,
                loading = submitting,
                errorMessage = errorMessage,
                onUsernameChange = { username = it; errorMessage = null },
                onPasswordChange = { password = it; errorMessage = null },
                onLogin = {
                    if (username.isBlank() || password.isBlank()) {
                        errorMessage = "Username and password are required."
                    } else {
                        submitting = true
                        errorMessage = null
                        scope.launch {
                            try {
                                session = repository.login(username, password)
                                password = ""
                            } catch (error: Exception) {
                                errorMessage = when (error) {
                                    is ApiException -> error.message
                                    else -> error.message ?: "Login failed. Please try again."
                                }
                            } finally {
                                submitting = false
                            }
                        }
                    }
                }
            )
        }
    }
}

@Composable
private fun LoginScreen(
    username: String,
    password: String,
    loading: Boolean,
    errorMessage: String?,
    onUsernameChange: (String) -> Unit,
    onPasswordChange: (String) -> Unit,
    onLogin: () -> Unit
) {
    Column(
        modifier = Modifier.fillMaxSize().background(Color(0xFF050608)).padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text("BIGDADDY", color = Color(0xFFF4C45E), fontSize = 30.sp, fontWeight = FontWeight.Black)
        Text("CASINO", color = Color(0xFFE4E4E7), style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.height(28.dp))
        OutlinedTextField(
            value = username,
            onValueChange = onUsernameChange,
            modifier = Modifier.fillMaxWidth(),
            label = { Text("Username") },
            singleLine = true,
            enabled = !loading,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Text)
        )
        Spacer(Modifier.height(12.dp))
        OutlinedTextField(
            value = password,
            onValueChange = onPasswordChange,
            modifier = Modifier.fillMaxWidth(),
            label = { Text("Password") },
            singleLine = true,
            enabled = !loading,
            visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password)
        )
        if (!errorMessage.isNullOrBlank()) {
            Spacer(Modifier.height(12.dp))
            Text(errorMessage, color = Color(0xFFFF7777), style = MaterialTheme.typography.bodyMedium)
        }
        Spacer(Modifier.height(20.dp))
        Button(onClick = onLogin, enabled = !loading, modifier = Modifier.fillMaxWidth()) {
            if (loading) CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.height(18.dp))
            else Text("Sign in")
        }
        Spacer(Modifier.height(10.dp))
        Text("Secure sign-in · BigDaddy backend", color = Color(0xFFA1A1AA), style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun SignedInHome(session: NativeSession, onLogout: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().background(Color(0xFF050608)).padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text("BIGDADDY", color = Color(0xFFF4C45E), fontSize = 30.sp, fontWeight = FontWeight.Black)
        Spacer(Modifier.height(16.dp))
        Text("Welcome, ${session.username}", color = Color.White, style = MaterialTheme.typography.titleLarge)
        Text("Role: ${session.role}", color = Color(0xFFA1A1AA), style = MaterialTheme.typography.bodyMedium)
        Spacer(Modifier.height(24.dp))
        Text(
            "Your account is authenticated. Role-specific native navigation and feature screens are the next migration stage.",
            color = Color.White,
            style = MaterialTheme.typography.bodyMedium
        )
        Spacer(Modifier.height(24.dp))
        TextButton(onClick = onLogout) { Text("Sign out") }
    }
}
