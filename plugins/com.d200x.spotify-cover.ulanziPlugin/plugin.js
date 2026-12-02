const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const SpotifyClient = require('./spotifyClient');
const CoverCache = require('./coverCache');

const LOG_FILE = path.join(__dirname, 'plugin.log');
function logMsg(level, msg) {
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 32768) {
      fs.writeFileSync(LOG_FILE, '', 'utf8');
    }
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] [${level}] ${msg}\n`, 'utf8');
  } catch {}
}

const PLUGIN_UUID = 'com.d200x.spotify-cover';
const ACTION_COVER_UUID = 'com.d200x.spotify-cover.key';
const ACTION_PLAYLIST_UUID = 'com.d200x.spotify-cover.playlist';
const ACTION_LIKE_UUID = 'com.d200x.spotify-cover.like';
const ACTION_TIMER_UUID = 'com.d200x.spotify-cover.timer';
const ACTION_PREV_UUID = 'com.d200x.spotify-cover.previous';
const ACTION_NEXT_UUID = 'com.d200x.spotify-cover.next';
const ACTION_SHUFFLE_UUID = 'com.d200x.spotify-cover.shuffle';
const ACTION_REPEAT_UUID = 'com.d200x.spotify-cover.repeat';
const ACTION_DEVICE_UUID = 'com.d200x.spotify-cover.device';
const ACTION_NEXTUP_UUID = 'com.d200x.spotify-cover.nextup';
const ACTION_SHORTCUT_UUID = 'com.d200x.spotify-cover.shortcut';
const ACTION_SEEK_UUID = 'com.d200x.spotify-cover.seek';
const ACTION_VOLUME_UUID = 'com.d200x.spotify-cover.volume';
const SUPPORTED_ACTIONS = new Set([
  ACTION_COVER_UUID,
  ACTION_PLAYLIST_UUID,
  ACTION_LIKE_UUID,
  ACTION_TIMER_UUID,
  ACTION_PREV_UUID,
  ACTION_NEXT_UUID,
  ACTION_SHUFFLE_UUID,
  ACTION_REPEAT_UUID,
  ACTION_DEVICE_UUID,
  ACTION_NEXTUP_UUID,
  ACTION_SHORTCUT_UUID,
  ACTION_SEEK_UUID,
  ACTION_VOLUME_UUID
]);

const host = process.argv[2] || '127.0.0.1';
const port = process.argv[3];

if (!port) {
  console.error('Uso esperado via Ulanzi Studio: node plugin.js <host> <port>');
  process.exit(1);
}

const spotify = new SpotifyClient();
const coverCache = new CoverCache();
const activeInstances = new Map(); // `${uuid}_${actionid}_${key}` -> instance
const playlistCache = new Map(); // playlistId -> { id, name, coverUrl, localCoverPath }
let ws = null;
let pollTimer = null;
let progressTickTimer = null;
let seekDebounceTimer = null;
let volumeDebounceTimer = null;
let isPolling = false;
let pollStartedAt = 0;
let endOfTrackPollAt = 0;
let latestPlayback = null;
let checkedLikedTrackId = null;
let latestIsLiked = false;
let lastNonZeroVolume = 50;
let marqueeOffset = 0;
let lastMarqueeTrackId = null;
let latestDevices = [];
let lastDeviceRenderKey = null;
let lastDevicePngPath = null;
let lastDevicesCheckAt = 0;
let latestNextUp = null;
let lastQueueCheckAt = 0;
let lastQueueTrackId = null;
let startupPollTimer = null;
let lastOAuthNonce = null;
let oauthInFlight = false;

function sendWS(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function normalizeParam(param = {}) {
  const pollMs = Math.max(2000, parseInt(param.pollMs, 10) || 5000);
  const showTitle = Boolean(param.showTitle);
  const seekStepSec = Math.max(1, parseInt(param.seekStepSec, 10) || 5);
  const seekHoldStepSec = Math.max(1, parseInt(param.seekHoldStepSec, 10) || 10);
  const seekClickAction = param.seekClickAction || 'playpause';
  const volumeStep = Math.max(1, parseInt(param.volumeStep, 10) || 5);
  const volumeHoldStep = Math.max(1, parseInt(param.volumeHoldStep, 10) || 10);
  const volumeClickAction = param.volumeClickAction || 'mute';
  const shortcutType = param.shortcutType || 'liked';
  const shortcutUri = (param.shortcutUri || '').trim();
  return {
    pollMs,
    showTitle,
    seekStepSec,
    seekHoldStepSec,
    seekClickAction,
    volumeStep,
    volumeHoldStep,
    volumeClickAction,
    shortcutType,
    shortcutUri
  };
}

function parseSpotifyUri(raw) {
  const text = (raw || '').trim();
  if (!text) return null;
  if (text.startsWith('spotify:')) return text;
  const match = text.match(/open\.spotify\.com\/(playlist|album|artist)\/([a-zA-Z0-9]+)/);
  if (match) {
    return `spotify:${match[1]}:${match[2]}`;
  }
  return null;
}

function hasActiveAction(actionUuid) {
  for (const inst of activeInstances.values()) {
    if (inst.uuid === actionUuid) return true;
  }
  return false;
}

function formatMs(ms) {
  const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function getMarqueeSlice(text, width = 14) {
  const clean = (text || '').trim();
  if (!clean) return '---';
  if (clean.length <= width) return clean;
  const padded = `${clean}   •   `;
  const start = marqueeOffset % padded.length;
  const doubled = padded + padded;
  return doubled.slice(start, start + width);
}

function buildStateItem(inst, playback) {
  if (inst.uuid === ACTION_LIKE_UUID) {
    const liked = Boolean(playback?.trackId && latestIsLiked);
    return {
      uuid: ACTION_LIKE_UUID,
      actionid: inst.actionid,
      key: inst.key,
      type: 2,
      path: liked ? 'assets/icon-like-on.png' : 'assets/icon-like-off.png',
      showtext: false,
      textdata: ''
    };
  }

  if (inst.uuid === ACTION_PREV_UUID) {
    return {
      uuid: ACTION_PREV_UUID,
      actionid: inst.actionid,
      key: inst.key,
      type: 2,
      path: 'assets/icon-prev.png',
      showtext: false,
      textdata: ''
    };
  }

  if (inst.uuid === ACTION_NEXT_UUID) {
    return {
      uuid: ACTION_NEXT_UUID,
      actionid: inst.actionid,
      key: inst.key,
      type: 2,
      path: 'assets/icon-next.png',
      showtext: false,
      textdata: ''
    };
  }

  if (inst.uuid === ACTION_SHUFFLE_UUID) {
    return {
      uuid: ACTION_SHUFFLE_UUID,
      actionid: inst.actionid,
      key: inst.key,
      type: 2,
      path: playback?.shuffleState ? 'assets/icon-shuffle-on.png' : 'assets/icon-shuffle-off.png',
      showtext: false,
      textdata: ''
    };
  }

  if (inst.uuid === ACTION_REPEAT_UUID) {
    const mode = playback?.repeatState || 'off';
    const icon =
      mode === 'track'
        ? 'assets/icon-repeat-track.png'
        : mode === 'context'
          ? 'assets/icon-repeat-context.png'
          : 'assets/icon-repeat-off.png';
    return {
      uuid: ACTION_REPEAT_UUID,
      actionid: inst.actionid,
      key: inst.key,
      type: 2,
      path: icon,
      showtext: false,
      textdata: ''
    };
  }

  if (inst.uuid === ACTION_PLAYLIST_UUID) {
    const label = playback?.playlistName || '';
    return {
      uuid: ACTION_PLAYLIST_UUID,
      actionid: inst.actionid,
      key: inst.key,
      type: 2,
      path: playback?.localPlaylistCoverPath || 'assets/icon-playlist.png',
      showtext: inst.showTitle && Boolean(label),
      textdata: inst.showTitle ? label : ''
    };
  }

  if (inst.uuid === ACTION_DEVICE_UUID) {
    return {
      uuid: ACTION_DEVICE_UUID,
      actionid: inst.actionid,
      key: inst.key,
      type: 2,
      path: lastDevicePngPath || 'assets/icon-device.png',
      showtext: false,
      textdata: ''
    };
  }

  if (inst.uuid === ACTION_NEXTUP_UUID) {
    const label = latestNextUp?.trackName || '';
    return {
      uuid: ACTION_NEXTUP_UUID,
      actionid: inst.actionid,
      key: inst.key,
      type: 2,
      path: latestNextUp?.localCoverPath || 'assets/icon-nextup.png',
      showtext: inst.showTitle && Boolean(label),
      textdata: inst.showTitle ? label : ''
    };
  }

  if (inst.uuid === ACTION_SHORTCUT_UUID) {
    const isLikedMode = inst.shortcutType === 'liked';
    const icon = isLikedMode
      ? 'assets/icon-liked-playlist.png'
      : inst.shortcutCoverPath || 'assets/icon-playlist.png';
    const label = isLikedMode ? 'Músicas Curtidas' : inst.shortcutTitle || '';
    return {
      uuid: ACTION_SHORTCUT_UUID,
      actionid: inst.actionid,
      key: inst.key,
      type: 2,
      path: icon,
      showtext: inst.showTitle && Boolean(label),
      textdata: inst.showTitle ? label : ''
    };
  }

  if (inst.uuid === ACTION_TIMER_UUID) {
    return {
      uuid: ACTION_TIMER_UUID,
      actionid: inst.actionid,
      key: inst.key,
      type: 2,
      path: playback?.localTimerPath || 'assets/icon-timer.png',
      showtext: false,
      textdata: ''
    };
  }

  if (inst.uuid === ACTION_SEEK_UUID) {
    return {
      uuid: ACTION_SEEK_UUID,
      actionid: inst.actionid,
      key: inst.key,
      type: 2,
      path: 'assets/icon-dial-seek.png',
      showtext: false,
      textdata: ''
    };
  }

  if (inst.uuid === ACTION_VOLUME_UUID) {
    const vol = playback?.volumePercent ?? lastNonZeroVolume;
    const isMuted = vol === 0;
    return {
      uuid: ACTION_VOLUME_UUID,
      actionid: inst.actionid,
      key: inst.key,
      type: 2,
      path: isMuted ? 'assets/icon-dial-muted.png' : 'assets/icon-dial-volume.png',
      showtext: true,
      textdata: isMuted ? 'Mudo' : `${vol}%`
    };
  }

  // ACTION_COVER_UUID
  const isPaused = Boolean(playback && !playback.isPlaying);
  const coverPath = isPaused ? playback?.localPausedCoverPath : playback?.localCoverPath;

  if (playback && coverPath) {
    const label = playback.trackName || '';
    return {
      uuid: ACTION_COVER_UUID,
      actionid: inst.actionid,
      key: inst.key,
      type: 2,
      path: coverPath,
      showtext: inst.showTitle && Boolean(label),
      textdata: inst.showTitle ? label : ''
    };
  }

  const fallbackText = playback?.status === 'unauthenticated' ? 'Sem login' : '';
  return {
    uuid: ACTION_COVER_UUID,
    actionid: inst.actionid,
    key: inst.key,
    type: 2,
    path: 'assets/icon-action.png',
    showtext: Boolean(fallbackText),
    textdata: fallbackText
  };
}

function renderInstance(inst, playback, force = false) {
  const item = buildStateItem(inst, playback);
  const signature = `${item.type}|${item.path}|${item.showtext}|${item.textdata}`;
  if (!force && inst.lastSignature === signature) {
    return;
  }
  inst.lastSignature = signature;

  sendWS({
    uuid: PLUGIN_UUID,
    cmd: 'state',
    param: { statelist: [item] }
  });
}

function renderAll(playback, force = false, onlyUuid = null) {
  if (activeInstances.size === 0) return;
  const statelist = [];

  for (const inst of activeInstances.values()) {
    if (onlyUuid && inst.uuid !== onlyUuid) continue;
    const item = buildStateItem(inst, playback);
    const signature = `${item.type}|${item.path}|${item.showtext}|${item.textdata}`;
    if (force || inst.lastSignature !== signature) {
      inst.lastSignature = signature;
      statelist.push(item);
    }
  }

  if (statelist.length > 0) {
    sendWS({
      uuid: PLUGIN_UUID,
      cmd: 'state',
      param: { statelist }
    });
  }
}

async function resolveCoverAssets(playback) {
  if (!playback || !playback.coverUrl || !hasActiveAction(ACTION_COVER_UUID)) {
    return;
  }
  try {
    const isPaused = !playback.isPlaying;
    const pngPath = await coverCache.getCoverPngPath(playback.coverUrl, isPaused);
    if (isPaused) {
      playback.localPausedCoverPath = pngPath;
    } else {
      playback.localCoverPath = pngPath;
    }
  } catch (err) {
    console.error('[SpotifyCover] Erro ao converter capa:', err.message);
  }
}

async function resolveLikeStatus(playback) {
  if (!hasActiveAction(ACTION_LIKE_UUID)) return;
  if (!playback?.trackId) {
    checkedLikedTrackId = null;
    latestIsLiked = false;
    return;
  }
  if (checkedLikedTrackId === playback.trackId) return;

  try {
    const saved = await spotify.isTrackSaved(playback.trackId);
    if (saved !== null) {
      checkedLikedTrackId = playback.trackId;
      latestIsLiked = saved;
    }
  } catch (err) {
    console.error('[SpotifyCover] Erro ao verificar curtida:', err.message);
  }
}

async function resolvePlaylistAsset(playback) {
  if (!hasActiveAction(ACTION_PLAYLIST_UUID)) return;
  const ctx = playback?.context;
  if (!ctx || ctx.type !== 'playlist' || !ctx.uri) {
    if (playback) {
      playback.playlistName = '';
      playback.localPlaylistCoverPath = null;
    }
    return;
  }

  const parts = ctx.uri.split(':');
  const playlistId = parts[parts.length - 1];
  if (!playlistId) return;

  let cached = playlistCache.get(playlistId);
  if (!cached) {
    try {
      const info = await spotify.getPlaylistInfo(playlistId);
      if (info) {
        let localCoverPath = null;
        if (info.coverUrl) {
          localCoverPath = await coverCache.getCoverPngPath(info.coverUrl, false);
        }
        cached = { ...info, localCoverPath };
        playlistCache.set(playlistId, cached);
      }
    } catch (err) {
      console.error('[SpotifyCover] Erro ao buscar playlist:', err.message);
    }
  }

  if (cached && playback) {
    playback.playlistName = cached.name;
    playback.localPlaylistCoverPath = cached.localCoverPath;
  }
}

async function renderDeviceFromList(devices, activeDeviceId = null) {
  let name = 'Sem disp.';
  let type = 'Computer';
  let sub = 'Offline';
  let active = false;

  if (Array.isArray(devices) && devices.length > 0) {
    let idx = devices.findIndex((d) => d.is_active || (activeDeviceId && d.id === activeDeviceId));
    if (idx === -1) idx = 0;
    const dev = devices[idx];
    name = dev.name || dev.type || 'Dispositivo';
    type = dev.type || 'Computer';
    sub = devices.length > 1 ? `${idx + 1} de ${devices.length}` : 'Ativo';
    active = true;
  }

  const key = `${name}|${type}|${sub}|${active}`;
  if (key === lastDeviceRenderKey && lastDevicePngPath) {
    return;
  }

  try {
    lastDevicePngPath = await coverCache.renderDevicePng(name, type, sub, active);
    lastDeviceRenderKey = key;
  } catch (err) {
    console.error('[SpotifyCover] Erro ao renderizar dispositivo:', err.message);
  }
}

async function resolveDeviceAsset(playback, force = false) {
  if (!hasActiveAction(ACTION_DEVICE_UUID)) return;
  const now = Date.now();
  if (!force && now - lastDevicesCheckAt < 120_000 && latestDevices.length > 0) {
    await renderDeviceFromList(latestDevices, playback?.deviceId || null);
    return;
  }
  lastDevicesCheckAt = now;
  try {
    latestDevices = await spotify.getDevices();
    await renderDeviceFromList(latestDevices, playback?.deviceId || null);
  } catch (err) {
    console.error('[SpotifyCover] Erro ao listar dispositivos:', err.message);
  }
}

async function resolveNextUpAsset(playback, force = false) {
  if (!hasActiveAction(ACTION_NEXTUP_UUID)) return;
  const now = Date.now();
  const trackChanged = (playback?.trackId || null) !== lastQueueTrackId;
  if (!force && !trackChanged && now - lastQueueCheckAt < 120_000) {
    return;
  }

  lastQueueTrackId = playback?.trackId || null;
  lastQueueCheckAt = now;

  try {
    const next = await spotify.getQueueNext();
    if (next?.coverUrl) {
      const localCoverPath = await coverCache.getCoverPngPath(next.coverUrl, 'next');
      latestNextUp = { ...next, localCoverPath };
    } else {
      latestNextUp = null;
    }
  } catch (err) {
    console.error('[SpotifyCover] Erro ao consultar fila:', err.message);
  }
}

async function resolveShortcutAsset(inst) {
  if (!inst || inst.uuid !== ACTION_SHORTCUT_UUID) return;
  if (inst.shortcutType === 'liked') {
    inst.shortcutCoverPath = 'assets/icon-liked-playlist.png';
    inst.shortcutTitle = 'Músicas Curtidas';
    return;
  }

  const uri = parseSpotifyUri(inst.shortcutUri);
  if (!uri || !uri.startsWith('spotify:playlist:')) {
    inst.shortcutCoverPath = 'assets/icon-playlist.png';
    inst.shortcutTitle = '';
    return;
  }

  const playlistId = uri.split(':').pop();
  let cached = playlistCache.get(playlistId);
  if (!cached) {
    try {
      const info = await spotify.getPlaylistInfo(playlistId);
      if (info) {
        let localCoverPath = null;
        if (info.coverUrl) {
          localCoverPath = await coverCache.getCoverPngPath(info.coverUrl, false);
        }
        cached = { ...info, localCoverPath };
        playlistCache.set(playlistId, cached);
      }
    } catch (err) {
      console.error('[SpotifyCover] Erro ao buscar atalho de playlist:', err.message);
    }
  }

  if (cached) {
    inst.shortcutCoverPath = cached.localCoverPath || 'assets/icon-playlist.png';
    inst.shortcutTitle = cached.name || '';
  }
}

async function resolveTimerAsset(playback) {
  if (!hasActiveAction(ACTION_TIMER_UUID)) return;
  const hasTrack = Boolean(playback?.trackId);
  const titleLine = hasTrack ? getMarqueeSlice(playback.trackName, 14) : 'Sem música';
  const elapsed = hasTrack ? formatMs(playback.progressMs) : '--:--';
  const total = hasTrack ? formatMs(playback.durationMs) : '--:--';
  try {
    const pngPath = await coverCache.renderTimerPng(titleLine, elapsed, total);
    if (playback) {
      playback.localTimerPath = pngPath;
    }
  } catch (err) {
    console.error('[SpotifyCover] Erro ao renderizar timer:', err.message);
  }
}

async function pollNow(forceRender = false) {
  if (activeInstances.size === 0) return;
  if (isPolling) {
    if (Date.now() - pollStartedAt < 12000) return;
    logMsg('WARN', 'Polling watchdog reset isPolling after 12s');
    isPolling = false;
  }
  isPolling = true;
  pollStartedAt = Date.now();
  try {
    const playback = await spotify.getPlaybackState();
    if (playback?.status === 'rate_limited') {
      logMsg('WARN', 'poll: rate_limited (429 backoff active)');
      return;
    }
    if (playback?.trackId !== lastMarqueeTrackId) {
      lastMarqueeTrackId = playback?.trackId || null;
      marqueeOffset = 0;
    }
    if (playback?.volumePercent > 0) {
      lastNonZeroVolume = playback.volumePercent;
    }
    await Promise.all([
      resolveCoverAssets(playback),
      resolveLikeStatus(playback),
      resolveTimerAsset(playback),
      resolvePlaylistAsset(playback),
      resolveDeviceAsset(playback, false),
      resolveNextUpAsset(playback, false)
    ]);
    latestPlayback = playback;
    logMsg(
      'INFO',
      `poll: status=${playback?.status} track="${playback?.trackName || ''}" prog=${playback?.progressMs}/${playback?.durationMs} cover=${playback?.localCoverPath || playback?.localPausedCoverPath || 'none'} instances=${activeInstances.size}`
    );
    renderAll(latestPlayback, forceRender);
  } catch (err) {
    logMsg('ERROR', `pollNow: ${err.message}`);
    console.error('[SpotifyCover] Erro ao consultar Spotify:', err.message);
  } finally {
    isPolling = false;
  }
}

function rescheduleTimers() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (progressTickTimer) {
    clearInterval(progressTickTimer);
    progressTickTimer = null;
  }
  if (activeInstances.size === 0) return;

  let minInterval = 5000;
  for (const inst of activeInstances.values()) {
    if (inst.pollMs < minInterval) minInterval = inst.pollMs;
  }

  pollTimer = setInterval(() => {
    pollNow(false);
  }, minInterval);

  if (hasActiveAction(ACTION_TIMER_UUID)) {
    progressTickTimer = setInterval(async () => {
      if (!latestPlayback?.trackId) return;
      let changed = false;

      if (latestPlayback.isPlaying && !seekDebounceTimer && latestPlayback.durationMs > 0) {
        latestPlayback.progressMs = Math.min(
          latestPlayback.durationMs,
          (latestPlayback.progressMs || 0) + 1000
        );
        changed = true;

        if (latestPlayback.progressMs >= latestPlayback.durationMs && Date.now() - endOfTrackPollAt > 2000) {
          endOfTrackPollAt = Date.now();
          setTimeout(() => pollNow(false), 500);
        }
      }

      if ((latestPlayback.trackName || '').trim().length > 14) {
        marqueeOffset += 2;
        changed = true;
      }

      if (changed) {
        await resolveTimerAsset(latestPlayback);
        renderAll(latestPlayback, false, ACTION_TIMER_UUID);
      }
    }, 1000);
  }
}

async function togglePlayPause() {
  const wasPlaying = Boolean(latestPlayback?.isPlaying);
  const deviceId = latestPlayback?.deviceId || null;
  const ok = wasPlaying ? await spotify.pause(deviceId) : await spotify.play(deviceId);

  if (ok && latestPlayback) {
    latestPlayback.isPlaying = !wasPlaying;
    await resolveCoverAssets(latestPlayback);
    renderAll(latestPlayback, false);
  }
  setTimeout(() => pollNow(false), 450);
}

async function handleKeyPress(uuid, inst) {
  const deviceId = latestPlayback?.deviceId || null;

  if (uuid === ACTION_COVER_UUID || uuid === ACTION_PLAYLIST_UUID) {
    await togglePlayPause();
    return;
  }

  if (uuid === ACTION_TIMER_UUID) {
    await pollNow(true);
    return;
  }

  if (uuid === ACTION_PREV_UUID) {
    await spotify.previousTrack(deviceId);
    setTimeout(() => pollNow(false), 350);
    return;
  }

  if (uuid === ACTION_NEXT_UUID || uuid === ACTION_NEXTUP_UUID) {
    await spotify.nextTrack(deviceId);
    setTimeout(() => pollNow(true), 350);
    return;
  }

  if (uuid === ACTION_SHORTCUT_UUID) {
    if (inst?.shortcutType === 'liked') {
      await spotify.playLikedTracks(deviceId);
    } else {
      const uri = parseSpotifyUri(inst?.shortcutUri);
      if (uri) {
        await spotify.playContext(uri, deviceId);
      }
    }
    setTimeout(() => pollNow(true), 450);
    return;
  }

  if (uuid === ACTION_SHUFFLE_UUID) {
    const nextShuffle = !Boolean(latestPlayback?.shuffleState);
    const ok = await spotify.setShuffle(nextShuffle, deviceId);
    if (ok && latestPlayback) {
      latestPlayback.shuffleState = nextShuffle;
      renderAll(latestPlayback, false, ACTION_SHUFFLE_UUID);
    }
    return;
  }

  if (uuid === ACTION_REPEAT_UUID) {
    const current = latestPlayback?.repeatState || 'off';
    const nextRepeat = current === 'off' ? 'context' : current === 'context' ? 'track' : 'off';
    const ok = await spotify.setRepeat(nextRepeat, deviceId);
    if (ok && latestPlayback) {
      latestPlayback.repeatState = nextRepeat;
      renderAll(latestPlayback, false, ACTION_REPEAT_UUID);
    }
    return;
  }

  if (uuid === ACTION_DEVICE_UUID) {
    const devices = await spotify.getDevices();
    latestDevices = devices;
    if (!devices.length) {
      await renderDeviceFromList([], null);
      renderAll(latestPlayback, false, ACTION_DEVICE_UUID);
      return;
    }

    let idx = devices.findIndex((d) => d.is_active || (deviceId && d.id === deviceId));
    const nextIdx = devices.length === 1 ? 0 : (idx + 1) % devices.length;
    const target = devices[nextIdx];
    const ok = await spotify.transferPlayback(target.id, Boolean(latestPlayback?.isPlaying));
    if (ok) {
      latestDevices = devices.map((d, i) => ({ ...d, is_active: i === nextIdx }));
      if (latestPlayback) latestPlayback.deviceId = target.id;
      await renderDeviceFromList(latestDevices, target.id);
      renderAll(latestPlayback, false, ACTION_DEVICE_UUID);
      setTimeout(() => pollNow(false), 500);
    }
    return;
  }

  if (uuid === ACTION_LIKE_UUID) {
    const trackId = latestPlayback?.trackId;
    if (!trackId) {
      await pollNow(true);
      return;
    }
    const nextLiked = !latestIsLiked;
    const ok = nextLiked ? await spotify.saveTrack(trackId) : await spotify.removeTrack(trackId);
    if (ok) {
      checkedLikedTrackId = trackId;
      latestIsLiked = nextLiked;
      renderAll(latestPlayback, false, ACTION_LIKE_UUID);
    }
  }
}

function handleDialRotate(uuid, rotateEvent, inst) {
  const isRight = rotateEvent === 'right' || rotateEvent === 'hold-right';
  const isHold = rotateEvent === 'hold-right' || rotateEvent === 'hold-left';

  if (uuid === ACTION_SEEK_UUID) {
    if (!latestPlayback?.trackId || !latestPlayback.durationMs) return;
    const stepSec = isHold ? (inst?.seekHoldStepSec || 10) : (inst?.seekStepSec || 5);
    const stepMs = stepSec * 1000;
    const delta = isRight ? stepMs : -stepMs;
    const nextPos = Math.max(
      0,
      Math.min(latestPlayback.durationMs, (latestPlayback.progressMs || 0) + delta)
    );
    latestPlayback.progressMs = nextPos;
    resolveTimerAsset(latestPlayback).then(() => {
      renderAll(latestPlayback, false, ACTION_TIMER_UUID);
    });

    if (seekDebounceTimer) clearTimeout(seekDebounceTimer);
    seekDebounceTimer = setTimeout(async () => {
      seekDebounceTimer = null;
      await spotify.seek(latestPlayback.progressMs, latestPlayback.deviceId);
    }, 300);
    return;
  }

  if (uuid === ACTION_VOLUME_UUID) {
    if (!latestPlayback) return;
    const currentVol = latestPlayback.volumePercent ?? lastNonZeroVolume;
    const step = isHold ? (inst?.volumeHoldStep || 10) : (inst?.volumeStep || 5);
    const delta = isRight ? step : -step;
    const nextVol = Math.max(0, Math.min(100, currentVol + delta));
    latestPlayback.volumePercent = nextVol;
    if (nextVol > 0) lastNonZeroVolume = nextVol;
    renderAll(latestPlayback, false, ACTION_VOLUME_UUID);

    if (volumeDebounceTimer) clearTimeout(volumeDebounceTimer);
    volumeDebounceTimer = setTimeout(async () => {
      volumeDebounceTimer = null;
      await spotify.setVolume(latestPlayback.volumePercent, latestPlayback.deviceId);
    }, 250);
  }
}

async function handleDialDown(uuid, inst) {
  if (uuid === ACTION_SEEK_UUID) {
    const action = inst?.seekClickAction || 'playpause';
    if (action === 'playpause') await togglePlayPause();
    else if (action === 'refresh') await pollNow(true);
    return;
  }

  if (uuid === ACTION_VOLUME_UUID) {
    const action = inst?.volumeClickAction || 'mute';
    if (action === 'none') return;
    if (action === 'playpause') {
      await togglePlayPause();
      return;
    }

    if (!latestPlayback) {
      await pollNow(true);
      return;
    }
    const currentVol = latestPlayback.volumePercent ?? lastNonZeroVolume;
    let targetVol;
    if (currentVol > 0) {
      lastNonZeroVolume = currentVol;
      targetVol = 0;
    } else {
      targetVol = lastNonZeroVolume > 0 ? lastNonZeroVolume : 50;
    }
    latestPlayback.volumePercent = targetVol;
    renderAll(latestPlayback, false, ACTION_VOLUME_UUID);
    await spotify.setVolume(targetVol, latestPlayback.deviceId);
  }
}

function scheduleCoalescedPoll(forceRender = true) {
  if (startupPollTimer) clearTimeout(startupPollTimer);
  startupPollTimer = setTimeout(() => {
    startupPollTimer = null;
    pollNow(forceRender);
  }, 150);
}

function start() {
  spotify.loadAuth();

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
    if (!SUPPORTED_ACTIONS.has(uuid)) return;

    const instanceKey = `${uuid}_${actionid}_${key}`;

    switch (cmd) {
      case 'add': {
        logMsg('INFO', `ws add uuid=${uuid} key=${key} actionid=${actionid}`);
        const cfg = normalizeParam(param);
        const inst = {
          uuid,
          actionid,
          key,
          ...cfg,
          lastSignature: null
        };
        activeInstances.set(instanceKey, inst);
        rescheduleTimers();
        if (uuid === ACTION_SHORTCUT_UUID) {
          await resolveShortcutAsset(inst);
        }
        scheduleCoalescedPoll(true);
        break;
      }

      case 'setactive': {
        if (active === true) {
          sendWS({
            uuid,
            cmd: 'setactive',
            code: 0,
            active: true,
            key,
            actionid
          });
          const inst = activeInstances.get(instanceKey);
          if (inst) {
            if (latestPlayback) {
              await Promise.all([
                resolveCoverAssets(latestPlayback),
                resolveLikeStatus(latestPlayback),
                resolveTimerAsset(latestPlayback),
                resolvePlaylistAsset(latestPlayback),
                resolveDeviceAsset(latestPlayback),
                resolveNextUpAsset(latestPlayback, false),
                resolveShortcutAsset(inst)
              ]);
              renderInstance(inst, latestPlayback, true);
            } else {
              await pollNow(true);
            }
          }
        }
        break;
      }

      case 'clear': {
        logMsg('INFO', `ws clear uuid=${uuid} key=${key} actionid=${actionid}`);
        activeInstances.delete(instanceKey);
        rescheduleTimers();
        break;
      }

      case 'paramfromapp':
      case 'paramfromplugin': {
        const cfg = normalizeParam(param);
        const existing = activeInstances.get(instanceKey) || {
          uuid,
          actionid,
          key,
          lastSignature: null
        };
        const updated = { ...existing, ...cfg };
        activeInstances.set(instanceKey, updated);
        rescheduleTimers();
        if (uuid === ACTION_SHORTCUT_UUID) {
          await resolveShortcutAsset(updated);
        }

        if (
          cmd === 'paramfromplugin' &&
          param.oauthNonce &&
          param.oauthNonce !== lastOAuthNonce &&
          !oauthInFlight
        ) {
          lastOAuthNonce = param.oauthNonce;
          oauthInFlight = true;
          const cid = param.oauthClientId ? param.oauthClientId.trim() : null;
          const csec = param.oauthClientSecret ? param.oauthClientSecret.trim() : null;
          spotify
            .startOAuthFlow(cid, csec)
            .then(() => pollNow(true))
            .catch((err) => console.error('[SpotifyCover] OAuth erro:', err.message))
            .finally(() => {
              oauthInFlight = false;
            });
        } else if (latestPlayback) {
          renderInstance(updated, latestPlayback, true);
        } else {
          await pollNow(true);
        }
        break;
      }

      case 'run':
      case 'keydown': {
        await handleKeyPress(uuid, activeInstances.get(instanceKey));
        break;
      }

      case 'dialrotate': {
        handleDialRotate(uuid, rotateEvent, activeInstances.get(instanceKey));
        break;
      }

      case 'dialdown': {
        await handleDialDown(uuid, activeInstances.get(instanceKey));
        break;
      }

      default:
        break;
    }
  });

  ws.on('close', () => {
    if (pollTimer) clearInterval(pollTimer);
    if (progressTickTimer) clearInterval(progressTickTimer);
    if (seekDebounceTimer) clearTimeout(seekDebounceTimer);
    if (volumeDebounceTimer) clearTimeout(volumeDebounceTimer);
    if (startupPollTimer) clearTimeout(startupPollTimer);
    coverCache.dispose();
    process.exit(0);
  });

  ws.on('error', (err) => {
    console.error('[SpotifyCover] WebSocket error:', err.message);
  });
}

start();
