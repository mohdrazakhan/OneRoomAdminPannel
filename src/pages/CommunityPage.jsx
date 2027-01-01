import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
    collection,
    getDocs,
    getCountFromServer,
    doc,
    updateDoc,
    deleteDoc,
    query,
    where,
    orderBy,
    limit,
    serverTimestamp,
} from 'firebase/firestore';
import { db, auth } from '../config/firebase';
import { useNavigate } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import { getCache, setCache, clearCache } from '../utils/adminCache';
import Pagination from '../components/Pagination';
import './CommunityPage.css';

const TAB_CONFIG = {
    profiles: { collection: 'community_profiles', cacheKey: 'comm_profiles' },
    mod_apps: { collection: 'community_mod_applications', cacheKey: 'comm_mod_apps' },
    gender_reqs: { collection: 'community_gender_requests', cacheKey: 'comm_gender_reqs' },
    market: { collection: 'community_market_items', cacheKey: 'comm_market' },
    pool: { collection: 'community_pool_messages', cacheKey: 'comm_pool' },
    blocks: { collection: 'community_chat_blocks', cacheKey: 'comm_blocks' },
};

function toDate(ts) {
    if (!ts) return null;
    if (typeof ts?.toDate === 'function') return ts.toDate();
    return null;
}

async function fetchTabData(tabKey) {
    const cfg = TAB_CONFIG[tabKey];
    const colRef = collection(db, cfg.collection);

    let snap;
    if (tabKey === 'pool') {
        try {
            snap = await getDocs(query(colRef, orderBy('createdAt', 'desc'), limit(100)));
        } catch {
            snap = await getDocs(query(colRef, limit(100)));
        }
    } else {
        snap = await getDocs(colRef);
    }

    const list = snap.docs.map(d => {
        const raw = d.data();
        return {
            id: d.id,
            ...raw,
            lastActive: toDate(raw.lastActive),
            submittedAt: toDate(raw.submittedAt),
            createdAt: toDate(raw.createdAt) || toDate(raw.submittedAt),
        };
    });

    if (tabKey === 'profiles') {
        list.sort((a, b) => (b.lastActive?.getTime?.() || 0) - (a.lastActive?.getTime?.() || 0));
    } else if (tabKey === 'mod_apps') {
        list.sort((a, b) => (b.submittedAt?.getTime?.() || 0) - (a.submittedAt?.getTime?.() || 0));
    } else {
        list.sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0));
    }

    return setCache(cfg.cacheKey, list).data;
}

export default function CommunityPage() {
    const navigate = useNavigate();
    const [tab, setTab] = useState('profiles');
    const [search, setSearch] = useState('');
    const [toast, setToast] = useState(null);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(20);

    const [tabData, setTabData] = useState(() => ({
        profiles: getCache(TAB_CONFIG.profiles.cacheKey)?.data || null,
        mod_apps: getCache(TAB_CONFIG.mod_apps.cacheKey)?.data || null,
        gender_reqs: getCache(TAB_CONFIG.gender_reqs.cacheKey)?.data || null,
        market: getCache(TAB_CONFIG.market.cacheKey)?.data || null,
        pool: getCache(TAB_CONFIG.pool.cacheKey)?.data || null,
        blocks: getCache(TAB_CONFIG.blocks.cacheKey)?.data || null,
    }));

    const [counts, setCounts] = useState(() => getCache('comm_counts')?.data || null);
    const [tabLoading, setTabLoading] = useState({});
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState(null);

    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const showToast = useCallback((msg, type = 'success') => {
        setToast({ msg, type });
        setTimeout(() => {
            if (mountedRef.current) setToast(null);
        }, 3000);
    }, []);

    // Load lightweight badge counts once (6 cheap count reads — 0 payloads)
    const loadCounts = useCallback(async ({ force = false } = {}) => {
        if (!force && getCache('comm_counts')) return;
        const safe = (q) => getCountFromServer(q).then(s => Number(s.data().count || 0)).catch(() => 0);
        const [profiles, modPending, genderPending, market, pool, blocks] = await Promise.all([
            safe(collection(db, 'community_profiles')),
            safe(query(collection(db, 'community_mod_applications'), where('status', '==', 'pending'))),
            safe(query(collection(db, 'community_gender_requests'), where('status', '==', 'pending'))),
            safe(collection(db, 'community_market_items')),
            safe(collection(db, 'community_pool_messages')),
            safe(collection(db, 'community_chat_blocks')),
        ]);
        if (!mountedRef.current) return;
        const next = { profiles, modPending, genderPending, market, pool, blocks };
        setCache('comm_counts', next);
        setCounts(next);
    }, []);

    const loadTab = useCallback(async (tabKey, { force = false } = {}) => {
        const cfg = TAB_CONFIG[tabKey];
        if (!force) {
            const cached = getCache(cfg.cacheKey);
            if (cached) {
                setTabData(prev => ({ ...prev, [tabKey]: cached.data }));
                return;
            }
        } else {
            clearCache(cfg.cacheKey);
        }

        setError(null);
        if (force) setRefreshing(true);
        setTabLoading(prev => ({ ...prev, [tabKey]: true }));

        try {
            const list = await fetchTabData(tabKey);
            if (!mountedRef.current) return;
            setTabData(prev => ({ ...prev, [tabKey]: list }));
        } catch (err) {
            console.error(`Failed to fetch ${tabKey}:`, err);
            if (!mountedRef.current) return;
            setError(err?.message || 'Unable to load community data.');
        } finally {
            if (mountedRef.current) {
                setTabLoading(prev => ({ ...prev, [tabKey]: false }));
                setRefreshing(false);
            }
        }
    }, []);

    // Only fetch the active tab + lightweight badge counts on mount / tab change
    useEffect(() => {
        const t = setTimeout(() => {
            void loadCounts({ force: false });
            void loadTab(tab, { force: false });
        }, 0);
        return () => clearTimeout(t);
    }, [tab, loadCounts, loadTab]);

    const handleRefresh = async () => {
        await Promise.all([
            loadTab(tab, { force: true }),
            loadCounts({ force: true }),
        ]);
    };

    const updateTabList = (tabKey, updater) => {
        setTabData(prev => {
            const nextList = updater(prev[tabKey] || []);
            setCache(TAB_CONFIG[tabKey].cacheKey, nextList);
            return { ...prev, [tabKey]: nextList };
        });
    };

    const handleToggleSuspend = async (profile) => {
        try {
            const next = !profile.moderationSuspended;
            await updateDoc(doc(db, 'community_profiles', profile.id), { moderationSuspended: next });
            updateTabList('profiles', list =>
                list.map(p => p.id === profile.id ? { ...p, moderationSuspended: next } : p)
            );
            showToast(next ? `Suspended ${profile.displayName}` : `Unsuspended ${profile.displayName}`);
        } catch (err) {
            showToast('Failed: ' + err.message, 'error');
        }
    };

    const handleRoleChange = async (profile, newRole) => {
        try {
            await updateDoc(doc(db, 'community_profiles', profile.id), { role: newRole });
            updateTabList('profiles', list =>
                list.map(p => p.id === profile.id ? { ...p, role: newRole } : p)
            );
            showToast(`Updated ${profile.displayName} role to ${newRole}`);
        } catch (err) {
            showToast('Failed: ' + err.message, 'error');
        }
    };

    const handleModDecision = async (app, decision) => {
        try {
            await updateDoc(doc(db, 'community_mod_applications', app.id), {
                status: decision,
                reviewedByUid: auth.currentUser?.uid || 'admin',
                reviewedByName: auth.currentUser?.displayName || 'Admin',
                reviewedAt: serverTimestamp(),
            });
            if (decision === 'accepted' && app.applicantUid) {
                await updateDoc(doc(db, 'community_profiles', app.applicantUid), { role: 'moderator' }).catch(() => {});
                clearCache(TAB_CONFIG.profiles.cacheKey);
            }
            updateTabList('mod_apps', list =>
                list.map(a => a.id === app.id ? { ...a, status: decision } : a)
            );
            setCounts(prev => prev ? { ...prev, modPending: Math.max(0, prev.modPending - 1) } : prev);
            clearCache('comm_counts');
            showToast(`Application ${decision}`);
        } catch (err) {
            showToast('Failed: ' + err.message, 'error');
        }
    };

    const handleGenderDecision = async (req, decision) => {
        try {
            await updateDoc(doc(db, 'community_gender_requests', req.id), {
                status: decision,
                reviewedAt: serverTimestamp(),
            });
            if (decision === 'approved' && req.uid && req.requestedGender) {
                await updateDoc(doc(db, 'community_profiles', req.uid), { gender: req.requestedGender }).catch(() => {});
                clearCache(TAB_CONFIG.profiles.cacheKey);
            }
            updateTabList('gender_reqs', list =>
                list.map(r => r.id === req.id ? { ...r, status: decision } : r)
            );
            setCounts(prev => prev ? { ...prev, genderPending: Math.max(0, prev.genderPending - 1) } : prev);
            clearCache('comm_counts');
            showToast(`Gender request ${decision}`);
        } catch (err) {
            showToast('Failed: ' + err.message, 'error');
        }
    };

    const handleDeletePoolMsg = async (msgId) => {
        if (!window.confirm('Delete this community pool message permanently?')) return;
        try {
            await deleteDoc(doc(db, 'community_pool_messages', msgId));
            updateTabList('pool', list => list.filter(m => m.id !== msgId));
            setCounts(prev => prev ? { ...prev, pool: Math.max(0, prev.pool - 1) } : prev);
            showToast('Message deleted');
        } catch (err) {
            showToast('Failed: ' + err.message, 'error');
        }
    };

    const handleDeleteMarketItem = async (itemId) => {
        if (!window.confirm('Mark this marketplace listing as Deleted?')) return;
        try {
            await updateDoc(doc(db, 'community_market_items', itemId), { status: 'Deleted' });
            updateTabList('market', list =>
                list.map(i => i.id === itemId ? { ...i, status: 'Deleted' } : i)
            );
            showToast('Listing marked as Deleted');
        } catch (err) {
            showToast('Failed: ' + err.message, 'error');
        }
    };

    const currentList = useMemo(() => tabData[tab] || [], [tabData, tab]);
    const isCurrentLoading = Boolean(tabLoading[tab]) && tabData[tab] === null;

    const filteredList = useMemo(() => {
        const q = search.trim().toLowerCase();
        if (!q) return currentList;
        return currentList.filter(item => {
            if (tab === 'profiles') {
                return (
                    (item.displayName || '').toLowerCase().includes(q) ||
                    (item.city || '').toLowerCase().includes(q) ||
                    (item.role || '').toLowerCase().includes(q)
                );
            }
            if (tab === 'market') {
                return (
                    (item.title || '').toLowerCase().includes(q) ||
                    (item.sellerName || '').toLowerCase().includes(q) ||
                    (item.city || '').toLowerCase().includes(q)
                );
            }
            if (tab === 'pool') {
                return (
                    (item.senderName || '').toLowerCase().includes(q) ||
                    (item.text || item.message || '').toLowerCase().includes(q)
                );
            }
            return true;
        });
    }, [currentList, search, tab]);

    const totalPages = Math.max(1, Math.ceil(filteredList.length / pageSize));
    const safePage = Math.min(page, totalPages);
    const paginated = useMemo(() => {
        const start = (safePage - 1) * pageSize;
        return filteredList.slice(start, start + pageSize);
    }, [filteredList, safePage, pageSize]);

    const switchTab = (nextTab) => {
        setTab(nextTab);
        setSearch('');
        setPage(1);
    };

    const showSearch = tab === 'profiles' || tab === 'market' || tab === 'pool';

    return (
        <div className="community-page animate-fade-in">
            {toast && <div className={`rd-toast rd-toast-${toast.type}`}>{toast.msg}</div>}

            <div className="page-header ap-header-row">
                <div>
                    <h1 className="page-title">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>
                        Community &amp; Moderation
                    </h1>
                    <p className="page-subtitle">Tabs load on demand to keep API reads minimal</p>
                </div>

                <div className="ap-header-actions">
                    <button
                        type="button"
                        className={`ap-btn ap-btn-primary ${refreshing ? 'is-busy' : ''}`}
                        onClick={handleRefresh}
                        disabled={refreshing}
                    >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/></svg>
                        {refreshing ? 'Syncing…' : 'Refresh Tab'}
                    </button>
                </div>
            </div>

            {error && (
                <div className="ap-banner-error">
                    <span>{error}</span>
                    <button type="button" onClick={() => loadTab(tab, { force: true })}>Retry</button>
                </div>
            )}

            <div className="logs-toolbar">
                <div className="filter-tabs">
                    <button type="button" className={`filter-tab ${tab === 'profiles' ? 'filter-active' : ''}`} onClick={() => switchTab('profiles')}>
                        Profiles ({tabData.profiles?.length ?? counts?.profiles ?? '…'})
                    </button>
                    <button type="button" className={`filter-tab ${tab === 'mod_apps' ? 'filter-active' : ''}`} onClick={() => switchTab('mod_apps')}>
                        Mod Apps ({counts?.modPending ?? 0} pending)
                    </button>
                    <button type="button" className={`filter-tab ${tab === 'gender_reqs' ? 'filter-active' : ''}`} onClick={() => switchTab('gender_reqs')}>
                        Gender Reqs ({counts?.genderPending ?? 0} pending)
                    </button>
                    <button type="button" className={`filter-tab ${tab === 'market' ? 'filter-active' : ''}`} onClick={() => switchTab('market')}>
                        Marketplace ({tabData.market?.length ?? counts?.market ?? '…'})
                    </button>
                    <button type="button" className={`filter-tab ${tab === 'pool' ? 'filter-active' : ''}`} onClick={() => switchTab('pool')}>
                        Pool Chat ({tabData.pool?.length ?? counts?.pool ?? '…'})
                    </button>
                    <button type="button" className={`filter-tab ${tab === 'blocks' ? 'filter-active' : ''}`} onClick={() => switchTab('blocks')}>
                        Blocks ({tabData.blocks?.length ?? counts?.blocks ?? '…'})
                    </button>
                </div>

                {showSearch && (
                    <div className="search-wrap">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                        <input
                            type="text"
                            placeholder={tab === 'profiles' ? 'Search name, city, role...' : tab === 'market' ? 'Search title, seller, city...' : 'Search sender or message...'}
                            value={search}
                            onChange={e => { setSearch(e.target.value); setPage(1); }}
                        />
                        {search && <button type="button" className="search-clear" onClick={() => { setSearch(''); setPage(1); }}>✕</button>}
                    </div>
                )}
            </div>

            {isCurrentLoading ? (
                <div className="ap-skeleton-table">
                    {[1, 2, 3, 4, 5, 6].map(i => <div key={i} className="ap-skeleton-row" />)}
                </div>
            ) : (
                <>
                    {tab === 'profiles' && (
                        <>
                            <div className="logs-table-wrap">
                                <table className="logs-table">
                                    <thead>
                                        <tr>
                                            <th>User</th>
                                            <th>Gender</th>
                                            <th>City</th>
                                            <th>Role</th>
                                            <th>Status</th>
                                            <th>Last Active</th>
                                            <th>Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {paginated.length === 0 ? (
                                            <tr><td colSpan="7" style={{ textAlign: 'center', padding: 24 }}>No profiles found</td></tr>
                                        ) : paginated.map(p => (
                                            <tr key={p.id}>
                                                <td className="clickable-row" onClick={() => navigate(`/users/${p.id}`)}>
                                                    <strong>{p.displayName || 'Roomie'}</strong>
                                                </td>
                                                <td>{p.gender || 'unspecified'}</td>
                                                <td>{p.city || '—'}</td>
                                                <td>
                                                    <select
                                                        className="comm-role-select"
                                                        value={p.role || 'user'}
                                                        onChange={e => handleRoleChange(p, e.target.value)}
                                                    >
                                                        <option value="user">user</option>
                                                        <option value="moderator">moderator</option>
                                                        <option value="admin">admin</option>
                                                        <option value="creator">creator</option>
                                                    </select>
                                                </td>
                                                <td>
                                                    {p.moderationSuspended ? (
                                                        <span className="comm-badge comm-badge-red">Suspended</span>
                                                    ) : (
                                                        <span className="comm-badge comm-badge-green">Active</span>
                                                    )}
                                                </td>
                                                <td>{p.lastActive ? formatDistanceToNow(p.lastActive, { addSuffix: true }) : '—'}</td>
                                                <td>
                                                    <button type="button" className="comm-action-btn" onClick={() => handleToggleSuspend(p)}>
                                                        {p.moderationSuspended ? 'Unsuspend' : 'Suspend'}
                                                    </button>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            <Pagination
                                totalItems={filteredList.length}
                                currentPage={safePage}
                                pageSize={pageSize}
                                onPageChange={setPage}
                                onPageSizeChange={n => { setPageSize(n); setPage(1); }}
                                pageSizeOptions={[20, 50, 100]}
                                itemLabel="profiles"
                            />
                        </>
                    )}

                    {tab === 'mod_apps' && (
                        <>
                            <div className="comm-cards">
                                {paginated.length === 0 ? <div className="empty-state"><h3>No moderator applications</h3></div> : paginated.map(app => (
                                    <div key={app.id} className="comm-card">
                                        <div className="comm-card-head">
                                            <div>
                                                <h4>{app.applicantName || 'Unknown'}</h4>
                                                <span className="comm-meta">{app.applicantEmail || app.applicantUid} · {app.applicantGender}</span>
                                            </div>
                                            <span className={`comm-badge ${app.status === 'accepted' ? 'comm-badge-green' : app.status === 'rejected' ? 'comm-badge-red' : 'comm-badge-amber'}`}>
                                                {app.status || 'pending'}
                                            </span>
                                        </div>
                                        <p className="comm-text"><strong>Reason:</strong> {app.reason}</p>
                                        <p className="comm-text"><strong>Experience:</strong> {app.experience}</p>
                                        {(app.status || 'pending') === 'pending' && (
                                            <div className="comm-actions">
                                                <button type="button" className="comm-btn-approve" onClick={() => handleModDecision(app, 'accepted')}>Approve &amp; Make Mod</button>
                                                <button type="button" className="comm-btn-reject" onClick={() => handleModDecision(app, 'rejected')}>Reject</button>
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                            <Pagination
                                totalItems={filteredList.length}
                                currentPage={safePage}
                                pageSize={pageSize}
                                onPageChange={setPage}
                                pageSizeOptions={[10, 20, 50]}
                                itemLabel="applications"
                            />
                        </>
                    )}

                    {tab === 'gender_reqs' && (
                        <>
                            <div className="comm-cards">
                                {paginated.length === 0 ? <div className="empty-state"><h3>No gender requests</h3></div> : paginated.map(req => (
                                    <div key={req.id} className="comm-card">
                                        <div className="comm-card-head">
                                            <div>
                                                <h4>{req.displayName || req.uid}</h4>
                                                <span className="comm-meta">Requested: <strong>{req.requestedGender || '—'}</strong> (was {req.currentGender || '—'})</span>
                                            </div>
                                            <span className={`comm-badge ${req.status === 'approved' ? 'comm-badge-green' : req.status === 'rejected' ? 'comm-badge-red' : 'comm-badge-amber'}`}>
                                                {req.status || 'pending'}
                                            </span>
                                        </div>
                                        {req.reason && <p className="comm-text">{req.reason}</p>}
                                        {(req.status || 'pending') === 'pending' && (
                                            <div className="comm-actions">
                                                <button type="button" className="comm-btn-approve" onClick={() => handleGenderDecision(req, 'approved')}>Approve</button>
                                                <button type="button" className="comm-btn-reject" onClick={() => handleGenderDecision(req, 'rejected')}>Reject</button>
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                            <Pagination
                                totalItems={filteredList.length}
                                currentPage={safePage}
                                pageSize={pageSize}
                                onPageChange={setPage}
                                pageSizeOptions={[10, 20, 50]}
                                itemLabel="requests"
                            />
                        </>
                    )}

                    {tab === 'market' && (
                        <>
                            <div className="logs-table-wrap">
                                <table className="logs-table">
                                    <thead>
                                        <tr>
                                            <th>Item</th>
                                            <th>Seller</th>
                                            <th>Price</th>
                                            <th>City</th>
                                            <th>Status</th>
                                            <th>Action</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {paginated.length === 0 ? (
                                            <tr><td colSpan="6" style={{ textAlign: 'center', padding: 24 }}>No marketplace listings found</td></tr>
                                        ) : paginated.map(item => (
                                            <tr key={item.id}>
                                                <td><strong>{item.title}</strong><div className="comm-meta">{item.category} · {item.condition}</div></td>
                                                <td>{item.sellerName || item.sellerUid}</td>
                                                <td>₹{Number(item.price || 0).toLocaleString('en-IN')}</td>
                                                <td>{item.city || '—'}</td>
                                                <td><span className="log-action-badge">{item.status || (item.isSold ? 'Sold Out' : 'Available')}</span></td>
                                                <td>
                                                    {item.status !== 'Deleted' && (
                                                        <button type="button" className="comm-btn-reject" onClick={() => handleDeleteMarketItem(item.id)}>Remove</button>
                                                    )}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            <Pagination
                                totalItems={filteredList.length}
                                currentPage={safePage}
                                pageSize={pageSize}
                                onPageChange={setPage}
                                onPageSizeChange={n => { setPageSize(n); setPage(1); }}
                                pageSizeOptions={[20, 50, 100]}
                                itemLabel="listings"
                            />
                        </>
                    )}

                    {tab === 'pool' && (
                        <>
                            <div className="logs-table-wrap">
                                <table className="logs-table">
                                    <thead>
                                        <tr>
                                            <th>Sender</th>
                                            <th>Message</th>
                                            <th>Time</th>
                                            <th>Action</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {paginated.length === 0 ? (
                                            <tr><td colSpan="4" style={{ textAlign: 'center', padding: 24 }}>No pool messages found</td></tr>
                                        ) : paginated.map(m => (
                                            <tr key={m.id}>
                                                <td>{m.senderName || m.senderUid || 'Member'}</td>
                                                <td className="log-details-cell">{m.text || m.message || '—'}</td>
                                                <td>{m.createdAt ? formatDistanceToNow(m.createdAt, { addSuffix: true }) : '—'}</td>
                                                <td>
                                                    <button type="button" className="comm-btn-reject" onClick={() => handleDeletePoolMsg(m.id)}>Delete</button>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            <Pagination
                                totalItems={filteredList.length}
                                currentPage={safePage}
                                pageSize={pageSize}
                                onPageChange={setPage}
                                onPageSizeChange={n => { setPageSize(n); setPage(1); }}
                                pageSizeOptions={[20, 50, 100]}
                                itemLabel="messages (latest 100)"
                            />
                        </>
                    )}

                    {tab === 'blocks' && (
                        <>
                            <div className="logs-table-wrap">
                                <table className="logs-table">
                                    <thead>
                                        <tr>
                                            <th>Block ID</th>
                                            <th>Blocker</th>
                                            <th>Blocked User</th>
                                            <th>Time</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {paginated.length === 0 ? (
                                            <tr><td colSpan="4" style={{ textAlign: 'center', padding: 24 }}>No active chat blocks</td></tr>
                                        ) : paginated.map(b => (
                                            <tr key={b.id}>
                                                <td>{b.id}</td>
                                                <td>{b.blockerUid || '—'}</td>
                                                <td>{b.blockedUid || '—'}</td>
                                                <td>{b.createdAt ? formatDistanceToNow(b.createdAt, { addSuffix: true }) : '—'}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            <Pagination
                                totalItems={filteredList.length}
                                currentPage={safePage}
                                pageSize={pageSize}
                                onPageChange={setPage}
                                pageSizeOptions={[20, 50, 100]}
                                itemLabel="blocks"
                            />
                        </>
                    )}
                </>
            )}
        </div>
    );
}
