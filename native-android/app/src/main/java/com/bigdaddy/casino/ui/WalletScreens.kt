package com.bigdaddy.casino.ui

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
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.bigdaddy.casino.data.ApiClient
import com.bigdaddy.casino.data.WalletRepository
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

private val WalletGold = Color(0xFFF4C45E)
private val WalletPanel = Color(0xFF15171C)
private val WalletMuted = Color(0xFFA1A1AA)

@Composable
fun WalletHub(token: String, onBack: () -> Unit) {
    val repo = remember { WalletRepository(ApiClient()) }
    val scope = rememberCoroutineScope()
    var balance by remember { mutableStateOf("—") }
    var reserved by remember { mutableStateOf("—") }
    var ledger by remember { mutableStateOf(JSONArray()) }
    var deposits by remember { mutableStateOf(JSONArray()) }
    var withdrawals by remember { mutableStateOf(JSONArray()) }
    var tab by remember { mutableStateOf("wallet") }
    var amount by remember { mutableStateOf("") }
    var upiId by remember { mutableStateOf("") }
    var upiNumber by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var message by remember { mutableStateOf<String?>(null) }

    fun refresh() {
        busy = true
        error = null
        scope.launch {
            try {
                val wallet = repo.getWallet(token)
                balance = wallet.balance
                reserved = wallet.reservedBalance
                ledger = repo.getLedger(token)
                deposits = repo.getTokenRequests(token)
                withdrawals = repo.getWithdrawals(token)
            } catch (e: Exception) {
                error = e.message ?: "Unable to load wallet."
            } finally { busy = false }
        }
    }
    LaunchedEffect(token) { refresh() }

    Surface(Modifier.fillMaxSize(), color = Color(0xFF050608)) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(9.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("MAIN WALLET", color = WalletGold, fontWeight = FontWeight.Black, fontSize = 20.sp)
                TextButton(onClick = onBack) { Text("Back") }
            }
            Card(colors = CardDefaults.cardColors(containerColor = WalletPanel), shape = RoundedCornerShape(14.dp)) {
                Column(Modifier.fillMaxWidth().padding(15.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("Available balance", color = WalletMuted)
                    Text("₹$balance", color = WalletGold, fontSize = 27.sp, fontWeight = FontWeight.Bold)
                    Text("Reserved / escrow: ₹$reserved", color = WalletMuted)
                    TextButton(onClick = { refresh() }, enabled = !busy) { Text("Refresh wallet") }
                }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
                listOf("wallet" to "Wallet", "deposit" to "Deposit", "withdraw" to "Withdraw", "activity" to "Activity").forEach { (key, label) ->
                    TextButton(onClick = { tab = key; error = null; message = null }) {
                        Text(label, color = if (tab == key) WalletGold else Color.White)
                    }
                }
            }
            if (busy) CircularProgressIndicator(color = WalletGold)
            error?.let { Text(it, color = Color(0xFFFF7777)) }
            message?.let { Text(it, color = Color(0xFF7CE0A0)) }
            when (tab) {
                "wallet" -> {
                    Text("Your Main Wallet is used for casino and cricket activity.", color = Color.White)
                    Text("Deposit requests: ${deposits.length()} · Withdrawal requests: ${withdrawals.length()}", color = WalletMuted)
                }
                "deposit" -> {
                    Text("Request tokens", color = Color.White, fontWeight = FontWeight.SemiBold)
                    Text("Whole-number amount. Your responsible parent reviews the request.", color = WalletMuted)
                    OutlinedTextField(amount, { amount = it }, label = { Text("Amount (whole tokens)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(note, { note = it }, label = { Text("Note (optional)") }, modifier = Modifier.fillMaxWidth())
                    Button(enabled = !busy && amount.matches(Regex("^[1-9][0-9]*$")), onClick = {
                        busy = true; error = null; message = null
                        scope.launch {
                            try {
                                val response = repo.createTokenRequest(token, amount, note)
                                message = response.optString("message", "Deposit request submitted.")
                                amount = ""; note = ""; deposits = repo.getTokenRequests(token)
                            } catch (e: Exception) { error = e.message ?: "Deposit request failed." }
                            finally { busy = false }
                        }
                    }) { Text("Submit deposit request") }
                }
                "withdraw" -> {
                    Text("Withdrawal request", color = Color.White, fontWeight = FontWeight.SemiBold)
                    Text("The requested amount is locked in escrow until the authorized approver decides.", color = WalletMuted)
                    OutlinedTextField(amount, { amount = it }, label = { Text("Amount (₹)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal), singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(upiId, { upiId = it }, label = { Text("UPI ID (optional)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(upiNumber, { upiNumber = it }, label = { Text("UPI number (optional)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone), singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(note, { note = it }, label = { Text("Note (optional)") }, modifier = Modifier.fillMaxWidth())
                    Button(enabled = !busy &&
                        amount.matches(Regex("^(?=.*[1-9])(?:0|[1-9][0-9]{0,14})(?:\\.[0-9]{1,2})?$")) &&
                        ((upiId.isBlank() || upiId.matches(Regex("^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32}$"))) && (upiNumber.isBlank() || upiNumber.matches(Regex("^[0-9]{10,15}$"))) && (upiId.isNotBlank() || upiNumber.isNotBlank())), onClick = {
                        busy = true; error = null; message = null
                        scope.launch {
                            try {
                                val response = repo.createWithdrawal(token, amount, upiId, upiNumber, note)
                                message = response.optString("message", "Withdrawal request submitted.")
                                amount = ""; upiId = ""; upiNumber = ""; note = ""
                                val wallet = repo.getWallet(token); balance = wallet.balance; reserved = wallet.reservedBalance
                                withdrawals = repo.getWithdrawals(token)
                            } catch (e: Exception) { error = e.message ?: "Withdrawal request failed." }
                            finally { busy = false }
                        }
                    }) { Text("Submit withdrawal request") }
                }
                else -> {
                    Text("Ledger", color = WalletGold, fontWeight = FontWeight.SemiBold)
                    JsonRows(ledger, "No ledger entries")
                    Text("Deposit requests", color = WalletGold, fontWeight = FontWeight.SemiBold)
                    JsonRows(deposits, "No deposit requests")
                    Text("Withdrawal requests", color = WalletGold, fontWeight = FontWeight.SemiBold)
                    JsonRows(withdrawals, "No withdrawal requests")
                }
            }
            Spacer(Modifier.height(12.dp))
        }
    }
}

@Composable
private fun JsonRows(array: JSONArray, emptyText: String) {
    if (array.length() == 0) Text(emptyText, color = WalletMuted)
    for (index in 0 until array.length()) {
        val item = array.optJSONObject(index) ?: JSONObject()
        Card(colors = CardDefaults.cardColors(containerColor = WalletPanel)) {
            Column(Modifier.fillMaxWidth().padding(10.dp)) {
                Text(item.optString("description", item.optString("type", item.optString("id", "Wallet entry"))), color = Color.White)
                Text("Amount: ${item.optString("amount", "—")} · Status: ${item.optString("status", item.optString("direction", "—"))}",
                    color = WalletMuted, fontSize = 12.sp)
            }
        }
    }
}
