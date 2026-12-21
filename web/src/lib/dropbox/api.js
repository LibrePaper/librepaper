const APP_KEY = import.meta.env?.VITE_DROPBOX_APP_KEY ?? '';
const CALLBACK_PATH = '/dropbox-callback.html';
const API = 'https://api.dropboxapi.com/2';
const CONTENT = 'https://content.dropboxapi.com/2';
const HASH_BLOCK_SIZE = 4 * 1024 * 1024;

export const configured = Boolean(APP_KEY);

const b64url = (bytes) => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
};

async function digest(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

export async function contentHash(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const digests = [];
  for (let offset = 0; offset < bytes.length; offset += HASH_BLOCK_SIZE) {
    digests.push(await digest(bytes.subarray(offset, offset + HASH_BLOCK_SIZE)));
  }
  return Array.from(await digest(new Uint8Array(digests.flatMap((block) => [...block]))),
    (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function randomToken() {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

function apiArg(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (character) => {
    const point = character.charCodeAt(0).toString(16).padStart(4, '0');
    return `\\u${point}`;
  });
}

async function sha256Text(value) {
  return b64url(await digest(new TextEncoder().encode(value)));
}

function callbackUrl() {
  return new URL(CALLBACK_PATH, location.origin).href;
}

function popupResult(popup, state) {
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (popup.closed) finish(new Error('Dropbox authorization was closed'));
    }, 250);
    const timeout = setTimeout(() => finish(new Error('Dropbox authorization timed out')), 5 * 60 * 1000);
    const receive = (event) => {
      if (event.origin !== location.origin || event.source !== popup || event.data?.type !== 'librepaper-dropbox-oauth') return;
      if (event.data.state !== state) return finish(new Error('Dropbox authorization state did not match'));
      if (event.data.error || !event.data.code) return finish(new Error('Dropbox authorization failed'));
      finish(null, event.data.code);
    };
    function finish(error, code) {
      clearInterval(timer);
      clearTimeout(timeout);
      removeEventListener('message', receive);
      if (!popup.closed) popup.close();
      error ? reject(error) : resolve(code);
    }
    addEventListener('message', receive);
  });
}

async function request(url, token, body, headers = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, ...(body == null ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body == null ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Dropbox request failed (${response.status})`);
  return response;
}

export async function connect() {
  if (!configured) throw new Error('Dropbox is not configured');
  const verifier = randomToken();
  const state = randomToken();
  const popup = window.open('', 'librepaper-dropbox', 'popup,width=520,height=720');
  if (!popup) throw new Error('Dropbox authorization popup was blocked');
  const challenge = await sha256Text(verifier);
  const authorization = new URL('https://www.dropbox.com/oauth2/authorize');
  authorization.search = new URLSearchParams({
    client_id: APP_KEY,
    response_type: 'code',
    redirect_uri: callbackUrl(),
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    token_access_type: 'online',
  }).toString();
  popup.location.assign(authorization);
  const code = await popupResult(popup, state);
  const tokenResponse = await fetch('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, grant_type: 'authorization_code', client_id: APP_KEY, redirect_uri: callbackUrl(), code_verifier: verifier }),
  });
  if (!tokenResponse.ok) throw new Error(`Dropbox token exchange failed (${tokenResponse.status})`);
  const tokenData = await tokenResponse.json();
  if (!tokenData.access_token || !Number.isFinite(tokenData.expires_in)) throw new Error('Dropbox returned an invalid access token');
  const token = tokenData.access_token;
  const expiresAt = Date.now() + tokenData.expires_in * 1000;
  const accountResponse = await request(`${API}/users/get_current_account`, token);
  const account = await accountResponse.json();
  if (!account.account_id) throw new Error('Dropbox returned an invalid account');
  return createDropboxClient(token, account.account_id, expiresAt);
}

export function createDropboxClient(token, accountId, expiresAt) {
  let disconnected = false;
  const check = () => {
    if (disconnected || Date.now() >= expiresAt) throw new Error('Dropbox connection expired');
  };
  const client = {
    accountId,
    async listFolders(path) {
      check();
      let result = await request(`${API}/files/list_folder`, token, { path: path || '', recursive: false });
      let page = await result.json();
      const entries = [...page.entries];
      while (page.has_more) {
        result = await request(`${API}/files/list_folder/continue`, token, { cursor: page.cursor });
        page = await result.json();
        entries.push(...page.entries);
      }
      return entries.filter((entry) => entry['.tag'] === 'folder').map((entry) => ({ path: entry.path_display ?? entry.path_lower, name: entry.name }));
    },
    async listFiles(path) {
      check();
      let result = await request(`${API}/files/list_folder`, token, { path: path || '', recursive: true });
      let page = await result.json();
      const entries = [...page.entries];
      while (page.has_more) {
        result = await request(`${API}/files/list_folder/continue`, token, { cursor: page.cursor });
        page = await result.json();
        entries.push(...page.entries);
      }
      const base = path ? path.replace(/\/$/, '') : '';
      const baseLower = base.toLocaleLowerCase();
      return entries.filter((entry) => entry['.tag'] === 'file').map((entry) => {
          if (!entry.content_hash || !entry.rev || !entry.path_display) throw new Error('Dropbox file metadata is incomplete');
          const fullPath = entry.path_display;
          const relative = base && fullPath.toLocaleLowerCase().startsWith(`${baseLower}/`)
            ? fullPath.slice(base.length + 1)
            : base ? null : fullPath.replace(/^\//, '');
          if (!relative) throw new Error('Dropbox returned a file outside the selected folder');
          return { path: relative, rev: entry.rev, hash: entry.content_hash };
        });
    },
    async download(path, rev) {
      check();
      const response = await request(`${CONTENT}/files/download`, token, null, { 'Dropbox-API-Arg': apiArg({ path }) });
      const metadata = JSON.parse(response.headers.get('Dropbox-API-Result') ?? '{}');
      if (!rev || metadata.rev !== rev) throw new Error('Dropbox file revision changed');
      return new Uint8Array(await response.arrayBuffer());
    },
    async upload(path, bytes, revOrNull) {
      check();
      const mode = revOrNull == null ? { '.tag': 'add' } : { '.tag': 'update', update: revOrNull };
      const response = await fetch(`${CONTENT}/files/upload`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': apiArg({ path, mode, autorename: false, strict_conflict: true, mute: true }) },
        body: bytes,
      });
      if (!response.ok) throw new Error(`Dropbox upload failed (${response.status})`);
      const metadata = await response.json();
      if (!metadata.rev || !metadata.content_hash) throw new Error('Dropbox returned incomplete upload metadata');
      if (revOrNull != null && metadata.rev === revOrNull) throw new Error('Dropbox upload did not create a new revision');
      return { rev: metadata.rev, hash: metadata.content_hash };
    },
    async remove(path, rev) {
      check();
      if (!path || !rev) throw new Error('A Dropbox file path and revision are required');
      await request(`${API}/files/delete_v2`, token, { path, parent_rev: rev });
    },
    async disconnect() {
      if (disconnected) return;
      disconnected = true;
      await fetch('https://api.dropboxapi.com/2/auth/token/revoke', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
    },
  };
  return client;
}
