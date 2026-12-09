// نقاط الدخول (codebase: members) — المرحلة 1 من خطة أمن منصتي:
//   membersCreate / membersUpdate / membersRemove   إدارة الفريق (للمالك وحده)
//   billingMobile / billingWeb                       كلما تغيّر اشتراك: يحدّث billing/{uid} الذي تقرؤه القواعد
//   usageAccounts / usageOperations                  عدادات حدود الخطة المجانية usage/{uid}
//   auditUsers / auditErp / auditSales               سجل التعديلات من الخادم: المنفّذ من رمز الدخول نفسه
// والمرحلة 2 (نقطة البيع من الخادم — pos.ts):
//   posQueueSale                                     طلب بيع من الصندوق ← فاتورة بأسعار القاعدة ومخزون وتكلفة
//   posQueuePendingCount / posSessionOpened          عدّاد الطلبات المعلّقة لكل جلسة، والجلسة المفتوحة لكل صندوق
//   posClose / posPost / posReturn / posDecide       إغلاق الجلسة مع الترحيل، ترحيل يدوي، مرتجع، البت في طلب موافقة
//   posReview                                        مراجعة المشرف لجلسة مغلقة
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
import { closeSession, decideApproval, onSessionOpened, pendingDelta, PosDb, postSessionCall, processReturn, processSale, reviewSession } from './pos';

initializeApp();
const REGION = 'us-central1';

const adminDb = (): PosDb => {
  const db = getDatabase();
  return {
    inc: (d) => ServerValue.increment(d),
    transaction: async (path, fn) => {
      // أول استدعاء لمعاملة RTDB يأتي بتخمين null قبل معرفة القيمة الحقيقية: نبدأ بالقيمة المقروءة
      // حتى لا تُلغى المعاملة خطأً، والخادم يعيد الاستدعاء بالقيمة الحقيقية إن تغيّرت
      const known = (await db.ref(path).get()).val();
      let first = true;
      const r = await db.ref(path).transaction((cur) => {
        const guess = first && cur === null ? known : cur;
        first = false;
        return fn(guess);
      });
      return { committed: r.committed, value: r.snapshot.val() };
    },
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

/* ───────── نقطة البيع من الخادم (المرحلة 2) ───────── */

export const posQueueSale = rtdb('/sales/{o}/posQueue/{id}').onCreate(async (snap, ctx) => {
  // الهوية من رمز الدخول فقط. كتابة إدارية (سكربت أو اختبار) تُقبل باسم createdByUid
  const uid = ctx.authType === 'ADMIN' ? snap.val()?.createdByUid : ctx.auth?.uid;
  const r = await processSale(adminDb(), ctx.params.o, ctx.params.id, uid, snap.val() || {});
  if ('rejected' in r) logger.warn('posQueue rejected', { o: ctx.params.o, id: ctx.params.id, error: r.rejected });
});

export const posQueuePendingCount = rtdb('/sales/{o}/posQueue/{id}').onWrite(async (change, ctx) => {
  const before = change.before.val();
  const after = change.after.val();
  const d = pendingDelta(before, after);
  const sid = (after || before)?.sessionId;
  if (d && typeof sid === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(sid)) await adminDb().add(`sales/${ctx.params.o}/posQueuePending/${sid}`, d);
});

export const posSessionOpened = rtdb('/sales/{o}/posSessions/{id}').onCreate(async (snap, ctx) => {
  await onSessionOpened(adminDb(), ctx.params.o, ctx.params.id, snap.val());
});

export const posClose = onCall(opts, (req) => wrap(() => closeSession(adminDb(), callerOf(req), req.data || {})));
export const posPost = onCall(opts, (req) => wrap(() => postSessionCall(adminDb(), callerOf(req), req.data || {})));
export const posReturn = onCall(opts, (req) => wrap(() => processReturn(adminDb(), callerOf(req), req.data || {})));
export const posDecide = onCall(opts, (req) => wrap(() => decideApproval(adminDb(), callerOf(req), req.data || {})));
export const posReview = onCall(opts, (req) => wrap(() => reviewSession(adminDb(), callerOf(req), req.data || {})));
