// اتصال إداري مشترك للسكربتات (تُشغَّل يدوياً من جهاز المالك، لا تُنشر كدوال):
//   GOOGLE_APPLICATION_CREDENTIALS=/path/service-account.json npm run scan
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getDatabase, ServerValue } from 'firebase-admin/database';
import { Db } from '../src/core';

export const DATABASE_URL = process.env.DATABASE_URL || 'https://alaraby-4ccdd-default-rtdb.firebaseio.com';

export const connect = () => {
  initializeApp({ credential: applicationDefault(), databaseURL: DATABASE_URL });
  return getDatabase();
};

/** dryRun: يقرأ فقط ويطبع ما كان سيكتبه */
export const adminDb = (dryRun: boolean): Db & { planned: Record<string, unknown> } => {
  const db = connect();
  const planned: Record<string, unknown> = {};
  return {
    planned,
    get: async (path) => (await db.ref(path).get()).val(),
    update: async (updates) => {
      if (dryRun) Object.assign(planned, updates);
      else await db.ref().update(updates);
    },
    newKey: (path) => db.ref(path).push().key!,
    add: async (path, delta) => {
      if (dryRun) planned[path] = `+${delta}`;
      else await db.ref(path).set(ServerValue.increment(delta));
    },
  };
};

/** حسابات اختبار منصتي (ikhtibar.*@example.com) تُستثنى من النتائج */
export const isTestEmail = (email: unknown) => typeof email === 'string' && /^ikhtibar\.[^@]*@example\.com$/i.test(email);
