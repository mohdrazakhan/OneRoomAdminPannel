import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { collection, collectionGroup, getDocs, query, limit } from 'firebase/firestore';
import {
    subDays,
    startOfMonth,
    startOfYear,
    format,
    formatDistanceToNow,
} from 'date-fns';
import { db } from '../config/firebase';
import { loadUsersList, loadRoomsList, downloadCsv } from '../utils/dataLoaders';
import { getCache, setCache, clearCache } from '../utils/adminCache';
import Pagination from '../components/Pagination';
import './LeaderboardPage.css';

const CACHE_KEY = 'leaderboard_v2';
const CACHE_TTL_MS = 5 * 60 * 1000;
const PAGE_SIZE = 15;

const TIMEFRAMES = [
    { id: '7d', label: '7D' },
    { id: 'month', label: 'This Month' },
    { id: 'year', label: 'This Year' },
    { id: 'all', label: 'All Time' },
];

const ROOM_TYPES = [
    { id: 'all', label: 'All Types' },
    { id: 'room', label: 'Rooms' },
    { id: 'trip', label: 'Trips' },
];

const ACTION_META = {
    expense: { label: 'Room Exp', color: '#45c997' },
    personal: { label: 'Personal', color: '#e879a6' },
    udhar: { label: 'Udhar', color: '#fbbf24' },
    bill: { label: 'Bill', color: '#fb923c' },
    payment: { label: 'Settled', color: '#22d3ee' },
    chat: { label: 'Chat', color: '#ebb954' },
    task: { label: 'Task', color: '#f4727e' },
    audit: { label: 'Audit', color: '#a993f5' },
    community: { label: 'Community', color: '#7c9cf8' },
    market: { label: 'Market', color: '#38bdf8' },
    presence: { label: 'Active', color: '#34d399' },
};

function toMillis(ts) {
    if (!ts) return null;
    if (typeof ts === 'number') return ts;
    if (typeof ts?.toDate === 'function') return ts.toDate().getTime();
    if (typeof ts?.seconds === 'number') return ts.seconds * 1000;
    const parsed = Date.parse(ts);
    return Number.isFinite(parsed) ? parsed : null;
}

function formatINR(value) {
    const num = Number(value || 0);
    if (!Number.isFinite(num)) return '₹0';
    return `₹${num.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}

function formatCompactINR(value) {
    const num = Number(value || 0);
    if (!Number.isFinite(num)) return '₹0';
    if (Math.abs(num) >= 1e12) return `₹${num.toExponential(2)}`;
    if (num >= 10000000) return `₹${(num / 10000000).toFixed(2)}Cr`;
    if (num >= 100000) return `₹${(num / 100000).toFixed(2)}L`;
    return formatINR(num);
}

function compactAgo(ms) {
    if (!ms) return '—';
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 60) return 'just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 30) return `${diffDay}d ago`;
    return format(new Date(ms), 'MMM d, yyyy');
}

function dayKey(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function getCutoffMs(timeframeId) {
    const now = new Date();
    if (timeframeId === '7d') return subDays(now, 7).getTime();
    if (timeframeId === 'month') return startOfMonth(now).getTime();
    if (timeframeId === 'year') return startOfYear(now).getTime();
    return 0;
}

function isPermissionError(err) {
    const code = err?.code || '';
    const msg = String(err?.message || '').toLowerCase();
    return code === 'permission-denied' || msg.includes('missing or insufficient permissions');
}

async function fetchLeaderboardData({ force = false, includeDeep = false } = {}) {
    const [usersRes, roomsRes] = await Promise.all([
        loadUsersList({ force }),
        loadRoomsList({ force }),
    ]);

    const users = {};
    usersRes.data.forEach(u => {
        users[u.id] = {
            id: u.id,
            name: u.displayName || u.email || u.phoneNumber || 'User',
            email: u.email || '',
            tier: (u.subscriptionTier || 'free').toLowerCase(),
            createdAt: toMillis(u.createdAt),
        };
    });

    const rooms = {};
    roomsRes.data.forEach(r => {
        const members = Array.isArray(r.members) ? r.members : [];
        rooms[r.id] = {
            id: r.id,
            name: r.name || 'Unnamed Room',
            isTrip: r.settings?.isTrip === true,
            memberCount: members.length,
            createdAt: toMillis(r.createdAt),
            createdBy: r.createdBy || '',
        };
    });

    const failedSources = [];
    const safeGroup = async (label, subcol) => {
        try {
            const snap = await getDocs(collectionGroup(db, subcol));
            return snap.docs.map(d => ({
                id: d.id,
                parentId: d.ref.parent?.parent?.id || '',
                data: d.data(),
            }));
        } catch (err) {
            if (!isPermissionError(err)) {
                console.warn(`Leaderboard failed reading ${subcol}:`, err);
            }
            failedSources.push(label);
            return [];
        }
    };

    // Fast core pass: skips heavy auditLog (3.5k+ docs) & chats unless explicitly requested
    const [
        expenses,
        payments,
        tasks,
        personalExps,
        udhars,
        bills,
        commProfiles,
        poolMsgs,
        marketItems,
        chats,
        audits,
    ] = await Promise.all([
        safeGroup('Room Expenses', 'expenses'),
        safeGroup('Settlements', 'payments'),
        safeGroup('Tasks', 'tasks'),
        safeGroup('Personal Expenses', 'personal_expenses'),
        safeGroup('Udhar', 'udhar_transactions'),
        safeGroup('Fixed Bills', 'fixed_bills'),
        getDocs(collection(db, 'community_profiles'))
            .then(s => s.docs.map(d => ({ id: d.id, data: d.data() })))
            .catch(() => []),
        getDocs(query(collection(db, 'community_pool_messages'), limit(40)))
            .then(s => s.docs.map(d => ({ id: d.id, data: d.data() })))
            .catch(() => []),
        getDocs(query(collection(db, 'community_market_items'), limit(30)))
            .then(s => s.docs.map(d => ({ id: d.id, data: d.data() })))
            .catch(() => []),
        includeDeep ? safeGroup('Room Chats', 'chats') : Promise.resolve([]),
        includeDeep ? safeGroup('Audit Logs', 'auditLog') : Promise.resolve([]),
    ]);

    const docsRead =
        expenses.length +
        payments.length +
        tasks.length +
        personalExps.length +
        udhars.length +
        bills.length +
        commProfiles.length +
        poolMsgs.length +
        marketItems.length +
        chats.length +
        audits.length;

    // Normalized event tuples: { ts, uid, rid, type, amt, label }
    const events = [];
    const expenseIdSet = new Set();

    expenses.forEach(({ id, parentId, data }) => {
        const rid = parentId || data.roomId || '';
        if (rid && id) expenseIdSet.add(`${rid}:${id}`);
        events.push({
            ts: toMillis(data.createdAt),
            uid: data.paidBy || '',
            rid,
            type: 'expense',
            amt: Number(data.amount || 0),
            label: data.description ? `Added expense "${String(data.description).slice(0, 40)}"` : 'Added room expense',
        });
    });

    payments.forEach(({ parentId, data }) => {
        events.push({
            ts: toMillis(data.createdAt),
            uid: data.payerId || '',
            rid: parentId || data.roomId || '',
            type: 'payment',
            amt: Number(data.amount || 0),
            label: 'Recorded settlement',
        });
    });

    tasks.forEach(({ parentId, data }) => {
        events.push({
            ts: toMillis(data.createdAt),
            uid: data.createdBy || '',
            rid: parentId || data.roomId || '',
            type: 'task',
            amt: 0,
            label: data.title ? `Task "${String(data.title).slice(0, 40)}"` : 'Created task',
        });
    });

    chats.forEach(({ parentId, data }) => {
        events.push({
            ts: toMillis(data.timestamp) || toMillis(data.createdAt),
            uid: data.senderId || '',
            rid: parentId || data.roomId || '',
            type: 'chat',
            amt: 0,
            label: 'Sent room message',
        });
    });

    audits.forEach(({ parentId, data }) => {
        const action = String(data.action || 'event').toLowerCase();
        const rid = parentId || data.roomId || '';
        // Skip duplicate "created" audit rows already counted from raw expenses
        if (action === 'created' && data.expenseId && expenseIdSet.has(`${rid}:${data.expenseId}`)) {
            return;
        }
        const desc = data.expenseDescription ? `"${String(data.expenseDescription).slice(0, 36)}"` : '';
        events.push({
            ts: toMillis(data.timestamp) || toMillis(data.clientTimestamp),
            uid: data.performedBy || data.memberId || '',
            rid,
            type: 'audit',
            amt: 0,
            label: desc ? `${data.action || 'Updated'} ${desc}` : `Room action: ${action}`,
        });
    });

    personalExps.forEach(({ parentId, data }) => {
        events.push({
            ts: toMillis(data.createdAt) || toMillis(data.date),
            uid: parentId || data.userId || '',
            rid: '',
            type: 'personal',
            amt: Number(data.amount || 0),
            label: data.description ? `Personal "${String(data.description).slice(0, 40)}"` : 'Added personal expense',
        });
    });

    udhars.forEach(({ parentId, data }) => {
        events.push({
            ts: toMillis(data.createdAt) || toMillis(data.date),
            uid: parentId || data.userId || '',
            rid: '',
            type: 'udhar',
            amt: Number(data.amount || 0),
            label: data.personName ? `Udhar with ${String(data.personName).slice(0, 32)}` : 'Recorded udhar',
        });
    });

    bills.forEach(({ parentId, data }) => {
        events.push({
            ts: toMillis(data.createdAt),
            uid: parentId || data.userId || '',
            rid: '',
            type: 'bill',
            amt: Number(data.amount || 0),
            label: data.title || data.name ? `Bill "${String(data.title || data.name).slice(0, 36)}"` : 'Added fixed bill',
        });
    });

    poolMsgs.forEach(({ data }) => {
        events.push({
            ts: toMillis(data.createdAt),
            uid: data.senderUid || data.senderId || '',
            rid: '',
            type: 'community',
            amt: 0,
            label: 'Posted in Community Pool',
        });
    });

    marketItems.forEach(({ data }) => {
        events.push({
            ts: toMillis(data.createdAt),
            uid: data.sellerUid || data.userId || '',
            rid: '',
            type: 'market',
            amt: 0,
            label: data.title ? `Listed "${String(data.title).slice(0, 36)}"` : 'Listed market item',
        });
    });

    // Real community presence timestamp (lastActive) helps pinpoint recent app visitors
    const presence = [];
    commProfiles.forEach(({ id, data }) => {
        const ts = toMillis(data.lastActive);
        if (!ts) return;
        presence.push({
            ts,
            uid: id,
            name: data.displayName || '',
        });
    });

    return {
        users,
        rooms,
        events,
        presence,
        failedSources,
        includeDeep,
        docsRead,
    };
}

export default function LeaderboardPage() {
    const navigate = useNavigate();
    const cached = useMemo(() => getCache(CACHE_KEY, CACHE_TTL_MS), []);

    const [dataset, setDataset] = useState(cached?.data || null);
    const [lastUpdated, setLastUpdated] = useState(cached?.timestamp || null);
    const [loadTimeMs, setLoadTimeMs] = useState(cached?.loadTimeMs || null);
    const [loading, setLoading] = useState(!cached?.data);
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState(null);

    const [timeframe, setTimeframe] = useState('month');
    const [activeTab, setActiveTab] = useState('users'); // users | rooms | recent
    const [userSort, setUserSort] = useState('actions'); // actions | days | spend
    const [roomSort, setRoomSort] = useState('count'); // count | volume
    const [roomType, setRoomType] = useState('all'); // all | room | trip
    const [search, setSearch] = useState('');
    const [page, setPage] = useState(1);

    const mountedRef = useRef(true);
    const reqRef = useRef(0);
    const hasDataRef = useRef(Boolean(cached?.data));
    const inFlightRef = useRef(false);

    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const load = useCallback(async ({ force = false, includeDeep = false } = {}) => {
        if (!force && !includeDeep) {
            const hit = getCache(CACHE_KEY, CACHE_TTL_MS);
            if (hit?.data) {
                hasDataRef.current = true;
                setDataset(hit.data);
                setLastUpdated(hit.timestamp);
                setLoadTimeMs(hit.loadTimeMs ?? null);
                setLoading(false);
                setRefreshing(false);
                return;
            }
        }
        if (inFlightRef.current && !force && !includeDeep) return;

        inFlightRef.current = true;
        const myReq = ++reqRef.current;
        const t0 = performance.now();
        setError(null);
        if (force || includeDeep || hasDataRef.current) setRefreshing(true);
        else setLoading(true);

        try {
            if (force || includeDeep) clearCache(CACHE_KEY);
            const data = await fetchLeaderboardData({ force, includeDeep });
            if (!mountedRef.current || reqRef.current !== myReq) return;
            const elapsed = Math.round(performance.now() - t0);
            const entry = setCache(CACHE_KEY, data, { loadTimeMs: elapsed });
            hasDataRef.current = true;
            setDataset(data);
            setLastUpdated(entry.timestamp);
            setLoadTimeMs(elapsed);
            setLoading(false);
            setRefreshing(false);
        } catch (err) {
            console.error('Leaderboard load failed:', err);
            if (!mountedRef.current || reqRef.current !== myReq) return;
            setError(err?.message || 'Could not load activity leaderboard.');
            setLoading(false);
            setRefreshing(false);
        } finally {
            if (reqRef.current === myReq) inFlightRef.current = false;
        }
    }, []);

    useEffect(() => {
        const hit = getCache(CACHE_KEY, CACHE_TTL_MS);
        if (hit?.data) return;
        const timer = setTimeout(() => { load({ force: false, includeDeep: false }); }, 0);
        return () => clearTimeout(timer);
    }, [load]);

    const handleTabChange = (nextTab) => {
        setActiveTab(nextTab);
        setPage(1);
    };

    const handleTimeframeChange = (nextTf) => {
        setTimeframe(nextTf);
        setPage(1);
    };

    const computed = useMemo(() => {
        if (!dataset) return null;

        const { users, rooms, events, presence } = dataset;
        const cutoff = getCutoffMs(timeframe);
        const monthStart = startOfMonth(new Date()).getTime();
        const yearStart = startOfYear(new Date()).getTime();

        const userAgg = new Map();
        const userLifetimeActions = new Map();
        const userLatest = new Map();

        const ensureUser = (uid) => {
            let row = userAgg.get(uid);
            if (!row) {
                const info = users[uid];
                row = {
                    id: uid,
                    name: info?.name || `User ${uid.slice(0, 6)}`,
                    email: info?.email || '',
                    tier: info?.tier || 'free',
                    total: 0,
                    daysSet: new Set(),
                    spend: 0,
                    lastTs: 0,
                    counts: {
                        expense: 0,
                        personal: 0,
                        udhar: 0,
                        bill: 0,
                        payment: 0,
                        chat: 0,
                        task: 0,
                        audit: 0,
                        community: 0,
                        market: 0,
                    },
                };
                userAgg.set(uid, row);
            }
            return row;
        };

        const updateLatest = (uid, ts, type, label, rid) => {
            if (!uid || !ts) return;
            const cur = userLatest.get(uid);
            if (!cur || ts > cur.ts) {
                userLatest.set(uid, {
                    uid,
                    ts,
                    type,
                    label,
                    rid: rid || '',
                    roomName: rid ? (rooms[rid]?.name || 'Deleted room') : '',
                });
            }
        };

        const roomAgg = new Map();
        const ensureRoom = (rid) => {
            let row = roomAgg.get(rid);
            if (!row) {
                const info = rooms[rid];
                row = {
                    id: rid,
                    name: info?.name || `Room ${rid.slice(0, 6)}`,
                    isTrip: info?.isTrip === true,
                    deleted: !info,
                    memberCount: info?.memberCount || 0,
                    expCount: 0,
                    expVolume: 0,
                    monthCount: 0,
                    monthVolume: 0,
                    yearCount: 0,
                    yearVolume: 0,
                    allCount: 0,
                    allVolume: 0,
                    paymentsCount: 0,
                    tasksCount: 0,
                    chatsCount: 0,
                    activeMembers: new Set(),
                    lastExpTs: 0,
                };
                roomAgg.set(rid, row);
            }
            return row;
        };

        events.forEach(ev => {
            const { ts, uid, rid, type, amt, label } = ev;

            if (uid) {
                userLifetimeActions.set(uid, (userLifetimeActions.get(uid) || 0) + 1);
                updateLatest(uid, ts, type, label, rid);
            }

            // Room cross-period comparison counts always accumulate across Month / Year / All Time
            if (rid && type === 'expense') {
                const rr = ensureRoom(rid);
                const val = Number.isFinite(amt) ? amt : 0;
                rr.allCount++;
                rr.allVolume += val;
                if (ts && ts >= yearStart) {
                    rr.yearCount++;
                    rr.yearVolume += val;
                }
                if (ts && ts >= monthStart) {
                    rr.monthCount++;
                    rr.monthVolume += val;
                }
                if (ts && ts > rr.lastExpTs) rr.lastExpTs = ts;
            }

            const inRange = !cutoff || (ts && ts >= cutoff);
            if (!inRange) return;

            if (uid) {
                const u = ensureUser(uid);
                u.total++;
                if (ts) {
                    u.daysSet.add(dayKey(ts));
                    if (ts > u.lastTs) u.lastTs = ts;
                }
                if (u.counts[type] !== undefined) u.counts[type]++;
                if (type === 'expense' || type === 'personal' || type === 'payment') {
                    u.spend += Number.isFinite(amt) ? amt : 0;
                }
            }

            if (rid) {
                const r = ensureRoom(rid);
                if (uid) r.activeMembers.add(uid);
                if (type === 'expense') {
                    r.expCount++;
                    r.expVolume += Number.isFinite(amt) ? amt : 0;
                } else if (type === 'payment') {
                    r.paymentsCount++;
                } else if (type === 'task') {
                    r.tasksCount++;
                } else if (type === 'chat') {
                    r.chatsCount++;
                }
            }
        });

        // Merge real community_profiles.lastActive into recent users (without mutating state)
        const presenceNames = {};
        presence.forEach(({ ts, uid, name }) => {
            if (name && !users[uid]) {
                presenceNames[uid] = name;
            }
            updateLatest(uid, ts, 'presence', 'Active in Community', '');
        });

        const userRows = [...userAgg.values()].map(u => ({
            ...u,
            activeDays: u.daysSet.size,
        }));

        userRows.sort((a, b) => {
            if (userSort === 'days') return b.activeDays - a.activeDays || b.total - a.total;
            if (userSort === 'spend') return b.spend - a.spend || b.total - a.total;
            return b.total - a.total || b.activeDays - a.activeDays || b.spend - a.spend;
        });

        const roomRows = [...roomAgg.values()]
            .filter(r => r.allCount > 0 || r.expCount > 0)
            .filter(r => {
                if (roomType === 'trip') return r.isTrip;
                if (roomType === 'room') return !r.isTrip;
                return true;
            })
            .filter(r => (timeframe === 'all' ? r.allCount > 0 : r.expCount > 0))
            .map(r => ({
                ...r,
                activeMemberCount: r.activeMembers.size,
                avgExpense: r.expCount > 0 ? r.expVolume / r.expCount : 0,
            }));

        roomRows.sort((a, b) => {
            if (roomSort === 'volume') return b.expVolume - a.expVolume || b.expCount - a.expCount;
            return b.expCount - a.expCount || b.expVolume - a.expVolume;
        });

        const recentRows = [...userLatest.values()]
            .map(item => ({
                ...item,
                name: users[item.uid]?.name || presenceNames[item.uid] || `User ${item.uid.slice(0, 6)}`,
                tier: users[item.uid]?.tier || 'free',
                totalActions: userLifetimeActions.get(item.uid) || 0,
            }))
            .sort((a, b) => b.ts - a.ts);

        const topUser = [...userAgg.values()]
            .map(u => ({ ...u, activeDays: u.daysSet.size }))
            .sort((a, b) => b.total - a.total || b.activeDays - a.activeDays)[0] || null;

        const topRoom = [...roomAgg.values()]
            .filter(r => r.expCount > 0)
            .sort((a, b) => b.expCount - a.expCount || b.expVolume - a.expVolume)[0] || null;

        const mostRecent = recentRows[0] || null;

        return {
            userRows,
            roomRows,
            recentRows,
            topUser,
            topRoom,
            mostRecent,
            totalEventsInRange: events.filter(ev => !cutoff || (ev.ts && ev.ts >= cutoff)).length,
        };
    }, [dataset, timeframe, userSort, roomSort, roomType]);

    const filteredRows = useMemo(() => {
        if (!computed) return [];
        const q = search.trim().toLowerCase();
        const source = activeTab === 'users'
            ? computed.userRows
            : activeTab === 'rooms'
                ? computed.roomRows
                : computed.recentRows;
        if (!q) return source;
        return source.filter(row => {
            const hay = `${row.name || ''} ${row.email || ''} ${row.roomName || ''} ${row.label || ''} ${row.id || row.uid || ''}`.toLowerCase();
            return hay.includes(q);
        });
    }, [computed, activeTab, search]);

    const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
    const currentPage = Math.min(page, totalPages);
    const pagedRows = filteredRows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

    const handleExport = () => {
        if (!computed) return;
        const dateTag = format(new Date(), 'yyyy-MM-dd');
        if (activeTab === 'users') {
            downloadCsv(
                `oneroom-top-users-${timeframe}-${dateTag}.csv`,
                ['Rank', 'User', 'Email', 'Tier', 'Active Days', 'Total Actions', 'Room Exp', 'Personal', 'Udhar', 'Settlements', 'Chats', 'Tasks', 'Spend (INR)', 'Last Active'],
                computed.userRows.map((u, i) => [
                    i + 1, u.name, u.email, u.tier, u.activeDays, u.total,
                    u.counts.expense, u.counts.personal, u.counts.udhar,
                    u.counts.payment, u.counts.chat, u.counts.task,
                    Math.round(u.spend), u.lastTs ? format(new Date(u.lastTs), 'yyyy-MM-dd HH:mm') : '',
                ])
            );
        } else if (activeTab === 'rooms') {
            downloadCsv(
                `oneroom-top-rooms-${timeframe}-${dateTag}.csv`,
                ['Rank', 'Room', 'Type', 'Members', 'Period Expenses', 'Period Volume (INR)', 'This Month Count', 'This Year Count', 'All Time Count', 'All Time Volume (INR)', 'Last Expense'],
                computed.roomRows.map((r, i) => [
                    i + 1, r.name, r.isTrip ? 'Trip' : 'Room', r.memberCount,
                    r.expCount, Math.round(r.expVolume), r.monthCount, r.yearCount,
                    r.allCount, Math.round(r.allVolume),
                    r.lastExpTs ? format(new Date(r.lastExpTs), 'yyyy-MM-dd HH:mm') : '',
                ])
            );
        } else {
            downloadCsv(
                `oneroom-recent-users-${dateTag}.csv`,
                ['User', 'Last Active', 'Last Action', 'Room', 'Lifetime Actions'],
                computed.recentRows.map(r => [
                    r.name, r.ts ? format(new Date(r.ts), 'yyyy-MM-dd HH:mm') : '',
                    r.label, r.roomName, r.totalActions,
                ])
            );
        }
    };

    const activeTfLabel = TIMEFRAMES.find(t => t.id === timeframe)?.label || 'This Month';
    const updatedLabel = lastUpdated ? formatDistanceToNow(new Date(lastUpdated), { addSuffix: true }) : null;

    if (loading && !computed) {
        return (
            <div className="lb-page animate-fade-in">
                <div className="lb-header">
                    <div>
                        <h1 className="page-title">Top Users &amp; Rooms</h1>
                        <p className="page-subtitle">Analyzing active users, top expense rooms, and recent activity…</p>
                    </div>
                </div>
                <div className="lb-champions">
                    {[1, 2, 3].map(i => (
                        <div key={i} className="lb-champ-card lb-skel-card" />
                    ))}
                </div>
                <div className="lb-list-card lb-skel-list" />
            </div>
        );
    }

    if (error && !computed) {
        return (
            <div className="lb-page">
                <div className="empty-state">
                    <h3>Failed to load leaderboard</h3>
                    <p>{error}</p>
                    <button className="ap-btn ap-btn-primary" style={{ marginTop: 14 }} onClick={() => load({ force: true })}>
                        Retry
                    </button>
                </div>
            </div>
        );
    }

    if (!computed) return null;

    return (
        <div className="lb-page animate-fade-in">
            <div className="lb-header">
                <div className="lb-header-left">
                    <h1 className="page-title">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M6 9H4.5a2.5 2.5 0 010-5H6" />
                            <path d="M18 9h1.5a2.5 2.5 0 000-5H18" />
                            <path d="M4 22h16" />
                            <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
                            <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
                            <path d="M18 2H6v7a6 6 0 0012 0V2Z" />
                        </svg>
                        Top Users &amp; Rooms
                    </h1>
                    <p className="page-subtitle">
                        Dedicated engagement tracker — power users, highest-expense rooms, and most recent visitors
                        {updatedLabel && (
                            <span className="lb-sync-meta">
                                {' '}· Synced {updatedLabel}
                                {loadTimeMs !== null ? ` (${(loadTimeMs / 1000).toFixed(1)}s)` : ''}
                                {dataset.docsRead ? ` · ${dataset.docsRead.toLocaleString('en-IN')} docs` : ''}
                                {dataset.includeDeep ? ' · Full history' : ' · Fast mode'}
                            </span>
                        )}
                    </p>
                </div>

                <div className="lb-header-controls">
                    <div className="lb-seg" role="tablist" aria-label="Timeframe">
                        {TIMEFRAMES.map(tf => (
                            <button
                                key={tf.id}
                                type="button"
                                role="tab"
                                aria-selected={timeframe === tf.id}
                                className={`lb-seg-btn ${timeframe === tf.id ? 'is-active' : ''}`}
                                onClick={() => handleTimeframeChange(tf.id)}
                            >
                                {tf.label}
                            </button>
                        ))}
                    </div>

                    <button type="button" className="ap-btn" onClick={handleExport}>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>
                        CSV
                    </button>

                    {!dataset.includeDeep && (
                        <button
                            type="button"
                            className="ap-btn"
                            onClick={() => load({ force: false, includeDeep: true })}
                            disabled={refreshing}
                            title="Also scan audit logs and room chats (heavier read)"
                        >
                            + Audit &amp; Chats
                        </button>
                    )}

                    <button
                        type="button"
                        className={`ap-btn ap-btn-primary ${refreshing ? 'is-busy' : ''}`}
                        onClick={() => load({ force: true, includeDeep: Boolean(dataset.includeDeep) })}
                        disabled={refreshing}
                    >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="23 4 23 10 17 10" /><polyline points="1 20 1 14 7 14" /><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15" /></svg>
                        {refreshing ? 'Syncing…' : 'Refresh'}
                    </button>
                </div>
            </div>

            {dataset.failedSources?.length > 0 && (
                <div className="ap-banner-error" style={{ marginBottom: 16 }}>
                    Some collections were skipped due to permissions: <strong>{dataset.failedSources.join(', ')}</strong>
                </div>
            )}

            {/* Champion Spotlight Cards */}
            <div className="lb-champions">
                <button
                    type="button"
                    className="lb-champ-card champ-user"
                    onClick={() => computed.topUser && navigate(`/users/${computed.topUser.id}`)}
                    disabled={!computed.topUser}
                >
                    <div className="lb-champ-top">
                        <span className="lb-champ-badge">🏆 Most Active User ({activeTfLabel})</span>
                        {computed.topUser && <span className="lb-champ-tag">Winner</span>}
                    </div>
                    {computed.topUser ? (
                        <>
                            <div className="lb-champ-name">{computed.topUser.name}</div>
                            <div className="lb-champ-stats">
                                <strong>{computed.topUser.total}</strong> actions
                                <span className="lb-dot">·</span>
                                <strong>{computed.topUser.activeDays}</strong> active {computed.topUser.activeDays === 1 ? 'day' : 'days'}
                                {computed.topUser.spend > 0 && (
                                    <>
                                        <span className="lb-dot">·</span>
                                        {formatCompactINR(computed.topUser.spend)}
                                    </>
                                )}
                            </div>
                        </>
                    ) : (
                        <div className="lb-champ-empty">No user activity in {activeTfLabel}</div>
                    )}
                </button>

                <button
                    type="button"
                    className="lb-champ-card champ-room"
                    onClick={() => computed.topRoom && navigate(`/rooms/${computed.topRoom.id}`)}
                    disabled={!computed.topRoom}
                >
                    <div className="lb-champ-top">
                        <span className="lb-champ-badge">🏠 Most Expense Room ({activeTfLabel})</span>
                        {computed.topRoom && (
                            <span className="lb-champ-tag tag-cyan">
                                {computed.topRoom.isTrip ? 'Trip' : 'Room'}
                            </span>
                        )}
                    </div>
                    {computed.topRoom ? (
                        <>
                            <div className="lb-champ-name">{computed.topRoom.name}</div>
                            <div className="lb-champ-stats">
                                <strong>{computed.topRoom.expCount}</strong> expenses
                                <span className="lb-dot">·</span>
                                <strong>{formatCompactINR(computed.topRoom.expVolume)}</strong>
                                <span className="lb-dot">·</span>
                                {computed.topRoom.memberCount} members
                            </div>
                        </>
                    ) : (
                        <div className="lb-champ-empty">No room expenses in {activeTfLabel}</div>
                    )}
                </button>

                <button
                    type="button"
                    className="lb-champ-card champ-recent"
                    onClick={() => computed.mostRecent && navigate(`/users/${computed.mostRecent.uid}`)}
                    disabled={!computed.mostRecent}
                >
                    <div className="lb-champ-top">
                        <span className="lb-champ-badge">⚡ Most Recent User</span>
                        {computed.mostRecent && (
                            <span className="lb-champ-tag tag-green">
                                {compactAgo(computed.mostRecent.ts)}
                            </span>
                        )}
                    </div>
                    {computed.mostRecent ? (
                        <>
                            <div className="lb-champ-name">{computed.mostRecent.name}</div>
                            <div className="lb-champ-stats">
                                {computed.mostRecent.label}
                                {computed.mostRecent.ts && (
                                    <>
                                        <span className="lb-dot">·</span>
                                        {format(new Date(computed.mostRecent.ts), 'h:mm a')}
                                    </>
                                )}
                            </div>
                        </>
                    ) : (
                        <div className="lb-champ-empty">No recent user activity found</div>
                    )}
                </button>
            </div>

            {/* Mode Tabs + Filter Bar */}
            <div className="lb-toolbar">
                <div className="lb-tabs" role="tablist" aria-label="Leaderboard view">
                    <button
                        type="button"
                        role="tab"
                        aria-selected={activeTab === 'users'}
                        className={`lb-tab ${activeTab === 'users' ? 'is-active' : ''}`}
                        onClick={() => handleTabChange('users')}
                    >
                        Top Active Users <span className="lb-count">{computed.userRows.length}</span>
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={activeTab === 'rooms'}
                        className={`lb-tab ${activeTab === 'rooms' ? 'is-active' : ''}`}
                        onClick={() => handleTabChange('rooms')}
                    >
                        Top Expense Rooms <span className="lb-count">{computed.roomRows.length}</span>
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={activeTab === 'recent'}
                        className={`lb-tab ${activeTab === 'recent' ? 'is-active' : ''}`}
                        onClick={() => handleTabChange('recent')}
                    >
                        Most Recent Users <span className="lb-count">{computed.recentRows.length}</span>
                    </button>
                </div>

                <div className="lb-filters">
                    {activeTab === 'users' && (
                        <div className="lb-seg lb-seg-sm">
                            <button type="button" className={`lb-seg-btn ${userSort === 'actions' ? 'is-active' : ''}`} onClick={() => setUserSort('actions')}>Actions</button>
                            <button type="button" className={`lb-seg-btn ${userSort === 'days' ? 'is-active' : ''}`} onClick={() => setUserSort('days')}>Active Days</button>
                            <button type="button" className={`lb-seg-btn ${userSort === 'spend' ? 'is-active' : ''}`} onClick={() => setUserSort('spend')}>Spend ₹</button>
                        </div>
                    )}

                    {activeTab === 'rooms' && (
                        <>
                            <div className="lb-seg lb-seg-sm">
                                {ROOM_TYPES.map(rt => (
                                    <button
                                        key={rt.id}
                                        type="button"
                                        className={`lb-seg-btn ${roomType === rt.id ? 'is-active' : ''}`}
                                        onClick={() => { setRoomType(rt.id); setPage(1); }}
                                    >
                                        {rt.label}
                                    </button>
                                ))}
                            </div>
                            <div className="lb-seg lb-seg-sm">
                                <button type="button" className={`lb-seg-btn ${roomSort === 'count' ? 'is-active' : ''}`} onClick={() => setRoomSort('count')}>Most Expenses</button>
                                <button type="button" className={`lb-seg-btn ${roomSort === 'volume' ? 'is-active' : ''}`} onClick={() => setRoomSort('volume')}>Highest ₹</button>
                            </div>
                        </>
                    )}

                    <div className="search-wrap lb-search">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
                        <input
                            type="text"
                            placeholder={activeTab === 'rooms' ? 'Search room name…' : 'Search user name or email…'}
                            value={search}
                            onChange={e => { setSearch(e.target.value); setPage(1); }}
                        />
                    </div>
                </div>
            </div>

            {/* Ranked List */}
            <div className="lb-list-card">
                {pagedRows.length === 0 ? (
                    <div className="empty-state" style={{ padding: '48px 20px' }}>
                        <h3>No matching entries</h3>
                        <p>Try switching timeframe or clearing your search.</p>
                    </div>
                ) : activeTab === 'users' ? (
                    <div className="lb-rows">
                        {pagedRows.map((u, idx) => {
                            const rank = (currentPage - 1) * PAGE_SIZE + idx + 1;
                            const maxTotal = Math.max(1, computed.userRows[0]?.total || 1);
                            const pct = Math.max(6, Math.round((u.total / maxTotal) * 100));
                            const breakdown = Object.entries(u.counts).filter(([, c]) => c > 0);
                            return (
                                <button
                                    key={u.id}
                                    type="button"
                                    className="lb-row"
                                    onClick={() => navigate(`/users/${u.id}`)}
                                >
                                    <span className={`lb-rank ${rank <= 3 ? `rank-${rank}` : ''}`}>#{rank}</span>
                                    <div className="lb-avatar">{(u.name || 'U')[0].toUpperCase()}</div>
                                    <div className="lb-row-main">
                                        <div className="lb-row-head">
                                            <span className="lb-row-title">{u.name}</span>
                                            {u.tier !== 'free' && <span className="lb-tier-pill">{u.tier}</span>}
                                            <span className="lb-row-last">{compactAgo(u.lastTs)}</span>
                                        </div>
                                        <div className="lb-chip-row">
                                            {breakdown.map(([k, c]) => (
                                                <span key={k} className="lb-chip" style={{ '--chip-color': ACTION_META[k]?.color || '#a993f5' }}>
                                                    {ACTION_META[k]?.label || k}: <strong>{c}</strong>
                                                </span>
                                            ))}
                                        </div>
                                        <div className="lb-bar-track">
                                            <div className="lb-bar-fill fill-violet" style={{ width: `${pct}%` }} />
                                        </div>
                                    </div>
                                    <div className="lb-row-metrics">
                                        <div className="lb-metric">
                                            <span className="lb-metric-val">{u.total}</span>
                                            <span className="lb-metric-lbl">actions</span>
                                        </div>
                                        <div className="lb-metric">
                                            <span className="lb-metric-val accent-green">{u.activeDays}d</span>
                                            <span className="lb-metric-lbl">active</span>
                                        </div>
                                        <div className="lb-metric lb-metric-wide">
                                            <span className="lb-metric-val">{formatCompactINR(u.spend)}</span>
                                            <span className="lb-metric-lbl">spend</span>
                                        </div>
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                ) : activeTab === 'rooms' ? (
                    <div className="lb-rows">
                        {pagedRows.map((r, idx) => {
                            const rank = (currentPage - 1) * PAGE_SIZE + idx + 1;
                            const maxMetric = Math.max(
                                1,
                                roomSort === 'volume'
                                    ? (computed.roomRows[0]?.expVolume || 1)
                                    : (computed.roomRows[0]?.expCount || 1)
                            );
                            const currentVal = roomSort === 'volume' ? r.expVolume : r.expCount;
                            const pct = Math.max(6, Math.round((currentVal / maxMetric) * 100));
                            return (
                                <button
                                    key={r.id}
                                    type="button"
                                    className="lb-row"
                                    onClick={() => !r.deleted && navigate(`/rooms/${r.id}`)}
                                    disabled={r.deleted}
                                >
                                    <span className={`lb-rank ${rank <= 3 ? `rank-${rank}` : ''}`}>#{rank}</span>
                                    <div className="lb-avatar lb-avatar-room">{r.isTrip ? '✈' : '⌂'}</div>
                                    <div className="lb-row-main">
                                        <div className="lb-row-head">
                                            <span className="lb-row-title">{r.name}</span>
                                            <span className={`lb-type-pill ${r.isTrip ? 'is-trip' : ''}`}>
                                                {r.deleted ? 'Deleted' : r.isTrip ? 'Trip' : 'Room'}
                                            </span>
                                            <span className="lb-row-meta">{r.memberCount} members</span>
                                            <span className="lb-row-last">{r.lastExpTs ? `Last exp ${compactAgo(r.lastExpTs)}` : ''}</span>
                                        </div>
                                        <div className="lb-chip-row">
                                            <span className="lb-chip chip-period">Month: <strong>{r.monthCount}</strong> ({formatCompactINR(r.monthVolume)})</span>
                                            <span className="lb-chip chip-period">Year: <strong>{r.yearCount}</strong> ({formatCompactINR(r.yearVolume)})</span>
                                            <span className="lb-chip chip-period">All: <strong>{r.allCount}</strong> ({formatCompactINR(r.allVolume)})</span>
                                            {r.paymentsCount > 0 && <span className="lb-chip" style={{ '--chip-color': '#22d3ee' }}>Settled: <strong>{r.paymentsCount}</strong></span>}
                                        </div>
                                        <div className="lb-bar-track">
                                            <div className="lb-bar-fill fill-cyan" style={{ width: `${pct}%` }} />
                                        </div>
                                    </div>
                                    <div className="lb-row-metrics">
                                        <div className="lb-metric">
                                            <span className="lb-metric-val">{r.expCount}</span>
                                            <span className="lb-metric-lbl">expenses</span>
                                        </div>
                                        <div className="lb-metric lb-metric-wide">
                                            <span className="lb-metric-val accent-cyan">{formatCompactINR(r.expVolume)}</span>
                                            <span className="lb-metric-lbl">volume</span>
                                        </div>
                                        <div className="lb-metric lb-metric-wide">
                                            <span className="lb-metric-val">{formatCompactINR(r.avgExpense)}</span>
                                            <span className="lb-metric-lbl">avg/exp</span>
                                        </div>
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                ) : (
                    <div className="lb-rows">
                        {pagedRows.map((r) => {
                            const meta = ACTION_META[r.type] || ACTION_META.presence;
                            return (
                                <button
                                    key={r.uid}
                                    type="button"
                                    className="lb-row"
                                    onClick={() => navigate(`/users/${r.uid}`)}
                                >
                                    <div className="lb-avatar">{(r.name || 'U')[0].toUpperCase()}</div>
                                    <div className="lb-row-main">
                                        <div className="lb-row-head">
                                            <span className="lb-row-title">{r.name}</span>
                                            <span className="lb-chip" style={{ '--chip-color': meta.color }}>{meta.label}</span>
                                            {r.roomName && <span className="lb-row-meta">in {r.roomName}</span>}
                                        </div>
                                        <div className="lb-recent-desc">{r.label}</div>
                                    </div>
                                    <div className="lb-row-metrics">
                                        <div className="lb-metric lb-metric-wide">
                                            <span className="lb-metric-val accent-green">{compactAgo(r.ts)}</span>
                                            <span className="lb-metric-lbl">{r.ts ? format(new Date(r.ts), 'MMM d, h:mm a') : '—'}</span>
                                        </div>
                                        <div className="lb-metric">
                                            <span className="lb-metric-val">{r.totalActions}</span>
                                            <span className="lb-metric-lbl">total</span>
                                        </div>
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                )}

                {filteredRows.length > PAGE_SIZE && (
                    <div className="lb-pagination-wrap">
                        <Pagination
                            currentPage={currentPage}
                            totalItems={filteredRows.length}
                            pageSize={PAGE_SIZE}
                            onPageChange={setPage}
                        />
                    </div>
                )}
            </div>
        </div>
    );
}
