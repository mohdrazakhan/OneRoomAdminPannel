import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatDistanceToNow, format } from 'date-fns';
import { loadRoomsList, getCachedRooms, downloadCsv } from '../utils/dataLoaders';
import Pagination from '../components/Pagination';
import './RoomsPage.css';

function SortIcon({ field, sortField, sortDir }) {
    return (
        <span className={`sort-icon ${sortField === field ? 'sort-active' : ''}`}>
            {sortField === field ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}
        </span>
    );
}

export default function RoomsPage() {
    const navigate = useNavigate();
    const [initialRooms] = useState(() => getCachedRooms());

    const [rooms, setRooms] = useState(initialRooms?.data || []);
    const [lastUpdated, setLastUpdated] = useState(initialRooms?.timestamp || null);
    const [loading, setLoading] = useState(!initialRooms);
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState(null);

    const [searchQuery, setSearchQuery] = useState('');
    const [typeFilter, setTypeFilter] = useState('all');
    const [sortField, setSortField] = useState('createdAt');
    const [sortDir, setSortDir] = useState('desc');
    const [tableScale, setTableScale] = useState(1);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(25);

    const mountedRef = useRef(true);
    const hasDataRef = useRef(Boolean(initialRooms));

    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const fetchRooms = useCallback(async ({ force = false } = {}) => {
        setError(null);
        if (force || hasDataRef.current) setRefreshing(true);
        else setLoading(true);

        try {
            const entry = await loadRoomsList({ force });
            if (!mountedRef.current) return;
            hasDataRef.current = true;
            setRooms(entry.data);
            setLastUpdated(entry.timestamp);
        } catch (err) {
            console.error('Failed to fetch rooms:', err);
            if (!mountedRef.current) return;
            setError(err?.message || 'Unable to load rooms.');
        } finally {
            if (mountedRef.current) {
                setLoading(false);
                setRefreshing(false);
            }
        }
    }, []);

    useEffect(() => {
        if (initialRooms) return;
        const timer = setTimeout(() => { fetchRooms({ force: false }); }, 0);
        return () => clearTimeout(timer);
    }, [initialRooms, fetchRooms]);

    const filtered = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return rooms
            .filter(r => {
                const isTrip = r.settings?.isTrip === true;
                if (typeFilter === 'room' && isTrip) return false;
                if (typeFilter === 'trip' && !isTrip) return false;
                if (!q) return true;
                return (
                    r.name?.toLowerCase().includes(q) ||
                    r.joinCode?.toLowerCase().includes(q) ||
                    r.id.toLowerCase().includes(q)
                );
            })
            .sort((a, b) => {
                let valA, valB;
                if (sortField === 'createdAt') {
                    valA = a.createdAt?.getTime?.() || 0;
                    valB = b.createdAt?.getTime?.() || 0;
                } else if (sortField === 'members') {
                    valA = a.members?.length || 0;
                    valB = b.members?.length || 0;
                } else {
                    valA = (a[sortField] || '').toString().toLowerCase();
                    valB = (b[sortField] || '').toString().toLowerCase();
                }
                if (valA === valB) return 0;
                return sortDir === 'asc' ? (valA > valB ? 1 : -1) : (valA < valB ? 1 : -1);
            });
    }, [rooms, searchQuery, typeFilter, sortField, sortDir]);

    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    const safePage = Math.min(page, totalPages);
    const paginated = useMemo(() => {
        const start = (safePage - 1) * pageSize;
        return filtered.slice(start, start + pageSize);
    }, [filtered, safePage, pageSize]);

    const tripCount = useMemo(() => rooms.filter(r => r.settings?.isTrip === true).length, [rooms]);
    const roomCount = rooms.length - tripCount;

    const handleSort = (field) => {
        if (sortField === field) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
        else { setSortField(field); setSortDir('desc'); }
        setPage(1);
    };

    const handleExport = () => {
        downloadCsv(
            `oneroom-rooms-${format(new Date(), 'yyyy-MM-dd')}.csv`,
            ['ID', 'Name', 'Type', 'Members', 'Join Code', 'Created'],
            filtered.map(r => [
                r.id,
                r.name || 'Unnamed',
                r.settings?.isTrip ? 'Trip' : 'Room',
                r.members?.length || 0,
                r.joinCode || '',
                r.createdAt ? format(r.createdAt, 'yyyy-MM-dd') : '',
            ])
        );
    };

    return (
        <div className="rooms-page" style={{ '--table-scale': tableScale }}>
            <div className="page-header ap-header-row">
                <div>
                    <h1 className="page-title">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/><polyline points="9,22 9,12 15,12 15,22"/></svg>
                        Room Management
                    </h1>
                    <p className="page-subtitle">
                        {rooms.length.toLocaleString('en-IN')} total ({roomCount} regular, {tripCount} trips)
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
                        onClick={() => fetchRooms({ force: true })}
                        disabled={refreshing}
                    >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/></svg>
                        {refreshing ? 'Syncing…' : 'Refresh'}
                    </button>
                </div>
            </div>

            {error && (
                <div className="ap-banner-error">
                    <span>Could not load rooms: {error}</span>
                    <button type="button" onClick={() => fetchRooms({ force: true })}>Retry</button>
                </div>
            )}

            <div className="rooms-toolbar">
                <div className="search-wrap">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                    <input
                        type="text"
                        placeholder="Search by name, join code, or ID..."
                        value={searchQuery}
                        onChange={e => { setSearchQuery(e.target.value); setPage(1); }}
                    />
                    {searchQuery && (
                        <button type="button" className="search-clear" onClick={() => { setSearchQuery(''); setPage(1); }}>✕</button>
                    )}
                </div>
                <div className="filter-tabs">
                    <button type="button" className={`filter-tab ${typeFilter === 'all' ? 'filter-active' : ''}`} onClick={() => { setTypeFilter('all'); setPage(1); }}>All ({rooms.length})</button>
                    <button type="button" className={`filter-tab ${typeFilter === 'room' ? 'filter-active' : ''}`} onClick={() => { setTypeFilter('room'); setPage(1); }}>Rooms ({roomCount})</button>
                    <button type="button" className={`filter-tab ${typeFilter === 'trip' ? 'filter-active' : ''}`} onClick={() => { setTypeFilter('trip'); setPage(1); }}>Trips ({tripCount})</button>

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
                    <h3>No rooms found</h3>
                    <p>{searchQuery ? 'Try a different search query' : 'No rooms match this filter'}</p>
                </div>
            ) : (
                <>
                    <div className="rooms-table-wrap animate-fade-in">
                        <table className="rooms-table">
                            <thead>
                                <tr>
                                    <th onClick={() => handleSort('name')}>Room Name <SortIcon field="name" sortField={sortField} sortDir={sortDir} /></th>
                                    <th>Type</th>
                                    <th onClick={() => handleSort('members')}>Members <SortIcon field="members" sortField={sortField} sortDir={sortDir} /></th>
                                    <th>Join Code</th>
                                    <th>Guests</th>
                                    <th onClick={() => handleSort('createdAt')}>Created <SortIcon field="createdAt" sortField={sortField} sortDir={sortDir} /></th>
                                </tr>
                            </thead>
                            <tbody>
                                {paginated.map(r => {
                                    const isTrip = r.settings?.isTrip === true;
                                    const guestCount = r.guests ? Object.keys(r.guests).filter(k => r.guests[k]?.isActive !== false).length : 0;
                                    return (
                                        <tr key={r.id} className="room-row" onClick={() => navigate(`/rooms/${r.id}`)}>
                                            <td>
                                                <div className="room-cell">
                                                    <div className={`room-icon ${isTrip ? 'room-icon-trip' : ''}`}>
                                                        {isTrip ? '✈️' : '🏠'}
                                                    </div>
                                                    <span className="room-name-text">{r.name || 'Unnamed'}</span>
                                                </div>
                                            </td>
                                            <td>
                                                <span className={`type-badge ${isTrip ? 'type-trip' : 'type-room'}`}>
                                                    {isTrip ? 'Trip' : 'Room'}
                                                </span>
                                            </td>
                                            <td className="room-members-count">{r.members?.length || 0}</td>
                                            <td><span className="join-code">{r.joinCode || '—'}</span></td>
                                            <td className="room-guests-count">{guestCount || '—'}</td>
                                            <td className="room-date" title={r.createdAt ? format(r.createdAt, 'MMM d, yyyy · h:mm a') : ''}>
                                                {r.createdAt ? formatDistanceToNow(r.createdAt, { addSuffix: true }) : '—'}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>

                    <Pagination
                        totalItems={filtered.length}
                        currentPage={safePage}
                        pageSize={pageSize}
                        onPageChange={setPage}
                        onPageSizeChange={n => { setPageSize(n); setPage(1); }}
                        itemLabel="rooms"
                    />
                </>
            )}
        </div>
    );
}
