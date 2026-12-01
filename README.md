# Ulanzi D200X Plugins

Coleção de plugins nativos em Node.js (WebSocket) para o **Ulanzi Creative Deck D200X** no **Ulanzi Studio** (Windows 11 x64), seguindo a arquitetura definida em [SPEC.md](SPEC.md).

---

## Plugins Disponíveis

### 1. D200X Screen Brightness (`plugins/com.d200x.brightness.ulanziPlugin`)
Controlador nativo de luminosidade da tela principal do notebook via Backlight WMI (`root/wmi`).

- **Brilho da Tela (Dial)** (`com.d200x.brightness.dial`):
  - **Giro do dial:** aumenta ou reduz o brilho conforme o passo configurado (`1%`, `2%`, `5%`, `10%`, `15%`).
  - **Clique no dial:** alterna para o nível de **Modo Noturno** configurado (`0%` a `30%`) e restaura ao clicar novamente.
  - **Visor:** exibe o percentual atual e alterna ícone entre brilho normal e reduzido.

---

### 2. Spotify - D200X - by Luparele (`plugins/com.d200x.spotify-cover.ulanziPlugin`)
Suíte completa de integração com a **Spotify Web API** para teclas LCD (196×196 px) e dials rotativos do D200X, com polling centralizado em `GET /v1/me/player` e cache local de imagens convertidas para PNG.

#### Teclas LCD
| Ação | UUID | Funcionalidade |
| --- | --- | --- |
| **Spotify Album Cover** | `com.d200x.spotify-cover.key` | Exibe a capa do álbum em reprodução (196×196 PNG), escurece com ícone `⏸` quando pausado e alterna **Play/Pause** ao clicar. |
| **Spotify Capa da Playlist** | `com.d200x.spotify-cover.playlist` | Exibe a capa da playlist atual (quando aplicável) e alterna **Play/Pause** ao clicar. |
| **Spotify Curtir Música** | `com.d200x.spotify-cover.like` | Sincroniza se a faixa atual está salva (`GET /v1/me/library/contains`) e alterna curtida/descurtida ao clicar. |
| **Spotify Tempo / Contador** | `com.d200x.spotify-cover.timer` | Renderiza em PNG 196×196 o nome da música com rolagem (*marquee*), tempo decorrido e duração total. |
| **Spotify Faixa Anterior** | `com.d200x.spotify-cover.previous` | Volta para a faixa anterior. |
| **Spotify Próxima Faixa** | `com.d200x.spotify-cover.next` | Avança para a próxima faixa. |
| **Spotify Aleatório (Shuffle)** | `com.d200x.spotify-cover.shuffle` | Alterna o modo aleatório ligado/desligado. |
| **Spotify Repetir** | `com.d200x.spotify-cover.repeat` | Alterna ciclicamente entre **Desligado**, **Repetir Tudo** (`context`) e **Repetir 1** (`track`). |
| **Spotify Dispositivo** | `com.d200x.spotify-cover.device` | Exibe o dispositivo ativo (`Computer`, `Smartphone`, `Speaker`, `TV`) e alterna entre os aparelhos disponíveis com 1 toque. |
| **Spotify A Seguir (Fila)** | `com.d200x.spotify-cover.nextup` | Exibe a capa da próxima música da fila com selo `NEXT` e pula para ela ao clicar. |
| **Spotify Atalho Playlist** | `com.d200x.spotify-cover.shortcut` | Atalho fixo configurável para **Músicas Curtidas** ou qualquer **Playlist/Álbum** via link/URI do Spotify. |

#### Dials Rotativos (`Encoder`)
| Ação | UUID | Funcionalidade |
| --- | --- | --- |
| **Spotify Seek / Tempo (Dial)** | `com.d200x.spotify-cover.seek` | Gira para avançar/retroceder na faixa com passo normal e rápido configuráveis; clique configurável (`Play/Pause`, `Sincronizar` ou `Nenhuma`). |
| **Spotify Volume (Dial)** | `com.d200x.spotify-cover.volume` | Gira para ajustar o volume do Spotify com passo normal e rápido configuráveis; clique configurável (`Alternar Mudo`, `Play/Pause` ou `Nenhuma`). |

---

## Instalação e Configuração

1. **Instalar dependências** em cada pasta de plugin:
   ```powershell
   cd plugins\com.d200x.brightness.ulanziPlugin
   npm install

   cd ..\com.d200x.spotify-cover.ulanziPlugin
   npm install
   ```

2. **Vincular ao Ulanzi Studio** via Junction em `%APPDATA%\Ulanzi\UlanziDeck\Plugins\`:
   ```powershell
   New-Item -ItemType Junction -Path "$env:APPDATA\Ulanzi\UlanziDeck\Plugins\com.d200x.brightness.ulanziPlugin" -Target "$PWD\plugins\com.d200x.brightness.ulanziPlugin"
   New-Item -ItemType Junction -Path "$env:APPDATA\Ulanzi\UlanziDeck\Plugins\com.d200x.spotify-cover.ulanziPlugin" -Target "$PWD\plugins\com.d200x.spotify-cover.ulanziPlugin"
   ```

3. **Configurar a API do Spotify (para o plugin do Spotify):**
   - Crie um aplicativo no [Spotify Developer Dashboard](https://developer.spotify.com/dashboard).
   - Adicione `http://127.0.0.1:27123/callback` nas **Redirect URIs**.
   - No Property Inspector de qualquer botão principal do plugin no Ulanzi Studio, informe o **Client ID** e **Client Secret** e clique em **Conectar / Reautorizar Spotify**.
   - As credenciais e tokens locais ficam salvos em `spotify-config.json` e `spotify-auth.json` (ignorados pelo `.gitignore`).

4. **Reiniciar o Ulanzi Studio** completamente pela bandeja do sistema (System Tray) para carregar os plugins na categoria **D200X Tools**.
