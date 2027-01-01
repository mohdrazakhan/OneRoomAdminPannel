import { useState, useEffect, useRef } from 'react';
import { signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { auth } from '../config/firebase';
import { checkIsPanelAdmin, isAllowedAdminEmail } from '../hooks/useAuth';
import { clearAllAdminCaches } from '../utils/adminCache';
import { useNavigate, useSearchParams } from 'react-router-dom';
import oneRoomLogo from '../assets/logo.png';
import './LoginPage.css';

const ATTEMPTS_KEY = 'oneroom_admin_login_guard';
const MAX_ATTEMPTS = 5;
const LOCKOUT_STEPS_SEC = [60, 120, 300, 900]; // 1m, 2m, 5m, 15m

function readGuard() {
    try {
        const raw = sessionStorage.getItem(ATTEMPTS_KEY);
        if (!raw) return { fails: 0, lockLevel: 0, lockedUntil: 0 };
        const parsed = JSON.parse(raw);
        return {
            fails: Number(parsed?.fails || 0),
            lockLevel: Number(parsed?.lockLevel || 0),
            lockedUntil: Number(parsed?.lockedUntil || 0),
        };
    } catch {
        return { fails: 0, lockLevel: 0, lockedUntil: 0 };
    }
}

function writeGuard(guard) {
    try {
        sessionStorage.setItem(ATTEMPTS_KEY, JSON.stringify(guard));
    } catch {
        // Ignore storage errors
    }
}

function clearGuard() {
    try {
        sessionStorage.removeItem(ATTEMPTS_KEY);
    } catch {
        // Ignore storage errors
    }
}

function recordFailure() {
    const cur = readGuard();
    const nextFails = cur.fails + 1;
    if (nextFails >= MAX_ATTEMPTS) {
        const idx = Math.min(cur.lockLevel, LOCKOUT_STEPS_SEC.length - 1);
        const waitMs = LOCKOUT_STEPS_SEC[idx] * 1000;
        const next = {
            fails: 0,
            lockLevel: cur.lockLevel + 1,
            lockedUntil: Date.now() + waitMs,
        };
        writeGuard(next);
        return next.lockedUntil;
    }
    writeGuard({ ...cur, fails: nextFails });
    return 0;
}

export default function LoginPage() {
    const [searchParams] = useSearchParams();
    const reason = searchParams.get('reason');
    const navigate = useNavigate();

    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const [showPassword, setShowPassword] = useState(false);
    const [lockRemaining, setLockRemaining] = useState(() => {
        const g = readGuard();
        return g.lockedUntil > Date.now() ? Math.ceil((g.lockedUntil - Date.now()) / 1000) : 0;
    });
    const submittingRef = useRef(false);

    useEffect(() => {
        if (lockRemaining <= 0) return;
        const timer = setInterval(() => {
            const g = readGuard();
            const left = g.lockedUntil > Date.now() ? Math.ceil((g.lockedUntil - Date.now()) / 1000) : 0;
            setLockRemaining(left);
        }, 1000);
        return () => clearInterval(timer);
    }, [lockRemaining]);

    const formatCountdown = (sec) => {
        const m = Math.floor(sec / 60);
        const s = sec % 60;
        return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (submittingRef.current) return;

        const guard = readGuard();
        if (guard.lockedUntil > Date.now()) {
            const left = Math.ceil((guard.lockedUntil - Date.now()) / 1000);
            setLockRemaining(left);
            setError(`Too many failed attempts. Try again in ${formatCountdown(left)}.`);
            return;
        }

        const normalizedEmail = email.trim().toLowerCase();
        setError('');

        // Basic validation & single-account gate BEFORE hitting Firebase Auth
        // Returns a generic error message to prevent account enumeration.
        if (!normalizedEmail || !password) {
            setError('Please enter your admin email and password.');
            return;
        }

        if (!isAllowedAdminEmail(normalizedEmail)) {
            const lockedUntil = recordFailure();
            if (lockedUntil > Date.now()) {
                const left = Math.ceil((lockedUntil - Date.now()) / 1000);
                setLockRemaining(left);
                setError(`Too many failed attempts. Try again in ${formatCountdown(left)}.`);
            } else {
                setError('Invalid credentials. Access denied.');
            }
            setPassword('');
            return;
        }

        submittingRef.current = true;
        setLoading(true);

        try {
            const cred = await signInWithEmailAndPassword(auth, normalizedEmail, password);

            // Double-check email + password provider post-auth
            if (!checkIsPanelAdmin(cred.user)) {
                clearAllAdminCaches();
                await signOut(auth).catch(() => {});
                recordFailure();
                setError('Invalid credentials. Access denied.');
                setPassword('');
                return;
            }

            clearGuard();
            navigate('/', { replace: true });
        } catch (err) {
            if (err?.code === 'auth/too-many-requests') {
                const nextLock = Date.now() + 5 * 60 * 1000;
                writeGuard({ fails: 0, lockLevel: 2, lockedUntil: nextLock });
                setLockRemaining(300);
                setError('Account temporarily locked by security policy. Try again in 5m 00s.');
            } else if (err?.code === 'auth/network-request-failed') {
                setError('Network error. Check your connection and try again.');
            } else {
                const lockedUntil = recordFailure();
                if (lockedUntil > Date.now()) {
                    const left = Math.ceil((lockedUntil - Date.now()) / 1000);
                    setLockRemaining(left);
                    setError(`Too many failed attempts. Try again in ${formatCountdown(left)}.`);
                } else {
                    setError('Invalid credentials. Access denied.');
                }
            }
            setPassword('');
        } finally {
            submittingRef.current = false;
            setLoading(false);
        }
    };

    const isLocked = lockRemaining > 0;

    return (
        <div className="login-page">
            {/* Layered obsidian architectural background — glass panels, clay shapes & curved contours (zero blue cast) */}
            <div className="login-bg-mesh" aria-hidden="true" />
            <div className="login-bg-grain" aria-hidden="true" />
            <div className="login-clay-shape clay-sphere-tl" aria-hidden="true" />
            <div className="login-clay-shape clay-pill-br" aria-hidden="true" />
            <div className="login-clay-shape clay-ring-tr" aria-hidden="true" />
            <div className="login-glass-slab slab-left" aria-hidden="true" />
            <div className="login-glass-slab slab-right" aria-hidden="true" />
            <svg className="login-contours" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" fill="none" aria-hidden="true">
                <path d="M-120 620 C200 480, 420 720, 720 560 C1020 400, 1240 620, 1560 470" stroke="rgba(255,255,255,0.06)" strokeWidth="1.5" />
                <path d="M-120 690 C220 550, 450 780, 760 620 C1070 460, 1260 690, 1560 540" stroke="rgba(169,147,245,0.09)" strokeWidth="1.5" />
                <path d="M-120 760 C240 620, 480 840, 800 680 C1120 520, 1280 760, 1560 610" stroke="rgba(255,255,255,0.04)" strokeWidth="1.2" />
                <path d="M260 720 V380 C260 330 288 286 332 264 L680 120 C705 109 735 109 760 120 L1108 264 C1152 286 1180 330 1180 380 V720" stroke="rgba(255,255,255,0.055)" strokeWidth="1.5" />
            </svg>

            <div className="login-card animate-fade-in-up">
                <div className="login-card-sheen" aria-hidden="true" />

                {/* Real One Room logo inside tactile claymorphic glass plinth */}
                <div className="login-logo-wrap">
                    <div className="login-logo-plinth">
                        <img src={oneRoomLogo} alt="One Room" className="login-logo-img" />
                    </div>
                </div>

                <h1 className="login-title">One Room</h1>
                <p className="login-desc">Admin Control Portal</p>

                <div className="login-pills-row" aria-hidden="true">
                    <span>Shared Living</span>
                    <span>•</span>
                    <span>Live Analytics</span>
                    <span>•</span>
                    <span>Moderation</span>
                </div>

                {reason === 'timeout' && !error && (
                    <div className="login-notice animate-fade-in" role="status">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                        <span>Session locked due to inactivity. Please sign in again.</span>
                    </div>
                )}

                {error && (
                    <div className="login-error animate-fade-in" role="alert">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>
                        <span>{error}</span>
                    </div>
                )}

                <form onSubmit={handleSubmit} className="login-form" autoComplete="on" noValidate>
                    <div className="login-field">
                        <label htmlFor="login-email">Admin Email</label>
                        <div className="login-input-wrap">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                                <rect x="2" y="4" width="20" height="16" rx="4"/>
                                <path d="M22 7l-10 6L2 7"/>
                            </svg>
                            <input
                                id="login-email"
                                type="email"
                                placeholder="Enter admin email"
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                autoComplete="username"
                                autoCapitalize="none"
                                spellCheck={false}
                                maxLength={128}
                                disabled={loading || isLocked}
                                required
                                autoFocus
                            />
                        </div>
                    </div>

                    <div className="login-field">
                        <label htmlFor="login-password">Password</label>
                        <div className="login-input-wrap">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                                <rect x="3" y="11" width="18" height="11" rx="3.5" ry="3.5"/>
                                <path d="M7 11V7a5 5 0 0110 0v4"/>
                            </svg>
                            <input
                                id="login-password"
                                type={showPassword ? 'text' : 'password'}
                                placeholder="Enter password"
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                autoComplete="current-password"
                                maxLength={128}
                                disabled={loading || isLocked}
                                required
                            />
                            <button
                                type="button"
                                className="login-toggle-pw"
                                onClick={() => setShowPassword(!showPassword)}
                                aria-label={showPassword ? 'Hide password' : 'Show password'}
                                tabIndex={-1}
                            >
                                {showPassword ? (
                                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
                                ) : (
                                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                                )}
                            </button>
                        </div>
                    </div>

                    <button type="submit" className="login-btn" disabled={loading || isLocked}>
                        {loading ? (
                            <span className="login-spinner" />
                        ) : isLocked ? (
                            `Locked (${formatCountdown(lockRemaining)})`
                        ) : (
                            <>
                                Sign In
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                                    <line x1="5" y1="12" x2="19" y2="12"/>
                                    <polyline points="12,5 19,12 12,19"/>
                                </svg>
                            </>
                        )}
                    </button>
                </form>

                <p className="login-footer-text">
                    One Room · Authorized access only
                </p>
            </div>
        </div>
    );
}
