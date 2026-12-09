// يولّد firebase/database.rules.json — لا تعدّل ملف JSON يدوياً، عدّل هذا الملف ثم:
//   node firebase/rules-src/build.mjs
//
// المرحلة صفر من خطة أمن منصتي (2026-12-09):
// - لا أحد يربط نفسه بمنشأة غيره (employeeOwnerMap يكتبه المالك فقط، ولموظف سجّله هو).
// - الموظف لا يملك إلا ما تحتاجه شاشة البيع، وحذف سجله يسحب الوصول فوراً.
// - الاشتراك لا يرفعه إلا الأدمن.
// - الفاتورة لا يعدّلها الكاشير بعد إنشائها، والجلسة لا تتغير بعد إغلاقها.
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
        companyInfo: { '.read': isMember(O) },
        subscription: subscriptionRule,
        webSubscription: subscriptionRule,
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
        '.read': `auth != null && (auth.uid === ${O} || ${isAdmin})`,
        '.write': isOwner(O),
        // قراءة للموظف: ما تحتاجه شاشة البيع فقط
        branches: { '.read': isMember(O) },
        warehouses: { '.read': isMember(O) },
        productCategories: { '.read': isMember(O) },
        settings: { '.read': isMember(O) },
        taxSettings: { '.read': isMember(O) },
        warehouseLinks: { '.read': isMember(O) },
        productMeta: { '.read': isMember(O) },
        barcodeCatalog: {
          '.read': isMember(O),
          // ذاكرة الباركود: الموظف يضيف ولا يعدّل
          $code: { '.write': and(isMember(O), '!data.exists()', 'newData.exists()') },
        },
        products: {
          '.read': isMember(O),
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
    appUpdate: {
      '.read': true,
      '.write': `auth != null && ${isAdmin}`,
    },
  },
};

const out = new URL('../database.rules.json', import.meta.url);
writeFileSync(out, JSON.stringify(rules, null, 2) + '\n');
console.log('wrote', out.pathname);
