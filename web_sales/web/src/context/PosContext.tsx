import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { increment, onChildAdded, push, ref, remove, update } from 'firebase/database';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from '../config/firebase';
import { watchValue } from '../lib/offlineStore';
import { assertCanWrite, ROLES } from '../lib/team';
import { createMember, removeMember, updateMemberFields } from '../lib/teamApi';
import { logAudit, valueAt } from '../lib/audit';
import { playSound, soundOfWrite } from '../lib/sounds';
import { ImportRow } from '../lib/importer';
import { useApp } from './AppContext';
import {
  CashRegister,
  CatalogEntry,
  PayMethod,
  PosBranch,
  PosEmployee,
  PosInvoiceItem,
  PosProduct,
  PosSession,
  PosWarehouse,
  ProductMeta,
  WarehouseLinks,
  BusinessType,
  cartTotals,
  parseBranch,
  parseEmployee,
  parseProduct,
  parseRegister,
  parseWarehouse,
  productToJson,
} from '../lib/pos';
import { catalogToJson, lookupBarcode } from '../lib/productLookup';

// بيانات نقطة البيع تحت sales/{ownerUid} — يعمل للمالك (لوحة التحكم) وللكاشير (واجهة البيع)،
// والكتابة بنفس أشكال تطبيق الهاتف حتى تبقى المزامنة في الاتجاهين.

type Updates = Record<string, unknown>;

const list = <T,>(v: any, parse: (k: string, j: any) => T): T[] =>
  v && typeof v === 'object' ? Object.entries(v).map(([k, j]) => parse(k, j)) : [];

const nowIso = () => {
  // نفس DateTime.toIso8601String في Dart (بدون منطقة زمنية)
  const d = new Date();
  const p = (x: number, w = 2) => String(x).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
};

export interface PosSettings {
  /** نسبة الخصم القصوى للكاشير بلا موافقة (الافتراضي 10) */
  maxDiscountPct: number;
  /** بعد تحديث تطبيق الهاتف: لا يكتب الكاشير الفواتير والمخزون مباشرة أبداً */
  serverOnly: boolean;
}

export interface QueueItem {
  id: string;
  sessionId: string;
  status: 'pending' | 'processing' | 'done' | 'rejected';
  number?: string;
  total?: number;
  error?: string;
  clientAt?: string;
  clientTotal?: number;
  flags?: Record<string, number>;
}

export interface Approval {
  id: string;
  type: 'discount' | 'return';
  amount: number;
  invoiceId?: string | null;
  registerId: string;
  branchId?: string | null;
  note?: string;
  requestedBy: string;
  requestedName: string;
  status: 'pending' | 'approved' | 'rejected';
  usedBy?: string | null;
  createdAt: string;
  decidedName?: string;
}

export const DEFAULT_MAX_DISCOUNT_PCT = 10;

const call = async <T,>(name: string, data: unknown): Promise<T> => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error('هذه العملية تحتاج اتصالاً بالإنترنت');
  try {
    return (await httpsCallable(functions, name)(data)).data as T;
  } catch (e: any) {
    throw new Error(e?.message && !/^internal$/i.test(e.message) ? e.message : 'تعذّر التنفيذ، حاول مرة أخرى');
  }
};

export interface CheckoutInput {
  items: PosInvoiceItem[];
  method: PayMethod;
  paid: number;
  discount: number;
  customerName?: string;
  customerPhone?: string;
  bankName?: string;
  /** موافقة مدير على خصم أكبر من حد الكاشير */
  approvalId?: string;
}

interface PosContextType {
  ready: boolean;
  ownerUid: string;
  isCashier: boolean;
  /** سجل الكاشير الحالي (للكاشير فقط) */
  me: PosEmployee | null;
  branches: PosBranch[];
  warehouses: PosWarehouse[];
  products: PosProduct[];
  registers: CashRegister[];
  employees: PosEmployee[];
  sessions: PosSession[];
  links: WarehouseLinks;
  productMeta: Record<string, ProductMeta>;
  catalog: Record<string, CatalogEntry>;
  currency: string;

  saveBranch: (b: { id?: string; name: string; address?: string; phone?: string; type?: BusinessType }) => Promise<string>;
  deleteBranch: (id: string) => Promise<void>;
  saveWarehouse: (w: { id?: string; name: string; branchId: string }) => Promise<string>;
  deleteWarehouse: (id: string) => Promise<void>;
  setWarehouseLinks: (id: string, linked: string[]) => Promise<void>;
  saveRegister: (r: { id?: string; name: string; branchId: string }) => Promise<string>;
  deleteRegister: (id: string) => Promise<void>;
  createCashier: (c: { name: string; email: string; password: string; phone?: string; role: 'cashier' | 'manager'; branchId: string; cashRegisterId: string }) => Promise<string>;
  updateEmployee: (uid: string, data: Partial<Pick<PosEmployee, 'name' | 'phone' | 'role' | 'branchId' | 'cashRegisterId'>>) => Promise<void>;
  removeEmployee: (uid: string) => Promise<void>;
  saveProduct: (p: Partial<PosProduct> & { name: string; warehouseId: string }, meta?: ProductMeta) => Promise<string>;
  /** استيراد منتجات من Excel إلى مخزن في كتابة واحدة */
  importProducts: (rows: ImportRow[], warehouseId: string) => Promise<{ added: number; updated: number }>;
  deleteProduct: (id: string) => Promise<void>;
  transferStock: (productId: string, toWarehouseId: string, qty: number) => Promise<void>;
  /** يبحث في دليل الشركة ثم في قواعد المنتجات العالمية ويحفظ النتيجة */
  resolveBarcode: (code: string) => Promise<CatalogEntry | null>;

  openSession: (registerId: string, openingCash: number) => Promise<string>;
  /** الإغلاق من الخادم: يحسب المتوقع والعجز ويرحّل القيد (يحتاج اتصالاً) */
  closeSession: (session: PosSession, countedCash: number, note?: string, cashCount?: Record<string, number>) => Promise<{ overShort: number; postError?: string }>;
  /** مراجعة المشرف لجلسة مغلقة (المالك أو مدير الفرع) */
  reviewSession: (sessionId: string, note?: string) => Promise<void>;
  /** البيع: طلب في طابور الخادم (يعمل بدون اتصال). الرقم النهائي يصل من الخادم */
  checkout: (registerId: string, input: CheckoutInput) => Promise<{ number: string; change: number; queueId: string }>;
  /** سياسة المالك: حد خصم الكاشير، والبيع من الخادم فقط */
  posSettings: PosSettings;
  savePosSettings: (s: Partial<PosSettings>) => Promise<void>;
  /** طلبات البيع التي أرسلها المستخدم الحالي وحالتها */
  queue: QueueItem[];
  approvals: Approval[];
  requestApproval: (a: { type: 'discount' | 'return'; amount: number; registerId: string; invoiceId?: string; note?: string }) => Promise<string>;
  decideApproval: (id: string, approve: boolean) => Promise<void>;
  returnSale: (r: { invoiceId: string; sessionId: string; items: Array<{ productId: string; quantity: number }>; method: PayMethod; approvalId?: string; reason?: string }) => Promise<{ amount: number }>;
  /** ترحيل جلسة مغلقة يدوياً (إن تعذّر الترحيل التلقائي) */
  postSession: (sessionId: string) => Promise<void>;
  /** تكلفة المنتجات (sales/{owner}/itemCosts) — لا يراها الكاشير */
  itemCosts: Record<string, number>;
  relayScan: (registerId: string, code: string) => Promise<void>;
}

const PosContext = createContext<PosContextType | undefined>(undefined);

export const PosProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, ownerUid: owner, isCashier, currency, member, actor } = useApp();
  const ownerUid = owner || '';
  const [raw, setRaw] = useState<Record<string, any>>({});
  const [loaded, setLoaded] = useState<Set<string>>(new Set());
  const rawRef = useRef<Record<string, any>>({});
  rawRef.current = raw;

  // الكاشير لا يرى إلا سجله وجلساته وطلباته، ومدير الفرع جلسات فرعه وموظفيه (قواعد Firebase ترفض الباقي)
  const selfUid = isCashier ? user?.uid || '' : '';
  const branchScope = !isCashier && member?.branchId ? member.branchId : '';
  const uidNow = user?.uid || '';
  useEffect(() => {
    if (!ownerUid) return;
    const nodes = [
      'branches', 'warehouses', 'products', 'cashRegisters', 'employees', 'invoiceSequence', 'posSessions', 'warehouseLinks',
      'productMeta', 'barcodeCatalog', 'posSettings', 'posQueue', 'approvals', ...(isCashier ? [] : ['itemCosts']),
    ];
    const subs = nodes.map((n) => {
      const done = (v: any) => {
        setRaw((r) => ({ ...r, [n]: v }));
        setLoaded((l) => (l.has(n) ? l : new Set(l).add(n)));
      };
      const failed = () => done(null);
      const by = (child: string, equals: string) => watchValue(`sales/${ownerUid}/${n}`, done, failed, { child, equals });
      if (n === 'posQueue') return uidNow ? by('createdByUid', uidNow) : () => undefined;
      if (selfUid && n === 'employees') return watchValue(`sales/${ownerUid}/employees/${selfUid}`, (v) => done(v ? { [selfUid]: v } : null), failed);
      if (selfUid && n === 'posSessions') return by('cashierUid', selfUid);
      if (selfUid && n === 'approvals') return by('requestedBy', selfUid);
      if (branchScope && (n === 'posSessions' || n === 'employees' || n === 'approvals')) return by('branchId', branchScope);
      return watchValue(`sales/${ownerUid}/${n}`, done, failed);
    });
    return () => subs.forEach((u) => u());
  }, [ownerUid, selfUid, branchScope, uidNow, isCashier]);

  const branches = useMemo(() => list(raw.branches, parseBranch).sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [raw.branches]);
  const warehouses = useMemo(() => list(raw.warehouses, parseWarehouse), [raw.warehouses]);
  // التكلفة من itemCosts (منفصلة عن المنتج حتى لا يراها الكاشير)، وإلا من حقل الهاتف القديم
  const products = useMemo(
    () =>
      list(raw.products, parseProduct)
        .map((p) => (raw.itemCosts?.[p.id]?.cost !== undefined ? { ...p, costPrice: Number(raw.itemCosts[p.id].cost) || 0 } : p))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [raw.products, raw.itemCosts],
  );
  const registers = useMemo(() => list(raw.cashRegisters, parseRegister), [raw.cashRegisters]);
  const employees = useMemo(() => list(raw.employees, parseEmployee), [raw.employees]);
  const sessions = useMemo(
    () => list<PosSession>(raw.posSessions, (k, j) => ({ ...j, id: k })).sort((a, b) => (b.openedAt || '').localeCompare(a.openedAt || '')),
    [raw.posSessions],
  );
  const links: WarehouseLinks = useMemo(() => {
    const out: WarehouseLinks = {};
    Object.entries(raw.warehouseLinks || {}).forEach(([k, v]) => (out[k] = Array.isArray(v) ? v.filter(Boolean) : Object.values(v as any).map(String)));
    return out;
  }, [raw.warehouseLinks]);
  const productMeta: Record<string, ProductMeta> = useMemo(() => raw.productMeta || {}, [raw.productMeta]);
  const catalog: Record<string, CatalogEntry> = useMemo(() => raw.barcodeCatalog || {}, [raw.barcodeCatalog]);
  const posSettings: PosSettings = useMemo(
    () => ({
      maxDiscountPct: Number.isFinite(Number(raw.posSettings?.maxDiscountPct)) && raw.posSettings?.maxDiscountPct !== null && raw.posSettings?.maxDiscountPct !== undefined ? Number(raw.posSettings.maxDiscountPct) : DEFAULT_MAX_DISCOUNT_PCT,
      serverOnly: raw.posSettings?.serverOnly === true,
    }),
    [raw.posSettings],
  );
  const queue: QueueItem[] = useMemo(
    () =>
      list<QueueItem>(raw.posQueue, (k, j) => ({ ...j, id: k, status: j?.status || 'pending' })).sort((a, b) => (b.clientAt || '').localeCompare(a.clientAt || '')),
    [raw.posQueue],
  );
  const approvals: Approval[] = useMemo(
    () => list<Approval>(raw.approvals, (k, j) => ({ ...j, id: k })).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')),
    [raw.approvals],
  );
  const itemCosts: Record<string, number> = useMemo(
    () => Object.fromEntries(Object.entries(raw.itemCosts || {}).map(([k, v]: [string, any]) => [k, Number(v?.cost) || 0])),
    [raw.itemCosts],
  );
  const me = useMemo(() => (isCashier && user ? employees.find((e) => e.uid === user.uid) || null : null), [isCashier, user, employees]);

  const write = useCallback(
    // silent: كتابات في الخلفية (ذاكرة الباركود، تمرير المسح من الهاتف) بلا صوت
    (updates: Updates, opts: { silent?: boolean } = {}) => {
      if (!ownerUid) return Promise.reject(new Error('لم يتم تسجيل الدخول'));
      const prevRaw = rawRef.current;
      const prefixed = Object.fromEntries(Object.entries(updates).map(([k, v]) => [`sales/${k}`, v]));
      try {
        assertCanWrite(member, Object.keys(prefixed));
      } catch (e) {
        if (!opts.silent) playSound('error');
        return Promise.reject(e);
      }
      return update(ref(db, `sales/${ownerUid}`), updates).then(
        () => {
          if (!opts.silent) playSound(soundOfWrite(updates));
          if (actor) logAudit(ownerUid, actor, prefixed, (p) => valueAt(prevRaw, p.slice('sales/'.length)));
        },
        (e) => {
          if (!opts.silent) playSound('error');
          throw e;
        },
      );
    },
    [ownerUid, member, actor],
  );
  const newKey = useCallback((node: string) => push(ref(db, `sales/${ownerUid}/${node}`)).key!, [ownerUid]);

  // التكلفة تُحفظ في itemCosts (لا يقرؤها الكاشير). حقل costPrice في المنتج يبقى لتطبيق الهاتف القديم،
  // ويُصفَّر بعد تفعيل "البيع من الخادم فقط" (أي بعد تحديث الهاتف)
  const serverOnly = raw.posSettings?.serverOnly === true;
  const prodJson = useCallback((p: PosProduct) => productToJson(serverOnly ? { ...p, costPrice: 0 } : p), [serverOnly]);
  const costEntry = (cost: number) => ({ cost: Number(cost) || 0, updatedAt: nowIso() });

  /* ───────── المالك: الفروع والمخازن والصناديق ───────── */

  const saveBranch = useCallback<PosContextType['saveBranch']>(
    async (b) => {
      const id = b.id || newKey('branches');
      const prev = branches.find((x) => x.id === id);
      // نفس Branch.toJson
      await write({
        [`branches/${id}`]: {
          name: b.name.trim(),
          ownerUid,
          address: b.address ?? prev?.address ?? null,
          phone: b.phone ?? prev?.phone ?? null,
          type: b.type || prev?.type || 'store',
          createdAt: prev?.createdAt || nowIso(),
        },
      });
      return id;
    },
    [branches, newKey, ownerUid, write],
  );

  const deleteBranch = useCallback<PosContextType['deleteBranch']>(
    async (id) => {
      if (warehouses.some((w) => w.branchId === id) || registers.some((r) => r.branchId === id))
        throw new Error('احذف مخازن وصناديق الفرع أو انقلها لفرع آخر أولاً');
      await write({ [`branches/${id}`]: null });
    },
    [warehouses, registers, write],
  );

  const saveWarehouse = useCallback<PosContextType['saveWarehouse']>(
    async (w) => {
      const id = w.id || newKey('warehouses');
      await write({ [`warehouses/${id}`]: { name: w.name.trim(), branchId: w.branchId, ownerUid } });
      return id;
    },
    [newKey, ownerUid, write],
  );

  const deleteWarehouse = useCallback<PosContextType['deleteWarehouse']>(
    async (id) => {
      if (products.some((p) => p.warehouseId === id)) throw new Error('المخزن فيه منتجات — انقلها أو احذفها أولاً');
      const u: Updates = { [`warehouses/${id}`]: null, [`warehouseLinks/${id}`]: null };
      Object.entries(links).forEach(([k, v]) => v.includes(id) && (u[`warehouseLinks/${k}`] = v.filter((x) => x !== id)));
      await write(u);
    },
    [products, links, write],
  );

  /** الربط متبادل: إذا رُبط أ بـ ب يُربط ب بـ أ */
  const setWarehouseLinks = useCallback<PosContextType['setWarehouseLinks']>(
    async (id, linked) => {
      const u: Updates = { [`warehouseLinks/${id}`]: linked };
      warehouses.forEach((w) => {
        if (w.id === id) return;
        const cur = new Set(links[w.id] || []);
        const want = linked.includes(w.id);
        if (want === cur.has(id)) return;
        want ? cur.add(id) : cur.delete(id);
        u[`warehouseLinks/${w.id}`] = Array.from(cur);
      });
      await write(u);
    },
    [warehouses, links, write],
  );

  const saveRegister = useCallback<PosContextType['saveRegister']>(
    async (r) => {
      const id = r.id || newKey('cashRegisters');
      const prev = registers.find((x) => x.id === id);
      await write({ [`cashRegisters/${id}`]: { name: r.name.trim(), branchId: r.branchId, ownerUid, sessionOpen: prev?.sessionOpen ?? false } });
      return id;
    },
    [registers, newKey, ownerUid, write],
  );

  const deleteRegister = useCallback<PosContextType['deleteRegister']>(
    async (id) => {
      if (registers.find((r) => r.id === id)?.sessionOpen) throw new Error('الصندوق عليه جلسة مفتوحة — أغلقها أولاً');
      const u: Updates = { [`cashRegisters/${id}`]: null };
      employees.filter((e) => e.cashRegisterId === id).forEach((e) => (u[`employees/${e.uid}/cashRegisterId`] = null));
      await write(u);
    },
    [registers, employees, write],
  );

  /* ───────── المالك: حسابات الكاشير ───────── */

  // حسابات الموظفين تمر بدوال الخادم (lib/teamApi): العضوية وسجل نقطة البيع ومرآة الهاتف معاً،
  // والحذف يلغي جلسات الدخول ويعطّل الحساب. لا يكتب المتصفح سجل الموظف مباشرة.
  const createCashier = useCallback<PosContextType['createCashier']>(
    async (c) => {
      if (isCashier) throw new Error('صلاحية المالك فقط');
      const role = c.role === 'manager' ? 'branchManager' : 'cashier';
      return createMember(ownerUid, actor!, { name: c.name, email: c.email, phone: c.phone, role, perms: ROLES[role].perms, branchId: c.branchId, cashRegisterId: c.cashRegisterId }, c.password);
    },
    [isCashier, ownerUid, actor],
  );

  const updateEmployee = useCallback<PosContextType['updateEmployee']>(
    async (uid, data) => {
      if (isCashier) throw new Error('صلاحية المالك فقط');
      const prev = employees.find((e) => e.uid === uid);
      const posRole = data.role ?? prev?.role;
      const role = posRole === 'manager' ? 'branchManager' : 'cashier';
      await updateMemberFields(uid, {
        ...data,
        role,
        branchId: data.branchId === undefined ? prev?.branchId ?? null : data.branchId,
        cashRegisterId: data.cashRegisterId === undefined ? prev?.cashRegisterId ?? null : data.cashRegisterId,
      });
    },
    [isCashier, employees],
  );

  const removeEmployee = useCallback<PosContextType['removeEmployee']>(
    async (uid) => {
      if (isCashier) throw new Error('ليس لديك صلاحية حذف الموظفين');
      await removeMember(uid);
    },
    [isCashier],
  );

  /* ───────── المنتجات ───────── */

  const saveProduct = useCallback<PosContextType['saveProduct']>(
    async (p, meta) => {
      const id = p.id || newKey('products');
      const prev = products.find((x) => x.id === id);
      if (p.barcode && products.some((x) => x.id !== id && x.barcode === p.barcode && x.warehouseId === p.warehouseId))
        throw new Error('الباركود مستخدم لمنتج آخر في نفس المخزن');
      const full: PosProduct = {
        id,
        ownerUid,
        name: p.name.trim(),
        warehouseId: p.warehouseId,
        barcode: p.barcode ?? prev?.barcode ?? null,
        category: p.category ?? prev?.category ?? null,
        description: p.description ?? prev?.description ?? null,
        costPrice: Number(p.costPrice ?? prev?.costPrice ?? 0) || 0,
        sellPrice: Number(p.sellPrice ?? prev?.sellPrice ?? 0) || 0,
        quantity: Number(p.quantity ?? prev?.quantity ?? 0) || 0,
        vatRate: Number(p.vatRate ?? prev?.vatRate ?? 0) || 0,
        branchPrices: p.branchPrices ?? prev?.branchPrices ?? {},
        expiryDate: p.expiryDate ?? prev?.expiryDate ?? null,
        productionDate: p.productionDate ?? prev?.productionDate ?? null,
        trackExpiry: p.trackExpiry ?? prev?.trackExpiry ?? false,
      };
      const u: Updates = prev
        ? Object.fromEntries(Object.entries(prodJson(full)).map(([k, v]) => [`products/${id}/${k}`, v]))
        : { [`products/${id}`]: prodJson(full) };
      u[`itemCosts/${id}`] = costEntry(full.costPrice);
      if (meta) u[`productMeta/${id}`] = Object.fromEntries(Object.entries(meta).filter(([, v]) => v));
      await write(u);
      return id;
    },
    [products, newKey, ownerUid, write, prodJson],
  );

  const importProducts = useCallback<PosContextType['importProducts']>(
    async (rows, warehouseId) => {
      const u: Updates = {};
      let added = 0;
      let updated = 0;
      const num = (v: unknown) => Number(v) || 0;
      for (const r of rows) {
        const v = r.values;
        const prev = r.existingId ? products.find((x) => x.id === r.existingId) : undefined;
        if (r.status === 'update' && prev) {
          const patch: Partial<PosProduct> = {};
          if (v.barcode) patch.barcode = String(v.barcode);
          if (v.category) patch.category = String(v.category);
          (['sellPrice', 'costPrice', 'quantity', 'vatRate'] as const).forEach((k) => v[k] != null && (patch[k] = num(v[k])));
          if (v.expiryDate) Object.assign(patch, { expiryDate: String(v.expiryDate), trackExpiry: true });
          u[`products/${prev.id}`] = prodJson({ ...prev, ...patch });
          if (patch.costPrice !== undefined) u[`itemCosts/${prev.id}`] = costEntry(patch.costPrice);
          updated++;
        } else if (r.status === 'new') {
          const id = newKey('products');
          u[`products/${id}`] = prodJson({
            id,
            ownerUid,
            name: String(v.name).trim(),
            warehouseId,
            barcode: v.barcode ? String(v.barcode) : null,
            category: v.category ? String(v.category) : null,
            description: null,
            costPrice: num(v.costPrice),
            sellPrice: num(v.sellPrice),
            quantity: num(v.quantity),
            vatRate: num(v.vatRate),
            branchPrices: {},
            expiryDate: v.expiryDate ? String(v.expiryDate) : null,
            productionDate: null,
            trackExpiry: !!v.expiryDate,
          });
          u[`itemCosts/${id}`] = costEntry(num(v.costPrice));
          added++;
        }
      }
      if (Object.keys(u).length) await write(u);
      return { added, updated };
    },
    [products, newKey, ownerUid, write, prodJson],
  );

  const deleteProduct = useCallback<PosContextType['deleteProduct']>((id) => write({ [`products/${id}`]: null, [`productMeta/${id}`]: null, [`itemCosts/${id}`]: null }), [write]);

  /** تحويل كمية بين مخزنين مرتبطين: ينقص من المنتج ويزيد نفس الباركود في المخزن الآخر (أو يُنشأ) */
  const transferStock = useCallback<PosContextType['transferStock']>(
    async (productId, toWarehouseId, qty) => {
      const p = products.find((x) => x.id === productId);
      if (!p) throw new Error('المنتج غير موجود');
      if (!(qty > 0) || qty > p.quantity) throw new Error(`الكمية المتاحة ${p.quantity}`);
      if (!(links[p.warehouseId] || []).includes(toWarehouseId)) throw new Error('المخزنان غير مرتبطين — اربطهما من تبويب المخازن');
      const target = products.find((x) => x.warehouseId === toWarehouseId && ((p.barcode && x.barcode === p.barcode) || x.name === p.name));
      const u: Updates = { [`products/${p.id}/quantity`]: increment(-qty) };
      if (target) u[`products/${target.id}/quantity`] = increment(qty);
      else {
        const id = newKey('products');
        u[`products/${id}`] = prodJson({ ...p, id, warehouseId: toWarehouseId, quantity: qty });
        u[`itemCosts/${id}`] = costEntry(p.costPrice);
        if (productMeta[p.id]) u[`productMeta/${id}`] = productMeta[p.id];
      }
      u[`stockTransfers/${newKey('stockTransfers')}`] = {
        productId,
        name: p.name,
        from: p.warehouseId,
        to: toWarehouseId,
        qty,
        byUid: user?.uid || '',
        at: nowIso(),
      };
      await write(u);
    },
    [products, links, productMeta, newKey, user, write, prodJson],
  );

  const resolveBarcode = useCallback<PosContextType['resolveBarcode']>(
    async (code) => {
      const c = code.trim();
      if (!c) return null;
      if (catalog[c]) return catalog[c];
      const found = await lookupBarcode(c);
      if (found) await write({ [`barcodeCatalog/${c}`]: catalogToJson(found) }, { silent: true }).catch(() => undefined);
      return found;
    },
    [catalog, write],
  );

  /* ───────── الكاشير: الجلسات والبيع ───────── */

  const openSession = useCallback<PosContextType['openSession']>(
    async (registerId, openingCash) => {
      const reg = registers.find((r) => r.id === registerId);
      if (!reg) throw new Error('الصندوق غير موجود');
      if (sessions.some((s) => s.registerId === registerId && !s.closedAt)) throw new Error('على هذا الصندوق جلسة مفتوحة بالفعل');
      if (!(openingCash >= 0)) throw new Error('النقدية الافتتاحية لا تكون سالبة');
      const id = newKey('posSessions');
      // المجاميع لا يكتبها المتصفح: الخادم يضيف كل بيع ومرتجع إليها
      await write({
        [`posSessions/${id}`]: {
          registerId,
          branchId: reg.branchId,
          cashierUid: user?.uid || '',
          cashierName: me?.name || member?.name || user?.displayName || user?.email || '',
          openedAt: nowIso(),
          openingCash: openingCash || 0,
        },
        // نفس الحقل الذي يقرأه تطبيق الهاتف لحالة الصندوق
        [`cashRegisters/${registerId}/sessionOpen`]: true,
      });
      return id;
    },
    [registers, sessions, newKey, user, me, member, write],
  );

  const closeSession = useCallback<PosContextType['closeSession']>(
    async (session, countedCash, note, cashCount) => {
      const pending = queue.filter((q) => q.sessionId === session.id && (q.status === 'pending' || q.status === 'processing')).length;
      if (pending) throw new Error(`بانتظار إرسال ${pending} عملية بيع إلى الخادم — تأكد من الاتصال ثم أغلق`);
      const r = await call<{ totals: { overShort: number }; posting: { ok: boolean; error?: string } }>('posClose', {
        ownerUid,
        sessionId: session.id,
        countedCash,
        note: note || '',
        ...(cashCount ? { cashCount } : {}),
      });
      playSound('success');
      return { overShort: r.totals.overShort, postError: r.posting.ok ? undefined : r.posting.error };
    },
    [queue, ownerUid],
  );

  const checkout = useCallback<PosContextType['checkout']>(
    async (registerId, input) => {
      const reg = registers.find((r) => r.id === registerId);
      if (!reg) throw new Error('لا يوجد صندوق مرتبط بحسابك');
      const session = sessions.find((s) => s.registerId === registerId && !s.closedAt);
      if (!session || !reg.sessionOpen) throw new Error('افتح الجلسة أولاً');
      if (!input.items.length) throw new Error('السلة فارغة');
      const t = cartTotals(input.items, input.discount);
      if (input.method === 'cash' && input.paid + 1e-9 < t.rounded) throw new Error('المبلغ المدفوع أقل من الإجمالي');
      // الكاشير: الخصم فوق حد المالك يحتاج موافقة (الخادم يفرضها أيضاً)
      const gross = cartTotals(input.items, 0).total;
      if (isCashier && input.discount > (gross * posSettings.maxDiscountPct) / 100 + 1e-9 && !input.approvalId)
        throw new Error(`الخصم أكبر من حدك (${posSettings.maxDiscountPct}%) — اطلب موافقة المدير`);
      const id = newKey('posQueue');
      // طلب البيع فقط: الخادم يسعّر من القاعدة ويرقّم وينقص المخزون ويضيف إلى الجلسة (members/posQueueSale)
      const req = {
        sessionId: session.id,
        registerId,
        createdByUid: user?.uid || '',
        items: input.items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
        method: input.method,
        paid: input.method === 'cash' ? input.paid : t.rounded,
        discount: input.discount || 0,
        customerPhone: input.customerPhone?.trim() || null,
        customerName: input.customerName?.trim() || null,
        bankName: input.bankName?.trim() || null,
        approvalId: input.approvalId || null,
        clientAt: nowIso(),
        clientTotal: t.rounded,
      };
      // بدون اتصال: الطلب محفوظ محلياً ويُرسل عند عودة الشبكة، فلا ننتظر تأكيد الخادم أكثر من لحظة
      const sent = write({ [`posQueue/${id}`]: req });
      sent.catch(() => undefined);
      await Promise.race([sent, new Promise((r) => setTimeout(r, 1500))]);
      // رقم مؤقت للإيصال حتى يصل الرقم النهائي من الخادم
      return { number: `مؤقت-${id.slice(-6)}`, change: input.method === 'cash' ? input.paid - t.rounded : 0, queueId: id };
    },
    [registers, sessions, user, isCashier, posSettings, newKey, write],
  );

  const savePosSettings = useCallback<PosContextType['savePosSettings']>(
    async (p) => {
      if (member || isCashier) throw new Error('سياسة نقطة البيع للمالك وحده');
      const u: Updates = {};
      if (p.maxDiscountPct !== undefined) {
        if (!(p.maxDiscountPct >= 0 && p.maxDiscountPct <= 100)) throw new Error('النسبة بين 0 و100');
        u['posSettings/maxDiscountPct'] = p.maxDiscountPct;
      }
      if (p.serverOnly !== undefined) u['posSettings/serverOnly'] = p.serverOnly;
      await write(u);
    },
    [member, isCashier, write],
  );

  const requestApproval = useCallback<PosContextType['requestApproval']>(
    async (a) => {
      const id = newKey('approvals');
      const mine = me || employees.find((e) => e.uid === user?.uid);
      await write({
        [`approvals/${id}`]: {
          type: a.type,
          amount: Math.round((Number(a.amount) || 0) * 100) / 100,
          invoiceId: a.invoiceId || null,
          registerId: a.registerId,
          // القواعد تشترط فرع سجل الموظف نفسه
          branchId: mine?.branchId || null,
          note: (a.note || '').slice(0, 200),
          requestedBy: user?.uid || '',
          requestedName: mine?.name || member?.name || user?.email || '',
          status: 'pending',
          createdAt: nowIso(),
        },
      });
      return id;
    },
    [me, employees, user, member, newKey, write],
  );

  const decideApproval = useCallback<PosContextType['decideApproval']>(
    async (id, approve) => {
      await call('posDecide', { ownerUid, approvalId: id, approve });
    },
    [ownerUid],
  );

  const reviewSession = useCallback<PosContextType['reviewSession']>(
    async (sessionId, note) => {
      await call('posReview', { ownerUid, sessionId, note: note || '' });
    },
    [ownerUid],
  );

  const returnSale = useCallback<PosContextType['returnSale']>(
    async (r) => {
      const res = await call<{ amount: number }>('posReturn', { ownerUid, ...r });
      playSound('success');
      return res;
    },
    [ownerUid],
  );

  const postSession = useCallback<PosContextType['postSession']>(
    async (sessionId) => {
      await call('posPost', { ownerUid, sessionId });
    },
    [ownerUid],
  );

  const relayScan = useCallback<PosContextType['relayScan']>(
    (registerId, code) => write({ [`scanRelay/${registerId}/${newKey(`scanRelay/${registerId}`)}`]: { code, byUid: user?.uid || '', at: Date.now() } }, { silent: true }),
    [newKey, user, write],
  );

  const value: PosContextType = {
    ready: ['branches', 'warehouses', 'products', 'cashRegisters', 'employees'].every((n) => loaded.has(n)),
    ownerUid,
    isCashier,
    me,
    branches,
    warehouses,
    products,
    registers,
    employees,
    sessions,
    links,
    productMeta,
    catalog,
    currency,
    saveBranch,
    deleteBranch,
    saveWarehouse,
    deleteWarehouse,
    setWarehouseLinks,
    saveRegister,
    deleteRegister,
    createCashier,
    updateEmployee,
    removeEmployee,
    saveProduct,
    importProducts,
    deleteProduct,
    transferStock,
    resolveBarcode,
    openSession,
    closeSession,
    checkout,
    relayScan,
    posSettings,
    savePosSettings,
    queue,
    approvals,
    requestApproval,
    decideApproval,
    reviewSession,
    returnSale,
    postSession,
    itemCosts,
  };

  return <PosContext.Provider value={value}>{children}</PosContext.Provider>;
};

export const usePos = () => {
  const ctx = useContext(PosContext);
  if (!ctx) throw new Error('usePos must be used within PosProvider');
  return ctx;
};

/** يستقبل الأكواد التي يرسلها هاتف الكاشير (وضع الماسح) ويحذفها بعد الاستلام */
export const useScanRelay = (registerId: string | null | undefined, onCode: (code: string) => void) => {
  const { ownerUid } = usePos();
  const cb = React.useRef(onCode);
  cb.current = onCode;
  useEffect(() => {
    if (!ownerUid || !registerId) return;
    const path = `sales/${ownerUid}/scanRelay/${registerId}`;
    return onChildAdded(ref(db, path), (snap) => {
      const v = snap.val();
      remove(snap.ref).catch(() => undefined);
      // تجاهل الأكواد القديمة (أُرسلت قبل فتح الشاشة بأكثر من دقيقتين)
      if (v?.code && Date.now() - (Number(v.at) || 0) < 120000) cb.current(String(v.code));
    });
  }, [ownerUid, registerId]);
};
