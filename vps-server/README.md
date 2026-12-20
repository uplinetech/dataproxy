# DataProxy VPS Control Panel

Painel leve (Node.js puro, zero dependências) para controlar celulares Android com o **DataProxy**:
- Status online/offline, operadora, IP público e bateria
- Geração automática de credenciais e links **SOCKS5 (`socks5h://`)** e **HTTP (`http://`)**
- Rotação remota de IP via **Modo Avião** (`POST /api/devices/:id/rotate`)
- Link direto para download/atualização do APK

## Subir na VPS Linux (Docker)

```bash
cd vps-server
docker compose up -d --build
```

Acesse: `http://SEU_IP_DA_VPS:3000`
