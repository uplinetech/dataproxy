package com.dataproxy.proxy

import android.util.Base64
import android.util.Log
import com.dataproxy.network.CellularNetworkProvider
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * Lightweight HTTP/HTTPS (CONNECT) proxy listener bound to the cellular network.
 *
 * Shares [CellularNetworkProvider], [ConnectionRegistry] and live [AuthConfig]
 * with [Socks5Server] so both SOCKS5 and HTTP clients egress over 4G/5G with
 * consistent traffic accounting and credentials.
 */
class HttpProxyServer(
    val bindAddress: String,
    val port: Int,
    private val cellular: CellularNetworkProvider,
    val registry: ConnectionRegistry,
    private val onFatal: (Throwable) -> Unit = {},
    private val authProvider: () -> AuthConfig = { AuthConfig.Disabled },
    private val maxConnectionsProvider: () -> Int = { Socks5Server.DEFAULT_MAX_CONNECTIONS },
) {
    private var serverSocket: ServerSocket? = null
    private var acceptJob: Job? = null
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val live = AtomicInteger(0)
    private val liveSockets = ConcurrentHashMap.newKeySet<Socket>()

    @Volatile var running: Boolean = false
        private set

    fun start() {
        if (running) return
        val socket = try {
            ServerSocket().apply {
                reuseAddress = true
                bind(InetSocketAddress(InetAddress.getByName(bindAddress), port), BACKLOG)
            }
        } catch (e: IOException) {
            Log.e(TAG, "HTTP proxy bind failed on $bindAddress:$port", e)
            onFatal(e)
            return
        }

        serverSocket = socket
        running = true
        Log.i(TAG, "HTTP proxy listening on ${socket.inetAddress.hostAddress}:${socket.localPort}")

        acceptJob = scope.launch {
            var failures = 0
            try {
                while (running) {
                    val client = try {
                        socket.accept()
                    } catch (e: IOException) {
                        if (!running || socket.isClosed) break
                        if (++failures > MAX_ACCEPT_FAILURES) break
                        delay(50L * failures)
                        continue
                    }
                    failures = 0
                    val cap = maxConnectionsProvider()
                    if (cap > 0 && live.get() >= cap) {
                        runCatching { client.close() }
                        continue
                    }
                    live.incrementAndGet()
                    liveSockets.add(client)
                    scope.launch {
                        try {
                            handleClient(client)
                        } finally {
                            liveSockets.remove(client)
                            live.decrementAndGet()
                            runCatching { client.close() }
                        }
                    }
                }
            } finally {
                Log.i(TAG, "HTTP accept loop exited")
            }
        }
    }

    fun stop() {
        if (!running) return
        running = false
        runCatching { serverSocket?.close() }
        serverSocket = null
        val doomed = liveSockets.toList()
        if (doomed.isNotEmpty()) {
            CoroutineScope(RelayDispatcher + CoroutineExceptionHandler { _, _ -> }).launch {
                doomed.forEach { runCatching { it.close() } }
            }
        }
        acceptJob?.cancel()
        acceptJob = null
        scope.cancel()
        Log.i(TAG, "HTTP proxy stopped")
    }

    private fun handleClient(client: Socket) {
        client.soTimeout = HEADER_TIMEOUT_MS
        val clientIn = BufferedInputStream(client.getInputStream())
        val clientOut = BufferedOutputStream(client.getOutputStream())

        val requestLine = readLineAscii(clientIn) ?: return
        val parts = requestLine.split(' ')
        if (parts.size < 3) {
            sendError(clientOut, "400 Bad Request")
            return
        }
        val method = parts[0].uppercase()
        val target = parts[1]
        val version = parts[2]

        val headers = mutableListOf<String>()
        var proxyAuth: String? = null
        var hostHeader: String? = null
        while (true) {
            val line = readLineAscii(clientIn) ?: return
            if (line.isEmpty()) break
            val colon = line.indexOf(':')
            if (colon > 0) {
                val key = line.substring(0, colon).trim()
                val value = line.substring(colon + 1).trim()
                when {
                    key.equals("Proxy-Authorization", ignoreCase = true) -> proxyAuth = value
                    key.equals("Proxy-Connection", ignoreCase = true) -> continue
                    key.equals("Host", ignoreCase = true) -> hostHeader = value
                }
            }
            headers.add(line)
        }

        val auth = authProvider()
        if (auth.enabled && !isAuthorized(proxyAuth, auth)) {
            val resp = "HTTP/1.1 407 Proxy Authentication Required\r\n" +
                "Proxy-Authenticate: Basic realm=\"DataProxy\"\r\n" +
                "Connection: close\r\n" +
                "Content-Length: 0\r\n\r\n"
            clientOut.write(resp.toByteArray(Charsets.US_ASCII))
            clientOut.flush()
            return
        }

        val net = cellular.currentNetwork()
        if (net == null) {
            sendError(clientOut, "503 Service Unavailable")
            return
        }

        val (host, destPort, rewrittenPath) = parseTarget(method, target, hostHeader) ?: run {
            sendError(clientOut, "400 Bad Request")
            return
        }

        val remote = try {
            val resolved = net.getByName(host)
            val s = net.socketFactory.createSocket()
            s.connect(InetSocketAddress(resolved, destPort), CONNECT_TIMEOUT_MS)
            s
        } catch (e: IOException) {
            sendError(clientOut, "502 Bad Gateway")
            return
        }

        client.soTimeout = 0
        remote.soTimeout = 0

        val connId = registry.open(
            clientIp = client.inetAddress?.hostAddress ?: "unknown",
            destination = "$host:$destPort",
        )

        try {
            val remoteOut = BufferedOutputStream(remote.getOutputStream())
            val remoteIn = BufferedInputStream(remote.getInputStream())

            if (method == "CONNECT") {
                clientOut.write("HTTP/1.1 200 Connection Established\r\n\r\n".toByteArray(Charsets.US_ASCII))
                clientOut.flush()
            } else {
                val sb = StringBuilder()
                sb.append(method).append(' ').append(rewrittenPath).append(' ').append(version).append("\r\n")
                for (h in headers) {
                    if (!h.startsWith("Proxy-Authorization", ignoreCase = true)) {
                        sb.append(h).append("\r\n")
                    }
                }
                sb.append("Connection: close\r\n\r\n")
                remoteOut.write(sb.toString().toByteArray(Charsets.US_ASCII))
                remoteOut.flush()
            }

            val up = scope.launch(RelayDispatcher) {
                relay(clientIn, remoteOut) { registry.addUp(connId, it) }
            }
            relay(remoteIn, clientOut) { registry.addDown(connId, it) }
            runCatching { remote.close() }
            runCatching { client.close() }
            up.cancel()
        } finally {
            registry.close(connId)
            runCatching { remote.close() }
        }
    }

    private fun relay(input: InputStream, output: OutputStream, onBytes: (Long) -> Unit) {
        val buf = ByteArray(16 * 1024)
        try {
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                output.write(buf, 0, n)
                output.flush()
                onBytes(n.toLong())
            }
        } catch (_: IOException) {
            // Normal close on either end.
        }
    }

    private fun isAuthorized(header: String?, auth: AuthConfig): Boolean {
        if (header.isNullOrBlank() || !header.startsWith("Basic ", ignoreCase = true)) return false
        return try {
            val decoded = String(Base64.decode(header.substring(6).trim(), Base64.DEFAULT), Charsets.UTF_8)
            decoded == "${auth.username}:${auth.password}"
        } catch (_: Exception) {
            false
        }
    }

    private data class ParsedTarget(val host: String, val port: Int, val path: String)

    private fun parseTarget(method: String, target: String, hostHeader: String?): ParsedTarget? {
        if (method == "CONNECT") {
            val idx = target.lastIndexOf(':')
            if (idx <= 0) return ParsedTarget(target.trim('[', ']'), 443, "")
            val h = target.substring(0, idx).trim('[', ']')
            val p = target.substring(idx + 1).toIntOrNull() ?: return null
            return ParsedTarget(h, p, "")
        }
        return if (target.startsWith("http://", ignoreCase = true)) {
            val rest = target.substring(7)
            val slash = rest.indexOf('/')
            val authority = if (slash >= 0) rest.substring(0, slash) else rest
            val path = if (slash >= 0) rest.substring(slash) else "/"
            val colon = authority.lastIndexOf(':')
            if (colon > 0) {
                ParsedTarget(authority.substring(0, colon), authority.substring(colon + 1).toIntOrNull() ?: 80, path)
            } else {
                ParsedTarget(authority, 80, path)
            }
        } else if (!hostHeader.isNullOrBlank()) {
            val colon = hostHeader.lastIndexOf(':')
            if (colon > 0) {
                ParsedTarget(hostHeader.substring(0, colon), hostHeader.substring(colon + 1).toIntOrNull() ?: 80, target)
            } else {
                ParsedTarget(hostHeader, 80, target)
            }
        } else {
            null
        }
    }

    private fun readLineAscii(input: InputStream): String? {
        val sb = StringBuilder()
        while (true) {
            val b = input.read()
            if (b == -1) return if (sb.isEmpty()) null else sb.toString()
            if (b == '\n'.code) break
            if (b != '\r'.code) sb.append(b.toChar())
            if (sb.length > MAX_HEADER_LINE) return null
        }
        return sb.toString()
    }

    private fun sendError(out: OutputStream, status: String) {
        runCatching {
            val body = "$status\r\n"
            val resp = "HTTP/1.1 $status\r\nContent-Type: text/plain\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n$body"
            out.write(resp.toByteArray(Charsets.US_ASCII))
            out.flush()
        }
    }

    companion object {
        private const val TAG = "HttpProxyServer"
        private const val BACKLOG = 64
        private const val HEADER_TIMEOUT_MS = 15_000
        private const val CONNECT_TIMEOUT_MS = 15_000
        private const val MAX_HEADER_LINE = 8192
        private const val MAX_ACCEPT_FAILURES = 20
        const val DEFAULT_HTTP_PORT = 8080
    }
}
