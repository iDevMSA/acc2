// الفريق والصلاحيات: محرك واحد لكل الأنشطة. الصلاحية = قسم × مستوى (لا / عرض / تعديل)،
// والدور قالب جاهز من الصلاحيات يعدّله المالك.
//
// memberships/{memberUid} ← العضوية: المنشأة والدور والصلاحيات. تكتبه دوال الخادم وحدها (codebase: members)
// employeeOwnerMap/{memberUid} = ownerUid ← مرآة يقرؤها تطبيق الهاتف، تكتبها الدالة
// sales/{ownerUid}/employees/{uid} ← لأدوار نقطة البيع فقط حتى يراهم تطبيق الهاتف، تكتبه الدالة
//
// قواعد Firebase تقرأ memberships مباشرة وتمنح كل قسم حسب مستواه (firebase/rules-src/build.mjs).
// هذا الملف منسوخ حرفياً إلى members/src/shared/team.ts (npm run sync هناك).

export type TeamRole =
  | 'financialManager'
  | 'accountant'
  | 'salesAccountant'
  | 'purchasesAccountant'
  | 'branchManager'
  | 'storekeeper'
  | 'cashier'
  | 'receptionist'
  | 'viewer';
export type Area = 'accounts' | 'cash' | 'trade' | 'stock' | 'pos' | 'reports' | 'taxes' | 'payroll' | 'budget' | 'settings' | 'audit';
/** sell: تشغيل صندوق نقطة البيع فقط (للكاشير) — لا يقرأ ولا يدير بيانات نقطة البيع كاملة. لقسم نقطة البيع وحده */
export type Level = 'none' | 'sell' | 'view' | 'edit';
/** جهة التجارة المسموحة للعضو: فواتير البيع فقط أو الشراء فقط. null = الاثنتان */
export type TradeSide = 'sale' | 'purchase';
export type Perms = Record<Area, Level>;

export interface TeamMember {
  uid: string;
  name: string;
  email: string;
  phone?: string | null;
  role: TeamRole;
  perms: Perms;
  /** مدير الفرع وكاشيره مقيّدان بفرع */
  branchId?: string | null;
  /** محاسب المبيعات لا يكتب فواتير شراء، ومحاسب المشتريات لا يكتب فواتير بيع */
  tradeSide?: TradeSide | null;
  /** مفوَّض بإدارة الفريق (ضمن صلاحياته وفرعه). يمنحه المالك وحده */
  manageTeam?: boolean;
  cashRegisterId?: string | null;
  active: boolean;
  /** هل لديه أي صلاحية تعديل (تستخدمه قواعد Firebase) */
  canWrite: boolean;
  createdAt: string;
  updatedAt?: string;
}

export const AREAS: { id: Area; label: string; hint: string; viewOnly?: boolean; sell?: boolean }[] = [
  { id: 'accounts', label: 'الحسابات والقيود', hint: 'دليل الحسابات، القيود، كشوف الحسابات' },
  { id: 'cash', label: 'الصناديق والسندات والشيكات', hint: 'سندات القبض والصرف، الصناديق والبنوك، الشيكات' },
  { id: 'trade', label: 'الفواتير والعروض والإشعارات', hint: 'فواتير البيع والشراء والمرتجعات، العروض والطلبيات' },
  { id: 'stock', label: 'المخازن والأصناف', hint: 'الأصناف، حركات المخزون، الجرد' },
  { id: 'pos', label: 'نقطة البيع', hint: 'بيع: الصندوق فقط. عرض/تعديل: الفروع والصناديق والمنتجات والفواتير (مدير الفرع: فرعه فقط)', sell: true },
  { id: 'reports', label: 'التقارير والرسوم البيانية', hint: 'كل التقارير المالية والمخزنية', viewOnly: true },
  { id: 'taxes', label: 'الضرائب والفوترة الإلكترونية', hint: 'الإقرار الضريبي وإعدادات الضريبة' },
  { id: 'payroll', label: 'الرواتب', hint: 'مسيرات الرواتب' },
  { id: 'budget', label: 'الموازنة والمشتريات', hint: 'الاعتمادات والمناقلات، طلبات الشراء واعتمادها، الارتباط وأوامر الشراء والصرف' },
  { id: 'settings', label: 'الإعدادات', hint: 'معلومات الشركة، العملة، أسعار الصرف، التنبيهات' },
  { id: 'audit', label: 'سجل التعديلات', hint: 'من غيّر ماذا ومتى', viewOnly: true },
];

const P = (o: Partial<Perms>): Perms => ({
  accounts: 'none',
  cash: 'none',
  trade: 'none',
  stock: 'none',
  pos: 'none',
  reports: 'none',
  taxes: 'none',
  payroll: 'none',
  budget: 'none',
  settings: 'none',
  audit: 'none',
  ...o,
});

export const ROLES: Record<TeamRole, { label: string; description: string; perms: Perms; pos: boolean; tradeSide?: TradeSide }> = {
  financialManager: {
    label: 'مدير مالي',
    description: 'يشرف على كل الأقسام المالية والمخزون ونقطة البيع، ويرى التقارير وسجل التعديلات',
    pos: false,
    perms: P({ accounts: 'edit', cash: 'edit', trade: 'edit', stock: 'edit', pos: 'view', reports: 'view', taxes: 'edit', payroll: 'edit', budget: 'edit', settings: 'view', audit: 'view' }),
  },
  accountant: {
    label: 'محاسب',
    description: 'القيود والسندات والفواتير والضرائب والرواتب، ويرى التقارير وسجل التعديلات',
    pos: false,
    perms: P({ accounts: 'edit', cash: 'edit', trade: 'edit', stock: 'view', pos: 'view', reports: 'view', taxes: 'edit', payroll: 'edit', budget: 'edit', audit: 'view' }),
  },
  salesAccountant: {
    label: 'محاسب مبيعات',
    description: 'فواتير البيع والعروض وسندات القبض، ويرى فواتير نقطة البيع والتقارير',
    pos: false,
    tradeSide: 'sale',
    perms: P({ accounts: 'view', cash: 'edit', trade: 'edit', stock: 'view', pos: 'view', reports: 'view' }),
  },
  purchasesAccountant: {
    label: 'محاسب مشتريات',
    description: 'فواتير الشراء وطلبات الشراء والموردين وسندات الصرف، ويرى المخزون والتقارير',
    pos: false,
    tradeSide: 'purchase',
    perms: P({ accounts: 'view', cash: 'edit', trade: 'edit', stock: 'view', reports: 'view', budget: 'edit' }),
  },
  branchManager: {
    label: 'مدير فرع',
    description: 'يدير نقطة البيع والمخزون والفواتير في فرعه، ويقبض ويصرف',
    pos: true,
    perms: P({ accounts: 'view', cash: 'edit', trade: 'edit', stock: 'edit', pos: 'edit', reports: 'view' }),
  },
  storekeeper: {
    label: 'أمين مستودع',
    description: 'الأصناف وحركات المخزون والجرد فقط، بلا حسابات ولا أرباح',
    pos: false,
    perms: P({ stock: 'edit' }),
  },
  cashier: {
    label: 'كاشير',
    description: 'البيع من صندوقه في نقطة البيع فقط',
    pos: true,
    perms: P({ pos: 'sell' }),
  },
  receptionist: {
    label: 'موظف استقبال',
    description: 'يصدر فواتير البيع ويقبض من العملاء (مثل استقبال العيادة)',
    pos: false,
    tradeSide: 'sale',
    perms: P({ accounts: 'view', cash: 'edit', trade: 'edit' }),
  },
  viewer: {
    label: 'مدقق (عرض فقط)',
    description: 'يرى كل شيء ولا يعدّل: مناسب للمراجع أو المدقق الخارجي',
    pos: false,
    perms: P({ accounts: 'view', cash: 'view', trade: 'view', stock: 'view', pos: 'view', reports: 'view', taxes: 'view', payroll: 'view', budget: 'view', settings: 'view', audit: 'view' }),
  },
};

/** ترتيب الأدوار في شاشة الفريق */
export const ROLE_ORDER: TeamRole[] = [
  'financialManager',
  'accountant',
  'salesAccountant',
  'purchasesAccountant',
  'branchManager',
  'storekeeper',
  'cashier',
  'receptionist',
  'viewer',
];

export const isTeamRole = (r: unknown): r is TeamRole => typeof r === 'string' && r in ROLES;

const LEVELS: Level[] = ['none', 'sell', 'view', 'edit'];

/** المستويات المتاحة لقسم: "بيع" لنقطة البيع وحدها، و"عرض فقط" للأقسام التي لا تُعدَّل */
export const levelsOf = (a: { viewOnly?: boolean; sell?: boolean }): Level[] =>
  a.viewOnly ? ['none', 'view'] : a.sell ? ['none', 'sell', 'view', 'edit'] : ['none', 'view', 'edit'];

/** صلاحيات صالحة فقط: كل قسم بمستوى معروف، والأقسام "عرض فقط" لا تُمنح تعديلاً */
export const sanitizePerms = (role: TeamRole, perms: unknown): Perms => {
  const src = (perms && typeof perms === 'object' ? perms : {}) as Record<string, unknown>;
  const out = { ...ROLES[role].perms };
  AREAS.forEach((a) => {
    const v = src[a.id];
    const allowed = levelsOf(a);
    if (typeof v === 'string' && (LEVELS as string[]).includes(v)) {
      if (allowed.includes(v as Level)) out[a.id] = v as Level;
      else if (a.viewOnly && v === 'edit') out[a.id] = 'view';
    }
    if (!allowed.includes(out[a.id])) out[a.id] = 'none';
  });
  return out;
};

/** الأقسام التي تقرأ دفتر الأستاذ (الحسابات والقيود): كل الأقسام المالية. أمين المستودع والكاشير لا يقرؤونه */
export const LEDGER_AREAS: Area[] = ['accounts', 'cash', 'trade', 'reports', 'taxes', 'payroll', 'budget'];
export const readsLedger = (member: TeamMember | null) => !member || LEDGER_AREAS.some((a) => member.perms[a] !== 'none');

/** فروع users/{owner}/erp والأقسام التي تقرؤها — نفس خريطة firebase/rules-src/build.mjs */
const ERP_READ: Record<string, Area[] | 'ledger' | 'all'> = {
  accountMeta: 'ledger',
  closings: 'ledger',
  insights: ['reports'],
  settings: 'all',
  rates: 'all',
  profile: 'all',
  invoices: ['trade'],
  quotes: ['trade'],
  notes: ['trade'],
  vouchers: ['cash'],
  cheques: ['cash'],
  cashboxes: ['cash'],
  stockMoves: ['stock'],
  items: ['stock', 'trade', 'pos'],
  warehouses: ['stock', 'trade', 'pos'],
  payrolls: ['payroll'],
  budgets: ['budget'],
  budgetTransfers: ['budget'],
  commitments: ['budget'],
  approvalLevels: ['budget'],
  posPostings: ['pos', 'accounts'],
};
export const ERP_NODES = Object.keys(ERP_READ);
export const canReadErp = (member: TeamMember | null, node: string) => {
  if (!member) return true;
  const r = ERP_READ[node];
  if (!r) return false;
  if (r === 'all') return true;
  if (r === 'ledger') return readsLedger(member);
  return r.some((a) => member.perms[a] !== 'none');
};

export const LEVEL_LABELS: Record<Level, string> = { none: 'لا', sell: 'بيع', view: 'عرض', edit: 'تعديل' };

// "بيع" لا يمنح عرض بيانات القسم: الكاشير يرى صندوقه فقط
const LEVEL_RANK: Record<Level, number> = { none: 0, sell: 0.5, view: 1, edit: 2 };

/** جهة التجارة: من المدخل إن كان صالحاً، وإلا من قالب الدور */
export const sanitizeTradeSide = (role: TeamRole, v: unknown): TradeSide | null =>
  v === 'sale' || v === 'purchase' ? v : v === null || v === 'all' ? null : ROLES[role].tradeSide || null;

/** يشغّل صندوق بيع (له سجل موظف في sales/{owner}/employees) */
export const operatesRegister = (role: TeamRole, perms: Perms) => ROLES[role].pos && perms.pos !== 'none';

export const canWriteAny = (perms: Perms) => Object.values(perms).some((l) => l === 'edit');

export const parseMember = (uid: string, j: any): TeamMember => {
  const role: TeamRole = isTeamRole(j?.role) ? j.role : 'cashier';
  const perms = sanitizePerms(role, j?.perms);
  return {
    uid,
    name: j?.name || '',
    email: j?.email || '',
    phone: j?.phone || null,
    role,
    perms,
    branchId: j?.branchId || null,
    tradeSide: j?.tradeSide === 'sale' || j?.tradeSide === 'purchase' ? j.tradeSide : null,
    manageTeam: j?.manageTeam === true,
    cashRegisterId: j?.cashRegisterId || null,
    active: j?.active !== false,
    canWrite: canWriteAny(perms),
    createdAt: j?.createdAt || '',
    updatedAt: j?.updatedAt || '',
  };
};

/** member = null ⇒ المالك (كل الصلاحيات) */
export const can = (member: TeamMember | null, area: Area, level: Level = 'view') =>
  !member || LEVEL_RANK[member.perms[area]] >= LEVEL_RANK[level];

/* ───────── ربط الصفحات بالأقسام ───────── */

const PATH_AREAS: [RegExp, Area | 'owner' | 'any'][] = [
  [/^\/$/, 'any'],
  [/^\/hub/, 'any'],
  [/^\/alerts/, 'any'],
  [/^\/import/, 'any'],
  [/^\/team/, 'owner'],
  [/^\/einvoice/, 'owner'],
  [/^\/setup/, 'owner'],
  [/^\/settings/, 'settings'],
  [/^\/rates/, 'settings'],
  [/^\/audit/, 'audit'],
  [/^\/(accounts|accounting)/, 'accounts'],
  [/^\/(cashboxes|vouchers|cheques)/, 'cash'],
  [/^\/(trade|notes)/, 'trade'],
  [/^\/warehouses/, 'stock'],
  [/^\/(invoices|pos-admin|pos)/, 'pos'],
  [/^\/(reports|charts)/, 'reports'],
  [/^\/taxes/, 'taxes'],
  [/^\/payroll/, 'payroll'],
  [/^\/(budget|commitments)/, 'budget'],
];

export const areaOfRoute = (pathname: string): Area | 'owner' | 'any' => PATH_AREAS.find(([re]) => re.test(pathname))?.[1] ?? 'any';

export const canOpen = (member: TeamMember | null, pathname: string) => {
  const a = areaOfRoute(pathname);
  if (a === 'any') return true;
  if (a === 'owner') return !member || (member.manageTeam === true && /^\/team/.test(pathname));
  return can(member, a, 'view');
};

/** المستويات التي يستطيع المفوَّض منحها في قسم: حتى مستواه هو (المالك: كل المستويات) */
export const grantableLevels = (manager: TeamMember | null, area: { id: Area; viewOnly?: boolean; sell?: boolean }): Level[] =>
  levelsOf(area).filter((l) => !manager || LEVEL_RANK[l] <= LEVEL_RANK[manager.perms[area.id]]);

export const TRADE_SIDE_LABELS: Record<'all' | TradeSide, string> = { all: 'البيع والشراء', sale: 'البيع فقط', purchase: 'الشراء فقط' };

/* ───────── ربط مسارات الكتابة بالأقسام ───────── */

/** مسار نسبي من users/{owner}/ أو sales/{owner}/ (بادئة "sales/") ← القسم المسؤول عنه */
const areaOfWritePath = (p: string): Area => {
  if (p.startsWith('sales/')) return /^sales\/(taxSettings|settings)/.test(p) ? 'settings' : 'pos';
  if (/^erp\/(invoices|quotes|notes)\//.test(p)) return 'trade';
  if (/^erp\/(vouchers|cheques|cashboxes)\//.test(p) || p.startsWith('cashboxes')) return 'cash';
  if (/^erp\/(stockMoves|items|warehouses)\//.test(p)) return 'stock';
  if (p.startsWith('erp/payrolls')) return 'payroll';
  if (/^erp\/(budgets|budgetTransfers|commitments|approvalLevels)/.test(p)) return 'budget';
  if (/^erp\/(settings|rates|profile)/.test(p) || p.startsWith('companyInfo') || p.startsWith('alerts/settings') || p.startsWith('team/')) return 'settings';
  if (p.startsWith('einvoice')) return 'taxes';
  return 'accounts';
};

// فاتورة واحدة تكتب الفاتورة والقيود وحركات المخزون معاً: القسم "الأعلى" هو صاحب العملية
const AREA_PRIORITY: Area[] = ['budget', 'trade', 'payroll', 'cash', 'stock', 'pos', 'taxes', 'settings', 'accounts'];

export const areaOfWrite = (paths: string[]): Area => {
  const set = new Set(paths.map(areaOfWritePath));
  return AREA_PRIORITY.find((a) => set.has(a)) || 'accounts';
};

// مسارات PosContext نسبية: sales/{العقدة}/... (بلا معرّف المالك)
const SELL_PATHS = /^sales\/(posQueue|posSessions|scanRelay|barcodeCatalog|approvals)\/|^sales\/cashRegisters\/[^/]+\/sessionOpen$/;

/** يرمي خطأ واضحاً إن لم يكن للعضو صلاحية تعديل هذا القسم */
export const assertCanWrite = (member: TeamMember | null, paths: string[]) => {
  if (!member) return;
  // العضو يدير إشعاراته وتنبيهاته المخفية بنفسه
  if (paths.every((p) => /^alerts\/(dismissed|push)\//.test(p))) return;
  // الكاشير (بيع): طلبات البيع والمرتجع، فتح جلسته، المسح عن بُعد، ذاكرة الباركود
  if (member.perms.pos !== 'none' && paths.every((p) => SELL_PATHS.test(p))) return;
  const area = areaOfWrite(paths);
  if (!can(member, area, 'edit')) {
    const label = AREAS.find((a) => a.id === area)?.label || area;
    throw new Error(`ليس لديك صلاحية التعديل في: ${label}`);
  }
};
