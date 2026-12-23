import { dropboxAppKey } from '../host-switches.js';

const CALLBACK_PATH = '/dropbox-callback.html';
const API = 'https://api.dropboxapi.com/2';
const CONTENT = 'https://content.dropboxapi.com/2';
const HASH_BLOCK_SIZE = 4 * 1024 * 1024;
// Deadlines for read-only requests. Writes have none: an upload or delete cut
// off part way may still have happened.
const READ_TIMEOUT = 60_000;
const DOWNLOAD_TIMEOUT = 5 * 60_000;

/** The caller's cancellation and a deadline, as one signal.
 * @param {AbortSignal | undefined} signal @param {number} [timeout] */
function bounded(signal, timeout = READ_TIMEOUT) {
  const deadline = AbortSignal.timeout(timeout);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

/** Whether this server has a Dropbox app, as `/api/config` last said. */
export const configured = () => Boolean(dropboxAppKey());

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

async function clientFromCode(code, verifier, redirectUri, signal) {
  const tokenBody = new URLSearchParams({ code, grant_type: 'authorization_code', client_id: dropboxAppKey(), code_verifier: verifier });
  if (redirectUri) tokenBody.set('redirect_uri', redirectUri);
  const tokenResponse = await fetch('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: tokenBody,
    signal,
  });
  if (!tokenResponse.ok) throw new Error(`Dropbox token exchange failed (${tokenResponse.status})`);
  const tokenData = await tokenResponse.json();
  if (!tokenData.access_token || !Number.isFinite(tokenData.expires_in)) throw new Error('Dropbox returned an invalid access token');
  const token = tokenData.access_token;
  const expiresAt = Date.now() + tokenData.expires_in * 1000;
  const accountResponse = await request(`${API}/users/get_current_account`, token, undefined, {}, bounded(signal));
  const account = await accountResponse.json();
  if (!account.account_id) throw new Error('Dropbox returned an invalid account');
  const client = createDropboxClient(token, account.account_id, expiresAt, tokenData.scope);
  client.displayName = account.email || account.name?.display_name || account.name?.given_name || null;
  return client;
}

/** Starts Dropbox PKCE authorization for a desktop shell that collects the
 * redirect code itself. The verifier never leaves this closure. */
export async function beginDesktopConnect() {
  if (!configured()) throw new Error('Dropbox is not configured');
  const verifier = randomToken();
  const challenge = await sha256Text(verifier);
  const authorization = new URL('https://www.dropbox.com/oauth2/authorize');
  authorization.search = new URLSearchParams({
    client_id: dropboxAppKey(),
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    token_access_type: 'online',
  }).toString();
  const expiresAt = Date.now() + 5 * 60 * 1000;
  let used = false;
  return {
    url: authorization.href,
    async finish(code) {
      if (used) throw new Error('Dropbox authorization has already been finished');
      used = true;
      if (Date.now() >= expiresAt) throw new Error('Dropbox authorization timed out');
      if (typeof code !== 'string' || !code.trim()) throw new Error('A Dropbox authorization code is required');
      return clientFromCode(code.trim(), verifier);
    },
  };
}

function callbackUrl() {
  return new URL(CALLBACK_PATH, location.origin).href;
}

function popupResult(channel, state, signal) {
  return new Promise((resolve, reject) => {
    const cancel = () => finish(signal.reason);
    signal?.addEventListener('abort', cancel);
    const timeout = setTimeout(() => finish(new Error('Dropbox authorization timed out')), 5 * 60 * 1000);
    channel.onmessage = (event) => {
      if (event.data?.type !== 'librepaper-dropbox-oauth') return;
      if (event.data.state !== state) return finish(new Error('Dropbox authorization state did not match'));
      if (event.data.error || !event.data.code) return finish(new Error('Dropbox authorization failed'));
      finish(null, event.data.code);
    };
    function finish(error, code) {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', cancel);
      channel.close();
      error ? reject(error) : resolve(code);
    }
  });
}

function failureFor(response, details) {
  const tag = details?.error?.['.tag'];
  const nestedTag = details?.error?.path?.['.tag'] || details?.error?.path?.reason?.['.tag'];
  const errorSummary = typeof details?.error_summary === 'string' ? details.error_summary : '';
  const summaryParts = errorSummary.split('/');
  const summaryTag = summaryParts[0];
  const summaryNotFound = summaryParts.includes('path') && summaryParts.includes('not_found');
  const summaryConflict = summaryParts.includes('path') && summaryParts.includes('conflict');
  const safeTag = typeof tag === 'string' && /^[a-z_]+$/.test(tag) ? tag : /^[a-z_]+$/.test(summaryTag) ? summaryTag : undefined;
  const requiredScope = ['files.metadata.read', 'files.content.read', 'files.content.write', 'files.metadata.write'].includes(details?.error?.required_scope)
    ? details.error.required_scope : undefined;
  const missingScope = safeTag === 'missing_scope' || requiredScope !== undefined;
  let errorTag = safeTag;
  let stale = false;
  if (missingScope) errorTag = 'missing_scope';
  else if (response.status === 401) errorTag = 'expired';
  else if (nestedTag === 'not_found' || summaryNotFound) errorTag = 'not_found';
  else if (response.status === 409 && (safeTag === 'conflict' || nestedTag === 'conflict' || summaryConflict)) {
    errorTag = 'stale';
    stale = true;
  }
  return Object.assign(new Error(`Dropbox request failed (${response.status})`), {
    status: response.status,
    ...(errorTag ? { tag: errorTag } : {}),
    ...(stale ? { stale: true } : {}),
    ...(requiredScope ? { requiredScope } : {}),
  });
}

async function request(url, token, body, headers = {}, signal = undefined) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, ...(body == null ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body == null ? undefined : JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    let details;
    try { details = await response.json(); } catch { details = null; }
    throw failureFor(response, details);
  }
  return response;
}

/** Sign in through a popup. The popup cannot be watched from here, so aborting
 * `signal` is how a person who closed it stops the wait.
 * @param {{ signal?: AbortSignal }} [options] */
export async function connect({ signal } = {}) {
  if (!configured()) throw new Error('Dropbox is not configured');
  const verifier = randomToken();
  const state = randomToken();
  const popup = window.open('', 'librepaper-dropbox', 'popup,width=520,height=720');
  if (!popup) throw new Error('Dropbox authorization popup was blocked');
  const channel = new BroadcastChannel(`librepaper-dropbox:${state}`);
  const result = popupResult(channel, state, signal);
  // Handled below; a cancel may arrive before that.
  result.catch(() => {});
  const challenge = await sha256Text(verifier);
  const authorization = new URL('https://www.dropbox.com/oauth2/authorize');
  authorization.search = new URLSearchParams({
    client_id: dropboxAppKey(),
    response_type: 'code',
    redirect_uri: callbackUrl(),
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    token_access_type: 'online',
  }).toString();
  popup.location.assign(authorization);
  let code;
  try {
    code = await result;
  } catch (error) {
    if (signal?.aborted) popup.close();
    throw error;
  }
  return clientFromCode(code, verifier, callbackUrl(), signal);
}

export function createDropboxClient(token, accountId, expiresAt, scope = null) {
  let disconnected = false;
  const check = () => {
    if (disconnected || Date.now() >= expiresAt) throw Object.assign(new Error('Dropbox connection expired'), { status: 401, tag: 'expired' });
  };
  const requireScope = (name) => {
    if (scope != null && !scope.split(/\s+/).includes(name)) {
      throw Object.assign(new Error(`Dropbox connection is missing the ${name} scope`), { tag: 'missing_scope', requiredScope: name });
    }
  };
  const client = {
    accountId,
    displayName: null,
    /** The folder's lasting id and its current path, from either one.
     * @param {string} pathOrId @param {{ signal?: AbortSignal }} [options] */
    async folder(pathOrId, { signal } = {}) {
      check();
      requireScope('files.metadata.read');
      const response = await request(`${API}/files/get_metadata`, token, { path: pathOrId }, {}, bounded(signal));
      const entry = await response.json();
      const path = entry.path_display ?? entry.path_lower;
      // An empty path would be the whole account.
      if (entry['.tag'] !== 'folder' || !entry.id || !path) {
        throw Object.assign(new Error('Dropbox folder not found'), { tag: 'not_found' });
      }
      return { id: entry.id, path };
    },
    async listFolders(path, { signal } = /** @type {{ signal?: AbortSignal }} */ ({})) {
      check();
      requireScope('files.metadata.read');
      let result = await request(`${API}/files/list_folder`, token, { path: path || '', recursive: false }, {}, bounded(signal));
      let page = await result.json();
      const entries = [...page.entries];
      while (page.has_more) {
        result = await request(`${API}/files/list_folder/continue`, token, { cursor: page.cursor }, {}, bounded(signal));
        page = await result.json();
        entries.push(...page.entries);
      }
      return entries.filter((entry) => entry['.tag'] === 'folder').map((entry) => ({ path: entry.path_display ?? entry.path_lower, name: entry.name }));
    },
    async listFiles(path, { signal } = /** @type {{ signal?: AbortSignal }} */ ({})) {
      check();
      requireScope('files.metadata.read');
      let result = await request(`${API}/files/list_folder`, token, { path: path || '', recursive: true }, {}, bounded(signal));
      let page = await result.json();
      const entries = [...page.entries];
      while (page.has_more) {
        result = await request(`${API}/files/list_folder/continue`, token, { cursor: page.cursor }, {}, bounded(signal));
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
          return { path: relative, ...(entry.id ? { id: entry.id } : {}), rev: entry.rev, hash: entry.content_hash,
            ...(Number.isFinite(entry.size) ? { size: entry.size } : {}) };
        });
    },
    async download(path, rev, id = null, { signal } = /** @type {{ signal?: AbortSignal }} */ ({})) {
      check();
      let response;
      try {
        response = await request(`${CONTENT}/files/download`, token, null, { 'Dropbox-API-Arg': apiArg({ path }) },
          bounded(signal, DOWNLOAD_TIMEOUT));
      } catch (error) {
        if (error.tag === 'not_found') Object.assign(error, { tag: 'stale', stale: true });
        throw error;
      }
      const metadata = JSON.parse(response.headers.get('Dropbox-API-Result') ?? '{}');
      if (!rev || metadata.rev !== rev || (id != null && metadata.id !== id)) {
        throw Object.assign(new Error('Dropbox file revision changed'), { status: 409, tag: 'stale', stale: true });
      }
      return new Uint8Array(await response.arrayBuffer());
    },
    async upload(path, bytes, revOrNull, { signal } = /** @type {{ signal?: AbortSignal }} */ ({})) {
      check();
      const mode = revOrNull == null ? { '.tag': 'add' } : { '.tag': 'update', update: revOrNull };
      const response = await fetch(`${CONTENT}/files/upload`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': apiArg({ path, mode, autorename: false, strict_conflict: true, mute: true }) },
        body: bytes,
        signal,
      });
      if (!response.ok) {
        let details;
        try { details = await response.json(); } catch { details = null; }
        throw failureFor(response, details);
      }
      const metadata = await response.json();
      if (!metadata.rev || !metadata.content_hash) throw new Error('Dropbox returned incomplete upload metadata');
      if (revOrNull != null && metadata.rev === revOrNull && metadata.content_hash !== await contentHash(bytes)) {
        throw new Error('Dropbox upload did not create a new revision');
      }
      return { ...(metadata.id ? { id: metadata.id } : {}), rev: metadata.rev, hash: metadata.content_hash };
    },
    async remove(path, rev, { signal } = /** @type {{ signal?: AbortSignal }} */ ({})) {
      check();
      if (!path || !rev) throw new Error('A Dropbox file path and revision are required');
      try {
        await request(`${API}/files/delete_v2`, token, { path, parent_rev: rev }, {}, signal);
      } catch (error) {
        if (error.tag === 'not_found') Object.assign(error, { tag: 'stale', stale: true });
        throw error;
      }
    },
    async disconnect() {
      if (disconnected) return;
      disconnected = true;
      await fetch('https://api.dropboxapi.com/2/auth/token/revoke', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
    },
  };
  return client;
}
