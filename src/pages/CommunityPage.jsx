import { useState, useEffect, useMemo, useCallback } from 'react';
import { collection, getDocs, doc, updateDoc, deleteDoc, serverTimestamp } from 'firebase/firestore';
import { db, auth } from '../config/firebase';
import { useNavigate } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import './CommunityPage.css';

export default function CommunityPage() {
    const navigate = useNavigate();
    const [tab, setTab] = useState('profiles');
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState('');
    const [toast, setToast] = useState(null);

    const [profiles, setProfiles] = useState([]);
    const [modApps, setModApps] = useState([]);
    const [genderReqs, setGenderReqs] = useState([]);
    const [marketItems, setMarketItems] = useState([]);
    const [poolMessages, setPoolMessages] = useState([]);
    const [blocks, setBlocks] = useState([]);

    const showToast = useCallback((msg, type = 'success') => {
        setToast({ msg, type });
        setTimeout(() => setToast(null), 3000);
    }, []);

    useEffect(() => {
        let active = true;
        const load = async () => {
            try {
                const [pSnap, mSnap, gSnap, mkSnap, plSnap, bSnap] = await Promise.all([
                    getDocs(collection(db, 'community_profiles')).catch(() => ({ docs: [] })),
                    getDocs(collection(db, 'community_mod_applications')).catch(() => ({ docs: [] })),
                    getDocs(collection(db, 'community_gender_requests')).catch(() => ({ docs: [] })),
                    getDocs(collection(db, 'community_market_items')).catch(() => ({ docs: [] })),
                    getDocs(collection(db, 'community_pool_messages')).catch(() => ({ docs: [] })),
                    getDocs(collection(db, 'community_chat_blocks')).catch(() => ({ docs: [] })),
                ]);
                if (!active) return;

                const pList = pSnap.docs.map(d => ({
                    id: d.id,
                    ...d.data(),
                    lastActive: d.data().lastActive?.toDate?.() || null,
                }));
                pList.sort((a, b) => (b.lastActive?.getTime?.() || 0) - (a.lastActive?.getTime?.() || 0));
                setProfiles(pList);

                const mList = mSnap.docs.map(d => ({
                    id: d.id,
                    ...d.data(),
                    submittedAt: d.data().submittedAt?.toDate?.() || null,
                }));
                mList.sort((a, b) => (b.submittedAt?.getTime?.() || 0) - (a.submittedAt?.getTime?.() || 0));
                setModApps(mList);

                const gList = gSnap.docs.map(d => ({
                    id: d.id,
                    ...d.data(),
                    createdAt: d.data().createdAt?.toDate?.() || d.data().submittedAt?.toDate?.() || null,
                }));
                gList.sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0));
                setGenderReqs(gList);

                const mkList = mkSnap.docs.map(d => ({
                    id: d.id,
                    ...d.data(),
                    createdAt: d.data().createdAt?.toDate?.() || null,
                }));
                mkList.sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0));
                setMarketItems(mkList);

                const plList = plSnap.docs.map(d => ({
                    id: d.id,
                    ...d.data(),
                    createdAt: d.data().createdAt?.toDate?.() || null,
                }));
                plList.sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0));
                setPoolMessages(plList.slice(0, 150));

                setBlocks(bSnap.docs.map(d => ({
                    id: d.id,
                    ...d.data(),
                    createdAt: d.data().createdAt?.toDate?.() || null,
                })));
            } catch (err) {
                console.error('Failed to fetch community data:', err);
            } finally {
                if (active) setLoading(false);
            }
        };
        load();
        return () => { active = false; };
    }, []);

    const handleToggleSuspend = async (profile) => {
        try {
            const next = !profile.moderationSuspended;
            await updateDoc(doc(db, 'community_profiles', profile.id), { moderationSuspended: next });
            setProfiles(prev => prev.map(p => p.id === profile.id ? { ...p, moderationSuspended: next } : p));
            showToast(next ? `Suspended ${profile.displayName}` : `Unsuspended ${profile.displayName}`);
        } catch (err) {
            showToast('Failed: ' + err.message, 'error');
        }
    };

    const handleRoleChange = async (profile, newRole) => {
        try {
            await updateDoc(doc(db, 'community_profiles', profile.id), { role: newRole });
            setProfiles(prev => prev.map(p => p.id === profile.id ? { ...p, role: newRole } : p));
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
            }
            setModApps(prev => prev.map(a => a.id === app.id ? { ...a, status: decision } : a));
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
            }
            setGenderReqs(prev => prev.map(r => r.id === req.id ? { ...r, status: decision } : r));
            showToast(`Gender request ${decision}`);
        } catch (err) {
            showToast('Failed: ' + err.message, 'error');
        }
    };

    const handleDeletePoolMsg = async (msgId) => {
        try {
            await deleteDoc(doc(db, 'community_pool_messages', msgId));
            setPoolMessages(prev => prev.filter(m => m.id !== msgId));
            showToast('Message deleted');
        } catch (err) {
            showToast('Failed: ' + err.message, 'error');
        }
    };

    const handleDeleteMarketItem = async (itemId) => {
        try {
            await updateDoc(doc(db, 'community_market_items', itemId), { status: 'Deleted' });
            setMarketItems(prev => prev.map(i => i.id === itemId ? { ...i, status: 'Deleted' } : i));
            showToast('Listing marked as Deleted');
        } catch (err) {
            showToast('Failed: ' + err.message, 'error');
        }
    };

    const filteredProfiles = useMemo(() => {
        if (!search.trim()) return profiles;
        const q = search.toLowerCase();
        return profiles.filter(p =>
            (p.displayName || '').toLowerCase().includes(q) ||
            (p.city || '').toLowerCase().includes(q) ||
            (p.role || '').toLowerCase().includes(q)
        );
    }, [profiles, search]);

    const pendingModCount = modApps.filter(a => (a.status || 'pending') === 'pending').length;
    const pendingGenderCount = genderReqs.filter(r => (r.status || 'pending') === 'pending').length;

    if (loading) {
        return <div className="dashboard-loading"><div className="loader-ring" /><p>Loading community data...</p></div>;
    }

    return (
        <div className="community-page animate-fade-in">
            {toast && <div className={`rd-toast rd-toast-${toast.type}`}>{toast.msg}</div>}

            <div className="page-header">
                <h1 className="page-title">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>
                    Community & Moderation
                </h1>
                <p className="page-subtitle">Manage community profiles, moderator applications, gender requests, pool chat, and marketplace</p>
            </div>

            <div className="logs-toolbar">
                <div className="filter-tabs">
                    <button className={`filter-tab ${tab === 'profiles' ? 'filter-active' : ''}`} onClick={() => setTab('profiles')}>
                        Profiles ({profiles.length})
                    </button>
                    <button className={`filter-tab ${tab === 'mod_apps' ? 'filter-active' : ''}`} onClick={() => setTab('mod_apps')}>
                        Mod Apps ({pendingModCount} pending)
                    </button>
                    <button className={`filter-tab ${tab === 'gender_reqs' ? 'filter-active' : ''}`} onClick={() => setTab('gender_reqs')}>
                        Gender Reqs ({pendingGenderCount} pending)
                    </button>
                    <button className={`filter-tab ${tab === 'market' ? 'filter-active' : ''}`} onClick={() => setTab('market')}>
                        Marketplace ({marketItems.length})
                    </button>
                    <button className={`filter-tab ${tab === 'pool' ? 'filter-active' : ''}`} onClick={() => setTab('pool')}>
                        Pool Chat ({poolMessages.length})
                    </button>
                    <button className={`filter-tab ${tab === 'blocks' ? 'filter-active' : ''}`} onClick={() => setTab('blocks')}>
                        Blocks ({blocks.length})
                    </button>
                </div>

                {tab === 'profiles' && (
                    <div className="search-wrap">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                        <input type="text" placeholder="Search name, city, role..." value={search} onChange={e => setSearch(e.target.value)} />
                    </div>
                )}
            </div>

            {tab === 'profiles' && (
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
                            {filteredProfiles.map(p => (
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
                                        <button className="comm-action-btn" onClick={() => handleToggleSuspend(p)}>
                                            {p.moderationSuspended ? 'Unsuspend' : 'Suspend'}
                                        </button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {tab === 'mod_apps' && (
                <div className="comm-cards">
                    {modApps.length === 0 ? <div className="empty-state"><h3>No moderator applications</h3></div> : modApps.map(app => (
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
                                    <button className="comm-btn-approve" onClick={() => handleModDecision(app, 'accepted')}>Approve & Make Mod</button>
                                    <button className="comm-btn-reject" onClick={() => handleModDecision(app, 'rejected')}>Reject</button>
                                </div>
                            )}
                        </div>
                    ))}
                </div>
            )}

            {tab === 'gender_reqs' && (
                <div className="comm-cards">
                    {genderReqs.length === 0 ? <div className="empty-state"><h3>No gender requests</h3></div> : genderReqs.map(req => (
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
                                    <button className="comm-btn-approve" onClick={() => handleGenderDecision(req, 'approved')}>Approve</button>
                                    <button className="comm-btn-reject" onClick={() => handleGenderDecision(req, 'rejected')}>Reject</button>
                                </div>
                            )}
                        </div>
                    ))}
                </div>
            )}

            {tab === 'market' && (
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
                            {marketItems.map(item => (
                                <tr key={item.id}>
                                    <td><strong>{item.title}</strong><div className="comm-meta">{item.category} · {item.condition}</div></td>
                                    <td>{item.sellerName || item.sellerUid}</td>
                                    <td>₹{Number(item.price || 0).toLocaleString('en-IN')}</td>
                                    <td>{item.city || '—'}</td>
                                    <td><span className="log-action-badge">{item.status || (item.isSold ? 'Sold Out' : 'Available')}</span></td>
                                    <td>
                                        {item.status !== 'Deleted' && (
                                            <button className="comm-btn-reject" onClick={() => handleDeleteMarketItem(item.id)}>Remove</button>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {tab === 'pool' && (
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
                            {poolMessages.map(m => (
                                <tr key={m.id}>
                                    <td>{m.senderName || m.senderUid || 'Member'}</td>
                                    <td className="log-details-cell">{m.text || m.message || '—'}</td>
                                    <td>{m.createdAt ? formatDistanceToNow(m.createdAt, { addSuffix: true }) : '—'}</td>
                                    <td>
                                        <button className="comm-btn-reject" onClick={() => handleDeletePoolMsg(m.id)}>Delete</button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {tab === 'blocks' && (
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
                            {blocks.length === 0 ? (
                                <tr><td colSpan="4" style={{ textAlign: 'center' }}>No active chat blocks</td></tr>
                            ) : blocks.map(b => (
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
            )}
        </div>
    );
}
