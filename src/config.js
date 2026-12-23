// Settings come from environment variables, with sensible defaults.

function int(value, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (value === undefined || value === '') return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new RangeError(`Invalid number "${value}" (expected ${min}-${max})`);
  }
  return parsed;
}

function list(value) {
  if (!value) return [];
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function loadConfig(env = process.env) {
  return {
    port: int(env.PORT, 3000, { min: 0, max: 65535 }),
    host: env.HOST || '0.0.0.0',
    dbPath: env.DB_PATH || './data/pulsechat.db',
    historyLimit: int(env.HISTORY_LIMIT, 50, { min: 1, max: 200 }),
    maxMessageLength: int(env.MAX_MESSAGE_LENGTH, 1000, { min: 1, max: 4000 }),
    maxMessagesPerRoom: int(env.MAX_MESSAGES_PER_ROOM, 5000, { min: 10 }),
    maxConnectionsPerIp: int(env.MAX_CONNECTIONS_PER_IP, 20, { min: 1 }),
    allowedOrigins: list(env.ALLOWED_ORIGINS),
    trustProxy: env.TRUST_PROXY === 'true' || env.TRUST_PROXY === '1',
  };
}
