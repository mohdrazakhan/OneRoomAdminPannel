import { useState, useEffect, useMemo, useRef } from 'react';
import { collection, collectionGroup, getDocs, query, orderBy, limit } from 'firebase/firestore';
import { db } from '../config/firebase';
import { fetchSubcollectionAcrossDocs } from '../utils/firestoreBatch';
import { useNavigate } from 'react-router-dom';
import { formatDistanceToNow, format, isToday, isYesterday } from 'date-fns';
import './ActivityPage.css';

const ROOMS_BATCH_SIZE = 15;
const ITEMS_PER_PAGE = 25;
const SUBCOLLECTION_LIMIT = 25;

const ACTIVITY_TYPES = {
    audit_log: { icon: '📝', label: 'Audit Log', pluralLabel: 'Audit & Admin Logs', color: '#a855f7' },
    expense: { icon: '💰', label: 'Expense', pluralLabel: 'Room Expenses', color: '#10b981' },
    personal_finance: { icon: '💳', label: 'Personal', pluralLabel: 'Personal & Udhar', color: '#ec4899' },
    payment: { icon: '💸', label: 'Settlement', pluralLabel: 'Settlements', color: '#14b8a6' },
    room_created: { icon: '🏠', label: 'Room', pluralLabel: 'Rooms Created', color: '#06b6d4' },
    trip_created: { icon: '✈️', label: 'Trip', pluralLabel: 'Trips Created', color: '#8b5cf6' },
    member_joined: { icon: '👤', label: 'Joined', pluralLabel: 'Members Joined', color: '#818cf8' },
    message: { icon: '💬', label: 'Message', pluralLabel: 'Room & Private Chats', color: '#f59e0b' },
    task_created: { icon: '📋', label: 'Task', pluralLabel: 'Tasks', color: '#f43f5e' },
    points: { icon: '⭐', label: 'Points', pluralLabel: 'Points', color: '#eab308' },
    community_post: { icon: '🌐', label: 'Community', pluralLabel: 'Community Posts', color: '#6366f1' },
    market_item: { icon: '🛒', label: 'Market', pluralLabel: 'Marketplace', color: '#f97316' },
};

function buildRoomSubcollectionActivities(roomIdsChunk, rooms, userMap, { expensesList, tasksList, chatsList, paymentsList, pointsList }) {
    const items = [];

    expensesList.forEach(({ parentId: roomId, id: docId, data }) => {
        const roomName = rooms[roomId]?.name || 'Unnamed Room';
        items.push({
            id: `exp-${roomId}-${docId}`,
            type: 'expense',
            timestamp: data.createdAt?.toDate?.() || null,
            userName: userMap[data.paidBy] || 'Someone',
            userId: data.paidBy,
            roomName,
            roomId,
            amount: data.amount,
            category: data.category,
            description: `added an expense "${data.description || 'Untitled'}"`,
        });
    });

    tasksList.forEach(({ parentId: roomId, id: docId, data }) => {
        const roomName = rooms[roomId]?.name || 'Unnamed Room';
        items.push({
            id: `task-${roomId}-${docId}`,
            type: 'task_created',
            timestamp: data.createdAt?.toDate?.() || null,
            userName: userMap[data.createdBy] || 'Someone',
            userId: data.createdBy,
            roomName,
            roomId,
            description: `created a task "${data.title || 'Untitled'}"`,
        });
    });

    chatsList.forEach(({ parentId: roomId, id: docId, data }) => {
        const roomName = rooms[roomId]?.name || 'Unnamed Room';
        const msgPreview = data.type === 'image' ? '📷 Image'
            : data.type === 'file' ? '📎 File'
                : (data.text || data.message || '');
        items.push({
            id: `msg-${roomId}-${docId}`,
            type: 'message',
            timestamp: data.timestamp?.toDate?.() || null,
            userName: data.senderName || userMap[data.senderId] || 'Someone',
            userId: data.senderId,
            roomName,
            roomId,
            category: 'Room Chat',
            description: 'sent a room message',
            msgPreview: msgPreview?.slice(0, 120),
        });
    });

    paymentsList.forEach(({ parentId: roomId, id: docId, data }) => {
        const roomName = rooms[roomId]?.name || 'Unnamed Room';
        items.push({
            id: `pay-${roomId}-${docId}`,
            type: 'payment',
            timestamp: data.createdAt?.toDate?.() || null,
            userName: userMap[data.payerId] || 'Someone',
            userId: data.payerId,
            roomName,
            roomId,
            amount: data.amount,
            description: `settled ₹${Number(data.amount || 0).toFixed(0)} with ${userMap[data.receiverId] || 'a member'}`,
        });
    });

    pointsList.forEach(({ parentId: roomId, id: docId, data }) => {
        const roomName = rooms[roomId]?.name || 'Unnamed Room';
        const pts = data.points ?? data.amount ?? 0;
        items.push({
            id: `pts-${roomId}-${docId}`,
            type: 'points',
            timestamp: data.createdAt?.toDate?.() || data.timestamp?.toDate?.() || null,
            userName: userMap[data.userId] || data.userId || 'Member',
            userId: data.userId,
            roomName,
            roomId,
            category: `${pts >= 0 ? '+' : ''}${pts} pts`,
            description: `${pts >= 0 ? 'earned' : 'lost'} ${Math.abs(pts)} points (${data.reason || data.taskTitle || data.type || 'task'})`,
        });
    });

    return items;
}

export default function ActivityPage() {
    const navigate = useNavigate();
    const [activities, setActivities] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadingMoreRooms, setLoadingMoreRooms] = useState(false);
    const [filter, setFilter] = useState('all');
    const [searchQuery, setSearchQuery] = useState('');
    const [currentPage, setCurrentPage] = useState(1);
    const [loadedRoomsCount, setLoadedRoomsCount] = useState(0);
    const [totalRoomsCount, setTotalRoomsCount] = useState(0);

    const roomsRef = useRef({});
    const userMapRef = useRef({});
    const orderedRoomIdsRef = useRef([]);

    useEffect(() => {
        let active = true;

        const fetchInitial = async () => {
            try {
                // Fast initial fetch: top-level docs + capped global logs + first batch of rooms
                const [
                    roomsSnap,
                    usersSnap,
                    auditSnap,
                    adminLogsSnap,
                    poolSnap,
                    marketSnap,
                ] = await Promise.all([
                    getDocs(collection(db, 'rooms')),
                    getDocs(collection(db, 'users')),
                    getDocs(query(collectionGroup(db, 'auditLog'), orderBy('timestamp', 'desc'), limit(120)))
                        .catch(() => null),
                    getDocs(query(collection(db, 'admin_audit_logs'), orderBy('createdAt', 'desc'), limit(50)))
                        .catch(() => ({ docs: [] })),
                    getDocs(query(collection(db, 'community_pool_messages'), limit(50)))
                        .catch(() => ({ docs: [] })),
                    getDocs(query(collection(db, 'community_market_items'), limit(50)))
                        .catch(() => ({ docs: [] })),
                ]);

                if (!active) return;

                const rooms = {};
                const roomsList = roomsSnap.docs.map(d => ({
                    id: d.id,
                    ...d.data(),
                    createdAt: d.data().createdAt?.toDate?.() || null,
                }));
                roomsList.sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0));
                roomsList.forEach(r => { rooms[r.id] = r; });

                const userMap = {};
                usersSnap.docs.forEach(d => {
                    const u = d.data();
                    userMap[d.id] = u.displayName || u.email || u.phoneNumber || 'Unknown User';
                });

                roomsRef.current = rooms;
                userMapRef.current = userMap;
                orderedRoomIdsRef.current = roomsList.map(r => r.id);
                setTotalRoomsCount(roomsList.length);

                const baseActivities = [];

                // Room & member events
                roomsList.forEach(room => {
                    const isTrip = room.settings?.isTrip === true;
                    baseActivities.push({
                        id: `room-${room.id}`,
                        type: isTrip ? 'trip_created' : 'room_created',
                        timestamp: room.createdAt || null,
                        userName: userMap[room.createdBy] || 'Someone',
                        userId: room.createdBy,
                        roomName: room.name || 'Unnamed Room',
                        roomId: room.id,
                        description: isTrip
                            ? `created a trip "${room.name || 'Unnamed Trip'}"`
                            : `created a room "${room.name || 'Unnamed Room'}"`,
                    });

                    (room.members || []).forEach(uid => {
                        if (uid === room.createdBy) return;
                        baseActivities.push({
                            id: `member-${room.id}-${uid}`,
                            type: 'member_joined',
                            timestamp: room.createdAt || null,
                            userName: userMap[uid] || 'Someone',
                            userId: uid,
                            roomName: room.name || 'Unnamed Room',
                            roomId: room.id,
                            description: `joined the room "${room.name || 'Unnamed Room'}"`,
                        });
                    });
                });

                // Audit logs
                if (auditSnap) {
                    auditSnap.docs.forEach(d => {
                        const data = d.data();
                        const roomId = d.ref.parent?.parent?.id || null;
                        const roomName = (roomId && rooms[roomId]?.name) || 'Unnamed Room';
                        const action = data.action || 'event';
                        const actorName = userMap[data.performedBy] || data.memberName || data.performedBy || 'System';
                        const details = data.expenseDescription
                            ? `"${data.expenseDescription}"`
                            : data.memberName
                                ? `member "${data.memberName}"`
                                : '';
                        const changesText = data.changes
                            ? Object.entries(data.changes).map(([k, v]) => `${k}: ${v}`).join(' · ')
                            : '';

                        baseActivities.push({
                            id: `audit-${roomId}-${d.id}`,
                            type: 'audit_log',
                            timestamp: data.timestamp?.toDate?.() || data.clientTimestamp?.toDate?.() || null,
                            userName: actorName,
                            userId: data.performedBy || data.memberId || null,
                            roomName,
                            roomId,
                            category: action,
                            description: `[${action}] ${details}`.trim(),
                            msgPreview: changesText || undefined,
                        });
                    });
                }

                // Admin logs (included in audit_log category)
                adminLogsSnap.docs.forEach(d => {
                    const data = d.data();
                    baseActivities.push({
                        id: `admin-${d.id}`,
                        type: 'audit_log',
                        timestamp: data.createdAt?.toDate?.() || null,
                        userName: userMap[data.actor] || data.actor || 'Admin',
                        userId: data.actor,
                        roomName: 'Admin Panel',
                        category: `admin:${data.action || 'action'}`,
                        description: `executed ${data.action || 'admin action'}`,
                        msgPreview: data.details ? JSON.stringify(data.details) : undefined,
                    });
                });

                // Direct / Private chats (top 20 threads) & Personal Finance (top 25 users)
                const [directChatsSnap, ...personalUserSnaps] = await Promise.all([
                    getDocs(query(collection(db, 'community_direct_chats'), limit(20))).catch(() => ({ docs: [] })),
                    fetchSubcollectionAcrossDocs('users', usersSnap.docs.slice(0, 25).map(d => d.id), 'personal_expenses', 25, 20),
                    fetchSubcollectionAcrossDocs('users', usersSnap.docs.slice(0, 25).map(d => d.id), 'udhar_transactions', 25, 20),
                    fetchSubcollectionAcrossDocs('users', usersSnap.docs.slice(0, 25).map(d => d.id), 'fixed_bills', 25, 20),
                ]);

                const directChatIds = directChatsSnap.docs.map(d => d.id);
                const directMsgs = directChatIds.length > 0
                    ? await fetchSubcollectionAcrossDocs('community_direct_chats', directChatIds, 'messages', 20, 20)
                    : [];

                directMsgs.forEach(({ parentId: chatId, id: msgId, data }) => {
                    baseActivities.push({
                        id: `dm-${chatId}-${msgId}`,
                        type: 'message',
                        timestamp: data.createdAt?.toDate?.() || data.timestamp?.toDate?.() || null,
                        userName: userMap[data.senderUid] || data.senderName || 'Member',
                        userId: data.senderUid,
                        roomName: 'Private Chat',
                        category: 'Direct Chat',
                        description: 'sent a private message',
                        msgPreview: (data.text || data.message || (data.imageUrl ? '📷 Image' : '')).slice(0, 120),
                    });
                });

                const [pExpList, udharList, billsList] = personalUserSnaps;
                (pExpList || []).forEach(({ parentId: uid, id: docId, data }) => {
                    baseActivities.push({
                        id: `pexp-${uid}-${docId}`,
                        type: 'personal_finance',
                        timestamp: data.createdAt?.toDate?.() || data.date?.toDate?.() || null,
                        userName: userMap[uid] || 'User',
                        userId: uid,
                        roomName: 'Personal Tracker',
                        amount: data.amount,
                        category: data.category || 'Personal Expense',
                        description: `logged personal expense "${data.description || data.title || 'Untitled'}"`,
                    });
                });

                (udharList || []).forEach(({ parentId: uid, id: docId, data }) => {
                    baseActivities.push({
                        id: `udhar-${uid}-${docId}`,
                        type: 'personal_finance',
                        timestamp: data.createdAt?.toDate?.() || data.date?.toDate?.() || null,
                        userName: userMap[uid] || 'User',
                        userId: uid,
                        roomName: 'Udhar / Lending',
                        amount: data.amount,
                        category: data.type || 'Udhar',
                        description: `recorded udhar with ${data.personName || 'contact'}`,
                    });
                });

                (billsList || []).forEach(({ parentId: uid, id: docId, data }) => {
                    baseActivities.push({
                        id: `bill-${uid}-${docId}`,
                        type: 'personal_finance',
                        timestamp: data.createdAt?.toDate?.() || null,
                        userName: userMap[uid] || 'User',
                        userId: uid,
                        roomName: 'Fixed Bills',
                        amount: data.amount,
                        category: 'Fixed Bill',
                        description: `added fixed bill "${data.title || data.name || 'Bill'}"`,
                    });
                });

                // Community pool & market
                poolSnap.docs.forEach(d => {
                    const data = d.data();
                    baseActivities.push({
                        id: `pool-${d.id}`,
                        type: 'community_post',
                        timestamp: data.createdAt?.toDate?.() || null,
                        userName: data.senderName || userMap[data.senderUid] || 'Member',
                        userId: data.senderUid,
                        roomName: 'Community Pool',
                        description: 'posted in Community Pool',
                        msgPreview: (data.text || '').slice(0, 120),
                    });
                });

                marketSnap.docs.forEach(d => {
                    const data = d.data();
                    baseActivities.push({
                        id: `mkt-${d.id}`,
                        type: 'market_item',
                        timestamp: data.createdAt?.toDate?.() || null,
                        userName: data.sellerName || userMap[data.sellerUid] || 'Seller',
                        userId: data.sellerUid,
                        roomName: data.city || 'Marketplace',
                        amount: data.price,
                        description: `listed "${data.title || 'Item'}" (${data.status || 'Available'})`,
                    });
                });

                // Fetch subcollections only for the first batch of recent rooms
                const firstChunk = orderedRoomIdsRef.current.slice(0, ROOMS_BATCH_SIZE);
                const [expensesList, tasksList, chatsList, paymentsList, pointsList, fallbackAuditList] = await Promise.all([
                    fetchSubcollectionAcrossDocs('rooms', firstChunk, 'expenses', 15, SUBCOLLECTION_LIMIT),
                    fetchSubcollectionAcrossDocs('rooms', firstChunk, 'tasks', 15, SUBCOLLECTION_LIMIT),
                    fetchSubcollectionAcrossDocs('rooms', firstChunk, 'chats', 15, SUBCOLLECTION_LIMIT),
                    fetchSubcollectionAcrossDocs('rooms', firstChunk, 'payments', 15, SUBCOLLECTION_LIMIT),
                    fetchSubcollectionAcrossDocs('rooms', firstChunk, 'pointTransactions', 15, SUBCOLLECTION_LIMIT),
                    auditSnap ? Promise.resolve([]) : fetchSubcollectionAcrossDocs('rooms', firstChunk, 'auditLog', 15, SUBCOLLECTION_LIMIT),
                ]);

                if (!auditSnap && fallbackAuditList.length > 0) {
                    fallbackAuditList.forEach(({ parentId: roomId, id: docId, data }) => {
                        const roomName = (roomId && rooms[roomId]?.name) || 'Unnamed Room';
                        const action = data.action || 'event';
                        const actorName = userMap[data.performedBy] || data.memberName || data.performedBy || 'System';
                        const details = data.expenseDescription
                            ? `"${data.expenseDescription}"`
                            : data.memberName
                                ? `member "${data.memberName}"`
                                : '';
                        const changesText = data.changes
                            ? Object.entries(data.changes).map(([k, v]) => `${k}: ${v}`).join(' · ')
                            : '';

                        baseActivities.push({
                            id: `audit-${roomId}-${docId}`,
                            type: 'audit_log',
                            timestamp: data.timestamp?.toDate?.() || data.clientTimestamp?.toDate?.() || null,
                            userName: actorName,
                            userId: data.performedBy || data.memberId || null,
                            roomName,
                            roomId,
                            category: action,
                            description: `[${action}] ${details}`.trim(),
                            msgPreview: changesText || undefined,
                        });
                    });
                }

                if (!active) return;

                const subItems = buildRoomSubcollectionActivities(firstChunk, rooms, userMap, {
                    expensesList,
                    tasksList,
                    chatsList,
                    paymentsList,
                    pointsList,
                });

                const merged = [...baseActivities, ...subItems];
                merged.sort((a, b) => (b.timestamp?.getTime?.() || 0) - (a.timestamp?.getTime?.() || 0));

                setActivities(merged);
                setLoadedRoomsCount(firstChunk.length);
            } catch (err) {
                console.error('Failed to fetch activities:', err);
            } finally {
                if (active) setLoading(false);
            }
        };

        fetchInitial();
        return () => { active = false; };
    }, []);

    const handleLoadMoreRooms = async (loadAll = false) => {
        if (loadingMoreRooms || loadedRoomsCount >= totalRoomsCount) return;
        setLoadingMoreRooms(true);
        try {
            let cursor = loadedRoomsCount;
            const targetEnd = loadAll ? totalRoomsCount : Math.min(totalRoomsCount, cursor + ROOMS_BATCH_SIZE);

            while (cursor < targetEnd) {
                const nextChunk = orderedRoomIdsRef.current.slice(cursor, Math.min(targetEnd, cursor + 25));
                const [expensesList, tasksList, chatsList, paymentsList, pointsList, auditList] = await Promise.all([
                    fetchSubcollectionAcrossDocs('rooms', nextChunk, 'expenses', 25, SUBCOLLECTION_LIMIT),
                    fetchSubcollectionAcrossDocs('rooms', nextChunk, 'tasks', 25, SUBCOLLECTION_LIMIT),
                    fetchSubcollectionAcrossDocs('rooms', nextChunk, 'chats', 25, SUBCOLLECTION_LIMIT),
                    fetchSubcollectionAcrossDocs('rooms', nextChunk, 'payments', 25, SUBCOLLECTION_LIMIT),
                    fetchSubcollectionAcrossDocs('rooms', nextChunk, 'pointTransactions', 25, SUBCOLLECTION_LIMIT),
                    fetchSubcollectionAcrossDocs('rooms', nextChunk, 'auditLog', 25, SUBCOLLECTION_LIMIT),
                ]);

                const newItems = buildRoomSubcollectionActivities(nextChunk, roomsRef.current, userMapRef.current, {
                    expensesList,
                    tasksList,
                    chatsList,
                    paymentsList,
                    pointsList,
                });

                auditList.forEach(({ parentId: roomId, id: docId, data }) => {
                    const roomName = roomsRef.current[roomId]?.name || 'Unnamed Room';
                    const action = data.action || 'event';
                    const actorName = userMapRef.current[data.performedBy] || data.memberName || data.performedBy || 'System';
                    const details = data.expenseDescription
                        ? `"${data.expenseDescription}"`
                        : data.memberName
                            ? `member "${data.memberName}"`
                            : '';
                    const changesText = data.changes
                        ? Object.entries(data.changes).map(([k, v]) => `${k}: ${v}`).join(' · ')
                        : '';
                    newItems.push({
                        id: `audit-${roomId}-${docId}`,
                        type: 'audit_log',
                        timestamp: data.timestamp?.toDate?.() || data.clientTimestamp?.toDate?.() || null,
                        userName: actorName,
                        userId: data.performedBy || data.memberId || null,
                        roomName,
                        roomId,
                        category: action,
                        description: `[${action}] ${details}`.trim(),
                        msgPreview: changesText || undefined,
                    });
                });

                setActivities(prev => {
                    const existingIds = new Set(prev.map(i => i.id));
                    const combined = [...prev, ...newItems.filter(i => !existingIds.has(i.id))];
                    combined.sort((a, b) => (b.timestamp?.getTime?.() || 0) - (a.timestamp?.getTime?.() || 0));
                    return combined;
                });

                cursor += nextChunk.length;
                setLoadedRoomsCount(cursor);
            }
        } catch (err) {
            console.error('Failed to load more rooms:', err);
        } finally {
            setLoadingMoreRooms(false);
        }
    };

    // ── Derived Data & Pagination ──
    const filtered = useMemo(() => {
        return activities.filter(a => {
            if (filter !== 'all' && a.type !== filter) return false;
            if (!searchQuery.trim()) return true;
            const q = searchQuery.toLowerCase();
            return (
                (a.userName || '').toLowerCase().includes(q) ||
                (a.roomName || '').toLowerCase().includes(q) ||
                (a.description || '').toLowerCase().includes(q) ||
                (a.msgPreview || '').toLowerCase().includes(q) ||
                (a.category || '').toLowerCase().includes(q)
            );
        });
    }, [activities, filter, searchQuery]);

    const totalPages = Math.max(1, Math.ceil(filtered.length / ITEMS_PER_PAGE));
    const safePage = Math.min(currentPage, totalPages);

    const visible = useMemo(() => {
        const start = (safePage - 1) * ITEMS_PER_PAGE;
        return filtered.slice(start, start + ITEMS_PER_PAGE);
    }, [filtered, safePage]);

    const counts = useMemo(() => {
        const c = { all: activities.length };
        activities.forEach(a => { c[a.type] = (c[a.type] || 0) + 1; });
        return c;
    }, [activities]);

    // ── Group by day ──
    const grouped = useMemo(() => {
        const groups = [];
        let currentDay = null;
        visible.forEach(item => {
            const ts = item.timestamp;
            if (!ts) {
                if (!currentDay || currentDay.label !== 'Unknown Date') {
                    currentDay = { label: 'Unknown Date', items: [] };
                    groups.push(currentDay);
                }
                currentDay.items.push(item);
                return;
            }
            const dayLabel = isToday(ts) ? 'Today'
                : isYesterday(ts) ? 'Yesterday'
                    : format(ts, 'EEEE, MMM d, yyyy');
            if (!currentDay || currentDay.label !== dayLabel) {
                currentDay = { label: dayLabel, items: [] };
                groups.push(currentDay);
            }
            currentDay.items.push(item);
        });
        return groups;
    }, [visible]);

    const handleItemClick = (item) => {
        if (item.roomId) navigate(`/rooms/${item.roomId}`);
        else if (item.userId) navigate(`/users/${item.userId}`);
    };

    const handleFilterChange = (nextFilter) => {
        setFilter(nextFilter);
        setCurrentPage(1);
    };

    if (loading) {
        return (
            <div className="activity-page">
                <div className="page-header">
                    <h1 className="page-title">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="22,12 18,12 15,21 9,3 6,12 2,12"/></svg>
                        Activity & Logs
                    </h1>
                    <p className="page-subtitle">All user activity, edits, deletions, points, and system logs in one feed</p>
                </div>
                <div className="activity-loading">
                    <div className="loader-ring" />
                    <p>Loading recent activity...</p>
                </div>
            </div>
        );
    }

    return (
        <div className="activity-page">
            <div className="page-header activity-header-row">
                <div>
                    <h1 className="page-title">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="22,12 18,12 15,21 9,3 6,12 2,12"/></svg>
                        Activity & Logs
                    </h1>
                    <p className="page-subtitle">
                        All user activity, edits, deletions, points, and system logs ({loadedRoomsCount} of {totalRoomsCount} rooms loaded)
                    </p>
                </div>
                {loadedRoomsCount < totalRoomsCount && (
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                        <button
                            className="activity-load-more-btn"
                            onClick={() => handleLoadMoreRooms(false)}
                            disabled={loadingMoreRooms}
                        >
                            {loadingMoreRooms ? 'Loading...' : `+ Load Next ${Math.min(ROOMS_BATCH_SIZE, totalRoomsCount - loadedRoomsCount)} Rooms`}
                        </button>
                        <button
                            className="activity-load-more-btn"
                            onClick={() => handleLoadMoreRooms(true)}
                            disabled={loadingMoreRooms}
                        >
                            Load All ({totalRoomsCount - loadedRoomsCount} left)
                        </button>
                    </div>
                )}
            </div>

            {/* Summary Stats */}
            <div className="activity-stats-bar">
                {Object.entries(ACTIVITY_TYPES).map(([key, meta]) => (
                    <div
                        key={key}
                        className={`activity-stat ${filter === key ? 'activity-stat-active' : ''}`}
                        onClick={() => handleFilterChange(filter === key ? 'all' : key)}
                        style={{ cursor: 'pointer', '--stat-accent': meta.color }}
                    >
                        <span className="activity-stat-icon">{meta.icon}</span>
                        <div className="activity-stat-info">
                            <span className="activity-stat-num">{(counts[key] || 0).toLocaleString()}</span>
                            <span className="activity-stat-label">{meta.pluralLabel}</span>
                        </div>
                    </div>
                ))}
            </div>

            {/* Search + Active Filter Reset */}
            <div className="activity-controls" style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' }}>
                <div className="search-wrap" style={{ maxWidth: 360, flex: '1 1 260px' }}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                    <input
                        type="text"
                        placeholder="Search user, room, expense, or log..."
                        value={searchQuery}
                        onChange={e => { setSearchQuery(e.target.value); setCurrentPage(1); }}
                    />
                    {searchQuery && <button className="search-clear" onClick={() => { setSearchQuery(''); setCurrentPage(1); }}>✕</button>}
                </div>
                <button
                    className={`activity-filter-btn ${filter === 'all' ? 'active' : ''}`}
                    onClick={() => handleFilterChange('all')}
                >
                    All Activity
                    <span className="filter-count">{counts.all || 0}</span>
                </button>
            </div>

            {/* Timeline */}
            {filtered.length === 0 ? (
                <div className="activity-empty">
                    <span className="activity-empty-icon">📭</span>
                    <span className="activity-empty-text">No activities found</span>
                </div>
            ) : (
                <>
                    <div className="activity-timeline">
                        {grouped.map(group => (
                            <div key={group.label}>
                                <div className="activity-day-header">{group.label}</div>
                                {group.items.map((item, idx) => {
                                    const meta = ACTIVITY_TYPES[item.type] || ACTIVITY_TYPES.room_created;
                                    return (
                                        <div
                                            key={item.id}
                                            className="activity-item"
                                            style={{ '--activity-color': meta.color, animationDelay: `${idx * 20}ms` }}
                                            onClick={() => handleItemClick(item)}
                                        >
                                            <div className="activity-icon">
                                                {meta.icon}
                                            </div>
                                            <div className="activity-body">
                                                <p className="activity-description">
                                                    <strong>{item.userName}</strong> {item.description}
                                                </p>
                                                <div className="activity-detail">
                                                    <span className="activity-room-tag">
                                                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>
                                                        {item.roomName}
                                                    </span>
                                                    {item.amount != null && (
                                                        <span className="activity-amount">₹{Number(item.amount).toLocaleString()}</span>
                                                    )}
                                                    {item.category && (
                                                        <span className="activity-cat-pill">{item.category}</span>
                                                    )}
                                                </div>
                                                {item.msgPreview && (
                                                    <div className="activity-msg-preview">{item.msgPreview}</div>
                                                )}
                                            </div>
                                            <span className="activity-time" title={item.timestamp ? format(item.timestamp, 'PPpp') : ''}>
                                                {item.timestamp ? formatDistanceToNow(item.timestamp, { addSuffix: true }) : '—'}
                                            </span>
                                        </div>
                                    );
                                })}
                            </div>
                        ))}
                    </div>

                    {/* Pagination Bar */}
                    <div className="activity-pagination">
                        <div className="activity-pagination-info">
                            Showing {(safePage - 1) * ITEMS_PER_PAGE + 1}–{Math.min(safePage * ITEMS_PER_PAGE, filtered.length)} of {filtered.length}
                        </div>
                        <div className="activity-pagination-btns">
                            <button
                                className="activity-page-btn"
                                disabled={safePage <= 1}
                                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                            >
                                ← Previous
                            </button>
                            <span className="activity-page-indicator">
                                Page {safePage} of {totalPages}
                            </span>
                            <button
                                className="activity-page-btn"
                                disabled={safePage >= totalPages}
                                onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                            >
                                Next →
                            </button>
                        </div>
                    </div>
                </>
            )}
        </div>
    );
}
