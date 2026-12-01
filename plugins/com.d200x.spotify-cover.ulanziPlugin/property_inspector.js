const pollSelect = document.getElementById('pollSelect');
const showTitleSelect = document.getElementById('showTitleSelect');
const volumeStepSelect = document.getElementById('volumeStepSelect');
const volumeHoldStepSelect = document.getElementById('volumeHoldStepSelect');
const volumeClickSelect = document.getElementById('volumeClickSelect');
const seekStepSelect = document.getElementById('seekStepSelect');
const seekHoldStepSelect = document.getElementById('seekHoldStepSelect');
const seekClickSelect = document.getElementById('seekClickSelect');
const shortcutTypeSelect = document.getElementById('shortcutTypeSelect');
const shortcutUriInput = document.getElementById('shortcutUriInput');
const clientIdInput = document.getElementById('clientIdInput');
const clientSecretInput = document.getElementById('clientSecretInput');
const authBtn = document.getElementById('authBtn');
const statusBar = document.getElementById('statusBar');

const DEFAULT_ACTION_UUID = 'com.d200x.spotify-cover.key';

let ws = null;
let contextInfo = {
  port: null,
  uuid: DEFAULT_ACTION_UUID,
  actionid: null,
  key: null
};

function setStatus(text) {
  if (statusBar) statusBar.textContent = text;
}

function updateVisibleSections(actionUuid) {
  const target = actionUuid || DEFAULT_ACTION_UUID;
  document.querySelectorAll('[data-actions]').forEach((el) => {
    const allowed = el.getAttribute('data-actions').split(',').map((s) => s.trim());
    el.classList.toggle('hidden', !allowed.includes(target));
  });
}

function applySettingsToUI(param) {
  if (!param || typeof param !== 'object') return;
  if (param.pollMs !== undefined) pollSelect.value = String(param.pollMs);
  if (param.showTitle !== undefined) showTitleSelect.value = String(Boolean(param.showTitle));
  if (param.volumeStep !== undefined) volumeStepSelect.value = String(param.volumeStep);
  if (param.volumeHoldStep !== undefined) volumeHoldStepSelect.value = String(param.volumeHoldStep);
  if (param.volumeClickAction !== undefined) volumeClickSelect.value = String(param.volumeClickAction);
  if (param.seekStepSec !== undefined) seekStepSelect.value = String(param.seekStepSec);
  if (param.seekHoldStepSec !== undefined) seekHoldStepSelect.value = String(param.seekHoldStepSec);
  if (param.seekClickAction !== undefined) seekClickSelect.value = String(param.seekClickAction);
  if (param.shortcutType !== undefined) shortcutTypeSelect.value = String(param.shortcutType);
  if (param.shortcutUri !== undefined) shortcutUriInput.value = String(param.shortcutUri);
}

function sendParam(extra = {}) {
  const payload = {
    pollMs: parseInt(pollSelect.value, 10) || 3000,
    showTitle: showTitleSelect.value === 'true',
    volumeStep: parseInt(volumeStepSelect.value, 10) || 5,
    volumeHoldStep: parseInt(volumeHoldStepSelect.value, 10) || 10,
    volumeClickAction: volumeClickSelect.value || 'mute',
    seekStepSec: parseInt(seekStepSelect.value, 10) || 5,
    seekHoldStepSec: parseInt(seekHoldStepSelect.value, 10) || 10,
    seekClickAction: seekClickSelect.value || 'playpause',
    shortcutType: shortcutTypeSelect.value || 'liked',
    shortcutUri: shortcutUriInput.value.trim(),
    ...extra
  };

  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({
      uuid: contextInfo.uuid || DEFAULT_ACTION_UUID,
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
      uuid: contextInfo.uuid || DEFAULT_ACTION_UUID,
      cmd: 'connected',
      code: 0,
      actionid: contextInfo.actionid,
      key: contextInfo.key
    }));
  };

  ws.onmessage = (evt) => {
    try {
      const msg = JSON.parse(evt.data);
      if (msg.uuid) {
        contextInfo.uuid = msg.uuid;
        updateVisibleSections(msg.uuid);
      }
      if (msg.actionid) contextInfo.actionid = msg.actionid;
      if (msg.key !== undefined) contextInfo.key = msg.key;

      if (msg.cmd === 'paramfromapp' || msg.cmd === 'add' || msg.cmd === 'setactive') {
        applySettingsToUI(msg.param);
      }
    } catch {}
  };

  ws.onclose = () => setStatus('Conexão encerrada');
}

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

  updateVisibleSections(contextInfo.uuid);

  [
    pollSelect,
    showTitleSelect,
    volumeStepSelect,
    volumeHoldStepSelect,
    volumeClickSelect,
    seekStepSelect,
    seekHoldStepSelect,
    seekClickSelect,
    shortcutTypeSelect
  ].forEach((el) => el.addEventListener('change', () => sendParam()));
  shortcutUriInput.addEventListener('change', () => sendParam());
  shortcutUriInput.addEventListener('blur', () => sendParam());

  authBtn.addEventListener('click', () => {
    const clientId = clientIdInput.value.trim();
    const clientSecret = clientSecretInput.value.trim();
    if ((clientId && !clientSecret) || (!clientId && clientSecret)) {
      setStatus('Preencha ambos os campos ou deixe ambos vazios');
      return;
    }
    setStatus('Abrindo navegador para login...');
    sendParam({
      oauthClientId: clientId,
      oauthClientSecret: clientSecret,
      oauthNonce: String(Date.now())
    });
    setTimeout(() => sendParam(), 300);
  });

  if (port) {
    connectWebSocket(host, port);
  }
})();

window.connectUlanziSocket = function (port, uuid, actionid, key, param) {
  contextInfo = { port, uuid: uuid || DEFAULT_ACTION_UUID, actionid, key };
  updateVisibleSections(contextInfo.uuid);
  applySettingsToUI(param);
  connectWebSocket('127.0.0.1', port);
};
