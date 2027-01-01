// Shared in-memory cache across Admin Panel pages.
// Keeps navigation instant and prevents duplicate Firestore reads without
// ever persisting PII (emails, phones, names, chat text) to localStorage.

const store = new Map();

export const DEFAULT_TTL_MS = 3 * 60 * 1000; // 3 minutes

export function getCache(key, ttlMs = DEFAULT_TTL_MS) {
    const entry = store.get(key);
    if (!entry) return null;
    if (ttlMs > 0 && Date.now() - entry.timestamp > ttlMs) {
        return null;
    }
    return entry;
}

export function getStaleCache(key) {
    return store.get(key) || null;
}

export function setCache(key, data, meta = {}) {
    const entry = { data, timestamp: Date.now(), ...meta };
    store.set(key, entry);
    return entry;
}

export function clearCache(key) {
    store.delete(key);
}

export function clearAllAdminCaches() {
    store.clear();
    try {
        localStorage.removeItem('oneroom_analytics_cache_v2');
        localStorage.removeItem('oneroom_analytics_cache_v3');
        localStorage.removeItem('oneroom_analytics_cache_v4');
    } catch {
        // Ignore storage errors
    }
}

// Backward-compatible helpers used by OverviewPage
export function getOverviewCache() {
    const entry = getCache('overview', 2 * 60 * 1000);
    return entry ? { ...entry.data, timestamp: entry.timestamp, loadTimeMs: entry.loadTimeMs } : null;
}

export function setOverviewCache(value) {
    const { timestamp: _ts, loadTimeMs, ...rest } = value || {};
    void _ts;
    setCache('overview', rest, { loadTimeMs: loadTimeMs ?? null });
}

export function clearOverviewCache() {
    clearCache('overview');
}
