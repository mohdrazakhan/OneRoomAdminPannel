import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { Routes, Route, Navigate, useLocation, useParams, useNavigate } from 'react-router-dom';
import { useAuth } from './hooks/useAuth';
import Sidebar from './components/Sidebar';
import { signOut } from 'firebase/auth';
import { auth } from './config/firebase';
import { clearAllAdminCaches } from './utils/adminCache';

const IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes auto-lock

const LoginPage = lazy(() => import('./pages/LoginPage'));
const OverviewPage = lazy(() => import('./pages/OverviewPage'));
const AnalyticsPage = lazy(() => import('./pages/AnalyticsPage'));
const UsersPage = lazy(() => import('./pages/UsersPage'));
const UserDetailPage = lazy(() => import('./pages/UserDetailPage'));
const RoomsPage = lazy(() => import('./pages/RoomsPage'));
const RoomDetailPage = lazy(() => import('./pages/RoomDetailPage'));
const CommunityPage = lazy(() => import('./pages/CommunityPage'));
const NotificationsPage = lazy(() => import('./pages/NotificationsPage'));
const CertificatesPage = lazy(() => import('./pages/CertificatesPage'));
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const BugDetailPage = lazy(() => import('./pages/BugDetailPage'));
const ActivityPage = lazy(() => import('./pages/ActivityPage'));
const LeaderboardPage = lazy(() => import('./pages/LeaderboardPage'));
const PublicStatsPage = lazy(() => import('./pages/PublicStatsPage'));

function RouteLoader() {
    return (
        <div className="dashboard-loading">
            <div className="loader-ring" />
            <p>Loading page...</p>
        </div>
    );
}

function LegacyBugRedirect() {
    const { id } = useParams();
    return <Navigate to={`/bugs/${id}`} replace />;
}

function ProtectedRoute({ children, user, loading, isAdmin }) {
    if (loading) {
        return (
            <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                minHeight: '100vh',
                background: 'var(--bg-root)',
                color: 'var(--text-muted)',
                flexDirection: 'column',
                gap: '16px',
            }}>
                <div className="loader-ring" style={{
                    width: 40, height: 40,
                    border: '3px solid var(--border)',
                    borderTopColor: 'var(--primary)',
                    borderRadius: '50%',
                    animation: 'spin 0.8s linear infinite',
                }} />
                <p>Checking authentication...</p>
            </div>
        );
    }

    // Not logged in or unauthorized → redirect straight to login/public
    if (!user || !isAdmin) return <Navigate to="/login" replace />;

    return children;
}

function IdleSessionGuard() {
    const navigate = useNavigate();
    const lastActiveRef = useRef(0);

    useEffect(() => {
        lastActiveRef.current = Date.now();
        const markActive = () => {
            lastActiveRef.current = Date.now();
        };
        const events = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart'];
        events.forEach(ev => window.addEventListener(ev, markActive, { passive: true }));

        const interval = setInterval(async () => {
            if (Date.now() - lastActiveRef.current >= IDLE_TIMEOUT_MS) {
                clearAllAdminCaches();
                await signOut(auth).catch(() => {});
                navigate('/login?reason=timeout', { replace: true });
            }
        }, 30000);

        return () => {
            events.forEach(ev => window.removeEventListener(ev, markActive));
            clearInterval(interval);
        };
    }, [navigate]);

    return null;
}

function AdminLayout({ user, bugCounts, onBugCountsChange }) {
    const [mobileOpen, setMobileOpen] = useState(false);

    return (
        <div className="app-layout">
            <IdleSessionGuard />
            <Sidebar
                user={user}
                bugCounts={bugCounts}
                isMobileOpen={mobileOpen}
                onCloseMobile={() => setMobileOpen(false)}
            />

            {/* Mobile hamburger */}
            <button
                type="button"
                className="mobile-menu-btn"
                aria-label="Open navigation menu"
                onClick={() => setMobileOpen(true)}
                style={{
                    display: 'none',
                    position: 'fixed',
                    top: 14,
                    left: 14,
                    zIndex: 90,
                    background: 'rgba(26, 26, 28, 0.86)',
                    backdropFilter: 'blur(16px)',
                    WebkitBackdropFilter: 'blur(16px)',
                    border: '1px solid rgba(255, 255, 255, 0.1)',
                    borderRadius: '14px',
                    padding: '10px',
                    color: 'var(--text-primary)',
                    boxShadow: '0 8px 20px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.1)',
                }}
            >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <line x1="3" y1="6" x2="21" y2="6"/>
                    <line x1="3" y1="12" x2="21" y2="12"/>
                    <line x1="3" y1="18" x2="21" y2="18"/>
                </svg>
            </button>

            <main className="main-content">
                <Suspense fallback={<RouteLoader />}>
                    <Routes>
                        <Route path="/" element={<OverviewPage />} />
                        <Route path="/analytics" element={<AnalyticsPage />} />
                        <Route path="/users" element={<UsersPage />} />
                        <Route path="/users/:id" element={<UserDetailPage />} />
                        <Route path="/rooms" element={<RoomsPage />} />
                        <Route path="/rooms/:id" element={<RoomDetailPage />} />
                        <Route path="/community" element={<CommunityPage />} />
                        <Route path="/notifications" element={<NotificationsPage />} />
                        <Route path="/certificates" element={<CertificatesPage />} />
                        <Route path="/bugs" element={<DashboardPage onBugCountsChange={onBugCountsChange} />} />
                        <Route path="/activity" element={<ActivityPage />} />
                        <Route path="/leaderboard" element={<LeaderboardPage />} />
                        <Route path="/logs" element={<Navigate to="/activity" replace />} />
                        <Route path="/bugs/:id" element={<BugDetailPage />} />
                        {/* Legacy bug route redirect */}
                        <Route path="/bug/:id" element={<LegacyBugRedirect />} />
                    </Routes>
                </Suspense>
            </main>

            <style>{`
                @media (max-width: 1024px) {
                    .mobile-menu-btn { display: flex !important; }
                }
            `}</style>
        </div>
    );
}

export default function App() {
    const { user, loading, isAdmin } = useAuth();
    const [bugCounts, setBugCounts] = useState({});
    const location = useLocation();

    // Public routes (no auth needed)
    if (location.pathname === '/public') {
        return <Suspense fallback={<RouteLoader />}><PublicStatsPage /></Suspense>;
    }

    if (location.pathname === '/login') {
        if (!loading && user && isAdmin) return <Navigate to="/" replace />;
        return <Suspense fallback={<RouteLoader />}><LoginPage /></Suspense>;
    }

    return (
        <ProtectedRoute user={user} loading={loading} isAdmin={isAdmin}>
            <AdminLayout
                user={user}
                bugCounts={bugCounts}
                onBugCountsChange={setBugCounts}
            />
        </ProtectedRoute>
    );
}
