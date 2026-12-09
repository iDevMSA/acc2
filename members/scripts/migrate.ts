// ترحيل المرحلة 1 — إضافي فقط، لا يحذف شيئاً:
//   1) memberships من موظفي نقطة البيع الحاليين (ربط + سجل موظف متطابقان فقط)
//   2) billing/{uid} من الاشتراكين لكل مستخدم
//   3) usage/{uid}: عدّ الزبائن والقيود لحدود الخطة المجانية
// افتراضياً تجربة بلا كتابة. للتنفيذ: npm run migrate -- --apply
import { Membership, recountUsage, syncBilling } from '../src/core';
import { ROLES, TeamRole } from '../src/shared/team';
import { adminDb } from './admin';

const apply = process.argv.includes('--apply');

const main = async () => {
  const db = adminDb(!apply);
  const map: Record<string, string> = (await db.get('employeeOwnerMap')) || {};
  const memberships: Record<string, any> = (await db.get('memberships')) || {};
  const report = { membershipsCreated: [] as string[], skippedNoEmployeeRecord: [] as string[], billing: 0, usage: 0 };

  for (const [uid, owner] of Object.entries(map)) {
    if (memberships[uid] || typeof owner !== 'string') continue;
    const emp = await db.get(`sales/${owner}/employees/${uid}`);
    if (!emp) {
      // ربط بلا سجل موظف: لا نرحّله أبداً (قد يكون استغلالاً للثغرة S1) — يظهر في security-scan
      report.skippedNoEmployeeRecord.push(`${uid} → ${owner}`);
      continue;
    }
    const role: TeamRole = emp.role === 'manager' ? 'branchManager' : 'cashier';
    const now = new Date().toISOString();
    const m: Membership = {
      ownerUid: owner,
      role,
      perms: ROLES[role].perms,
      name: String(emp.name || ''),
      email: String(emp.email || ''),
      phone: emp.phone || null,
      branchId: emp.branchId || null,
      cashRegisterId: role === 'cashier' ? emp.cashRegisterId || null : null,
      active: emp.active !== false,
      createdAt: now,
      updatedAt: now,
      createdBy: 'migration',
      v: 1,
    };
    await db.update({ [`memberships/${uid}`]: m });
    report.membershipsCreated.push(`${uid} → ${owner} (${role})`);
  }

  const users: Record<string, any> = (await db.get('users')) || {};
  for (const uid of Object.keys(users)) {
    await syncBilling(db, uid);
    report.billing++;
    await recountUsage(db, uid);
    report.usage++;
  }

  console.log(JSON.stringify(report, null, 2));
  if (!apply) {
    console.log(`\nتجربة فقط — ${Object.keys(db.planned).length} كتابة كانت ستُنفَّذ. للتنفيذ: npm run migrate -- --apply`);
  }
  process.exit(0);
};

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
