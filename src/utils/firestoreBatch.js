import { collection, getDocs, query, limit } from 'firebase/firestore';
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
