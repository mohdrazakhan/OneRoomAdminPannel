import { useState, useEffect, useMemo } from 'react';
import { collection, collectionGroup, getDocs, query, orderBy, limit } from 'firebase/firestore';
import { db } from '../config/firebase';
import { fetchSubcollectionAcrossDocs } from '../utils/firestoreBatch';
import { useNavigate } from 'react-router-dom';
import { format, formatDistanceToNow } from 'date-fns';
import './AuditLogsPage.css';

export default function AuditLogsPage() {
    const navigate = useNavigate();
    const [tab, setTab] = useState('room_audit');
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState('');
    const [roomLogs, setRoomLogs] = useState([]);
    const [adminLogs, setAdminLogs] = useState([]);
    const [pointLogs, setPointLogs] = useState([]);
    const [notifLogs, setNotifLogs] = useState([]);
    const [userMap, setUserMap] = useState({});
    const [roomMap, setRoomMap] = useState({});

    useEffect(() => {
        const fetchLogs = async () => {
            try {
                const [usersSnap, roomsSnap, auditSnap, adminSnap, notifsSnap] = await Promise.all([
                    getDocs(collection(db, 'users')),
                    getDocs(collection(db, 'rooms')),
                    getDocs(query(collectionGroup(db, 'auditLog'), orderBy('timestamp', 'desc'), limit(200)))
                        .catch(() => getDocs(collectionGroup(db, 'auditLog')).catch(() => ({ docs: [] }))),
                    getDocs(query(collection(db, 'admin_audit_logs'), orderBy('createdAt', 'desc'), limit(100)))
                        .catch(() => getDocs(collection(db, 'admin_audit_logs')).catch(() => ({ docs: [] }))),
                    getDocs(query(collection(db, 'notifications'), orderBy('createdAt', 'desc'), limit(100)))
                        .catch(() => getDocs(collection(db, 'notifications')).catch(() => ({ docs: [] }))),
                ]);

                const roomIds = roomsSnap.docs.map(d => d.id);
                const pointsList = await fetchSubcollectionAcrossDocs('rooms', roomIds, 'pointTransactions');

                const uMap = {};
                usersSnap.docs.forEach(d => {
                    const u = d.data();
                    uMap[d.id] = u.displayName || u.email || u.phoneNumber || d.id;
                });
                setUserMap(uMap);

                const rMap = {};
                roomsSnap.docs.forEach(d => {
                    rMap[d.id] = d.data().name || 'Unnamed Room';
                });
                setRoomMap(rMap);

                const rLogs = auditSnap.docs.map(d => {
                    const data = d.data();
                    const roomId = d.ref.parent?.parent?.id || null;
                    return {
                        id: d.id,
                        roomId,
                        ...data,
                        ts: data.timestamp?.toDate?.() || data.clientTimestamp?.toDate?.() || null,
                    };
                });
                rLogs.sort((a, b) => (b.ts?.getTime?.() || 0) - (a.ts?.getTime?.() || 0));
                setRoomLogs(rLogs);

                const aLogs = adminSnap.docs.map(d => ({
                    id: d.id,
                    ...d.data(),
                    ts: d.data().createdAt?.toDate?.() || null,
                }));
                aLogs.sort((a, b) => (b.ts?.getTime?.() || 0) - (a.ts?.getTime?.() || 0));
                setAdminLogs(aLogs);

                const pLogs = pointsList.map(({ parentId: roomId, id, data }) => ({
                    id,
                    roomId,
                    ...data,
                    ts: data.createdAt?.toDate?.() || data.timestamp?.toDate?.() || null,
                }));
                pLogs.sort((a, b) => (b.ts?.getTime?.() || 0) - (a.ts?.getTime?.() || 0));
                setPointLogs(pLogs.slice(0, 200));

                const nLogs = notifsSnap.docs.map(d => ({
                    id: d.id,
                    ...d.data(),
                    ts: d.data().createdAt?.toDate?.() || null,
                }));
                nLogs.sort((a, b) => (b.ts?.getTime?.() || 0) - (a.ts?.getTime?.() || 0));
                setNotifLogs(nLogs);
            } catch (err) {
                console.error('Failed to load audit logs:', err);
            } finally {
                setLoading(false);
            }
        };
        fetchLogs();
    }, []);

    const filteredRoomLogs = useMemo(() => {
        if (!search.trim()) return roomLogs;
        const q = search.toLowerCase();
        return roomLogs.filter(l =>
            (l.action || '').toLowerCase().includes(q) ||
            (l.expenseDescription || '').toLowerCase().includes(q) ||
            (l.memberName || '').toLowerCase().includes(q) ||
            (userMap[l.performedBy] || '').toLowerCase().includes(q) ||
            (roomMap[l.roomId] || '').toLowerCase().includes(q)
        );
    }, [roomLogs, search, userMap, roomMap]);

    const filteredAdminLogs = useMemo(() => {
        if (!search.trim()) return adminLogs;
        const q = search.toLowerCase();
        return adminLogs.filter(l =>
            (l.action || '').toLowerCase().includes(q) ||
            (l.actor || '').toLowerCase().includes(q) ||
            JSON.stringify(l.details || {}).toLowerCase().includes(q)
        );
    }, [adminLogs, search]);

    const filteredPointLogs = useMemo(() => {
        if (!search.trim()) return pointLogs;
        const q = search.toLowerCase();
        return pointLogs.filter(l =>
            (l.reason || l.type || '').toLowerCase().includes(q) ||
            (userMap[l.userId] || '').toLowerCase().includes(q) ||
            (roomMap[l.roomId] || '').toLowerCase().includes(q)
        );
    }, [pointLogs, search, userMap, roomMap]);

    const filteredNotifs = useMemo(() => {
        if (!search.trim()) return notifLogs;
        const q = search.toLowerCase();
        return notifLogs.filter(l =>
            (l.title || '').toLowerCase().includes(q) ||
            (l.body || l.message || '').toLowerCase().includes(q) ||
            (userMap[l.userId] || '').toLowerCase().includes(q)
        );
    }, [notifLogs, search, userMap]);

    if (loading) {
        return <div className="dashboard-loading"><div className="loader-ring" /><p>Loading system & audit logs...</p></div>;
    }

    return (
        <div className="audit-logs-page animate-fade-in">
            <div className="page-header">
                <h1 className="page-title">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14,2 14,8 20,8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
                    Audit & System Logs
                </h1>
                <p className="page-subtitle">Monitor Firestore audit trails, admin actions, point transactions, and notifications</p>
            </div>

            <div className="logs-toolbar">
                <div className="filter-tabs">
                    <button className={`filter-tab ${tab === 'room_audit' ? 'filter-active' : ''}`} onClick={() => setTab('room_audit')}>
                        Room Audit ({roomLogs.length})
                    </button>
                    <button className={`filter-tab ${tab === 'admin_audit' ? 'filter-active' : ''}`} onClick={() => setTab('admin_audit')}>
                        Admin Logs ({adminLogs.length})
                    </button>
                    <button className={`filter-tab ${tab === 'points' ? 'filter-active' : ''}`} onClick={() => setTab('points')}>
                        Points ({pointLogs.length})
                    </button>
                    <button className={`filter-tab ${tab === 'notifications' ? 'filter-active' : ''}`} onClick={() => setTab('notifications')}>
                        Notifications ({notifLogs.length})
                    </button>
                </div>

                <div className="search-wrap">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                    <input type="text" placeholder="Search logs by action, user, room..." value={search} onChange={e => setSearch(e.target.value)} />
                    {search && <button className="search-clear" onClick={() => setSearch('')}>✕</button>}
                </div>
            </div>

            {tab === 'room_audit' && (
                <div className="logs-table-wrap">
                    {filteredRoomLogs.length === 0 ? (
                        <div className="empty-state"><h3>No room audit logs found</h3></div>
                    ) : (
                        <table className="logs-table">
                            <thead>
                                <tr>
                                    <th>Action</th>
                                    <th>Actor</th>
                                    <th>Room</th>
                                    <th>Details</th>
                                    <th>Time</th>
                                </tr>
                            </thead>
                            <tbody>
                                {filteredRoomLogs.map(log => (
                                    <tr key={log.id} className="clickable-row" onClick={() => log.roomId && navigate(`/rooms/${log.roomId}`)}>
                                        <td><span className="log-action-badge">{log.action || 'event'}</span></td>
                                        <td>{userMap[log.performedBy] || log.memberName || log.performedBy || 'System'}</td>
                                        <td>{roomMap[log.roomId] || log.roomId || '—'}</td>
                                        <td className="log-details-cell">
                                            {log.expenseDescription && <span>{log.expenseDescription} </span>}
                                            {log.changes && (
                                                <span className="log-json">{JSON.stringify(log.changes)}</span>
                                            )}
                                            {!log.expenseDescription && !log.changes && (log.memberId ? `Member: ${log.memberName || log.memberId}` : '—')}
                                        </td>
                                        <td title={log.ts ? format(log.ts, 'PPpp') : ''}>
                                            {log.ts ? formatDistanceToNow(log.ts, { addSuffix: true }) : '—'}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>
            )}

            {tab === 'admin_audit' && (
                <div className="logs-table-wrap">
                    {filteredAdminLogs.length === 0 ? (
                        <div className="empty-state"><h3>No admin audit logs found</h3></div>
                    ) : (
                        <table className="logs-table">
                            <thead>
                                <tr>
                                    <th>Action</th>
                                    <th>Actor</th>
                                    <th>Details</th>
                                    <th>Time</th>
                                </tr>
                            </thead>
                            <tbody>
                                {filteredAdminLogs.map(log => (
                                    <tr key={log.id}>
                                        <td><span className="log-action-badge log-action-admin">{log.action}</span></td>
                                        <td>{userMap[log.actor] || log.actor || '—'}</td>
                                        <td className="log-details-cell"><span className="log-json">{JSON.stringify(log.details || {})}</span></td>
                                        <td>{log.ts ? formatDistanceToNow(log.ts, { addSuffix: true }) : '—'}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>
            )}

            {tab === 'points' && (
                <div className="logs-table-wrap">
                    {filteredPointLogs.length === 0 ? (
                        <div className="empty-state"><h3>No point transactions found</h3></div>
                    ) : (
                        <table className="logs-table">
                            <thead>
                                <tr>
                                    <th>User</th>
                                    <th>Room</th>
                                    <th>Points</th>
                                    <th>Reason / Type</th>
                                    <th>Time</th>
                                </tr>
                            </thead>
                            <tbody>
                                {filteredPointLogs.map(log => (
                                    <tr key={log.id} className="clickable-row" onClick={() => log.roomId && navigate(`/rooms/${log.roomId}`)}>
                                        <td>{userMap[log.userId] || log.userId || '—'}</td>
                                        <td>{roomMap[log.roomId] || log.roomId || '—'}</td>
                                        <td><span className={`log-points ${(log.points || log.amount || 0) >= 0 ? 'pts-pos' : 'pts-neg'}`}>{(log.points || log.amount || 0) >= 0 ? '+' : ''}{log.points ?? log.amount ?? 0}</span></td>
                                        <td>{log.reason || log.taskTitle || log.type || '—'}</td>
                                        <td>{log.ts ? formatDistanceToNow(log.ts, { addSuffix: true }) : '—'}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>
            )}

            {tab === 'notifications' && (
                <div className="logs-table-wrap">
                    {filteredNotifs.length === 0 ? (
                        <div className="empty-state"><h3>No system notifications found</h3></div>
                    ) : (
                        <table className="logs-table">
                            <thead>
                                <tr>
                                    <th>Title</th>
                                    <th>Message</th>
                                    <th>Target User</th>
                                    <th>Type</th>
                                    <th>Time</th>
                                </tr>
                            </thead>
                            <tbody>
                                {filteredNotifs.map(log => (
                                    <tr key={log.id}>
                                        <td>{log.title || '—'}</td>
                                        <td className="log-details-cell">{log.body || log.message || '—'}</td>
                                        <td>{userMap[log.userId] || log.userId || '—'}</td>
                                        <td><span className="log-action-badge">{log.type || 'info'}</span></td>
                                        <td>{log.ts ? formatDistanceToNow(log.ts, { addSuffix: true }) : '—'}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>
            )}
        </div>
    );
}
