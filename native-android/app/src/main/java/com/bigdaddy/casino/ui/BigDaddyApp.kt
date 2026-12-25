package com.bigdaddy.casino.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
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
import androidx.compose.foundation.text.KeyboardOptions
import com.bigdaddy.casino.data.ApiClient
import com.bigdaddy.casino.data.ApiException
import com.bigdaddy.casino.data.AuthRepository
import com.bigdaddy.casino.data.NativeSession
import com.bigdaddy.casino.data.SecureTokenStore
import kotlinx.coroutines.launch

private val Gold = Color(0xFFF4C45E)
private val Panel = Color(0xFF15171C)
private val Muted = Color(0xFFA1A1AA)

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
            loading -> CenterLoading("Checking secure session…")
            session != null -> SignedInHome(
                session = session!!,
                repository = repository,
                onSessionUpdate = { session = it },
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
                                errorMessage = error.message ?: "Login failed. Please try again."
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
private fun CenterLoading(message: String) {
    Column(
        modifier = Modifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        CircularProgressIndicator(color = Gold)
        Spacer(Modifier.height(12.dp))
        Text(message, color = Color.White)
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
        Text("BIGDADDY", color = Gold, fontSize = 30.sp, fontWeight = FontWeight.Black)
        Text("CASINO", color = Color(0xFFE4E4E7), style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.height(28.dp))
        OutlinedTextField(
            value = username, onValueChange = onUsernameChange,
            modifier = Modifier.fillMaxWidth(), label = { Text("Username") },
            singleLine = true, enabled = !loading,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Text)
        )
        Spacer(Modifier.height(12.dp))
        OutlinedTextField(
            value = password, onValueChange = onPasswordChange,
            modifier = Modifier.fillMaxWidth(), label = { Text("Password") },
            singleLine = true, enabled = !loading,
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
        Text("Secure sign-in · BigDaddy backend", color = Muted, style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun SignedInHome(
    session: NativeSession,
    repository: AuthRepository,
    onSessionUpdate: (NativeSession) -> Unit,
    onLogout: () -> Unit
) {
    var wallet by remember(session.wallet) { mutableStateOf(session.wallet) }
    var walletLoading by remember { mutableStateOf(false) }
    var walletError by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    var walletOpen by remember { mutableStateOf(false) }
    var profileOpen by remember { mutableStateOf(false) }
    if (profileOpen && session.role == "PLAYER") {
        ProfileScreen(user = session.user, onBack = { profileOpen = false })
        return
    }
    if (walletOpen && session.role == "PLAYER") {
        WalletHub(token = session.token, onBack = { walletOpen = false })
        return
    }

    Column(
        modifier = Modifier.fillMaxSize().background(Color(0xFF050608))
            .verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween, modifier = Modifier.fillMaxWidth()) {
            Column {
                Text("BIGDADDY", color = Gold, fontSize = 24.sp, fontWeight = FontWeight.Black)
                Text(roleTitle(session.role), color = Muted, style = MaterialTheme.typography.labelMedium)
            }
            TextButton(onClick = onLogout) { Text("Sign out") }
        }
        Text("Welcome, ${session.username}", color = Color.White, style = MaterialTheme.typography.titleLarge)
        Card(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(16.dp),
            colors = CardDefaults.cardColors(containerColor = Panel)
        ) {
            Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(if (session.role == "OWNER") "Treasury Wallet" else "Main Wallet", color = Muted)
                Text(
                    wallet?.optString("balance")?.let { "₹$it" } ?: "Balance unavailable",
                    color = Gold, fontSize = 28.sp, fontWeight = FontWeight.Bold
                )
                Text(
                    "Reserved: ₹${wallet?.optString("reservedBalance") ?: "—"}",
                    color = Muted, style = MaterialTheme.typography.bodySmall
                )
                if (!walletError.isNullOrBlank()) Text(walletError!!, color = Color(0xFFFF7777))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Button(
                        enabled = !walletLoading,
                        onClick = {
                            walletLoading = true
                            walletError = null
                            scope.launch {
                                try {
                                    wallet = repository.refreshWallet(session.token)
                                    onSessionUpdate(session.copy(wallet = wallet))
                                } catch (error: Exception) {
                                    walletError = error.message ?: "Wallet refresh failed."
                                } finally {
                                    walletLoading = false
                                }
                            }
                        }
                    ) {
                        if (walletLoading) CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.height(18.dp))
                        else Text("Refresh balance")
                    }
                }
            }
        }
        Text("Your workspace", color = Color.White, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
        roleModules(session.role).forEach { module ->
            Card(
                modifier = Modifier.fillMaxWidth().clickable {
                    if (session.role == "PLAYER" && module.first == "Wallet & Activity") walletOpen = true
                    if (session.role == "PLAYER" && module.first == "Profile") profileOpen = true
                },
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = Panel)
            ) {
                Column(Modifier.padding(horizontal = 16.dp, vertical = 13.dp)) {
                    Text(module.first, color = Color.White, fontWeight = FontWeight.SemiBold)
                    Text(module.second, color = Muted, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        Text(
            "Wallet balance is read from the authenticated backend. No balance is calculated or changed on this device.",
            color = Muted, style = MaterialTheme.typography.bodySmall
        )
    }
}

private fun roleTitle(role: String): String = when (role) {
    "OWNER" -> "Owner Console"
    "SUPER_ADMIN" -> "Super Admin Console"
    "ADMIN" -> "Admin Console"
    "CRICKET_ADMIN" -> "Cricket Admin"
    "FOOTBALL_ADMIN" -> "Football Admin"
    "PLAYER" -> "Player"
    else -> "Account"
}

private fun roleModules(role: String): List<Pair<String, String>> = when (role) {
    "PLAYER" -> listOf(
        "Casino Games" to "Aviator · Dice · Dragon Tiger · Andar Bahar · Roulette",
        "Cricket" to "Live matches and markets",
        "Football" to "Live matches and markets",
        "Wallet & Activity" to "Main wallet, requests and transaction history",
        "Referral" to "Your referral code and commission summary",
        "Profile" to "Account and payment details"
    )
    "OWNER" -> listOf(
        "Games Management" to "Casino engines and game configuration",
        "Cricket Admin Management" to "Create and manage Cricket Admin accounts",
        "Football Admin Management" to "Create and manage Football Admin accounts",
        "Treasury & Reports" to "Supply, treasury and platform reports",
        "Users & Audit" to "Account hierarchy and audit activity"
    )
    "SUPER_ADMIN" -> listOf(
        "Admin Management" to "Create and manage assigned Admin accounts",
        "Wallet & Transfers" to "Role wallet and approved transfers",
        "Reports" to "Assigned network reports"
    )
    "ADMIN" -> listOf(
        "Players" to "Create and manage assigned players",
        "Deposit Requests" to "Review player token requests",
        "Withdrawals" to "Review player withdrawal requests",
        "Profit & Loss" to "Your player network report",
        "Payment Details" to "UPI and QR payment information"
    )
    "CRICKET_ADMIN" -> listOf(
        "Cricket Matches" to "Create matches, squads and fixtures",
        "Live Scoring" to "Toss, innings, ball-by-ball scoring",
        "Markets" to "Manage cricket market odds"
    )
    "FOOTBALL_ADMIN" -> listOf(
        "Football Matches" to "Create matches and manage fixtures",
        "Live Match" to "Update match events and score",
        "Markets" to "Manage football market odds"
    )
    else -> emptyList()
}
