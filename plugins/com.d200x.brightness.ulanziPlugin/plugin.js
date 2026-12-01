const WebSocket = require('ws');
const BrightnessController = require('./brightnessController');

const PLUGIN_UUID = 'com.d200x.brightness';
const ACTION_UUID = 'com.d200x.brightness.dial';

const host = process.argv[2] || '127.0.0.1';
const port = process.argv[3];

if (!port) {
  console.error('Uso esperado via Ulanzi Studio: node plugin.js <host> <port>');
  process.exit(1);
}

const controller = new BrightnessController();
const activeInstances = new Map(); // `${actionid}_${key}` -> { actionid, key, step, dimLevel, previousBrightness }
let ws = null;

function sendWS(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function updateDialState(actionid, key, brightness) {
  const isDimmed = brightness <= 20;
  sendWS({
    uuid: PLUGIN_UUID,
    cmd: 'state',
    param: {
      statelist: [
        {
          uuid: ACTION_UUID,
          actionid,
          key,
          type: 2,
          path: isDimmed ? 'assets/icon-dial-muted.png' : 'assets/icon-dial-sun.png',
          showtext: true,
          textdata: `${brightness}%`
        }
      ]
    }
  });
}

async function start() {
  await controller.init();

  ws = new WebSocket(`ws://${host}:${port}`);

  ws.on('open', () => {
    sendWS({
      uuid: PLUGIN_UUID,
      cmd: 'connected',
      code: 0
    });
  });

  ws.on('message', async (rawData) => {
    let msg;
    try {
      msg = JSON.parse(rawData.toString('utf8'));
    } catch {
      return;
    }

    const { uuid, cmd, actionid, key, param = {}, rotateEvent, active } = msg;
    if (uuid !== ACTION_UUID) return;

    const instanceKey = `${actionid}_${key}`;

    switch (cmd) {
      case 'add': {
        activeInstances.set(instanceKey, {
          actionid,
          key,
          step: parseInt(param.step, 10) || 5,
          dimLevel: parseInt(param.dimLevel, 10) || 15,
          previousBrightness: null
        });

        await controller.refreshMonitors();
        const mons = controller.getMonitors();
        const current = mons.length > 0 ? mons[0].brightness : 50;
        updateDialState(actionid, key, current);
        break;
      }

      case 'setactive': {
        if (active === true) {
          sendWS({
            uuid: ACTION_UUID,
            cmd: 'setactive',
            code: 0,
            active: true,
            key,
            actionid
          });
          const mons = controller.getMonitors();
          const current = mons.length > 0 ? mons[0].brightness : 50;
          updateDialState(actionid, key, current);
        }
        break;
      }

      case 'clear': {
        activeInstances.delete(instanceKey);
        break;
      }

      case 'paramfromapp':
      case 'paramfromplugin': {
        const state = activeInstances.get(instanceKey) || { actionid, key, previousBrightness: null };
        activeInstances.set(instanceKey, {
          ...state,
          step: parseInt(param.step, 10) || 5,
          dimLevel: parseInt(param.dimLevel, 10) || 15
        });
        break;
      }

      case 'dialrotate': {
        const state = activeInstances.get(instanceKey) || {
          actionid,
          key,
          step: parseInt(param.step, 10) || 5,
          dimLevel: parseInt(param.dimLevel, 10) || 15,
          previousBrightness: null
        };
        activeInstances.set(instanceKey, state);

        const isRight = rotateEvent === 'right' || rotateEvent === 'hold-right';
        const delta = isRight ? state.step : -state.step;
        const nextVal = controller.stepBrightness(delta);

        if (nextVal !== null) {
          state.previousBrightness = null;
          updateDialState(actionid, key, nextVal);
        }
        break;
      }

      case 'dialdown': {
        const state = activeInstances.get(instanceKey) || {
          actionid,
          key,
          step: parseInt(param.step, 10) || 5,
          dimLevel: parseInt(param.dimLevel, 10) || 15,
          previousBrightness: null
        };
        activeInstances.set(instanceKey, state);

        const mons = controller.getMonitors();
        if (mons.length === 0) break;

        const current = mons[0].brightness;
        let target;

        if (state.previousBrightness !== null && current <= state.dimLevel + 2) {
          target = state.previousBrightness;
          state.previousBrightness = null;
        } else {
          state.previousBrightness = current;
          target = state.dimLevel;
        }

        const applied = controller.setBrightness(target);
        if (applied !== null) {
          updateDialState(actionid, key, applied);
        }
        break;
      }
    }
  });

  ws.on('close', () => {
    controller.dispose();
    process.exit(0);
  });

  ws.on('error', () => {
    controller.dispose();
  });
}

process.on('SIGINT', () => {
  controller.dispose();
  process.exit(0);
});

process.on('SIGTERM', () => {
  controller.dispose();
  process.exit(0);
});

start();
