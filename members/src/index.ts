// نقاط الدخول (codebase: members) — المرحلة 1 من خطة أمن منصتي:
//   membersCreate / membersUpdate / membersRemove   إدارة الفريق (للمالك وحده)
//   billingMobile / billingWeb                       كلما تغيّر اشتراك: يحدّث billing/{uid} الذي تقرؤه القواعد
//   usageAccounts / usageOperations                  عدادات حدود الخطة المجانية usage/{uid}
//   auditUsers / auditErp / auditSales               سجل التعديلات من الخادم: المنفّذ من رمز الدخول نفسه
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getDatabase, ServerValue } from 'firebase-admin/database';
import { logger } from 'firebase-functions';
import { CallableRequest, HttpsError, onCall } from 'firebase-functions/v2/https';
// مشغّلات قاعدة البيانات من الجيل الأول لأنها وحدها تحمل هوية الكاتب (context.auth)
import * as v1 from 'firebase-functions/v1';
import {
  accountCounts,
  AuthAdmin,
  createMember,
  Db,
  operationCounts,
  recordAudit,
  removeMember,
  syncBilling,
  updateMember,
  usageDelta,
  UserError,
} from './core';

initializeApp();
const REGION = 'us-central1';

const adminDb = (): Db => {
  const db = getDatabase();
  return {
    get: async (path) => (await db.ref(path).get()).val(),
    update: async (updates) => {
      await db.ref().update(updates);
    },
    newKey: (path) => db.ref(path).push().key!,
    add: async (path, delta) => {
      await db.ref(path).set(ServerValue.increment(delta));
    },
  };
};

const adminAuth = (): AuthAdmin => {
  const a = getAuth();
  return {
    createUser: async (u) => {
      try {
        return (await a.createUser({ email: u.email, password: u.password, displayName: u.displayName })).uid;
      } catch (e: any) {
        if (e?.code === 'auth/email-already-exists') throw new UserError('already-exists', 'الإيميل مستخدم مسبقاً بحساب آخر');
        if (e?.code === 'auth/invalid-password') throw new UserError('invalid-argument', 'كلمة المرور ضعيفة (6 أحرف على الأقل)');
        if (e?.code === 'auth/invalid-email') throw new UserError('invalid-argument', 'إيميل غير صحيح');
        throw e;
      }
    },
    deleteUser: (uid) => a.deleteUser(uid),
    setDisabled: async (uid, disabled) => {
      await a.updateUser(uid, { disabled }).catch((e) => {
        if (e?.code !== 'auth/user-not-found') throw e;
      });
    },
    revokeTokens: async (uid) => {
      await a.revokeRefreshTokens(uid).catch((e) => {
        if (e?.code !== 'auth/user-not-found') throw e;
      });
    },
    setClaims: async (uid, claims) => {
      await a.setCustomUserClaims(uid, claims).catch((e) => {
        if (e?.code !== 'auth/user-not-found') throw e;
      });
    },
  };
};

const callerOf = (req: CallableRequest) => {
  if (!req.auth?.uid) throw new HttpsError('unauthenticated', 'سجّل الدخول أولاً');
  return req.auth.uid;
};

const wrap = async <T>(fn: () => Promise<T>) => {
  try {
    return await fn();
  } catch (e: any) {
    if (e instanceof UserError) throw new HttpsError(e.code, e.message);
    if (e instanceof HttpsError) throw e;
    logger.error(e);
    throw new HttpsError('internal', 'تعذّر تنفيذ العملية، حاول مرة أخرى');
  }
};

const opts = { region: REGION, enforceAppCheck: false };

export const membersCreate = onCall(opts, (req) => wrap(() => createMember(adminDb(), adminAuth(), callerOf(req), req.data || {})));
export const membersUpdate = onCall(opts, (req) => wrap(() => updateMember(adminDb(), adminAuth(), callerOf(req), req.data || {})));
export const membersRemove = onCall(opts, (req) => wrap(() => removeMember(adminDb(), adminAuth(), callerOf(req), req.data || {})));

/* ───────── مشغّلات قاعدة البيانات ───────── */

const rtdb = (path: string) => v1.region(REGION).database.ref(path);
const who = (ctx: v1.EventContext) => ({
  authType: ctx.authType === 'ADMIN' ? 'admin' : ctx.authType === 'UNAUTHENTICATED' ? 'unauthenticated' : 'user',
  authId: ctx.auth?.uid,
});

/* ───────── الاشتراك ───────── */

const onSubscription = (node: string) =>
  rtdb(`/users/{uid}/${node}`).onWrite(async (change, ctx) => {
    const db = adminDb();
    const w = who(ctx);
    await syncBilling(db, ctx.params.uid);
    await recordAudit(db, ctx.params.uid, node, change.before.val(), change.after.val(), w.authType, w.authId);
  });
export const billingMobile = onSubscription('subscription');
export const billingWeb = onSubscription('webSubscription');

/* ───────── عدادات الخطة المجانية ───────── */

export const usageAccounts = rtdb('/users/{uid}/accounts/{id}').onWrite(async (change, ctx) => {
  const db = adminDb();
  const meta = await db.get(`users/${ctx.params.uid}/erp/accountMeta/${ctx.params.id}`);
  const d = usageDelta(accountCounts(change.before.val(), meta), accountCounts(change.after.val(), meta));
  if (d) await db.add(`usage/${ctx.params.uid}/accounts`, d);
});

export const usageOperations = rtdb('/users/{uid}/operations/{id}').onWrite(async (change, ctx) => {
  const d = usageDelta(operationCounts(change.before.val()), operationCounts(change.after.val()));
  if (d) await adminDb().add(`usage/${ctx.params.uid}/operations`, d);
});

/* ───────── سجل التعديلات ───────── */

const audit = (path: string, rel: (p: Record<string, string>) => string | null) =>
  rtdb(path).onWrite(async (change, ctx) => {
    const r = rel(ctx.params);
    if (!r) return;
    const w = who(ctx);
    await recordAudit(adminDb(), ctx.params.o, r, change.before.val(), change.after.val(), w.authType, w.authId);
  });

// users/{o}/{node}/{id}: الحسابات والقيود والصناديق ... (erp له دالته، والاشتراك له دالته)
export const auditUsers = audit('/users/{o}/{node}/{id}', (p) =>
  p.node === 'erp' || p.node === 'subscription' || p.node === 'webSubscription' ? null : `${p.node}/${p.id}`,
);
export const auditErp = audit('/users/{o}/erp/{node}/{id}', (p) => `erp/${p.node}/${p.id}`);
export const auditSales = audit('/sales/{o}/{node}/{id}', (p) => `sales/${p.node}/${p.id}`);
