import { useState, useEffect } from 'react';
import { collection, collectionGroup, query, getDocs, orderBy, limit } from 'firebase/firestore';
import { db } from '../config/firebase';
import { useNavigate } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import './OverviewPage.css';

export default function OverviewPage() {
    const navigate = useNavigate();
    const [stats, setStats] = useState({
        users: 0,
        activeUsers: 0,
        paidUsers: 0,
        rooms: 0,
        trips: 0,
        bugs: 0,
        resolved: 0,
        communityProfiles: 0,
        pendingReviews: 0,
    });
    const [recentUsers, setRecentUsers] = useState([]);
    const [recentBugs, setRecentBugs] = useState([]);
    const [recentRooms, setRecentRooms] = useState([]);
    const [recentLogs, setRecentLogs] = useState([]);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        const fetchStats = async () => {
            try {
                const [
                    usersSnap,
                    roomsSnap,
                    bugsSnap,
                    communitySnap,
                    modAppsSnap,
                    genderReqsSnap,
                    auditSnap,
                ] = await Promise.all([
                    getDocs(collection(db, 'users')),
                    getDocs(collection(db, 'rooms')),
                    getDocs(collection(db, 'bug_reports')),
                    getDocs(collection(db, 'community_profiles')).catch(() => ({ docs: [], size: 0 })),
                    getDocs(collection(db, 'community_mod_applications')).catch(() => ({ docs: [] })),
                    getDocs(collection(db, 'community_gender_requests')).catch(() => ({ docs: [] })),
                    getDocs(query(collectionGroup(db, 'auditLog'), orderBy('timestamp', 'desc'), limit(6)))
                        .catch(() => ({ docs: [] })),
                ]);

                const usersData = usersSnap.docs.map(d => ({
                    id: d.id,
                    ...d.data(),
                    createdAt: d.data().createdAt?.toDate?.() || null,
                }));
                usersData.sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0));
                setRecentUsers(usersData.slice(0, 5));

                const paidUsers = usersData.filter(
                    u => u.subscriptionTier === 'standard' || u.subscriptionTier === 'plus'
                ).length;

                const roomsData = roomsSnap.docs.map(d => ({
                    id: d.id,
                    ...d.data(),
                    createdAt: d.data().createdAt?.toDate?.() || null,
                }));
                roomsData.sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0));
                setRecentRooms(roomsData.slice(0, 5));

                const trips = roomsData.filter(r => r.settings?.isTrip === true).length;

                let resolvedCount = 0;
                const bugsData = bugsSnap.docs.map(d => {
                    const data = d.data();
                    const s = (data.status || 'open').toLowerCase();
                    if (s === 'resolved' || s === 'closed' || s === 'fixed' || s === 'done') {
                        resolvedCount++;
                    }
                    return { id: d.id, ...data, createdAt: data.createdAt?.toDate?.() || null };
                });
                bugsData.sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0));
                setRecentBugs(bugsData.slice(0, 5));

                const activeUserIds = new Set();
                roomsData.forEach(r => {
                    (r.members || []).forEach(uid => activeUserIds.add(uid));
                });

                const pendingMods = modAppsSnap.docs.filter(d => (d.data().status || 'pending') === 'pending').length;
                const pendingGender = genderReqsSnap.docs.filter(d => (d.data().status || 'pending') === 'pending').length;

                const logsData = auditSnap.docs.map(d => {
                    const data = d.data();
                    const roomId = d.ref.parent?.parent?.id || null;
                    return {
                        id: d.id,
                        roomId,
                        ...data,
                        timestamp: data.timestamp?.toDate?.() || data.clientTimestamp?.toDate?.() || null,
                    };
                });
                setRecentLogs(logsData);

                setStats({
                    users: usersSnap.size,
                    activeUsers: activeUserIds.size,
                    paidUsers,
                    rooms: roomsSnap.size,
                    trips,
                    bugs: bugsSnap.size,
                    resolved: resolvedCount,
                    communityProfiles: communitySnap.size || communitySnap.docs.length,
                    pendingReviews: pendingMods + pendingGender,
                });
            } catch (err) {
                console.error('Failed to load stats:', err);
            } finally {
                setLoading(false);
            }
        };

        fetchStats();
    }, []);

    if (loading) {
        return (
            <div className="dashboard-loading">
                <div className="loader-ring" />
                <p>Loading overview...</p>
            </div>
        );
    }

    return (
        <div className="overview-page">
            <div className="page-header">
                <h1 className="page-title">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>
                    Dashboard Overview
                </h1>
                <p className="page-subtitle">Real-time snapshot of users, rooms, community, bugs, and audit activity</p>
            </div>

            {/* Stats cards */}
            <div className="overview-stats">
                <div className="ov-stat-card" onClick={() => navigate('/users')}>
                    <div className="ov-stat-icon" style={{ '--accent': '#818cf8' }}>
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87"/><path d="M16 3.13a4 4 0 010 7.75"/></svg>
                    </div>
                    <div className="ov-stat-info">
                        <span className="ov-stat-number">{stats.users}</span>
                        <span className="ov-stat-label">Total Users</span>
                    </div>
                    <span className="ov-stat-sub">{stats.activeUsers} in rooms · {stats.paidUsers} paid</span>
                </div>

                <div className="ov-stat-card" onClick={() => navigate('/rooms')}>
                    <div className="ov-stat-icon" style={{ '--accent': '#06b6d4' }}>
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/><polyline points="9,22 9,12 15,12 15,22"/></svg>
                    </div>
                    <div className="ov-stat-info">
                        <span className="ov-stat-number">{stats.rooms}</span>
                        <span className="ov-stat-label">Rooms & Trips</span>
                    </div>
                    <span className="ov-stat-sub">{stats.rooms - stats.trips} rooms · {stats.trips} trips</span>
                </div>

                <div className="ov-stat-card" onClick={() => navigate('/community')}>
                    <div className="ov-stat-icon" style={{ '--accent': '#8b5cf6' }}>
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>
                    </div>
                    <div className="ov-stat-info">
                        <span className="ov-stat-number">{stats.communityProfiles}</span>
                        <span className="ov-stat-label">Community Profiles</span>
                    </div>
                    <span className="ov-stat-sub">{stats.pendingReviews} pending reviews</span>
                </div>

                <div className="ov-stat-card" onClick={() => navigate('/bugs')}>
                    <div className="ov-stat-icon" style={{ '--accent': '#f59e0b' }}>
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M8 2l1.88 1.88M14.12 3.88L16 2M9 7.13v-1a3 3 0 016 0v1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a6 6 0 0112 0v3c0 3.3-2.7 6-6 6z"/></svg>
                    </div>
                    <div className="ov-stat-info">
                        <span className="ov-stat-number">{stats.bugs}</span>
                        <span className="ov-stat-label">Bug Reports</span>
                    </div>
                    <span className="ov-stat-sub">
                        {stats.bugs - stats.resolved} open · {stats.bugs > 0 ? Math.round((stats.resolved / stats.bugs) * 100) : 0}% resolved
                    </span>
                </div>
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
                        <button className="ov-view-all" onClick={() => navigate('/users')}>View all →</button>
                    </div>
                    <div className="ov-list">
                        {recentUsers.map(u => (
                            <div key={u.id} className="ov-list-item" onClick={() => navigate(`/users/${u.id}`)}>
                                <div className="ov-list-avatar" style={{ background: `hsl(${(u.displayName?.charCodeAt(0) || 0) * 7}, 60%, 50%)` }}>
                                    {u.displayName?.[0]?.toUpperCase() || u.email?.[0]?.toUpperCase() || '?'}
                                </div>
                                <div className="ov-list-info">
                                    <span className="ov-list-name">{u.displayName || 'Unknown'}</span>
                                    <span className="ov-list-meta">{u.email || u.phoneNumber || '—'} · {u.subscriptionTier || 'free'}</span>
                                </div>
                                <span className="ov-list-time">{u.createdAt ? formatDistanceToNow(u.createdAt, { addSuffix: true }) : '—'}</span>
                            </div>
                        ))}
                    </div>
                </div>

                {/* Recent Rooms */}
                <div className="ov-card">
                    <div className="ov-card-header">
                        <h3>
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>
                            Recent Rooms
                        </h3>
                        <button className="ov-view-all" onClick={() => navigate('/rooms')}>View all →</button>
                    </div>
                    <div className="ov-list">
                        {recentRooms.map(r => (
                            <div key={r.id} className="ov-list-item" onClick={() => navigate(`/rooms/${r.id}`)}>
                                <div className="ov-list-avatar ov-list-avatar-room">
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>
                                </div>
                                <div className="ov-list-info">
                                    <span className="ov-list-name">{r.name || 'Unnamed Room'}</span>
                                    <span className="ov-list-meta">{r.members?.length || 0} members{r.settings?.isTrip ? ' · Trip' : ''}</span>
                                </div>
                                <span className="ov-list-time">{r.createdAt ? formatDistanceToNow(r.createdAt, { addSuffix: true }) : '—'}</span>
                            </div>
                        ))}
                    </div>
                </div>

                {/* Recent Audit Logs */}
                <div className="ov-card">
                    <div className="ov-card-header">
                        <h3>
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14,2 14,8 20,8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
                            Recent Audit Logs
                        </h3>
                        <button className="ov-view-all" onClick={() => navigate('/logs')}>View all →</button>
                    </div>
                    <div className="ov-list">
                        {recentLogs.length === 0 ? (
                            <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', padding: '12px 0' }}>No audit logs recorded yet.</p>
                        ) : (
                            recentLogs.map(log => (
                                <div
                                    key={log.id}
                                    className="ov-list-item"
                                    onClick={() => log.roomId ? navigate(`/rooms/${log.roomId}`) : navigate('/logs')}
                                >
                                    <div className="ov-bug-dot ov-bug-dot-in-progress" />
                                    <div className="ov-list-info">
                                        <span className="ov-list-name">{log.action || 'event'} {log.expenseDescription ? `· ${log.expenseDescription}` : ''}</span>
                                        <span className="ov-list-meta">{log.memberName || log.performedBy || 'System'}</span>
                                    </div>
                                    <span className="ov-list-time">{log.timestamp ? formatDistanceToNow(log.timestamp, { addSuffix: true }) : '—'}</span>
                                </div>
                            ))
                        )}
                    </div>
                </div>

                {/* Recent Bugs */}
                <div className="ov-card">
                    <div className="ov-card-header">
                        <h3>
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M8 2l1.88 1.88M14.12 3.88L16 2M9 7.13v-1a3 3 0 016 0v1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a6 6 0 0112 0v3c0 3.3-2.7 6-6 6z"/></svg>
                            Latest Bug Reports
                        </h3>
                        <button className="ov-view-all" onClick={() => navigate('/bugs')}>View all →</button>
                    </div>
                    <div className="ov-list">
                        {recentBugs.map(b => (
                            <div key={b.id} className="ov-list-item" onClick={() => navigate(`/bugs/${b.id}`)}>
                                <div className={`ov-bug-dot ov-bug-dot-${b.status || 'open'}`} />
                                <div className="ov-list-info">
                                    <span className="ov-list-name">{b.title}</span>
                                    <span className="ov-list-meta">{b.contact || '—'} · {b.status || 'open'}</span>
                                </div>
                                <span className="ov-list-time">{b.createdAt ? formatDistanceToNow(b.createdAt, { addSuffix: true }) : '—'}</span>
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
}
