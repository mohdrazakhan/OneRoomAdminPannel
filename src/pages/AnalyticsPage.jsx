import { useState, useEffect } from 'react';
import { collection, getDocs } from 'firebase/firestore';
import { db } from '../config/firebase';
import { fetchSubcollectionAcrossDocs } from '../utils/firestoreBatch';
import { subDays, isAfter } from 'date-fns';
import './AnalyticsPage.css';

function MetricBar({ label, value, total, color }) {
    const pct = total > 0 ? Math.round((value / total) * 100) : 0;
    return (
        <div className="an-bar-row">
            <div className="an-bar-head">
                <span className="an-bar-label">{label}</span>
                <span className="an-bar-val">{value} <span className="an-bar-pct">({pct}%)</span></span>
            </div>
            <div className="an-bar-track">
                <div className="an-bar-fill" style={{ width: `${pct}%`, background: color }} />
            </div>
        </div>
    );
}

export default function AnalyticsPage() {
    const [loading, setLoading] = useState(true);
    const [data, setData] = useState(null);

    useEffect(() => {
        const loadAnalytics = async () => {
            try {
                const [
                    usersSnap,
                    roomsSnap,
                    bugsSnap,
                    commProfilesSnap,
                    commPoolSnap,
                    commMarketSnap,
                    commBlocksSnap,
                ] = await Promise.all([
                    getDocs(collection(db, 'users')),
                    getDocs(collection(db, 'rooms')),
                    getDocs(collection(db, 'bug_reports')),
                    getDocs(collection(db, 'community_profiles')).catch(() => ({ docs: [] })),
                    getDocs(collection(db, 'community_pool_messages')).catch(() => ({ docs: [] })),
                    getDocs(collection(db, 'community_market_items')).catch(() => ({ docs: [] })),
                    getDocs(collection(db, 'community_chat_blocks')).catch(() => ({ docs: [] })),
                ]);

                const userIds = usersSnap.docs.map(d => d.id);
                const roomIds = roomsSnap.docs.map(d => d.id);

                const [
                    expensesList,
                    tasksList,
                    paymentsList,
                    chatsList,
                    personalExpList,
                    udharList,
                    fixedBillsList,
                ] = await Promise.all([
                    fetchSubcollectionAcrossDocs('rooms', roomIds, 'expenses'),
                    fetchSubcollectionAcrossDocs('rooms', roomIds, 'tasks'),
                    fetchSubcollectionAcrossDocs('rooms', roomIds, 'payments'),
                    fetchSubcollectionAcrossDocs('rooms', roomIds, 'chats'),
                    fetchSubcollectionAcrossDocs('users', userIds, 'personal_expenses'),
                    fetchSubcollectionAcrossDocs('users', userIds, 'udhar_transactions'),
                    fetchSubcollectionAcrossDocs('users', userIds, 'fixed_bills'),
                ]);

                const now = new Date();
                const d7 = subDays(now, 7);
                const d30 = subDays(now, 30);

                // Users
                const users = usersSnap.docs.map(d => ({
                    id: d.id,
                    ...d.data(),
                    createdAt: d.data().createdAt?.toDate?.() || null,
                }));
                const new7d = users.filter(u => u.createdAt && isAfter(u.createdAt, d7)).length;
                const new30d = users.filter(u => u.createdAt && isAfter(u.createdAt, d30)).length;
                const tiers = { free: 0, standard: 0, plus: 0 };
                users.forEach(u => {
                    const t = (u.subscriptionTier || 'free').toLowerCase();
                    if (tiers[t] !== undefined) tiers[t]++;
                    else tiers.free++;
                });

                // Rooms
                const rooms = roomsSnap.docs.map(d => ({ id: d.id, ...d.data() }));
                const trips = rooms.filter(r => r.settings?.isTrip === true).length;
                const regularRooms = rooms.length - trips;
                const activeUserIds = new Set();
                let totalMembers = 0;
                rooms.forEach(r => {
                    const m = r.members || [];
                    totalMembers += m.length;
                    m.forEach(uid => activeUserIds.add(uid));
                });

                // Room financials & tasks
                let roomExpenseTotal = 0;
                const expenseCategories = {};
                expensesList.forEach(({ data: e }) => {
                    roomExpenseTotal += Number(e.amount || 0);
                    const cat = e.category || 'Other';
                    expenseCategories[cat] = (expenseCategories[cat] || 0) + 1;
                });

                let paymentTotal = 0;
                paymentsList.forEach(({ data }) => {
                    paymentTotal += Number(data.amount || 0);
                });

                let completedTasks = 0;
                tasksList.forEach(({ data }) => {
                    if (data.isCompleted || data.status === 'completed') completedTasks++;
                });

                // Personal finance
                let personalTotal = 0;
                personalExpList.forEach(({ data }) => {
                    personalTotal += Number(data.amount || 0);
                });
                let udharTotal = 0;
                udharList.forEach(({ data }) => {
                    udharTotal += Number(data.amount || 0);
                });

                // Community
                const commProfiles = commProfilesSnap.docs.map(d => d.data());
                const commRoles = { user: 0, moderator: 0, admin: 0, creator: 0 };
                const commGenders = { male: 0, female: 0, other: 0, unspecified: 0 };
                commProfiles.forEach(p => {
                    const r = (p.role || 'user').toLowerCase();
                    if (commRoles[r] !== undefined) commRoles[r]++;
                    else commRoles.user++;
                    const g = (p.gender || 'unspecified').toLowerCase();
                    if (commGenders[g] !== undefined) commGenders[g]++;
                    else commGenders.unspecified++;
                });

                const marketAvailable = commMarketSnap.docs.filter(d => !d.data().isSold && d.data().status !== 'Sold Out' && d.data().status !== 'Deleted').length;

                // Bugs
                const bugStatuses = { open: 0, 'in-progress': 0, resolved: 0, closed: 0 };
                bugsSnap.docs.forEach(d => {
                    const s = (d.data().status || 'open').toLowerCase().trim();
                    if (s === 'in progress' || s === 'inprogress' || s === 'working' || s === 'in-progress') bugStatuses['in-progress']++;
                    else if (s === 'resolved' || s === 'fixed' || s === 'done') bugStatuses.resolved++;
                    else if (s === 'closed' || s === 'wontfix' || s === 'rejected' || s === 'duplicate') bugStatuses.closed++;
                    else bugStatuses.open++;
                });

                setData({
                    usersCount: users.length,
                    activeUsers: activeUserIds.size,
                    new7d,
                    new30d,
                    tiers,
                    roomsCount: rooms.length,
                    regularRooms,
                    trips,
                    avgMembers: rooms.length > 0 ? (totalMembers / rooms.length).toFixed(1) : '0',
                    expensesCount: expensesList.length,
                    roomExpenseTotal,
                    expenseCategories: Object.entries(expenseCategories).sort((a, b) => b[1] - a[1]).slice(0, 6),
                    paymentsCount: paymentsList.length,
                    paymentTotal,
                    tasksCount: tasksList.length,
                    completedTasks,
                    chatsCount: chatsList.length,
                    personalCount: personalExpList.length,
                    personalTotal,
                    udharCount: udharList.length,
                    udharTotal,
                    fixedBillsCount: fixedBillsList.length,
                    commCount: commProfiles.length,
                    commRoles,
                    commGenders,
                    commPoolCount: commPoolSnap.docs.length,
                    commMarketCount: commMarketSnap.docs.length,
                    marketAvailable,
                    commBlocksCount: commBlocksSnap.docs.length,
                    bugsCount: bugsSnap.docs.length,
                    bugStatuses,
                });
            } catch (err) {
                console.error('Failed to load analytics:', err);
            } finally {
                setLoading(false);
            }
        };

        loadAnalytics();
    }, []);

    if (loading) {
        return <div className="dashboard-loading"><div className="loader-ring" /><p>Computing platform analytics...</p></div>;
    }

    if (!data) {
        return <div className="empty-state"><h3>Failed to load analytics</h3></div>;
    }

    return (
        <div className="analytics-page animate-fade-in">
            <div className="page-header">
                <h1 className="page-title">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
                    Platform Analytics
                </h1>
                <p className="page-subtitle">Comprehensive usage, financial volume, community health, and feature adoption</p>
            </div>

            {/* Top KPI strip */}
            <div className="an-kpi-grid">
                <div className="an-kpi-card">
                    <span className="an-kpi-label">Users (7d / 30d growth)</span>
                    <span className="an-kpi-value">{data.usersCount}</span>
                    <span className="an-kpi-sub">+{data.new7d} last 7d · +{data.new30d} last 30d</span>
                </div>
                <div className="an-kpi-card">
                    <span className="an-kpi-label">Room Expense Volume</span>
                    <span className="an-kpi-value">₹{data.roomExpenseTotal.toLocaleString('en-IN', { maximumFractionDigits: 0 })}</span>
                    <span className="an-kpi-sub">{data.expensesCount} expenses · {data.paymentsCount} settlements (₹{data.paymentTotal.toLocaleString('en-IN', { maximumFractionDigits: 0 })})</span>
                </div>
                <div className="an-kpi-card">
                    <span className="an-kpi-label">Personal Finance & Udhar</span>
                    <span className="an-kpi-value">₹{(data.personalTotal + data.udharTotal).toLocaleString('en-IN', { maximumFractionDigits: 0 })}</span>
                    <span className="an-kpi-sub">{data.personalCount} personal · {data.udharCount} udhar · {data.fixedBillsCount} bills</span>
                </div>
                <div className="an-kpi-card">
                    <span className="an-kpi-label">Engagement</span>
                    <span className="an-kpi-value">{data.chatsCount + data.tasksCount}</span>
                    <span className="an-kpi-sub">{data.chatsCount} room chats · {data.tasksCount} tasks ({data.completedTasks} done)</span>
                </div>
            </div>

            <div className="an-grid">
                {/* User & Subscription Breakdown */}
                <div className="an-card">
                    <h3>Subscription Tiers & Retention</h3>
                    <div className="an-bars">
                        <MetricBar label="Free Plan" value={data.tiers.free} total={data.usersCount} color="#64748b" />
                        <MetricBar label="Standard Plan" value={data.tiers.standard} total={data.usersCount} color="#f59e0b" />
                        <MetricBar label="Plus Plan" value={data.tiers.plus} total={data.usersCount} color="#8b5cf6" />
                        <MetricBar label="Active in Rooms" value={data.activeUsers} total={data.usersCount} color="#10b981" />
                    </div>
                </div>

                {/* Rooms & Trips */}
                <div className="an-card">
                    <h3>Rooms & Trips ({data.roomsCount} total · avg {data.avgMembers} members)</h3>
                    <div className="an-bars">
                        <MetricBar label="Regular Rooms" value={data.regularRooms} total={data.roomsCount} color="#06b6d4" />
                        <MetricBar label="Trips" value={data.trips} total={data.roomsCount} color="#8b5cf6" />
                        <MetricBar label="Tasks Completed" value={data.completedTasks} total={data.tasksCount} color="#10b981" />
                    </div>
                </div>

                {/* Top Expense Categories */}
                <div className="an-card">
                    <h3>Top Room Expense Categories</h3>
                    <div className="an-bars">
                        {data.expenseCategories.length === 0 ? (
                            <p className="an-empty">No expense data yet</p>
                        ) : (
                            data.expenseCategories.map(([cat, count]) => (
                                <MetricBar key={cat} label={cat} value={count} total={data.expensesCount} color="#818cf8" />
                            ))
                        )}
                    </div>
                </div>

                {/* Community Health */}
                <div className="an-card">
                    <h3>Community ({data.commCount} profiles · {data.commPoolCount} pool msgs)</h3>
                    <div className="an-bars">
                        <MetricBar label="Members (user)" value={data.commRoles.user} total={data.commCount} color="#818cf8" />
                        <MetricBar label="Moderators" value={data.commRoles.moderator} total={data.commCount} color="#10b981" />
                        <MetricBar label="Admins / Creators" value={data.commRoles.admin + data.commRoles.creator} total={data.commCount} color="#f59e0b" />
                        <MetricBar label="Market Available" value={data.marketAvailable} total={data.commMarketCount} color="#06b6d4" />
                    </div>
                    <p className="an-footnote">Active chat blocks: {data.commBlocksCount} · Gender split: {data.commGenders.male}M / {data.commGenders.female}F / {data.commGenders.other + data.commGenders.unspecified} other</p>
                </div>

                {/* Bug Reports Breakdown */}
                <div className="an-card">
                    <h3>Bug Tracker Health ({data.bugsCount} reports)</h3>
                    <div className="an-bars">
                        <MetricBar label="Open" value={data.bugStatuses.open} total={data.bugsCount} color="#f87171" />
                        <MetricBar label="In Progress" value={data.bugStatuses['in-progress']} total={data.bugsCount} color="#fbbf24" />
                        <MetricBar label="Resolved" value={data.bugStatuses.resolved} total={data.bugsCount} color="#34d399" />
                        <MetricBar label="Closed" value={data.bugStatuses.closed} total={data.bugsCount} color="#94a3b8" />
                    </div>
                </div>
            </div>
        </div>
    );
}
