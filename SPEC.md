# SPEC.md — Blueprint Genérico de Desenvolvimento de Plugins Ulanzi D200X

## 1. Ambiente, Hardware e Diretórios Oficiais
- **Hardware Alvo:** Ulanzi Creative Deck D200X (14 teclas LCD 196x196px, 3 encoders/dials rotativos com push, 2 teclas de página, visor de status).
- **Sistema Operacional:** Microsoft Windows 11 (x64).
- **Diretório Base de Desenvolvimento:** `C:\Users\Segurança\Documents\AAAAA\D200X`
- **Diretório Ativo de Plugins do Ulanzi Studio (Windows):**
  - `C:\Users\Segurança\AppData\Roaming\Ulanzi\UlanziDeck\Plugins\` (ou `%APPDATA%\Ulanzi\UlanziDeck\Plugins\`)
  - *Nota crítica:* O diretório `%APPDATA%\Ulanzi\UlanziStudio\Plugins\` NÃO é lido pelo software ativo. Sempre vincular via Junction (`New-Item -ItemType Junction`) dentro de `UlanziDeck\Plugins\`.
- **Portabilidade:** Plugins autocontidos (com `node_modules` embutido) podem ser copiados diretamente para `%APPDATA%\Ulanzi\UlanziDeck\Plugins\` em qualquer outro computador Windows sem necessidade de instalar Node.js globalmente.

---

## 2. Estrutura Padrão de Qualquer Novo Plugin

    C:\Users\Segurança\Documents\AAAAA\D200X\
    ├── SPEC.md                                        # Este blueprint mestre
    └── plugins\
        └── com.d200x.<nome-do-plugin>.ulanziPlugin\   # Sufixo .ulanziPlugin obrigatório
            ├── manifest.json                          # Schema nativo Ulanzi (Type: JavaScript)
            ├── package.json                           # Dependências locais (ws)
            ├── plugin.js                              # Backend Node.js (WebSocket client + lógica)
            ├── <moduloHardwareOuServico>.js           # Camada isolada de OS/API/Hardware
            ├── property_inspector.html                # UI de configuração no painel inferior do Studio
            ├── property_inspector.js                  # Sincronização PI <-> Studio <-> Plugin
            └── assets\
                ├── icon-plugin.png                    # Ícone da categoria/plugin (256x256 px)
                └── icon-action.png                    # Ícone da tecla ou dial (196x196 px)

---

## 3. Regras Técnicas Absorvidas (Protocolo Nativo Ulanzi Studio)

### 3.1. Schema Obrigatório do `manifest.json`
O Ulanzi Studio utiliza schema próprio (incompatível com chaves do Elgato Stream Deck como `SDKVersion` ou `CodePathWin`):
- `"UUID"` obrigatório no nível raiz (`"com.d200x.<plugin>"`) e em cada item de `"Actions"` (`"com.d200x.<plugin>.<acao>"`).
- `"Type": "JavaScript"` e `"CodePath": "plugin.js"` (o runtime do Ulanzi Studio executa o script JS nativamente sem arquivos `.bat`/`.cmd`).
- Extensões `.png` explícitas em todos os caminhos de imagem (`"assets/icone.png"`).
- Para ações destinadas aos **3 dials giratórios**, incluir `"Controllers": ["Encoder"]` e `"Encoder": { "layout": "$UA1" }` (o Ulanzi Studio oculta ações de dial quando a aba direita está filtrada em "Botão"; selecionar a aba **"Botão giratório"**).

### 3.2. Ciclo de Vida WebSocket (`plugin.js`)
- **Inicialização:** O Ulanzi Studio invoca `plugin.js` passando `process.argv[2]` (`host`, ex.: `127.0.0.1`) e `process.argv[3]` (`port`).
- **Handshake:** Ao abrir `ws://${host}:${port}`, enviar imediatamente:
  `{ "uuid": "<PLUGIN_UUID>", "cmd": "connected", "code": 0 }`
- **Eventos Recebidos (`msg.cmd`):**
  - `add`: Instância adicionada/carregada no deck (`actionid`, `key`, `param`).
  - `setactive`: Alternância de página/perfil (responder com `cmd: "setactive", code: 0, active: true` quando `msg.active === true`).
  - `run` / `keydown` / `keyup`: Pressionamento de tecla LCD.
  - `dialrotate`: Giro do encoder (`msg.rotateEvent` = `"right"` | `"hold-right"` | `"left"` | `"hold-left"`).
  - `dialdown` / `dialup`: Clique físico no encoder.
  - `paramfromapp` / `paramfromplugin`: Atualização de configurações vindas do Property Inspector.
  - `clear`: Remoção da instância do deck.
- **Atualização Visual nas Teclas e Dials (`cmd: "state"`):**
  Enviar `{ "uuid": "<PLUGIN_UUID>", "cmd": "state", "param": { "statelist": [ { "uuid": "<ACTION_UUID>", "actionid": "...", "key": "...", "type": 2, "path": "assets/icone.png", "showtext": true, "textdata": "Texto" } ] } }`.

### 3.3. Integração com Sistema Operacional (Windows 11)
- **Processo Persistente:** Nunca instanciar um novo processo `powershell.exe` a cada evento de giro/toque (gera latência de 300–500ms). Manter um único processo filho persistente comunicado via `stdin`/`stdout` pipes.
- **Throttling de Encoder:** Giros rápidos disparam dezenas de eventos `dialrotate` por segundo. Atualizar o display (`cmd: "state"`) imediatamente, mas aplicar *throttle* de `35ms–50ms` na execução do comando de sistema/hardware.
- **Limitações de Hardware Documentadas:**
  - Monitores antigos conectados via adaptador passivo HDMI/DVI não suportam DDC/CI; priorizar WMI (`root/wmi`) para telas internas de notebook ou fallback via GPU.
  - Ao reiniciar o Ulanzi Studio durante testes, encerrar completamente o processo na bandeja do sistema (System Tray) antes de reabrir.

---

## 4. Pipeline Padrão de Criação de Novos Plugins (4 Fases)

1. **Fase 1 — Scaffold & Vínculo:** Criar pasta `plugins\com.d200x.<nome>.ulanziPlugin\`, gerar `package.json` (`ws`), gerar ícones PNG via .NET `System.Drawing` e criar a junção em `%APPDATA%\Ulanzi\UlanziDeck\Plugins\`.
2. **Fase 2 — Módulo Isolado de Domínio:** Implementar e validar via terminal (`node <modulo>.js --test`) a integração pura com Windows/APIs/Rede antes de acoplar ao deck.
3. **Fase 3 — Ponte WebSocket (`manifest.json` + `plugin.js`):** Conectar os eventos do D200X (`run`, `dialrotate`, `dialdown`) ao módulo da Fase 2 e renderizar feedback visual dinâmico.
4. **Fase 4 — Property Inspector (`property_inspector.html` + `.js`):** Criar formulário dark-mode vinculado via `PropertyInspectorPath` enviando `cmd: "paramfromplugin"` para persistir configurações sem editar código.

---

## 5. Inventário de Ferramentas do Ecossistema

- **[Concluído] Tool 01 (`com.d200x.brightness.ulanziPlugin`):** Controlador nativo de luminosidade da tela principal do notebook via Backlight WMI no dial rotativo, com alternância de modo noturno no clique e Property Inspector configurável.
- **[Backlog] Tool 02:** Mixer de Volume por Aplicativo Ativo (controle individual de volume de processos Windows via dial).
- **[Backlog] Tool 03:** Monitor de Telemetria de Sistema / Rede em tempo real nas teclas LCD.
- **[Backlog] Tool 04:** Disparador de Webhooks, Snippets de Clipboard e Automação de Layout de Janelas.
