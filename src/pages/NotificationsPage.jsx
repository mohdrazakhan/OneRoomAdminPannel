import { useState, useEffect, useRef, useCallback } from 'react';
import { collection, getDocs, addDoc, serverTimestamp, query, orderBy, limit } from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { db } from '../config/firebase';
import { loadUsersList, loadRoomsList, getCachedUsers, getCachedRooms } from '../utils/dataLoaders';
import { getCache, setCache } from '../utils/adminCache';
import Pagination from '../components/Pagination';
import { formatDistanceToNow } from 'date-fns';
import './NotificationsPage.css';

const historyLimit = 50;
const scheduleStates = {
    queued: 'Scheduled', sending: 'Sending', sent: 'Sent to push service',
    cancelled: 'Cancelled', review: 'Needs review', missed: 'Missed',
    no_recipients: 'No device requests accepted',
};
const displayScheduleTime = value => new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium', timeStyle: 'short',
}).format(new Date(value));
const callNotifications = (name, payload) => httpsCallable(getFunctions(), name)(payload);
const topicSend = type => type === 'broadcast' || type === 'room';
const historyTime = snapshot => snapshot.data().createdAt?.toDate?.();

export default function NotificationsPage() {
    const [tab, setTab] = useState('broadcast');
    const [title, setTitle] = useState('');
    const [body, setBody] = useState('');
    const [sending, setSending] = useState(false);
    const [status, setStatus] = useState(null);
    const sendingRef = useRef(false);
    const scheduleRequest = useRef(null);
    const composeRef = useRef(null);
    const [loadedFromId, setLoadedFromId] = useState(null);
    const [confirmPayload, setConfirmPayload] = useState(null);
    const [sendMode, setSendMode] = useState('now');
    const [sendAt, setSendAt] = useState('');
    const [scheduleRows, setScheduleRows] = useState(null);
    const [scheduleError, setScheduleError] = useState('');
    const [scheduleLoading, setScheduleLoading] = useState(false);
    const [cancelling, setCancelling] = useState(null);
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const refreshSchedule = useCallback(async () => {
        setScheduleLoading(true);
        setScheduleError('');
        try {
            const { data } = await callNotifications('listScheduledAdminNotifications');
            setScheduleRows(data);
        } catch {
            setScheduleError('Could not load scheduled pushes. Check the scheduler deployment or try again.');
        } finally {
            setScheduleLoading(false);
        }
    }, []);

    const cancelSchedule = async id => {
        if (cancelling) return;
        setCancelling(id);
        try {
            await callNotifications('cancelScheduledAdminNotification', { id });
            setScheduleRows(rows => rows?.map(row => row.id === id ? { ...row, state: 'cancelled' } : row));
            setStatus({ type: 'success', msg: 'Scheduled push cancelled.' });
        } catch {
            setStatus({ type: 'error', msg: 'Cancellation was not confirmed. Check the current state before trying again.' });
            await refreshSchedule();
        } finally {
            setCancelling(null);
        }
    };

    // For individual notification (reuses shared cache — 0 extra reads if already loaded)
    const [users, setUsers] = useState(() => getCachedUsers()?.data || null);
    const [selectedUser, setSelectedUser] = useState(null);
    const [userSearch, setUserSearch] = useState('');

    // For room notification (reuses shared cache — 0 extra reads if already loaded)
    const [rooms, setRooms] = useState(() => getCachedRooms()?.data || null);
    const [selectedRoom, setSelectedRoom] = useState(null);
    const [roomSearch, setRoomSearch] = useState('');

    // History (cached in memory for instant tab switching)
    const [history, setHistory] = useState(() => getCache('notif_history')?.data || []);
    const [historyLoading, setHistoryLoading] = useState(() => !getCache('notif_history'));
    const [historyPage, setHistoryPage] = useState(1);
    const historyPageSize = 10;

    useEffect(() => {
        if (getCache('notif_history')) return;
        let ignore = false;
        getDocs(query(collection(db, 'admin_notifications'), orderBy('createdAt', 'desc'), limit(historyLimit)))
            .then(snapshot => {
                if (ignore) return;
                const rows = snapshot.docs.map(d => ({ ...d.data(), id: d.id, createdAt: historyTime(d) }));
                setHistory(previous => {
                    const ids = new Set(previous.map(row => row.id));
                    const merged = [...previous, ...rows.filter(row => !ids.has(row.id))].slice(0, historyLimit);
                    setCache('notif_history', merged);
                    return merged;
                });
            })
            .catch(error => {
                if (!ignore) console.error('Failed to load notification history:', error);
            })
            .finally(() => {
                if (!ignore) setHistoryLoading(false);
            });
        return () => { ignore = true; };
    }, []);

    useEffect(() => {
        if (tab === 'individual' && users === null) {
            let ignore = false;
            loadUsersList().then(entry => {
                if (!ignore) setUsers(entry.data);
            }).catch(error => {
                if (!ignore) {
                    console.error('Failed to load notification targets:', error);
                    setStatus({ type: 'error', msg: 'Could not load recipients. Switch tabs to retry.' });
                }
            });
            return () => { ignore = true; };
        }
        if (tab === 'room' && rooms === null) {
            let ignore = false;
            loadRoomsList().then(entry => {
                if (!ignore) setRooms(entry.data);
            }).catch(error => {
                if (!ignore) {
                    console.error('Failed to load notification targets:', error);
                    setStatus({ type: 'error', msg: 'Could not load recipients. Switch tabs to retry.' });
                }
            });
            return () => { ignore = true; };
        }
    }, [tab, users, rooms]);

    const filteredUsers = (users ?? []).filter(u => {
        if (!userSearch.trim()) return true;
        const q = userSearch.toLowerCase();
        return u.displayName?.toLowerCase().includes(q) || u.email?.toLowerCase().includes(q);
    }).slice(0, 10);

    const filteredRooms = (rooms ?? []).filter(r => {
        if (!roomSearch.trim()) return true;
        return r.name?.toLowerCase().includes(roomSearch.toLowerCase());
    }).slice(0, 10);

    // Close confirmation popup safely with Escape key
    useEffect(() => {
        if (!confirmPayload) return;
        const onKey = (e) => {
            if (e.key === 'Escape' && !sendingRef.current) setConfirmPayload(null);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [confirmPayload]);

    const handleLoadFromHistory = (item) => {
        if (sendingRef.current) return;
        const nextType = item.type === 'individual' || item.type === 'room' ? item.type : 'broadcast';
        setTab(nextType);
        setTitle(item.title || '');
        setBody(item.body || '');
        setSendMode('now');
        setSendAt('');
        setLoadedFromId(item.id);
        setStatus(null);

        if (nextType === 'individual') {
            const match = item.targetId ? (users || []).find(u => u.id === item.targetId) : null;
            setSelectedUser(match || null);
            setUserSearch('');
        } else if (nextType === 'room') {
            const match = item.targetId ? (rooms || []).find(r => r.id === item.targetId) : null;
            setSelectedRoom(match || null);
            setRoomSearch('');
        } else {
            setSelectedUser(null);
            setSelectedRoom(null);
        }

        composeRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    const handleRequestSend = () => {
        if (sendingRef.current) return;
        if (!title.trim() || !body.trim()) {
            setStatus({ type: 'error', msg: 'Title and body are required' });
            return;
        }

        if (tab === 'individual' && !selectedUser) {
            setStatus({ type: 'error', msg: 'Please select a user' });
            return;
        }

        if (tab === 'room' && !selectedRoom) {
            setStatus({ type: 'error', msg: 'Please select a room' });
            return;
        }

        const scheduledAtMs = sendAt ? new Date(sendAt).getTime() : 0;
        if (sendMode === 'schedule' && (!Number.isFinite(scheduledAtMs) || scheduledAtMs <= Date.now())) {
            setStatus({ type: 'error', msg: 'Choose a future date and time.' });
            return;
        }

        setStatus(null);
        setConfirmPayload({
            type: tab,
            title: title.trim(),
            body: body.trim(),
            sendMode,
            scheduledAtMs,
            targetLabel: tab === 'broadcast'
                ? 'All subscribed devices (Broadcast)'
                : tab === 'individual'
                    ? (selectedUser?.displayName || selectedUser?.email || selectedUser?.id)
                    : (selectedRoom?.name || selectedRoom?.id),
        });
    };

    const handleConfirmSend = async () => {
        if (sendingRef.current || !confirmPayload) return;
        const { type: sendType, title: sendTitle, body: sendBody, sendMode: mode, scheduledAtMs } = confirmPayload;
        setConfirmPayload(null);

        sendingRef.current = true;
        setSending(true);
        setStatus(null);

        try {
            const functions = getFunctions();
            const sendNotification = httpsCallable(functions, 'sendAdminNotification');

            const payload = {
                type: sendType,
                title: sendTitle,
                body: sendBody,
            };

            if (sendType === 'individual') payload.userId = selectedUser?.id;
            if (sendType === 'room') payload.roomId = selectedRoom?.id;

            if (mode === 'schedule') {
                const spec = JSON.stringify({ ...payload, scheduledAtMs });
                if (scheduleRequest.current?.spec !== spec) {
                    scheduleRequest.current = { spec, id: crypto.randomUUID() };
                }
                await callNotifications('queueAdminNotification', {
                    ...payload, scheduledAtMs, requestId: scheduleRequest.current.id,
                });
                scheduleRequest.current = null;
                setStatus({ type: 'success', msg: `Scheduled for ${displayScheduleTime(scheduledAtMs)} (${timezone}).` });
                setTitle('');
                setBody('');
                setSendAt('');
                setLoadedFromId(null);
                await refreshSchedule();
                return;
            }
            const result = await sendNotification(payload);

            const accepted = topicSend(sendType) ? null : Number(result.data?.sent ?? 0);
            const message = sendType === 'broadcast'
                ? 'Broadcast sent to subscribed devices. Delivery count is unavailable.'
                : sendType === 'room'
                    ? 'Room notification sent to subscribed devices. Delivery count is unavailable.'
                    : accepted > 0
                        ? `Push service accepted ${accepted} device request${accepted === 1 ? '' : 's'}. Delivery is not confirmed.`
                        : (result.data?.message || 'No device requests were accepted.');

            setStatus({ type: accepted === 0 ? 'error' : 'success', msg: message });
            if (accepted === 0) return;
            setTitle('');
            setBody('');
            setLoadedFromId(null);

            const row = {
                type: sendType, title: payload.title, body: payload.body,
                targetId: payload.userId ?? payload.roomId ?? 'all',
                targetName: (sendType === 'individual' ? selectedUser?.displayName : sendType === 'room' ? selectedRoom?.name : 'Subscribed devices') || 'Selected recipient',
                sent: accepted,
            };
            try {
                const ref = await addDoc(collection(db, 'admin_notifications'), { ...row, createdAt: serverTimestamp() });
                setHistory(previous => {
                    const next = [{ ...row, id: ref.id, createdAt: new Date() }, ...previous.filter(item => item.id !== ref.id)].slice(0, historyLimit);
                    setCache('notif_history', next);
                    return next;
                });
                setHistoryPage(1);
            } catch (historyError) {
                console.error('Notification sent but history save failed:', historyError);
                setStatus({ type: 'success', msg: `${message} History could not be saved. Do not resend.` });
            }
        } catch (err) {
            console.error('Send notification failed:', err);
            setStatus({
                type: 'error',
                msg: mode === 'schedule'
                    ? `Schedule was not confirmed: ${err.message}. Check Scheduled Pushes before retrying.`
                    : `Send was not confirmed: ${err.message}. Check the outcome before retrying.`
            });
        } finally {
            sendingRef.current = false;
            setSending(false);
        }
    };

    return (
        <div className="notifications-page">
            <div className="page-header">
                <h1 className="page-title">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 01-3.46 0"/></svg>
                    Notification Campaigns
                </h1>
                <p className="page-subtitle">Send push notifications to users and rooms</p>
            </div>

            <div className="notif-layout">
                {/* Compose area */}
                <div className="notif-compose" ref={composeRef}>
                    <div className="notif-tabs">
                        <button className={`notif-tab ${tab === 'broadcast' ? 'notif-tab-active' : ''}`} disabled={sending} onClick={() => { setTab('broadcast'); setStatus(null); }}>
                            📢 Broadcast
                        </button>
                        <button className={`notif-tab ${tab === 'individual' ? 'notif-tab-active' : ''}`} disabled={sending} onClick={() => { setTab('individual'); setStatus(null); }}>
                            👤 Individual
                        </button>
                        <button className={`notif-tab ${tab === 'room' ? 'notif-tab-active' : ''}`} disabled={sending} onClick={() => { setTab('room'); setStatus(null); }}>
                            🏠 Room
                        </button>
                    </div>

                    <div className="notif-form">
                        {loadedFromId && (
                            <div className="notif-loaded-banner" role="status">
                                <span>Loaded from history — review and click Send when ready.</span>
                                <button
                                    type="button"
                                    onClick={() => { setTitle(''); setBody(''); setLoadedFromId(null); }}
                                >
                                    Clear
                                </button>
                            </div>
                        )}
                        {/* Target selector */}
                        {tab === 'individual' && (
                            <div className="notif-target">
                                <label>Select User</label>
                                <input
                                    type="text"
                                    placeholder="Search by name or email..."
                                    value={userSearch}
                                    onChange={e => setUserSearch(e.target.value)}
                                    className="notif-search"
                                />
                                {selectedUser && (
                                    <div className="notif-selected">
                                        <span>📧 {selectedUser.displayName || selectedUser.email}</span>
                                        <button onClick={() => setSelectedUser(null)}>✕</button>
                                    </div>
                                )}
                                {userSearch && !selectedUser && (
                                    <div className="notif-dropdown">
                                        {filteredUsers.map(u => (
                                            <div key={u.id} className="notif-dropdown-item" onClick={() => { setSelectedUser(u); setUserSearch(''); }}>
                                                <span className="ndi-name">{u.displayName || 'Unknown'}</span>
                                                <span className="ndi-email">{u.email || u.phoneNumber || ''}</span>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        {tab === 'room' && (
                            <div className="notif-target">
                                <label>Select Room</label>
                                <input
                                    type="text"
                                    placeholder="Search rooms..."
                                    value={roomSearch}
                                    onChange={e => setRoomSearch(e.target.value)}
                                    className="notif-search"
                                />
                                {selectedRoom && (
                                    <div className="notif-selected">
                                        <span>🏠 {selectedRoom.name}</span>
                                        <button onClick={() => setSelectedRoom(null)}>✕</button>
                                    </div>
                                )}
                                {roomSearch && !selectedRoom && (
                                    <div className="notif-dropdown">
                                        {filteredRooms.map(r => (
                                            <div key={r.id} className="notif-dropdown-item" onClick={() => { setSelectedRoom(r); setRoomSearch(''); }}>
                                                <span className="ndi-name">{r.name || 'Unnamed'}</span>
                                                <span className="ndi-email">{r.members?.length || 0} members</span>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        {tab === 'broadcast' && (
                            <div className="notif-broadcast-info">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>
                                Sends to devices subscribed to <strong>OneRoom broadcasts</strong>. The subscriber count is unavailable.
                            </div>
                        )}

                        <div className="notif-field">
                            <label>Title</label>
                            <input
                                type="text"
                                placeholder="Notification title..."
                                value={title}
                                onChange={e => setTitle(e.target.value)}
                                disabled={sending}
                                maxLength={100}
                            />
                        </div>

                        <div className="notif-field">
                            <label>Message</label>
                            <textarea
                                placeholder="Notification body..."
                                value={body}
                                onChange={e => setBody(e.target.value)}
                                rows={4}
                                disabled={sending}
                                maxLength={500}
                            />
                            <span className="char-count">{body.length}/500</span>
                        </div>

                        <div className="notif-field">
                            <label htmlFor="notification-send-mode">Send timing</label>
                            <select id="notification-send-mode" value={sendMode} disabled={sending}
                                onChange={e => {
                                    const mode = e.target.value;
                                    setSendMode(mode);
                                    setStatus(null);
                                    if (mode === 'schedule') void refreshSchedule();
                                }}>
                                <option value="now">Send now</option>
                                <option value="schedule">Schedule for later</option>
                            </select>
                        </div>
                        {sendMode === 'schedule' && (
                            <div className="notif-field">
                                <label htmlFor="notification-send-at">Date and time</label>
                                <input id="notification-send-at" type="datetime-local" value={sendAt}
                                    onChange={e => setSendAt(e.target.value)} disabled={sending} />
                                <small>Timezone: {timezone}. Firebase checks the queue every minute.</small>
                            </div>
                        )}

                        {status && (
                            <div role="status" className={`notif-status notif-status-${status.type}`}>
                                {status.msg}
                            </div>
                        )}

                        <button type="button" className="notif-send-btn" onClick={handleRequestSend} disabled={sending}>
                            {sending ? (
                                <><div className="btn-loader" /> {sendMode === 'schedule' ? 'Scheduling...' : 'Sending...'}</>
                            ) : (
                                <>
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22,2 15,22 11,13 2,9"/></svg>
                                    {sendMode === 'schedule' ? 'Schedule Notification' : 'Send Notification'}
                                </>
                            )}
                        </button>
                    </div>
                </div>

                {sendMode === 'schedule' && (
                    <section className="notif-history scheduled-history" aria-label="Scheduled pushes">
                        <div className="scheduled-heading">
                            <h3 className="nh-title">Scheduled Pushes</h3>
                            <button type="button" className="notif-tab" onClick={refreshSchedule} disabled={scheduleLoading}>Refresh</button>
                        </div>
                        {scheduleLoading && <p role="status">Loading schedules…</p>}
                        {scheduleError && <p role="alert">{scheduleError}</p>}
                        {!scheduleLoading && !scheduleError && scheduleRows?.length === 0 && <p className="nh-empty">No scheduled pushes yet</p>}
                        <div className="nh-list">
                            {scheduleRows?.map(row => (
                                <article className="nh-item" key={row.id}>
                                    <div className="nh-item-header">
                                        <strong>{row.title}</strong>
                                        <span>{scheduleStates[row.state] ?? row.state}</span>
                                    </div>
                                    <p className="nh-body-text">{row.body}</p>
                                    <p className="nh-body-text">{displayScheduleTime(row.scheduledAtMs)} · {row.targetName}</p>
                                    {row.note && <p className="nh-body-text">{row.note}</p>}
                                    {row.state === 'queued' && <button type="button" className="notif-tab" disabled={!!cancelling}
                                        onClick={() => cancelSchedule(row.id)}>Cancel scheduled push</button>}
                                </article>
                            ))}
                        </div>
                    </section>
                )}

                {/* History */}
                <div className="notif-history">
                    <div className="nh-head-row">
                        <h3 className="nh-title">Campaign History</h3>
                        <span className="nh-hint">Click any item to load &amp; resend</span>
                    </div>
                    {historyLoading ? (
                        <div className="ap-skeleton-table" style={{ padding: 12 }}>
                            {[1, 2, 3, 4].map(i => <div key={i} className="ap-skeleton-row" />)}
                        </div>
                    ) : history.length === 0 ? (
                        <p className="nh-empty">No notifications sent yet</p>
                    ) : (
                        <>
                            <div className="nh-list">
                                {history.slice((historyPage - 1) * historyPageSize, historyPage * historyPageSize).map(h => (
                                    <button
                                        type="button"
                                        key={h.id}
                                        className={`nh-item nh-item-clickable ${loadedFromId === h.id ? 'is-loaded' : ''}`}
                                        onClick={() => handleLoadFromHistory(h)}
                                        title="Click to load this notification into the editor"
                                    >
                                        <div className="nh-item-header">
                                            <span className={`nh-type nh-type-${h.type}`}>
                                                <span>{h.type === 'broadcast' ? '📢' : h.type === 'individual' ? '👤' : '🏠'}</span>
                                                <span>{h.type}</span>
                                            </span>
                                            <span className="nh-time">{h.createdAt ? formatDistanceToNow(h.createdAt, { addSuffix: true }) : '—'}</span>
                                        </div>
                                        <p className="nh-title-text">{h.title}</p>
                                        <p className="nh-body-text">{h.body}</p>
                                        <div className="nh-footer">
                                            <span className="nh-target">To: {h.type === 'broadcast' ? 'Subscribed devices' : h.targetName || 'Selected recipient'}</span>
                                            <span className="nh-resend-pill">Load &amp; resend →</span>
                                        </div>
                                    </button>
                                ))}
                            </div>
                            <Pagination
                                totalItems={history.length}
                                currentPage={historyPage}
                                pageSize={historyPageSize}
                                onPageChange={setHistoryPage}
                                itemLabel="sent"
                            />
                        </>
                    )}
                </div>
            </div>

            {/* Confirmation Modal */}
            {confirmPayload && (
                <div
                    className="notif-modal-overlay"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="notif-confirm-title"
                    onClick={() => setConfirmPayload(null)}
                >
                    <div className="notif-modal" onClick={e => e.stopPropagation()}>
                        <div className="notif-modal-head">
                            <h3 id="notif-confirm-title">
                                {confirmPayload.sendMode === 'schedule' ? 'Confirm Scheduled Push' : 'Confirm Notification Broadcast'}
                            </h3>
                            <button
                                type="button"
                                className="notif-modal-close"
                                aria-label="Close"
                                onClick={() => setConfirmPayload(null)}
                            >
                                ✕
                            </button>
                        </div>

                        <div className="notif-modal-meta">
                            <div>
                                <span className="nm-label">Audience</span>
                                <span className="nm-val">{confirmPayload.targetLabel}</span>
                            </div>
                            <div>
                                <span className="nm-label">Timing</span>
                                <span className="nm-val">
                                    {confirmPayload.sendMode === 'schedule'
                                        ? displayScheduleTime(confirmPayload.scheduledAtMs)
                                        : 'Send immediately'}
                                </span>
                            </div>
                        </div>

                        <div className="notif-modal-preview">
                            <span className="nm-label">Preview</span>
                            <p className="nm-preview-title">{confirmPayload.title}</p>
                            <p className="nm-preview-body">{confirmPayload.body}</p>
                        </div>

                        <p className="notif-modal-warn">
                            Once sent, push notifications cannot be recalled from users&apos; devices.
                        </p>

                        <div className="notif-modal-actions">
                            <button type="button" className="notif-modal-cancel" onClick={() => setConfirmPayload(null)}>
                                Cancel
                            </button>
                            <button type="button" className="notif-modal-confirm" onClick={handleConfirmSend}>
                                {confirmPayload.sendMode === 'schedule' ? 'Confirm & Schedule' : 'Confirm & Send'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
