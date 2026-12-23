// A WebSocket test client that queues incoming JSON so tests can await the
// next message of a given type.
import WebSocket from 'ws';

export function openClient(url, options) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, options);
    const inbox = [];
    const waiters = [];

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      const index = waiters.findIndex((w) => w.match(msg));
      if (index >= 0) {
        const [waiter] = waiters.splice(index, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(msg);
      } else {
        inbox.push(msg);
      }
    });

    const client = {
      ws,
      inbox,
      send(payload) {
        ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
      },
      /** Resolve with the next message matching type (and optional predicate). */
      next(type, predicate = () => true, timeoutMs = 2000) {
        const match = (m) => m.type === type && predicate(m);
        const index = inbox.findIndex(match);
        if (index >= 0) return Promise.resolve(inbox.splice(index, 1)[0]);
        return new Promise((res, rej) => {
          const waiter = { match, resolve: res };
          waiter.timer = setTimeout(() => {
            waiters.splice(waiters.indexOf(waiter), 1);
            rej(new Error(`Timed out waiting for "${type}"`));
          }, timeoutMs);
          waiters.push(waiter);
        });
      },
      /** True if no matching message arrives within `ms`. */
      async nothing(type, ms = 150) {
        try {
          await client.next(type, () => true, ms);
          return false;
        } catch {
          return true;
        }
      },
      close() {
        return new Promise((res) => {
          if (ws.readyState === WebSocket.CLOSED) return res();
          ws.once('close', () => res());
          ws.close();
        });
      },
      closed() {
        return new Promise((res) => {
          if (ws.readyState === WebSocket.CLOSED) return res();
          ws.once('close', (code) => res(code));
        });
      },
    };

    ws.once('open', () => resolve(client));
    ws.once('error', reject);
    ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
  });
}
