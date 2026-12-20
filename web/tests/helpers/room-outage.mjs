// Fail the real WebSocket handshake without interrupting HTTP or changing the
// Reader. The switch survives navigation in this tab only.
export async function installRoomOutage(context) {
  await context.addInitScript(() => {
    const NativeWebSocket = window.WebSocket;
    window.WebSocket = class TestWebSocket extends NativeWebSocket {
      constructor(url, protocols) {
        const parsed = new URL(url, location.href);
        const room = parsed.pathname.startsWith("/ws/");
        const actual = room && sessionStorage.getItem("blockRoom")
          ? new URL("/unavailable", parsed).href
          : url;
        super(actual, protocols);
        if (room) window.roomSocket = this;
      }
    };
  });
}

export async function disconnectRoom(page) {
  await page.evaluate(() => {
    sessionStorage.setItem("blockRoom", "1");
    window.roomSocket.close();
  });
}

export async function restoreRoom(page) {
  await page.evaluate(() => {
    sessionStorage.removeItem("blockRoom");
    window.dispatchEvent(new Event("online"));
  });
}
