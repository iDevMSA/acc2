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

/* ───────── المرحلة 2: نطاق الفرع، وجهة التجارة، ونقطة البيع من الخادم ───────── */
const MBR = `${MEM}.child('branchId')`;
/** العضو غير مقيّد بفرع (المحاسب، المدقق...) */
const noBranch = or(`!${MBR}.exists()`, `${MBR}.val() === ''`);
/** الفرع b ضمن نطاق العضو: كل الفروع لغير المقيّد، وفرعه فقط لمدير الفرع */
const myBranch = (b) => or(noBranch, `${MBR}.val() === ${b}`);
/** إدارة نقطة البيع لعنصر في الفرع b (قبل الكتابة وبعدها: لا ينقل مدير عنصراً من فرع غيره أو إليه) */
const posEdit = (o, before, after) =>
  and(editAny(o, 'pos'), or('!data.exists()', myBranch(before)), or('!newData.exists()', myBranch(after)));
const whBranch = (o, x) => `root.child('sales').child(${o}).child('warehouses').child(${x}.child('warehouseId').val()).child('branchId').val()`;
const prodBranch = (o, x) =>
  `root.child('sales').child(${o}).child('warehouses').child(root.child('sales').child(${o}).child('products').child(${x}).child('warehouseId').val()).child('branchId').val()`;
/** الخادم وحده يكتب الفاتورة والمخزون ومجاميع الجلسة حين يفعّل المالك "البيع من الخادم فقط" */
const directPos = (o) => `root.child('sales').child(${o}).child('posSettings').child('serverOnly').val() !== true`;
/** محاسب المبيعات لا يلمس فواتير الشراء، ومحاسب المشتريات لا يلمس فواتير البيع */
const TS = `${MEM}.child('tradeSide').val()`;
const sideOk = (x, field, sale, purchase) =>
  or(
    `!${x}.exists()`,
    `!${MEM}.child('tradeSide').exists()`,
    and(`${TS} === 'sale'`, or(...sale.map((k) => `${x}.child('${field}').val() === '${k}'`))),
    and(`${TS} === 'purchase'`, or(...purchase.map((k) => `${x}.child('${field}').val() === '${k}'`))),
  );
const tradeDoc = (o, field, sale, purchase) => ({
  '.read': viewAny(o, 'trade'),
  $id: { '.write': and(editAny(o, 'trade'), sideOk('data', field, sale, purchase), sideOk('newData', field, sale, purchase)) },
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
          invoices: tradeDoc(O, 'kind', ['sale', 'saleReturn'], ['purchase', 'purchaseReturn']),
          quotes: tradeDoc(O, 'side', ['sale'], ['purchase']),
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
        // عضو غير مقيّد بفرع بصلاحية عرض نقطة البيع (محاسب، مدقق) يقرأ كل بياناتها. مدير الفرع: فرعه فقط (أدناه)
        '.read': or(`auth != null && (auth.uid === ${O} || ${isAdmin})`, and(viewAny(O, 'pos'), noBranch)),
        '.write': isOwner(O),
        // قراءة لموظف الصندوق: ما تحتاجه شاشة البيع فقط. والإدارة لمن له تعديل نقطة البيع، في فرعه إن كان مقيّداً بفرع
        branches: {
          '.read': isMember(O),
          $branchId: { '.write': and(editAny(O, 'pos'), or(noBranch, and(`${MBR}.val() === $branchId`, 'data.exists()', 'newData.exists()'))) },
        },
        warehouses: {
          '.read': isMember(O),
          $whId: { '.write': posEdit(O, "data.child('branchId').val()", "newData.child('branchId').val()") },
        },
        productCategories: { '.read': isMember(O), '.write': and(editAny(O, 'pos'), noBranch) },
        settings: { '.read': or(isMember(O), isMem(O)), '.write': editAny(O, 'settings') },
        taxSettings: { '.read': or(isMember(O), isMem(O)), '.write': editAny(O, 'taxes') },
        // سياسة نقطة البيع (حد الخصم، البيع من الخادم فقط): المالك وحده يكتبها
        posSettings: { '.read': or(isMember(O), isMem(O)) },
        warehouseLinks: { '.read': isMember(O), '.write': and(editAny(O, 'pos'), noBranch) },
        productMeta: { '.read': isMember(O), '.write': editAny(O, 'pos') },
        stockTransfers: { '.write': and(editAny(O, 'pos'), noBranch) },
        barcodeCatalog: {
          '.read': isMember(O),
          '.write': editAny(O, 'pos'),
          // ذاكرة الباركود: الموظف يضيف ولا يعدّل
          $code: { '.write': and(isMember(O), '!data.exists()', 'newData.exists()') },
        },
        products: {
          '.read': isMember(O),
          $productId: {
            '.write': posEdit(O, whBranch(O, 'data'), whBranch(O, 'newData')),
            // البيع المباشر (قبل تفعيل "الخادم فقط") ينقص الكمية فقط
            quantity: {
              '.write': and(
                isMember(O),
                directPos(O),
                'newData.isNumber()',
                "(data.exists() && newData.val() <= data.val()) || (!data.exists() && newData.val() <= 0)",
              ),
            },
          },
        },
        // التكلفة منفصلة عن المنتج: لا يقرؤها الكاشير (الخادم يقرؤها عند البيع)
        itemCosts: {
          '.read': and(or(editAny(O, 'pos'), viewAny(O, 'stock', 'accounts', 'reports')), noBranch),
          $productId: {
            '.read': and(editAny(O, 'pos'), myBranch(prodBranch(O, '$productId'))),
            '.write': and(editAny(O, 'pos'), myBranch(prodBranch(O, '$productId'))),
          },
        },
        cashRegisters: {
          '.read': isMember(O),
          $regId: {
            '.write': posEdit(O, "data.child('branchId').val()", "newData.child('branchId').val()"),
            sessionOpen: { '.write': and(isMember(O), inReg(O, '$regId'), 'newData.isBoolean()', or(directPos(O), 'newData.val() === true')) },
          },
        },
        invoiceSequence: {
          '.read': isMember(O),
          '.write': and(
            isMember(O),
            directPos(O),
            "(!data.exists() && newData.val() === 1) || (data.exists() && newData.val() === data.val() + 1)",
          ),
        },
        // الموظف يقرأ سجله فقط، ولا يكتب في الموظفين أبداً (لا ترقية ذاتية). مدير الفرع يقرأ موظفي فرعه
        employees: {
          '.indexOn': ['branchId'],
          '.read': and(editAny(O, 'pos'), "query.orderByChild === 'branchId'", `query.equalTo === ${MBR}.val()`),
          $empUid: { '.read': and(isMember(O), 'auth.uid === $empUid') },
        },
        ownerProfile: { '.read': isMember(O) },
        // الفواتير: الكاشير لا يقرأ إلا فواتيره، ومدير الفرع فواتير فرعه. الإنشاء المباشر قبل "الخادم فقط" فقط
        invoices: {
          '.indexOn': ['createdByUid', 'cashRegisterId', 'branchId'],
          '.read': or(
            and(isMember(O), "query.orderByChild === 'createdByUid'", 'query.equalTo === auth.uid'),
            and(viewAny(O, 'pos'), "query.orderByChild === 'branchId'", `query.equalTo === ${MBR}.val()`),
          ),
          $invoiceId: {
            '.read': or(and(isMember(O), "data.child('createdByUid').val() === auth.uid"), and(viewAny(O, 'pos'), myBranch("data.child('branchId').val()"))),
            '.write': and(
              isMember(O),
              directPos(O),
              '!data.exists()',
              "newData.child('createdByUid').val() === auth.uid",
              `newData.child('ownerUid').val() === ${O}`,
              inReg(O, "newData.child('cashRegisterId').val()"),
            ),
          },
        },
        // جلسات الصندوق: الكاشير يفتح جلسته بلا مجاميع (المجاميع والإغلاق من الخادم)، ولا يرى جلسات غيره
        posSessions: {
          '.indexOn': ['cashierUid', 'registerId', 'branchId'],
          '.read': or(
            and(isMember(O), "query.orderByChild === 'cashierUid'", 'query.equalTo === auth.uid'),
            and(viewAny(O, 'pos'), "query.orderByChild === 'branchId'", `query.equalTo === ${MBR}.val()`),
          ),
          $sessionId: {
            '.read': or(and(isMember(O), "data.child('cashierUid').val() === auth.uid"), and(viewAny(O, 'pos'), myBranch("data.child('branchId').val()"))),
            '.write': and(
              isMember(O),
              "newData.child('cashierUid').val() === auth.uid",
              or(
                and(
                  '!data.exists()',
                  inReg(O, "newData.child('registerId').val()"),
                  `newData.child('branchId').val() === root.child('sales').child(${O}).child('cashRegisters').child(newData.child('registerId').val()).child('branchId').val()`,
                  "newData.child('openingCash').isNumber()",
                  "newData.child('openingCash').val() >= 0",
                  ...['closedAt', 'closedAtMs', 'running', 'late', 'totals', 'countedCash', 'postError', 'closedByUid'].map((k) => `!newData.child('${k}').exists()`),
                ),
                // التحديث المباشر (المسار القديم قبل "الخادم فقط")
                and(
                  directPos(O),
                  "data.child('cashierUid').val() === auth.uid",
                  "!data.child('closedAt').exists()",
                  "!data.child('closedAtMs').exists()",
                  "newData.child('registerId').val() === data.child('registerId').val()",
                  "newData.child('openedAt').val() === data.child('openedAt').val()",
                  "newData.child('openingCash').val() === data.child('openingCash').val()",
                ),
              ),
            ),
          },
        },
        // طابور البيع: الكاشير يضيف طلباً باسمه ولا يعدّله، والخادم يعالجه (members/posQueueSale)
        posQueue: {
          '.indexOn': ['createdByUid', 'sessionId'],
          '.read': and(or(isMember(O), isMem(O)), "query.orderByChild === 'createdByUid'", 'query.equalTo === auth.uid'),
          $id: {
            '.read': and(or(isMember(O), isMem(O)), "data.child('createdByUid').val() === auth.uid"),
            '.write': and(or(isMember(O), isMem(O)), '!data.exists()', "newData.child('createdByUid').val() === auth.uid"),
            '.validate': and(
              "newData.hasChildren(['sessionId', 'registerId', 'items', 'createdByUid'])",
              "!newData.child('status').exists()",
              "!newData.child('invoiceId').exists()",
            ),
          },
        },
        // طلبات الموافقة (خصم فوق الحد، مرتجع): الكاشير يطلب باسمه وفرعه، والبت عبر الدالة posDecide
        approvals: {
          '.indexOn': ['requestedBy', 'branchId', 'status'],
          '.read': or(
            and(isMember(O), "query.orderByChild === 'requestedBy'", 'query.equalTo === auth.uid'),
            and(editAny(O, 'pos'), "query.orderByChild === 'branchId'", `query.equalTo === ${MBR}.val()`),
          ),
          $id: {
            '.read': or(and(isMember(O), "data.child('requestedBy').val() === auth.uid"), and(editAny(O, 'pos'), myBranch("data.child('branchId').val()"))),
            '.write': and(
              isMember(O),
              '!data.exists()',
              "newData.child('requestedBy').val() === auth.uid",
              "newData.child('status').val() === 'pending'",
              "newData.child('type').val() === 'discount' || newData.child('type').val() === 'return'",
              `newData.child('branchId').val() === ${emp(O)}.child('branchId').val()`,
              "!newData.child('usedBy').exists()",
              "!newData.child('decidedBy').exists()",
            ),
          },
        },
        // المرتجعات: الخادم يكتبها. المنفّذ يرى مرتجعاته، ومدير الفرع مرتجعات فرعه
        returns: {
          '.indexOn': ['byUid', 'branchId'],
          '.read': or(
            and(isMember(O), "query.orderByChild === 'byUid'", 'query.equalTo === auth.uid'),
            and(viewAny(O, 'pos'), "query.orderByChild === 'branchId'", `query.equalTo === ${MBR}.val()`),
          ),
        },
        // يكتبها الخادم وحده ولا يقرؤها الموظف: تكلفة كل فاتورة، الكميات المرتجعة، الطلبات المعلّقة، الجلسة المفتوحة
        posCosts: {},
        posSessionCosts: {},
        returnedQty: {},
        posQueuePending: {},
        registerOpenSession: {},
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
      // المالك يقرأ أعضاءه، والمفوَّض بإدارة الفريق يقرأ أعضاء منشأته (الكتابة عبر الدوال فقط)
      '.read': and(
        'auth != null',
        "query.orderByChild === 'ownerUid'",
        or('query.equalTo === auth.uid', and(`query.equalTo === ${MEM}.child('ownerUid').val()`, `${MEM}.child('manageTeam').val() === true`, `${MEM}.child('active').val() === true`)),
      ),
      $uid: {
        '.read': or(
          "auth != null && (auth.uid === $uid || data.child('ownerUid').val() === auth.uid)",
          and('auth != null', `data.child('ownerUid').val() === ${MEM}.child('ownerUid').val()`, `${MEM}.child('manageTeam').val() === true`, `${MEM}.child('active').val() === true`),
        ),
      },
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
