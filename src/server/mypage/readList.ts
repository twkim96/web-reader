import type { Firestore } from 'firebase-admin/firestore';
import { APP_ID } from '../../lib/appIdentity';
import { changeReadList, emptyReadList, type ReadList } from '../../lib/readList';

const ref = (db: Firestore, uid: string) => db.doc(`artifacts/${APP_ID}/users/${uid}/libraries/local/myPageReadListV1/state`);

export async function loadReadList(db: Firestore, uid: string) {
  return (await ref(db, uid).get()).data() as ReadList | undefined ?? emptyReadList;
}

export async function updateReadList(db: Firestore, uid: string, input: Record<string, unknown>) {
  const { hide, keys, revision } = input;
  if (typeof hide !== 'boolean' || !Number.isSafeInteger(revision)
    || !Array.isArray(keys) || !keys.length || keys.length > 512
    || !keys.every(key => typeof key === 'string' && /^(work|file):.{1,1024}$/.test(key))) return 400;
  const doc = ref(db, uid);
  return db.runTransaction(async tx => {
    const current = (await tx.get(doc)).data() as ReadList | undefined ?? emptyReadList;
    if (current.revision !== revision) return 409;
    const next = changeReadList(current, hide, keys);
    if (Buffer.byteLength(JSON.stringify(next)) > 800_000) return 413;
    tx.set(doc, next);
    return next;
  });
}
