// A fake client for ChatHub tests: records everything the hub sends it.
let nextId = 1;

export function fakeClient() {
  const sent = [];
  return {
    id: `client-${nextId++}`,
    sent,
    send(payload) {
      sent.push(payload);
    },
    ofType(type) {
      return sent.filter((m) => m.type === type);
    },
    last(type) {
      const list = type ? sent.filter((m) => m.type === type) : sent;
      return list[list.length - 1];
    },
    clear() {
      sent.length = 0;
    },
  };
}

export const generousLimits = {
  frames: { capacity: 1000, refillPerSecond: 1000 },
  messages: { capacity: 1000, refillPerSecond: 1000 },
  joins: { capacity: 1000, refillPerSecond: 1000 },
  typing: { capacity: 1000, refillPerSecond: 1000 },
};
