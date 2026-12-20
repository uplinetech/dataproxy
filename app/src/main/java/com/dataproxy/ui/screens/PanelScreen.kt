package com.dataproxy.ui.screens

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.widget.Toast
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
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dataproxy.network.PanelClient
import com.dataproxy.rotation.IpRotator
import com.dataproxy.ui.theme.Accent
import com.dataproxy.ui.theme.Ink
import com.dataproxy.ui.theme.SurfaceLow
import com.dataproxy.ui.theme.TextMuted
import com.dataproxy.ui.theme.TextPrimary
import com.dataproxy.ui.theme.TextSecondary
import com.dataproxy.ui.theme.Warning
import com.dataproxy.util.AutoUpdater
import kotlinx.coroutines.launch

@Composable
fun PanelScreen(
    onToggleProxy: () -> Unit,
    onAllowNotif: () -> Unit,
    onAllowBatt: () -> Unit,
    onOpenLegacyHome: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var session by remember { mutableStateOf(PanelClient.getSavedSession(context)) }
    var email by remember { mutableStateOf(session?.email ?: "") }
    var password by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(false) }
    var statusMsg by remember { mutableStateOf("") }

    fun copy(label: String, value: String) {
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        cm.setPrimaryClip(ClipData.newPlainText(label, value))
        Toast.makeText(context, "$label copiado!", Toast.LENGTH_SHORT).show()
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Ink)
            .verticalScroll(rememberScrollState())
            .padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Text(
            text = "DataProxy 5G",
            color = Accent,
            fontSize = 24.sp,
            fontWeight = FontWeight.Bold,
        )
        Text(
            text = "Proxy Móvel SOCKS5 + HTTP com rotação de IP",
            color = TextSecondary,
            fontSize = 13.sp,
        )

        if (session == null) {
            Card(
                colors = CardDefaults.cardColors(containerColor = SurfaceLow),
                shape = RoundedCornerShape(16.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("Entrar na sua conta", color = TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
                    Text(
                        "Faça login com email e senha para registrar este celular no dashboard da VPS.",
                        color = TextMuted,
                        fontSize = 12.sp,
                    )
                    OutlinedTextField(
                        value = email,
                        onValueChange = { email = it },
                        label = { Text("Email") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = password,
                        onValueChange = { password = it },
                        label = { Text("Senha") },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    if (statusMsg.isNotBlank()) {
                        Text(statusMsg, color = Warning, fontSize = 12.sp)
                    }
                    Button(
                        onClick = {
                            if (email.isBlank() || password.isBlank()) {
                                statusMsg = "Preencha email e senha"
                                return@Button
                            }
                            loading = true
                            statusMsg = ""
                            scope.launch {
                                val res = PanelClient.loginAndRegister(context, email, password)
                                loading = false
                                res.onSuccess {
                                    session = it
                                    statusMsg = "Conectado ao dashboard!"
                                }.onFailure {
                                    statusMsg = it.message ?: "Erro ao conectar"
                                }
                            }
                        },
                        enabled = !loading,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        if (loading) {
                            CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.padding(end = 8.dp))
                        }
                        Text("Entrar e Registrar Celular")
                    }
                }
            }
        } else {
            val s = session!!
            Card(
                colors = CardDefaults.cardColors(containerColor = SurfaceLow),
                shape = RoundedCornerShape(16.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column {
                            Text("Sessão ativa", color = Accent, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                            Text(s.email, color = TextSecondary, fontSize = 12.sp)
                        }
                        TextButton(onClick = {
                            PanelClient.clearSession(context)
                            session = null
                            password = ""
                        }) {
                            Text("Sair", color = Warning)
                        }
                    }

                    LinkBox("SOCKS5", s.socks5Url) { copy("SOCKS5", s.socks5Url) }
                    LinkBox("HTTP / HTTPS", s.httpUrl) { copy("HTTP", s.httpUrl) }
                    LinkBox("URL de Rotação", s.rotateUrl) { copy("URL de Rotação", s.rotateUrl) }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Button(onClick = onToggleProxy, modifier = Modifier.weight(1f)) {
                            Text("Ligar / Parar")
                        }
                        Button(
                            onClick = {
                                scope.launch {
                                    statusMsg = "Rotacionando IP..."
                                    val r = IpRotator.rotate(context)
                                    statusMsg = r.message
                                }
                            },
                            colors = ButtonDefaults.buttonColors(containerColor = Warning),
                            modifier = Modifier.weight(1f),
                        ) {
                            Text("Rotacionar IP")
                        }
                    }
                    if (statusMsg.isNotBlank()) {
                        Text(statusMsg, color = TextSecondary, fontSize = 12.sp)
                    }
                }
            }
        }

        // Permissões essenciais
        Card(
            colors = CardDefaults.cardColors(containerColor = SurfaceLow),
            shape = RoundedCornerShape(16.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Permissões Essenciais", color = TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                OutlinedButton(
                    onClick = {
                        runCatching {
                            context.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text("1. Ativar Acessibilidade / Assistente (Modo Avião)")
                }
                OutlinedButton(onClick = onAllowNotif, modifier = Modifier.fillMaxWidth()) {
                    Text("2. Ativar Notificações do App")
                }
                OutlinedButton(onClick = onAllowBatt, modifier = Modifier.fillMaxWidth()) {
                    Text("3. Desativar Limitações de Bateria")
                }
            }
        }

        // Atualização automática e painel clássico
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            OutlinedButton(
                onClick = {
                    scope.launch {
                        statusMsg = "Verificando atualização..."
                        val info = AutoUpdater.checkForUpdate(context)
                        if (info == null) {
                            statusMsg = "Você já está na versão mais recente!"
                        } else {
                            statusMsg = "Baixando versão ${info.versionName}..."
                            val ok = AutoUpdater.downloadAndInstall(context, info)
                            statusMsg = if (ok) "Instalador aberto!" else "Falha ao baixar atualização"
                        }
                    }
                },
                modifier = Modifier.weight(1f),
            ) {
                Text("Atualizar App")
            }
            OutlinedButton(onClick = onOpenLegacyHome, modifier = Modifier.weight(1f)) {
                Text("Config. Proxy")
            }
        }
        Spacer(Modifier.height(12.dp))
    }
}

@Composable
private fun LinkBox(label: String, value: String, onCopy: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(Ink, RoundedCornerShape(10.dp))
            .padding(10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(label, color = TextMuted, fontSize = 11.sp, fontWeight = FontWeight.Bold)
            TextButton(onClick = onCopy) {
                Text("Copiar", color = Accent, fontSize = 11.sp)
            }
        }
        Text(
            text = value,
            color = TextPrimary,
            fontFamily = FontFamily.Monospace,
            fontSize = 12.sp,
        )
    }
}
