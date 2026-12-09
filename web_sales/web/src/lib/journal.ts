// القيد اليومي المزدوج: أسطر مدين/دائن يجب أن يتساوى مجموعها قبل الحفظ.
// كل سطر يُحفظ كقيد (Operation) منفصل بنفس شكل الهاتف: المدين = لنا (+) والدائن = لهم (−)،
// فيبقى ميزان المراجعة متوازناً والهاتف يقرأ القيود كما هي.

export interface JournalLine {
  accountId: string;
  debit: string | number;
  credit: string | number;
  note?: string;
}

export interface JournalCheck {
  error: string | null;
  debit: number;
  credit: number;
  diff: number;
  /** الأسطر الصالحة كمبالغ موقّعة (موجب = مدين) */
  signed: Array<{ accountId: string; amount: number; note?: string }>;
}

const n = (v: string | number) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};
const r2 = (v: number) => Math.round(v * 100) / 100;

export const checkJournal = (lines: JournalLine[]): JournalCheck => {
  const used = lines.filter((l) => l.accountId || n(l.debit) || n(l.credit));
  let debit = 0;
  let credit = 0;
  const signed: JournalCheck['signed'] = [];
  let error: string | null = null;
  used.forEach((l, i) => {
    const d = n(l.debit);
    const c = n(l.credit);
    if (d < 0 || c < 0) error ??= `السطر ${i + 1}: المبلغ لا يكون سالباً`;
    if (d > 0 && c > 0) error ??= `السطر ${i + 1}: أدخل مديناً أو دائناً، لا الاثنين`;
    if (!(d > 0) && !(c > 0)) error ??= `السطر ${i + 1}: أدخل المبلغ في المدين أو الدائن`;
    if (!l.accountId) error ??= `السطر ${i + 1}: اختر الحساب`;
    debit += d;
    credit += c;
    if (l.accountId && (d > 0) !== (c > 0)) signed.push({ accountId: l.accountId, amount: d > 0 ? d : -c, note: l.note });
  });
  debit = r2(debit);
  credit = r2(credit);
  const diff = r2(debit - credit);
  if (!error && used.length < 2) error = 'القيد يحتاج سطرين على الأقل: حساب مدين وحساب دائن';
  if (!error && !signed.some((s) => s.amount > 0)) error = 'لا يوجد طرف مدين';
  if (!error && !signed.some((s) => s.amount < 0)) error = 'لا يوجد طرف دائن';
  if (!error && Math.abs(diff) >= 0.005) error = `القيد غير متوازن: المدين ${debit} والدائن ${credit} (الفرق ${Math.abs(diff)})`;
  return { error, debit, credit, diff, signed };
};
