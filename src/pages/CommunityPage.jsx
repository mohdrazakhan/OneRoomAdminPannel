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
import { format } from 'date-fns';
import { getCache, setCache, clearCache } from '../utils/adminCache';
import Pagination from '../components/Pagination';
import './CommunityPage.css';

const TAB_CONFIG = {
    profiles: { collection: 'community_profiles', cacheKey: 'comm_profiles', label: 'Profiles' },
    mod_apps: { collection: 'community_mod_applications', cacheKey: 'comm_mod_apps', label: 'Mod Apps' },
    gender_reqs: { collection: 'community_gender_requests', cacheKey: 'comm_gender_reqs', label: 'Gender Reqs' },
    market: { collection: 'community_market_items', cacheKey: 'comm_market', label: 'Marketplace' },
    pool: { collection: 'community_pool_messages', cacheKey: 'comm_pool', label: 'Pool Chat' },
    blocks: { collection: 'community_chat_blocks', cacheKey: 'comm_blocks', label: 'Blocks' },
};

function toDate(ts) {
    if (!ts) return null;
    if (typeof ts?.toDate === 'function') return ts.toDate();
    return null;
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

function formatGender(raw) {
    const g = String(raw || '').toLowerCase().trim();
    if (!g || g === 'unspecified') return 'Not set';
    return g.charAt(0).toUpperCase() + g.slice(1);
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
    const [roleFilter, setRoleFilter] = useState('all');
    const [statusFilter, setStatusFilter] = useState('all');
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
        const next = !profile.moderationSuspended;
        const name = profile.displayName || 'this user';
        if (next && !window.confirm(`Suspend ${name} from the community?`)) return;
        try {
            await updateDoc(doc(db, 'community_profiles', profile.id), { moderationSuspended: next });
            updateTabList('profiles', list =>
                list.map(p => p.id === profile.id ? { ...p, moderationSuspended: next } : p)
            );
            showToast(next ? `Suspended ${name}` : `Unsuspended ${name}`);
        } catch (err) {
            showToast('Failed: ' + err.message, 'error');
        }
    };

    const handleRoleChange = async (profile, newRole) => {
        const prevRole = profile.role || 'user';
        if (newRole === prevRole) return;
        if ((newRole === 'admin' || newRole === 'creator') &&
            !window.confirm(`Change ${profile.displayName || 'this user'}'s role to "${newRole}"?`)) {
            return;
        }
        try {
            await updateDoc(doc(db, 'community_profiles', profile.id), { role: newRole });
            updateTabList('profiles', list =>
                list.map(p => p.id === profile.id ? { ...p, role: newRole } : p)
            );
            showToast(`Updated ${profile.displayName || 'user'} to ${newRole}`);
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
        return currentList.filter(item => {
            if (tab === 'profiles') {
                const role = (item.role || 'user').toLowerCase();
                if (roleFilter !== 'all' && role !== roleFilter) return false;
                if (statusFilter === 'active' && item.moderationSuspended) return false;
                if (statusFilter === 'suspended' && !item.moderationSuspended) return false;
                if (!q) return true;
                return (
                    (item.displayName || '').toLowerCase().includes(q) ||
                    (item.city || '').toLowerCase().includes(q) ||
                    role.includes(q)
                );
            }
            if (tab === 'market') {
                if (!q) return true;
                return (
                    (item.title || '').toLowerCase().includes(q) ||
                    (item.sellerName || '').toLowerCase().includes(q) ||
                    (item.city || '').toLowerCase().includes(q)
                );
            }
            if (tab === 'pool') {
                if (!q) return true;
                return (
                    (item.senderName || '').toLowerCase().includes(q) ||
                    (item.text || item.message || '').toLowerCase().includes(q)
                );
            }
            return true;
        });
    }, [currentList, search, tab, roleFilter, statusFilter]);

    const totalPages = Math.max(1, Math.ceil(filteredList.length / pageSize));
    const safePage = Math.min(page, totalPages);
    const paginated = useMemo(() => {
        const start = (safePage - 1) * pageSize;
        return filteredList.slice(start, start + pageSize);
    }, [filteredList, safePage, pageSize]);

    const switchTab = (nextTab) => {
        setTab(nextTab);
        setSearch('');
        setRoleFilter('all');
        setStatusFilter('all');
        setPage(1);
    };

    const showSearch = tab === 'profiles' || tab === 'market' || tab === 'pool';
    const pendingTotal = (counts?.modPending || 0) + (counts?.genderPending || 0);

    return (
        <div className="community-page animate-fade-in">
            {toast && (
                <div className={`comm-toast comm-toast-${toast.type}`} role="status">
                    {toast.msg}
                </div>
            )}

            {/* Header */}
            <div className="comm-header">
                <div>
                    <h1 className="page-title">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>
                        Community &amp; Moderation
                    </h1>
                    <p className="page-subtitle">Manage members, moderators, marketplace listings, pool chat, and blocks</p>
                </div>

                <button
                    type="button"
                    className={`ap-btn ap-btn-primary ${refreshing ? 'is-busy' : ''}`}
                    onClick={handleRefresh}
                    disabled={refreshing}
                >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/></svg>
                    {refreshing ? 'Syncing…' : 'Refresh'}
                </button>
            </div>

            {error && (
                <div className="ap-banner-error">
                    <span>{error}</span>
                    <button type="button" onClick={() => loadTab(tab, { force: true })}>Retry</button>
                </div>
            )}

            {/* Quick Summary Cards (click to jump straight to that tab) */}
            <div className="comm-summary-grid">
                <button type="button" className={`comm-stat-card ${tab === 'profiles' ? 'is-active' : ''}`} onClick={() => switchTab('profiles')}>
                    <span className="comm-stat-label">Members</span>
                    <span className="comm-stat-value">{tabData.profiles?.length ?? counts?.profiles ?? '—'}</span>
                </button>
                <button type="button" className={`comm-stat-card ${tab === 'mod_apps' || tab === 'gender_reqs' ? 'is-active' : ''} ${pendingTotal > 0 ? 'has-alert' : ''}`} onClick={() => switchTab((counts?.modPending || 0) >= (counts?.genderPending || 0) ? 'mod_apps' : 'gender_reqs')}>
                    <span className="comm-stat-label">Pending Reviews</span>
                    <span className="comm-stat-value">{pendingTotal}</span>
                </button>
                <button type="button" className={`comm-stat-card ${tab === 'market' ? 'is-active' : ''}`} onClick={() => switchTab('market')}>
                    <span className="comm-stat-label">Marketplace</span>
                    <span className="comm-stat-value">{tabData.market?.length ?? counts?.market ?? '—'}</span>
                </button>
                <button type="button" className={`comm-stat-card ${tab === 'blocks' ? 'is-active' : ''}`} onClick={() => switchTab('blocks')}>
                    <span className="comm-stat-label">Chat Blocks</span>
                    <span className="comm-stat-value">{tabData.blocks?.length ?? counts?.blocks ?? '—'}</span>
                </button>
            </div>

            {/* Section Tabs */}
            <div className="comm-tabs-bar" role="tablist">
                <button type="button" role="tab" aria-selected={tab === 'profiles'} className={`filter-tab ${tab === 'profiles' ? 'filter-active' : ''}`} onClick={() => switchTab('profiles')}>
                    Profiles <span className="comm-tab-count">{tabData.profiles?.length ?? counts?.profiles ?? '…'}</span>
                </button>
                <button type="button" role="tab" aria-selected={tab === 'mod_apps'} className={`filter-tab ${tab === 'mod_apps' ? 'filter-active' : ''}`} onClick={() => switchTab('mod_apps')}>
                    Mod Apps <span className={`comm-tab-count ${(counts?.modPending || 0) > 0 ? 'is-amber' : ''}`}>{counts?.modPending ?? 0}</span>
                </button>
                <button type="button" role="tab" aria-selected={tab === 'gender_reqs'} className={`filter-tab ${tab === 'gender_reqs' ? 'filter-active' : ''}`} onClick={() => switchTab('gender_reqs')}>
                    Gender Reqs <span className={`comm-tab-count ${(counts?.genderPending || 0) > 0 ? 'is-amber' : ''}`}>{counts?.genderPending ?? 0}</span>
                </button>
                <button type="button" role="tab" aria-selected={tab === 'market'} className={`filter-tab ${tab === 'market' ? 'filter-active' : ''}`} onClick={() => switchTab('market')}>
                    Marketplace <span className="comm-tab-count">{tabData.market?.length ?? counts?.market ?? '…'}</span>
                </button>
                <button type="button" role="tab" aria-selected={tab === 'pool'} className={`filter-tab ${tab === 'pool' ? 'filter-active' : ''}`} onClick={() => switchTab('pool')}>
                    Pool Chat <span className="comm-tab-count">{tabData.pool?.length ?? counts?.pool ?? '…'}</span>
                </button>
                <button type="button" role="tab" aria-selected={tab === 'blocks'} className={`filter-tab ${tab === 'blocks' ? 'filter-active' : ''}`} onClick={() => switchTab('blocks')}>
                    Blocks <span className="comm-tab-count">{tabData.blocks?.length ?? counts?.blocks ?? '…'}</span>
                </button>
            </div>

            {/* Search & Quick Filters */}
            {showSearch && (
                <div className="comm-toolbar">
                    <div className="search-wrap comm-search">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                        <input
                            type="text"
                            placeholder={tab === 'profiles' ? 'Search by name, city, or role...' : tab === 'market' ? 'Search listing, seller, or city...' : 'Search sender or message...'}
                            value={search}
                            onChange={e => { setSearch(e.target.value); setPage(1); }}
                        />
                        {search && <button type="button" className="search-clear" onClick={() => { setSearch(''); setPage(1); }}>✕</button>}
                    </div>

                    {tab === 'profiles' && (
                        <div className="comm-filter-group">
                            <select
                                className="comm-filter-select"
                                value={roleFilter}
                                aria-label="Filter by role"
                                onChange={e => { setRoleFilter(e.target.value); setPage(1); }}
                            >
                                <option value="all">All roles</option>
                                <option value="user">Member</option>
                                <option value="moderator">Moderator</option>
                                <option value="admin">Admin</option>
                                <option value="creator">Creator</option>
                            </select>

                            <select
                                className="comm-filter-select"
                                value={statusFilter}
                                aria-label="Filter by status"
                                onChange={e => { setStatusFilter(e.target.value); setPage(1); }}
                            >
                                <option value="all">All statuses</option>
                                <option value="active">Active</option>
                                <option value="suspended">Suspended</option>
                            </select>
                        </div>
                    )}
                </div>
            )}

            {/* Content */}
            {isCurrentLoading ? (
                <div className="ap-skeleton-table">
                    {[1, 2, 3, 4, 5, 6].map(i => <div key={i} className="ap-skeleton-row" />)}
                </div>
            ) : (
                <>
                    {tab === 'profiles' && (
                        <>
                            <div className="comm-table-card">
                                <div className="comm-table-scroll">
                                    <table className="comm-table">
                                        <thead>
                                            <tr>
                                                <th>Member</th>
                                                <th>Gender</th>
                                                <th>Role</th>
                                                <th>Status</th>
                                                <th>Last Active</th>
                                                <th className="th-right">Action</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {paginated.length === 0 ? (
                                                <tr><td colSpan="6" className="comm-empty-cell">No matching members found.</td></tr>
                                            ) : paginated.map(p => {
                                                const display = p.displayName || 'Roomie';
                                                const role = (p.role || 'user').toLowerCase();
                                                const hue = (display.charCodeAt(0) || 0) * 7;
                                                return (
                                                    <tr key={p.id}>
                                                        <td>
                                                            <button
                                                                type="button"
                                                                className="comm-user-cell"
                                                                onClick={() => navigate(`/users/${p.id}`)}
                                                            >
                                                                <span className="comm-avatar" style={{ background: `hsl(${hue}, 52%, 44%)` }}>
                                                                    {display[0]?.toUpperCase() || '?'}
                                                                </span>
                                                                <span className="comm-user-meta">
                                                                    <span className="comm-user-name">{display}</span>
                                                                    {p.city && <span className="comm-user-sub">{p.city}</span>}
                                                                </span>
                                                            </button>
                                                        </td>
                                                        <td>
                                                            <span className={`comm-muted-text ${!p.gender || p.gender === 'unspecified' ? 'is-dim' : ''}`}>
                                                                {formatGender(p.gender)}
                                                            </span>
                                                        </td>
                                                        <td>
                                                            <select
                                                                className={`comm-role-select role-${role}`}
                                                                value={role}
                                                                aria-label={`Role for ${display}`}
                                                                onChange={e => handleRoleChange(p, e.target.value)}
                                                            >
                                                                <option value="user">Member</option>
                                                                <option value="moderator">Moderator</option>
                                                                <option value="admin">Admin</option>
                                                                <option value="creator">Creator</option>
                                                            </select>
                                                        </td>
                                                        <td>
                                                            <span className={`comm-badge ${p.moderationSuspended ? 'comm-badge-red' : 'comm-badge-green'}`}>
                                                                <span className="comm-badge-dot" />
                                                                {p.moderationSuspended ? 'Suspended' : 'Active'}
                                                            </span>
                                                        </td>
                                                        <td>
                                                            <span className="comm-time" title={formatFullTime(p.lastActive)}>
                                                                {compactTime(p.lastActive)}
                                                            </span>
                                                        </td>
                                                        <td className="td-right">
                                                            <button
                                                                type="button"
                                                                className={`comm-action-btn ${p.moderationSuspended ? 'is-restore' : 'is-warn'}`}
                                                                onClick={() => handleToggleSuspend(p)}
                                                            >
                                                                {p.moderationSuspended ? 'Restore' : 'Suspend'}
                                                            </button>
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                            <Pagination
                                totalItems={filteredList.length}
                                currentPage={safePage}
                                pageSize={pageSize}
                                onPageChange={setPage}
                                onPageSizeChange={n => { setPageSize(n); setPage(1); }}
                                pageSizeOptions={[20, 50, 100]}
                                itemLabel="members"
                            />
                        </>
                    )}

                    {tab === 'mod_apps' && (
                        <>
                            <div className="comm-cards">
                                {paginated.length === 0 ? (
                                    <div className="empty-state">
                                        <h3>No moderator applications</h3>
                                        <p>New requests will show up here for review.</p>
                                    </div>
                                ) : paginated.map(app => (
                                    <div key={app.id} className="comm-card">
                                        <div className="comm-card-head">
                                            <div>
                                                <h4>{app.applicantName || 'Unknown'}</h4>
                                                <span className="comm-meta">{app.applicantEmail || app.applicantUid} · {formatGender(app.applicantGender)}</span>
                                            </div>
                                            <span className={`comm-badge ${app.status === 'accepted' ? 'comm-badge-green' : app.status === 'rejected' ? 'comm-badge-red' : 'comm-badge-amber'}`}>
                                                {app.status || 'pending'}
                                            </span>
                                        </div>
                                        <p className="comm-text"><strong>Reason:</strong> {app.reason || '—'}</p>
                                        <p className="comm-text"><strong>Experience:</strong> {app.experience || '—'}</p>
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
                                {paginated.length === 0 ? (
                                    <div className="empty-state">
                                        <h3>No gender change requests</h3>
                                        <p>All clear — no pending requests to review.</p>
                                    </div>
                                ) : paginated.map(req => (
                                    <div key={req.id} className="comm-card">
                                        <div className="comm-card-head">
                                            <div>
                                                <h4>{req.displayName || req.uid}</h4>
                                                <span className="comm-meta">
                                                    Requested: <strong>{formatGender(req.requestedGender)}</strong> (was {formatGender(req.currentGender)})
                                                </span>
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
                            <div className="comm-table-card">
                                <div className="comm-table-scroll">
                                    <table className="comm-table">
                                        <thead>
                                            <tr>
                                                <th>Item</th>
                                                <th>Seller</th>
                                                <th>Price</th>
                                                <th>City</th>
                                                <th>Status</th>
                                                <th className="th-right">Action</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {paginated.length === 0 ? (
                                                <tr><td colSpan="6" className="comm-empty-cell">No marketplace listings found.</td></tr>
                                            ) : paginated.map(item => (
                                                <tr key={item.id}>
                                                    <td>
                                                        <div className="comm-user-meta">
                                                            <span className="comm-user-name">{item.title || 'Untitled item'}</span>
                                                            <span className="comm-user-sub">{[item.category, item.condition].filter(Boolean).join(' · ') || '—'}</span>
                                                        </div>
                                                    </td>
                                                    <td><span className="comm-muted-text">{item.sellerName || item.sellerUid || '—'}</span></td>
                                                    <td><strong className="comm-price">₹{Number(item.price || 0).toLocaleString('en-IN')}</strong></td>
                                                    <td><span className="comm-muted-text">{item.city || '—'}</span></td>
                                                    <td>
                                                        <span className={`comm-badge ${item.status === 'Deleted' ? 'comm-badge-red' : item.isSold || item.status === 'Sold Out' ? 'comm-badge-amber' : 'comm-badge-green'}`}>
                                                            {item.status || (item.isSold ? 'Sold Out' : 'Available')}
                                                        </span>
                                                    </td>
                                                    <td className="td-right">
                                                        {item.status !== 'Deleted' && (
                                                            <button type="button" className="comm-btn-reject comm-btn-sm" onClick={() => handleDeleteMarketItem(item.id)}>
                                                                Remove
                                                            </button>
                                                        )}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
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
                            <div className="comm-table-card">
                                <div className="comm-table-scroll">
                                    <table className="comm-table">
                                        <thead>
                                            <tr>
                                                <th>Sender</th>
                                                <th>Message</th>
                                                <th>Time</th>
                                                <th className="th-right">Action</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {paginated.length === 0 ? (
                                                <tr><td colSpan="4" className="comm-empty-cell">No pool chat messages found.</td></tr>
                                            ) : paginated.map(m => (
                                                <tr key={m.id}>
                                                    <td><span className="comm-user-name">{m.senderName || m.senderUid || 'Member'}</span></td>
                                                    <td className="comm-msg-cell">{m.text || m.message || '—'}</td>
                                                    <td><span className="comm-time" title={formatFullTime(m.createdAt)}>{compactTime(m.createdAt)}</span></td>
                                                    <td className="td-right">
                                                        <button type="button" className="comm-btn-reject comm-btn-sm" onClick={() => handleDeletePoolMsg(m.id)}>
                                                            Delete
                                                        </button>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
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
                            <div className="comm-table-card">
                                <div className="comm-table-scroll">
                                    <table className="comm-table">
                                        <thead>
                                            <tr>
                                                <th>Blocker</th>
                                                <th>Blocked User</th>
                                                <th>Reason</th>
                                                <th>Status</th>
                                                <th>Time</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {paginated.length === 0 ? (
                                                <tr><td colSpan="5" className="comm-empty-cell">No active chat blocks right now.</td></tr>
                                            ) : paginated.map(b => (
                                                <tr key={b.id}>
                                                    <td><code className="comm-code">{b.blockedByUid || b.blockerUid || '—'}</code></td>
                                                    <td><code className="comm-code">{b.blockedUid || '—'}</code></td>
                                                    <td><span className="comm-muted-text">{b.reason || '—'}</span></td>
                                                    <td><span className="comm-badge comm-badge-amber">{b.status || 'active'}</span></td>
                                                    <td><span className="comm-time" title={formatFullTime(b.createdAt)}>{compactTime(b.createdAt)}</span></td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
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
