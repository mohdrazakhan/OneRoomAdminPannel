import { useState, useEffect } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { auth, db } from '../config/firebase';

const ADMIN_EMAILS = ['admin@oneroom.living', 'mohdrazakhan32@gmail.com'];

export async function checkIsPanelAdmin(firebaseUser) {
    if (!firebaseUser) return false;
    if (firebaseUser.email && ADMIN_EMAILS.includes(firebaseUser.email.toLowerCase())) {
        if (firebaseUser.email.toLowerCase() === 'mohdrazakhan32@gmail.com') {
            return Boolean(firebaseUser.emailVerified);
        }
        return true;
    }
    try {
        const userSnap = await getDoc(doc(db, 'users', firebaseUser.uid));
        return userSnap.exists() && userSnap.data()?.isAdmin === true;
    } catch {
        return false;
    }
}

export function useAuth() {
    const [user, setUser] = useState(null);
    const [isAdmin, setIsAdmin] = useState(false);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
            setUser(firebaseUser);
            if (!firebaseUser) {
                setIsAdmin(false);
                setLoading(false);
                return;
            }
            const adminStatus = await checkIsPanelAdmin(firebaseUser);
            setIsAdmin(adminStatus);
            setLoading(false);
        });
        return unsubscribe;
    }, []);

    return { user, loading, isAdmin };
}
