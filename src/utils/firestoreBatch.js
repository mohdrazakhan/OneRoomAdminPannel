import {
    collection,
    getDocs,
    getCountFromServer,
    getAggregateFromServer,
    sum,
    count,
    query,
    limit,
} from 'firebase/firestore';
import { db } from '../config/firebase';

/**
 * Fetch subcollection documents across a list of parent document IDs in batches.
 * Uses direct path queries (`parentCollection/{id}/subcollection`) so standard
 * Firestore rules on parent/subcollection paths apply without requiring
 * collectionGroup wildcard rules.
 */
export async function fetchSubcollectionAcrossDocs(
    parentCollection,
    parentIds,
    subcollection,
    batchSize = 25,
    perDocLimit = 0
) {
    const docs = [];
    for (let i = 0; i < parentIds.length; i += batchSize) {
        const chunk = parentIds.slice(i, i + batchSize);
        const snaps = await Promise.all(
            chunk.map(parentId => {
                const colRef = collection(db, parentCollection, parentId, subcollection);
                const q = perDocLimit > 0 ? query(colRef, limit(perDocLimit)) : colRef;
                return getDocs(q)
                    .then(snap => snap.docs.map(d => ({ parentId, id: d.id, data: d.data() })))
                    .catch(() => []);
            })
        );
        snaps.forEach(list => docs.push(...list));
    }
    return docs;
}

/**
 * Same as fetchSubcollectionAcrossDocs, but also reports how many parent
 * queries failed so callers can surface partial-data warnings instead of
 * silently showing zeros.
 */
export async function fetchSubcollectionAcrossDocsWithStatus(
    parentCollection,
    parentIds,
    subcollection,
    batchSize = 35,
    perDocLimit = 0
) {
    const docs = [];
    let failed = 0;
    for (let i = 0; i < parentIds.length; i += batchSize) {
        const chunk = parentIds.slice(i, i + batchSize);
        const snaps = await Promise.all(
            chunk.map(parentId => {
                const colRef = collection(db, parentCollection, parentId, subcollection);
                const q = perDocLimit > 0 ? query(colRef, limit(perDocLimit)) : colRef;
                return getDocs(q)
                    .then(snap => ({
                        ok: true,
                        items: snap.docs.map(d => ({ parentId, id: d.id, data: d.data() })),
                    }))
                    .catch(() => ({ ok: false, items: [] }));
            })
        );
        snaps.forEach(res => {
            if (!res.ok) failed++;
            docs.push(...res.items);
        });
    }
    return { docs, failed };
}

/**
 * Count subcollection documents server-side across parent IDs without
 * downloading document payloads.
 */
export async function countSubcollectionAcrossDocs(
    parentCollection,
    parentIds,
    subcollection,
    batchSize = 40
) {
    let total = 0;
    let failed = 0;
    for (let i = 0; i < parentIds.length; i += batchSize) {
        const chunk = parentIds.slice(i, i + batchSize);
        const results = await Promise.all(
            chunk.map(parentId => {
                const colRef = collection(db, parentCollection, parentId, subcollection);
                return getCountFromServer(colRef)
                    .then(snap => ({ ok: true, count: snap.data().count || 0 }))
                    .catch(() => ({ ok: false, count: 0 }));
            })
        );
        results.forEach(res => {
            if (!res.ok) failed++;
            total += res.count;
        });
    }
    return { total, failed };
}

/**
 * Compute server-side count + sum(field) across parent IDs without
 * downloading document payloads.
 */
export async function aggregateSubcollectionAcrossDocs(
    parentCollection,
    parentIds,
    subcollection,
    field = 'amount',
    batchSize = 40
) {
    let docCount = 0;
    let total = 0;
    let failed = 0;
    for (let i = 0; i < parentIds.length; i += batchSize) {
        const chunk = parentIds.slice(i, i + batchSize);
        const results = await Promise.all(
            chunk.map(parentId => {
                const colRef = collection(db, parentCollection, parentId, subcollection);
                return getAggregateFromServer(colRef, {
                    count: count(),
                    total: sum(field),
                })
                    .then(snap => {
                        const agg = snap.data();
                        return {
                            ok: true,
                            count: Number(agg.count || 0),
                            total: Number(agg.total || 0),
                        };
                    })
                    .catch(() => ({ ok: false, count: 0, total: 0 }));
            })
        );
        results.forEach(res => {
            if (!res.ok) failed++;
            docCount += res.count;
            total += res.total;
        });
    }
    return { count: docCount, total, failed };
}
