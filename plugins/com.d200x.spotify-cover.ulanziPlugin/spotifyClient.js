const fs = require('fs');
const path = require('path');
const http = require('http');
const { exec } = require('child_process');

const AUTH_FILE = path.join(__dirname, 'spotify-auth.json');
const CONFIG_FILE = path.join(__dirname, 'spotify-config.json');
const ULANZI_SPOTIFY_DATA = path.join(
  process.env.APPDATA || '',
  'Ulanzi',
  'UlanziDeck',
  'Plugins',
  'com.ulanzi.spotify.ulanziPlugin',
  '.data',
  'index.json'
);

const DEFAULT_OAUTH_PORT = 27123;
const SPOTIFY_SCOPES = [
  'user-read-currently-playing',
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-library-read',
  'user-library-modify',
  'playlist-read-private'
].join(' ');

class SpotifyClient {
  constructor() {
    this.auth = null;
    this.authSource = 'none';
    this.backoffUntil = 0;
    this.lastResult = null;
  }

  /**
   * Loads credentials from dedicated spotify-auth.json, or falls back
   * read-only to the official Ulanzi Spotify plugin session.
   */
  loadAuth() {
    if (fs.existsSync(AUTH_FILE)) {
      try {
        const data = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
        if (data && (data.accessToken || data.refreshToken)) {
          this.auth = data;
          this.authSource = 'dedicated';
          return this.auth;
        }
      } catch {
        // Ignore malformed local file and try fallback
      }
    }

    if (fs.existsSync(ULANZI_SPOTIFY_DATA)) {
      try {
        const data = JSON.parse(fs.readFileSync(ULANZI_SPOTIFY_DATA, 'utf8'));
        const accounts = data?.accounts ? Object.values(data.accounts) : [];
        if (accounts.length > 0 && accounts[0].accessToken) {
          this.auth = { ...accounts[0] };
          this.authSource = 'ulanzi-official';
          return this.auth;
        }
      } catch {
        // Ignore read error
      }
    }

    this.auth = null;
    this.authSource = 'none';
    return null;
  }

  saveDedicatedAuth(authData) {
    this.auth = authData;
    this.authSource = 'dedicated';
    fs.writeFileSync(AUTH_FILE, JSON.stringify(authData, null, 2), 'utf8');
  }

  loadGlobalConfig() {
    if (fs.existsSync(CONFIG_FILE)) {
      try {
        const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
        if (cfg?.clientId && cfg?.clientSecret) {
          return { clientId: cfg.clientId.trim(), clientSecret: cfg.clientSecret.trim() };
        }
      } catch {}
    }
    if (this.auth?.clientId && this.auth?.clientSecret) {
      return { clientId: this.auth.clientId, clientSecret: this.auth.clientSecret };
    }
    return null;
  }

  saveGlobalConfig(clientId, clientSecret) {
    fs.writeFileSync(
      CONFIG_FILE,
      JSON.stringify({ clientId: clientId.trim(), clientSecret: clientSecret.trim() }, null, 2),
      'utf8'
    );
  }

  hasCredentials() {
    if (!this.auth) this.loadAuth();
    return Boolean(this.auth && (this.auth.accessToken || this.auth.refreshToken));
  }

  async refreshAccessToken() {
    if (!this.auth) this.loadAuth();
    if (!this.auth?.refreshToken || !this.auth?.clientId || !this.auth?.clientSecret) {
      return null;
    }

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: this.auth.refreshToken
    });

    const basic = Buffer.from(`${this.auth.clientId}:${this.auth.clientSecret}`).toString('base64');

    const res = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: body.toString(),
      signal: AbortSignal.timeout(8000)
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Spotify token refresh failed (${res.status}): ${errText}`);
    }

    const json = await res.json();
    const updated = {
      ...this.auth,
      accessToken: json.access_token,
      refreshToken: json.refresh_token || this.auth.refreshToken,
      expiresAt: Date.now() + (json.expires_in || 3600) * 1000
    };

    if (this.authSource === 'dedicated') {
      this.saveDedicatedAuth(updated);
    } else {
      // Keep Ulanzi's .data/index.json untouched; update only in memory
      this.auth = updated;
    }

    return this.auth.accessToken;
  }

  async getValidAccessToken(forceRefresh = false) {
    if (!this.auth || (this.authSource === 'ulanzi-official' && forceRefresh)) {
      this.loadAuth();
    }
    if (!this.auth) return null;

    const isExpired = !this.auth.expiresAt || Date.now() >= this.auth.expiresAt - 60_000;
    if ((forceRefresh || isExpired) && this.auth.refreshToken && this.auth.clientId && this.auth.clientSecret) {
      try {
        return await this.refreshAccessToken();
      } catch (err) {
        if (this.authSource === 'ulanzi-official') {
          this.loadAuth();
          return this.auth?.accessToken || null;
        }
        throw err;
      }
    }

    return this.auth.accessToken || null;
  }

  /**
   * Shared authenticated fetch with automatic 401 refresh retry and 429 backoff.
   */
  async _apiFetch(url, options = {}) {
    let token = await this.getValidAccessToken(false);
    if (!token) {
      return { unauthenticated: true, res: null };
    }

    const doRequest = (bearer) =>
      fetch(url, {
        ...options,
        signal: AbortSignal.timeout(8000),
        headers: {
          ...(options.headers || {}),
          Authorization: `Bearer ${bearer}`
        }
      });

    let res = await doRequest(token);

    if (res.status === 401) {
      token = await this.getValidAccessToken(true);
      if (token) {
        res = await doRequest(token);
      }
    }

    if (res.status === 429) {
      const retrySec = Math.max(5, parseInt(res.headers.get('Retry-After') || '10', 10));
      this.backoffUntil = Date.now() + retrySec * 1000;
      console.warn(`[SpotifyClient] 429 Rate Limit on ${url}, retry in ${retrySec}s`);
    }

    return { unauthenticated: false, res };
  }

  pickBestCoverUrl(images) {
    if (!Array.isArray(images) || images.length === 0) return null;
    const medium = images.find((img) => img.width >= 200 && img.width <= 400);
    return (medium || images[0]).url || null;
  }

  _emptyState(status) {
    return {
      status,
      isPlaying: false,
      trackId: null,
      trackName: '',
      artistName: '',
      albumName: '',
      coverUrl: null,
      progressMs: 0,
      durationMs: 0,
      deviceId: null,
      volumePercent: null,
      shuffleState: false,
      repeatState: 'off',
      context: null,
      source: this.authSource
    };
  }

  /**
   * Centralized playback state poll via GET /v1/me/player.
   */
  async getPlaybackState() {
    if (Date.now() < this.backoffUntil) {
      return this.lastResult
        ? { ...this.lastResult, status: 'rate_limited' }
        : this._emptyState('rate_limited');
    }

    const { unauthenticated, res } = await this._apiFetch(
      'https://api.spotify.com/v1/me/player?additional_types=track,episode',
      { method: 'GET' }
    );

    if (unauthenticated) {
      return this._emptyState('unauthenticated');
    }

    if (res.status === 429) {
      return this.lastResult
        ? { ...this.lastResult, status: 'rate_limited' }
        : this._emptyState('rate_limited');
    }

    if (res.status === 204) {
      const idle = this._emptyState('idle');
      this.lastResult = idle;
      return idle;
    }

    if (!res.ok) {
      throw new Error(`Spotify API error (${res.status}): ${res.statusText}`);
    }

    const data = await res.json();
    const item = data?.item;
    if (!item) {
      const idle = this._emptyState('idle');
      this.lastResult = idle;
      return idle;
    }

    const images = item.album?.images || item.images || item.show?.images || [];
    const artistName = Array.isArray(item.artists)
      ? item.artists.map((a) => a.name).join(', ')
      : item.show?.publisher || '';

    const result = {
      status: data.is_playing ? 'playing' : 'paused',
      isPlaying: Boolean(data.is_playing),
      trackId: item.id || null,
      trackName: item.name || '',
      artistName,
      albumName: item.album?.name || item.show?.name || '',
      coverUrl: this.pickBestCoverUrl(images),
      progressMs: data.progress_ms || 0,
      durationMs: item.duration_ms || 0,
      deviceId: data.device?.id || null,
      volumePercent: data.device?.volume_percent ?? null,
      shuffleState: Boolean(data.shuffle_state),
      repeatState: data.repeat_state || 'off',
      context: data.context || null,
      source: this.authSource
    };

    this.lastResult = result;
    return result;
  }

  async getCurrentlyPlaying() {
    return this.getPlaybackState();
  }

  async play(deviceId = null) {
    const query = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : '';
    const { unauthenticated, res } = await this._apiFetch(
      `https://api.spotify.com/v1/me/player/play${query}`,
      { method: 'PUT', headers: { 'Content-Type': 'application/json' } }
    );
    if (unauthenticated || !res) return false;
    return res.status === 200 || res.status === 204;
  }

  async pause(deviceId = null) {
    const query = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : '';
    const { unauthenticated, res } = await this._apiFetch(
      `https://api.spotify.com/v1/me/player/pause${query}`,
      { method: 'PUT', headers: { 'Content-Type': 'application/json' } }
    );
    if (unauthenticated || !res) return false;
    return res.status === 200 || res.status === 204;
  }

  async seek(positionMs, deviceId = null) {
    const clamped = Math.max(0, Math.round(positionMs));
    const params = new URLSearchParams({ position_ms: String(clamped) });
    if (deviceId) params.set('device_id', deviceId);
    const { unauthenticated, res } = await this._apiFetch(
      `https://api.spotify.com/v1/me/player/seek?${params.toString()}`,
      { method: 'PUT' }
    );
    if (unauthenticated || !res) return false;
    return res.status === 200 || res.status === 204;
  }

  async setVolume(volumePercent, deviceId = null) {
    const clamped = Math.max(0, Math.min(100, Math.round(volumePercent)));
    const params = new URLSearchParams({ volume_percent: String(clamped) });
    if (deviceId) params.set('device_id', deviceId);
    const { unauthenticated, res } = await this._apiFetch(
      `https://api.spotify.com/v1/me/player/volume?${params.toString()}`,
      { method: 'PUT' }
    );
    if (unauthenticated || !res) return false;
    return res.status === 200 || res.status === 204;
  }

  async previousTrack(deviceId = null) {
    const query = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : '';
    const { unauthenticated, res } = await this._apiFetch(
      `https://api.spotify.com/v1/me/player/previous${query}`,
      { method: 'POST' }
    );
    if (unauthenticated || !res) return false;
    return res.status === 200 || res.status === 204;
  }

  async nextTrack(deviceId = null) {
    const query = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : '';
    const { unauthenticated, res } = await this._apiFetch(
      `https://api.spotify.com/v1/me/player/next${query}`,
      { method: 'POST' }
    );
    if (unauthenticated || !res) return false;
    return res.status === 200 || res.status === 204;
  }

  async setShuffle(state, deviceId = null) {
    const params = new URLSearchParams({ state: state ? 'true' : 'false' });
    if (deviceId) params.set('device_id', deviceId);
    const { unauthenticated, res } = await this._apiFetch(
      `https://api.spotify.com/v1/me/player/shuffle?${params.toString()}`,
      { method: 'PUT' }
    );
    if (unauthenticated || !res) return false;
    return res.status === 200 || res.status === 204;
  }

  async setRepeat(state, deviceId = null) {
    const valid = state === 'context' || state === 'track' ? state : 'off';
    const params = new URLSearchParams({ state: valid });
    if (deviceId) params.set('device_id', deviceId);
    const { unauthenticated, res } = await this._apiFetch(
      `https://api.spotify.com/v1/me/player/repeat?${params.toString()}`,
      { method: 'PUT' }
    );
    if (unauthenticated || !res) return false;
    return res.status === 200 || res.status === 204;
  }

  async getPlaylistInfo(playlistId) {
    if (!playlistId) return null;
    const { unauthenticated, res } = await this._apiFetch(
      `https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}?fields=name,images`,
      { method: 'GET' }
    );
    if (unauthenticated || !res || !res.ok) return null;
    const data = await res.json();
    return {
      id: playlistId,
      name: data?.name || '',
      coverUrl: this.pickBestCoverUrl(data?.images)
    };
  }

  async getDevices() {
    const { unauthenticated, res } = await this._apiFetch(
      'https://api.spotify.com/v1/me/player/devices',
      { method: 'GET' }
    );
    if (unauthenticated || !res || !res.ok) return [];
    const data = await res.json();
    return Array.isArray(data?.devices) ? data.devices : [];
  }

  async transferPlayback(deviceId, play = true) {
    if (!deviceId) return false;
    const { unauthenticated, res } = await this._apiFetch(
      'https://api.spotify.com/v1/me/player',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_ids: [deviceId], play: Boolean(play) })
      }
    );
    if (unauthenticated || !res) return false;
    return res.status === 200 || res.status === 204;
  }

  async getQueueNext() {
    const { unauthenticated, res } = await this._apiFetch(
      'https://api.spotify.com/v1/me/player/queue',
      { method: 'GET' }
    );
    if (unauthenticated || !res || !res.ok) return null;
    const data = await res.json();
    const nextItem = Array.isArray(data?.queue) ? data.queue[0] : null;
    if (!nextItem) return null;
    const images = nextItem.album?.images || nextItem.images || nextItem.show?.images || [];
    return {
      trackId: nextItem.id || null,
      trackName: nextItem.name || '',
      coverUrl: this.pickBestCoverUrl(images)
    };
  }

  async playContext(contextUri, deviceId = null) {
    if (!contextUri) return false;
    const query = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : '';
    const { unauthenticated, res } = await this._apiFetch(
      `https://api.spotify.com/v1/me/player/play${query}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ context_uri: contextUri })
      }
    );
    if (unauthenticated || !res) return false;
    return res.status === 200 || res.status === 204;
  }

  async playLikedTracks(deviceId = null) {
    const { unauthenticated, res } = await this._apiFetch(
      'https://api.spotify.com/v1/me/tracks?limit=50',
      { method: 'GET' }
    );
    if (unauthenticated || !res || !res.ok) return false;
    const data = await res.json();
    const uris = (data?.items || []).map((i) => i.track?.uri).filter(Boolean);
    if (uris.length === 0) return false;

    const query = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : '';
    const playRes = await this._apiFetch(
      `https://api.spotify.com/v1/me/player/play${query}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uris })
      }
    );
    if (playRes.unauthenticated || !playRes.res) return false;
    return playRes.res.status === 200 || playRes.res.status === 204;
  }

  async isTrackSaved(trackIdOrUri) {
    if (!trackIdOrUri) return null;
    const uri = trackIdOrUri.startsWith('spotify:') ? trackIdOrUri : `spotify:track:${trackIdOrUri}`;
    const { unauthenticated, res } = await this._apiFetch(
      `https://api.spotify.com/v1/me/library/contains?uris=${encodeURIComponent(uri)}`,
      { method: 'GET' }
    );
    if (unauthenticated || !res || !res.ok) return null;
    const arr = await res.json();
    return Array.isArray(arr) ? Boolean(arr[0]) : null;
  }

  async saveTrack(trackIdOrUri) {
    if (!trackIdOrUri) return false;
    const uri = trackIdOrUri.startsWith('spotify:') ? trackIdOrUri : `spotify:track:${trackIdOrUri}`;
    const { unauthenticated, res } = await this._apiFetch(
      `https://api.spotify.com/v1/me/library?uris=${encodeURIComponent(uri)}`,
      { method: 'PUT' }
    );
    if (unauthenticated || !res) return false;
    return res.status === 200 || res.status === 204;
  }

  async removeTrack(trackIdOrUri) {
    if (!trackIdOrUri) return false;
    const uri = trackIdOrUri.startsWith('spotify:') ? trackIdOrUri : `spotify:track:${trackIdOrUri}`;
    const { unauthenticated, res } = await this._apiFetch(
      `https://api.spotify.com/v1/me/library?uris=${encodeURIComponent(uri)}`,
      { method: 'DELETE' }
    );
    if (unauthenticated || !res) return false;
    return res.status === 200 || res.status === 204;
  }

  /**
   * Starts a one-shot local HTTP callback server to authorize a dedicated Spotify app.
   */
  startOAuthFlow(clientId, clientSecret, port = DEFAULT_OAUTH_PORT) {
    if (!clientId || !clientSecret) {
      const globalCfg = this.loadGlobalConfig();
      if (!globalCfg) {
        return Promise.reject(new Error('Client ID e Client Secret não configurados.'));
      }
      clientId = globalCfg.clientId;
      clientSecret = globalCfg.clientSecret;
    } else {
      this.saveGlobalConfig(clientId, clientSecret);
    }

    return new Promise((resolve, reject) => {
      const redirectUri = `http://127.0.0.1:${port}/callback`;
      const state = Math.random().toString(36).slice(2);

      const server = http.createServer(async (req, res) => {
        try {
          const url = new URL(req.url, `http://127.0.0.1:${port}`);
          if (url.pathname !== '/callback') {
            res.writeHead(404);
            res.end('Not found');
            return;
          }

          const errParam = url.searchParams.get('error');
          const code = url.searchParams.get('code');
          const returnedState = url.searchParams.get('state');

          if (errParam || !code || returnedState !== state) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<h2>Falha na autenticação do Spotify.</h2><p>Você pode fechar esta aba.</p>');
            server.close();
            reject(new Error(errParam || 'OAuth state mismatch or missing code'));
            return;
          }

          const tokenBody = new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: redirectUri
          });
          const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

          const tokenRes = await fetch('https://accounts.spotify.com/api/token', {
            method: 'POST',
            headers: {
              Authorization: `Basic ${basic}`,
              'Content-Type': 'application/x-www-form-urlencoded'
            },
            body: tokenBody.toString()
          });

          if (!tokenRes.ok) {
            const msg = await tokenRes.text();
            res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(`<h2>Erro ao trocar código por token:</h2><pre>${msg}</pre>`);
            server.close();
            reject(new Error(msg));
            return;
          }

          const json = await tokenRes.json();
          const authData = {
            clientId,
            clientSecret,
            accessToken: json.access_token,
            refreshToken: json.refresh_token,
            expiresAt: Date.now() + (json.expires_in || 3600) * 1000
          };
          this.saveDedicatedAuth(authData);

          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<h2>Spotify conectado ao D200X Album Cover!</h2><p>Pode fechar esta aba e voltar ao Ulanzi Studio.</p>');
          server.close();
          resolve(authData);
        } catch (err) {
          server.close();
          reject(err);
        }
      });

      server.listen(port, '127.0.0.1', () => {
        const authUrl = new URL('https://accounts.spotify.com/authorize');
        authUrl.searchParams.set('response_type', 'code');
        authUrl.searchParams.set('client_id', clientId);
        authUrl.searchParams.set('scope', SPOTIFY_SCOPES);
        authUrl.searchParams.set('redirect_uri', redirectUri);
        authUrl.searchParams.set('state', state);

        exec(`start "" "${authUrl.toString()}"`);
      });

      server.on('error', reject);
    });
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const client = new SpotifyClient();

  if (args.includes('--test')) {
    client
      .getPlaybackState()
      .then(async (info) => {
        const liked = info.trackId ? await client.isTrackSaved(info.trackId) : null;
        console.log(JSON.stringify({ ...info, isLiked: liked }, null, 2));
        process.exit(0);
      })
      .catch((err) => {
        console.error('Erro no teste Spotify:', err.message);
        process.exit(1);
      });
  } else if (args[0] === '--auth') {
    const [, clientId, clientSecret] = args;
    if (!clientId || !clientSecret) {
      console.error('Uso: node spotifyClient.js --auth <clientId> <clientSecret>');
      process.exit(1);
    }
    console.log(`Aguardando callback OAuth em http://127.0.0.1:${DEFAULT_OAUTH_PORT}/callback ...`);
    client
      .startOAuthFlow(clientId, clientSecret)
      .then(() => {
        console.log('Autenticado com sucesso e salvo em spotify-auth.json!');
        process.exit(0);
      })
      .catch((err) => {
        console.error('Erro OAuth:', err.message);
        process.exit(1);
      });
  }
}

module.exports = SpotifyClient;
