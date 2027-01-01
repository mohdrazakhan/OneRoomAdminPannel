import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { collection, collectionGroup, getDocs, query, orderBy, limit } from 'firebase/firestore';
import { db } from '../config/firebase';
import { fetchSubcollectionAcrossDocs } from '../utils/firestoreBatch';
import { loadRoomsList, loadUsersList, downloadCsv } from '../utils/dataLoaders';
import { getCache, setCache, clearCache } from '../utils/adminCache';
import Pagination from '../components/Pagination';
import { useNavigate } from 'react-router-dom';
import {
    format,
    isToday,
    isYesterday,
    subDays,
    subMonths,
    startOfDay,
    endOfDay,
    startOfMonth,
    endOfMonth,
    startOfYear,
    endOfYear,
    isAfter,
    isBefore,
} from 'date-fns';
import './ActivityPage.css';

const CACHE_KEY = 'activity_feed_v4';
const CACHE_TTL_MS = 2 * 60 * 1000;
const FALLBACK_ROOMS_BATCH = 20;
const SUBCOL_LIMIT = 25;

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const TIMEFRAMES = [
    { id: 'today', label: 'Today' },
    { id: 'yesterday', label: 'Yesterday' },
    { id: '7d', label: '7D' },
    { id: 'month', label: 'This Month' },
    { id: '6m', label: '6M' },
    { id: 'all', label: 'All' },
];

const ACTIVITY_TYPES = {
    audit_log: { label: 'Audit', fullLabel: 'Audit & Admin', color: '#a993f5' },
    expense: { label: 'Expenses', fullLabel: 'Room Expenses', color: '#45c997' },
    personal_finance: { label: 'Personal', fullLabel: 'Personal & Udhar', color: '#e879a6' },
    payment: { label: 'Settlements', fullLabel: 'Settlements', color: '#22d3ee' },
    message: { label: 'Chats', fullLabel: 'Messages', color: '#ebb954' },
    task_created: { label: 'Tasks', fullLabel: 'Tasks', color: '#f4727e' },
    room_created: { label: 'Rooms', fullLabel: 'Rooms Created', color: '#38bdf8' },
    trip_created: { label: 'Trips', fullLabel: 'Trips Created', color: '#b49df7' },
    member_joined: { label: 'Joined', fullLabel: 'Members Joined', color: '#818cf8' },
    community_post: { label: 'Community', fullLabel: 'Community Pool', color: '#7c9cf8' },
    market_item: { label: 'Market', fullLabel: 'Marketplace', color: '#fb923c' },
    points: { label: 'Points', fullLabel: 'Points', color: '#eab308' },
};

function toDate(ts) {
    if (!ts) return null;
    if (typeof ts?.toDate === 'function') return ts.toDate();
    if (ts instanceof Date) return ts;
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
    return format(date, 'MMM d');
}

function getActionTone(raw) {
    const a = String(raw || '').toLowerCase();
    if (a.includes('delete') || a.includes('remove') || a.includes('block') || a.includes('suspend')) return 'danger';
    if (a.includes('update') || a.includes('edit') || a.includes('change') || a.includes('modify')) return 'warn';
    if (a.includes('create') || a.includes('add') || a.includes('join') || a.includes('approve')) return 'ok';
    return 'neutral';
}

function formatDetailChips(changes) {
    if (!changes || typeof changes !== 'object') return [];
    return Object.entries(changes)
        .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
        .slice(0, 8)
        .map(([k, v]) => ({
            key: k.replace(/([A-Z])/g, ' $1').trim(),
            value: typeof v === 'object' ? JSON.stringify(v) : String(v),
        }));
}

function isPermissionError(err) {
    const code = err?.code || '';
    const msg = String(err?.message || '').toLowerCase();
    return code === 'permission-denied' || msg.includes('missing or insufficient permissions');
}

function mapAuditDoc(dId, roomId, data, rooms, userMap) {
    const roomName = (roomId && rooms[roomId]?.name) || (roomId ? 'Room' : 'System');
    const action = data.action || 'event';
    const actorName = userMap[data.performedBy] || data.memberName || data.performedBy || 'System';
    const subject = data.expenseDescription
        ? `"${data.expenseDescription}"`
        : data.memberName
            ? data.memberName
            : '';

    return {
        id: `audit-${roomId || 'global'}-${dId}`,
        type: 'audit_log',
        auditAction: String(action).toLowerCase(),
        expenseId: data.expenseId || null,
        expenseDescription: data.expenseDescription || '',
        actionTag: action.toUpperCase(),
        actionTone: getActionTone(action),
        timestamp: toDate(data.timestamp) || toDate(data.clientTimestamp),
        userName: actorName,
        userId: data.performedBy || data.memberId || null,
        roomName,
        roomId: roomId || null,
        description: subject ? `${action} ${subject}` : `recorded ${action}`,
        detailChips: formatDetailChips(data.changes),
    };
}

function buildSubcolItems(rooms, userMap, { expensesList, tasksList, chatsList, paymentsList, pExpList, udharList, billsList }) {
    const items = [];

    (expensesList || []).forEach(({ parentId: roomId, id, data }) => {
        items.push({
            id: `exp-${roomId}-${id}`,
            rawExpenseId: id,
            rawExpenseDesc: data.description || '',
            type: 'expense',
            actionTag: 'EXPENSE',
            actionTone: 'ok',
            timestamp: toDate(data.createdAt),
            userName: userMap[data.paidBy] || 'Someone',
            userId: data.paidBy || null,
            roomName: rooms[roomId]?.name || 'Unnamed Room',
            roomId,
            amount: data.amount,
            category: data.category || null,
            description: `added "${data.description || 'Untitled'}"`,
        });
    });

    (tasksList || []).forEach(({ parentId: roomId, id, data }) => {
        items.push({
            id: `task-${roomId}-${id}`,
            type: 'task_created',
            actionTag: data.isCompleted || data.status === 'completed' ? 'DONE' : 'TASK',
            actionTone: data.isCompleted || data.status === 'completed' ? 'ok' : 'neutral',
            timestamp: toDate(data.createdAt),
            userName: userMap[data.createdBy] || 'Someone',
            userId: data.createdBy || null,
            roomName: rooms[roomId]?.name || 'Unnamed Room',
            roomId,
            description: `task "${data.title || 'Untitled'}"`,
        });
    });

    (chatsList || []).forEach(({ parentId: roomId, id, data }) => {
        const preview = data.type === 'image' ? '📷 Image'
            : data.type === 'file' ? '📎 File'
                : (data.text || data.message || '');
        items.push({
            id: `msg-${roomId}-${id}`,
            type: 'message',
            actionTag: 'CHAT',
            actionTone: 'neutral',
            timestamp: toDate(data.timestamp) || toDate(data.createdAt),
            userName: data.senderName || userMap[data.senderId] || 'Someone',
            userId: data.senderId || null,
            roomName: rooms[roomId]?.name || 'Unnamed Room',
            roomId,
            description: 'sent a room message',
            previewText: preview ? String(preview).slice(0, 260) : '',
        });
    });

    (paymentsList || []).forEach(({ parentId: roomId, id, data }) => {
        items.push({
            id: `pay-${roomId}-${id}`,
            type: 'payment',
            actionTag: 'SETTLED',
            actionTone: 'ok',
            timestamp: toDate(data.createdAt),
            userName: userMap[data.payerId] || 'Someone',
            userId: data.payerId || null,
            roomName: rooms[roomId]?.name || 'Unnamed Room',
            roomId,
            amount: data.amount,
            description: `settled with ${userMap[data.receiverId] || 'a member'}`,
        });
    });

    (pExpList || []).forEach(({ parentId: uid, id, data }) => {
        items.push({
            id: `pexp-${uid}-${id}`,
            type: 'personal_finance',
            actionTag: 'PERSONAL',
            actionTone: 'neutral',
            timestamp: toDate(data.createdAt) || toDate(data.date),
            userName: userMap[uid] || 'User',
            userId: uid || null,
            roomName: 'Personal Tracker',
            roomId: null,
            amount: data.amount,
            category: data.category || null,
            description: `logged "${data.description || data.title || 'Expense'}"`,
        });
    });

    (udharList || []).forEach(({ parentId: uid, id, data }) => {
        items.push({
            id: `udhar-${uid}-${id}`,
            type: 'personal_finance',
            actionTag: 'UDHAR',
            actionTone: 'warn',
            timestamp: toDate(data.createdAt) || toDate(data.date),
            userName: userMap[uid] || 'User',
            userId: uid || null,
            roomName: 'Udhar / Lending',
            roomId: null,
            amount: data.amount,
            category: data.type || 'UDHAR',
            description: `recorded udhar with ${data.personName || 'contact'}`,
        });
    });

    (billsList || []).forEach(({ parentId: uid, id, data }) => {
        items.push({
            id: `bill-${uid}-${id}`,
            type: 'personal_finance',
            actionTag: 'BILL',
            actionTone: 'neutral',
            timestamp: toDate(data.createdAt),
            userName: userMap[uid] || 'User',
            userId: uid || null,
            roomName: 'Fixed Bills',
            roomId: null,
            amount: data.amount,
            description: `added bill "${data.title || data.name || 'Bill'}"`,
        });
    });

    return items;
}

async function fetchGlobalActivity({ force = false } = {}) {
    const [roomsEntry, usersEntry] = await Promise.all([
        loadRoomsList({ force }),
        loadUsersList({ force }),
    ]);

    const rooms = {};
    const roomsList = [...roomsEntry.data].sort(
        (a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0)
    );
    roomsList.forEach(r => { rooms[r.id] = r; });

    const userMap = {};
    usersEntry.data.forEach(u => {
        userMap[u.id] = u.displayName || u.email || u.phoneNumber || 'Unknown User';
    });

    const base = [];

    // Room creations + member joins
    roomsList.forEach(room => {
        const isTrip = room.settings?.isTrip === true;
        base.push({
            id: `room-${room.id}`,
            type: isTrip ? 'trip_created' : 'room_created',
            actionTag: isTrip ? 'TRIP' : 'ROOM',
            actionTone: 'ok',
            timestamp: room.createdAt || null,
            userName: userMap[room.createdBy] || 'Someone',
            userId: room.createdBy || null,
            roomName: room.name || 'Unnamed Room',
            roomId: room.id,
            description: isTrip ? `created trip "${room.name || 'Unnamed Trip'}"` : `created room "${room.name || 'Unnamed Room'}"`,
        });

        (room.members || []).forEach(uid => {
            if (uid === room.createdBy) return;
            base.push({
                id: `member-${room.id}-${uid}`,
                type: 'member_joined',
                actionTag: 'JOINED',
                actionTone: 'neutral',
                timestamp: room.createdAt || null,
                userName: userMap[uid] || 'Someone',
                userId: uid,
                roomName: room.name || 'Unnamed Room',
                roomId: room.id,
                description: `joined "${room.name || 'Unnamed Room'}"`,
            });
        });
    });

    // Global collectionGroup queries (1 fast query per collection across ALL rooms & users!)
    let usedFallback = false;
    const readGroup = async (subcol) => {
        try {
            const snap = await getDocs(collectionGroup(db, subcol));
            return snap.docs.map(d => ({
                parentId: d.ref.parent?.parent?.id || '',
                id: d.id,
                data: d.data(),
            }));
        } catch (err) {
            if (isPermissionError(err)) usedFallback = true;
            return null;
        }
    };

    const [
        auditSnap,
        adminLogsSnap,
        poolSnap,
        marketSnap,
        aiCatsSnap,
        expGroup,
        taskGroup,
        payGroup,
        chatGroup,
        pExpGroup,
        udharGroup,
        billGroup,
    ] = await Promise.all([
        getDocs(query(collectionGroup(db, 'auditLog'), orderBy('timestamp', 'desc'), limit(200)))
            .then(s => s.docs)
            .catch(() => getDocs(collectionGroup(db, 'auditLog')).then(s => s.docs).catch(() => [])),
        getDocs(query(collection(db, 'admin_audit_logs'), orderBy('createdAt', 'desc'), limit(50)))
            .then(s => s.docs)
            .catch(() => []),
        getDocs(query(collection(db, 'community_pool_messages'), orderBy('createdAt', 'desc'), limit(60)))
            .then(s => s.docs)
            .catch(() => getDocs(query(collection(db, 'community_pool_messages'), limit(60))).then(s => s.docs).catch(() => [])),
        getDocs(query(collection(db, 'community_market_items'), limit(50)))
            .then(s => s.docs)
            .catch(() => []),
        getDocs(collection(db, 'product_categories'))
            .then(s => s.docs)
            .catch(() => []),
        readGroup('expenses'),
        readGroup('tasks'),
        readGroup('payments'),
        readGroup('chats'),
        readGroup('personal_expenses'),
        readGroup('udhar_transactions'),
        readGroup('fixed_bills'),
    ]);

    // Build global AI-learned category lookup from `product_categories` (1 read)
    const aiCatMap = new Map();
    aiCatsSnap.forEach(d => {
        const data = d.data();
        const key = String(data.name || d.id || '').trim().toLowerCase().replace(/\s+/g, ' ');
        if (!key) return;
        aiCatMap.set(key, {
            category: data.category || '',
            source: data.source || 'ai',
            updatedAt: toDate(data.updatedAt),
        });
    });

    const resolveAiTag = (desc, eventTime) => {
        const key = String(desc || '').trim().toLowerCase().replace(/\s+/g, ' ');
        if (!key) return null;
        const hit = aiCatMap.get(key);
        if (!hit) {
            return {
                label: 'No AI',
                tone: 'local',
                hint: 'Not in product_categories (used built-in keywords, room override, or manual selection)',
            };
        }
        const aiMs = hit.updatedAt?.getTime?.();
        const evMs = eventTime?.getTime?.();
        if (aiMs && evMs && Math.abs(evMs - aiMs) <= 2 * 60 * 1000) {
            return {
                label: 'AI API',
                tone: 'ai-api',
                hint: `Inferred live Gemini call (saved "${key}" → ${hit.category} around this time)`,
            };
        }
        if (aiMs && evMs && aiMs < evMs) {
            return {
                label: 'AI Cache',
                tone: 'ai-cache',
                hint: `Reused global AI cache ("${key}" → ${hit.category}, saved earlier — 0 API call)`,
            };
        }
        return {
            label: 'AI Learned',
            tone: 'ai-api',
            hint: `Saved in global product_categories ("${key}" → ${hit.category})`,
        };
    };

    auditSnap.forEach(d => {
        base.push(mapAuditDoc(d.id, d.ref.parent?.parent?.id || null, d.data(), rooms, userMap));
    });

    adminLogsSnap.forEach(d => {
        const data = d.data();
        base.push({
            id: `admin-${d.id}`,
            type: 'audit_log',
            actionTag: 'ADMIN',
            actionTone: 'warn',
            timestamp: toDate(data.createdAt),
            userName: userMap[data.actor] || data.actor || 'Admin',
            userId: data.actor || null,
            roomName: 'Admin Panel',
            roomId: null,
            description: `executed ${data.action || 'admin action'}`,
            previewText: data.details ? JSON.stringify(data.details) : '',
        });
    });

    poolSnap.forEach(d => {
        const data = d.data();
        base.push({
            id: `pool-${d.id}`,
            type: 'community_post',
            actionTag: 'POOL',
            actionTone: 'neutral',
            timestamp: toDate(data.createdAt),
            userName: data.senderName || userMap[data.senderUid] || 'Member',
            userId: data.senderUid || null,
            roomName: 'Community Pool',
            roomId: null,
            description: 'posted in Community Pool',
            previewText: String(data.text || '').slice(0, 220),
        });
    });

    marketSnap.forEach(d => {
        const data = d.data();
        base.push({
            id: `mkt-${d.id}`,
            type: 'market_item',
            actionTag: 'MARKET',
            actionTone: 'ok',
            timestamp: toDate(data.createdAt),
            userName: data.sellerName || userMap[data.sellerUid] || 'Seller',
            userId: data.sellerUid || null,
            roomName: data.city || 'Marketplace',
            roomId: null,
            amount: data.price,
            description: `listed "${data.title || 'Item'}"`,
        });
    });

    // If any collectionGroup returned permission-denied, fall back cleanly to recent rooms batch
    const fallbackRoomIds = roomsList.slice(0, FALLBACK_ROOMS_BATCH).map(r => r.id);
    const fallbackUserIds = usersEntry.data.slice(0, 25).map(u => u.id);

    const [
        expensesList,
        tasksList,
        paymentsList,
        chatsList,
        pExpList,
        udharList,
        billsList,
    ] = await Promise.all([
        expGroup ?? fetchSubcollectionAcrossDocs('rooms', fallbackRoomIds, 'expenses', 20, SUBCOL_LIMIT),
        taskGroup ?? fetchSubcollectionAcrossDocs('rooms', fallbackRoomIds, 'tasks', 20, SUBCOL_LIMIT),
        payGroup ?? fetchSubcollectionAcrossDocs('rooms', fallbackRoomIds, 'payments', 20, SUBCOL_LIMIT),
        chatGroup ?? fetchSubcollectionAcrossDocs('rooms', fallbackRoomIds, 'chats', 20, SUBCOL_LIMIT),
        pExpGroup ?? fetchSubcollectionAcrossDocs('users', fallbackUserIds, 'personal_expenses', 25, 20),
        udharGroup ?? fetchSubcollectionAcrossDocs('users', fallbackUserIds, 'udhar_transactions', 25, 20),
        billGroup ?? fetchSubcollectionAcrossDocs('users', fallbackUserIds, 'fixed_bills', 25, 20),
    ]);

    const subItems = buildSubcolItems(rooms, userMap, {
        expensesList,
        tasksList,
        paymentsList,
        chatsList,
        pExpList,
        udharList,
        billsList,
    });

    // Deduplicate: when an expense already has a matching `created` auditLog entry,
    // keep the richer audit entry (enriched with ₹amount & category) and drop the duplicate.
    const auditByExpId = new Map();
    const auditByFuzzy = new Map();
    base.forEach(item => {
        if (item.type !== 'audit_log') return;
        const act = item.auditAction || '';
        if (act !== 'created' && act !== 'create' && act !== 'added' && act !== 'add') return;
        if (item.expenseId) {
            auditByExpId.set(`${item.roomId}|${item.expenseId}`, item);
        }
        if (item.expenseDescription && item.timestamp) {
            const descKey = item.expenseDescription.trim().toLowerCase();
            auditByFuzzy.set(`${item.roomId}|${descKey}|${Math.floor(item.timestamp.getTime() / 120000)}`, item);
        }
    });

    const dedupedSubItems = subItems.filter(item => {
        if (item.type !== 'expense') return true;
        const exactMatch = auditByExpId.get(`${item.roomId}|${item.rawExpenseId}`);
        let fuzzyMatch = null;
        if (!exactMatch && item.rawExpenseDesc && item.timestamp) {
            const descKey = item.rawExpenseDesc.trim().toLowerCase();
            const bucket = Math.floor(item.timestamp.getTime() / 120000);
            fuzzyMatch =
                auditByFuzzy.get(`${item.roomId}|${descKey}|${bucket}`) ||
                auditByFuzzy.get(`${item.roomId}|${descKey}|${bucket - 1}`) ||
                auditByFuzzy.get(`${item.roomId}|${descKey}|${bucket + 1}`);
        }
        const matched = exactMatch || fuzzyMatch;
        if (matched) {
            if (matched.amount == null && item.amount != null) matched.amount = item.amount;
            if (!matched.category && item.category) matched.category = item.category;
            return false; // drop duplicate expense row
        }
        return true;
    });

    const all = [...base, ...dedupedSubItems];

    // Tag expenses (and created/updated expense audit logs) with inferred AI category source
    all.forEach(item => {
        if (item.type === 'expense') {
            item.aiTag = resolveAiTag(item.rawExpenseDesc, item.timestamp);
        } else if (item.type === 'audit_log' && item.expenseDescription) {
            const act = item.auditAction || '';
            if (act === 'created' || act === 'create' || act === 'added' || act === 'add') {
                item.aiTag = resolveAiTag(item.expenseDescription, item.timestamp);
            }
        }
    });

    all.sort((a, b) => (b.timestamp?.getTime?.() || 0) - (a.timestamp?.getTime?.() || 0));

    return {
        items: all,
        totalRooms: roomsList.length,
        usedFallback,
    };
}

export default function ActivityPage() {
    const navigate = useNavigate();
    const [initial] = useState(() => getCache(CACHE_KEY, CACHE_TTL_MS));

    const [items, setItems] = useState(initial?.data?.items || []);
    const [totalRooms, setTotalRooms] = useState(initial?.data?.totalRooms || 0);
    const [usedFallback, setUsedFallback] = useState(Boolean(initial?.data?.usedFallback));
    const [lastUpdated, setLastUpdated] = useState(initial?.timestamp || null);
    const [loadTimeMs, setLoadTimeMs] = useState(initial?.loadTimeMs || null);

    const [loading, setLoading] = useState(!initial);
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState(null);

    const [timeframe, setTimeframe] = useState('7d');
    const [filter, setFilter] = useState('all');
    const [aiFilter, setAiFilter] = useState('all');
    const [searchQuery, setSearchQuery] = useState('');
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(25);
    const [expandedIds, setExpandedIds] = useState({});

    // Custom calendar popover state (Year / Month / Date Range)
    const [customOpen, setCustomOpen] = useState(false);
    const [customMode, setCustomMode] = useState('month'); // 'year' | 'month' | 'range'
    const [customYear, setCustomYear] = useState(() => new Date().getFullYear());
    const [customMonth, setCustomMonth] = useState(() => new Date().getMonth());
    const [rangeFrom, setRangeFrom] = useState(() => format(subDays(new Date(), 7), 'yyyy-MM-dd'));
    const [rangeTo, setRangeTo] = useState(() => format(new Date(), 'yyyy-MM-dd'));
    const [appliedCustom, setAppliedCustom] = useState(null);
    const customWrapRef = useRef(null);

    const mountedRef = useRef(true);
    const hasDataRef = useRef(Boolean(initial));
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    // Close custom calendar on outside click or Escape
    useEffect(() => {
        if (!customOpen) return;
        const onClick = (e) => {
            if (customWrapRef.current && !customWrapRef.current.contains(e.target)) {
                setCustomOpen(false);
            }
        };
        const onKey = (e) => {
            if (e.key === 'Escape') setCustomOpen(false);
        };
        document.addEventListener('mousedown', onClick);
        window.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onClick);
            window.removeEventListener('keydown', onKey);
        };
    }, [customOpen]);

    const loadFeed = useCallback(async ({ force = false } = {}) => {
        if (!force) {
            const hit = getCache(CACHE_KEY, CACHE_TTL_MS);
            if (hit) {
                setItems(hit.data.items);
                setTotalRooms(hit.data.totalRooms);
                setUsedFallback(hit.data.usedFallback);
                setLastUpdated(hit.timestamp);
                setLoadTimeMs(hit.loadTimeMs);
                setLoading(false);
                return;
            }
        } else {
            clearCache(CACHE_KEY);
        }

        const t0 = performance.now();
        setError(null);
        if (force || hasDataRef.current) setRefreshing(true);
        else setLoading(true);

        try {
            const data = await fetchGlobalActivity({ force });
            if (!mountedRef.current) return;
            const elapsed = Math.round(performance.now() - t0);
            const entry = setCache(CACHE_KEY, data, { loadTimeMs: elapsed });
            hasDataRef.current = true;
            setItems(data.items);
            setTotalRooms(data.totalRooms);
            setUsedFallback(data.usedFallback);
            setLastUpdated(entry.timestamp);
            setLoadTimeMs(elapsed);
        } catch (err) {
            console.error('Failed to load activity feed:', err);
            if (!mountedRef.current) return;
            setError(err?.message || 'Unable to load activity feed.');
        } finally {
            if (mountedRef.current) {
                setLoading(false);
                setRefreshing(false);
            }
        }
    }, []);

    useEffect(() => {
        if (initial) return;
        const timer = setTimeout(() => { void loadFeed({ force: false }); }, 0);
        return () => clearTimeout(timer);
    }, [initial, loadFeed]);

    // Derive available years dynamically from real activity data + current year
    const availableYears = useMemo(() => {
        const currentY = new Date().getFullYear();
        const ys = new Set([currentY, currentY - 1]);
        items.forEach(a => {
            if (a.timestamp) ys.add(a.timestamp.getFullYear());
        });
        return [...ys].sort((a, b) => b - a);
    }, [items]);

    // Filter by calendar timeframe first so KPIs & category counts reflect selected window!
    const timeFiltered = useMemo(() => {
        if (timeframe === 'all') return items;
        const now = new Date();
        if (timeframe === 'today') {
            return items.filter(a => a.timestamp && isToday(a.timestamp));
        }
        if (timeframe === 'yesterday') {
            return items.filter(a => a.timestamp && isYesterday(a.timestamp));
        }
        if (timeframe === 'custom' && appliedCustom) {
            const { start, end } = appliedCustom;
            return items.filter(a => {
                if (!a.timestamp) return false;
                if (start && isBefore(a.timestamp, start)) return false;
                if (end && isAfter(a.timestamp, end)) return false;
                return true;
            });
        }
        const cutoff = timeframe === '7d' ? subDays(now, 7)
            : timeframe === 'month' ? startOfMonth(now)
                : subMonths(now, 6);
        return items.filter(a => a.timestamp && (isAfter(a.timestamp, cutoff) || a.timestamp.getTime() === cutoff.getTime()));
    }, [items, timeframe, appliedCustom]);

    const activeTimeLabel = useMemo(() => {
        if (timeframe === 'custom' && appliedCustom) return appliedCustom.label;
        return TIMEFRAMES.find(t => t.id === timeframe)?.label || 'All';
    }, [timeframe, appliedCustom]);

    const applyCustomYear = (year) => {
        const baseDate = new Date(year, 0, 1);
        setCustomYear(year);
        setAppliedCustom({
            mode: 'year',
            label: String(year),
            start: startOfYear(baseDate),
            end: endOfYear(baseDate),
        });
        setTimeframe('custom');
        setPage(1);
        setCustomOpen(false);
    };

    const applyCustomMonth = (year, monthIdx) => {
        const baseDate = new Date(year, monthIdx, 1);
        setCustomYear(year);
        setCustomMonth(monthIdx);
        setAppliedCustom({
            mode: 'month',
            label: `${MONTH_NAMES[monthIdx]} ${year}`,
            start: startOfMonth(baseDate),
            end: endOfMonth(baseDate),
        });
        setTimeframe('custom');
        setPage(1);
        setCustomOpen(false);
    };

    const applyCustomRange = () => {
        const s = rangeFrom ? startOfDay(new Date(`${rangeFrom}T00:00:00`)) : null;
        const e = rangeTo ? endOfDay(new Date(`${rangeTo}T00:00:00`)) : null;
        if (!s && !e) return;
        const label = s && e
            ? `${format(s, 'MMM d')} – ${format(e, 'MMM d, yy')}`
            : s
                ? `From ${format(s, 'MMM d, yy')}`
                : `Until ${format(e, 'MMM d, yy')}`;
        setAppliedCustom({
            mode: 'range',
            label,
            start: s && e && s > e ? e : s,
            end: s && e && s > e ? s : e,
        });
        setTimeframe('custom');
        setPage(1);
        setCustomOpen(false);
    };

    const insights = useMemo(() => {
        const users = new Set();
        const activeRooms = new Set();
        let editsDeletes = 0;
        let aiApi = 0;
        let aiCache = 0;
        let noAi = 0;
        timeFiltered.forEach(a => {
            if (a.userId) users.add(a.userId);
            if (a.roomId) activeRooms.add(a.roomId);
            if (a.actionTone === 'danger' || a.actionTone === 'warn') editsDeletes++;
            if (a.aiTag?.tone === 'ai-api') aiApi++;
            else if (a.aiTag?.tone === 'ai-cache') aiCache++;
            else if (a.aiTag?.tone === 'local') noAi++;
        });
        return {
            total: timeFiltered.length,
            activeUsers: users.size,
            activeRooms: activeRooms.size,
            editsDeletes,
            aiApi,
            aiCache,
            noAi,
            aiTotal: aiApi + aiCache + noAi,
        };
    }, [timeFiltered]);

    const typeCounts = useMemo(() => {
        const c = { all: timeFiltered.length };
        timeFiltered.forEach(a => { c[a.type] = (c[a.type] || 0) + 1; });
        return c;
    }, [timeFiltered]);

    const filtered = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return timeFiltered.filter(a => {
            if (filter !== 'all' && a.type !== filter) return false;
            if (aiFilter !== 'all' && a.aiTag?.tone !== aiFilter) return false;
            if (!q) return true;
            return (
                (a.userName || '').toLowerCase().includes(q) ||
                (a.roomName || '').toLowerCase().includes(q) ||
                (a.description || '').toLowerCase().includes(q) ||
                (a.actionTag || '').toLowerCase().includes(q) ||
                (a.previewText || '').toLowerCase().includes(q) ||
                (a.category || '').toLowerCase().includes(q)
            );
        });
    }, [timeFiltered, filter, aiFilter, searchQuery]);

    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    const safePage = Math.min(page, totalPages);
    const visible = useMemo(() => {
        const start = (safePage - 1) * pageSize;
        return filtered.slice(start, start + pageSize);
    }, [filtered, safePage, pageSize]);

    const grouped = useMemo(() => {
        const groups = [];
        let cur = null;
        visible.forEach(item => {
            const label = !item.timestamp
                ? 'Unknown Date'
                : isToday(item.timestamp)
                    ? `Today · ${format(item.timestamp, 'MMM d')}`
                    : isYesterday(item.timestamp)
                        ? `Yesterday · ${format(item.timestamp, 'MMM d')}`
                        : format(item.timestamp, 'EEEE, MMM d, yyyy');
            if (!cur || cur.label !== label) {
                cur = { label, items: [] };
                groups.push(cur);
            }
            cur.items.push(item);
        });
        return groups;
    }, [visible]);

    const toggleExpand = (id) => {
        setExpandedIds(prev => ({ ...prev, [id]: !prev[id] }));
    };

    const handleExport = () => {
        downloadCsv(
            `oneroom-activity-${timeframe}-${format(new Date(), 'yyyy-MM-dd')}.csv`,
            ['Timestamp', 'Type', 'Action', 'User', 'Room', 'Amount', 'Description', 'Details'],
            filtered.map(a => [
                a.timestamp ? format(a.timestamp, 'yyyy-MM-dd HH:mm:ss') : '',
                a.type,
                a.actionTag || '',
                a.userName || '',
                a.roomName || '',
                a.amount != null ? Number(a.amount) : '',
                a.description || '',
                a.detailChips?.length
                    ? a.detailChips.map(c => `${c.key}: ${c.value}`).join(' | ')
                    : (a.previewText || ''),
            ])
        );
    };

    return (
        <div className="activity-page animate-fade-in">
            {/* Header */}
            <div className="act-header">
                <div>
                    <h1 className="page-title">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="22,12 18,12 15,21 9,3 6,12 2,12"/></svg>
                        Activity &amp; Logs
                    </h1>
                    <p className="page-subtitle">
                        Live user interactions across {totalRooms ? `all ${totalRooms} rooms & users` : 'your app'}
                        {lastUpdated && (
                            <span className="ap-sync-meta">
                                {' '}· Synced {compactTime(new Date(lastUpdated))}
                                {loadTimeMs !== null ? ` (${(loadTimeMs / 1000).toFixed(1)}s)` : ''}
                            </span>
                        )}
                    </p>
                </div>

                <div className="act-header-controls">
                    <div className="act-range-group" role="tablist" aria-label="Timeframe">
                        {TIMEFRAMES.map(tf => (
                            <button
                                key={tf.id}
                                type="button"
                                role="tab"
                                aria-selected={timeframe === tf.id}
                                className={`act-range-btn ${timeframe === tf.id ? 'is-active' : ''}`}
                                onClick={() => { setTimeframe(tf.id); setCustomOpen(false); setPage(1); }}
                            >
                                {tf.label}
                            </button>
                        ))}

                        <div className="act-custom-wrap" ref={customWrapRef}>
                            <button
                                type="button"
                                role="tab"
                                aria-selected={timeframe === 'custom'}
                                aria-expanded={customOpen}
                                className={`act-range-btn act-custom-trigger ${timeframe === 'custom' ? 'is-active' : ''}`}
                                onClick={() => setCustomOpen(o => !o)}
                            >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="4" width="18" height="18" rx="3"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
                                {timeframe === 'custom' && appliedCustom ? appliedCustom.label : 'Custom'}
                            </button>

                            {customOpen && (
                                <div className="act-custom-popover" role="dialog" aria-label="Custom date filter">
                                    <div className="act-cp-modes">
                                        {['year', 'month', 'range'].map(m => (
                                            <button
                                                key={m}
                                                type="button"
                                                className={`act-cp-mode ${customMode === m ? 'is-active' : ''}`}
                                                onClick={() => setCustomMode(m)}
                                            >
                                                {m === 'year' ? 'Year' : m === 'month' ? 'Month' : 'Date Range'}
                                            </button>
                                        ))}
                                    </div>

                                    {customMode === 'year' && (
                                        <div className="act-cp-years">
                                            {availableYears.map(y => (
                                                <button
                                                    key={y}
                                                    type="button"
                                                    className={`act-cp-cell ${timeframe === 'custom' && appliedCustom?.mode === 'year' && customYear === y ? 'is-picked' : ''}`}
                                                    onClick={() => applyCustomYear(y)}
                                                >
                                                    {y}
                                                </button>
                                            ))}
                                        </div>
                                    )}

                                    {customMode === 'month' && (
                                        <div className="act-cp-month-wrap">
                                            <div className="act-cp-year-row">
                                                {availableYears.map(y => (
                                                    <button
                                                        key={y}
                                                        type="button"
                                                        className={`act-cp-year-pill ${customYear === y ? 'is-picked' : ''}`}
                                                        onClick={() => setCustomYear(y)}
                                                    >
                                                        {y}
                                                    </button>
                                                ))}
                                            </div>
                                            <div className="act-cp-months">
                                                {MONTH_NAMES.map((mName, idx) => (
                                                    <button
                                                        key={mName}
                                                        type="button"
                                                        className={`act-cp-cell ${timeframe === 'custom' && appliedCustom?.mode === 'month' && customYear === appliedCustom?.start?.getFullYear() && customMonth === idx ? 'is-picked' : ''}`}
                                                        onClick={() => applyCustomMonth(customYear, idx)}
                                                    >
                                                        {mName}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    )}

                                    {customMode === 'range' && (
                                        <div className="act-cp-range">
                                            <label className="act-cp-field">
                                                <span>From</span>
                                                <input
                                                    type="date"
                                                    value={rangeFrom}
                                                    onChange={e => setRangeFrom(e.target.value)}
                                                />
                                            </label>
                                            <label className="act-cp-field">
                                                <span>To</span>
                                                <input
                                                    type="date"
                                                    value={rangeTo}
                                                    onChange={e => setRangeTo(e.target.value)}
                                                />
                                            </label>
                                            <button
                                                type="button"
                                                className="act-cp-apply"
                                                onClick={applyCustomRange}
                                            >
                                                Apply Range
                                            </button>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                    <button type="button" className="ap-btn" onClick={handleExport} disabled={filtered.length === 0}>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                        CSV
                    </button>
                    <button
                        type="button"
                        className={`ap-btn ap-btn-primary ${refreshing ? 'is-busy' : ''}`}
                        onClick={() => loadFeed({ force: true })}
                        disabled={refreshing}
                    >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/></svg>
                        {refreshing ? 'Syncing…' : 'Refresh'}
                    </button>
                </div>
            </div>

            {error && (
                <div className="ap-banner-error">
                    <span>{error}</span>
                    <button type="button" onClick={() => loadFeed({ force: true })}>Retry</button>
                </div>
            )}

            {usedFallback && !loading && (
                <div className="act-banner-info">
                    Showing fallback recent rooms — deploy updated <code>firestore.rules</code> to stream interactions across all {totalRooms} rooms.
                </div>
            )}

            {/* Real Engagement Summary Strip */}
            <div className="act-kpi-grid">
                <div className="act-kpi-card">
                    <span className="act-kpi-label">Active Users ({activeTimeLabel})</span>
                    <span className="act-kpi-value">{loading ? '—' : insights.activeUsers.toLocaleString('en-IN')}</span>
                </div>
                <div className="act-kpi-card">
                    <span className="act-kpi-label">Active Rooms ({activeTimeLabel})</span>
                    <span className="act-kpi-value">{loading ? '—' : insights.activeRooms.toLocaleString('en-IN')}</span>
                </div>
                <div className="act-kpi-card">
                    <span className="act-kpi-label">Total Interactions</span>
                    <span className="act-kpi-value">{loading ? '—' : insights.total.toLocaleString('en-IN')}</span>
                </div>
                <div className="act-kpi-card">
                    <span className="act-kpi-label">Edits &amp; Deletes</span>
                    <span className="act-kpi-value is-warn">{loading ? '—' : insights.editsDeletes.toLocaleString('en-IN')}</span>
                </div>
                <div className="act-kpi-card act-kpi-ai">
                    <span className="act-kpi-label">AI Categories ({loading ? '—' : insights.aiTotal.toLocaleString('en-IN')})</span>
                    {loading ? (
                        <span className="act-kpi-value">—</span>
                    ) : (
                        <div className="act-ai-breakdown">
                            <button
                                type="button"
                                className={`act-ai-stat tone-ai-api ${aiFilter === 'ai-api' ? 'is-selected' : ''}`}
                                onClick={() => { setAiFilter(f => f === 'ai-api' ? 'all' : 'ai-api'); setPage(1); }}
                                title="Filter to expenses inferred as live Gemini API calls"
                            >
                                <strong>{insights.aiApi.toLocaleString('en-IN')}</strong>
                                <span>AI Call</span>
                            </button>
                            <button
                                type="button"
                                className={`act-ai-stat tone-ai-cache ${aiFilter === 'ai-cache' ? 'is-selected' : ''}`}
                                onClick={() => { setAiFilter(f => f === 'ai-cache' ? 'all' : 'ai-cache'); setPage(1); }}
                                title="Filter to expenses using cached AI classifications (0 API calls)"
                            >
                                <strong>{insights.aiCache.toLocaleString('en-IN')}</strong>
                                <span>Cached</span>
                            </button>
                            <button
                                type="button"
                                className={`act-ai-stat tone-local ${aiFilter === 'local' ? 'is-selected' : ''}`}
                                onClick={() => { setAiFilter(f => f === 'local' ? 'all' : 'local'); setPage(1); }}
                                title="Filter to expenses with keyword/override/manual category (0 API calls)"
                            >
                                <strong>{insights.noAi.toLocaleString('en-IN')}</strong>
                                <span>No AI</span>
                            </button>
                        </div>
                    )}
                </div>
            </div>

            {/* Category Filter Pills */}
            <div className="act-filters-bar">
                <button
                    type="button"
                    className={`filter-tab ${filter === 'all' && aiFilter === 'all' ? 'filter-active' : ''}`}
                    onClick={() => { setFilter('all'); setAiFilter('all'); setPage(1); }}
                >
                    All <span className="act-pill-count">{typeCounts.all || 0}</span>
                </button>
                {Object.entries(ACTIVITY_TYPES).map(([key, meta]) => {
                    const cnt = typeCounts[key] || 0;
                    if (cnt === 0 && filter !== key) return null;
                    return (
                        <button
                            key={key}
                            type="button"
                            className={`filter-tab ${filter === key ? 'filter-active' : ''}`}
                            onClick={() => { setFilter(filter === key ? 'all' : key); setPage(1); }}
                        >
                            <span className="act-type-dot" style={{ background: meta.color }} />
                            {meta.label}
                            <span className="act-pill-count">{cnt}</span>
                        </button>
                    );
                })}
            </div>

            {/* Search */}
            <div className="act-search-row">
                <div className="search-wrap act-search">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                    <input
                        type="text"
                        placeholder="Search user, room, expense, message, or action..."
                        value={searchQuery}
                        onChange={e => { setSearchQuery(e.target.value); setPage(1); }}
                    />
                    {searchQuery && (
                        <button type="button" className="search-clear" onClick={() => { setSearchQuery(''); setPage(1); }}>✕</button>
                    )}
                </div>
            </div>

            {/* Timeline */}
            {loading ? (
                <div className="ap-skeleton-table">
                    {[1, 2, 3, 4, 5, 6, 7].map(i => <div key={i} className="ap-skeleton-row" style={{ height: 64 }} />)}
                </div>
            ) : filtered.length === 0 ? (
                <div className="empty-state">
                    <h3>No activity in this view</h3>
                    <p>Try expanding the timeframe (e.g. 30D or All) or clearing filters.</p>
                </div>
            ) : (
                <>
                    <div className="act-timeline">
                        {grouped.map(group => (
                            <section key={group.label} className="act-day-group">
                                <div className="act-day-header">{group.label}</div>
                                <div className="act-day-list">
                                    {group.items.map(item => {
                                        const meta = ACTIVITY_TYPES[item.type] || ACTIVITY_TYPES.audit_log;
                                        const hasChips = item.detailChips?.length > 0;
                                        const hasPreview = Boolean(item.previewText);
                                        const isExpanded = Boolean(expandedIds[item.id]);
                                        return (
                                            <article key={item.id} className="act-item">
                                                <span className="act-node" style={{ background: meta.color }} aria-hidden="true" />

                                                <div className="act-item-body">
                                                    <div className="act-item-top">
                                                        <span className={`act-action-badge tone-${item.actionTone || 'neutral'}`}>
                                                            {item.actionTag || meta.label}
                                                        </span>
                                                        <p className="act-headline">
                                                            {item.userId ? (
                                                                <button
                                                                    type="button"
                                                                    className="act-user-link"
                                                                    onClick={() => navigate(`/users/${item.userId}`)}
                                                                >
                                                                    {item.userName}
                                                                </button>
                                                            ) : (
                                                                <strong>{item.userName}</strong>
                                                            )}{' '}
                                                            <span className="act-desc-text">{item.description}</span>
                                                        </p>
                                                        <div className="act-time-wrap">
                                                            <span className="act-time" title={item.timestamp ? format(item.timestamp, 'PPpp') : ''}>
                                                                {compactTime(item.timestamp)}
                                                            </span>
                                                            {item.timestamp && (
                                                                <span className="act-clock">{format(item.timestamp, 'h:mm a')}</span>
                                                            )}
                                                        </div>
                                                    </div>

                                                    <div className="act-meta-row">
                                                        {item.roomId ? (
                                                            <button
                                                                type="button"
                                                                className="act-room-chip is-link"
                                                                onClick={() => navigate(`/rooms/${item.roomId}`)}
                                                            >
                                                                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>
                                                                {item.roomName}
                                                            </button>
                                                        ) : (
                                                            <span className="act-room-chip">{item.roomName}</span>
                                                        )}

                                                        {item.amount != null && (
                                                            <span className="act-amount-chip">
                                                                ₹{Number(item.amount).toLocaleString('en-IN', { maximumFractionDigits: 2 })}
                                                            </span>
                                                        )}

                                                        {item.category && (
                                                            <span className="act-cat-chip">{item.category}</span>
                                                        )}

                                                        {item.aiTag && (
                                                            <span
                                                                className={`act-ai-chip tone-${item.aiTag.tone}`}
                                                                title={item.aiTag.hint}
                                                            >
                                                                {item.aiTag.label}
                                                            </span>
                                                        )}
                                                    </div>

                                                    {hasChips && (
                                                        <div className="act-chips-box">
                                                            {(isExpanded ? item.detailChips : item.detailChips.slice(0, 4)).map(chip => (
                                                                <span key={chip.key} className="act-kv-chip">
                                                                    <span className="act-kv-key">{chip.key}:</span>{' '}
                                                                    <span className="act-kv-val">{chip.value}</span>
                                                                </span>
                                                            ))}
                                                            {item.detailChips.length > 4 && (
                                                                <button
                                                                    type="button"
                                                                    className="act-expand-btn"
                                                                    onClick={() => toggleExpand(item.id)}
                                                                >
                                                                    {isExpanded ? 'Show less' : `+${item.detailChips.length - 4} more`}
                                                                </button>
                                                            )}
                                                        </div>
                                                    )}

                                                    {hasPreview && (
                                                        <div className="act-preview-box">{item.previewText}</div>
                                                    )}
                                                </div>
                                            </article>
                                        );
                                    })}
                                </div>
                            </section>
                        ))}
                    </div>

                    <Pagination
                        totalItems={filtered.length}
                        currentPage={safePage}
                        pageSize={pageSize}
                        onPageChange={setPage}
                        onPageSizeChange={n => { setPageSize(n); setPage(1); }}
                        itemLabel="events"
                    />
                </>
            )}
        </div>
    );
}
