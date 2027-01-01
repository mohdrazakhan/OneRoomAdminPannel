import { useState, useEffect, useCallback, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { doc, getDoc, updateDoc, deleteDoc, addDoc, serverTimestamp, collection, getDocs, arrayRemove } from 'firebase/firestore';
import { db, auth } from '../config/firebase';
import { format, formatDistanceToNow } from 'date-fns';
import './RoomDetailPage.css';

const CATEGORY_ICONS = { Food: '🍔', Groceries: '🛒', Utilities: '💡', Rent: '🏠', Transport: '🚗', Entertainment: '🎬', Cleaning: '🧹', Other: '📝' };

function formatINR(value) {
    const num = Number(value || 0);
    if (!Number.isFinite(num)) return '₹0';
    const hasDecimals = Math.abs(num - Math.round(num)) >= 0.01;
    return `₹${Math.abs(num).toLocaleString('en-IN', {
        minimumFractionDigits: hasDecimals ? 2 : 0,
        maximumFractionDigits: hasDecimals ? 2 : 0,
    })}`;
}

/**
 * Mirrors Flutter BalanceCalculator (lib/models/expense.dart) exactly so
 * Admin Panel balances & simplified transfers match the mobile app 1:1.
 */
function computeRoomSettlements(expenses, payments, memberIds, guests) {
    const balances = {};
    const paid = {};
    const share = {};
    const settledPaid = {};
    const settledReceived = {};

    const ensure = (uid) => {
        if (!uid) return;
        if (balances[uid] === undefined) balances[uid] = 0;
        if (paid[uid] === undefined) paid[uid] = 0;
        if (share[uid] === undefined) share[uid] = 0;
        if (settledPaid[uid] === undefined) settledPaid[uid] = 0;
        if (settledReceived[uid] === undefined) settledReceived[uid] = 0;
    };

    (memberIds || []).forEach(ensure);
    if (guests && typeof guests === 'object') {
        Object.keys(guests).forEach(gid => {
            if (guests[gid]?.isActive !== false) ensure(gid);
        });
    }

    (expenses || []).forEach(exp => {
        const hasMultiPayers = exp.payers && typeof exp.payers === 'object' && Object.keys(exp.payers).length > 0;
        if (hasMultiPayers) {
            Object.entries(exp.payers).forEach(([uid, rawAmt]) => {
                const amt = Number(rawAmt || 0);
                if (!uid || !Number.isFinite(amt)) return;
                ensure(uid);
                balances[uid] += amt;
                paid[uid] += amt;
            });
        } else if (exp.paidBy) {
            const amt = Number(exp.amount || 0);
            if (Number.isFinite(amt)) {
                ensure(exp.paidBy);
                balances[exp.paidBy] += amt;
                paid[exp.paidBy] += amt;
            }
        }

        const splits = exp.splits && typeof exp.splits === 'object' ? exp.splits : {};
        const settledWith = exp.settledWith && typeof exp.settledWith === 'object' ? exp.settledWith : {};
        Object.entries(splits).forEach(([uid, rawAmt]) => {
            const amt = Number(rawAmt || 0);
            if (!uid || !Number.isFinite(amt)) return;
            ensure(uid);
            share[uid] += amt;
            if (settledWith[uid] !== true) {
                balances[uid] -= amt;
            }
        });
    });

    let totalAlreadySettled = 0;
    (payments || []).forEach(p => {
        const amt = Number(p.amount || 0);
        if (!Number.isFinite(amt) || amt <= 0) return;
        totalAlreadySettled += amt;
        if (p.payerId) {
            ensure(p.payerId);
            balances[p.payerId] += amt;
            settledPaid[p.payerId] += amt;
        }
        if (p.receiverId) {
            ensure(p.receiverId);
            balances[p.receiverId] -= amt;
            settledReceived[p.receiverId] += amt;
        }
    });

    // Greedy debt simplification (matches BalanceCalculator.simplifySettlements)
    const creditors = [];
    const debtors = [];
    Object.entries(balances).forEach(([uid, bal]) => {
        if (bal > 0.01) creditors.push({ uid, amount: bal });
        else if (bal < -0.01) debtors.push({ uid, amount: Math.abs(bal) });
    });
    creditors.sort((a, b) => b.amount - a.amount);
    debtors.sort((a, b) => b.amount - a.amount);

    const transfers = [];
    let i = 0;
    let j = 0;
    while (i < creditors.length && j < debtors.length) {
        const c = creditors[i];
        const d = debtors[j];
        const amt = Math.min(c.amount, d.amount);
        if (amt >= 0.01) {
            transfers.push({ from: d.uid, to: c.uid, amount: amt });
        }
        c.amount -= amt;
        d.amount -= amt;
        if (c.amount < 0.01) i++;
        if (d.amount < 0.01) j++;
    }

    const totalPending = transfers.reduce((s, t) => s + t.amount, 0);

    const memberBalances = Object.keys(balances)
        .map(uid => ({
            uid,
            balance: Math.abs(balances[uid]) < 0.01 ? 0 : balances[uid],
            paid: paid[uid] || 0,
            share: share[uid] || 0,
            settledPaid: settledPaid[uid] || 0,
            settledReceived: settledReceived[uid] || 0,
        }))
        .sort((a, b) => b.balance - a.balance || b.paid - a.paid);

    return {
        balances,
        memberBalances,
        transfers,
        totalPending,
        totalAlreadySettled,
        creditorsCount: creditors.length,
        debtorsCount: debtors.length,
    };
}

function MemberAvatar({ name, photoUrl, size = 36 }) {
    const [imgFailed, setImgFailed] = useState(false);
    const initial = name?.[0]?.toUpperCase() || '?';
    const bg = `hsl(${(name?.charCodeAt(0) || 0) * 7}, 52%, 44%)`;
    const showImg = photoUrl && !imgFailed;
    return (
        <div
            className="rd-member-avatar"
            style={{ width: size, height: size, background: showImg ? 'transparent' : bg }}
        >
            {showImg ? (
                <img src={photoUrl} alt="" onError={() => setImgFailed(true)} />
            ) : (
                initial
            )}
        </div>
    );
}

const TrashIcon = () => (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="3,6 5,6 21,6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg>
);

const EditIcon = () => (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
);

export default function RoomDetailPage() {
    const { id } = useParams();
    const navigate = useNavigate();
    const [room, setRoom] = useState(null);
    const [members, setMembers] = useState([]);
    const [expenses, setExpenses] = useState([]);
    const [tasks, setTasks] = useState([]);
    const [chats, setChats] = useState([]);
    const [payments, setPayments] = useState([]);
    const [auditLogs, setAuditLogs] = useState([]);
    const [loading, setLoading] = useState(true);
    const [activeTab, setActiveTab] = useState('members');
    const [userMap, setUserMap] = useState({});
    const [toast, setToast] = useState(null);
    const [confirmDelete, setConfirmDelete] = useState(null); // { type, id, label }
    const [editModal, setEditModal] = useState(null); // { type: 'expense'|'task', data: {...} }
    const [editForm, setEditForm] = useState({});
    const [settleModal, setSettleModal] = useState(null); // { mode: 'single'|'custom'|'all', payerId, receiverId, amount, note }
    const [settling, setSettling] = useState(false);

    const showToast = useCallback((msg, type = 'success') => {
        setToast({ msg, type });
        setTimeout(() => setToast(null), 3000);
    }, []);

    const fetchRoom = useCallback(async () => {
        try {
            const snap = await getDoc(doc(db, 'rooms', id));
            if (!snap.exists()) { setLoading(false); return; }

            const data = { id: snap.id, ...snap.data(), createdAt: snap.data().createdAt?.toDate?.() };
            setRoom(data);

            const uMap = {};
            if (data.members?.length > 0) {
                const memberPromises = data.members.map(async uid => {
                    try {
                        const uSnap = await getDoc(doc(db, 'users', uid));
                        if (uSnap.exists()) {
                            const u = { id: uSnap.id, ...uSnap.data() };
                            uMap[uid] = u.displayName || u.email || 'Unknown';
                            return u;
                        }
                    } catch { /* ignore */ }
                    uMap[uid] = 'Unknown User';
                    return { id: uid, displayName: 'Unknown User' };
                });
                setMembers(await Promise.all(memberPromises));
            }
            setUserMap(uMap);

            const [expSnap, taskSnap, chatSnap, paySnap, auditSnap] = await Promise.all([
                getDocs(collection(db, 'rooms', id, 'expenses')).catch(() => ({ docs: [] })),
                getDocs(collection(db, 'rooms', id, 'tasks')).catch(() => ({ docs: [] })),
                getDocs(collection(db, 'rooms', id, 'chats')).catch(() => ({ docs: [] })),
                getDocs(collection(db, 'rooms', id, 'payments')).catch(() => ({ docs: [] })),
                getDocs(collection(db, 'rooms', id, 'auditLog')).catch(() => ({ docs: [] })),
            ]);

            const expList = expSnap.docs.map(d => ({ id: d.id, ...d.data(), createdAt: d.data().createdAt?.toDate?.() }));
            expList.sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0));
            setExpenses(expList);

            const taskList = taskSnap.docs.map(d => ({ id: d.id, ...d.data(), createdAt: d.data().createdAt?.toDate?.() }));
            taskList.sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0));
            setTasks(taskList);

            const chatList = chatSnap.docs.map(d => ({ id: d.id, ...d.data(), timestamp: d.data().timestamp?.toDate?.() }));
            chatList.sort((a, b) => (b.timestamp?.getTime?.() || 0) - (a.timestamp?.getTime?.() || 0));
            setChats(chatList);

            const payList = paySnap.docs.map(d => ({ id: d.id, ...d.data(), createdAt: d.data().createdAt?.toDate?.() }));
            payList.sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0));
            setPayments(payList);

            const auditList = auditSnap.docs.map(d => ({
                id: d.id,
                ...d.data(),
                ts: d.data().timestamp?.toDate?.() || d.data().clientTimestamp?.toDate?.() || null,
            }));
            auditList.sort((a, b) => (b.ts?.getTime?.() || 0) - (a.ts?.getTime?.() || 0));
            setAuditLogs(auditList);
        } catch (err) {
            console.error('Failed to fetch room:', err);
        } finally {
            setLoading(false);
        }
    }, [id]);

    useEffect(() => {
        const timer = setTimeout(() => { void fetchRoom(); }, 0);
        return () => clearTimeout(timer);
    }, [fetchRoom]);

    const getName = useCallback((uid) => {
        if (!uid) return '—';
        return userMap[uid] || room?.guests?.[uid]?.name || uid.slice(0, 8);
    }, [userMap, room?.guests]);

    const getMemberByUid = useCallback((uid) => {
        return members.find(m => m.id === uid) || null;
    }, [members]);

    const settlementSummary = useMemo(() => {
        if (!room) return null;
        return computeRoomSettlements(expenses, payments, room.members, room.guests);
    }, [room, expenses, payments]);

    // ─── Admin Delete Actions ───
    const handleDeleteExpense = async (expenseId) => {
        try {
            await deleteDoc(doc(db, 'rooms', id, 'expenses', expenseId));
            setExpenses(prev => prev.filter(e => e.id !== expenseId));
            showToast('Expense deleted');
        } catch (err) {
            showToast('Failed: ' + err.message, 'error');
        }
    };

    const handleDeleteTask = async (taskId) => {
        try {
            await deleteDoc(doc(db, 'rooms', id, 'tasks', taskId));
            setTasks(prev => prev.filter(t => t.id !== taskId));
            showToast('Task deleted');
        } catch (err) {
            showToast('Failed: ' + err.message, 'error');
        }
    };

    const handleDeleteMessage = async (msgId) => {
        try {
            await deleteDoc(doc(db, 'rooms', id, 'chats', msgId));
            setChats(prev => prev.filter(c => c.id !== msgId));
            showToast('Message deleted');
        } catch (err) {
            showToast('Failed: ' + err.message, 'error');
        }
    };

    const handleRemoveMember = async (uid) => {
        try {
            await updateDoc(doc(db, 'rooms', id), { members: arrayRemove(uid) });
            setMembers(prev => prev.filter(m => m.id !== uid));
            setRoom(prev => ({ ...prev, members: prev.members.filter(m => m !== uid) }));
            showToast('Member removed');
        } catch (err) {
            showToast('Failed: ' + err.message, 'error');
        }
    };

    const handleDeleteGuest = async (guestId) => {
        try {
            const guestsUpdate = { ...room.guests };
            delete guestsUpdate[guestId];
            await updateDoc(doc(db, 'rooms', id), { guests: guestsUpdate });
            setRoom(prev => ({ ...prev, guests: guestsUpdate }));
            showToast('Guest removed');
        } catch (err) {
            showToast('Failed: ' + err.message, 'error');
        }
    };

    const handleDeletePayment = async (paymentId) => {
        try {
            const target = payments.find(p => p.id === paymentId);
            await deleteDoc(doc(db, 'rooms', id, 'payments', paymentId));
            setPayments(prev => prev.filter(p => p.id !== paymentId));
            const adminUid = auth.currentUser?.uid || '';
            if (adminUid && target) {
                const logData = {
                    action: 'deleted',
                    performedBy: adminUid,
                    timestamp: serverTimestamp(),
                    expenseDescription: `Payment: ${getName(target.payerId)} → ${getName(target.receiverId)}`,
                    changes: { amount: Number(target.amount || 0).toFixed(2), source: 'admin_panel' },
                };
                addDoc(collection(db, 'rooms', id, 'auditLog'), logData)
                    .then(ref => setAuditLogs(prev => [{ id: ref.id, ...logData, ts: new Date() }, ...prev]))
                    .catch(() => {});
            }
            showToast('Settlement payment removed');
        } catch (err) {
            showToast('Failed: ' + err.message, 'error');
        }
    };

    const openSettleTransfer = (tr) => {
        const rounded = Math.round(Number(tr.amount || 0) * 100) / 100;
        setSettleModal({
            mode: 'single',
            payerId: tr.from,
            receiverId: tr.to,
            amount: String(rounded),
            note: 'Settled by Admin',
        });
    };

    const openCustomSettle = () => {
        const allIds = settlementSummary?.memberBalances?.map(m => m.uid) || room?.members || [];
        const defaultPayer = settlementSummary?.transfers?.[0]?.from || allIds[0] || '';
        const defaultReceiver = settlementSummary?.transfers?.[0]?.to || allIds.find(u => u !== defaultPayer) || '';
        const defaultAmt = settlementSummary?.transfers?.[0]?.amount
            ? String(Math.round(settlementSummary.transfers[0].amount * 100) / 100)
            : '';
        setSettleModal({
            mode: 'custom',
            payerId: defaultPayer,
            receiverId: defaultReceiver,
            amount: defaultAmt,
            note: 'Settled by Admin',
        });
    };

    const openSettleAll = () => {
        setSettleModal({
            mode: 'all',
            payerId: '',
            receiverId: '',
            amount: String(Math.round((settlementSummary?.totalPending || 0) * 100) / 100),
            note: 'Settled all by Admin',
        });
    };

    const handleConfirmSettlement = async () => {
        if (!settleModal || settling) return;
        const adminUid = auth.currentUser?.uid;
        if (!adminUid) {
            showToast('Not signed in as admin', 'error');
            return;
        }

        const safeNote = String(settleModal.note || 'Settled by Admin').trim().slice(0, 300) || 'Settled by Admin';
        const itemsToCreate = [];

        if (settleModal.mode === 'all') {
            (settlementSummary?.transfers || []).forEach(tr => {
                const amt = Math.round(Number(tr.amount || 0) * 100) / 100;
                if (tr.from && tr.to && tr.from !== tr.to && amt > 0) {
                    itemsToCreate.push({ payerId: tr.from, receiverId: tr.to, amount: amt });
                }
            });
            if (itemsToCreate.length === 0) {
                setSettleModal(null);
                return;
            }
        } else {
            const amt = Math.round(Number(settleModal.amount) * 100) / 100;
            if (!settleModal.payerId || !settleModal.receiverId) {
                showToast('Please select both payer and receiver', 'error');
                return;
            }
            if (settleModal.payerId === settleModal.receiverId) {
                showToast('Payer and receiver must be different', 'error');
                return;
            }
            if (!Number.isFinite(amt) || amt <= 0 || amt > 10000000) {
                showToast('Enter a valid amount between ₹0.01 and ₹1,00,00,000', 'error');
                return;
            }
            itemsToCreate.push({ payerId: settleModal.payerId, receiverId: settleModal.receiverId, amount: amt });
        }

        setSettling(true);
        try {
            const createdPayments = [];
            const createdLogs = [];

            for (const item of itemsToCreate) {
                const payload = {
                    roomId: id,
                    payerId: item.payerId,
                    receiverId: item.receiverId,
                    amount: item.amount,
                    note: safeNote,
                    createdAt: serverTimestamp(),
                    createdBy: adminUid,
                };
                const payRef = await addDoc(collection(db, 'rooms', id, 'payments'), payload);
                createdPayments.push({
                    id: payRef.id,
                    ...payload,
                    createdAt: new Date(),
                });

                // Best-effort audit log entry matching Flutter schema
                const logData = {
                    action: 'created',
                    performedBy: adminUid,
                    timestamp: serverTimestamp(),
                    expenseDescription: `Payment: ${getName(item.payerId)} → ${getName(item.receiverId)}`,
                    changes: { amount: item.amount.toFixed(2), note: safeNote, source: 'admin_panel' },
                };
                try {
                    const logRef = await addDoc(collection(db, 'rooms', id, 'auditLog'), logData);
                    createdLogs.push({ id: logRef.id, ...logData, ts: new Date() });
                } catch {
                    // Non-fatal if audit rule isn't deployed yet
                }
            }

            setPayments(prev => [...createdPayments.reverse(), ...prev]);
            if (createdLogs.length > 0) {
                setAuditLogs(prev => [...createdLogs.reverse(), ...prev]);
            }
            setSettleModal(null);
            showToast(
                createdPayments.length === 1
                    ? `Settled ${formatINR(createdPayments[0].amount)}`
                    : `Settled ${createdPayments.length} pending transfers`
            );
        } catch (err) {
            const msg = String(err?.message || '');
            if (err?.code === 'permission-denied' || msg.toLowerCase().includes('permissions')) {
                showToast('Permission denied — deploy updated firestore.rules first', 'error');
            } else {
                showToast('Failed to record settlement: ' + msg, 'error');
            }
        } finally {
            setSettling(false);
        }
    };

    const openEditExpense = (e) => {
        setEditForm({ description: e.description || '', amount: e.amount || '', category: e.category || 'Other', notes: e.notes || '' });
        setEditModal({ type: 'expense', id: e.id });
    };

    const openEditTask = (t) => {
        setEditForm({ title: t.title || '', description: t.description || '', frequency: t.frequency || '', isActive: t.isActive !== false });
        setEditModal({ type: 'task', id: t.id });
    };

    const handleSaveEdit = async () => {
        if (!editModal) return;
        try {
            if (editModal.type === 'expense') {
                const updates = { description: editForm.description, amount: Number(editForm.amount) || 0, category: editForm.category, notes: editForm.notes };
                await updateDoc(doc(db, 'rooms', id, 'expenses', editModal.id), updates);
                setExpenses(prev => prev.map(e => e.id === editModal.id ? { ...e, ...updates } : e));
            } else if (editModal.type === 'task') {
                const updates = { title: editForm.title, description: editForm.description, frequency: editForm.frequency, isActive: editForm.isActive };
                await updateDoc(doc(db, 'rooms', id, 'tasks', editModal.id), updates);
                setTasks(prev => prev.map(t => t.id === editModal.id ? { ...t, ...updates } : t));
            }
            setEditModal(null);
            showToast(`${editModal.type === 'expense' ? 'Expense' : 'Task'} updated`);
        } catch (err) {
            showToast('Failed: ' + err.message, 'error');
        }
    };

    const executeConfirm = () => {
        if (!confirmDelete) return;
        const { type, id: itemId } = confirmDelete;
        if (type === 'expense') handleDeleteExpense(itemId);
        else if (type === 'task') handleDeleteTask(itemId);
        else if (type === 'message') handleDeleteMessage(itemId);
        else if (type === 'member') handleRemoveMember(itemId);
        else if (type === 'guest') handleDeleteGuest(itemId);
        else if (type === 'payment') handleDeletePayment(itemId);
        setConfirmDelete(null);
    };

    if (loading) return <div className="dashboard-loading"><div className="loader-ring" /><p>Loading room...</p></div>;
    if (!room) return <div className="detail-not-found"><h2>Room not found</h2><button className="back-btn" onClick={() => navigate('/rooms')}>← Back to Rooms</button></div>;

    const isTrip = room.settings?.isTrip === true;
    const guests = room.guests ? Object.entries(room.guests).filter(([, v]) => v?.isActive !== false) : [];
    const totalExpenseAmount = expenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
    const pendingAmount = settlementSummary?.totalPending || 0;
    const transfersCount = settlementSummary?.transfers?.length || 0;

    const tabs = [
        { key: 'members', label: 'Members', count: members.length },
        { key: 'expenses', label: 'Expenses', count: expenses.length },
        { key: 'payments', label: 'Settlements', count: transfersCount > 0 ? transfersCount : payments.length, highlight: transfersCount > 0 },
        { key: 'tasks', label: 'Tasks', count: tasks.length },
        { key: 'messages', label: 'Messages', count: chats.length },
        { key: 'audit', label: 'Audit Log', count: auditLogs.length },
        ...(guests.length > 0 ? [{ key: 'guests', label: 'Guests', count: guests.length }] : []),
        { key: 'info', label: 'Info', count: null },
    ];

    return (
        <div className="room-detail animate-fade-in">
            {/* Toast */}
            {toast && (
                <div className={`rd-toast rd-toast-${toast.type}`}>
                    {toast.type === 'error' ? '❌' : '✅'} {toast.msg}
                </div>
            )}

            {/* Confirm Delete Modal */}
            {confirmDelete && (
                <div className="rd-modal-overlay" onClick={() => setConfirmDelete(null)}>
                    <div className="rd-modal" onClick={e => e.stopPropagation()}>
                        <h3>Confirm Delete</h3>
                        <p>Are you sure you want to delete <strong>{confirmDelete.label}</strong>?</p>
                        <p className="rd-modal-warn">This action cannot be undone.</p>
                        <div className="rd-modal-actions">
                            <button className="rd-modal-cancel" onClick={() => setConfirmDelete(null)}>Cancel</button>
                            <button className="rd-modal-delete" onClick={executeConfirm}>Delete</button>
                        </div>
                    </div>
                </div>
            )}

            <div className="detail-topbar">
                <button className="back-btn" onClick={() => navigate('/rooms')}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12,19 5,12 12,5"/></svg>
                    Back to Rooms
                </button>
            </div>

            {/* Room header */}
            <div className="rd-header">
                <div className="rd-header-icon">{isTrip ? '✈️' : '🏠'}</div>
                <div className="rd-header-info">
                    <h1 className="rd-title">{room.name || 'Unnamed Room'}</h1>
                    <div className="rd-meta">
                        <span className={`type-badge ${isTrip ? 'type-trip' : 'type-room'}`}>{isTrip ? 'Trip' : 'Room'}</span>
                        {room.joinCode && <span className="join-code">{room.joinCode}</span>}
                        <span className="rd-date">Created {room.createdAt ? formatDistanceToNow(room.createdAt, { addSuffix: true }) : '—'}</span>
                    </div>
                </div>
                <div className="rd-header-stats">
                    <div className="rd-hs"><span className="rd-hs-num">{members.length}</span><span className="rd-hs-lbl">Members</span></div>
                    <div className="rd-hs"><span className="rd-hs-num">{formatINR(totalExpenseAmount)}</span><span className="rd-hs-lbl">Spent</span></div>
                    <button
                        type="button"
                        className="rd-hs rd-hs-clickable"
                        onClick={() => setActiveTab('payments')}
                        title="View who owes whom"
                    >
                        <span className={`rd-hs-num ${pendingAmount > 0.01 ? 'is-pending' : 'is-settled'}`}>
                            {pendingAmount > 0.01 ? formatINR(pendingAmount) : '₹0'}
                        </span>
                        <span className="rd-hs-lbl">{pendingAmount > 0.01 ? 'To Settle' : 'Settled'}</span>
                    </button>
                    <div className="rd-hs"><span className="rd-hs-num">{tasks.length}</span><span className="rd-hs-lbl">Tasks</span></div>
                    <div className="rd-hs"><span className="rd-hs-num">{chats.length}</span><span className="rd-hs-lbl">Chats</span></div>
                </div>
            </div>

            {/* Tabs */}
            <div className="rd-tabs">
                {tabs.map(t => (
                    <button key={t.key} className={`rd-tab ${activeTab === t.key ? 'rd-tab-active' : ''}`} onClick={() => setActiveTab(t.key)}>
                        {t.label}
                        {t.count !== null && (
                            <span className={`rd-tab-count ${t.highlight ? 'is-warn' : ''}`}>{t.count}</span>
                        )}
                    </button>
                ))}
            </div>

            {/* Tab content */}
            <div className="rd-content">
                {activeTab === 'members' && (
                    <div className="rd-members-list">
                        {members.map(m => {
                            const bal = settlementSummary?.balances?.[m.id] || 0;
                            const hasBal = Math.abs(bal) >= 0.01;
                            return (
                                <div key={m.id} className="rd-member">
                                    <div className="rd-member-click" onClick={() => navigate(`/users/${m.id}`)}>
                                        <MemberAvatar name={m.displayName || 'Unknown'} photoUrl={m.photoUrl} />
                                        <div className="rd-member-info">
                                            <span className="rd-member-name">{m.displayName || 'Unknown'}</span>
                                            <span className="rd-member-email">{m.email || m.phoneNumber || '—'}</span>
                                        </div>
                                    </div>
                                    {hasBal ? (
                                        <button
                                            type="button"
                                            className={`rd-bal-pill ${bal > 0 ? 'is-credit' : 'is-debt'}`}
                                            onClick={() => setActiveTab('payments')}
                                            title="Click to see settlement plan"
                                        >
                                            {bal > 0 ? `Gets ${formatINR(bal)}` : `Pays ${formatINR(bal)}`}
                                        </button>
                                    ) : (
                                        expenses.length > 0 && <span className="rd-bal-pill is-even">Settled</span>
                                    )}
                                    {m.id === room.createdBy && <span className="rd-owner-badge">Owner</span>}
                                    {m.id !== room.createdBy && (
                                        <button className="rd-del-btn" title="Remove member" onClick={() => setConfirmDelete({ type: 'member', id: m.id, label: m.displayName || 'this member' })}>
                                            <TrashIcon />
                                        </button>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}

                {activeTab === 'expenses' && (
                    <div className="rd-table-wrap">
                        {expenses.length === 0 ? (
                            <p className="rd-empty">No expenses recorded</p>
                        ) : (
                            <table className="rd-table">
                                <thead>
                                    <tr>
                                        <th>Description</th>
                                        <th>Category</th>
                                        <th>Amount</th>
                                        <th>Paid By</th>
                                        <th>Split Among</th>
                                        <th>Date</th>
                                        <th className="th-action">Action</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {expenses.map(e => (
                                        <tr key={e.id}>
                                            <td className="rd-exp-desc">
                                                {e.description || '—'}
                                                {e.notes && <span className="rd-exp-note">{e.notes}</span>}
                                            </td>
                                            <td><span className="rd-cat-badge">{CATEGORY_ICONS[e.category] || '🏷️'} {e.category}</span></td>
                                            <td className="rd-exp-amt">₹{Number(e.amount || 0).toLocaleString()}</td>
                                            <td className="rd-exp-payer">
                                                {e.payers && Object.keys(e.payers).length > 1
                                                    ? Object.keys(e.payers).map(uid => getName(uid)).join(', ')
                                                    : getName(e.paidBy)}
                                            </td>
                                            <td className="rd-exp-split">{e.splitAmong?.length || 0} people</td>
                                            <td className="rd-exp-date">{e.createdAt ? format(e.createdAt, 'MMM d, yyyy') : '—'}</td>
                                            <td className="td-action">
                                                <button className="rd-edit-btn" title="Edit expense" onClick={() => openEditExpense(e)}>
                                                    <EditIcon />
                                                </button>
                                                <button className="rd-del-btn" title="Delete expense" onClick={() => setConfirmDelete({ type: 'expense', id: e.id, label: e.description || 'this expense' })}>
                                                    <TrashIcon />
                                                </button>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                                <tfoot>
                                    <tr>
                                        <td colSpan="2" className="rd-tfoot-label">Total</td>
                                        <td className="rd-exp-amt rd-tfoot-total">₹{totalExpenseAmount.toLocaleString()}</td>
                                        <td colSpan="4"></td>
                                    </tr>
                                </tfoot>
                            </table>
                        )}
                    </div>
                )}

                {activeTab === 'tasks' && (
                    <div className="rd-table-wrap">
                        {tasks.length === 0 ? (
                            <p className="rd-empty">No tasks created</p>
                        ) : (
                            <table className="rd-table">
                                <thead>
                                    <tr>
                                        <th>Task</th>
                                        <th>Frequency</th>
                                        <th>Rotation</th>
                                        <th>Assigned To</th>
                                        <th>Status</th>
                                        <th>Created</th>
                                        <th className="th-action">Action</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {tasks.map(t => (
                                        <tr key={t.id}>
                                            <td className="rd-task-title">
                                                {t.title}
                                                {t.description && <span className="rd-exp-note">{t.description}</span>}
                                            </td>
                                            <td className="rd-task-freq">{t.frequency || '—'}</td>
                                            <td className="rd-task-rot">{t.rotationType || '—'}</td>
                                            <td className="rd-task-assigned">{t.memberIds?.map(uid => getName(uid)).join(', ') || '—'}</td>
                                            <td><span className={`rd-task-status ${t.isActive !== false ? 'active' : 'inactive'}`}>{t.isActive !== false ? 'Active' : 'Paused'}</span></td>
                                            <td className="rd-exp-date">{t.createdAt ? format(t.createdAt, 'MMM d, yyyy') : '—'}</td>
                                            <td className="td-action">
                                                <button className="rd-edit-btn" title="Edit task" onClick={() => openEditTask(t)}>
                                                    <EditIcon />
                                                </button>
                                                <button className="rd-del-btn" title="Delete task" onClick={() => setConfirmDelete({ type: 'task', id: t.id, label: t.title || 'this task' })}>
                                                    <TrashIcon />
                                                </button>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        )}
                    </div>
                )}

                {activeTab === 'messages' && (
                    <div className="rd-chat-list">
                        {chats.length === 0 ? (
                            <p className="rd-empty">No messages</p>
                        ) : (
                            chats.slice(0, 100).map(c => (
                                <div key={c.id} className="rd-chat-msg">
                                    <div className="rd-chat-avatar" style={{ background: `hsl(${(c.senderName?.charCodeAt(0) || 0) * 7}, 60%, 50%)` }}>
                                        {c.senderName?.[0]?.toUpperCase() || '?'}
                                    </div>
                                    <div className="rd-chat-body">
                                        <div className="rd-chat-header">
                                            <span className="rd-chat-sender">{c.senderName || getName(c.senderId)}</span>
                                            <span className="rd-chat-time">{c.timestamp ? formatDistanceToNow(c.timestamp, { addSuffix: true }) : '—'}</span>
                                        </div>
                                        <p className="rd-chat-text">
                                            {c.type === 'image' ? '📷 Image' : c.type === 'file' ? '📎 File' : c.text || c.message || '—'}
                                        </p>
                                    </div>
                                    <button className="rd-del-btn rd-del-msg" title="Delete message" onClick={() => setConfirmDelete({ type: 'message', id: c.id, label: (c.text || c.message || 'this message').slice(0, 30) })}>
                                        <TrashIcon />
                                    </button>
                                </div>
                            ))
                        )}
                    </div>
                )}

                {activeTab === 'guests' && (
                    <div className="rd-members-list">
                        {guests.length === 0 ? (
                            <p className="rd-empty">No guests</p>
                        ) : guests.map(([guestId, g]) => (
                            <div key={guestId} className="rd-member">
                                <div className="rd-member-avatar" style={{ background: '#64748b' }}>
                                    {g.name?.[0]?.toUpperCase() || '?'}
                                </div>
                                <div className="rd-member-info">
                                    <span className="rd-member-name">{g.name || 'Unknown'}</span>
                                    <span className="rd-member-email">{g.email || g.phoneNumber || 'Guest'}</span>
                                </div>
                                <button className="rd-del-btn" title="Remove guest" onClick={() => setConfirmDelete({ type: 'guest', id: guestId, label: g.name || 'this guest' })}>
                                    <TrashIcon />
                                </button>
                            </div>
                        ))}
                    </div>
                )}

                {activeTab === 'payments' && settlementSummary && (
                    <div className="rd-settle-panel">
                        {/* Summary KPIs */}
                        <div className="rd-settle-kpis">
                            <div className={`rd-settle-kpi ${settlementSummary.totalPending > 0.01 ? 'kpi-warn' : 'kpi-ok'}`}>
                                <span className="rd-sk-lbl">Pending to Settle</span>
                                <span className="rd-sk-val">
                                    {settlementSummary.totalPending > 0.01 ? formatINR(settlementSummary.totalPending) : '₹0'}
                                </span>
                                <span className="rd-sk-sub">
                                    {settlementSummary.totalPending > 0.01
                                        ? `${settlementSummary.debtorsCount} owe · ${settlementSummary.creditorsCount} get back`
                                        : 'Everyone is settled up'}
                                </span>
                            </div>

                            <div className="rd-settle-kpi">
                                <span className="rd-sk-lbl">Transfers Needed</span>
                                <span className="rd-sk-val">{settlementSummary.transfers.length}</span>
                                <span className="rd-sk-sub">
                                    Simplified minimum payments
                                </span>
                            </div>

                            <div className="rd-settle-kpi">
                                <span className="rd-sk-lbl">Already Settled</span>
                                <span className="rd-sk-val">{formatINR(settlementSummary.totalAlreadySettled)}</span>
                                <span className="rd-sk-sub">
                                    {payments.length} recorded {payments.length === 1 ? 'payment' : 'payments'}
                                </span>
                            </div>
                        </div>

                        {/* Who needs to pay whom */}
                        <div className="rd-settle-section">
                            <div className="rd-section-head">
                                <h3 className="rd-section-title">Who Needs to Pay Whom</h3>
                                <div className="rd-section-actions">
                                    {settlementSummary.memberBalances.length >= 2 && (
                                        <button
                                            type="button"
                                            className="rd-action-btn"
                                            onClick={openCustomSettle}
                                        >
                                            + Record Settlement
                                        </button>
                                    )}
                                    {settlementSummary.transfers.length > 1 && (
                                        <button
                                            type="button"
                                            className="rd-action-btn rd-action-btn-primary"
                                            onClick={openSettleAll}
                                        >
                                            Settle All ({formatINR(settlementSummary.totalPending)})
                                        </button>
                                    )}
                                </div>
                            </div>
                            {settlementSummary.transfers.length === 0 ? (
                                <div className="rd-settle-done">
                                    <span>All balances are settled! No pending payments in this room.</span>
                                </div>
                            ) : (
                                <div className="rd-transfer-list">
                                    {settlementSummary.transfers.map((tr, idx) => {
                                        const fromName = getName(tr.from);
                                        const toName = getName(tr.to);
                                        const fromMember = getMemberByUid(tr.from);
                                        const toMember = getMemberByUid(tr.to);
                                        return (
                                            <div key={`${tr.from}-${tr.to}-${idx}`} className="rd-transfer-card has-action">
                                                <div className="rd-tr-party">
                                                    <MemberAvatar name={fromName} photoUrl={fromMember?.photoUrl} size={32} />
                                                    <div className="rd-tr-info">
                                                        <span className="rd-tr-name">{fromName}</span>
                                                        <span className="rd-tr-role is-debt">Needs to pay</span>
                                                    </div>
                                                </div>

                                                <div className="rd-tr-arrow">
                                                    <span className="rd-tr-amt">{formatINR(tr.amount)}</span>
                                                    <span className="rd-tr-line">→</span>
                                                </div>

                                                <div className="rd-tr-party rd-tr-party-right">
                                                    <div className="rd-tr-info rd-tr-info-right">
                                                        <span className="rd-tr-name">{toName}</span>
                                                        <span className="rd-tr-role is-credit">Receives</span>
                                                    </div>
                                                    <MemberAvatar name={toName} photoUrl={toMember?.photoUrl} size={32} />
                                                </div>

                                                <button
                                                    type="button"
                                                    className="rd-settle-btn"
                                                    onClick={() => openSettleTransfer(tr)}
                                                    title={`Mark ${fromName} → ${toName} settled as admin`}
                                                >
                                                    Settle
                                                </button>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>

                        {/* Per-member balances */}
                        <div className="rd-settle-section">
                            <h3 className="rd-section-title">Member Balances (Gets vs Owes)</h3>
                            {settlementSummary.memberBalances.length === 0 ? (
                                <p className="rd-empty">No members or expenses yet</p>
                            ) : (
                                <div className="rd-bal-list">
                                    {settlementSummary.memberBalances.map(mb => {
                                        const name = getName(mb.uid);
                                        const mObj = getMemberByUid(mb.uid);
                                        const isGuest = !mObj && Boolean(room.guests?.[mb.uid]);
                                        const status = mb.balance > 0.01 ? 'credit' : mb.balance < -0.01 ? 'debt' : 'even';
                                        return (
                                            <div key={mb.uid} className="rd-bal-row">
                                                <MemberAvatar name={name} photoUrl={mObj?.photoUrl} size={34} />
                                                <div className="rd-bal-main">
                                                    <div className="rd-bal-name-row">
                                                        <span className="rd-member-name">{name}</span>
                                                        {isGuest && <span className="rd-guest-tag">Guest</span>}
                                                        <span className={`rd-bal-pill is-${status}`}>
                                                            {status === 'credit' ? 'Gets back' : status === 'debt' ? 'Needs to pay' : 'Settled'}
                                                        </span>
                                                    </div>
                                                    <span className="rd-bal-meta">
                                                        Paid {formatINR(mb.paid)} · Share {formatINR(mb.share)}
                                                        {mb.settledPaid > 0 ? ` · Sent ${formatINR(mb.settledPaid)}` : ''}
                                                        {mb.settledReceived > 0 ? ` · Received ${formatINR(mb.settledReceived)}` : ''}
                                                    </span>
                                                </div>
                                                <span className={`rd-bal-amount is-${status}`}>
                                                    {status === 'credit' ? `+${formatINR(mb.balance)}` : status === 'debt' ? `-${formatINR(mb.balance)}` : '₹0'}
                                                </span>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>

                        {/* Recorded settlement history */}
                        <div className="rd-settle-section">
                            <h3 className="rd-section-title">Recorded Payments ({payments.length})</h3>
                            {payments.length === 0 ? (
                                <p className="rd-empty-inline">No settlements recorded yet</p>
                            ) : (
                                <div className="rd-items-list">
                                    {payments.map(p => (
                                        <div key={p.id} className="rd-item">
                                            <span className="rd-item-icon">💸</span>
                                            <div className="rd-item-info">
                                                <span className="rd-item-title">
                                                    {getName(p.payerId)} paid {getName(p.receiverId)}
                                                </span>
                                                <span className="rd-item-meta">
                                                    {p.note ? `${p.note} · ` : ''}
                                                    {p.createdAt ? formatDistanceToNow(p.createdAt, { addSuffix: true }) : '—'}
                                                </span>
                                            </div>
                                            <span className="rd-item-amount">{formatINR(p.amount)}</span>
                                            <button
                                                type="button"
                                                className="rd-del-btn rd-del-always"
                                                title="Undo / delete payment"
                                                onClick={() => setConfirmDelete({
                                                    type: 'payment',
                                                    id: p.id,
                                                    label: `payment ${getName(p.payerId)} → ${getName(p.receiverId)} (${formatINR(p.amount)})`,
                                                })}
                                            >
                                                <TrashIcon />
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {activeTab === 'audit' && (
                    <div className="rd-items-list">
                        {auditLogs.length === 0 ? (
                            <p className="rd-empty">No audit logs recorded for this room</p>
                        ) : (
                            auditLogs.map(log => (
                                <div key={log.id} className="rd-item">
                                    <span className="rd-item-icon">📝</span>
                                    <div className="rd-item-info">
                                        <span className="rd-item-title">
                                            {log.action || 'event'} {log.expenseDescription ? `· ${log.expenseDescription}` : ''}
                                        </span>
                                        <span className="rd-item-meta">
                                            By {getName(log.performedBy) || log.memberName || 'System'}
                                            {log.changes ? ` · ${JSON.stringify(log.changes)}` : ''}
                                            {' · '}
                                            {log.ts ? formatDistanceToNow(log.ts, { addSuffix: true }) : '—'}
                                        </span>
                                    </div>
                                </div>
                            ))
                        )}
                    </div>
                )}

                {activeTab === 'info' && (
                    <div className="rd-info-list">
                        <div className="rd-info-row"><span className="rd-info-key">Room ID</span><span className="rd-info-val mono">{room.id}</span></div>
                        <div className="rd-info-row"><span className="rd-info-key">Created By</span><span className="rd-info-val">{getName(room.createdBy)}</span></div>
                        {room.joinCode && <div className="rd-info-row"><span className="rd-info-key">Join Code</span><span className="rd-info-val mono">{room.joinCode}</span></div>}
                        <div className="rd-info-row"><span className="rd-info-key">Created</span><span className="rd-info-val">{room.createdAt ? format(room.createdAt, 'PPpp') : '—'}</span></div>
                        <div className="rd-info-row"><span className="rd-info-key">Type</span><span className="rd-info-val">{isTrip ? 'Trip' : 'Regular Room'}</span></div>
                        <div className="rd-info-row"><span className="rd-info-key">Members</span><span className="rd-info-val">{members.length}</span></div>
                        <div className="rd-info-row"><span className="rd-info-key">Guests</span><span className="rd-info-val">{guests.length}</span></div>
                        <div className="rd-info-row"><span className="rd-info-key">Total Expenses</span><span className="rd-info-val">₹{totalExpenseAmount.toLocaleString()} ({expenses.length} entries)</span></div>
                        <div className="rd-info-row"><span className="rd-info-key">Tasks</span><span className="rd-info-val">{tasks.length}</span></div>
                        <div className="rd-info-row"><span className="rd-info-key">Messages</span><span className="rd-info-val">{chats.length}</span></div>
                        {room.settings?.tripDescription && <div className="rd-info-row"><span className="rd-info-key">Description</span><span className="rd-info-val">{room.settings.tripDescription}</span></div>}
                    </div>
                )}
            </div>

            {/* Admin Settle Modal */}
            {settleModal && (
                <div className="rd-modal-overlay" onClick={() => !settling && setSettleModal(null)}>
                    <div className="rd-modal rd-modal-edit" onClick={e => e.stopPropagation()}>
                        <h3>
                            {settleModal.mode === 'all'
                                ? 'Settle All Pending Balances'
                                : settleModal.mode === 'custom'
                                    ? 'Record Admin Settlement'
                                    : 'Confirm Admin Settlement'}
                        </h3>

                        {settleModal.mode === 'all' ? (
                            <div className="rd-settle-all-preview">
                                <p>
                                    This will record <strong>{settlementSummary?.transfers?.length || 0} payments</strong> totaling{' '}
                                    <strong>{formatINR(settlementSummary?.totalPending || 0)}</strong> to clear all pending balances in this room:
                                </p>
                                <div className="rd-settle-all-list">
                                    {(settlementSummary?.transfers || []).map((tr, i) => (
                                        <div key={`${tr.from}-${tr.to}-${i}`} className="rd-settle-all-item">
                                            <span>{getName(tr.from)} → {getName(tr.to)}</span>
                                            <strong>{formatINR(tr.amount)}</strong>
                                        </div>
                                    ))}
                                </div>
                                <div className="rd-edit-fields" style={{ marginTop: 12, marginBottom: 0 }}>
                                    <label>Note</label>
                                    <input
                                        type="text"
                                        maxLength={300}
                                        value={settleModal.note}
                                        onChange={e => setSettleModal(prev => ({ ...prev, note: e.target.value }))}
                                    />
                                </div>
                            </div>
                        ) : (
                            <div className="rd-edit-fields">
                                <label>Paid By (Debtor)</label>
                                <select
                                    value={settleModal.payerId}
                                    disabled={settleModal.mode === 'single'}
                                    onChange={e => setSettleModal(prev => ({ ...prev, payerId: e.target.value }))}
                                >
                                    {(settlementSummary?.memberBalances || []).map(mb => (
                                        <option key={mb.uid} value={mb.uid}>{getName(mb.uid)}</option>
                                    ))}
                                </select>

                                <label>Received By (Creditor)</label>
                                <select
                                    value={settleModal.receiverId}
                                    disabled={settleModal.mode === 'single'}
                                    onChange={e => setSettleModal(prev => ({ ...prev, receiverId: e.target.value }))}
                                >
                                    {(settlementSummary?.memberBalances || []).map(mb => (
                                        <option key={mb.uid} value={mb.uid}>{getName(mb.uid)}</option>
                                    ))}
                                </select>

                                <label>Amount (₹)</label>
                                <input
                                    type="number"
                                    min="0.01"
                                    step="0.01"
                                    value={settleModal.amount}
                                    onChange={e => setSettleModal(prev => ({ ...prev, amount: e.target.value }))}
                                />

                                <label>Note</label>
                                <input
                                    type="text"
                                    maxLength={300}
                                    placeholder="Settled by Admin"
                                    value={settleModal.note}
                                    onChange={e => setSettleModal(prev => ({ ...prev, note: e.target.value }))}
                                />
                            </div>
                        )}

                        <p className="rd-modal-warn" style={{ marginTop: 12 }}>
                            Saves directly to the room’s payment ledger and updates balances in the mobile app immediately.
                        </p>

                        <div className="rd-modal-actions">
                            <button className="rd-modal-cancel" disabled={settling} onClick={() => setSettleModal(null)}>Cancel</button>
                            <button className="rd-modal-save rd-modal-settle-confirm" disabled={settling} onClick={handleConfirmSettlement}>
                                {settling
                                    ? 'Settling…'
                                    : settleModal.mode === 'all'
                                        ? `Settle All (${formatINR(settlementSummary?.totalPending || 0)})`
                                        : 'Confirm Settlement'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Edit Modal */}
            {editModal && (
                <div className="rd-modal-overlay" onClick={() => setEditModal(null)}>
                    <div className="rd-modal rd-modal-edit" onClick={e => e.stopPropagation()}>
                        <h3>Edit {editModal.type === 'expense' ? 'Expense' : 'Task'}</h3>
                        <div className="rd-edit-fields">
                            {editModal.type === 'expense' && (
                                <>
                                    <label>Description</label>
                                    <input type="text" value={editForm.description} onChange={e => setEditForm(p => ({ ...p, description: e.target.value }))} />
                                    <label>Amount (₹)</label>
                                    <input type="number" value={editForm.amount} onChange={e => setEditForm(p => ({ ...p, amount: e.target.value }))} />
                                    <label>Category</label>
                                    <select value={editForm.category} onChange={e => setEditForm(p => ({ ...p, category: e.target.value }))}>
                                        {Object.keys(CATEGORY_ICONS).map(c => <option key={c} value={c}>{c}</option>)}
                                    </select>
                                    <label>Notes</label>
                                    <input type="text" value={editForm.notes} onChange={e => setEditForm(p => ({ ...p, notes: e.target.value }))} />
                                </>
                            )}
                            {editModal.type === 'task' && (
                                <>
                                    <label>Title</label>
                                    <input type="text" value={editForm.title} onChange={e => setEditForm(p => ({ ...p, title: e.target.value }))} />
                                    <label>Description</label>
                                    <input type="text" value={editForm.description} onChange={e => setEditForm(p => ({ ...p, description: e.target.value }))} />
                                    <label>Frequency</label>
                                    <select value={editForm.frequency} onChange={e => setEditForm(p => ({ ...p, frequency: e.target.value }))}>
                                        <option value="Daily">Daily</option>
                                        <option value="Weekly">Weekly</option>
                                        <option value="Monthly">Monthly</option>
                                        <option value="Custom">Custom</option>
                                    </select>
                                    <label className="rd-checkbox-label">
                                        <input type="checkbox" checked={editForm.isActive} onChange={e => setEditForm(p => ({ ...p, isActive: e.target.checked }))} />
                                        Active
                                    </label>
                                </>
                            )}
                        </div>
                        <div className="rd-modal-actions">
                            <button className="rd-modal-cancel" onClick={() => setEditModal(null)}>Cancel</button>
                            <button className="rd-modal-save" onClick={handleSaveEdit}>Save Changes</button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
