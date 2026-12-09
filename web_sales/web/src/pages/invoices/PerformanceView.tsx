import React, { useEffect, useMemo, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { usePos } from '../../context/PosContext';
import { Card, CardHeader, StatCard, cx } from '../../components/ui/primitives';
import DataTable, { Column } from '../../components/ui/DataTable';
import { watchValue } from '../../lib/offlineStore';
import { formatNumber } from '../../lib/format';
import { PosSession } from '../../lib/pos';

// أداء الفروع والكاشيرات من جلسات الصندوق (مجاميعها يكتبها الخادم): المبيعات والخصومات والمرتجعات
// والعجز والزيادة، والربح الإجمالي للمالك وحده (التكلفة لا يقرؤها غيره).

type Period = 'today' | '7d' | 'month' | 'all';
const PERIODS: Array<{ value: Period; label: string }> = [
  { value: 'today', label: 'اليوم' },
  { value: '7d', label: 'آخر 7 أيام' },
  { value: 'month', label: 'هذا الشهر' },
  { value: 'all', label: 'الكل' },
];
const startOf = (p: Period) => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  if (p === 'today') return d.getTime();
  if (p === '7d') return d.getTime() - 6 * 86400000;
  if (p === 'month') return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  return 0;
};

export interface PerfRow {
  key: string;
  name: string;
  sessions: number;
  invoices: number;
  sales: number;
  discount: number;
  refunds: number;
  net: number;
  overShort: number;
  shortSessions: number;
  /** null = التكلفة غير متاحة لهذا المستخدم */
  profit: number | null;
}

const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** يجمع الجلسات حسب مفتاح (الفرع أو الكاشير). costs: تكلفة كل جلسة من posSessionCosts إن كانت مقروءة */
export const aggregate = (
  sessions: PosSession[],
  keyOf: (s: PosSession) => string,
  nameOf: (key: string, s: PosSession) => string,
  costs: Record<string, { cost?: number; refundCost?: number }> | null,
): PerfRow[] => {
  const m = new Map<string, PerfRow>();
  for (const s of sessions) {
    const r = ((s as any).running || {}) as Record<string, number>;
    const t = ((s as any).totals || {}) as Record<string, number>;
    const k = keyOf(s);
    const row = m.get(k) || { key: k, name: nameOf(k, s), sessions: 0, invoices: 0, sales: 0, discount: 0, refunds: 0, net: 0, overShort: 0, shortSessions: 0, profit: costs ? 0 : null };
    const refunds = n(r.refundCash) + n(r.refundNonCash);
    row.sessions++;
    row.invoices += n(r.count);
    row.sales += n(r.total);
    row.discount += n(r.discount);
    row.refunds += refunds;
    row.net += n(r.total) - refunds;
    if (s.closedAt && typeof t.overShort === 'number') {
      row.overShort += t.overShort;
      if (t.overShort < -0.005) row.shortSessions++;
    }
    if (costs && row.profit !== null) {
      const c = costs[s.id] || {};
      // المبيعات بلا ضريبة − المرتجعات بلا ضريبة − صافي التكلفة
      row.profit += n(r.total) - n(r.vat) - (refunds - n(r.refundVat)) - (n(c.cost) - n(c.refundCost));
    }
    m.set(k, row);
  }
  return Array.from(m.values()).sort((a, b) => b.net - a.net);
};

const PerformanceView: React.FC = () => {
  const { ownerUid, currency, member } = useApp();
  const { sessions, branches, registers } = usePos();
  const [period, setPeriod] = useState<Period>('month');
  const [costs, setCosts] = useState<Record<string, any> | null>(null);

  // تكلفة الجلسات لا يقرؤها إلا المالك (القواعد ترفض غيره فتبقى null ويختفي عمود الربح)
  useEffect(() => {
    if (!ownerUid) return;
    return watchValue(`sales/${ownerUid}/posSessionCosts`, (v) => setCosts(v || {}), () => setCosts(null));
  }, [ownerUid]);

  const shown = useMemo(() => {
    const from = startOf(period);
    return sessions.filter((s) => !from || new Date(s.openedAt).getTime() >= from);
  }, [sessions, period]);

  const branchName = (id: string) => branches.find((b) => b.id === id)?.name || 'بلا فرع';
  const byBranch = useMemo(
    () => aggregate(shown, (s) => s.branchId || registers.find((r) => r.id === s.registerId)?.branchId || '', (k) => branchName(k), costs),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shown, costs, branches, registers],
  );
  const byCashier = useMemo(() => aggregate(shown, (s) => s.cashierUid, (_k, s) => s.cashierName || 'كاشير', costs), [shown, costs]);
  const total = useMemo(() => aggregate(shown, () => 'all', () => 'الكل', costs)[0], [shown, costs]);

  const money = (v: number) => formatNumber(v);
  const cols = (label: string): Array<Column<PerfRow>> => [
    { key: 'n', header: label, render: (r) => <span className="font-medium">{r.name}</span> },
    { key: 's', header: 'الجلسات', numeric: true, render: (r) => formatNumber(r.sessions, 0) },
    { key: 'i', header: 'الفواتير', numeric: true, render: (r) => formatNumber(r.invoices, 0) },
    { key: 'sa', header: 'المبيعات', numeric: true, render: (r) => money(r.sales) },
    { key: 'd', header: 'الخصومات', numeric: true, render: (r) => money(r.discount) },
    { key: 'rf', header: 'المرتجعات', numeric: true, render: (r) => money(r.refunds) },
    { key: 'ne', header: 'الصافي', numeric: true, render: (r) => <span className="font-semibold">{money(r.net)}</span> },
    {
      key: 'os',
      header: 'عجز / زيادة',
      numeric: true,
      render: (r) => (
        <span className={cx(Math.abs(r.overShort) < 0.005 ? 'text-ink-muted' : r.overShort < 0 ? 'text-danger-700' : 'text-info-700')}>
          {money(r.overShort)}
          {r.shortSessions > 0 && <span className="ms-1 text-xs">({formatNumber(r.shortSessions, 0)} جلسة بعجز)</span>}
        </span>
      ),
    },
    ...(costs ? [{ key: 'p', header: 'الربح الإجمالي', numeric: true, render: (r: PerfRow) => (r.profit === null ? '—' : money(r.profit)) }] : []),
  ];

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex rounded-lg border border-line-strong bg-surface p-0.5" role="group" aria-label="الفترة">
          {PERIODS.map((p) => (
            <button
              key={p.value}
              onClick={() => setPeriod(p.value)}
              className={cx('h-8 rounded-md px-3 text-xs font-medium', period === p.value ? 'bg-brand-600 text-white' : 'text-ink-muted hover:bg-slate-100')}
            >
              {p.label}
            </button>
          ))}
        </div>
        {member?.branchId && <p className="text-xs text-ink-subtle">فرعك فقط</p>}
      </div>
      <div className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <StatCard label="صافي المبيعات" value={money(total?.net || 0)} unit={currency} icon="wallet" tone="brand" />
        <StatCard label="الخصومات" value={money(total?.discount || 0)} unit={currency} icon="percent" tone="warning" />
        <StatCard label="المرتجعات" value={money(total?.refunds || 0)} unit={currency} icon="receipt" tone="info" />
        <StatCard
          label={costs ? 'الربح الإجمالي' : 'عجز وزيادة الصناديق'}
          value={money(costs ? total?.profit || 0 : total?.overShort || 0)}
          unit={currency}
          icon="trendUp"
          tone={costs ? 'success' : (total?.overShort || 0) < 0 ? 'danger' : 'info'}
        />
      </div>
      <Card className="mb-6">
        <CardHeader title="حسب الفرع" />
        <DataTable columns={cols('الفرع')} rows={byBranch} rowKey={(r) => r.key || 'none'} empty={{ title: 'لا جلسات في هذه الفترة', icon: 'calendar' }} />
      </Card>
      <Card>
        <CardHeader title="حسب الكاشير" subtitle="العجز والزيادة من جرد الإغلاق الذي يحسبه الخادم" />
        <DataTable columns={cols('الكاشير')} rows={byCashier} rowKey={(r) => r.key} empty={{ title: 'لا جلسات في هذه الفترة', icon: 'users' }} />
      </Card>
    </>
  );
};

export default PerformanceView;
