const stepSelect = document.getElementById('stepSelect');
const dimSelect = document.getElementById('dimSelect');
const statusBar = document.getElementById('statusBar');

const ACTION_UUID = 'com.d200x.brightness.dial';

let ws = null;
let contextInfo = {
  port: null,
  uuid: ACTION_UUID,
  actionid: null,
  key: null
};

function setStatus(text) {
  if (statusBar) statusBar.textContent = text;
}

function applySettingsToUI(param) {
  if (!param || typeof param !== 'object') return;
  if (param.step !== undefined) {
    stepSelect.value = String(param.step);
  }
  if (param.dimLevel !== undefined) {
    dimSelect.value = String(param.dimLevel);
  }
}

function saveSettings() {
  const payload = {
    step: parseInt(stepSelect.value, 10) || 5,
    dimLevel: parseInt(dimSelect.value, 10) || 15
  };

  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({
      uuid: contextInfo.uuid || ACTION_UUID,
      cmd: 'paramfromplugin',
      actionid: contextInfo.actionid,
      key: contextInfo.key,
      param: payload
    }));
    setStatus('Configuração salva ✓');
    setTimeout(() => setStatus('Pronto'), 1500);
  } else {
    setStatus('Desconectado do Ulanzi Studio');
  }
}

function connectWebSocket(host, port) {
  if (!port) return;
  ws = new WebSocket(`ws://${host || '127.0.0.1'}:${port}`);

  ws.onopen = () => {
    setStatus('Conectado');
    ws.send(JSON.stringify({
      uuid: contextInfo.uuid || ACTION_UUID,
      cmd: 'connected',
      code: 0,
      actionid: contextInfo.actionid,
      key: contextInfo.key
    }));
  };

  ws.onmessage = (evt) => {
    try {
      const msg = JSON.parse(evt.data);
      if (msg.actionid) contextInfo.actionid = msg.actionid;
      if (msg.key !== undefined) contextInfo.key = msg.key;

      if (msg.cmd === 'paramfromapp' || msg.cmd === 'add' || msg.cmd === 'setactive') {
        applySettingsToUI(msg.param);
      }
    } catch {}
  };

  ws.onclose = () => setStatus('Conexão encerrada');
}

// Inicialização via query string do Ulanzi Studio
(function init() {
  const params = new URLSearchParams(window.location.search);
  const port = params.get('port');
  const host = params.get('host') || '127.0.0.1';
  const uuid = params.get('uuid');
  const actionid = params.get('actionid');
  const key = params.get('key');

  if (uuid) contextInfo.uuid = uuid;
  if (actionid) contextInfo.actionid = actionid;
  if (key !== null) contextInfo.key = key;

  stepSelect.addEventListener('change', saveSettings);
  dimSelect.addEventListener('change', saveSettings);

  if (port) {
    connectWebSocket(host, port);
  }
})();

// Hook padrão de compatibilidade caso o Ulanzi Studio injete parâmetros via função global
window.connectUlanziSocket = function (port, uuid, actionid, key, param) {
  contextInfo = { port, uuid: uuid || ACTION_UUID, actionid, key };
  applySettingsToUI(param);
  connectWebSocket('127.0.0.1', port);
};
