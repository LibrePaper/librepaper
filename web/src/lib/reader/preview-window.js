// A preview in its own window. The window is the reader page again, addressed
// by a hash, and it talks to the editor over a BroadcastChannel named for the
// id. The window hosts the same preview frame the editor does and relays
// messages both ways, so the editor keeps its state and the frame stays a
// single document.

export const WINDOW_HASH_PREFIX = "#preview-window-";

const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

// Only the hash is read, so a hand-typed or stale link with a bad id is just
// the ordinary reader.
export function windowIdFromHash(hash) {
  if (typeof hash !== "string" || !hash.startsWith(WINDOW_HASH_PREFIX)) return null;
  const id = hash.slice(WINDOW_HASH_PREFIX.length);
  return ID_PATTERN.test(id) ? id : null;
}

export function newWindowId() {
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  let id = "";
  for (const byte of bytes) id += ALPHABET[byte % ALPHABET.length];
  return id;
}

export function channelName(id) {
  return `librepaper-preview-window:${id}`;
}

export function windowUrl(loc, id) {
  return `${loc.pathname}${loc.search}${WINDOW_HASH_PREFIX}${id}`;
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const orNull = (value) => (typeof value === "string" || value === null ? value : undefined);

// Without a BroadcastChannel there is no second window to talk to, so the
// links are inert rather than absent: callers keep one shape.
function openChannel(id, Channel) {
  if (!Channel) return null;
  return new Channel(channelName(id));
}

function listen(channel, handle) {
  channel.onmessage = (event) => {
    const data = event?.data;
    if (isObject(data)) handle(data);
  };
}

function close(channel) {
  channel.onmessage = null;
  channel.close();
}

// The editor side: it hears from the window and sends to it.
export function openEditorLink({ id, onHello, onLoad, onFrameMessage, onBye, Channel = globalThis.BroadcastChannel }) {
  const channel = openChannel(id, Channel);
  let open = channel !== null;
  const send = (message) => {
    if (open) channel.postMessage(message);
  };
  if (channel) {
    listen(channel, (data) => {
      if (!open) return;
      switch (data.kind) {
        case "hello":
          onHello?.();
          break;
        case "frame":
          if (isObject(data.message)) onFrameMessage?.(data.message);
          break;
        case "load":
          onLoad?.();
          break;
        case "bye":
          onBye?.();
          break;
      }
    });
  }
  return {
    tell(message) {
      send({ kind: "tell", message });
    },
    source({ src, docsOrigin, title }) {
      send({ kind: "source", src: src ?? null, docsOrigin: docsOrigin ?? null, title: typeof title === "string" ? title : "" });
    },
    close() {
      send({ kind: "close" });
    },
    focus() {
      send({ kind: "focus" });
    },
    dispose() {
      if (!open) return;
      open = false;
      close(channel);
    },
  };
}

// The window side: it hears from the editor and reports the frame's messages
// back to it.
export function openWindowLink({ id, onSource, onTell, onClose, onFocus, Channel = globalThis.BroadcastChannel }) {
  const channel = openChannel(id, Channel);
  let open = channel !== null;
  const send = (message) => {
    if (open) channel.postMessage(message);
  };
  if (channel) {
    listen(channel, (data) => {
      if (!open) return;
      switch (data.kind) {
        case "source": {
          const src = orNull(data.src);
          const docsOrigin = orNull(data.docsOrigin);
          if (src === undefined || docsOrigin === undefined) return;
          onSource?.({ src, docsOrigin, title: typeof data.title === "string" ? data.title : "" });
          break;
        }
        case "tell":
          if (isObject(data.message)) onTell?.(data.message);
          break;
        case "close":
          onClose?.();
          break;
        case "focus":
          onFocus?.();
          break;
      }
    });
  }
  return {
    hello() {
      send({ kind: "hello" });
    },
    frame(message) {
      if (isObject(message)) send({ kind: "frame", message });
    },
    load() {
      send({ kind: "load" });
    },
    bye() {
      send({ kind: "bye" });
    },
    dispose() {
      if (!open) return;
      open = false;
      close(channel);
    },
  };
}
