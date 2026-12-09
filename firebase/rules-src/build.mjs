// يولّد firebase/database.rules.json — لا تعدّل ملف JSON يدوياً، عدّل هذا الملف ثم:
//   node firebase/rules-src/build.mjs
//
// المرحلة صفر من خطة أمن منصتي (2026-12-09):
// - لا أحد يربط نفسه بمنشأة غيره (employeeOwnerMap يكتبه المالك فقط، ولموظف سجّله هو).
// - الموظف لا يملك إلا ما تحتاجه شاشة البيع، وحذف سجله يسحب الوصول فوراً.
// - الاشتراك لا يرفعه إلا الأدمن.
// - الفاتورة لا يعدّلها الكاشير بعد إنشائها، والجلسة لا تتغير بعد إغلاقها.
//
// المرحلة 1:
// - memberships/{uid} تكتبه دوال الخادم وحدها (members/). العضو النشط يحصل على كل قسم حسب مستواه
//   (نفس الأقسام في web_sales/web/src/lib/team.ts): عرض = قراءة، تعديل = كتابة.
// - حدود الخطة المجانية: إنشاء زبون/مورد أو قيد جديد يُرفض بعد الحد ما لم يكن billing مدفوعاً.
// - audit و billing و usage يكتبها الخادم فقط.
import { writeFileSync } from 'fs';

const ADMIN = "'yDNRRh5Ua5TcgPZMA8WJHhHbR3g1'";
const isAdmin = `auth.uid === ${ADMIN}`;
const or = (...xs) => xs.map((x) => `(${x})`).join(' || ');
const and = (...xs) => xs.map((x) => `(${x})`).join(' && ');

/** موظف نشط في منشأة $ownerUid: ربطه يشير إليها، وله سجل موظف كتبه المالك، وغير موقوف */
const emp = (o) => `root.child('sales').child(${o}).child('employees').child(auth.uid)`;
const isMember = (o) =>
  and(
    'auth != null',
    `auth.uid !== ${o}`,
    `root.child('employeeOwnerMap').child(auth.uid).val() === ${o}`,
    `${emp(o)}.exists()`,
    `${emp(o)}.child('active').val() !== false`,
  );
/** الصندوق ضمن نطاق الموظف: إن لم يُخصَّص له صندوق فكل الصناديق */
const inReg = (o, r) =>
  or(
    `!${emp(o)}.child('cashRegisterId').exists()`,
    `${emp(o)}.child('cashRegisterId').val() === ''`,
    `${emp(o)}.child('cashRegisterId').val() === ${r}`,
  );
const isOwner = (o) => `auth != null && auth.uid === ${o}`;

/* ───────── المرحلة 1: العضوية ───────── */
const MEM = "root.child('memberships').child(auth.uid)";
/** عضو نشط في المنشأة o حسب سجل العضوية */
const isMem = (o) => and('auth != null', `auth.uid !== ${o}`, `${MEM}.child('ownerUid').val() === ${o}`, `${MEM}.child('active').val() === true`);
const lvl = (area) => `${MEM}.child('perms').child('${area}').val()`;
const viewAny = (o, ...areas) => and(isMem(o), or(...areas.flatMap((a) => [`${lvl(a)} === 'view'`, `${lvl(a)} === 'edit'`])));
const editAny = (o, ...areas) => and(isMem(o), or(...areas.map((a) => `${lvl(a)} === 'edit'`)));
/** دفتر الأستاذ (الحسابات والقيود): يقرؤه كل قسم مالي. أمين المستودع والكاشير لا يقرؤونه (LEDGER_AREAS في team.ts) */
const LEDGER = ['accounts', 'cash', 'trade', 'reports', 'taxes', 'payroll', 'budget'];
/** من يكتب قيوداً: كل قسم تُنتج عملياته قيداً (سند، فاتورة، راتب، حركة مخزون، ترحيل جلسة) */
const LEDGER_WRITE = ['accounts', 'cash', 'trade', 'payroll', 'budget', 'taxes', 'stock', 'pos'];
const area = (o, readAreas, writeAreas, extra = {}) => ({
  '.read': viewAny(o, ...readAreas),
  ...(writeAreas.length ? { '.write': editAny(o, ...writeAreas) } : {}),
  ...extra,
});

/** حد الخطة المجانية عند إنشاء عنصر جديد (تحديث الموجود مسموح دائماً) */
const paid = (o) =>
  and(`root.child('billing').child(${o}).child('paidUntil').isNumber()`, `root.child('billing').child(${o}).child('paidUntil').val() > now`);
const underLimit = (o, counter, max) =>
  or(`!root.child('usage').child(${o}).child('${counter}').isNumber()`, `root.child('usage').child(${o}).child('${counter}').val() < ${max}`);
const CHART = ['asset', 'liability', 'equity', 'revenue', 'expense'];
const chartAccount = and(
  or(...CHART.map((c) => `newData.child('category').val() === '${c}'`)),
  "newData.child('entityType').val() !== 'client'",
  "newData.child('entityType').val() !== 'merchant'",
);
const accountLimit = (o) => or('data.exists()', '!newData.exists()', isAdmin, paid(o), chartAccount, underLimit(o, 'accounts', 15));
const operationLimit = (o) => or('data.exists()', '!newData.exists()', isAdmin, paid(o), underLimit(o, 'operations', 100));

/** اشتراك: لا يرفعه إلا الأدمن. المستخدم يكتب الخطة المجانية فقط، أو يعيد كتابة نفس القيم (استعادة نسخة) */
const SUB_FIELDS = ['plan', 'expiresAt', 'lifetimeGranted', 'kind'];
const subscriptionRule = {
  '.validate': or(
    isAdmin,
    and(
      "newData.child('plan').val() === 'free'",
      "newData.child('lifetimeGranted').val() !== true",
      "!newData.child('expiresAt').exists()",
      "!newData.child('kind').exists() || newData.child('kind').val() === 'mobile' || newData.child('kind').val() === 'web'",
    ),
    and(...SUB_FIELDS.map((f) => `newData.child('${f}').val() === data.child('${f}').val()`)),
  ),
  $other: {
    '.validate': or(isAdmin, ...SUB_FIELDS.map((f) => `$other === '${f}'`), 'newData.val() === data.val()'),
  },
};

const O = '$ownerUid';
// المسار الجديد بعد الكتابة (يصلح للكتابة المتعددة المسارات): newData من employeeOwnerMap/$uid ← الجذر
const newRoot = 'newData.parent().parent()';

const rules = {
  rules: {
    users: {
      '.read': isAdmin,
      '.write': isAdmin,
      [O]: {
        '.read': `auth != null && (auth.uid === ${O} || ${isAdmin})`,
        '.write': `auth != null && (auth.uid === ${O} || ${isAdmin})`,
        // الكاشير يطبع اسم الشركة وهاتفها على الإيصال
        companyInfo: { '.read': or(isMember(O), isMem(O)), '.write': editAny(O, 'settings') },
        subscription: { ...subscriptionRule, '.read': isMem(O) },
        webSubscription: { ...subscriptionRule, '.read': isMem(O) },
        accounts: area(O, LEDGER, [], { $id: { '.write': editAny(O, 'accounts', 'cash', 'trade', 'payroll', 'budget'), '.validate': accountLimit(O) } }),
        operations: area(O, LEDGER, [], { $id: { '.write': editAny(O, ...LEDGER_WRITE), '.validate': operationLimit(O) } }),
        accountGroups: area(O, LEDGER, ['accounts']),
        cashboxes: area(O, LEDGER, ['cash']),
        invoices: area(O, ['trade'], ['trade']),
        einvoice: area(O, ['taxes'], ['taxes']),
        alerts: {
          '.read': isMem(O),
          settings: { '.write': editAny(O, 'settings') },
          // كل عضو يدير إشعاراته وما أخفاه بنفسه
          dismissed: { '.write': isMem(O) },
          push: { '.write': isMem(O) },
        },
        erp: {
          accountMeta: area(O, LEDGER, ['accounts']),
          closings: area(O, LEDGER, ['accounts']),
          insights: area(O, ['reports'], []),
          settings: { '.read': isMem(O), '.write': editAny(O, 'settings') },
          rates: { '.read': isMem(O), '.write': editAny(O, 'settings') },
          profile: { '.read': isMem(O), '.write': editAny(O, 'settings') },
          invoices: area(O, ['trade'], ['trade']),
          quotes: area(O, ['trade'], ['trade']),
          notes: area(O, ['trade'], ['trade']),
          vouchers: area(O, ['cash'], ['cash']),
          cheques: area(O, ['cash'], ['cash']),
          cashboxes: area(O, ['cash'], ['cash']),
          stockMoves: area(O, ['stock'], ['stock', 'trade', 'pos']),
          items: area(O, ['stock', 'trade', 'pos'], ['stock']),
          warehouses: area(O, ['stock', 'trade', 'pos'], ['stock']),
          payrolls: area(O, ['payroll'], ['payroll']),
          budgets: area(O, ['budget'], ['budget']),
          budgetTransfers: area(O, ['budget'], ['budget']),
          commitments: area(O, ['budget'], ['budget']),
          approvalLevels: area(O, ['budget'], []),
          posPostings: area(O, ['pos', 'accounts'], ['pos', 'accounts']),
        },
        clientOps: {
          $accountId: {
            '.read': `auth != null && (auth.uid === ${O} || ${isAdmin} || (root.child('clientAccountMap').child(auth.uid).child('ownerUid').val() === ${O} && root.child('clientAccountMap').child(auth.uid).child('accountId').val() === $accountId))`,
          },
        },
      },
    },
    clientAccountMap: {
      $clientUid: {
        '.read': "auth != null && (auth.uid === $clientUid || root.child('clientAccountMap').child($clientUid).child('ownerUid').val() === auth.uid)",
        '.write': "auth != null && auth.uid !== $clientUid && (root.child('clientAccountMap').child($clientUid).child('ownerUid').val() === auth.uid || (!data.exists() && newData.child('ownerUid').val() === auth.uid))",
      },
    },
    employeeOwnerMap: {
      $employeeUid: {
        '.read': "auth != null && (auth.uid === $employeeUid || data.val() === auth.uid)",
        // المالك وحده يكتب الربط، لموظف له سجل في sales/{المالك}/employees (في نفس الكتابة أو قبلها)،
        // ولحساب ليس منشأة قائمة بذاته. الموظف لا يكتب ربط نفسه. الحذف للمالك الحالي فقط.
        '.write': and(
          'auth != null',
          'auth.uid !== $employeeUid',
          '!data.exists() || data.val() === auth.uid',
          or(
            '!newData.exists()',
            and(
              'newData.val() === auth.uid',
              `${newRoot}.child('sales').child(auth.uid).child('employees').child($employeeUid).exists()`,
              "data.exists() || !root.child('users').child($employeeUid).exists()",
              "data.exists() || !root.child('sales').child($employeeUid).child('ownerProfile').exists()",
            ),
          ),
        ),
        '.validate': 'newData.isString()',
      },
    },
    sales: {
      [O]: {
        // عضو بصلاحية عرض نقطة البيع (محاسب، مدير فرع، مدقق) يقرأ كل بياناتها
        '.read': or(`auth != null && (auth.uid === ${O} || ${isAdmin})`, viewAny(O, 'pos')),
        '.write': isOwner(O),
        // قراءة لموظف الصندوق: ما تحتاجه شاشة البيع فقط. والإدارة لمن له تعديل نقطة البيع
        branches: { '.read': isMember(O), '.write': editAny(O, 'pos') },
        warehouses: { '.read': isMember(O), '.write': editAny(O, 'pos') },
        productCategories: { '.read': isMember(O), '.write': editAny(O, 'pos') },
        settings: { '.read': or(isMember(O), isMem(O)), '.write': editAny(O, 'settings') },
        taxSettings: { '.read': or(isMember(O), isMem(O)), '.write': editAny(O, 'taxes') },
        warehouseLinks: { '.read': isMember(O), '.write': editAny(O, 'pos') },
        productMeta: { '.read': isMember(O), '.write': editAny(O, 'pos') },
        stockTransfers: { '.write': editAny(O, 'pos') },
        barcodeCatalog: {
          '.read': isMember(O),
          '.write': editAny(O, 'pos'),
          // ذاكرة الباركود: الموظف يضيف ولا يعدّل
          $code: { '.write': and(isMember(O), '!data.exists()', 'newData.exists()') },
        },
        products: {
          '.read': isMember(O),
          '.write': editAny(O, 'pos'),
          $productId: {
            // البيع ينقص الكمية فقط
            quantity: {
              '.write': and(
                isMember(O),
                'newData.isNumber()',
                "(data.exists() && newData.val() <= data.val()) || (!data.exists() && newData.val() <= 0)",
              ),
            },
          },
        },
        cashRegisters: {
          '.read': isMember(O),
          '.write': editAny(O, 'pos'),
          $regId: {
            sessionOpen: { '.write': and(isMember(O), inReg(O, '$regId'), 'newData.isBoolean()') },
          },
        },
        invoiceSequence: {
          '.read': isMember(O),
          '.write': and(
            isMember(O),
            "(!data.exists() && newData.val() === 1) || (data.exists() && newData.val() === data.val() + 1)",
          ),
        },
        // الموظف يقرأ سجله فقط، ولا يكتب في الموظفين أبداً (لا ترقية ذاتية)
        employees: {
          $empUid: { '.read': and(isMember(O), 'auth.uid === $empUid') },
        },
        ownerProfile: { '.read': isMember(O) },
        // الفواتير: الكاشير ينشئ فاتورة باسمه وعلى صندوقه، ولا يقرأ إلا فواتيره، ولا يعدّل بعد الإنشاء
        invoices: {
          '.indexOn': ['createdByUid', 'cashRegisterId'],
          '.read': and(isMember(O), "query.orderByChild === 'createdByUid'", 'query.equalTo === auth.uid'),
          $invoiceId: {
            '.read': and(isMember(O), "data.child('createdByUid').val() === auth.uid"),
            '.write': and(
              isMember(O),
              '!data.exists()',
              "newData.child('createdByUid').val() === auth.uid",
              `newData.child('ownerUid').val() === ${O}`,
              inReg(O, "newData.child('cashRegisterId').val()"),
            ),
          },
        },
        // جلسات الصندوق (الويب): الكاشير يفتح جلسته ويحدّثها حتى يغلقها، ولا يرى جلسات غيره
        posSessions: {
          '.indexOn': ['cashierUid', 'registerId'],
          '.read': and(isMember(O), "query.orderByChild === 'cashierUid'", 'query.equalTo === auth.uid'),
          $sessionId: {
            '.read': and(isMember(O), "data.child('cashierUid').val() === auth.uid"),
            '.write': and(
              isMember(O),
              "newData.child('cashierUid').val() === auth.uid",
              or(
                and('!data.exists()', "!newData.child('closedAt').exists()", inReg(O, "newData.child('registerId').val()")),
                and(
                  "data.child('cashierUid').val() === auth.uid",
                  "!data.child('closedAt').exists()",
                  "newData.child('registerId').val() === data.child('registerId').val()",
                  "newData.child('openedAt').val() === data.child('openedAt').val()",
                  "newData.child('openingCash').val() === data.child('openingCash').val()",
                ),
              ),
            ),
          },
        },
        scanRelay: {
          $regId: {
            '.read': isMember(O),
            $id: { '.write': and(isMember(O), '!data.exists()', "newData.child('byUid').val() === auth.uid") },
          },
        },
        // سجل نشاط تطبيق الهاتف: الموظف يضيف باسمه فقط
        activityLog: {
          $id: { '.write': and(isMember(O), '!data.exists()', "newData.child('byUid').val() === auth.uid") },
        },
      },
    },
    // العضوية: الخادم وحده يكتبها. العضو يقرأ سجله، والمالك يقرأ أعضاءه (استعلام ownerUid)
    memberships: {
      '.indexOn': ['ownerUid'],
      '.read': "auth != null && query.orderByChild === 'ownerUid' && query.equalTo === auth.uid",
      $uid: { '.read': "auth != null && (auth.uid === $uid || data.child('ownerUid').val() === auth.uid)" },
    },
    billing: { $uid: { '.read': or(`auth != null && (auth.uid === $uid || ${isAdmin})`, isMem('$uid')) } },
    usage: { $uid: { '.read': or(`auth != null && (auth.uid === $uid || ${isAdmin})`, isMem('$uid')) } },
    // سجل التعديلات يكتبه الخادم (members/auditUsers ...): المنفّذ من رمز الدخول نفسه
    audit: {
      $ownerUid: {
        '.indexOn': ['at'],
        '.read': or(`auth != null && (auth.uid === $ownerUid || ${isAdmin})`, viewAny('$ownerUid', 'audit')),
      },
    },
    // سجل لوحة الإدارة (admin.html): إضافة فقط
    adminLogs: {
      '.read': `auth != null && ${isAdmin}`,
      '.indexOn': ['at'],
      $id: { '.write': and(`auth != null && ${isAdmin}`, '!data.exists()') },
    },
    appUpdate: {
      '.read': true,
      '.write': `auth != null && ${isAdmin}`,
    },
  },
};

const out = new URL('../database.rules.json', import.meta.url);
writeFileSync(out, JSON.stringify(rules, null, 2) + '\n');
console.log('wrote', out.pathname);
