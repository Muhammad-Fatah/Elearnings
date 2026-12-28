interface AttemptBucket {
  count: number;
  windowStart: number;
  blockedUntil: number;
}

interface RateLimitStore {
  byIpEmail: Map<string, AttemptBucket>;
  byIp: Map<string, AttemptBucket>;
  lastCleanupAt: number;
}

const WINDOW_MS = 15 * 60 * 1000; // 15 menit
const BLOCK_DURATION_MS = 15 * 60 * 1000; // 15 menit
const MAX_ATTEMPTS_PER_IP_EMAIL = 5;
const MAX_ATTEMPTS_PER_IP = 15;
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;
const MAX_MAP_SIZE = 5000;

const globalForRateLimit = globalThis as unknown as {
  loginRateLimitStore?: RateLimitStore;
};

function getStore(): RateLimitStore {
  if (!globalForRateLimit.loginRateLimitStore) {
    globalForRateLimit.loginRateLimitStore = {
      byIpEmail: new Map(),
      byIp: new Map(),
      lastCleanupAt: Date.now(),
    };
  }
  return globalForRateLimit.loginRateLimitStore;
}

function pruneMap(map: Map<string, AttemptBucket>, now: number) {
  for (const [key, bucket] of map.entries()) {
    const expiredWindow = now - bucket.windowStart > WINDOW_MS;
    const expiredBlock = bucket.blockedUntil <= now;
    if (expiredWindow && expiredBlock) {
      map.delete(key);
    }
  }
  // Jaga batas memori agar tidak membengkak
  if (map.size > MAX_MAP_SIZE) {
    const excess = map.size - MAX_MAP_SIZE;
    let removed = 0;
    for (const key of map.keys()) {
      map.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

function maybeCleanup(store: RateLimitStore, now: number) {
  if (now - store.lastCleanupAt < CLEANUP_INTERVAL_MS) return;
  store.lastCleanupAt = now;
  pruneMap(store.byIpEmail, now);
  pruneMap(store.byIp, now);
}

export function extractClientIp(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp.slice(0, 64);

  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp.slice(0, 64);

  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }

  return "unknown";
}

function getRemainingBlockSeconds(
  bucket: AttemptBucket | undefined,
  now: number
): number {
  if (!bucket || bucket.blockedUntil <= now) return 0;
  return Math.max(1, Math.ceil((bucket.blockedUntil - now) / 1000));
}

export interface RateLimitCheckResult {
  allowed: boolean;
  retryAfterSeconds: number;
  remainingAttempts: number;
}

export function checkLoginRateLimit(
  ip: string,
  email: string
): RateLimitCheckResult {
  const now = Date.now();
  const store = getStore();
  maybeCleanup(store, now);

  const ipEmailKey = `${ip}::${email}`;
  const ipBucket = store.byIp.get(ip);
  const ipEmailBucket = store.byIpEmail.get(ipEmailKey);

  const blockedSeconds = Math.max(
    getRemainingBlockSeconds(ipBucket, now),
    getRemainingBlockSeconds(ipEmailBucket, now)
  );

  if (blockedSeconds > 0) {
    return {
      allowed: false,
      retryAfterSeconds: blockedSeconds,
      remainingAttempts: 0,
    };
  }

  const activeCount =
    ipEmailBucket && now - ipEmailBucket.windowStart <= WINDOW_MS
      ? ipEmailBucket.count
      : 0;

  return {
    allowed: true,
    retryAfterSeconds: 0,
    remainingAttempts: Math.max(0, MAX_ATTEMPTS_PER_IP_EMAIL - activeCount),
  };
}

function bumpBucket(
  map: Map<string, AttemptBucket>,
  key: string,
  maxAttempts: number,
  now: number
): AttemptBucket {
  const existing = map.get(key);
  if (!existing || now - existing.windowStart > WINDOW_MS) {
    const next: AttemptBucket = {
      count: 1,
      windowStart: now,
      blockedUntil: 0,
    };
    map.set(key, next);
    return next;
  }

  existing.count += 1;
  if (existing.count >= maxAttempts) {
    existing.blockedUntil = now + BLOCK_DURATION_MS;
  }
  map.set(key, existing);
  return existing;
}

export function recordLoginFailure(
  ip: string,
  email: string
): RateLimitCheckResult {
  const now = Date.now();
  const store = getStore();
  maybeCleanup(store, now);

  const ipEmailKey = `${ip}::${email}`;
  const ipEmailBucket = bumpBucket(
    store.byIpEmail,
    ipEmailKey,
    MAX_ATTEMPTS_PER_IP_EMAIL,
    now
  );
  const ipBucket = bumpBucket(store.byIp, ip, MAX_ATTEMPTS_PER_IP, now);

  const blockedSeconds = Math.max(
    getRemainingBlockSeconds(ipEmailBucket, now),
    getRemainingBlockSeconds(ipBucket, now)
  );

  if (blockedSeconds > 0) {
    return {
      allowed: false,
      retryAfterSeconds: blockedSeconds,
      remainingAttempts: 0,
    };
  }

  return {
    allowed: true,
    retryAfterSeconds: 0,
    remainingAttempts: Math.max(
      0,
      MAX_ATTEMPTS_PER_IP_EMAIL - ipEmailBucket.count
    ),
  };
}

export function clearLoginFailures(ip: string, email: string) {
  const store = getStore();
  store.byIpEmail.delete(`${ip}::${email}`);
}

export function formatRetryAfterIndonesian(seconds: number): string {
  const safeSeconds = Math.max(1, Math.ceil(seconds));
  if (safeSeconds < 60) {
    return `${safeSeconds} detik`;
  }
  const minutes = Math.ceil(safeSeconds / 60);
  return `${minutes} menit`;
}
