// فحص الاستغلال السابق للثغرات S1–S6 — قراءة فقط، لا يكتب شيئاً:
//   GOOGLE_APPLICATION_CREDENTIALS=... npm run scan > scan.json
// Realtime Database لا يحفظ سجلاً لكل طلب، فنبحث عن آثار الاستغلال في البيانات نفسها.
import { getAuth } from 'firebase-admin/auth';
import { paidUntilOf } from '../src/core';
import { connect, isTestEmail } from './admin';

const main = async () => {
  const db = connect();
  const get = async (p: string) => (await db.ref(p).get()).val();
  const [map, sales, users, teams, adminLogs] = await Promise.all([
    get('employeeOwnerMap'),
    get('sales'),
    get('users'),
    get('teams'),
    get('adminLogs'),
  ]);
  const emails: Record<string, string> = {};
  let pageToken: string | undefined;
  const signupsByDay: Record<string, number> = {};
  do {
    const page = await getAuth().listUsers(1000, pageToken);
    page.users.forEach((u) => {
      emails[u.uid] = u.email || '';
      const day = (u.metadata.creationTime && new Date(u.metadata.creationTime).toISOString().slice(0, 10)) || '?';
      signupsByDay[day] = (signupsByDay[day] || 0) + 1;
    });
    pageToken = page.pageToken;
  } while (pageToken);

  const skip = (uid: string) => isTestEmail(emails[uid]);
  const findings: { kind: string; severity: 'high' | 'medium' | 'info'; uid: string; email?: string; owner?: string; ownerEmail?: string; detail: string }[] = [];
  const add = (f: (typeof findings)[number]) => findings.push({ ...f, email: emails[f.uid], ownerEmail: f.owner ? emails[f.owner] : undefined });

  // S1: ربط بمنشأة بلا سجل موظف عندها (لا الهاتف ولا الويب ينشئان هذا بشكل مشروع)
  for (const [uid, owner] of Object.entries<any>(map || {})) {
    if (skip(uid) || typeof owner !== 'string') continue;
    const emp = sales?.[owner]?.employees?.[uid];
    const team = teams?.[owner]?.[uid];
    if (!emp && !team) add({ kind: 'S1_self_join', severity: 'high', uid, owner, detail: 'ربط في employeeOwnerMap بلا سجل موظف عند المنشأة' });
    // S2: الحساب المربوط له منشأة خاصة به: إما ضحية رُبطت بمهاجم، أو مالك ربط نفسه بمنشأة أخرى
    if (users?.[uid]?.companyInfo || sales?.[uid]?.ownerProfile)
      add({ kind: 'S2_owner_mapped', severity: 'high', uid, owner, detail: 'حساب له منشأته الخاصة ومربوط كموظف في منشأة أخرى' });
  }

  // S4: سجلات موظفين بأدوار غير معروفة (ترقية ذاتية) أو ربط يشير لمنشأة أخرى
  for (const [owner, s] of Object.entries<any>(sales || {})) {
    for (const [uid, emp] of Object.entries<any>(s?.employees || {})) {
      if (skip(uid)) continue;
      if (emp?.role !== 'cashier' && emp?.role !== 'manager')
        add({ kind: 'S4_role_tampered', severity: 'high', uid, owner, detail: `دور غير متوقع في سجل الموظف: ${JSON.stringify(emp?.role)}` });
      if (map?.[uid] && map[uid] !== owner) add({ kind: 'S4_map_mismatch', severity: 'medium', uid, owner, detail: `الربط يشير إلى ${map[uid]}` });
    }
  }

  // S3: اشتراك مدفوع بلا تفعيل مسجّل من لوحة الإدارة
  const activated = new Set(Object.values<any>(adminLogs || {}).filter((l) => l?.action === 'subscription_updated').map((l) => l.targetUid));
  for (const [uid, u] of Object.entries<any>(users || {})) {
    if (skip(uid)) continue;
    for (const node of ['subscription', 'webSubscription']) {
      if (paidUntilOf(u?.[node]) > Date.now() && !activated.has(uid))
        add({ kind: 'S3_unlogged_paid_plan', severity: 'medium', uid, detail: `${node}: ${JSON.stringify(u[node])} بلا سجل تفعيل في adminLogs` });
    }
  }

  const out = {
    scannedAt: new Date().toISOString(),
    note:
      'adminLogs كان مرفوضاً بالقواعد المنشورة قبل المرحلة 1، فغياب سجل التفعيل وحده لا يثبت الاستغلال: قارن S3 بسجل التفعيل في واتساب.',
    counts: findings.reduce<Record<string, number>>((m, f) => ((m[f.kind] = (m[f.kind] || 0) + 1), m), {}),
    findings,
    signupsByDay,
  };
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
};

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
