import { collection, getDocs } from 'firebase/firestore';
import { db } from '../config/firebase';
import { getCache, setCache, clearCache } from './adminCache';

const USERS_KEY = 'users_list';
const ROOMS_KEY = 'rooms_list';

// Deduplicate concurrent in-flight calls so React StrictMode or parallel tabs
// never fire two identical collection scans at the same time.
const inflight = new Map();

function toDate(ts) {
    if (!ts) return null;
    if (typeof ts?.toDate === 'function') return ts.toDate();
    if (ts instanceof Date) return ts;
    return null;
}

export function getCachedUsers() {
    return getCache(USERS_KEY);
}

export function getCachedRooms() {
    return getCache(ROOMS_KEY);
}

export async function loadUsersList({ force = false } = {}) {
    if (!force) {
        const hit = getCache(USERS_KEY);
        if (hit) return hit;
    } else {
        clearCache(USERS_KEY);
    }

    if (inflight.has(USERS_KEY)) return inflight.get(USERS_KEY);

    const p = getDocs(collection(db, 'users'))
        .then(snap => {
            const list = snap.docs.map(d => {
                const raw = d.data();
                return {
                    id: d.id,
                    ...raw,
                    createdAt: toDate(raw.createdAt),
                    updatedAt: toDate(raw.updatedAt),
                };
            });
            return setCache(USERS_KEY, list);
        })
        .finally(() => {
            inflight.delete(USERS_KEY);
        });

    inflight.set(USERS_KEY, p);
    return p;
}

export async function loadRoomsList({ force = false } = {}) {
    if (!force) {
        const hit = getCache(ROOMS_KEY);
        if (hit) return hit;
    } else {
        clearCache(ROOMS_KEY);
    }

    if (inflight.has(ROOMS_KEY)) return inflight.get(ROOMS_KEY);

    const p = getDocs(collection(db, 'rooms'))
        .then(snap => {
            const list = snap.docs.map(d => {
                const raw = d.data();
                return {
                    id: d.id,
                    ...raw,
                    createdAt: toDate(raw.createdAt),
                };
            });
            return setCache(ROOMS_KEY, list);
        })
        .finally(() => {
            inflight.delete(ROOMS_KEY);
        });

    inflight.set(ROOMS_KEY, p);
    return p;
}

export function buildRoomCounts(rooms) {
    const counts = {};
    (rooms || []).forEach(r => {
        (r.members || []).forEach(uid => {
            counts[uid] = (counts[uid] || 0) + 1;
        });
    });
    return counts;
}

// Neutralize CSV formula injection (=, +, -, @, tab, CR)
export function safeCsvCell(value) {
    const str = String(value ?? '');
    const needsPrefix = /^[=+\-@\t\r]/.test(str);
    const safe = needsPrefix ? `'${str}` : str;
    return `"${safe.replace(/"/g, '""')}"`;
}

export function downloadCsv(filename, headers, rows) {
    const lines = [
        headers.map(safeCsvCell).join(','),
        ...rows.map(r => r.map(safeCsvCell).join(',')),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
}
