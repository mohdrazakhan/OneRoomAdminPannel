import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    doc,
    getDoc,
    collection,
    collectionGroup,
    getDocs,
    getCountFromServer,
} from 'firebase/firestore';
import {
    subDays,
    startOfDay,
    format,
    formatDistanceToNow,
    isAfter,
} from 'date-fns';
import { db } from '../config/firebase';
import {
    countSubcollectionAcrossDocs,
    fetchSubcollectionAcrossDocsWithStatus,
} from '../utils/firestoreBatch';
import { getCachedUsers, getCachedRooms } from '../utils/dataLoaders';
import './AnalyticsPage.css';

const CACHE_KEY = 'oneroom_analytics_cache_v4';
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

const RANGES = [
    { id: '7d', label: '7D', days: 7 },
    { id: '30d', label: '30D', days: 30 },
    { id: '90d', label: '90D', days: 90 },
    { id: 'all', label: 'All Time', days: null },
];

const CATEGORY_COLORS = ['#818cf8', '#06b6d4', '#8b5cf6', '#34d399', '#f59e0b', '#f87171'];

function toMillis(ts) {
    if (!ts) return null;
    if (typeof ts === 'number') return ts;
    if (typeof ts?.toDate === 'function') return ts.toDate().getTime();
    if (typeof ts?.seconds === 'number') return ts.seconds * 1000;
    const parsed = Date.parse(ts);
    return Number.isFinite(parsed) ? parsed : null;
}

function readCache() {
    try {
        const raw = localStorage.getItem(CACHE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || !parsed.timestamp || !parsed.core) {
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

function writeCache(payload) {
    try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
    } catch {
        // Ignore quota errors (e.g., very large datasets)
    }
}

function formatINR(value) {
    const num = Number(value || 0);
    return `₹${num.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}

function formatCompactINR(value) {
    const num = Number(value || 0);
    if (!Number.isFinite(num)) return '₹∞';
    if (Math.abs(num) >= 1e12) return `₹${num.toExponential(2)}`;
    if (num >= 10000000) return `₹${(num / 10000000).toFixed(2)}Cr`;
    if (num >= 100000) return `₹${(num / 100000).toFixed(2)}L`;
    return formatINR(num);
}

function normalizeBugStatus(raw) {
    const s = String(raw || 'open').toLowerCase().trim();
    if (s === 'in progress' || s === 'inprogress' || s === 'working' || s === 'in-progress') return 'in-progress';
    if (s === 'resolved' || s === 'fixed' || s === 'done') return 'resolved';
    if (s === 'closed' || s === 'wontfix' || s === 'rejected' || s === 'duplicate') return 'closed';
    return 'open';
}

function isPermissionError(err) {
    const code = err?.code || '';
    const msg = String(err?.message || '').toLowerCase();
    return code === 'permission-denied' || msg.includes('missing or insufficient permissions');
}

function buildTrendBuckets(userTimes, roomTimes, rangeId) {
    const now = startOfDay(new Date());
    let numBuckets;
    let bucketDays;
    let labelFmt;

    if (rangeId === '7d') {
        numBuckets = 7;
        bucketDays = 1;
        labelFmt = 'EEE';
    } else if (rangeId === '30d') {
        numBuckets = 10;
        bucketDays = 3;
        labelFmt = 'd MMM';
    } else if (rangeId === '90d') {
        numBuckets = 12;
        bucketDays = 7;
        labelFmt = 'd MMM';
    } else {
        // All time: last 12 weeks for clean readability
        numBuckets = 12;
        bucketDays = 7;
        labelFmt = 'd MMM';
    }

    const totalDays = numBuckets * bucketDays;
    const startMs = subDays(now, totalDays - 1).getTime();
    const bucketMs = bucketDays * 24 * 60 * 60 * 1000;

    const buckets = Array.from({ length: numBuckets }, (_, i) => {
        const bStart = startMs + i * bucketMs;
        const bEnd = bStart + bucketMs - 1;
        return {
            key: String(bStart),
            label: format(new Date(bStart), labelFmt),
            fullLabel: bucketDays === 1
                ? format(new Date(bStart), 'MMM d, yyyy')
                : `${format(new Date(bStart), 'MMM d')} – ${format(new Date(bEnd), 'MMM d')}`,
            users: 0,
            rooms: 0,
        };
    });

    const addToBucket = (times, field) => {
        times.forEach(t => {
            if (!t || t < startMs) return;
            const idx = Math.floor((t - startMs) / bucketMs);
            if (idx >= 0 && idx < numBuckets) {
                buckets[idx][field]++;
            }
        });
    };

    addToBucket(userTimes, 'users');
    addToBucket(roomTimes, 'rooms');
    return buckets;
}

function MetricBar({ label, value, total, color }) {
    const pct = total > 0 ? Math.round((value / total) * 100) : 0;
    return (
        <div className="an-bar-row">
            <div className="an-bar-head">
                <span className="an-bar-label">{label}</span>
                <span className="an-bar-val">
                    {value.toLocaleString('en-IN')} <span className="an-bar-pct">({pct}%)</span>
                </span>
            </div>
            <div className="an-bar-track">
                <div className="an-bar-fill" style={{ width: `${pct}%`, background: color }} />
            </div>
        </div>
    );
}

function SkeletonBlock({ height = 24, width = '100%' }) {
    return <div className="an-skeleton" style={{ height, width }} aria-hidden="true" />;
}

function GrowthTrendChart({ buckets, rangeLabel }) {
    const [hoveredIdx, setHoveredIdx] = useState(null);
    const maxVal = Math.max(1, ...buckets.map(b => Math.max(b.users, b.rooms)));
    const totalUsers = buckets.reduce((acc, b) => acc + b.users, 0);
    const totalRooms = buckets.reduce((acc, b) => acc + b.rooms, 0);
    const active = hoveredIdx !== null ? buckets[hoveredIdx] : null;

    return (
        <div className="an-card an-card-wide">
            <div className="an-card-header-row">
                <div>
                    <h3>Growth Activity ({rangeLabel === 'All Time' ? 'Last 12 Weeks' : `Last ${rangeLabel}`})</h3>
                    <p className="an-card-desc">
                        <span className="an-dot an-dot-users" /> {totalUsers.toLocaleString('en-IN')} new users
                        <span className="an-sep">·</span>
                        <span className="an-dot an-dot-rooms" /> {totalRooms.toLocaleString('en-IN')} rooms &amp; trips created
                    </p>
                </div>
                {active && (
                    <div className="an-chart-readout">
                        <span className="an-chart-date">{active.fullLabel}</span>
                        <span><strong>{active.users}</strong> users</span>
                        <span><strong>{active.rooms}</strong> rooms</span>
                    </div>
                )}
            </div>

            <div className="an-chart-wrap" onMouseLeave={() => setHoveredIdx(null)}>
                <div className="an-chart-grid">
                    <span>{maxVal}</span>
                    <span>{Math.round(maxVal / 2)}</span>
                    <span>0</span>
                </div>
                <div className="an-chart-bars">
                    {buckets.map((b, i) => {
                        const uHeight = b.users > 0 ? Math.max(4, Math.round((b.users / maxVal) * 100)) : 0;
                        const rHeight = b.rooms > 0 ? Math.max(4, Math.round((b.rooms / maxVal) * 100)) : 0;
                        const isHovered = hoveredIdx === i;
                        return (
                            <div
                                key={b.key}
                                className={`an-chart-col ${isHovered ? 'is-hovered' : ''}`}
                                onMouseEnter={() => setHoveredIdx(i)}
                            >
                                <div className="an-chart-col-bars">
                                    <div
                                        className="an-col-bar an-col-users"
                                        style={{ height: `${uHeight}%` }}
                                        title={`${b.fullLabel}: ${b.users} users`}
                                    />
                                    <div
                                        className="an-col-bar an-col-rooms"
                                        style={{ height: `${rHeight}%` }}
                                        title={`${b.fullLabel}: ${b.rooms} rooms`}
                                    />
                                </div>
                                <span className="an-chart-label">{b.label}</span>
                            </div>
                        );
                    })}
                </div>
            </div>
        </div>
    );
}

/**
 * Fetch Phase 1: fast top-level collections (7 parallel calls).
 * Compact JSON shape so it caches cleanly in localStorage.
 */
async function fetchCoreAnalytics() {
    const [
        usersSnap,
        roomsSnap,
        bugsSnap,
        commProfilesSnap,
        commPoolCountRes,
        commMarketSnap,
        commBlocksCountRes,
    ] = await Promise.all([
        getDocs(collection(db, 'users')),
        getDocs(collection(db, 'rooms')),
        getDocs(collection(db, 'bug_reports')),
        getDocs(collection(db, 'community_profiles')).catch(() => ({ docs: [] })),
        getCountFromServer(collection(db, 'community_pool_messages'))
            .then(s => s.data().count || 0)
            .catch(() => 0),
        getDocs(collection(db, 'community_market_items')).catch(() => ({ docs: [] })),
        getCountFromServer(collection(db, 'community_chat_blocks'))
            .then(s => s.data().count || 0)
            .catch(() => 0),
    ]);

    const users = usersSnap.docs.map(d => {
        const x = d.data();
        return {
            t: toMillis(x.createdAt),
            tier: (x.subscriptionTier || 'free').toLowerCase(),
        };
    });

    const activeUserIds = new Set();
    let totalMembers = 0;
    const rooms = roomsSnap.docs.map(d => {
        const x = d.data();
        const members = Array.isArray(x.members) ? x.members : [];
        totalMembers += members.length;
        members.forEach(uid => activeUserIds.add(uid));
        return {
            t: toMillis(x.createdAt),
            isTrip: x.settings?.isTrip === true,
            m: members.length,
        };
    });

    const bugs = bugsSnap.docs.map(d => {
        const x = d.data();
        return {
            t: toMillis(x.createdAt),
            s: normalizeBugStatus(x.status),
        };
    });

    const commRoles = { user: 0, moderator: 0, admin: 0, creator: 0 };
    const commGenders = { male: 0, female: 0, other: 0, unspecified: 0 };
    commProfilesSnap.docs.forEach(d => {
        const p = d.data();
        const r = (p.role || 'user').toLowerCase();
        if (commRoles[r] !== undefined) commRoles[r]++;
        else commRoles.user++;
        const g = (p.gender || 'unspecified').toLowerCase();
        if (commGenders[g] !== undefined) commGenders[g]++;
        else commGenders.unspecified++;
    });

    const marketAvailable = commMarketSnap.docs.filter(d => {
        const m = d.data();
        return !m.isSold && m.status !== 'Sold Out' && m.status !== 'Deleted';
    }).length;

    return {
        core: {
            users,
            activeUsers: activeUserIds.size,
            totalMembers,
            rooms,
            bugs,
            commCount: commProfilesSnap.docs.length,
            commRoles,
            commGenders,
            commPoolCount: commPoolCountRes,
            commMarketCount: commMarketSnap.docs.length,
            marketAvailable,
            commBlocksCount: commBlocksCountRes,
        },
        userIds: usersSnap.docs.map(d => d.id),
        roomIds: roomsSnap.docs.map(d => d.id),
    };
}

/**
 * Fetch Phase 2: subcollection metrics using single collectionGroup queries &
 * server-side aggregations first (7 queries instead of 2,779).
 * Falls back cleanly per subcollection if collectionGroup rules aren't deployed yet.
 */
async function fetchDeepAnalytics(roomIds, userIds) {
    let usedFallback = false;
    const failedSources = [];

    // Single collectionGroup read computes count, sum, and compact activity tuples
    // (0 PII cached — only [timestampMs, userId, roomId, amount])
    const runAmountCollection = async (label, parentCol, parentIds, subcol, trackEvents = false) => {
        const summarize = (entries) => {
            let total = 0;
            const events = [];
            entries.forEach(({ parentId, data }) => {
                const amt = Number(data?.amount || 0);
                total += amt;
                if (trackEvents) {
                    const uid = data?.payerId || data?.paidBy || '';
                    const rid = parentId || data?.roomId || '';
                    if (uid || rid) events.push([toMillis(data?.createdAt), uid, rid, amt]);
                }
            });
            return { count: entries.length, total, events };
        };

        try {
            const snap = await getDocs(collectionGroup(db, subcol));
            return summarize(
                snap.docs.map(d => ({
                    parentId: d.ref.parent?.parent?.id || '',
                    data: d.data(),
                }))
            );
        } catch (err) {
            if (isPermissionError(err)) {
                usedFallback = true;
                const res = await fetchSubcollectionAcrossDocsWithStatus(parentCol, parentIds, subcol, 35);
                if (res.failed > 0 && res.failed === parentIds.length) {
                    failedSources.push(label);
                }
                return summarize(res.docs.map(({ parentId, data }) => ({ parentId, data })));
            }
            failedSources.push(label);
            return { count: 0, total: 0, events: [] };
        }
    };

    const runCount = async (label, parentCol, parentIds, subcol) => {
        try {
            const snap = await getCountFromServer(collectionGroup(db, subcol));
            return Number(snap.data().count || 0);
        } catch (err) {
            if (isPermissionError(err)) {
                usedFallback = true;
                const res = await countSubcollectionAcrossDocs(parentCol, parentIds, subcol, 40);
                if (res.failed > 0 && res.failed === parentIds.length) {
                    failedSources.push(label);
                }
                return res.total;
            }
            failedSources.push(label);
            return 0;
        }
    };

    const runTasks = async () => {
        try {
            const snap = await getDocs(collectionGroup(db, 'tasks'));
            let completed = 0;
            const events = [];
            snap.docs.forEach(d => {
                const data = d.data();
                if (data.isCompleted || data.status === 'completed') completed++;
                const uid = data?.createdBy || '';
                const rid = d.ref.parent?.parent?.id || data?.roomId || '';
                if (uid || rid) events.push([toMillis(data?.createdAt), uid, rid]);
            });
            return { total: snap.size, completed, events };
        } catch (err) {
            if (isPermissionError(err)) {
                usedFallback = true;
                const res = await fetchSubcollectionAcrossDocsWithStatus('rooms', roomIds, 'tasks', 35);
                if (res.failed > 0 && res.failed === roomIds.length) {
                    failedSources.push('Tasks');
                }
                let completed = 0;
                const events = [];
                res.docs.forEach(({ parentId, data }) => {
                    if (data.isCompleted || data.status === 'completed') completed++;
                    const uid = data?.createdBy || '';
                    if (uid || parentId) events.push([toMillis(data?.createdAt), uid, parentId || '']);
                });
                return { total: res.docs.length, completed, events };
            }
            failedSources.push('Tasks');
            return { total: 0, completed: 0, events: [] };
        }
    };

    const runExpenses = async () => {
        try {
            const snap = await getDocs(collectionGroup(db, 'expenses'));
            let totalAmount = 0;
            const categories = {};
            const items = [];
            snap.docs.forEach(d => {
                const e = d.data();
                const amt = Number(e.amount || 0);
                totalAmount += amt;
                const cat = e.category || 'Other';
                categories[cat] = (categories[cat] || 0) + 1;
                items.push([
                    toMillis(e.createdAt),
                    amt,
                    cat,
                    e.paidBy || '',
                    d.ref.parent?.parent?.id || e.roomId || '',
                ]);
            });
            return { count: snap.size, total: totalAmount, categories, items };
        } catch (err) {
            if (isPermissionError(err)) {
                usedFallback = true;
                const res = await fetchSubcollectionAcrossDocsWithStatus('rooms', roomIds, 'expenses', 35);
                if (res.failed > 0 && res.failed === roomIds.length) {
                    failedSources.push('Room Expenses');
                }
                let totalAmount = 0;
                const categories = {};
                const items = [];
                res.docs.forEach(({ parentId, data: e }) => {
                    const amt = Number(e.amount || 0);
                    totalAmount += amt;
                    const cat = e.category || 'Other';
                    categories[cat] = (categories[cat] || 0) + 1;
                    items.push([
                        toMillis(e.createdAt),
                        amt,
                        cat,
                        e.paidBy || '',
                        parentId || e.roomId || '',
                    ]);
                });
                return { count: res.docs.length, total: totalAmount, categories, items };
            }
            failedSources.push('Room Expenses');
            return { count: 0, total: 0, categories: {}, items: [] };
        }
    };

    const [
        expenses,
        tasks,
        payments,
        chatsCount,
        personal,
        udhar,
        fixedBillsCount,
    ] = await Promise.all([
        runExpenses(),
        runTasks(),
        runAmountCollection('Settlements', 'rooms', roomIds, 'payments', true),
        runCount('Room Chats', 'rooms', roomIds, 'chats'),
        runAmountCollection('Personal Expense', 'users', userIds, 'personal_expenses', false),
        runAmountCollection('Udhar', 'users', userIds, 'udhar_transactions', false),
        runCount('Fixed Bills', 'users', userIds, 'fixed_bills'),
    ]);

    return {
        deep: {
            expensesCount: expenses.count,
            roomExpenseTotal: expenses.total,
            expenseCategories: expenses.categories,
            // Compact tuples [ts, amt, cat, userId, roomId] — zero PII in localStorage
            expenseSamples: expenses.items.length <= 4000 ? expenses.items : null,
            paymentSamples: payments.events.length <= 4000 ? payments.events : null,
            taskSamples: tasks.events.length <= 4000 ? tasks.events : null,
            paymentsCount: payments.count,
            paymentTotal: payments.total,
            tasksCount: tasks.total,
            completedTasks: tasks.completed,
            chatsCount,
            personalCount: personal.count,
            personalTotal: personal.total,
            udharCount: udhar.count,
            udharTotal: udhar.total,
            fixedBillsCount,
        },
        meta: {
            usedFallback,
            failedSources,
        },
    };
}

export default function AnalyticsPage() {
    const navigate = useNavigate();
    const [initialCache] = useState(() => readCache());

    const [core, setCore] = useState(initialCache?.core || null);
    const [deep, setDeep] = useState(initialCache?.deep || null);
    const [meta, setMeta] = useState(initialCache?.meta || { usedFallback: false, failedSources: [] });
    const [lastUpdated, setLastUpdated] = useState(initialCache?.timestamp || null);
    const [loadTimeMs, setLoadTimeMs] = useState(initialCache?.loadTimeMs || null);

    const [coreLoading, setCoreLoading] = useState(!initialCache?.core);
    const [deepLoading, setDeepLoading] = useState(!initialCache?.deep);
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState(null);
    const [range, setRange] = useState('30d');
    const [tick, setTick] = useState(0);
    const [nameDirectory, setNameDirectory] = useState({ users: {}, rooms: {} });

    const mountedRef = useRef(true);
    const reqIdRef = useRef(0);
    const hasCoreRef = useRef(Boolean(initialCache?.core));

    useEffect(() => {
        mountedRef.current = true;
        const interval = setInterval(() => setTick(t => t + 1), 30000);
        return () => {
            mountedRef.current = false;
            clearInterval(interval);
        };
    }, []);

    const loadAll = useCallback(async ({ force = false } = {}) => {
        const currentCache = readCache();
        if (!force && currentCache && Date.now() - currentCache.timestamp < CACHE_TTL_MS && currentCache.deep) {
            if (!mountedRef.current) return;
            hasCoreRef.current = true;
            setCore(currentCache.core);
            setDeep(currentCache.deep);
            setMeta(currentCache.meta || { usedFallback: false, failedSources: [] });
            setLastUpdated(currentCache.timestamp);
            setLoadTimeMs(currentCache.loadTimeMs || null);
            setCoreLoading(false);
            setDeepLoading(false);
            setRefreshing(false);
            return;
        }

        const myReqId = ++reqIdRef.current;
        const t0 = performance.now();
        setError(null);
        if (force || hasCoreRef.current) setRefreshing(true);
        if (!hasCoreRef.current) setCoreLoading(true);
        setDeepLoading(true);

        try {
            const { core: nextCore, userIds, roomIds } = await fetchCoreAnalytics();
            if (!mountedRef.current || reqIdRef.current !== myReqId) return;

            hasCoreRef.current = true;
            setCore(nextCore);
            setCoreLoading(false);

            const { deep: nextDeep, meta: nextMeta } = await fetchDeepAnalytics(roomIds, userIds);
            if (!mountedRef.current || reqIdRef.current !== myReqId) return;

            const elapsed = Math.round(performance.now() - t0);
            const ts = Date.now();
            setDeep(nextDeep);
            setMeta(nextMeta);
            setLastUpdated(ts);
            setLoadTimeMs(elapsed);
            setDeepLoading(false);
            setRefreshing(false);

            writeCache({
                timestamp: ts,
                loadTimeMs: elapsed,
                core: nextCore,
                deep: nextDeep,
                meta: nextMeta,
            });
        } catch (err) {
            console.error('Failed to load analytics:', err);
            if (!mountedRef.current || reqIdRef.current !== myReqId) return;
            setError(err?.message || 'Unable to load platform analytics.');
            setCoreLoading(false);
            setDeepLoading(false);
            setRefreshing(false);
        }
    }, []);

    useEffect(() => {
        const isFresh =
            initialCache &&
            Date.now() - initialCache.timestamp < CACHE_TTL_MS &&
            Boolean(initialCache.deep);
        if (isFresh) return;

        const timer = setTimeout(() => {
            loadAll({ force: false });
        }, 0);
        return () => clearTimeout(timer);
    }, [initialCache, loadAll]);

    const activeRangeObj = RANGES.find(r => r.id === range) || RANGES[1];

    const computed = useMemo(() => {
        if (!core) return null;

        const now = new Date();
        const d7 = subDays(now, 7);
        const d30 = subDays(now, 30);
        const cutoff = activeRangeObj.days ? subDays(now, activeRangeObj.days) : null;
        const inRange = ms => !cutoff || (ms !== null && isAfter(new Date(ms), cutoff));

        const usersCount = core.users.length;
        const new7d = core.users.filter(u => u.t && isAfter(new Date(u.t), d7)).length;
        const new30d = core.users.filter(u => u.t && isAfter(new Date(u.t), d30)).length;
        const usersInRange = core.users.filter(u => inRange(u.t)).length;

        const tiers = { free: 0, standard: 0, plus: 0 };
        core.users.forEach(u => {
            if (tiers[u.tier] !== undefined) tiers[u.tier]++;
            else tiers.free++;
        });
        const paidUsers = tiers.standard + tiers.plus;

        const roomsCount = core.rooms.length;
        const filteredRooms = core.rooms.filter(r => inRange(r.t));
        const tripsAll = core.rooms.filter(r => r.isTrip).length;
        const regularAll = roomsCount - tripsAll;
        const tripsInRange = filteredRooms.filter(r => r.isTrip).length;
        const avgMembers = roomsCount > 0 ? (core.totalMembers / roomsCount).toFixed(1) : '0';

        const bugStatuses = { open: 0, 'in-progress': 0, resolved: 0, closed: 0 };
        const filteredBugs = core.bugs.filter(b => inRange(b.t));
        filteredBugs.forEach(b => {
            if (bugStatuses[b.s] !== undefined) bugStatuses[b.s]++;
            else bugStatuses.open++;
        });
        const resolvedRate = filteredBugs.length > 0
            ? Math.round(((bugStatuses.resolved + bugStatuses.closed) / filteredBugs.length) * 100)
            : 0;

        // Expense breakdown reacts to selected date range when samples are present
        let expCount = deep?.expensesCount || 0;
        let expTotal = deep?.roomExpenseTotal || 0;
        let catMap = deep?.expenseCategories || {};
        if (deep?.expenseSamples && cutoff) {
            expCount = 0;
            expTotal = 0;
            catMap = {};
            deep.expenseSamples.forEach(([t, amt, cat]) => {
                if (inRange(t)) {
                    expCount++;
                    expTotal += Number(amt || 0);
                    catMap[cat] = (catMap[cat] || 0) + 1;
                }
            });
        }
        const expenseCategories = Object.entries(catMap)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 6);

        const trendBuckets = buildTrendBuckets(
            core.users.map(u => u.t),
            core.rooms.map(r => r.t),
            range
        );

        // Compute Most Active Users & Most Active Rooms dynamically for the selected range
        const userStats = new Map();
        const roomStats = new Map();
        const bump = (map, id, field, amt = 0) => {
            if (!id) return;
            let row = map.get(id);
            if (!row) {
                row = { id, total: 0, expenses: 0, payments: 0, tasks: 0, volume: 0 };
                map.set(id, row);
            }
            row.total++;
            row[field]++;
            row.volume += Number(amt || 0);
        };

        (deep?.expenseSamples || []).forEach(([t, amt, _cat, uid, rid]) => {
            void _cat;
            if (!inRange(t)) return;
            bump(userStats, uid, 'expenses', amt);
            bump(roomStats, rid, 'expenses', amt);
        });
        (deep?.paymentSamples || []).forEach(([t, uid, rid, amt]) => {
            if (!inRange(t)) return;
            bump(userStats, uid, 'payments', amt);
            bump(roomStats, rid, 'payments', amt);
        });
        (deep?.taskSamples || []).forEach(([t, uid, rid]) => {
            if (!inRange(t)) return;
            bump(userStats, uid, 'tasks', 0);
            bump(roomStats, rid, 'tasks', 0);
        });

        const topUsers = [...userStats.values()]
            .sort((a, b) => b.total - a.total || b.volume - a.volume)
            .slice(0, 5);
        const topRooms = [...roomStats.values()]
            .sort((a, b) => b.total - a.total || b.volume - a.volume)
            .slice(0, 5);

        return {
            usersCount,
            usersInRange,
            new7d,
            new30d,
            paidUsers,
            tiers,
            activeUsers: core.activeUsers,
            roomsCount,
            roomsInRange: filteredRooms.length,
            tripsInRange,
            regularRooms: regularAll,
            trips: tripsAll,
            avgMembers,
            bugsTotal: core.bugs.length,
            bugsInRange: filteredBugs.length,
            bugStatuses,
            resolvedRate,
            expCount,
            expTotal,
            expenseCategories,
            trendBuckets,
            topUsers,
            topRooms,
        };
    }, [core, deep, range, activeRangeObj.days]);

    // Resolve display names ONLY in memory for top 5 users & rooms (never cached in localStorage)
    useEffect(() => {
        if (!computed) return;
        const cachedUsers = getCachedUsers()?.data || [];
        const cachedRooms = getCachedRooms()?.data || [];
        const cachedUserMap = Object.fromEntries(
            cachedUsers.map(u => [u.id, u.displayName || u.email || u.phoneNumber || 'User'])
        );
        const cachedRoomMap = Object.fromEntries(
            cachedRooms.map(r => [r.id, r.name || 'Unnamed Room'])
        );

        const missingUids = computed.topUsers
            .map(u => u.id)
            .filter(id => id && !nameDirectory.users[id]);
        const missingRids = computed.topRooms
            .map(r => r.id)
            .filter(id => id && !nameDirectory.rooms[id]);

        if (missingUids.length === 0 && missingRids.length === 0) return;

        let cancelled = false;
        const resolve = async () => {
            const nextUsers = {};
            const nextRooms = {};
            await Promise.all([
                ...missingUids.map(async uid => {
                    if (cachedUserMap[uid]) {
                        nextUsers[uid] = cachedUserMap[uid];
                        return;
                    }
                    try {
                        const snap = await getDoc(doc(db, 'users', uid));
                        if (snap.exists()) {
                            const d = snap.data();
                            nextUsers[uid] = d.displayName || d.email || d.phoneNumber || 'User';
                        } else {
                            nextUsers[uid] = 'Deleted user';
                        }
                    } catch {
                        nextUsers[uid] = uid.slice(0, 8);
                    }
                }),
                ...missingRids.map(async rid => {
                    if (cachedRoomMap[rid]) {
                        nextRooms[rid] = cachedRoomMap[rid];
                        return;
                    }
                    try {
                        const snap = await getDoc(doc(db, 'rooms', rid));
                        nextRooms[rid] = snap.exists() ? (snap.data().name || 'Unnamed Room') : 'Deleted room';
                    } catch {
                        nextRooms[rid] = rid.slice(0, 8);
                    }
                }),
            ]);
            if (cancelled) return;
            setNameDirectory(prev => ({
                users: { ...prev.users, ...nextUsers },
                rooms: { ...prev.rooms, ...nextRooms },
            }));
        };
        void resolve();
        return () => { cancelled = true; };
    }, [computed, nameDirectory.users, nameDirectory.rooms]);

    const updatedLabel = useMemo(() => {
        void tick;
        if (!lastUpdated) return null;
        return formatDistanceToNow(new Date(lastUpdated), { addSuffix: true });
    }, [lastUpdated, tick]);

    const handleExportCsv = useCallback(() => {
        if (!computed || !core) return;
        const rows = [
            ['Metric', 'Value', 'Range'],
            ['Total Users', computed.usersCount, 'All Time'],
            ['New Users', computed.usersInRange, activeRangeObj.label],
            ['Active Users in Rooms', computed.activeUsers, 'All Time'],
            ['Paid Users (Standard + Plus)', computed.paidUsers, 'All Time'],
            ['Total Rooms & Trips', computed.roomsCount, 'All Time'],
            ['New Rooms & Trips', computed.roomsInRange, activeRangeObj.label],
            ['Regular Rooms', computed.regularRooms, 'All Time'],
            ['Trips', computed.trips, 'All Time'],
            ['Avg Members per Room', computed.avgMembers, 'All Time'],
            ['Room Expense Volume (INR)', Math.round(computed.expTotal), activeRangeObj.label],
            ['Room Expense Count', computed.expCount, activeRangeObj.label],
            ['Settlements Volume (INR)', Math.round(deep?.paymentTotal || 0), 'All Time'],
            ['Settlements Count', deep?.paymentsCount || 0, 'All Time'],
            ['Personal Expenses Volume (INR)', Math.round(deep?.personalTotal || 0), 'All Time'],
            ['Personal Expenses Count', deep?.personalCount || 0, 'All Time'],
            ['Udhar Volume (INR)', Math.round(deep?.udharTotal || 0), 'All Time'],
            ['Udhar Count', deep?.udharCount || 0, 'All Time'],
            ['Fixed Bills Count', deep?.fixedBillsCount || 0, 'All Time'],
            ['Room Chat Messages', deep?.chatsCount || 0, 'All Time'],
            ['Room Tasks Total', deep?.tasksCount || 0, 'All Time'],
            ['Room Tasks Completed', deep?.completedTasks || 0, 'All Time'],
            ['Community Profiles', core.commCount, 'All Time'],
            ['Community Pool Messages', core.commPoolCount, 'All Time'],
            ['Market Items Available', core.marketAvailable, 'All Time'],
            ['Active Chat Blocks', core.commBlocksCount, 'All Time'],
            ['Bug Reports', computed.bugsInRange, activeRangeObj.label],
            ['Bugs Open', computed.bugStatuses.open, activeRangeObj.label],
            ['Bugs In Progress', computed.bugStatuses['in-progress'], activeRangeObj.label],
            ['Bugs Resolved', computed.bugStatuses.resolved, activeRangeObj.label],
            ['Bugs Closed', computed.bugStatuses.closed, activeRangeObj.label],
        ];
        const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `oneroom-analytics-${range}-${format(new Date(), 'yyyy-MM-dd')}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    }, [computed, core, deep, range, activeRangeObj.label]);

    if (coreLoading && !computed) {
        return (
            <div className="analytics-page animate-fade-in">
                <div className="an-header">
                    <div>
                        <h1 className="page-title">
                            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
                            Platform Analytics
                        </h1>
                        <p className="page-subtitle">Loading live usage, financial volume, and community health...</p>
                    </div>
                </div>
                <div className="an-kpi-grid">
                    {[1, 2, 3, 4].map(i => (
                        <div key={i} className="an-kpi-card">
                            <SkeletonBlock height={12} width="55%" />
                            <SkeletonBlock height={32} width="45%" />
                            <SkeletonBlock height={12} width="80%" />
                        </div>
                    ))}
                </div>
                <div className="an-card an-card-wide" style={{ marginBottom: 20 }}>
                    <SkeletonBlock height={20} width="30%" />
                    <SkeletonBlock height={180} width="100%" />
                </div>
                <div className="an-grid">
                    {[1, 2, 3, 4].map(i => (
                        <div key={i} className="an-card">
                            <SkeletonBlock height={18} width="50%" />
                            <SkeletonBlock height={14} width="100%" />
                            <SkeletonBlock height={14} width="85%" />
                            <SkeletonBlock height={14} width="70%" />
                        </div>
                    ))}
                </div>
            </div>
        );
    }

    if (error && !computed) {
        return (
            <div className="analytics-page">
                <div className="empty-state">
                    <h3>Failed to load analytics</h3>
                    <p>{error}</p>
                    <button className="an-btn an-btn-primary" style={{ marginTop: 16 }} onClick={() => loadAll({ force: true })}>
                        Retry
                    </button>
                </div>
            </div>
        );
    }

    if (!computed) return null;

    const showPartialBanner = meta.failedSources?.length > 0;
    const showFallbackBanner = meta.usedFallback && !deepLoading;

    return (
        <div className="analytics-page animate-fade-in">
            <div className="an-header">
                <div className="an-header-left">
                    <h1 className="page-title">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
                        Platform Analytics
                    </h1>
                    <p className="page-subtitle">
                        Live usage, financial volume, community health, and feature adoption
                        {updatedLabel && (
                            <span className="an-sync-meta">
                                {' '}· Updated {updatedLabel}
                                {loadTimeMs !== null ? ` (${(loadTimeMs / 1000).toFixed(1)}s)` : ''}
                            </span>
                        )}
                    </p>
                </div>

                <div className="an-header-controls">
                    <div className="an-range-group" role="tablist" aria-label="Time range">
                        {RANGES.map(r => (
                            <button
                                key={r.id}
                                role="tab"
                                aria-selected={range === r.id}
                                className={`an-range-btn ${range === r.id ? 'is-active' : ''}`}
                                onClick={() => setRange(r.id)}
                            >
                                {r.label}
                            </button>
                        ))}
                    </div>

                    <button
                        className="an-btn"
                        onClick={handleExportCsv}
                        disabled={!computed}
                        title="Export snapshot as CSV"
                    >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                        CSV
                    </button>

                    <button
                        className={`an-btn an-btn-primary ${refreshing || deepLoading ? 'is-busy' : ''}`}
                        onClick={() => loadAll({ force: true })}
                        disabled={refreshing}
                        title="Force refresh live data from Firestore"
                    >
                        <svg className="an-refresh-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/></svg>
                        {refreshing ? 'Syncing…' : deepLoading ? 'Loading details…' : 'Refresh'}
                    </button>
                </div>
            </div>

            {error && (
                <div className="an-banner an-banner-error">
                    <span>Could not refresh live stats: {error}</span>
                    <button onClick={() => loadAll({ force: true })}>Retry</button>
                </div>
            )}

            {showFallbackBanner && (
                <div className="an-banner an-banner-info">
                    <span>
                        Running in compatibility mode because <code>collectionGroup</code> rules aren’t deployed yet.
                        Deploy the updated <code>firestore.rules</code> to cut load time to under 1 second.
                    </span>
                </div>
            )}

            {showPartialBanner && (
                <div className="an-banner an-banner-warn">
                    <span>
                        Some metrics could not be read due to Firestore permissions: <strong>{meta.failedSources.join(', ')}</strong>.
                    </span>
                </div>
            )}

            {/* Top KPI strip */}
            <div className="an-kpi-grid">
                <button className="an-kpi-card an-kpi-clickable" onClick={() => navigate('/users')}>
                    <span className="an-kpi-label">Total Users</span>
                    <span className="an-kpi-value">{computed.usersCount.toLocaleString('en-IN')}</span>
                    <span className="an-kpi-sub">
                        <span className="an-kpi-pill">+{range === 'all' ? computed.new30d : computed.usersInRange}</span>
                        {' '}{range === 'all' ? 'in last 30d' : `in ${activeRangeObj.label}`} · {computed.paidUsers} paid
                    </span>
                </button>

                <button className="an-kpi-card an-kpi-clickable" onClick={() => navigate('/rooms')}>
                    <span className="an-kpi-label">
                        Room Expense Volume {range !== 'all' && deep?.expenseSamples ? `(${activeRangeObj.label})` : ''}
                    </span>
                    {deepLoading && !deep ? (
                        <>
                            <SkeletonBlock height={32} width="65%" />
                            <SkeletonBlock height={12} width="85%" />
                        </>
                    ) : (
                        <>
                            <span className="an-kpi-value" title={formatINR(computed.expTotal)}>
                                {formatCompactINR(computed.expTotal)}
                            </span>
                            <span className="an-kpi-sub">
                                {computed.expCount.toLocaleString('en-IN')} expenses · {(deep?.paymentsCount || 0).toLocaleString('en-IN')} settlements ({formatCompactINR(deep?.paymentTotal || 0)})
                            </span>
                        </>
                    )}
                </button>

                <div className="an-kpi-card">
                    <span className="an-kpi-label">Personal Finance &amp; Udhar</span>
                    {deepLoading && !deep ? (
                        <>
                            <SkeletonBlock height={32} width="60%" />
                            <SkeletonBlock height={12} width="85%" />
                        </>
                    ) : (
                        <>
                            <span className="an-kpi-value" title={formatINR((deep?.personalTotal || 0) + (deep?.udharTotal || 0))}>
                                {formatCompactINR((deep?.personalTotal || 0) + (deep?.udharTotal || 0))}
                            </span>
                            <span className="an-kpi-sub">
                                {(deep?.personalCount || 0).toLocaleString('en-IN')} personal · {(deep?.udharCount || 0).toLocaleString('en-IN')} udhar · {(deep?.fixedBillsCount || 0).toLocaleString('en-IN')} bills
                            </span>
                        </>
                    )}
                </div>

                <div className="an-kpi-card">
                    <span className="an-kpi-label">Engagement</span>
                    {deepLoading && !deep ? (
                        <>
                            <SkeletonBlock height={32} width="50%" />
                            <SkeletonBlock height={12} width="85%" />
                        </>
                    ) : (
                        <>
                            <span className="an-kpi-value">
                                {((deep?.chatsCount || 0) + (deep?.tasksCount || 0)).toLocaleString('en-IN')}
                            </span>
                            <span className="an-kpi-sub">
                                {(deep?.chatsCount || 0).toLocaleString('en-IN')} chats · {(deep?.tasksCount || 0).toLocaleString('en-IN')} tasks ({deep?.completedTasks || 0} done)
                            </span>
                        </>
                    )}
                </div>
            </div>

            {/* Dynamic Growth Chart */}
            <GrowthTrendChart buckets={computed.trendBuckets} rangeLabel={activeRangeObj.label} />

            {/* Most Active Users & Rooms Leaderboards */}
            <div className="an-grid" style={{ marginTop: 20 }}>
                <div className="an-card">
                    <div className="an-card-header-row">
                        <h3>Most Active Users ({activeRangeObj.label})</h3>
                        <button type="button" className="an-link-btn" onClick={() => navigate('/leaderboard')}>Full leaderboard →</button>
                    </div>
                    {deepLoading && !deep ? (
                        <div className="an-bars">
                            <SkeletonBlock height={36} />
                            <SkeletonBlock height={36} />
                            <SkeletonBlock height={36} />
                        </div>
                    ) : computed.topUsers.length === 0 ? (
                        <p className="an-empty">No recorded user activity in this range</p>
                    ) : (
                        <div className="an-leader-list">
                            {computed.topUsers.map((u, idx) => {
                                const name = nameDirectory.users[u.id] || `${u.id.slice(0, 8)}…`;
                                const pct = Math.max(8, Math.round((u.total / computed.topUsers[0].total) * 100));
                                return (
                                    <button
                                        key={u.id}
                                        type="button"
                                        className="an-leader-row"
                                        onClick={() => navigate(`/users/${u.id}`)}
                                    >
                                        <span className={`an-rank rank-${idx + 1}`}>#{idx + 1}</span>
                                        <div className="an-leader-main">
                                            <div className="an-leader-head">
                                                <span className="an-leader-name">{name}</span>
                                                <span className="an-leader-count">{u.total} actions</span>
                                            </div>
                                            <div className="an-leader-sub">
                                                {u.expenses} exp · {u.payments} settled · {u.tasks} tasks
                                                {u.volume > 0 ? ` · ${formatCompactINR(u.volume)}` : ''}
                                            </div>
                                            <div className="an-bar-track">
                                                <div className="an-bar-fill" style={{ width: `${pct}%`, background: 'linear-gradient(90deg, #a993f5, #6f5cd6)' }} />
                                            </div>
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>

                <div className="an-card">
                    <div className="an-card-header-row">
                        <h3>Most Active Rooms ({activeRangeObj.label})</h3>
                        <button type="button" className="an-link-btn" onClick={() => navigate('/leaderboard')}>Full leaderboard →</button>
                    </div>
                    {deepLoading && !deep ? (
                        <div className="an-bars">
                            <SkeletonBlock height={36} />
                            <SkeletonBlock height={36} />
                            <SkeletonBlock height={36} />
                        </div>
                    ) : computed.topRooms.length === 0 ? (
                        <p className="an-empty">No recorded room activity in this range</p>
                    ) : (
                        <div className="an-leader-list">
                            {computed.topRooms.map((r, idx) => {
                                const name = nameDirectory.rooms[r.id] || `${r.id.slice(0, 8)}…`;
                                const pct = Math.max(8, Math.round((r.total / computed.topRooms[0].total) * 100));
                                return (
                                    <button
                                        key={r.id}
                                        type="button"
                                        className="an-leader-row"
                                        onClick={() => navigate(`/rooms/${r.id}`)}
                                    >
                                        <span className={`an-rank rank-${idx + 1}`}>#{idx + 1}</span>
                                        <div className="an-leader-main">
                                            <div className="an-leader-head">
                                                <span className="an-leader-name">{name}</span>
                                                <span className="an-leader-count">{r.total} actions</span>
                                            </div>
                                            <div className="an-leader-sub">
                                                {r.expenses} exp · {r.payments} settled · {r.tasks} tasks
                                                {r.volume > 0 ? ` · ${formatCompactINR(r.volume)}` : ''}
                                            </div>
                                            <div className="an-bar-track">
                                                <div className="an-bar-fill" style={{ width: `${pct}%`, background: 'linear-gradient(90deg, #22d3ee, #0891b2)' }} />
                                            </div>
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>

            {/* Detailed Breakdowns */}
            <div className="an-grid" style={{ marginTop: 20 }}>
                <div className="an-card">
                    <div className="an-card-header-row">
                        <h3>Subscription Tiers &amp; Retention</h3>
                        <button className="an-link-btn" onClick={() => navigate('/users')}>View users →</button>
                    </div>
                    <div className="an-bars">
                        <MetricBar label="Free Plan" value={computed.tiers.free} total={computed.usersCount} color="#64748b" />
                        <MetricBar label="Standard Plan" value={computed.tiers.standard} total={computed.usersCount} color="#f59e0b" />
                        <MetricBar label="Plus Plan" value={computed.tiers.plus} total={computed.usersCount} color="#8b5cf6" />
                        <MetricBar label="Active in Rooms" value={computed.activeUsers} total={computed.usersCount} color="#10b981" />
                    </div>
                </div>

                <div className="an-card">
                    <div className="an-card-header-row">
                        <h3>Rooms &amp; Trips ({computed.roomsCount} total · avg {computed.avgMembers} members)</h3>
                        <button className="an-link-btn" onClick={() => navigate('/rooms')}>View rooms →</button>
                    </div>
                    <div className="an-bars">
                        <MetricBar label="Regular Rooms" value={computed.regularRooms} total={computed.roomsCount} color="#06b6d4" />
                        <MetricBar label="Trips" value={computed.trips} total={computed.roomsCount} color="#8b5cf6" />
                        {deepLoading && !deep ? (
                            <SkeletonBlock height={28} width="100%" />
                        ) : (
                            <MetricBar label="Tasks Completed" value={deep?.completedTasks || 0} total={deep?.tasksCount || 0} color="#10b981" />
                        )}
                    </div>
                    <p className="an-footnote">
                        +{computed.roomsInRange} created in {activeRangeObj.label} ({computed.tripsInRange} trip{computed.tripsInRange === 1 ? '' : 's'})
                    </p>
                </div>

                <div className="an-card">
                    <div className="an-card-header-row">
                        <h3>Top Room Expense Categories {range !== 'all' && deep?.expenseSamples ? `(${activeRangeObj.label})` : ''}</h3>
                    </div>
                    <div className="an-bars">
                        {deepLoading && !deep ? (
                            <>
                                <SkeletonBlock height={22} width="100%" />
                                <SkeletonBlock height={22} width="90%" />
                                <SkeletonBlock height={22} width="75%" />
                                <SkeletonBlock height={22} width="60%" />
                            </>
                        ) : computed.expenseCategories.length === 0 ? (
                            <p className="an-empty">No expense data in this range</p>
                        ) : (
                            computed.expenseCategories.map(([cat, cnt], idx) => (
                                <MetricBar
                                    key={cat}
                                    label={cat}
                                    value={cnt}
                                    total={computed.expCount}
                                    color={CATEGORY_COLORS[idx % CATEGORY_COLORS.length]}
                                />
                            ))
                        )}
                    </div>
                </div>

                <div className="an-card">
                    <div className="an-card-header-row">
                        <h3>Community ({core.commCount} profiles · {core.commPoolCount.toLocaleString('en-IN')} pool msgs)</h3>
                        <button className="an-link-btn" onClick={() => navigate('/community')}>View community →</button>
                    </div>
                    <div className="an-bars">
                        <MetricBar label="Members (user)" value={core.commRoles.user} total={core.commCount} color="#818cf8" />
                        <MetricBar label="Moderators" value={core.commRoles.moderator} total={core.commCount} color="#10b981" />
                        <MetricBar label="Admins / Creators" value={core.commRoles.admin + core.commRoles.creator} total={core.commCount} color="#f59e0b" />
                        <MetricBar label="Market Available" value={core.marketAvailable} total={core.commMarketCount} color="#06b6d4" />
                    </div>
                    <p className="an-footnote">
                        Active chat blocks: {core.commBlocksCount} · Gender split: {core.commGenders.male}M / {core.commGenders.female}F / {core.commGenders.other + core.commGenders.unspecified} other
                    </p>
                </div>

                <div className="an-card">
                    <div className="an-card-header-row">
                        <h3>Bug Tracker Health ({computed.bugsInRange} in {activeRangeObj.label})</h3>
                        <button className="an-link-btn" onClick={() => navigate('/bugs')}>View bugs →</button>
                    </div>
                    <div className="an-bars">
                        <MetricBar label="Open" value={computed.bugStatuses.open} total={computed.bugsInRange} color="#f87171" />
                        <MetricBar label="In Progress" value={computed.bugStatuses['in-progress']} total={computed.bugsInRange} color="#fbbf24" />
                        <MetricBar label="Resolved" value={computed.bugStatuses.resolved} total={computed.bugsInRange} color="#34d399" />
                        <MetricBar label="Closed" value={computed.bugStatuses.closed} total={computed.bugsInRange} color="#94a3b8" />
                    </div>
                    <p className="an-footnote">
                        Resolution rate: <strong>{computed.resolvedRate}%</strong> · All-time reports: {computed.bugsTotal}
                    </p>
                </div>
            </div>
        </div>
    );
}
