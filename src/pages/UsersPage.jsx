import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatDistanceToNow, format } from 'date-fns';
import {
    loadUsersList,
    loadRoomsList,
    getCachedUsers,
    getCachedRooms,
    buildRoomCounts,
    downloadCsv,
} from '../utils/dataLoaders';
import Pagination from '../components/Pagination';
import './UsersPage.css';

const TIER_COLORS = {
    free: '#64748b',
    standard: '#f59e0b',
    plus: '#8b5cf6',
};

function SortIcon({ field, sortField, sortDir }) {
    return (
        <span className={`sort-icon ${sortField === field ? 'sort-active' : ''}`}>
            {sortField === field ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}
        </span>
    );
}

export default function UsersPage() {
    const navigate = useNavigate();
    const [initialUsers] = useState(() => getCachedUsers());
    const [initialRooms] = useState(() => getCachedRooms());

    const [users, setUsers] = useState(initialUsers?.data || []);
    const [roomCounts, setRoomCounts] = useState(() =>
        initialRooms ? buildRoomCounts(initialRooms.data) : {}
    );
    const [lastUpdated, setLastUpdated] = useState(initialUsers?.timestamp || null);
    const [loading, setLoading] = useState(!initialUsers);
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState(null);

    const [searchQuery, setSearchQuery] = useState('');
    const [tierFilter, setTierFilter] = useState('all');
    const [sortField, setSortField] = useState('createdAt');
    const [sortDir, setSortDir] = useState('desc');
    const [tableScale, setTableScale] = useState(1);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(25);

    const mountedRef = useRef(true);
    const hasDataRef = useRef(Boolean(initialUsers));

    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const fetchData = useCallback(async ({ force = false } = {}) => {
        setError(null);
        if (force || hasDataRef.current) setRefreshing(true);
        else setLoading(true);

        try {
            const [usersEntry, roomsEntry] = await Promise.all([
                loadUsersList({ force }),
                loadRoomsList({ force }),
            ]);
            if (!mountedRef.current) return;
            hasDataRef.current = true;
            setUsers(usersEntry.data);
            setRoomCounts(buildRoomCounts(roomsEntry.data));
            setLastUpdated(usersEntry.timestamp);
        } catch (err) {
            console.error('Failed to fetch users:', err);
            if (!mountedRef.current) return;
            setError(err?.message || 'Unable to load users.');
        } finally {
            if (mountedRef.current) {
                setLoading(false);
                setRefreshing(false);
            }
        }
    }, []);

    useEffect(() => {
        if (initialUsers && initialRooms) return;
        const timer = setTimeout(() => { fetchData({ force: false }); }, 0);
        return () => clearTimeout(timer);
    }, [initialUsers, initialRooms, fetchData]);

    const filtered = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return users
            .filter(u => {
                if (tierFilter !== 'all' && (u.subscriptionTier || 'free') !== tierFilter) return false;
                if (!q) return true;
                return (
                    u.displayName?.toLowerCase().includes(q) ||
                    u.email?.toLowerCase().includes(q) ||
                    u.phoneNumber?.toLowerCase().includes(q) ||
                    u.id.toLowerCase().includes(q)
                );
            })
            .sort((a, b) => {
                let valA, valB;
                if (sortField === 'createdAt') {
                    valA = a.createdAt?.getTime?.() || 0;
                    valB = b.createdAt?.getTime?.() || 0;
                } else if (sortField === 'rooms') {
                    valA = roomCounts[a.id] || 0;
                    valB = roomCounts[b.id] || 0;
                } else {
                    valA = (a[sortField] || '').toString().toLowerCase();
                    valB = (b[sortField] || '').toString().toLowerCase();
                }
                if (valA === valB) return 0;
                return sortDir === 'asc' ? (valA > valB ? 1 : -1) : (valA < valB ? 1 : -1);
            });
    }, [users, roomCounts, searchQuery, tierFilter, sortField, sortDir]);

    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    const safePage = Math.min(page, totalPages);
    const paginated = useMemo(() => {
        const start = (safePage - 1) * pageSize;
        return filtered.slice(start, start + pageSize);
    }, [filtered, safePage, pageSize]);

    const tierCounts = useMemo(() => {
        const c = { all: users.length, free: 0, standard: 0, plus: 0 };
        users.forEach(u => {
            const t = (u.subscriptionTier || 'free').toLowerCase();
            if (c[t] !== undefined) c[t]++;
            else c.free++;
        });
        return c;
    }, [users]);

    const handleSort = (field) => {
        if (sortField === field) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
        else { setSortField(field); setSortDir('desc'); }
        setPage(1);
    };

    const handleExport = () => {
        downloadCsv(
            `oneroom-users-${format(new Date(), 'yyyy-MM-dd')}.csv`,
            ['UID', 'Name', 'Email', 'Phone', 'Tier', 'Rooms', 'Joined'],
            filtered.map(u => [
                u.id,
                u.displayName || 'Unknown',
                u.email || '',
                u.phoneNumber || '',
                u.subscriptionTier || 'free',
                roomCounts[u.id] || 0,
                u.createdAt ? format(u.createdAt, 'yyyy-MM-dd') : '',
            ])
        );
    };

    return (
        <div className="users-page" style={{ '--table-scale': tableScale }}>
            <div className="page-header ap-header-row">
                <div>
                    <h1 className="page-title">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87"/><path d="M16 3.13a4 4 0 010 7.75"/></svg>
                        User Management
                    </h1>
                    <p className="page-subtitle">
                        {users.length.toLocaleString('en-IN')} registered users
                        {lastUpdated && (
                            <span className="ap-sync-meta"> · Synced {formatDistanceToNow(new Date(lastUpdated), { addSuffix: true })}</span>
                        )}
                    </p>
                </div>

                <div className="ap-header-actions">
                    <button type="button" className="ap-btn" onClick={handleExport} disabled={filtered.length === 0}>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                        CSV
                    </button>
                    <button
                        type="button"
                        className={`ap-btn ap-btn-primary ${refreshing ? 'is-busy' : ''}`}
                        onClick={() => fetchData({ force: true })}
                        disabled={refreshing}
                    >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/></svg>
                        {refreshing ? 'Syncing…' : 'Refresh'}
                    </button>
                </div>
            </div>

            {error && (
                <div className="ap-banner-error">
                    <span>Could not load users: {error}</span>
                    <button type="button" onClick={() => fetchData({ force: true })}>Retry</button>
                </div>
            )}

            {/* Toolbar */}
            <div className="users-toolbar">
                <div className="search-wrap">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                    <input
                        type="text"
                        placeholder="Search by name, email, phone, or UID..."
                        value={searchQuery}
                        onChange={e => { setSearchQuery(e.target.value); setPage(1); }}
                    />
                    {searchQuery && (
                        <button type="button" className="search-clear" onClick={() => { setSearchQuery(''); setPage(1); }}>✕</button>
                    )}
                </div>
                <div className="filter-tabs">
                    {['all', 'free', 'standard', 'plus'].map(t => (
                        <button
                            type="button"
                            key={t}
                            className={`filter-tab ${tierFilter === t ? 'filter-active' : ''}`}
                            onClick={() => { setTierFilter(t); setPage(1); }}
                        >
                            {t === 'all' ? 'All' : t.charAt(0).toUpperCase() + t.slice(1)}
                            <span className="filter-count">{tierCounts[t]}</span>
                        </button>
                    ))}
                    <div className="table-zoom-slider" title="Adjust table density">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="8" y1="11" x2="14" y2="11"/></svg>
                        <input type="range" min="0.7" max="1.5" step="0.1" value={tableScale} onChange={e => setTableScale(parseFloat(e.target.value))} />
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>
                    </div>
                </div>
            </div>

            {loading ? (
                <div className="ap-skeleton-table">
                    {[1, 2, 3, 4, 5, 6, 7, 8].map(i => <div key={i} className="ap-skeleton-row" />)}
                </div>
            ) : filtered.length === 0 ? (
                <div className="empty-state animate-fade-in">
                    <h3>No users found</h3>
                    <p>{searchQuery ? 'Try a different search' : 'No users match this filter'}</p>
                </div>
            ) : (
                <>
                    <div className="users-table-wrap animate-fade-in">
                        <table className="users-table">
                            <thead>
                                <tr>
                                    <th onClick={() => handleSort('displayName')}>User <SortIcon field="displayName" sortField={sortField} sortDir={sortDir} /></th>
                                    <th onClick={() => handleSort('email')}>Email <SortIcon field="email" sortField={sortField} sortDir={sortDir} /></th>
                                    <th>Phone</th>
                                    <th>Tier</th>
                                    <th onClick={() => handleSort('rooms')}>Rooms <SortIcon field="rooms" sortField={sortField} sortDir={sortDir} /></th>
                                    <th onClick={() => handleSort('createdAt')}>Joined <SortIcon field="createdAt" sortField={sortField} sortDir={sortDir} /></th>
                                </tr>
                            </thead>
                            <tbody>
                                {paginated.map(u => (
                                    <tr key={u.id} className="user-row" onClick={() => navigate(`/users/${u.id}`)}>
                                        <td>
                                            <div className="user-cell">
                                                <div className="user-avatar-sm" style={{ background: `hsl(${(u.displayName?.charCodeAt(0) || 0) * 7}, 60%, 50%)` }}>
                                                    {u.photoUrl ? (
                                                        <img src={u.photoUrl} alt="" loading="lazy" />
                                                    ) : (
                                                        u.displayName?.[0]?.toUpperCase() || '?'
                                                    )}
                                                </div>
                                                <span className="user-name">{u.displayName || 'Unknown'}</span>
                                            </div>
                                        </td>
                                        <td className="user-email">{u.email || '—'}</td>
                                        <td className="user-phone">{u.phoneNumber || '—'}</td>
                                        <td>
                                            <span className="tier-badge" style={{ '--tier-color': TIER_COLORS[u.subscriptionTier || 'free'] }}>
                                                {(u.subscriptionTier || 'free').charAt(0).toUpperCase() + (u.subscriptionTier || 'free').slice(1)}
                                            </span>
                                        </td>
                                        <td className="user-rooms">{roomCounts[u.id] || 0}</td>
                                        <td className="user-date" title={u.createdAt ? format(u.createdAt, 'MMM d, yyyy · h:mm a') : ''}>
                                            {u.createdAt ? formatDistanceToNow(u.createdAt, { addSuffix: true }) : '—'}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>

                    <Pagination
                        totalItems={filtered.length}
                        currentPage={safePage}
                        pageSize={pageSize}
                        onPageChange={setPage}
                        onPageSizeChange={n => { setPageSize(n); setPage(1); }}
                        itemLabel="users"
                    />
                </>
            )}
        </div>
    );
}
