import { ACTIVITY_CATEGORIES, findActivityTemplate, hiddenPaths } from './activities';
import { buildChartTemplate, nextCustomCode } from './coaTemplates';
import { COUNTRY_PROFILES, parseProfile, suggestedProfile } from './localization';

test('catalog: exchange first, then the 12 categories, unique template ids', () => {
  expect(ACTIVITY_CATEGORIES[0].label).toBe('الصرافة والحوالات المالية');
  expect(ACTIVITY_CATEGORIES).toHaveLength(13);
  const ids = ACTIVITY_CATEGORIES.flatMap((c) => c.activities.map((a) => a.id));
  expect(new Set(ids).size).toBe(ids.length);
  ACTIVITY_CATEGORIES.forEach((c) => expect(c.activities.length).toBeGreaterThan(4));
});

test('every activity template builds a valid chart in every country', () => {
  for (const c of COUNTRY_PROFILES)
    for (const cat of ACTIVITY_CATEGORIES)
      for (const act of cat.activities) {
        const p = { ...suggestedProfile(c.code, 'private', act.kind), activityTemplateId: act.id };
        const t = buildChartTemplate(p);
        expect(new Set(t.map((x) => x.code)).size).toBe(t.length);
        const settings = t.filter((x) => x.setting).map((x) => x.setting);
        expect(new Set(settings).size).toBe(settings.length);
        expect(t.find((x) => x.setting === 'salesAccountId')).toBeDefined();
      }
});

test('activity specifics land in the chart', () => {
  const names = (id: string) => buildChartTemplate({ ...suggestedProfile('JO', 'private'), activityTemplateId: id }).map((x) => x.name);
  expect(names('exchange.money_exchange')).toEqual(expect.arrayContaining(['أرباح بيع وشراء العملات', 'عمولات الحوالات', 'حوالات واردة لم تُسلَّم بعد']));
  expect(names('exchange.money_exchange')).not.toContain('المخزون');
  expect(names('health.clinic')).toContain('إيرادات الكشوفات والعلاج');
  expect(names('retail.grocery')).toEqual(expect.arrayContaining(['المخزون', 'تالف وهالك البضاعة']));
  expect(names('other.charity')).toEqual(expect.arrayContaining(['التبرعات النقدية', 'صافي الأصول غير المقيدة']));
  expect(names('other.charity')).not.toContain('رأس المال');
  expect(findActivityTemplate('hospitality.hotel')?.kind).toBe('services');
});

test('user can extend the template with own accounts', () => {
  const base = { ...suggestedProfile('SA', 'private'), activityTemplateId: 'personal_services.barber' };
  const code = nextCustomCode('expense', buildChartTemplate(base).map((x) => x.code));
  expect(code).toBe('5801');
  const t = buildChartTemplate({ ...base, customAccounts: [{ code, name: 'صيانة الكراسي', category: 'expense' }] });
  expect(t.find((x) => x.code === '5801')?.name).toBe('صيانة الكراسي');
});

test('modules: saved profile hides pages of switched-off modules', () => {
  const p = parseProfile({ country: 'SA', sector: 'private', activity: 'trading', activityTemplateId: 'retail.grocery', modules: ['pos'] })!;
  const h = hiddenPaths(p.modules!);
  expect(h.has('/pos')).toBe(false);
  expect(h.has('/payroll')).toBe(true);
  // مصفوفة فارغة لا تُحفظ في قاعدة البيانات: نشاط بلا وحدات = كلها مطفأة
  expect(parseProfile({ country: 'SA', activityTemplateId: 'retail.grocery' })!.modules).toEqual([]);
  // الإعداد القديم والقطاع الحكومي: كل شيء ظاهر
  expect(parseProfile({ country: 'SA' })!.modules).toBeUndefined();
  expect(parseProfile({ country: 'SA', sector: 'government', activityTemplateId: 'retail.grocery' })!.modules).toBeUndefined();
});
