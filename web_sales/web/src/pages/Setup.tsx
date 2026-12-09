import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, Card, CardHeader, PageHeader, cx } from '../components/ui/primitives';
import { Field, FormError, Input, Segmented, Select } from '../components/ui/Form';
import DataTable, { Column } from '../components/ui/DataTable';
import Icon from '../components/ui/Icon';
import { useApp } from '../context/AppContext';
import { useLedger } from '../context/LedgerContext';
import { useTaxSettings } from '../hooks/useTaxSettings';
import { CATEGORY_LABELS } from '../lib/ledger';
import { formatPercent } from '../lib/format';
import { buildChartTemplate, CHAPTER_LABELS, ChartPlanRow, nextCustomCode, planChart, SettingKey } from '../lib/coaTemplates';
import {
  ACTIVITY_CATEGORIES,
  findActivityCategory,
  findActivityTemplate,
  MODULE_KEYS,
  MODULES,
  ModuleKey,
} from '../lib/activities';
import {
  Activity,
  ACTIVITY_LABELS,
  amountInWords,
  BusinessProfile,
  CalendarMode,
  CustomTemplateAccount,
  COUNTRY_PROFILES,
  findCountryProfile,
  fiscalYearOf,
  formatOfficialDate,
  MONTHS_AR,
  Sector,
  SECTOR_LABELS,
  suggestedProfile,
} from '../lib/localization';
import { findTaxCountry } from '../tax/countries';
import { accountLimitError } from '../lib/subscription';

const SETTING_LABELS: Record<SettingKey, string> = {
  salesAccountId: 'حساب المبيعات في الفواتير',
  purchasesAccountId: 'حساب المشتريات في الفواتير',
  cogsAccountId: 'حساب تكلفة البضاعة المباعة',
  vatAccountId: 'حساب الضريبة في الفواتير',
  salariesAccountId: 'حساب الرواتب في المسيرات',
  payrollDeductionsAccountId: 'حساب استقطاعات الرواتب',
  retainedEarningsAccountId: 'حساب قيد الإقفال السنوي',
  chequesInAccountId: 'حساب الشيكات الواردة',
  chequesOutAccountId: 'حساب الشيكات الصادرة',
};

// معالج إعداد المنشأة: الدولة والقطاع والنشاط ← السنة المالية والتقويم والضريبة ودليل الحسابات
const Setup: React.FC = () => {
  const { ownerUid, webAccess } = useApp();
  const { accounts, operations, profile, applySetup, mainCurrency, settings, ready } = useLedger();
  const tax = useTaxSettings(ownerUid);
  const [draft, setDraft] = useState<BusinessProfile>(() => profile || suggestedProfile('SA', 'private'));
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [applyTax, setApplyTax] = useState(true);
  const [applyCurrency, setApplyCurrency] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [catId, setCatId] = useState<string>(() => findActivityCategory(profile?.activityTemplateId)?.id || '');
  const [newAcc, setNewAcc] = useState<{ name: string; category: CustomTemplateAccount['category'] }>({ name: '', category: 'expense' });

  // أول تحميل للإعداد المحفوظ
  const savedAt = profile?.setupAt;
  useEffect(() => {
    if (profile) {
      setDraft(profile);
      setCatId(findActivityCategory(profile.activityTemplateId)?.id || '');
    }
  }, [savedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const country = findCountryProfile(draft.country);
  const taxCountry = findTaxCountry(draft.country);
  const fy = fiscalYearOf(new Date(), draft.fiscalYearStartMonth);
  const template = useMemo(() => buildChartTemplate(draft), [draft]);
  const plan = useMemo(() => planChart(template, accounts), [template, accounts]);
  const chosen = plan.filter((r) => r.existing || !unchecked.has(r.tpl.code));
  const toCreate = chosen.filter((r) => !r.existing).length;
  const limitMsg = accountLimitError(webAccess, accounts.length, toCreate);
  const taxDiffers = tax.settings?.countryCode !== draft.country;
  const canChangeCurrency = !operations.length && !!country && country.currency !== mainCurrency;

  const pick = (country: string, sector: Sector, activity: Activity = draft.activity) => {
    const s = suggestedProfile(country, sector, activity);
    setDraft((d) => ({
      ...s,
      crNumber: d.crNumber,
      activityTemplateId: d.activityTemplateId,
      customAccounts: d.customAccounts,
      // القطاع الحكومي يرى كل القوائم كما كان
      modules: sector === 'government' ? undefined : d.modules,
    }));
    setUnchecked(new Set());
    setDone(null);
  };

  const activityTpl = findActivityTemplate(draft.activityTemplateId);
  const category = ACTIVITY_CATEGORIES.find((c) => c.id === catId);

  const chooseActivity = (id: string) => {
    const t = findActivityTemplate(id);
    if (!t) return;
    setDraft((d) => ({ ...d, activityTemplateId: t.id, activity: t.kind, modules: [...t.modules] }));
    setUnchecked(new Set());
    setDone(null);
  };

  const chooseCategory = (id: string) => {
    setCatId(id);
    const first = ACTIVITY_CATEGORIES.find((c) => c.id === id)?.activities[0];
    if (first) chooseActivity(first.id);
  };

  const toggleModule = (m: ModuleKey, on: boolean) =>
    setDraft((d) => {
      const cur = d.modules ?? [...MODULE_KEYS];
      return { ...d, modules: on ? Array.from(new Set([...cur, m])) : cur.filter((x) => x !== m) };
    });

  const addCustom = () => {
    const name = newAcc.name.trim();
    if (!name) return;
    const code = nextCustomCode(newAcc.category, [...template.map((t) => t.code), ...accounts.map((x) => x.code)]);
    setDraft((d) => ({ ...d, customAccounts: [...(d.customAccounts || []), { code, name, category: newAcc.category }] }));
    setNewAcc((x) => ({ ...x, name: '' }));
    setDone(null);
  };

  const removeCustom = (code: string) =>
    setDraft((d) => ({ ...d, customAccounts: (d.customAccounts || []).filter((x) => x.code !== code) }));

  const run = async () => {
    setBusy(true);
    setErr(null);
    setDone(null);
    try {
      const res = await applySetup({
        profile: { ...draft, modulesVersion: 2 },
        rows: chosen,
        mainCurrency: canChangeCurrency && applyCurrency ? country!.currency : undefined,
      });
      if (applyTax && taxDiffers && taxCountry) {
        await tax.save({
          countryCode: taxCountry.code,
          trn: tax.settings?.trn || '',
          standardRate: taxCountry.standardRate,
          reducedRates: taxCountry.reducedRates,
          hasVat: taxCountry.hasVat,
          taxName: taxCountry.taxName,
          filing: taxCountry.filing,
        });
      }
      setDone(
        `حُفظ إعداد المنشأة. أُنشئ ${res.created} حساباً${res.linked ? `، ورُبط ${res.linked} من حسابات الإعدادات` : ''}${applyTax && taxDiffers ? '، وضُبطت الضريبة' : ''}.`,
      );
    } catch (e: any) {
      setErr(e?.message || 'تعذّر تطبيق الإعداد');
    } finally {
      setBusy(false);
    }
  };

  const columns: Column<ChartPlanRow>[] = [
    {
      key: 'c',
      header: '',
      render: (r) =>
        r.existing ? (
          <Icon name="check" size={16} className="text-success-600" />
        ) : (
          <input
            type="checkbox"
            aria-label={`إنشاء ${r.tpl.name}`}
            className="h-4 w-4 accent-brand-600"
            checked={!unchecked.has(r.tpl.code)}
            onChange={(e) =>
              setUnchecked((s) => {
                const n = new Set(s);
                if (e.target.checked) n.delete(r.tpl.code);
                else n.add(r.tpl.code);
                return n;
              })
            }
          />
        ),
    },
    {
      key: 'k',
      header: 'الكود',
      render: (r) => <span className="num text-xs text-ink-subtle">{r.codeTaken ? '—' : r.tpl.code}</span>,
    },
    {
      key: 'n',
      header: 'الحساب',
      className: 'min-w-[12rem]',
      render: (r) => (
        <div>
          <p className="text-sm text-ink">{r.tpl.name}</p>
          {r.tpl.chapter && <p className="text-xs text-ink-subtle">{CHAPTER_LABELS[r.tpl.chapter]}</p>}
        </div>
      ),
    },
    {
      key: 't',
      header: 'التصنيف',
      render: (r) => <Badge>{CATEGORY_LABELS[r.tpl.category]}</Badge>,
    },
    {
      key: 's',
      header: 'الحالة',
      className: 'min-w-[11rem]',
      render: (r) => {
        const linkable = r.tpl.setting && (!settings[r.tpl.setting] || settings[r.tpl.setting] === r.existing?.id);
        return (
          <div className="space-y-0.5 text-xs">
            {r.existing ? (
              <p className="text-success-700">موجود: {r.existing.name}</p>
            ) : (
              <p className="text-ink-subtle">
                {unchecked.has(r.tpl.code) ? 'لن يُنشأ' : 'سيُنشأ'}
                {r.codeTaken ? ' بلا كود (الكود مستخدم)' : ''}
              </p>
            )}
            {linkable && (
              <p className="text-brand-700">
                {r.existing && settings[r.tpl.setting!] === r.existing.id ? 'مربوط بـ' : 'يُربط بـ'}
                {SETTING_LABELS[r.tpl.setting!]}
              </p>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <>
      <PageHeader
        title="إعداد المنشأة"
        description="اختر الدولة والقطاع ومجال نشاطك، فنضبط السنة المالية والتقويم والضريبة ودليل الحسابات المناسب. الإعداد يضيف ولا يعدّل أي حساب أو قيد موجود."
      />

      {profile && (
        <Card className="mb-6 flex flex-wrap items-center gap-x-6 gap-y-1 p-4 text-sm">
          <span className="font-medium text-ink">الإعداد الحالي:</span>
          <span>{findCountryProfile(profile.country)?.name || profile.country}</span>
          <span>{SECTOR_LABELS[profile.sector]}</span>
          {profile.sector === 'private' && (
            <span>{findActivityTemplate(profile.activityTemplateId)?.label || ACTIVITY_LABELS[profile.activity]}</span>
          )}
          <span className="text-ink-subtle">السنة المالية تبدأ في {MONTHS_AR[profile.fiscalYearStartMonth - 1]}</span>
        </Card>
      )}

      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader title="1. الدولة والقطاع" subtitle="تحدد الضريبة والفوترة الإلكترونية والسنة المالية الحكومية ونظام التأمينات" />
          <div className="space-y-5 p-5">
            <div className="grid grid-cols-3 gap-2">
              {COUNTRY_PROFILES.map((c) => (
                <button
                  key={c.code}
                  type="button"
                  onClick={() => pick(c.code, draft.sector)}
                  className={cx(
                    'rounded-lg border px-3 py-2.5 text-sm transition',
                    c.code === draft.country
                      ? 'border-brand-500 bg-brand-50 font-semibold text-brand-700 ring-1 ring-brand-500'
                      : 'border-line hover:bg-slate-50',
                  )}
                >
                  {c.name}
                </button>
              ))}
            </div>
            <Field label="القطاع">
              <Segmented
                value={draft.sector}
                onChange={(s) => pick(draft.country, s)}
                options={[
                  { value: 'private', label: SECTOR_LABELS.private },
                  { value: 'government', label: SECTOR_LABELS.government },
                ]}
              />
            </Field>
            {draft.sector === 'private' ? (
              <div className="space-y-4">
                <p className="text-sm text-ink-muted">اختر مجال نشاط منشأتك لنجهز لك النظام المحاسبي المناسب.</p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="التصنيف الرئيسي">
                    <Select value={catId} onChange={(e) => chooseCategory(e.target.value)}>
                      <option value="" disabled>
                        اختر التصنيف
                      </option>
                      {ACTIVITY_CATEGORIES.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="النشاط الفرعي">
                    <Select
                      value={category?.activities.some((x) => x.id === draft.activityTemplateId) ? draft.activityTemplateId : ''}
                      onChange={(e) => chooseActivity(e.target.value)}
                      disabled={!category}
                    >
                      <option value="" disabled>
                        {category ? 'اختر النشاط' : 'اختر التصنيف أولاً'}
                      </option>
                      {category?.activities.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
                {category && <p className="-mt-2 text-xs text-ink-subtle">{category.hint}</p>}
                {activityTpl ? (
                  <div className="rounded-lg border border-brand-200 bg-brand-50 px-4 py-3">
                    <p className="text-xs text-ink-subtle">النشاط المختار</p>
                    <p className="font-semibold text-brand-700">{activityTpl.label}</p>
                    <p className="mt-1 text-xs text-ink-muted">سيتم تخصيص دليل الحسابات والإعدادات وفق النشاط المختار.</p>
                  </div>
                ) : (
                  <p className="rounded-lg bg-warning-50 px-3 py-2 text-xs text-warning-700">
                    {profile
                      ? `نشاطك الحالي: ${ACTIVITY_LABELS[draft.activity]}. اختر نشاطك الفرعي لتحصل على قالب أدق.`
                      : 'اختر التصنيف ثم النشاط الفرعي.'}
                  </p>
                )}
              </div>
            ) : (
              <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-ink-subtle">
                دليل الحسابات الحكومي مقسّم على أبواب الموازنة الأربعة. وحدة الموازنة والارتباط والمشتريات الحكومية تُبنى على هذه الأبواب.
              </p>
            )}
          </div>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader title="2. السنة المالية والتقويم والمستندات" subtitle="تُطبَّق على فترات التقارير والإقفال السنوي وترويسة المطبوعات" />
            <div className="grid gap-4 p-5 sm:grid-cols-2">
              <Field
                label="بداية السنة المالية"
                hint={
                  <>
                    الحالية {fy.label}: من{' '}
                    <span className="num whitespace-nowrap" dir="ltr">
                      {fy.from}
                    </span>{' '}
                    إلى{' '}
                    <span className="num whitespace-nowrap" dir="ltr">
                      {fy.to}
                    </span>
                  </>
                }
              >
                <Select
                  value={draft.fiscalYearStartMonth}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      fiscalYearStartMonth: Number(e.target.value),
                    })
                  }
                >
                  {MONTHS_AR.map((m, i) => (
                    <option key={m} value={i + 1}>
                      {m}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="التقويم في المستندات">
                <Select
                  value={draft.calendar}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      calendar: e.target.value as CalendarMode,
                    })
                  }
                >
                  <option value="gregorian">ميلادي</option>
                  <option value="both">ميلادي وهجري (أم القرى)</option>
                </Select>
              </Field>
              <Field
                label={draft.sector === 'government' ? 'رمز الجهة' : 'رقم السجل التجاري'}
                className="sm:col-span-2"
                hint="يظهر في ترويسة الفواتير والسندات والتقارير المطبوعة"
              >
                <Input value={draft.crNumber || ''} onChange={(e) => setDraft({ ...draft, crNumber: e.target.value })} className="num" />
              </Field>
              <div className="space-y-1 rounded-lg border border-line bg-slate-50 px-4 py-3 text-xs sm:col-span-2">
                <p className="text-ink-subtle">معاينة الترويسة والمبلغ كتابةً:</p>
                <p className="text-ink">التاريخ: {formatOfficialDate(new Date(), draft.calendar)}</p>
                <p className="text-ink">{amountInWords(1250.5, country?.currency || mainCurrency)}</p>
              </div>
            </div>
          </Card>

          <Card>
            <CardHeader title="3. الضريبة والعملة والفوترة الإلكترونية" />
            <div className="space-y-3 p-5 text-sm">
              {taxCountry && (
                <div className="grid grid-cols-2 gap-3">
                  <Info
                    label="الضريبة"
                    value={taxCountry.hasVat ? `${taxCountry.taxName} ${formatPercent(taxCountry.standardRate, 0)}` : 'لا توجد ضريبة قيمة مضافة'}
                  />
                  <Info label="الإقرار" value={taxCountry.filing === 'monthly' ? 'شهري' : taxCountry.filing === 'quarterly' ? 'ربع سنوي' : '—'} />
                  <Info label="الفوترة الإلكترونية" value={country?.eInvoicing || '—'} />
                  <Info label="التأمينات" value={country?.socialInsurance || '—'} />
                </div>
              )}
              {taxDiffers ? (
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 accent-brand-600"
                    checked={applyTax}
                    onChange={(e) => setApplyTax(e.target.checked)}
                  />
                  <span>اضبط صفحة الضرائب على {country?.name} (يُحتفظ بالرقم الضريبي إن وُجد)</span>
                </label>
              ) : (
                <p className="text-xs text-success-700">صفحة الضرائب مضبوطة على هذه الدولة.</p>
              )}
              {canChangeCurrency ? (
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 accent-brand-600"
                    checked={applyCurrency}
                    onChange={(e) => setApplyCurrency(e.target.checked)}
                  />
                  <span>
                    اجعل العملة الرئيسية <span className="num">{country!.currency}</span> بدل <span className="num">{mainCurrency}</span> (تتزامن مع
                    الهاتف)
                  </span>
                </label>
              ) : (
                country &&
                country.currency !== mainCurrency && (
                  <p className="text-xs text-ink-subtle">
                    العملة الرئيسية <span className="num">{mainCurrency}</span> لا تتغير هنا لأن لديك قيوداً مسجلة. يمكنك تغييرها من{' '}
                    <Link to="/settings" className="text-brand-700 underline">
                      الإعدادات
                    </Link>
                    .
                  </p>
                )
              )}
              {(draft.country === 'SA' || draft.country === 'EG') && (
                <Link to="/einvoice" className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline">
                  <Icon name="shield" size={14} /> إعداد الفوترة الإلكترونية
                </Link>
              )}
            </div>
          </Card>
        </div>

        {draft.sector === 'private' && (
          <Card className="xl:col-span-2">
            <CardHeader
              title="4. وحدات نشاطك"
              subtitle="فعّل ما يحتاجه نشاطك فقط، فتظهر صفحاته في القائمة الجانبية. يمكنك تغييرها في أي وقت من هذه الصفحة."
            />
            <div className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-3">
              {MODULE_KEYS.map((m) => {
                const on = draft.modules ? draft.modules.includes(m) : true;
                return (
                  <label
                    key={m}
                    className={cx('flex items-start gap-2 rounded-lg border px-3 py-2.5', on ? 'border-brand-300 bg-brand-50' : 'border-line')}
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5 h-4 w-4 accent-brand-600"
                      checked={on}
                      onChange={(e) => toggleModule(m, e.target.checked)}
                    />
                    <span>
                      <span className="block text-sm font-medium text-ink">
                        {MODULES[m].label}
                        {activityTpl?.modules.includes(m) && <span className="ms-2 text-xs font-normal text-brand-700">مقترح لنشاطك</span>}
                      </span>
                      <span className="block text-xs text-ink-subtle">{MODULES[m].description}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </Card>
        )}

        <Card className="xl:col-span-2">
          <CardHeader
            title={draft.sector === 'private' ? '5. دليل الحسابات (قالب نشاطك)' : '4. دليل الحسابات'}
            subtitle={`${template.length} حساباً في القالب: ${plan.filter((r) => r.existing).length} موجود، و${toCreate} سيُنشأ. ألغِ تحديد ما لا تحتاجه.`}
            actions={
              <Button onClick={run} disabled={busy || !ready}>
                {busy ? 'جارٍ التطبيق...' : profile ? 'حفظ وتطبيق الإعداد' : 'تطبيق الإعداد'}
              </Button>
            }
          />
          {limitMsg && !err && (
            <p className="mx-5 mt-4 rounded-lg bg-warning-50 px-4 py-3 text-sm text-warning-700">
              {limitMsg}. ألغِ تحديد بعض الحسابات حتى يتسع لها حدّ الخطة، أو{' '}
              <Link to="/subscription" className="font-medium underline">
                اشترك
              </Link>
              .
            </p>
          )}
          {draft.sector === 'private' && (
            <div className="space-y-3 border-b border-line px-5 py-4">
              <p className="text-sm font-medium text-ink">أضف حسابات خاصة بك إلى القالب</p>
              <div className="flex flex-wrap items-end gap-2">
                <Field label="اسم الحساب" className="min-w-[12rem] flex-1">
                  <Input
                    value={newAcc.name}
                    onChange={(e) => setNewAcc({ ...newAcc, name: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addCustom();
                      }
                    }}
                    placeholder="مثال: مصروف صيانة المولد"
                  />
                </Field>
                <Field label="التصنيف">
                  <Select
                    value={newAcc.category}
                    onChange={(e) => setNewAcc({ ...newAcc, category: e.target.value as CustomTemplateAccount['category'] })}
                  >
                    {(['asset', 'liability', 'equity', 'revenue', 'expense'] as const).map((c) => (
                      <option key={c} value={c}>
                        {CATEGORY_LABELS[c]}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Button variant="secondary" onClick={addCustom} disabled={!newAcc.name.trim()}>
                  <Icon name="plus" size={16} /> إضافة للقالب
                </Button>
              </div>
              {!!draft.customAccounts?.length && (
                <div className="flex flex-wrap gap-2">
                  {draft.customAccounts.map((x) => (
                    <span key={x.code} className="inline-flex items-center gap-1 rounded-full border border-line bg-slate-50 px-3 py-1 text-xs">
                      <span className="num text-ink-subtle">{x.code}</span> {x.name}
                      <button type="button" aria-label={`حذف ${x.name} من القالب`} onClick={() => removeCustom(x.code)} className="text-ink-subtle hover:text-danger-600">
                        <Icon name="close" size={12} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <p className="text-xs text-ink-subtle">تُحفظ في قالبك وتُنشأ عند الضغط على «حفظ وتطبيق الإعداد». حذفها من هنا لا يحذف حساباً أُنشئ من قبل.</p>
            </div>
          )}
          {(err || done) && (
            <div className="px-5 pt-4">
              <FormError message={err} />
              {done && <p className="rounded-lg bg-success-50 px-4 py-3 text-sm text-success-700">{done}</p>}
            </div>
          )}
          <DataTable
            columns={columns}
            rows={plan}
            rowKey={(r) => r.tpl.code}
            maxHeight="34rem"
            mobileCard={(r) => (
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-sm text-ink">{r.tpl.name}</p>
                  <p className="num text-xs text-ink-subtle">
                    {r.tpl.code} · {CATEGORY_LABELS[r.tpl.category]}
                  </p>
                </div>
                {r.existing ? <Badge tone="success">موجود</Badge> : <Badge tone="info">جديد</Badge>}
              </div>
            )}
          />
        </Card>
      </div>
    </>
  );
};

const Info: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="rounded-lg border border-line px-3 py-2">
    <p className="text-xs text-ink-subtle">{label}</p>
    <p className="text-sm text-ink">{value}</p>
  </div>
);

export default Setup;
