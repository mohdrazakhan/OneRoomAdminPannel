import { useState, useEffect } from 'react';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { auth } from '../config/firebase';
import { clearAllAdminCaches } from '../utils/adminCache';

// STRICT SINGLE-ACCOUNT ALLOWLIST:
// Only this exact email authenticated with Email/Password may enter the Admin Panel.
export const ALLOWED_ADMIN_EMAIL = 'admin@oneroom.living';

export function isAllowedAdminEmail(email) {
    return typeof email === 'string' && email.trim().toLowerCase() === ALLOWED_ADMIN_EMAIL;
}

export function checkIsPanelAdmin(firebaseUser) {
    if (!firebaseUser) return false;
    if (!isAllowedAdminEmail(firebaseUser.email)) return false;

    // Require email/password sign-in provider (reject OAuth, phone, anonymous, etc.)
    const providers = Array.isArray(firebaseUser.providerData) ? firebaseUser.providerData : [];
    const usesPassword = providers.some(p => p?.providerId === 'password');
    return usesPassword;
}

export function useAuth() {
    const [user, setUser] = useState(null);
    const [isAdmin, setIsAdmin] = useState(false);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
            if (!firebaseUser) {
                setUser(null);
                setIsAdmin(false);
                setLoading(false);
                return;
            }

            const allowed = checkIsPanelAdmin(firebaseUser);
            if (!allowed) {
                // Immediately purge caches and revoke unauthorized session
                clearAllAdminCaches();
                setUser(null);
                setIsAdmin(false);
                setLoading(false);
                await signOut(auth).catch(() => {});
                return;
            }

            setUser(firebaseUser);
            setIsAdmin(true);
            setLoading(false);
        });
        return unsubscribe;
    }, []);

    return { user, loading, isAdmin };
}
