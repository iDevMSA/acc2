import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ref, remove, update } from 'firebase/database';
import { db } from '../config/firebase';
import { watchValue } from '../lib/offlineStore';
import { assertCanWrite, canReadErp, ERP_NODES, readsLedger } from '../lib/team';
import { logAudit, valueAt } from '../lib/audit';
import { playSound, soundOfWrite } from '../lib/sounds';
import { useApp } from './AppContext';
import { ImportRow } from '../lib/importer';
import { accountLimitError, operationLimitError } from '../lib/subscription';
import { countsTowardFreeLimit } from '../lib/ledger';
import { BusinessProfile, parseProfile } from '../lib/localization';
import { ChartPlanRow } from '../lib/coaTemplates';
import {
  ApprovalLevel,
  BudgetTransfer,
  Commitment,
  DEFAULT_LEVEL,
  budgetLines,
  fyKeyOf,
  fyRangeOfKey,
  nextLevel,
  parseCommitment,
  parseLevels,
  parseTransfer,
} from '../lib/budget';
import { setPrintProfile } from '../lib/export';
import { findTaxCountry } from '../tax/countries';
import {
  Account,
  AccountBalance,
  AccountGroup,
  CompanyInfo,
  Operation,
  accountToJson,
  balancesByAccount,
  localIso,
  newOperationId,
  nextAccountId,
  setFiscalStartMonth,
  operationToJson,
  parseAccount,
  parseOperation,
  toMain,
} from '../lib/ledger';
import {
  AccountMeta,
  Cashbox,
  Cheque,
  ChequeEvent,
  ChequeStatus,
  ErpSettings,
  StockItem,
  StockMove,
  Voucher,
  Warehouse,
  nextNumber,
  objToList,
  parseCashbox,
  stockLevels,
} from '../lib/erp';
import {
  AccountExtra,
  Invoice,
  Note,
  Payroll,
  Quote,
  QuoteStatus,
  RateEntry,
  INVOICE_LABELS,
  NOTE_LABELS,
  computeTotals,
  lineShare,
  parseLines,
  payrollGross,
  sideOf,
  stockInOf,
} from '../lib/trade';

// مصدر واحد لكل بيانات المحاسبة في الويب: يستمع مرة واحدة لعقد الهاتف وعقد الويب،
// ويقدّم دوال الكتابة التي تحافظ على شكل بيانات التطبيق حرفياً حتى تتزامن في الاتجاهين.

export interface OpDraft {
  accountId: string;
  amount: number;
  currency: string;
  exchangeRate: number;
  statement: string;
  date?: string;
}

type Updates = Record<string, unknown>;

export interface PosSessionPosting {
  sessionId: string;
  /** وصف الجلسة في البيان: الصندوق والكاشير والتاريخ */
  label: string;
  /** تاريخ إغلاق الجلسة (ISO) */
  date: string;
  currency: string;
  /** المقبوض نقداً */
  cash: number;
  /** المقبوض بالشبكة والتحويل */
  nonCash: number;
  /** ضريبة القيمة المضافة ضمن المبيعات */
  vat: number;
}

export interface PosPosting {
  opIds: string[];
  total: number;
  vat: number;
  postedAt: string;
}

interface LedgerContextType {
  ready: boolean;
  accounts: Account[];
  accountsById: Record<string, Account>;
  /** مجموعات الحسابات كما في التطبيق */
  groups: AccountGroup[];
  operations: Operation[];
  /** قيود في السحابة لحسابات محذوفة (لا تدخل في الأرصدة) */
  orphanOperations: Operation[];
  saveCompany: (c: CompanyInfo) => Promise<void>;
  opsByAccount: Record<string, Operation[]>;
  balances: Record<string, AccountBalance>;
  company: CompanyInfo;
  mainCurrency: string;
  /** لقطة الأداء والمخاطر التي يحسبها تطبيق الهاتف (erp/insights) */
  insights: any | null;
  settings: ErpSettings;
  accountMeta: Record<string, AccountMeta>;
  roleOf: (accountId: string) => string;
  /** عدد الحسابات المحسوبة في حد الخطة المجانية (الزبائن والموردون والحسابات العامة) */
  limitedCount: number;
  phoneCashboxes: Cashbox[];
  cashboxes: Cashbox[];
  vouchers: Voucher[];
  warehouses: Warehouse[];
  items: StockItem[];
  moves: StockMove[];
  cheques: Cheque[];
  invoices: Invoice[];
  quotes: Quote[];
  notes: Note[];
  payrolls: Payroll[];
  rates: RateEntry[];
  error: string | null;
  clearError: () => void;

  // الحسابات والقيود (تتزامن مع الهاتف)
  saveAccount: (a: Partial<Account> & { name: string; system?: boolean }, role?: string) => Promise<string>;
  deleteAccount: (id: string) => Promise<void>;
  /** يبني القيود ويرجعها مع مسارات الكتابة دون حفظ — لتجميعها في كتابة ذرّية واحدة */
  buildOps: (drafts: OpDraft[]) => { ops: Operation[]; updates: Updates };
  addOperations: (drafts: OpDraft[]) => Promise<string[]>;
  updateOperation: (op: Operation) => Promise<void>;
  deleteOperations: (ids: string[]) => Promise<void>;
  ensureAccount: (name: string, category: string, type?: string, role?: string) => Promise<string>;

  // الويب فقط
  saveSettings: (s: Partial<ErpSettings>) => Promise<void>;
  setAccountRole: (accountId: string, role: string) => Promise<void>;
  saveCashbox: (b: Partial<Cashbox> & { name: string }) => Promise<string>;
  deleteCashbox: (id: string) => Promise<void>;
  createVoucher: (v: Omit<Voucher, 'id' | 'number' | 'opIds' | 'createdAt'>) => Promise<string>;
  deleteVoucher: (id: string) => Promise<void>;
  saveWarehouse: (w: Partial<Warehouse> & { name: string }) => Promise<string>;
  deleteWarehouse: (id: string) => Promise<void>;
  saveItem: (i: Partial<StockItem> & { name: string }) => Promise<string>;
  /** استيراد زبائن أو موردين من Excel في كتابة واحدة، مع رصيد افتتاحي اختياري للجدد */
  importParties: (rows: ImportRow[], role: 'customer' | 'supplier', openingDate: string) => Promise<{ added: number; updated: number }>;
  importItems: (rows: ImportRow[]) => Promise<{ added: number; updated: number }>;
  deleteItem: (id: string) => Promise<void>;
  createMove: (m: Omit<StockMove, 'id' | 'number' | 'opIds' | 'createdAt'>, drafts: OpDraft[]) => Promise<string>;
  deleteMove: (id: string) => Promise<void>;
  createCheque: (c: Omit<Cheque, 'id' | 'history' | 'createdAt'>, drafts: OpDraft[]) => Promise<string>;
  changeChequeStatus: (
    c: Cheque,
    status: ChequeStatus,
    drafts: OpDraft[],
    extra?: { bankAccountId?: string | null; endorsedToId?: string | null; note?: string },
  ) => Promise<void>;
  deleteCheque: (c: Cheque) => Promise<void>;

  // المستندات التجارية والإدارية (الويب فقط، وأثرها المالي قيود عادية)
  saveAccountMeta: (accountId: string, meta: Partial<AccountExtra>) => Promise<void>;
  createInvoice: (inv: InvoiceInput) => Promise<string>;
  /** جلسات نقطة البيع المرحّلة إلى القيود: sessionId → سجل الترحيل */
  posPostings: Record<string, PosPosting>;
  /** يرحّل مبيعات جلسة نقطة بيع مغلقة إلى القيود بقيد واحد متوازن */
  postPosSession: (s: PosSessionPosting) => Promise<void>;
  deleteInvoice: (id: string) => Promise<void>;
  saveQuote: (q: QuoteInput & { id?: string }) => Promise<string>;
  setQuoteStatus: (id: string, status: QuoteStatus, invoiceId?: string | null) => Promise<void>;
  deleteQuote: (id: string) => Promise<void>;
  createNote: (n: Omit<Note, 'id' | 'number' | 'opIds' | 'createdAt'>) => Promise<string>;
  deleteNote: (id: string) => Promise<void>;
  createPayroll: (p: Omit<Payroll, 'id' | 'number' | 'opIds' | 'createdAt'>) => Promise<string>;
  deletePayroll: (id: string) => Promise<void>;
  saveRate: (r: Omit<RateEntry, 'id' | 'createdAt'> & { id?: string }) => Promise<string>;
  deleteRate: (id: string) => Promise<void>;
  /** قيد إقفال الإيرادات والمصروفات في حساب الأرباح المدوّرة حتى تاريخ */
  closePeriod: (until: string, retainedAccountId: string) => Promise<number>;
  /** إعداد المنشأة (الدولة والقطاع والنشاط والسنة المالية والتقويم) — erp/profile */
  profile: BusinessProfile | null;
  /** يحفظ الإعداد وينشئ حسابات القالب المختارة (الجديدة فقط) ويربط حسابات الإعدادات الفارغة */
  applySetup: (input: SetupInput) => Promise<{ created: number; linked: number }>;
  /* الموازنة والارتباطات والمشتريات */
  appropriations: Record<string, Record<string, number>>;
  budgetTransfers: BudgetTransfer[];
  commitments: Commitment[];
  approvalLevels: ApprovalLevel[];
  saveAppropriations: (fy: string, values: Record<string, number>) => Promise<void>;
  createTransfer: (t: Pick<BudgetTransfer, 'fy' | 'date' | 'fromAccountId' | 'toAccountId' | 'amount' | 'note'>) => Promise<string>;
  saveApprovalLevels: (levels: Array<Omit<ApprovalLevel, 'id' | 'order'> & { id?: string }>) => Promise<void>;
  createCommitment: (c: Pick<Commitment, 'date' | 'accountId' | 'description' | 'amount' | 'supplierId'>) => Promise<string>;
  decideCommitment: (id: string, action: 'approve' | 'reject', note?: string) => Promise<void>;
  orderCommitment: (id: string, o: { supplierId: string; poDate: string; deliveryTerms?: string }) => Promise<void>;
  receiveCommitment: (id: string, r: { receivedDate: string; receivedNote?: string }) => Promise<void>;
  payCommitment: (id: string, p: { amount: number; payAccountId: string; date: string }) => Promise<void>;
  cancelCommitment: (id: string, reason: string) => Promise<void>;
}

export interface SetupInput {
  profile: BusinessProfile;
  /** صفوف القالب المختارة: الجديد يُنشأ، والموجود يُربط فقط */
  rows: ChartPlanRow[];
  /** تغيير العملة الرئيسية (مسموح فقط قبل وجود أي قيود) */
  mainCurrency?: string;
}

export type InvoiceInput = Omit<Invoice, 'id' | 'number' | 'totals' | 'moveIds' | 'opIds' | 'createdAt'>;
export type QuoteInput = Omit<Quote, 'id' | 'number' | 'totals' | 'createdAt'>;

const LedgerContext = createContext<LedgerContextType | undefined>(undefined);

const r2 = (n: number) => Math.round(n * 1e6) / 1e6;

const randomId = (prefix: string) => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const LedgerProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // للمالك: نفسه، ولعضو الفريق: المالك (employeeOwnerMap)
  const { ownerUid, member, actor, webAccess } = useApp();
  const isOwner = !member;
  const uid = ownerUid;

  const [accountsRaw, setAccountsRaw] = useState<any>(undefined);
  const [opsRaw, setOpsRaw] = useState<any>(undefined);
  const [companyRaw, setCompanyRaw] = useState<any>(null);
  const [phoneBoxesRaw, setPhoneBoxesRaw] = useState<any>(null);
  const [erpRaw, setErpRaw] = useState<any>(null);
  const [groupsRaw, setGroupsRaw] = useState<any>(null);
  const [salesCurrency, setSalesCurrency] = useState<string | null>(null);
  const [taxRaw, setTaxRaw] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  // المالك يستمع للشجرة كما هي. عضو الفريق يستمع فقط لما تسمح به صلاحياته
  // (القواعد ترفض الباقي)، وما لا يراه يبقى فارغاً.
  const memberKey = member ? JSON.stringify(member.perms) : '';
  useEffect(() => {
    if (!uid) return;
    const ledger = readsLedger(member);
    const none = (set: (v: any) => void) => {
      set(null);
      return () => undefined;
    };
    const subs = [
      ledger ? watchValue(`users/${uid}/accounts`, setAccountsRaw) : none(setAccountsRaw),
      ledger ? watchValue(`users/${uid}/operations`, setOpsRaw) : none(setOpsRaw),
      watchValue(`users/${uid}/companyInfo`, setCompanyRaw),
      ledger ? watchValue(`users/${uid}/cashboxes`, setPhoneBoxesRaw) : none(setPhoneBoxesRaw),
      ledger ? watchValue(`users/${uid}/accountGroups`, setGroupsRaw) : none(setGroupsRaw),
      watchValue(`sales/${uid}/settings/currency`, (v) => setSalesCurrency(typeof v === 'string' ? v : null)),
      watchValue(`sales/${uid}/taxSettings`, setTaxRaw),
    ];
    if (!member) subs.push(watchValue(`users/${uid}/erp`, setErpRaw));
    else {
      setErpRaw({});
      ERP_NODES.filter((n) => canReadErp(member, n)).forEach((n) =>
        subs.push(watchValue(`users/${uid}/erp/${n}`, (v) => setErpRaw((r: any) => ({ ...(r || {}), [n]: v ?? undefined })), () => undefined)),
      );
    }
    return () => subs.forEach((u) => u());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, memberKey]);

  const accounts = useMemo(
    () => objToList(accountsRaw, parseAccount).sort((a, b) => a.id.localeCompare(b.id)),
    [accountsRaw],
  );
  const accountsById = useMemo(() => Object.fromEntries(accounts.map((a) => [a.id, a])), [accounts]);
  const allOperations = useMemo(
    () => objToList(opsRaw, parseOperation).sort((a, b) => a.date.localeCompare(b.date)),
    [opsRaw],
  );
  // التطبيق يحذف القيود حذفاً ناعماً (deletedAt) فتبقى في السحابة لكنها لا تدخل في رصيده.
  // والهاتف عند حذف حساب يحذف قيوده محلياً فقط وتبقى في السحابة (DataService.deleteAccount)،
  // فلا يحسبها في رصيده. نتجاهلها هنا أيضاً حتى يطابق الرصيد الهاتف، ونعرضها في الإعدادات للتنظيف.
  const { operations, orphanOperations } = useMemo(() => {
    if (accountsRaw === undefined)
      return { operations: allOperations.filter((o) => !o.deletedAt), orphanOperations: [] as Operation[] };
    const ok: Operation[] = [];
    const orphan: Operation[] = [];
    allOperations.forEach((o) => {
      if (o.deletedAt) return;
      (accountsById[o.accountId] ? ok : orphan).push(o);
    });
    return { operations: ok, orphanOperations: orphan };
  }, [allOperations, accountsById, accountsRaw]);
  const opsByAccount = useMemo(() => {
    const m: Record<string, Operation[]> = {};
    operations.forEach((o) => (m[o.accountId] ??= []).push(o));
    return m;
  }, [operations]);
  const balances = useMemo(() => balancesByAccount(operations), [operations]);

  const erp = useMemo(() => erpRaw || {}, [erpRaw]);
  const insights = useMemo(() => erp.insights || null, [erp]);
  const settings: ErpSettings = useMemo(() => erp.settings || {}, [erp]);
  const accountMeta: Record<string, AccountMeta> = useMemo(() => erp.accountMeta || {}, [erp]);
  const mainCurrency = settings.mainCurrency || salesCurrency || 'USD';
  const profile = useMemo(() => parseProfile(erp.profile), [erp]);

  // السنة المالية والترويسة الرسمية تُطبَّق على كل التقارير والمطبوعات
  useEffect(() => {
    setFiscalStartMonth(profile?.fiscalYearStartMonth ?? 1);
    const tc = findTaxCountry(taxRaw?.countryCode || profile?.country);
    setPrintProfile({
      calendar: profile?.calendar ?? 'gregorian',
      crLabel: profile?.sector === 'government' ? 'رمز الجهة' : 'السجل التجاري',
      crNumber: profile?.crNumber || '',
      taxLabel: tc?.trnLabel,
      taxNumber: typeof taxRaw?.trn === 'string' ? taxRaw.trn : '',
    });
  }, [profile, taxRaw]);

  const company: CompanyInfo = {
    name: companyRaw?.name || '',
    phone: companyRaw?.phone || '',
    address: companyRaw?.address || '',
    email: companyRaw?.email || '',
  };

  const phoneCashboxes = useMemo(
    () => objToList(phoneBoxesRaw, (k, v) => parseCashbox(k, v, true)).filter((b) => b.name),
    [phoneBoxesRaw],
  );
  const cashboxes = useMemo(() => objToList(erp.cashboxes, (k, v) => parseCashbox(k, v)), [erp.cashboxes]);
  const vouchers = useMemo(
    () =>
      objToList<Voucher>(erp.vouchers, (k, v) => ({ ...v, id: k, opIds: v?.opIds || [] })).sort((a, b) =>
        b.date.localeCompare(a.date),
      ),
    [erp.vouchers],
  );
  const warehouses = useMemo(() => objToList<Warehouse>(erp.warehouses, (k, v) => ({ ...v, id: k })), [erp.warehouses]);
  const items = useMemo(
    () => objToList<StockItem>(erp.items, (k, v) => ({ ...v, id: k })).sort((a, b) => a.name.localeCompare(b.name)),
    [erp.items],
  );
  const moves = useMemo(
    () =>
      objToList<StockMove>(erp.stockMoves, (k, v) => ({ ...v, id: k, opIds: v?.opIds || [] })).sort((a, b) =>
        b.date.localeCompare(a.date),
      ),
    [erp.stockMoves],
  );
  const cheques = useMemo(
    () =>
      objToList<Cheque>(erp.cheques, (k, v) => ({ ...v, id: k, history: v?.history || [] })).sort((a, b) =>
        (a.dueDate || '').localeCompare(b.dueDate || ''),
      ),
    [erp.cheques],
  );

  const invoices = useMemo(
    () =>
      objToList<Invoice>(erp.invoices, (k, v) => ({
        ...v,
        id: k,
        lines: parseLines(v?.lines),
        moveIds: v?.moveIds || [],
        opIds: v?.opIds || [],
        totals: v?.totals || computeTotals(parseLines(v?.lines), v?.discountPct || 0, v?.vatPct || 0),
      })).sort((a, b) => b.date.localeCompare(a.date) || b.number - a.number),
    [erp.invoices],
  );
  const quotes = useMemo(
    () =>
      objToList<Quote>(erp.quotes, (k, v) => ({
        ...v,
        id: k,
        lines: parseLines(v?.lines),
        status: v?.status || 'open',
        totals: v?.totals || computeTotals(parseLines(v?.lines), v?.discountPct || 0, v?.vatPct || 0),
      })).sort((a, b) => b.date.localeCompare(a.date)),
    [erp.quotes],
  );
  const notes = useMemo(
    () => objToList<Note>(erp.notes, (k, v) => ({ ...v, id: k, opIds: v?.opIds || [] })).sort((a, b) => b.date.localeCompare(a.date)),
    [erp.notes],
  );
  const payrolls = useMemo(
    () =>
      objToList<Payroll>(erp.payrolls, (k, v) => ({
        ...v,
        id: k,
        opIds: v?.opIds || [],
        lines: Array.isArray(v?.lines) ? v.lines : v?.lines ? Object.values(v.lines) : [],
      })).sort((a, b) => b.month.localeCompare(a.month)),
    [erp.payrolls],
  );
  const rates = useMemo(
    () =>
      objToList<RateEntry>(erp.rates, (k, v) => ({ ...v, id: k, rate: Number(v?.rate) || 0 })).sort((a, b) =>
        b.date.localeCompare(a.date),
      ),
    [erp.rates],
  );

  const groups = useMemo(
    () =>
      objToList<AccountGroup>(groupsRaw, (k, v) => ({ id: v?.id || k, name: v?.name || '', createdAt: v?.createdAt || '' })).sort(
        (a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''),
      ),
    [groupsRaw],
  );

  const roleOf = useCallback(
    (accountId: string) => {
      const r = accountMeta[accountId]?.role;
      if (r) return r;
      const a = accountsById[accountId];
      if (a?.entityType === 'client') return 'customer';
      if (a?.entityType === 'merchant') return 'merchant';
      if (a?.type === 'bank') return 'bank';
      return 'general';
    },
    [accountMeta, accountsById],
  );

  // الحسابات التي يحسبها حد الخطة المجانية: الزبائن والموردون والحسابات العامة فقط،
  // لا حسابات دليل الحسابات ولا ما تنشئه المنصة تلقائياً
  const limitedCount = useMemo(
    () => accounts.filter((a) => countsTowardFreeLimit(a, roleOf(a.id), accountMeta[a.id]?.system)).length,
    [accounts, roleOf, accountMeta],
  );

  // الحسابات المضافة في نفس الجلسة قبل أن يصل تحديث Firebase — لتفادي تكرار الترقيم
  const pendingIds = useRef<Set<string>>(new Set());

  // القيم الحالية قبل الحفظ (لسجل التعديلات)
  const rawTree = useRef<any>({});
  rawTree.current = { accounts: accountsRaw, operations: opsRaw, companyInfo: companyRaw, erp: erpRaw, accountGroups: groupsRaw, cashboxes: phoneBoxesRaw };

  const write = useCallback(
    async (updates: Updates) => {
      if (!uid) throw new Error('لم يتم تسجيل الدخول');
      // Firebase يحدّث القيم محلياً قبل أن ينتهي الحفظ، فنحتفظ بالنسخة السابقة أولاً
      const prevTree = rawTree.current;
      try {
        assertCanWrite(member, Object.keys(updates));
        await update(ref(db, `users/${uid}`), updates);
      } catch (e: any) {
        setError(e?.message || 'تعذّر حفظ التغييرات');
        playSound('error');
        throw e;
      }
      playSound(soundOfWrite(updates));
      if (actor) logAudit(uid, actor, updates, (p) => valueAt(prevTree, p));
    },
    [uid, member, actor],
  );

  const buildOps = useCallback(
    (drafts: OpDraft[]) => {
      // تجميد الحسابات وإقفال الفترة (كما في الأصيل): لا قيود جديدة على حساب مجمّد أو بتاريخ مُقفل
      for (const d of drafts) {
        if (accountMeta[d.accountId]?.frozen) {
          throw new Error(`الحساب "${accountsById[d.accountId]?.name || d.accountId}" مجمّد — ألغِ التجميد من نافذة الحساب أولاً`);
        }
        const closed = settings.closedUntil;
        if (closed && (d.date || localIso()).slice(0, 10) <= closed) {
          throw new Error(`الفترة مُقفلة حتى ${closed} — لا يمكن إدخال قيود بتاريخ سابق`);
        }
      }
      const valid = drafts.filter((d) => d.accountId && Number.isFinite(d.amount) && d.amount !== 0);
      // حدود خطة المتصفح المجانية (نفس DataService.canAddOperation في التطبيق)
      const limit = valid.length ? operationLimitError(webAccess, operations.length, valid.length) : null;
      if (limit) throw new Error(limit);
      const updates: Updates = {};
      const ops: Operation[] = valid
        .map((d) => {
          const rate = d.exchangeRate || 1;
          const op: Operation = {
            id: newOperationId(d.accountId),
            accountId: d.accountId,
            amount: Number(d.amount.toFixed(6)),
            exchangeRate: rate,
            currency: d.currency || mainCurrency,
            amountUSD: toMain(d.amount, rate),
            statement: d.statement || '',
            date: d.date || localIso(),
          };
          // نفس حقول التتبع التي يكتبها التطبيق مع كل قيد
          updates[`operations/${op.id}`] = {
            ...operationToJson(op),
            createdAt: new Date().toISOString(),
            createdByUid: uid,
            createdByName: company.name,
            updatedByName: '',
            updatedByUid: '',
          };
          if (accountsById[op.accountId]?.allowClientLogin) {
            updates[`clientOps/${op.accountId}/${op.id}`] = operationToJson(op);
          }
          return op;
        });
      return { ops, updates };
    },
    [accountsById, accountMeta, settings.closedUntil, mainCurrency, uid, company.name, webAccess, operations.length],
  );

  const opRemovals = useCallback(
    (ids: string[]) => {
      const updates: Updates = {};
      const byId = Object.fromEntries(operations.map((o) => [o.id, o]));
      ids.forEach((id) => {
        // حذف ناعم كما يفعل التطبيق: القيد يبقى في السحابة بعلامة deletedAt
        updates[`operations/${id}/deletedAt`] = new Date().toISOString();
        updates[`operations/${id}/updatedByUid`] = uid;
        updates[`operations/${id}/updatedByName`] = company.name;
        const op = byId[id];
        if (op && accountsById[op.accountId]?.allowClientLogin) updates[`clientOps/${op.accountId}/${id}`] = null;
      });
      return updates;
    },
    [operations, accountsById, uid, company.name],
  );

  const saveAccount = useCallback<LedgerContextType['saveAccount']>(
    async (a, role) => {
      const existing = a.id ? accountsById[a.id] : undefined;
      let id = a.id || '';
      if (!existing) {
        const pending = Array.from(pendingIds.current).filter((pid) => !accountsById[pid]).length;
        const counts = countsTowardFreeLimit({ category: a.category ?? 'other' }, role || 'general', a.system);
        const limit = counts ? accountLimitError(webAccess, limitedCount + pending) : null;
        if (limit) throw new Error(limit);
        const taken = [...accounts, ...Array.from(pendingIds.current).map((pid) => ({ id: pid }) as Account)];
        id = nextAccountId(taken);
        pendingIds.current.add(id);
      }
      const full: Account = {
        id,
        name: a.name.trim(),
        phone: a.phone ?? existing?.phone ?? '',
        address: a.address ?? existing?.address ?? '',
        type: a.type ?? existing?.type ?? 'cash',
        createdAt: existing?.createdAt || localIso(),
        code: a.code ?? existing?.code ?? '',
        category: a.category ?? existing?.category ?? 'other',
        allowClientLogin: existing?.allowClientLogin ?? false,
        clientPhone: existing?.clientPhone ?? '',
        clientEmail: existing?.clientEmail ?? '',
        clientUid: existing?.clientUid ?? '',
        groupId: a.groupId ?? existing?.groupId ?? '',
        // دور "زبون" و"تاجر" له مقابل في التطبيق (entityType) فنكتبه ليظهر هناك أيضاً
        entityType: role === 'customer' ? 'client' : role === 'merchant' ? 'merchant' : existing?.entityType ?? '',
      };
      const updates: Updates = existing
        ? Object.fromEntries(Object.entries(accountToJson(full)).map(([k, v]) => [`accounts/${id}/${k}`, v]))
        : { [`accounts/${id}`]: accountToJson(full) };
      if (role) updates[`erp/accountMeta/${id}/role`] = role;
      if (a.system && !existing) updates[`erp/accountMeta/${id}/system`] = true;
      await write(updates);
      return id;
    },
    [accounts, accountsById, write, webAccess, limitedCount],
  );

  const deleteAccount = useCallback<LedgerContextType['deleteAccount']>(
    async (id) => {
      const acc = accountsById[id];
      const updates: Updates = {
        [`accounts/${id}`]: null,
        [`clientOps/${id}`]: null,
        [`erp/accountMeta/${id}`]: null,
      };
      const now = new Date().toISOString();
      (opsByAccount[id] || []).forEach((o) => (updates[`operations/${o.id}/deletedAt`] = now));
      await write(updates);
      if (acc?.clientUid) await remove(ref(db, `clientAccountMap/${acc.clientUid}`)).catch(() => undefined);
    },
    [accountsById, opsByAccount, write],
  );

  const addOperations = useCallback<LedgerContextType['addOperations']>(
    async (drafts) => {
      const { ops, updates } = buildOps(drafts);
      if (ops.length) await write(updates);
      return ops.map((o) => o.id);
    },
    [buildOps, write],
  );

  const updateOperation = useCallback<LedgerContextType['updateOperation']>(
    async (op) => {
      const fixed: Operation = { ...op, amountUSD: toMain(op.amount, op.exchangeRate || 1) };
      // تحديث حقل بحقل حتى لا تضيع حقول التطبيق الإضافية (createdBy..., receiptId ...)
      const updates: Updates = Object.fromEntries(
        Object.entries(operationToJson(fixed)).map(([k, v]) => [`operations/${op.id}/${k}`, v]),
      );
      updates[`operations/${op.id}/updatedAt`] = localIso();
      updates[`operations/${op.id}/updatedByUid`] = uid;
      updates[`operations/${op.id}/updatedByName`] = company.name;
      if (accountsById[op.accountId]?.allowClientLogin) updates[`clientOps/${op.accountId}/${op.id}`] = operationToJson(fixed);
      await write(updates);
    },
    [accountsById, write, uid, company.name],
  );

  const deleteOperations = useCallback<LedgerContextType['deleteOperations']>(
    async (ids) => {
      if (ids.length) await write(opRemovals(ids));
    },
    [opRemovals, write],
  );

  const ensureAccount = useCallback<LedgerContextType['ensureAccount']>(
    async (name, category, type = 'other', role) => {
      const found = accounts.find((a) => a.name.trim() === name.trim());
      if (found) return found.id;
      // حسابات تنشئها المنصة تلقائياً (المبيعات، الضريبة، الشيكات...) فلا تُحسب في الحد المجاني
      return saveAccount({ name, category, type, system: true }, role);
    },
    [accounts, saveAccount],
  );

  // نفس شكل CompanyInfo.toJson — الهاتف يقرأها عبر syncCompanyFromCloud
  const saveCompany = useCallback<LedgerContextType['saveCompany']>(
    (c) =>
      write({
        // مسارات منفصلة حتى لا تُمسح حقول يكتبها الهاتف (الشعار، الرقم الضريبي، السجل التجاري…)
        'companyInfo/name': c.name.trim(),
        'companyInfo/phone': c.phone.trim(),
        'companyInfo/address': c.address.trim(),
        'companyInfo/email': c.email.trim(),
      }),
    [write],
  );

  const saveSettings = useCallback<LedgerContextType['saveSettings']>(
    (s) => {
      const updates: Record<string, unknown> = Object.fromEntries(
        Object.entries(s).map(([k, v]) => [`erp/settings/${k}`, v ?? null]),
      );
      // تطبيق الهاتف يقرأ نفس العقدة ويأخذ القيمة الأحدث حسب هذا الوقت
      if ('mainCurrency' in s) updates['erp/settings/mainCurrencyUpdatedAt'] = Date.now();
      return write(updates);
    },
    [write],
  );

  const setAccountRole = useCallback<LedgerContextType['setAccountRole']>(
    (accountId, role) => write({ [`erp/accountMeta/${accountId}/role`]: role }),
    [write],
  );

  const saveCashbox = useCallback<LedgerContextType['saveCashbox']>(
    async (b) => {
      const id = b.id || randomId('BOX');
      const prev = cashboxes.find((x) => x.id === id);
      await write({
        [`erp/cashboxes/${id}`]: {
          id,
          name: b.name.trim(),
          parentId: b.parentId || null,
          currency: b.currency || null,
          exchangeRate: b.exchangeRate && b.exchangeRate > 0 ? b.exchangeRate : null,
          linkedAccountIds: b.linkedAccountIds ?? prev?.linkedAccountIds ?? [],
          cashAccountId: b.cashAccountId ?? prev?.cashAccountId ?? null,
          note: b.note ?? prev?.note ?? '',
          createdAt: prev?.createdAt || localIso(),
        },
      });
      return id;
    },
    [cashboxes, write],
  );

  const deleteCashbox = useCallback<LedgerContextType['deleteCashbox']>(
    async (id) => {
      const updates: Updates = { [`erp/cashboxes/${id}`]: null };
      // الأبناء يصبحون جذراً (كما في الهاتف)
      cashboxes.filter((b) => b.parentId === id).forEach((b) => (updates[`erp/cashboxes/${b.id}/parentId`] = null));
      warehouses.filter((w) => w.cashboxId === id).forEach((w) => (updates[`erp/warehouses/${w.id}/cashboxId`] = null));
      await write(updates);
    },
    [cashboxes, warehouses, write],
  );

  const createVoucher = useCallback<LedgerContextType['createVoucher']>(
    async (v) => {
      const box = cashboxes.find((b) => b.id === v.boxId);
      const toBox = v.toBoxId ? cashboxes.find((b) => b.id === v.toBoxId) : undefined;
      const cashId = box?.cashAccountId;
      if (!cashId) throw new Error('حدّد حساب النقدية للصندوق أولاً');
      const party = v.partyId ? accountsById[v.partyId] : undefined;
      const base = { currency: v.currency, exchangeRate: v.exchangeRate, date: v.date };
      const number = nextNumber(vouchers.filter((x) => x.type === v.type));
      const tag = `${v.type === 'receipt' ? 'سند قبض' : v.type === 'payment' ? 'سند صرف' : 'تحويل'} رقم ${number}`;
      const note = v.statement ? ` — ${v.statement}` : '';
      let drafts: OpDraft[] = [];
      if (v.type === 'receipt' && party) {
        drafts = [
          { ...base, accountId: cashId, amount: v.amount, statement: `${tag}: من ${party.name}${note}` },
          { ...base, accountId: party.id, amount: -v.amount, statement: `${tag}: دفعة نقدية إلى ${box!.name}${note}` },
        ];
      } else if (v.type === 'payment' && party) {
        drafts = [
          { ...base, accountId: cashId, amount: -v.amount, statement: `${tag}: إلى ${party.name}${note}` },
          { ...base, accountId: party.id, amount: v.amount, statement: `${tag}: مدفوع من ${box!.name}${note}` },
        ];
      } else if (v.type === 'transfer' && toBox?.cashAccountId) {
        drafts = [
          { ...base, accountId: cashId, amount: -v.amount, statement: `${tag}: إلى ${toBox.name}${note}` },
          { ...base, accountId: toBox.cashAccountId, amount: v.amount, statement: `${tag}: من ${box!.name}${note}` },
        ];
      } else {
        throw new Error('بيانات السند غير مكتملة');
      }
      const { ops, updates } = buildOps(drafts);
      const id = randomId('V');
      updates[`erp/vouchers/${id}`] = { ...v, id, number, opIds: ops.map((o) => o.id), createdAt: localIso() };
      await write(updates);
      return id;
    },
    [accountsById, buildOps, cashboxes, vouchers, write],
  );

  const deleteVoucher = useCallback<LedgerContextType['deleteVoucher']>(
    async (id) => {
      const v = vouchers.find((x) => x.id === id);
      await write({ ...opRemovals(v?.opIds || []), [`erp/vouchers/${id}`]: null });
    },
    [opRemovals, vouchers, write],
  );

  const saveWarehouse = useCallback<LedgerContextType['saveWarehouse']>(
    async (w) => {
      const id = w.id || randomId('WH');
      const prev = warehouses.find((x) => x.id === id);
      await write({
        [`erp/warehouses/${id}`]: {
          id,
          name: w.name.trim(),
          location: w.location ?? prev?.location ?? '',
          cashboxId: w.cashboxId ?? prev?.cashboxId ?? null,
          inventoryAccountId: w.inventoryAccountId ?? prev?.inventoryAccountId ?? null,
          note: w.note ?? prev?.note ?? '',
          createdAt: prev?.createdAt || localIso(),
        },
      });
      return id;
    },
    [warehouses, write],
  );

  const deleteWarehouse = useCallback<LedgerContextType['deleteWarehouse']>(
    async (id) => {
      if (moves.some((m) => m.warehouseId === id || m.toWarehouseId === id)) {
        throw new Error('لا يمكن حذف مخزن عليه حركات. احذف الحركات أولاً.');
      }
      await write({ [`erp/warehouses/${id}`]: null });
    },
    [moves, write],
  );

  const importParties = useCallback<LedgerContextType['importParties']>(
    async (rows, role, openingDate) => {
      const updates: Updates = {};
      const drafts: OpDraft[] = [];
      const taken: Account[] = [...accounts];
      let added = 0;
      let updated = 0;
      const str = (v: unknown) => (v == null ? '' : String(v).trim());
      // الزبائن والموردون المستوردون يُحسبون في حد الخطة المجانية
      const limit = accountLimitError(webAccess, limitedCount, rows.filter((r) => r.status === 'new').length);
      if (limit) throw new Error(limit);
      for (const r of rows) {
        const v = r.values;
        if (r.status === 'update' && r.existingId && accountsById[r.existingId]) {
          const id = r.existingId;
          (['name', 'code', 'phone', 'address'] as const).forEach((k) => {
            if (str(v[k])) updates[`accounts/${id}/${k}`] = str(v[k]);
          });
          updated++;
        } else if (r.status === 'new') {
          const id = nextAccountId(taken);
          const acc: Account = {
            id,
            name: str(v.name),
            phone: str(v.phone),
            address: str(v.address),
            type: 'cash',
            createdAt: localIso(),
            code: str(v.code),
            category: role === 'customer' ? 'asset' : 'liability',
            allowClientLogin: false,
            clientPhone: '',
            clientEmail: '',
            clientUid: '',
            groupId: '',
            entityType: role === 'customer' ? 'client' : '',
          };
          taken.push(acc);
          updates[`accounts/${id}`] = accountToJson(acc);
          updates[`erp/accountMeta/${id}/role`] = role;
          const opening = Number(v.opening) || 0;
          // موجب = مدين لنا (زبون)، والمورد الدائن يُسجَّل بالسالب
          if (opening)
            drafts.push({
              accountId: id,
              amount: role === 'customer' ? opening : -opening,
              currency: mainCurrency,
              exchangeRate: 1,
              statement: 'رصيد افتتاحي (استيراد)',
              date: openingDate,
            });
          added++;
        }
      }
      if (drafts.length) Object.assign(updates, buildOps(drafts).updates);
      if (Object.keys(updates).length) await write(updates);
      return { added, updated };
    },
    [accounts, accountsById, mainCurrency, buildOps, write, webAccess, limitedCount],
  );

  const importItems = useCallback<LedgerContextType['importItems']>(
    async (rows) => {
      const updates: Updates = {};
      let added = 0;
      let updated = 0;
      const fields = ['name', 'code', 'barcode', 'unit', 'category', 'price', 'cost', 'minQty', 'reorderQty', 'vatPct'] as const;
      for (const r of rows) {
        const v = r.values;
        if (r.status === 'update' && r.existingId) {
          fields.forEach((k) => {
            if (v[k] !== null && v[k] !== undefined && v[k] !== '') updates[`erp/items/${r.existingId}/${k}`] = v[k];
          });
          updated++;
        } else if (r.status === 'new') {
          const id = randomId('IT');
          updates[`erp/items/${id}`] = {
            id,
            name: String(v.name).trim(),
            code: v.code || '',
            unit: v.unit || 'قطعة',
            category: v.category || '',
            price: Number(v.price) || 0,
            minQty: Number(v.minQty) || 0,
            reorderQty: Number(v.reorderQty) || 0,
            maxQty: 0,
            cost: Number(v.cost) || 0,
            prices: [],
            barcode: v.barcode || '',
            vatPct: Number(v.vatPct) || 0,
            note: '',
            createdAt: localIso(),
          };
          added++;
        }
      }
      if (Object.keys(updates).length) await write(updates);
      return { added, updated };
    },
    [write],
  );

  const saveItem = useCallback<LedgerContextType['saveItem']>(
    async (i) => {
      const id = i.id || randomId('IT');
      const prev = items.find((x) => x.id === id);
      await write({
        [`erp/items/${id}`]: {
          id,
          name: i.name.trim(),
          code: i.code ?? prev?.code ?? '',
          unit: i.unit ?? prev?.unit ?? 'قطعة',
          category: i.category ?? prev?.category ?? '',
          price: Number(i.price ?? prev?.price ?? 0) || 0,
          minQty: Number(i.minQty ?? prev?.minQty ?? 0) || 0,
          reorderQty: Number(i.reorderQty ?? prev?.reorderQty ?? 0) || 0,
          maxQty: Number(i.maxQty ?? prev?.maxQty ?? 0) || 0,
          cost: Number(i.cost ?? prev?.cost ?? 0) || 0,
          prices: (i.prices ?? prev?.prices ?? []).map((p) => Number(p) || 0),
          barcode: i.barcode ?? prev?.barcode ?? '',
          vatPct: Number(i.vatPct ?? prev?.vatPct ?? 0) || 0,
          note: i.note ?? prev?.note ?? '',
          createdAt: prev?.createdAt || localIso(),
        },
      });
      return id;
    },
    [items, write],
  );

  const deleteItem = useCallback<LedgerContextType['deleteItem']>(
    async (id) => {
      if (moves.some((m) => m.itemId === id)) throw new Error('لا يمكن حذف صنف عليه حركات.');
      await write({ [`erp/items/${id}`]: null });
    },
    [moves, write],
  );

  const createMove = useCallback<LedgerContextType['createMove']>(
    async (m, drafts) => {
      const { ops, updates } = buildOps(drafts);
      const id = randomId('MV');
      const number = nextNumber(moves);
      updates[`erp/stockMoves/${id}`] = { ...m, id, number, opIds: ops.map((o) => o.id), createdAt: localIso() };
      await write(updates);
      return id;
    },
    [buildOps, moves, write],
  );

  const deleteMove = useCallback<LedgerContextType['deleteMove']>(
    async (id) => {
      const m = moves.find((x) => x.id === id);
      if (m?.invoiceId) throw new Error('هذه الحركة ناتجة عن فاتورة — احذف الفاتورة نفسها من نافذة الفواتير');
      await write({ ...opRemovals(m?.opIds || []), [`erp/stockMoves/${id}`]: null });
    },
    [moves, opRemovals, write],
  );

  const createCheque = useCallback<LedgerContextType['createCheque']>(
    async (c, drafts) => {
      const { ops, updates } = buildOps(drafts);
      const id = randomId('CH');
      const event: ChequeEvent = { status: c.status, date: localIso(), opIds: ops.map((o) => o.id) };
      updates[`erp/cheques/${id}`] = { ...c, id, history: [event], createdAt: localIso() };
      await write(updates);
      return id;
    },
    [buildOps, write],
  );

  const changeChequeStatus = useCallback<LedgerContextType['changeChequeStatus']>(
    async (c, status, drafts, extra) => {
      const { ops, updates } = buildOps(drafts);
      const event: ChequeEvent = {
        status,
        date: localIso(),
        opIds: ops.map((o) => o.id),
        note: extra?.note || '',
        accountId: extra?.bankAccountId || extra?.endorsedToId || null,
      };
      updates[`erp/cheques/${c.id}/status`] = status;
      updates[`erp/cheques/${c.id}/history`] = [...c.history, event];
      if (extra?.bankAccountId !== undefined) updates[`erp/cheques/${c.id}/bankAccountId`] = extra.bankAccountId;
      if (extra?.endorsedToId !== undefined) updates[`erp/cheques/${c.id}/endorsedToId`] = extra.endorsedToId;
      await write(updates);
    },
    [buildOps, write],
  );

  const deleteCheque = useCallback<LedgerContextType['deleteCheque']>(
    async (c) => {
      const ids = c.history.flatMap((h) => h.opIds || []);
      await write({ ...opRemovals(ids), [`erp/cheques/${c.id}`]: null });
    },
    [opRemovals, write],
  );

  /* ───────── المستندات التجارية ───────── */

  const saveAccountMeta = useCallback<LedgerContextType['saveAccountMeta']>(
    (accountId, meta) => {
      const updates: Updates = {};
      Object.entries(meta).forEach(([k, v]) => {
        if (k === 'employee' && v && typeof v === 'object') {
          Object.entries(v).forEach(([ek, ev]) => (updates[`erp/accountMeta/${accountId}/employee/${ek}`] = ev ?? null));
        } else updates[`erp/accountMeta/${accountId}/${k}`] = v ?? null;
      });
      return write(updates);
    },
    [write],
  );

  /** حساب من الإعدادات، أو إنشاؤه بالاسم المعتاد وحفظ رقمه في الإعدادات */
  const settingAccount = useCallback(
    async (key: keyof ErpSettings, name: string, category: string): Promise<string> => {
      const cur = settings[key] as string | undefined;
      if (cur && accountsById[cur]) return cur;
      const id = await ensureAccount(name, category, 'other', 'general');
      await write({ [`erp/settings/${key}`]: id });
      return id;
    },
    [settings, accountsById, ensureAccount, write],
  );

  const posPostings: Record<string, PosPosting> = useMemo(() => erp.posPostings || {}, [erp.posPostings]);

  const postPosSession = useCallback<LedgerContextType['postPosSession']>(
    async (p) => {
      if (posPostings[p.sessionId]) throw new Error('هذه الجلسة مرحّلة بالفعل');
      // المقارنة بعملة نقطة البيع المحفوظة فعلاً، لا بالافتراضي
      if (salesCurrency && salesCurrency !== mainCurrency) {
        throw new Error(`عملة نقطة البيع (${salesCurrency}) تختلف عن العملة الرئيسية (${mainCurrency}) — وحّدهما من الإعدادات قبل الترحيل`);
      }
      const total = r2(p.cash + p.nonCash);
      if (!(total > 0)) throw new Error('لا مبيعات في هذه الجلسة');
      const vat = r2(Math.min(Math.max(p.vat, 0), total));
      const statement = `مبيعات نقطة البيع — ${p.label}`;
      const cashId = p.cash ? await settingAccount('posCashAccountId', 'صندوق نقطة البيع', 'asset') : '';
      const bankId = p.nonCash ? await settingAccount('posBankAccountId', 'البنك — مقبوضات الشبكة والتحويل', 'asset') : '';
      const salesId = await settingAccount('salesAccountId', 'المبيعات', 'revenue');
      const vatId = vat ? await settingAccount('vatAccountId', 'ضريبة القيمة المضافة', 'liability') : '';
      const d = (accountId: string, amount: number, st = statement): OpDraft => ({
        accountId,
        amount: r2(amount),
        currency: mainCurrency,
        exchangeRate: 1,
        statement: st,
        date: p.date,
      });
      // مدين: النقدية والبنك — دائن: المبيعات (بدون الضريبة) والضريبة المستحقة
      const drafts = [
        ...(p.cash ? [d(cashId, p.cash, `${statement} (نقداً)`)] : []),
        ...(p.nonCash ? [d(bankId, p.nonCash, `${statement} (شبكة وتحويل)`)] : []),
        d(salesId, -(total - vat)),
        ...(vat ? [d(vatId, -vat, `ضريبة ${statement}`)] : []),
      ];
      const { ops, updates } = buildOps(drafts);
      updates[`erp/posPostings/${p.sessionId}`] = { opIds: ops.map((o) => o.id), total, vat, postedAt: localIso() };
      await write(updates);
    },
    [posPostings, mainCurrency, salesCurrency, settingAccount, buildOps, write],
  );

  const createInvoice = useCallback<LedgerContextType['createInvoice']>(
    async (input) => {
      let inv = input;
      const lines = inv.lines.filter((l) => (l.itemId || l.accountId) && Number(l.qty) > 0);
      if (!lines.length) throw new Error('أضف بنداً واحداً على الأقل');
      if (lines.some((l) => !l.itemId && !accountsById[l.accountId || ''])) throw new Error('اختر حساباً لكل بند خدمة');
      // فاتورة بيع بلا زبون = بيع نقدي على "زبون نقدي" ينشأ تلقائياً ولا يُحسب في حد الخطة المجانية
      let party: Account | undefined = accountsById[inv.partyId];
      if (!party && inv.kind === 'sale') {
        const cashId = await settingAccount('cashCustomerAccountId', 'زبون نقدي', 'asset');
        inv = { ...inv, partyId: cashId };
        party = accountsById[cashId] || ({ id: cashId, name: 'زبون نقدي' } as Account);
      }
      if (!party) throw new Error('اختر الزبون أو المورد');
      const side = sideOf(inv.kind);
      const isIn = stockInOf(inv.kind);
      // إشارة الطرف: البيع ومرتجع الشراء = لنا عليه، الشراء ومرتجع البيع = له علينا
      const sign = inv.kind === 'sale' || inv.kind === 'purchaseReturn' ? 1 : -1;
      const rate = inv.exchangeRate || 1;
      const totals = computeTotals(lines, inv.discountPct, inv.vatPct);
      const number = nextNumber(invoices.filter((x) => x.kind === inv.kind));
      const tag = `${INVOICE_LABELS[inv.kind]} رقم ${number}`;
      const levels = stockLevels(moves);
      const box = inv.paid > 0 ? cashboxes.find((b) => b.id === inv.cashboxId) : undefined;
      if (inv.paid > 0 && !box?.cashAccountId) throw new Error('اختر صندوقاً له حساب نقدية للمبلغ المدفوع');
      if (inv.paid > totals.total + 0.005) throw new Error('المبلغ المدفوع أكبر من إجمالي الفاتورة');

      // فحص المخزون قبل إنشاء أي حساب
      const outNeed = new Map<string, number>();
      for (const l of lines) {
        if (!l.itemId) continue;
        const wh = warehouses.find((w) => w.id === l.warehouseId);
        if (!wh?.inventoryAccountId) throw new Error('اختر لكل صنف مخزناً له حساب مخزون');
        if (isIn) continue;
        const k = `${wh.id}::${l.itemId}`;
        outNeed.set(k, (outNeed.get(k) || 0) + Number(l.qty) + (Number(l.bonusQty) || 0));
        const avail = levels.of(wh.id, l.itemId).qty;
        if ((outNeed.get(k) || 0) > avail + 1e-9) {
          const item = items.find((i) => i.id === l.itemId);
          throw new Error(`الكمية المتاحة من "${item?.name}" في ${wh.name} هي ${avail} فقط`);
        }
      }

      const hasItems = lines.some((l) => l.itemId);
      const salesId = side === 'sale' && hasItems ? await settingAccount('salesAccountId', 'المبيعات', 'revenue') : '';
      const cogsId = hasItems && inv.kind !== 'purchase' ? await settingAccount('cogsAccountId', 'تكلفة البضاعة المباعة', 'expense') : '';
      const vatId = totals.vat ? await settingAccount('vatAccountId', 'ضريبة القيمة المضافة', 'liability') : '';

      // تجميع القيود حسب الحساب والعملة والبيان حتى يبقى القيد مختصراً مهما كثرت البنود
      const agg = new Map<string, OpDraft>();
      const add = (accountId: string, amount: number, statement: string, inMain = false) => {
        if (!accountId || Math.abs(amount) < 1e-9) return;
        const cur = inMain ? mainCurrency : inv.currency;
        const r = inMain ? 1 : rate;
        const k = `${accountId}|${cur}|${statement}`;
        const prev = agg.get(k);
        if (prev) prev.amount = r2(prev.amount + amount);
        else agg.set(k, { accountId, amount: r2(amount), currency: cur, exchangeRate: r, statement, date: inv.date });
      };
      const extra = inv.statement ? ` — ${inv.statement}` : '';

      add(party.id, sign * totals.total, `${tag}${extra}`);
      if (totals.vat) add(vatId, -sign * totals.vat, `ضريبة ${tag} (${party.name})`);

      const moveRecords: Array<Record<string, any>> = [];
      let moveNo = nextNumber(moves);
      for (const l of lines) {
        const share = lineShare(l, inv.discountPct);
        if (!l.itemId) {
          add(l.accountId!, -sign * share, `${tag}: ${l.description || 'خدمة'} (${party.name})`);
          continue;
        }
        const wh = warehouses.find((w) => w.id === l.warehouseId)!;
        const inventoryId = wh.inventoryAccountId!;
        const item = items.find((i) => i.id === l.itemId);
        const q = Number(l.qty) + (Number(l.bonusQty) || 0);
        const lvl = levels.of(wh.id, l.itemId);
        const shareMain = share / rate;
        const avg = lvl.avgCost || item?.cost || (q ? shareMain / q : 0);
        const unitCost = inv.kind === 'purchase' ? (q ? shareMain / q : 0) : avg;
        const costValue = r2(q * unitCost);
        const label = `${tag}: ${item?.name || ''} × ${q}`;
        if (side === 'sale') {
          add(salesId, -sign * share, `${tag} (${party.name})`);
          add(inventoryId, -sign * costValue, `${label} بالتكلفة (${wh.name})`, true);
          add(cogsId, sign * costValue, `تكلفة ${tag}`, true);
        } else if (inv.kind === 'purchase') {
          add(inventoryId, share, `${label} (${wh.name})`);
        } else {
          // مرتجع شراء: يخرج بمتوسط التكلفة، والفرق عن سعر الإرجاع يُسوّى على تكلفة المبيعات
          add(inventoryId, -costValue, `${label} بالتكلفة (${wh.name})`, true);
          add(cogsId, -r2(shareMain - costValue), `فرق تكلفة ${tag}`, true);
        }
        moveRecords.push({
          id: randomId('MV'),
          number: moveNo++,
          type: isIn ? 'in' : 'out',
          warehouseId: wh.id,
          toWarehouseId: null,
          itemId: l.itemId,
          qty: q,
          unitCost,
          // سعر البيع يُسجَّل لفواتير البيع فقط (تقرير صافي المبيعات يقرأه من حركات الإخراج)
          unitPrice: inv.kind === 'sale' && q ? shareMain / q : 0,
          payment: null,
          partyId: party.id,
          statement: `${tag} — ${party.name}`,
          date: inv.date,
          opIds: [],
          createdAt: localIso(),
        });
      }
      if (inv.paid > 0) {
        const verb = side === 'sale' ? (sign > 0 ? 'مقبوض' : 'مردود') : sign < 0 ? 'مدفوع' : 'مستردّ';
        add(box!.cashAccountId!, sign * inv.paid, `${verb} نقداً — ${tag} (${party.name})`);
        add(party.id, -sign * inv.paid, `${verb} نقداً — ${tag} (${box!.name})`);
      }

      const { ops, updates } = buildOps(Array.from(agg.values()));
      const id = randomId('INV');
      moveRecords.forEach((m) => (updates[`erp/stockMoves/${m.id}`] = { ...m, invoiceId: id }));
      updates[`erp/invoices/${id}`] = {
        ...inv,
        lines,
        id,
        number,
        totals,
        moveIds: moveRecords.map((m) => m.id),
        opIds: ops.map((o) => o.id),
        createdAt: localIso(),
      };
      if (inv.quoteId) {
        updates[`erp/quotes/${inv.quoteId}/status`] = 'converted';
        updates[`erp/quotes/${inv.quoteId}/invoiceId`] = id;
      }
      await write(updates);
      return id;
    },
    [accountsById, invoices, moves, settingAccount, cashboxes, warehouses, items, mainCurrency, buildOps, write],
  );

  const deleteInvoice = useCallback<LedgerContextType['deleteInvoice']>(
    async (id) => {
      const inv = invoices.find((x) => x.id === id);
      if (!inv) return;
      const updates: Updates = { ...opRemovals(inv.opIds), [`erp/invoices/${id}`]: null };
      inv.moveIds.forEach((m) => (updates[`erp/stockMoves/${m}`] = null));
      if (inv.quoteId && quotes.some((q) => q.id === inv.quoteId)) {
        updates[`erp/quotes/${inv.quoteId}/status`] = 'open';
        updates[`erp/quotes/${inv.quoteId}/invoiceId`] = null;
      }
      await write(updates);
    },
    [invoices, quotes, opRemovals, write],
  );

  const saveQuote = useCallback<LedgerContextType['saveQuote']>(
    async (q) => {
      const id = q.id || randomId('Q');
      const prev = quotes.find((x) => x.id === id);
      const lines = q.lines.filter((l) => (l.itemId || l.accountId || l.description) && Number(l.qty) > 0);
      if (!lines.length) throw new Error('أضف بنداً واحداً على الأقل');
      await write({
        [`erp/quotes/${id}`]: {
          ...q,
          lines,
          id,
          number: prev?.number || nextNumber(quotes.filter((x) => x.kind === q.kind && x.side === q.side)),
          totals: computeTotals(lines, q.discountPct, q.vatPct),
          createdAt: prev?.createdAt || localIso(),
        },
      });
      return id;
    },
    [quotes, write],
  );

  const setQuoteStatus = useCallback<LedgerContextType['setQuoteStatus']>(
    (id, status, invoiceId) =>
      write({
        [`erp/quotes/${id}/status`]: status,
        ...(invoiceId !== undefined ? { [`erp/quotes/${id}/invoiceId`]: invoiceId } : {}),
      }),
    [write],
  );

  const deleteQuote = useCallback<LedgerContextType['deleteQuote']>((id) => write({ [`erp/quotes/${id}`]: null }), [write]);

  const createNote = useCallback<LedgerContextType['createNote']>(
    async (n) => {
      const party = accountsById[n.partyId];
      if (!party || !accountsById[n.counterAccountId]) throw new Error('اختر الطرف والحساب المقابل');
      if (!(n.amount > 0)) throw new Error('أدخل مبلغاً أكبر من صفر');
      const number = nextNumber(notes.filter((x) => x.kind === n.kind));
      const tag = `${NOTE_LABELS[n.kind]} رقم ${number}`;
      const sign = n.kind === 'debit' ? 1 : -1;
      const vat = r2(n.amount * ((n.vatPct || 0) / 100));
      const vatId = vat ? await settingAccount('vatAccountId', 'ضريبة القيمة المضافة', 'liability') : '';
      const base = { currency: n.currency, exchangeRate: n.exchangeRate || 1, date: n.date };
      const st = n.statement ? ` — ${n.statement}` : '';
      const drafts: OpDraft[] = [
        { ...base, accountId: party.id, amount: sign * (n.amount + vat), statement: `${tag}${st}` },
        { ...base, accountId: n.counterAccountId, amount: -sign * n.amount, statement: `${tag}: ${party.name}${st}` },
      ];
      if (vat) drafts.push({ ...base, accountId: vatId, amount: -sign * vat, statement: `ضريبة ${tag} (${party.name})` });
      const { ops, updates } = buildOps(drafts);
      const id = randomId('NT');
      updates[`erp/notes/${id}`] = { ...n, id, number, opIds: ops.map((o) => o.id), createdAt: localIso() };
      await write(updates);
      return id;
    },
    [accountsById, notes, settingAccount, buildOps, write],
  );

  const deleteNote = useCallback<LedgerContextType['deleteNote']>(
    async (id) => {
      const n = notes.find((x) => x.id === id);
      await write({ ...opRemovals(n?.opIds || []), [`erp/notes/${id}`]: null });
    },
    [notes, opRemovals, write],
  );

  const createPayroll = useCallback<LedgerContextType['createPayroll']>(
    async (p) => {
      const lines = p.lines.filter((l) => accountsById[l.employeeId] && payrollGross(l) > 0);
      if (!lines.length) throw new Error('لا يوجد موظفون برواتب في الكشف');
      if (payrolls.some((x) => x.month === p.month)) throw new Error(`يوجد كشف رواتب لشهر ${p.month} مسبقاً`);
      const box = p.payment === 'cash' ? cashboxes.find((b) => b.id === p.cashboxId) : undefined;
      if (p.payment === 'cash' && !box?.cashAccountId) throw new Error('اختر صندوقاً له حساب نقدية لصرف الرواتب');
      const general = await settingAccount('salariesAccountId', 'الرواتب والأجور', 'expense');
      const dedTotal = lines.reduce((s, l) => s + (l.deductions || 0), 0);
      const dedId = dedTotal ? await settingAccount('payrollDeductionsAccountId', 'استقطاعات الرواتب', 'liability') : '';
      const number = nextNumber(payrolls);
      const tag = `كشف رواتب ${p.month}`;
      const base = { currency: p.currency, exchangeRate: p.exchangeRate || 1, date: p.date };
      const drafts: OpDraft[] = [];
      const expense = new Map<string, number>();
      for (const l of lines) {
        const emp = accountsById[l.employeeId];
        const own = accountMeta[l.employeeId]?.employee?.salaryAccountId;
        const expId = own && accountsById[own] ? own : general;
        expense.set(expId, (expense.get(expId) || 0) + payrollGross(l));
        // الراتب المستحق (بعد الاستقطاعات) لحساب الموظف — السلف السابقة على حسابه تُخصم تلقائياً من رصيده
        drafts.push({ ...base, accountId: emp.id, amount: -r2(payrollGross(l) - (l.deductions || 0)), statement: `راتب ${p.month} مستحق` });
        if (p.payment === 'cash' && l.net > 0) {
          drafts.push({ ...base, accountId: emp.id, amount: l.net, statement: `صرف راتب ${p.month} نقداً من ${box!.name}` });
          drafts.push({ ...base, accountId: box!.cashAccountId!, amount: -l.net, statement: `صرف راتب ${p.month} — ${emp.name}` });
        }
      }
      expense.forEach((v, k) =>
        drafts.push({ ...base, accountId: k, amount: r2(v), statement: `${tag}${p.statement ? ` — ${p.statement}` : ''}` }),
      );
      if (dedTotal) drafts.push({ ...base, accountId: dedId, amount: -r2(dedTotal), statement: `استقطاعات ${tag}` });
      const { ops, updates } = buildOps(drafts);
      const id = randomId('PR');
      updates[`erp/payrolls/${id}`] = { ...p, lines, id, number, opIds: ops.map((o) => o.id), createdAt: localIso() };
      await write(updates);
      return id;
    },
    [accountsById, accountMeta, payrolls, cashboxes, settingAccount, buildOps, write],
  );

  const deletePayroll = useCallback<LedgerContextType['deletePayroll']>(
    async (id) => {
      const p = payrolls.find((x) => x.id === id);
      await write({ ...opRemovals(p?.opIds || []), [`erp/payrolls/${id}`]: null });
    },
    [payrolls, opRemovals, write],
  );

  const saveRate = useCallback<LedgerContextType['saveRate']>(
    async (r) => {
      if (!(r.rate > 0)) throw new Error('أدخل سعراً أكبر من صفر');
      const id = r.id || randomId('RT');
      const prev = rates.find((x) => x.id === id);
      await write({
        [`erp/rates/${id}`]: { id, currency: r.currency, date: r.date, rate: r.rate, createdAt: prev?.createdAt || localIso() },
      });
      return id;
    },
    [rates, write],
  );

  const deleteRate = useCallback<LedgerContextType['deleteRate']>((id) => write({ [`erp/rates/${id}`]: null }), [write]);

  const closePeriod = useCallback<LedgerContextType['closePeriod']>(
    async (until, retainedAccountId) => {
      if (!accountsById[retainedAccountId]) throw new Error('اختر حساب الأرباح المدوّرة');
      if (settings.closedUntil && until <= settings.closedUntil) throw new Error(`الفترة مُقفلة مسبقاً حتى ${settings.closedUntil}`);
      const date = `${until}T23:59:59.000`;
      const drafts: OpDraft[] = [];
      let net = 0;
      accounts
        .filter((a) => (a.category === 'revenue' || a.category === 'expense') && a.id !== retainedAccountId)
        .forEach((a) => {
          const b = r2((opsByAccount[a.id] || []).filter((o) => o.date.slice(0, 10) <= until).reduce((s, o) => s + o.amountUSD, 0));
          if (Math.abs(b) < 0.005) return;
          net += b;
          drafts.push({ accountId: a.id, amount: -b, currency: mainCurrency, exchangeRate: 1, date, statement: `قيد إقفال حتى ${until}` });
        });
      if (!drafts.length) throw new Error('لا توجد أرصدة إيرادات أو مصروفات لإقفالها');
      drafts.push({
        accountId: retainedAccountId,
        amount: r2(net),
        currency: mainCurrency,
        exchangeRate: 1,
        date,
        statement: `نتيجة الفترة حتى ${until} (${net <= 0 ? 'ربح' : 'خسارة'})`,
      });
      const { ops, updates } = buildOps(drafts);
      updates['erp/settings/closedUntil'] = until;
      updates['erp/settings/retainedEarningsAccountId'] = retainedAccountId;
      updates[`erp/closings/${randomId('CL')}`] = {
        until,
        retainedAccountId,
        opIds: ops.map((o) => o.id),
        net: r2(net),
        createdAt: localIso(),
      };
      await write(updates);
      return ops.length;
    },
    [accounts, accountsById, opsByAccount, settings.closedUntil, mainCurrency, buildOps, write],
  );


  const applySetup = useCallback<LedgerContextType['applySetup']>(
    async ({ profile: p, rows, mainCurrency: newCurrency }) => {
      const fresh = rows.filter((r) => !r.existing);
      // حسابات القالب بتصنيفات دليل الحسابات لا تُحسب في حد الخطة المجانية
      const limit = accountLimitError(
        webAccess,
        limitedCount,
        fresh.filter((r) => countsTowardFreeLimit(r.tpl, 'general')).length,
      );
      if (limit) throw new Error(limit);
      const updates: Updates = {};
      const taken: Account[] = [...accounts];
      const linkedSettings = new Set<string>();
      let created = 0;
      for (const r of rows) {
        let id = r.existing?.id;
        if (!id) {
          id = nextAccountId(taken);
          const acc: Account = {
            id,
            name: r.tpl.name,
            phone: '',
            address: '',
            type: r.tpl.type || 'cash',
            createdAt: localIso(),
            code: r.codeTaken ? '' : r.tpl.code,
            category: r.tpl.category,
            allowClientLogin: false,
            clientPhone: '',
            clientEmail: '',
            clientUid: '',
            groupId: '',
            entityType: '',
          };
          taken.push(acc);
          updates[`accounts/${id}`] = accountToJson(acc);
          if (r.tpl.role) updates[`erp/accountMeta/${id}/role`] = r.tpl.role;
          created++;
        }
        if (r.tpl.chapter && !accountMeta[id]?.chapter) updates[`erp/accountMeta/${id}/chapter`] = r.tpl.chapter;
        const key = r.tpl.setting;
        if (key && !linkedSettings.has(key)) {
          const cur = settings[key];
          if (!cur || !accountsById[cur]) {
            updates[`erp/settings/${key}`] = id;
            linkedSettings.add(key);
          }
        }
      }
      // حقول منفصلة حتى لا تُمسح حقول يكتبها الهاتف في نفس العقدة (أدواتي mobileTools…)
      const profile: Record<string, unknown> = { ...p, crNumber: p.crNumber || '', setupAt: localIso() };
      Object.entries(profile).forEach(([k, v]) => {
        if (v !== undefined) updates[`erp/profile/${k}`] = v;
      });
      if (newCurrency && newCurrency !== mainCurrency) {
        if (operations.length) throw new Error('لا يمكن تغيير العملة الرئيسية بعد وجود قيود');
        updates['erp/settings/mainCurrency'] = newCurrency;
        updates['erp/settings/mainCurrencyUpdatedAt'] = Date.now();
      }
      await write(updates);
      // عملة نقطة البيع تتبع العملة الرئيسية ما دامت لم تُضبط بغيرها (وإلا فشل ترحيل الجلسات لاحقاً)
      const target = newCurrency || mainCurrency;
      if (!salesCurrency || (newCurrency && salesCurrency === mainCurrency)) {
        await update(ref(db, `sales/${uid}/settings`), { currency: target }).catch(() => undefined);
      }
      return { created, linked: linkedSettings.size };
    },
    [accounts, accountsById, accountMeta, settings, mainCurrency, salesCurrency, uid, operations.length, webAccess, write, limitedCount],
  );

  /* ───────── الموازنة والارتباطات ───────── */

  const appropriations = useMemo(() => {
    const out: Record<string, Record<string, number>> = {};
    Object.entries((erp.budgets as Record<string, any>) || {}).forEach(([fy, lines]) => {
      out[fy] = {};
      Object.entries((lines as Record<string, any>) || {}).forEach(([acc, v]) => (out[fy][acc] = Number(v?.appropriation) || 0));
    });
    return out;
  }, [erp]);
  const budgetTransfers = useMemo(() => objToList(erp.budgetTransfers, parseTransfer).sort((a, b) => b.number - a.number), [erp]);
  const commitments = useMemo(() => objToList(erp.commitments, parseCommitment).sort((a, b) => b.number - a.number), [erp]);
  const approvalLevels = useMemo(() => parseLevels(erp.approvalLevels), [erp]);
  const fyStart = profile?.fiscalYearStartMonth ?? 1;

  /** المتاح في البند الآن (الاعتماد بعد المناقلات − المرتبط − المصروف) */
  const lineOf = useCallback(
    (fy: string, accountId: string) =>
      budgetLines(
        accounts.filter((a) => a.id === accountId),
        accountMeta,
        { appropriations: appropriations[fy] || {}, transfers: budgetTransfers, commitments },
        opsByAccount,
        fyRangeOfKey(fy, fyStart),
        fy,
      )[0],
    [accounts, accountMeta, appropriations, budgetTransfers, commitments, opsByAccount, fyStart],
  );

  const who = () => ({ by: actor?.uid || uid || '', byName: actor?.name || '' });
  const getCommitment = (id: string) => {
    const c = commitments.find((x) => x.id === id);
    if (!c) throw new Error('الطلب غير موجود');
    return c;
  };
  const money = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

  const saveAppropriations = useCallback<LedgerContextType['saveAppropriations']>(
    async (fy, values) => {
      const updates: Updates = {};
      Object.entries(values).forEach(([acc, v]) => {
        if (!Number.isFinite(v) || v < 0) throw new Error('الاعتماد يجب أن يكون رقماً موجباً');
        updates[`erp/budgets/${fy}/${acc}`] = v ? { appropriation: v } : null;
      });
      await write(updates);
    },
    [write],
  );

  const createTransfer = useCallback<LedgerContextType['createTransfer']>(
    async (t) => {
      if (!(t.amount > 0)) throw new Error('أدخل مبلغ المناقلة');
      if (t.fromAccountId === t.toAccountId) throw new Error('اختر بندين مختلفين');
      if (t.fromAccountId) {
        const from = lineOf(t.fy, t.fromAccountId);
        if (!from || from.available < t.amount) throw new Error(`المتاح في البند المنقول منه ${money(from?.available || 0)} فقط`);
      }
      const id = randomId('BT');
      const number = budgetTransfers.reduce((m, x) => Math.max(m, x.number), 0) + 1;
      await write({ [`erp/budgetTransfers/${id}`]: { ...t, fromAccountId: t.fromAccountId || null, number, ...who(), createdAt: localIso() } });
      return id;
    },
    [lineOf, budgetTransfers, write], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const saveApprovalLevels = useCallback<LedgerContextType['saveApprovalLevels']>(
    async (levels) => {
      if (!isOwner) throw new Error('مستويات الاعتماد يحددها المالك فقط');
      const node: Record<string, unknown> = {};
      levels.forEach((l, i) => {
        if (!l.name.trim()) throw new Error('أدخل اسم كل مستوى');
        node[l.id || randomId('AL')] = { name: l.name.trim(), upTo: l.upTo ?? null, approverUid: l.approverUid || null, order: i };
      });
      await write({ 'erp/approvalLevels': Object.keys(node).length ? node : null });
    },
    [isOwner, write],
  );

  const createCommitment = useCallback<LedgerContextType['createCommitment']>(
    async (c) => {
      if (!c.accountId) throw new Error('اختر بند الموازنة');
      if (!(c.amount > 0)) throw new Error('أدخل المبلغ التقديري');
      if (!c.description.trim()) throw new Error('اكتب وصف المطلوب شراؤه');
      const fy = fyKeyOf(c.date, fyStart);
      const id = randomId('PR');
      const number = commitments.reduce((m, x) => Math.max(m, x.number), 0) + 1;
      await write({
        [`erp/commitments/${id}`]: {
          ...c,
          supplierId: c.supplierId || null,
          description: c.description.trim(),
          fy,
          number,
          status: 'requested',
          requestedBy: actor?.uid || uid || '',
          requestedByName: actor?.name || '',
          approvals: [],
          opIds: [],
          createdAt: localIso(),
        },
      });
      return id;
    },
    [commitments, fyStart, actor, uid, write],
  );

  const decideCommitment = useCallback<LedgerContextType['decideCommitment']>(
    async (id, action, note) => {
      const c = getCommitment(id);
      if (c.status !== 'requested') throw new Error('الطلب ليس قيد الاعتماد');
      const levels = approvalLevels.length ? approvalLevels : [DEFAULT_LEVEL];
      const level = nextLevel(c, levels);
      if (!level) throw new Error('اكتملت الاعتمادات');
      if (!isOwner && level.approverUid && level.approverUid !== actor?.uid) throw new Error(`هذا المستوى (${level.name}) يعتمده شخص آخر`);
      const step = { levelId: level.id, levelName: level.name, action, ...who(), at: localIso(), note: note || '' };
      const approvals = [...c.approvals, step];
      let status: Commitment['status'] = 'requested';
      if (action === 'reject') status = 'rejected';
      else if (!nextLevel({ ...c, approvals }, levels)) {
        // آخر اعتماد = ارتباط: يُحجز المبلغ من البند بشرط كفاية المتاح
        const line = lineOf(c.fy, c.accountId);
        if (!line || line.available < c.amount)
          throw new Error(`لا يكفي المتاح في البند (${money(line?.available || 0)}) لارتباط ${money(c.amount)}. أجرِ مناقلة أولاً.`);
        status = 'committed';
      }
      await write({ [`erp/commitments/${id}/approvals`]: approvals, [`erp/commitments/${id}/status`]: status });
    },
    [commitments, approvalLevels, isOwner, actor, lineOf, write], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const orderCommitment = useCallback<LedgerContextType['orderCommitment']>(
    async (id, o) => {
      const c = getCommitment(id);
      if (c.status !== 'committed') throw new Error('أمر الشراء يصدر بعد الارتباط فقط');
      if (!o.supplierId) throw new Error('اختر المورد');
      const poNumber = commitments.reduce((m, x) => Math.max(m, x.poNumber || 0), 0) + 1;
      await write({
        [`erp/commitments/${id}/status`]: 'ordered',
        [`erp/commitments/${id}/supplierId`]: o.supplierId,
        [`erp/commitments/${id}/poDate`]: o.poDate,
        [`erp/commitments/${id}/deliveryTerms`]: o.deliveryTerms || '',
        [`erp/commitments/${id}/poNumber`]: poNumber,
      });
    },
    [commitments, write], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const receiveCommitment = useCallback<LedgerContextType['receiveCommitment']>(
    async (id, r) => {
      const c = getCommitment(id);
      if (c.status !== 'ordered') throw new Error('الاستلام يكون بعد أمر الشراء');
      await write({
        [`erp/commitments/${id}/status`]: 'received',
        [`erp/commitments/${id}/receivedDate`]: r.receivedDate,
        [`erp/commitments/${id}/receivedNote`]: r.receivedNote || '',
      });
    },
    [commitments, write], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const payCommitment = useCallback<LedgerContextType['payCommitment']>(
    async (id, p) => {
      const c = getCommitment(id);
      if (c.status !== 'received') throw new Error('أمر الصرف يكون بعد محضر الاستلام');
      if (!(p.amount > 0) || p.amount > c.amount + 1e-9) throw new Error(`مبلغ الصرف بين 0 و${money(c.amount)} (المبلغ المرتبط)`);
      if (!p.payAccountId) throw new Error('اختر حساب الصرف');
      const payNumber = commitments.reduce((m, x) => Math.max(m, x.payNumber || 0), 0) + 1;
      const tag = `أمر صرف رقم ${payNumber} (أمر شراء ${c.poNumber || '—'})`;
      const supplier = c.supplierId ? accountsById[c.supplierId]?.name : '';
      const base = { currency: mainCurrency, exchangeRate: 1, date: p.date };
      const { ops, updates } = buildOps([
        { ...base, accountId: c.accountId, amount: p.amount, statement: `${tag}: ${c.description}${supplier ? ` — ${supplier}` : ''}` },
        { ...base, accountId: p.payAccountId, amount: -p.amount, statement: `${tag}: ${c.description}` },
      ]);
      Object.assign(updates, {
        [`erp/commitments/${id}/status`]: 'paid',
        [`erp/commitments/${id}/paidAmount`]: p.amount,
        [`erp/commitments/${id}/paidDate`]: p.date,
        [`erp/commitments/${id}/payAccountId`]: p.payAccountId,
        [`erp/commitments/${id}/payNumber`]: payNumber,
        [`erp/commitments/${id}/opIds`]: ops.map((o) => o.id),
      });
      await write(updates);
    },
    [commitments, accountsById, mainCurrency, buildOps, write], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const cancelCommitment = useCallback<LedgerContextType['cancelCommitment']>(
    async (id, reason) => {
      const c = getCommitment(id);
      if (c.status === 'paid') throw new Error('لا يمكن إلغاء طلب صُرف. احذف قيود أمر الصرف أولاً من سجل القيود.');
      if (c.status === 'cancelled' || c.status === 'rejected') return;
      await write({ [`erp/commitments/${id}/status`]: 'cancelled', [`erp/commitments/${id}/cancelReason`]: reason || '' });
    },
    [commitments, write], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const value: LedgerContextType = {
    ready: accountsRaw !== undefined && opsRaw !== undefined,
    accounts,
    accountsById,
    groups,
    operations,
    orphanOperations,
    saveCompany,
    opsByAccount,
    balances,
    company,
    mainCurrency,
    insights,
    settings,
    accountMeta,
    roleOf,
    limitedCount,
    phoneCashboxes,
    cashboxes,
    vouchers,
    warehouses,
    items,
    moves,
    cheques,
    invoices,
    quotes,
    notes,
    payrolls,
    rates,
    error,
    clearError: () => setError(null),
    saveAccount,
    deleteAccount,
    buildOps,
    addOperations,
    updateOperation,
    deleteOperations,
    ensureAccount,
    saveSettings,
    setAccountRole,
    saveCashbox,
    deleteCashbox,
    createVoucher,
    deleteVoucher,
    saveWarehouse,
    deleteWarehouse,
    saveItem,
    importParties,
    importItems,
    deleteItem,
    createMove,
    deleteMove,
    createCheque,
    changeChequeStatus,
    deleteCheque,
    saveAccountMeta,
    createInvoice,
    posPostings,
    postPosSession,
    deleteInvoice,
    saveQuote,
    setQuoteStatus,
    deleteQuote,
    createNote,
    deleteNote,
    createPayroll,
    deletePayroll,
    saveRate,
    deleteRate,
    closePeriod,
    profile,
    applySetup,
    appropriations,
    budgetTransfers,
    commitments,
    approvalLevels,
    saveAppropriations,
    createTransfer,
    saveApprovalLevels,
    createCommitment,
    decideCommitment,
    orderCommitment,
    receiveCommitment,
    payCommitment,
    cancelCommitment,
  };

  return <LedgerContext.Provider value={value}>{children}</LedgerContext.Provider>;
};

export const useLedger = () => {
  const ctx = useContext(LedgerContext);
  if (!ctx) throw new Error('useLedger must be used within LedgerProvider');
  return ctx;
};
