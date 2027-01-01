import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
    collection,
    collectionGroup,
    query,
    where,
    orderBy,
    limit,
    getDocs,
    getCountFromServer,
} from 'firebase/firestore';
import { useNavigate } from 'react-router-dom';
import { format, formatDistanceToNow } from 'date-fns';
import { db } from '../config/firebase';
import { getOverviewCache, setOverviewCache } from '../utils/adminCache';
import './OverviewPage.css';

const CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutes (in-memory only — zero PII in localStorage)
const ANALYTICS_CACHE_KEY = 'oneroom_analytics_cache_v3';

const RESOLVED_STATUSES = [
    'resolved',
    'fixed',
    'done',
    'closed',
    'wontfix',
    'rejected',
    'duplicate',
    'Resolved',
    'Closed',
    'Fixed',
];

function readCachedActiveUsers() {
    try {
        const raw = localStorage.getItem(ANALYTICS_CACHE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return typeof parsed?.core?.activeUsers === 'number' ? parsed.core.activeUsers : null;
    } catch {
        return null;
    }
}

function compactTime(date) {
    if (!date) return '—';
    const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
    if (diffSec < 60) return 'just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 30) return `${diffDay}d ago`;
    const diffMo = Math.floor(diffDay / 30);
    if (diffMo < 12) return `${diffMo}mo ago`;
    return `${Math.floor(diffMo / 12)}y ago`;
}

function formatFullTime(date) {
    if (!date) return '';
    return format(date, 'MMM d, yyyy · h:mm a');
}

function toDate(ts) {
    if (!ts) return null;
    if (typeof ts?.toDate === 'function') return ts.toDate();
    if (ts instanceof Date) return ts;
    return null;
}

async function safeCount(q) {
    try {
        const snap = await getCountFromServer(q);
        return Number(snap.data().count || 0);
    } catch {
        return 0;
    }
}

async function safeRecent(colRef, orderField = 'createdAt', maxItems = 5) {
    try {
        const snap = await getDocs(query(colRef, orderBy(orderField, 'desc'), limit(maxItems)));
        return snap.docs;
    } catch {
        // Fallback if a document lacks the indexed field or ordering fails
        try {
            const snap = await getDocs(query(colRef, limit(maxItems)));
            return snap.docs;
        } catch {
            return [];
        }
    }
}

async function fetchOverviewData() {
    const usersRef = collection(db, 'users');
    const roomsRef = collection(db, 'rooms');
    const bugsRef = collection(db, 'bug_reports');
    const communityRef = collection(db, 'community_profiles');
    const modAppsRef = collection(db, 'community_mod_applications');
    const genderReqsRef = collection(db, 'community_gender_requests');
    const auditGroup = collectionGroup(db, 'auditLog');

    // Lean server-side counts (~1 read each) + limited recent lists (21 docs total)
    const [
        usersCount,
        paidUsersCount,
        roomsCount,
        tripsCount,
        bugsCount,
        resolvedBugsCount,
        communityCount,
        pendingModsCount,
        pendingGenderCount,
        recentUsersDocs,
        recentRoomsDocs,
        recentBugsDocs,
        recentLogsDocs,
    ] = await Promise.all([
        safeCount(usersRef),
        safeCount(query(usersRef, where('subscriptionTier', 'in', ['standard', 'plus']))),
        safeCount(roomsRef),
        safeCount(query(roomsRef, where('settings.isTrip', '==', true))),
        safeCount(bugsRef),
        safeCount(query(bugsRef, where('status', 'in', RESOLVED_STATUSES))),
        safeCount(communityRef),
        safeCount(query(modAppsRef, where('status', '==', 'pending'))),
        safeCount(query(genderReqsRef, where('status', '==', 'pending'))),
        safeRecent(usersRef, 'createdAt', 5),
        safeRecent(roomsRef, 'createdAt', 5),
        safeRecent(bugsRef, 'createdAt', 5),
        getDocs(query(auditGroup, orderBy('timestamp', 'desc'), limit(6)))
            .then(s => s.docs)
            .catch(() => []),
    ]);

    const recentUsers = recentUsersDocs.map(d => {
        const data = d.data();
        return {
            id: d.id,
            displayName: data.displayName || '',
            email: data.email || '',
            phoneNumber: data.phoneNumber || '',
            tier: (data.subscriptionTier || 'free').toLowerCase(),
            createdAt: toDate(data.createdAt),
        };
    });

    const recentRooms = recentRoomsDocs.map(d => {
        const data = d.data();
        return {
            id: d.id,
            name: data.name || 'Unnamed Room',
            memberCount: Array.isArray(data.members) ? data.members.length : 0,
            isTrip: data.settings?.isTrip === true,
            createdAt: toDate(data.createdAt),
        };
    });

    const recentBugs = recentBugsDocs.map(d => {
        const data = d.data();
        return {
            id: d.id,
            title: data.title || 'Untitled bug',
            contact: data.contact || '—',
            status: (data.status || 'open').toLowerCase().trim(),
            createdAt: toDate(data.createdAt),
        };
    });

    const recentLogs = recentLogsDocs.map(d => {
        const data = d.data();
        return {
            id: d.id,
            roomId: d.ref.parent?.parent?.id || null,
            action: data.action || 'event',
            expenseDescription: data.expenseDescription || '',
            memberName: data.memberName || data.performedBy || 'System',
            timestamp: toDate(data.timestamp) || toDate(data.clientTimestamp),
        };
    });

    return {
        stats: {
            users: usersCount,
            activeUsers: readCachedActiveUsers(),
            paidUsers: paidUsersCount,
            rooms: roomsCount,
            trips: tripsCount,
            bugs: bugsCount,
            resolved: resolvedBugsCount,
            communityProfiles: communityCount,
            pendingReviews: pendingModsCount + pendingGenderCount,
        },
        recentUsers,
        recentRooms,
        recentBugs,
        recentLogs,
    };
}

function SkeletonLine({ width = '100%', height = 14 }) {
    return <div className="ov-skeleton" style={{ width, height }} aria-hidden="true" />;
}

export default function OverviewPage() {
    const navigate = useNavigate();
    const [initial] = useState(() => getOverviewCache());

    const [stats, setStats] = useState(initial?.stats || null);
    const [recentUsers, setRecentUsers] = useState(initial?.recentUsers || []);
    const [recentRooms, setRecentRooms] = useState(initial?.recentRooms || []);
    const [recentBugs, setRecentBugs] = useState(initial?.recentBugs || []);
    const [recentLogs, setRecentLogs] = useState(initial?.recentLogs || []);
    const [lastUpdated, setLastUpdated] = useState(initial?.timestamp || null);
    const [loadTimeMs, setLoadTimeMs] = useState(initial?.loadTimeMs || null);

    const [loading, setLoading] = useState(!initial);
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState(null);
    const [tick, setTick] = useState(0);

    const mountedRef = useRef(true);
    const hasDataRef = useRef(Boolean(initial));
    const reqIdRef = useRef(0);

    useEffect(() => {
        mountedRef.current = true;
        const interval = setInterval(() => setTick(t => t + 1), 30000);
        return () => {
            mountedRef.current = false;
            clearInterval(interval);
        };
    }, []);

    const loadOverview = useCallback(async ({ force = false } = {}) => {
        const cached = getOverviewCache();
        if (!force && cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
            if (!mountedRef.current) return;
            hasDataRef.current = true;
            setStats(cached.stats);
            setRecentUsers(cached.recentUsers);
            setRecentRooms(cached.recentRooms);
            setRecentBugs(cached.recentBugs);
            setRecentLogs(cached.recentLogs);
            setLastUpdated(cached.timestamp);
            setLoadTimeMs(cached.loadTimeMs);
            setLoading(false);
            setRefreshing(false);
            return;
        }

        const myReq = ++reqIdRef.current;
        const t0 = performance.now();
        setError(null);
        if (force || hasDataRef.current) setRefreshing(true);
        else setLoading(true);

        try {
            const payload = await fetchOverviewData();
            if (!mountedRef.current || reqIdRef.current !== myReq) return;

            const elapsed = Math.round(performance.now() - t0);
            const ts = Date.now();

            setOverviewCache({ ...payload, timestamp: ts, loadTimeMs: elapsed });
            hasDataRef.current = true;

            setStats(payload.stats);
            setRecentUsers(payload.recentUsers);
            setRecentRooms(payload.recentRooms);
            setRecentBugs(payload.recentBugs);
            setRecentLogs(payload.recentLogs);
            setLastUpdated(ts);
            setLoadTimeMs(elapsed);
            setLoading(false);
            setRefreshing(false);
        } catch (err) {
            console.error('Failed to load overview:', err);
            if (!mountedRef.current || reqIdRef.current !== myReq) return;
            setError(err?.message || 'Unable to load dashboard overview.');
            setLoading(false);
            setRefreshing(false);
        }
    }, []);

    useEffect(() => {
        const cached = getOverviewCache();
        const isFresh = cached && Date.now() - cached.timestamp < CACHE_TTL_MS;
        if (isFresh) return;

        const timer = setTimeout(() => {
            loadOverview({ force: false });
        }, 0);
        return () => clearTimeout(timer);
    }, [loadOverview]);

    const updatedLabel = useMemo(() => {
        void tick;
        if (!lastUpdated) return null;
        return formatDistanceToNow(new Date(lastUpdated), { addSuffix: true });
    }, [lastUpdated, tick]);

    if (loading && !stats) {
        return (
            <div className="overview-page animate-fade-in">
                <div className="ov-header">
                    <div>
                        <h1 className="page-title">
                            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>
                            Dashboard Overview
                        </h1>
                        <p className="page-subtitle">Loading live snapshot...</p>
                    </div>
                </div>
                <div className="overview-stats">
                    {[1, 2, 3, 4].map(i => (
                        <div key={i} className="ov-stat-card ov-stat-static">
                            <SkeletonLine width={44} height={44} />
                            <SkeletonLine width="42%" height={30} />
                            <SkeletonLine width="65%" height={14} />
                            <SkeletonLine width="55%" height={20} />
                        </div>
                    ))}
                </div>
                <div className="overview-grid">
                    {[1, 2].map(i => (
                        <div key={i} className="ov-card">
                            <div className="ov-card-header"><SkeletonLine width="35%" height={18} /></div>
                            <div className="ov-list" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
                                {[1, 2, 3, 4, 5].map(r => (
                                    <SkeletonLine key={r} width="100%" height={42} />
                                ))}
                            </div>
                        </div>
                    ))}
                </div>
            </div>
        );
    }

    if (error && !stats) {
        return (
            <div className="overview-page">
                <div className="empty-state">
                    <h3>Failed to load dashboard overview</h3>
                    <p>{error}</p>
                    <button className="ov-btn ov-btn-primary" style={{ marginTop: 16 }} onClick={() => loadOverview({ force: true })}>
                        Retry
                    </button>
                </div>
            </div>
        );
    }

    const openBugs = Math.max(0, (stats?.bugs || 0) - (stats?.resolved || 0));
    const resolvedPct = stats?.bugs > 0 ? Math.round((stats.resolved / stats.bugs) * 100) : 0;
    const paidPct = stats?.users > 0 ? ((stats.paidUsers / stats.users) * 100).toFixed(1) : '0';

    return (
        <div className="overview-page animate-fade-in">
            <div className="ov-header">
                <div className="ov-header-left">
                    <h1 className="page-title">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>
                        Dashboard Overview
                    </h1>
                    <p className="page-subtitle">
                        Real-time snapshot of users, rooms, community, bugs, and audit activity
                        {updatedLabel && (
                            <span className="ov-sync-meta">
                                {' '}· Updated {updatedLabel}
                                {loadTimeMs !== null ? ` (${(loadTimeMs / 1000).toFixed(1)}s)` : ''}
                            </span>
                        )}
                    </p>
                </div>

                <div className="ov-header-actions">
                    <button type="button" className="ov-btn" onClick={() => navigate('/analytics')}>
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
                        Analytics
                    </button>
                    <button
                        type="button"
                        className={`ov-btn ov-btn-primary ${refreshing ? 'is-busy' : ''}`}
                        onClick={() => loadOverview({ force: true })}
                        disabled={refreshing}
                    >
                        <svg className="ov-refresh-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/></svg>
                        {refreshing ? 'Syncing…' : 'Refresh'}
                    </button>
                </div>
            </div>

            {error && (
                <div className="ov-banner-error">
                    <span>Could not refresh overview: {error}</span>
                    <button type="button" onClick={() => loadOverview({ force: true })}>Retry</button>
                </div>
            )}

            {/* Stats cards */}
            <div className="overview-stats">
                <button type="button" className="ov-stat-card" onClick={() => navigate('/users')}>
                    <div className="ov-stat-top">
                        <div className="ov-stat-icon" style={{ '--accent': '#818cf8' }}>
                            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87"/><path d="M16 3.13a4 4 0 010 7.75"/></svg>
                        </div>
                        <span className="ov-stat-arrow" aria-hidden="true">→</span>
                    </div>
                    <div className="ov-stat-info">
                        <span className="ov-stat-number">{(stats?.users || 0).toLocaleString('en-IN')}</span>
                        <span className="ov-stat-label">Total Users</span>
                    </div>
                    <span className="ov-stat-sub">
                        {stats?.activeUsers !== null && stats?.activeUsers !== undefined
                            ? `${stats.activeUsers} in rooms · ${stats.paidUsers} paid`
                            : `${stats?.paidUsers || 0} paid · ${paidPct}% conversion`}
                    </span>
                </button>

                <button type="button" className="ov-stat-card" onClick={() => navigate('/rooms')}>
                    <div className="ov-stat-top">
                        <div className="ov-stat-icon" style={{ '--accent': '#06b6d4' }}>
                            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/><polyline points="9,22 9,12 15,12 15,22"/></svg>
                        </div>
                        <span className="ov-stat-arrow" aria-hidden="true">→</span>
                    </div>
                    <div className="ov-stat-info">
                        <span className="ov-stat-number">{(stats?.rooms || 0).toLocaleString('en-IN')}</span>
                        <span className="ov-stat-label">Rooms &amp; Trips</span>
                    </div>
                    <span className="ov-stat-sub">
                        {Math.max(0, (stats?.rooms || 0) - (stats?.trips || 0))} rooms · {stats?.trips || 0} trips
                    </span>
                </button>

                <button type="button" className="ov-stat-card" onClick={() => navigate('/community')}>
                    <div className="ov-stat-top">
                        <div className="ov-stat-icon" style={{ '--accent': '#8b5cf6' }}>
                            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>
                        </div>
                        <span className="ov-stat-arrow" aria-hidden="true">→</span>
                    </div>
                    <div className="ov-stat-info">
                        <span className="ov-stat-number">{(stats?.communityProfiles || 0).toLocaleString('en-IN')}</span>
                        <span className="ov-stat-label">Community Profiles</span>
                    </div>
                    <span className={`ov-stat-sub ${(stats?.pendingReviews || 0) > 0 ? 'is-alert' : ''}`}>
                        {stats?.pendingReviews || 0} pending {(stats?.pendingReviews || 0) === 1 ? 'review' : 'reviews'}
                    </span>
                </button>

                <button type="button" className="ov-stat-card" onClick={() => navigate('/bugs')}>
                    <div className="ov-stat-top">
                        <div className="ov-stat-icon" style={{ '--accent': '#f59e0b' }}>
                            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M8 2l1.88 1.88M14.12 3.88L16 2M9 7.13v-1a3 3 0 016 0v1"/>
                                <path d="M12 20c-3.3 0-6-2.7-6-6v-3a6 6 0 0112 0v3c0 3.3-2.7 6-6 6z"/>
                                <path d="M12 20v2M6 13H2M22 13h-4M6 17l-2 2M18 17l2 2"/>
                            </svg>
                        </div>
                        <span className="ov-stat-arrow" aria-hidden="true">→</span>
                    </div>
                    <div className="ov-stat-info">
                        <span className="ov-stat-number">{(stats?.bugs || 0).toLocaleString('en-IN')}</span>
                        <span className="ov-stat-label">Bug Reports</span>
                    </div>
                    <span className={`ov-stat-sub ${openBugs > 0 ? 'is-alert' : ''}`}>
                        {openBugs} open · {resolvedPct}% resolved
                    </span>
                </button>
            </div>

            {/* Activity sections */}
            <div className="overview-grid">
                {/* Recent Users */}
                <div className="ov-card">
                    <div className="ov-card-header">
                        <h3>
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/></svg>
                            Recent Users
                        </h3>
                        <button type="button" className="ov-view-all" onClick={() => navigate('/users')}>View all →</button>
                    </div>
                    <div className="ov-list">
                        {recentUsers.length === 0 ? (
                            <p className="ov-empty-row">No users found.</p>
                        ) : (
                            recentUsers.map(u => {
                                const display = u.displayName || 'Unknown';
                                const initialLetter = display[0]?.toUpperCase() || u.email?.[0]?.toUpperCase() || '?';
                                const hue = (display.charCodeAt(0) || 0) * 7;
                                return (
                                    <button
                                        type="button"
                                        key={u.id}
                                        className="ov-list-item"
                                        onClick={() => navigate(`/users/${u.id}`)}
                                    >
                                        <div className="ov-list-avatar" style={{ background: `hsl(${hue}, 60%, 48%)` }}>
                                            {initialLetter}
                                        </div>
                                        <div className="ov-list-info">
                                            <span className="ov-list-name">{display}</span>
                                            <span className="ov-list-meta">
                                                <span className="ov-meta-truncate">{u.email || u.phoneNumber || '—'}</span>
                                                <span className={`ov-tier-pill tier-${u.tier}`}>{u.tier}</span>
                                            </span>
                                        </div>
                                        <span className="ov-list-time" title={formatFullTime(u.createdAt)}>
                                            {compactTime(u.createdAt)}
                                        </span>
                                    </button>
                                );
                            })
                        )}
                    </div>
                </div>

                {/* Recent Rooms */}
                <div className="ov-card">
                    <div className="ov-card-header">
                        <h3>
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>
                            Recent Rooms
                        </h3>
                        <button type="button" className="ov-view-all" onClick={() => navigate('/rooms')}>View all →</button>
                    </div>
                    <div className="ov-list">
                        {recentRooms.length === 0 ? (
                            <p className="ov-empty-row">No rooms created yet.</p>
                        ) : (
                            recentRooms.map(r => (
                                <button
                                    type="button"
                                    key={r.id}
                                    className="ov-list-item"
                                    onClick={() => navigate(`/rooms/${r.id}`)}
                                >
                                    <div className={`ov-list-avatar ${r.isTrip ? 'ov-list-avatar-trip' : 'ov-list-avatar-room'}`}>
                                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>
                                    </div>
                                    <div className="ov-list-info">
                                        <span className="ov-list-name">{r.name}</span>
                                        <span className="ov-list-meta">
                                            <span>{r.memberCount} {r.memberCount === 1 ? 'member' : 'members'}</span>
                                            <span className={`ov-kind-pill ${r.isTrip ? 'is-trip' : ''}`}>
                                                {r.isTrip ? 'Trip' : 'Room'}
                                            </span>
                                        </span>
                                    </div>
                                    <span className="ov-list-time" title={formatFullTime(r.createdAt)}>
                                        {compactTime(r.createdAt)}
                                    </span>
                                </button>
                            ))
                        )}
                    </div>
                </div>

                {/* Recent Audit Logs */}
                <div className="ov-card">
                    <div className="ov-card-header">
                        <h3>
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14,2 14,8 20,8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
                            Recent Audit Logs
                        </h3>
                        <button type="button" className="ov-view-all" onClick={() => navigate('/activity')}>View all →</button>
                    </div>
                    <div className="ov-list">
                        {recentLogs.length === 0 ? (
                            <p className="ov-empty-row">No audit logs recorded yet.</p>
                        ) : (
                            recentLogs.map(log => (
                                <button
                                    type="button"
                                    key={log.id}
                                    className="ov-list-item"
                                    onClick={() => log.roomId ? navigate(`/rooms/${log.roomId}`) : navigate('/activity')}
                                >
                                    <div className="ov-bug-dot ov-bug-dot-in-progress" />
                                    <div className="ov-list-info">
                                        <span className="ov-list-name">
                                            {log.action}{log.expenseDescription ? ` · ${log.expenseDescription}` : ''}
                                        </span>
                                        <span className="ov-list-meta">{log.memberName}</span>
                                    </div>
                                    <span className="ov-list-time" title={formatFullTime(log.timestamp)}>
                                        {compactTime(log.timestamp)}
                                    </span>
                                </button>
                            ))
                        )}
                    </div>
                </div>

                {/* Latest Bug Reports */}
                <div className="ov-card">
                    <div className="ov-card-header">
                        <h3>
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M8 2l1.88 1.88M14.12 3.88L16 2M9 7.13v-1a3 3 0 016 0v1"/>
                                <path d="M12 20c-3.3 0-6-2.7-6-6v-3a6 6 0 0112 0v3c0 3.3-2.7 6-6 6z"/>
                                <path d="M12 20v2M6 13H2M22 13h-4M6 17l-2 2M18 17l2 2"/>
                            </svg>
                            Latest Bug Reports
                        </h3>
                        <button type="button" className="ov-view-all" onClick={() => navigate('/bugs')}>View all →</button>
                    </div>
                    <div className="ov-list">
                        {recentBugs.length === 0 ? (
                            <p className="ov-empty-row">No bug reports yet.</p>
                        ) : (
                            recentBugs.map(b => (
                                <button
                                    type="button"
                                    key={b.id}
                                    className="ov-list-item"
                                    onClick={() => navigate(`/bugs/${b.id}`)}
                                >
                                    <div className={`ov-bug-dot ov-bug-dot-${b.status.replace(/\s+/g, '-')}`} />
                                    <div className="ov-list-info">
                                        <span className="ov-list-name">{b.title}</span>
                                        <span className="ov-list-meta">
                                            <span className="ov-meta-truncate">{b.contact}</span>
                                            <span className="ov-kind-pill">{b.status}</span>
                                        </span>
                                    </div>
                                    <span className="ov-list-time" title={formatFullTime(b.createdAt)}>
                                        {compactTime(b.createdAt)}
                                    </span>
                                </button>
                            ))
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
