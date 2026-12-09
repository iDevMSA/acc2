// كتالوج أنشطة منصتي: تصنيف رئيسي ← نشاط فرعي، ولكل نشاط فرعي activity_template_id خاص به.
// لا يوجد نظام محاسبي منفصل لكل نشاط: المحرك واحد، والذي يختلف هو
//   1) نوع المحرك (kind) الذي يحدد الهيكل الأساسي لدليل الحسابات في coaTemplates.ts
//   2) حسابات إضافية خاصة بالنشاط (extras) واسم حساب الإيراد الرئيسي
//   3) الوحدات الاختيارية المقترحة (modules) التي تُظهرها القائمة الجانبية
// المستخدم يعدّل قالبه بعد الإنشاء: يلغي حسابات، ويضيف حسابات خاصة به، ويشغّل أو يطفئ الوحدات.

import type { AccountCategory } from './ledger';
import type { Activity } from './localization';
import { findTaxCountry } from '../tax/countries';

/** الوحدات الاختيارية: كل وحدة تُظهر صفحات معينة في القائمة */
export type ModuleKey =
  | 'sales'
  | 'pos'
  | 'inventory'
  | 'payroll'
  | 'cheques'
  | 'currencies'
  | 'einvoice'
  | 'budget'
  | 'team'
  | 'analytics';

export const MODULES: Record<ModuleKey, { label: string; description: string; paths: string[] }> = {
  sales: { label: 'فواتير البيع والشراء', description: 'فواتير البيع والشراء والمرتجعات والعروض والإشعارات', paths: ['/trade', '/notes'] },
  pos: { label: 'نقطة البيع (الكاشير)', description: 'شاشة الكاشير وفواتير نقاط البيع والفروع', paths: ['/pos', '/pos-admin', '/invoices'] },
  inventory: { label: 'المخازن والأصناف', description: 'الأصناف والكميات وحركات المخزون', paths: ['/warehouses'] },
  payroll: { label: 'الموظفون والرواتب', description: 'بيانات الموظفين وكشوف الرواتب والعمولات', paths: ['/payroll'] },
  cheques: { label: 'الشيكات', description: 'الشيكات الواردة والصادرة ومواعيد استحقاقها', paths: ['/cheques'] },
  currencies: { label: 'العملات وأسعار الصرف', description: 'أسعار الصرف اليومية والتعامل بعدة عملات', paths: ['/rates'] },
  einvoice: { label: 'الفوترة الإلكترونية', description: 'ZATCA في السعودية وETA في مصر (تظهر فقط لهاتين الدولتين)', paths: ['/einvoice'] },
  budget: { label: 'الموازنة والارتباطات', description: 'الاعتمادات وطلبات الشراء والارتباطات', paths: ['/budget', '/commitments'] },
  team: { label: 'الفريق وسجل التعديلات', description: 'حسابات الموظفين على المنصة وصلاحياتهم ومن عدّل ماذا', paths: ['/team', '/audit'] },
  analytics: { label: 'التحليلات والمساعد الذكي', description: 'الرسوم البيانية والأداء والمخاطر والمدقق الذكي', paths: ['/charts', '/insights', '/assistant'] },
};

/** دول الفوترة الإلكترونية المتاحة في المنصة */
export const EINVOICE_COUNTRIES = ['SA', 'EG'];

// وحدات تُضاف لكل نشاط تلقائياً: التحليلات والفوترة الإلكترونية (تختفي الأخيرة خارج السعودية ومصر)،
// وفواتير البيع والشراء لكل نشاط إلا الصرافة والجمعيات (عملهما بالسندات)
const withCommon = (kind: Activity, modules: ModuleKey[]): ModuleKey[] =>
  Array.from(new Set<ModuleKey>([...(kind === 'exchange' || kind === 'nonprofit' ? [] : (['sales'] as ModuleKey[])), ...modules, 'einvoice', 'analytics']));

export const MODULE_KEYS = Object.keys(MODULES) as ModuleKey[];

/** حساب إضافي خاص بالنشاط الفرعي (يضاف فوق قالب نوع المحرك) */
export interface ExtraAccount {
  code: string;
  name: string;
  category: AccountCategory;
}

export interface ActivityTemplate {
  /** activity_template_id — ثابت لا يتغير لأنه يُحفظ في إعداد المنشأة */
  id: string;
  label: string;
  kind: Activity;
  /** اسم حساب الإيراد الرئيسي (4101) إن اختلف عن الافتراضي لنوع المحرك */
  revenueName?: string;
  extras: ExtraAccount[];
  modules: ModuleKey[];
}

export interface ActivityCategory {
  id: string;
  label: string;
  hint: string;
  activities: ActivityTemplate[];
}

// أكواد الحسابات الإضافية محجوزة لها نطاقات لا يستخدمها قالب نوع المحرك:
// أصول 1210–1299، خصوم 2610–2699، إيرادات 4110–4199، مصروفات 5610–5699.
const ast = (code: string, name: string): ExtraAccount => ({ code, name, category: 'asset' });
const lia = (code: string, name: string): ExtraAccount => ({ code, name, category: 'liability' });
const rev = (code: string, name: string): ExtraAccount => ({ code, name, category: 'revenue' });
const exp = (code: string, name: string): ExtraAccount => ({ code, name, category: 'expense' });

type Sub = [id: string, label: string, opts?: Partial<Omit<ActivityTemplate, 'id' | 'label'>>];

const category = (
  id: string,
  label: string,
  hint: string,
  defaults: { kind: Activity; modules: ModuleKey[] },
  subs: Sub[],
): ActivityCategory => ({
  id,
  label,
  hint,
  activities: subs.map(([sid, sLabel, o = {}]) => ({
    id: `${id}.${sid}`,
    label: sLabel,
    kind: o.kind ?? defaults.kind,
    revenueName: o.revenueName,
    extras: o.extras ?? [],
    // الفريق وسجل التعديلات يتبع التصنيف حتى لو حدد النشاط الفرعي وحداته
    modules: withCommon(o.kind ?? defaults.kind, [...(o.modules ?? defaults.modules), ...defaults.modules.filter((m) => m === 'team')]),
  })),
});

const damaged = exp('5610', 'تالف وهالك البضاعة');
const delivery = exp('5611', 'مصاريف التوصيل والشحن');
const returnsAllow = exp('5612', 'خصومات ومسموحات المبيعات');
const warranty = exp('5613', 'مصروفات الضمان والصيانة للعملاء');
const commissionsExp = exp('5614', 'عمولات الموظفين والمندوبين');
const supplies = exp('5615', 'مستلزمات التشغيل والمواد المستهلكة');
const fuel = exp('5616', 'الوقود والزيوت');
const vehicleMaint = exp('5617', 'صيانة المركبات');
const insurance = exp('5618', 'التأمين');
const subcontract = exp('5619', 'أتعاب ومستشارون خارجيون');
const software = exp('5620', 'اشتراكات البرامج والاستضافة');
const customerDeposits = lia('2610', 'دفعات مقدمة من العملاء');
const unearned = lia('2611', 'إيرادات مقبوضة مقدماً');
const securityDeposits = lia('2612', 'تأمينات مستردة للمستأجرين');

export const ACTIVITY_CATEGORIES: ActivityCategory[] = [
  category(
    'exchange',
    'الصرافة والحوالات المالية',
    'بيع وشراء العملات، الحوالات الواردة والصادرة، الوكلاء والمراسلون',
    { kind: 'exchange', modules: ['currencies', 'cheques', 'team'] },
    [
      ['money_exchange', 'محلات الصرافة وتبديل العملات'],
      ['remittance', 'مكاتب وشركات الحوالات المالية', { extras: [lia('2613', 'حوالات صادرة قيد التنفيذ')] }],
      ['exchange_remittance', 'الصرافة والحوالات معاً', { extras: [lia('2613', 'حوالات صادرة قيد التنفيذ')] }],
      ['remittance_agent', 'وكلاء شركات الحوالات الدولية', { extras: [rev('4110', 'عمولات الوكالة من شركات الحوالات')] }],
      [
        'e_payments',
        'خدمات الدفع والمحافظ الإلكترونية',
        { extras: [ast('1211', 'أرصدة المحافظ الإلكترونية'), rev('4111', 'عمولات الدفع الإلكتروني')] },
      ],
      ['bill_payment', 'تحصيل الفواتير وشحن الرصيد', { extras: [ast('1212', 'أرصدة الشحن والبطاقات مسبقة الدفع')] }],
    ],
  ),
  category(
    'retail',
    'التجارة والبيع بالتجزئة',
    'المحلات التجارية بكل أنواعها',
    { kind: 'trading', modules: ['pos', 'inventory'] },
    [
      ['grocery', 'بقالة وسوبر ماركت', { extras: [damaged] }],
      ['clothing', 'محلات الملابس والأحذية', { extras: [returnsAllow] }],
      ['electronics', 'محلات الإلكترونيات والهواتف', { extras: [warranty, rev('4110', 'إيرادات الصيانة والإكسسوارات')] }],
      ['household', 'محلات الأدوات المنزلية'],
      ['building_materials', 'محلات مواد البناء', { extras: [delivery], modules: ['pos', 'inventory', 'cheques'] }],
      ['perfumes', 'محلات العطور ومستحضرات التجميل'],
      ['furniture', 'محلات الأثاث والمفروشات', { extras: [delivery, customerDeposits] }],
      ['stationery', 'محلات القرطاسية والمكتبات', { extras: [rev('4110', 'إيرادات الطباعة والتصوير')] }],
      ['gifts_toys', 'محلات الهدايا والألعاب'],
      ['jewelry', 'محلات المجوهرات والذهب', { extras: [rev('4110', 'إيرادات المصنعية'), exp('5621', 'فروقات أسعار الذهب')] }],
      ['auto_parts', 'محلات قطع غيار السيارات'],
      ['produce', 'محلات الخضروات والفواكه', { extras: [damaged] }],
      ['pharmacy', 'الصيدليات', { extras: [damaged, ast('1213', 'مستحقات شركات التأمين الطبي')] }],
      ['appliances', 'محلات الأجهزة الكهربائية', { extras: [warranty, delivery] }],
      ['agri_supplies', 'محلات الأدوات الزراعية'],
    ],
  ),
  category(
    'wholesale',
    'تجارة الجملة والتوزيع',
    'تجار الجملة والموزعون والمستوردون',
    { kind: 'trading', modules: ['inventory', 'cheques', 'payroll', 'team'] },
    [
      ['food', 'جملة المواد الغذائية', { extras: [damaged, delivery] }],
      ['cleaning', 'جملة مواد التنظيف', { extras: [delivery] }],
      ['clothing', 'جملة الملابس والأحذية', { extras: [returnsAllow] }],
      ['electronics', 'جملة الإلكترونيات', { extras: [warranty] }],
      ['medical', 'جملة الأدوية والمستلزمات الطبية', { extras: [damaged] }],
      ['building_materials', 'جملة مواد البناء', { extras: [delivery] }],
      ['produce', 'جملة الخضروات والفواكه', { extras: [damaged, exp('5622', 'عمولات الحسبة والدلالة')] }],
      ['beverages', 'جملة المشروبات', { extras: [delivery] }],
      ['distribution', 'شركات التوزيع والتوريد', { extras: [delivery, commissionsExp, fuel] }],
      [
        'import_export',
        'الاستيراد والتصدير',
        { extras: [ast('1214', 'بضاعة في الطريق'), exp('5623', 'الرسوم الجمركية والتخليص'), exp('5624', 'الشحن الدولي')], modules: ['inventory', 'cheques', 'currencies'] },
      ],
    ],
  ),
  category(
    'hospitality',
    'المطاعم والضيافة',
    'مطاعم ومقاهٍ ومخابز وفنادق وتموين',
    { kind: 'restaurant', modules: ['pos', 'inventory', 'payroll', 'team'] },
    [
      ['restaurant', 'المطاعم'],
      ['cafe', 'الكافيهات والمقاهي'],
      ['sweets', 'محلات الحلويات', { extras: [damaged] }],
      ['bakery', 'المخابز والأفران', { extras: [damaged, fuel] }],
      ['juice', 'محلات العصائر والمشروبات', { extras: [damaged] }],
      ['fast_food', 'مطاعم الوجبات السريعة'],
      ['catering', 'شركات التموين والضيافة', { extras: [customerDeposits], modules: ['inventory', 'payroll'] }],
      [
        'hotel',
        'الفنادق والشقق الفندقية',
        { kind: 'services', revenueName: 'إيرادات الغرف والإقامة', extras: [rev('4110', 'إيرادات الخدمات الإضافية'), customerDeposits, supplies], modules: ['pos', 'payroll'] },
      ],
      ['events_food', 'خدمات تقديم الطعام والحفلات', { extras: [customerDeposits], modules: ['inventory', 'payroll'] }],
    ],
  ),
  category(
    'personal_services',
    'الخدمات الشخصية',
    'صالونات ومغاسل ومراكز صيانة وتنظيف',
    { kind: 'services', modules: ['pos', 'payroll'] },
    [
      ['barber', 'صالونات الحلاقة الرجالية', { extras: [commissionsExp, supplies] }],
      ['ladies_salon', 'صالونات التجميل النسائية', { extras: [commissionsExp, supplies, rev('4110', 'مبيعات المنتجات')] }],
      ['skin_care', 'مراكز العناية بالبشرة', { extras: [commissionsExp, supplies, unearned] }],
      ['spa', 'مراكز السبا والمساج', { extras: [commissionsExp, supplies, unearned] }],
      ['laundry', 'المغاسل والتنظيف الجاف', { extras: [supplies] }],
      ['phone_repair', 'مراكز صيانة الهواتف', { revenueName: 'إيرادات الصيانة', extras: [rev('4110', 'مبيعات قطع الغيار والإكسسوارات'), exp('5625', 'قطع الغيار المستخدمة')], modules: ['pos', 'inventory'] }],
      ['car_repair', 'مراكز صيانة السيارات', { revenueName: 'إيرادات الصيانة', extras: [rev('4110', 'مبيعات قطع الغيار'), exp('5625', 'قطع الغيار المستخدمة')], modules: ['pos', 'inventory', 'payroll'] }],
      ['appliance_repair', 'مراكز صيانة الأجهزة الكهربائية', { revenueName: 'إيرادات الصيانة', extras: [exp('5625', 'قطع الغيار المستخدمة')], modules: ['pos', 'inventory'] }],
      ['photo_print', 'خدمات التصوير والطباعة', { extras: [supplies] }],
      ['cleaning', 'شركات التنظيف', { extras: [supplies, fuel], modules: ['payroll'] }],
    ],
  ),
  category(
    'professional',
    'المكاتب والخدمات المهنية',
    'عقارات ومحاماة ومحاسبة وهندسة واستشارات وتسويق وبرمجة',
    { kind: 'services', modules: ['payroll', 'cheques', 'team'] },
    [
      ['real_estate_office', 'مكاتب العقارات', { revenueName: 'عمولات الوساطة العقارية', extras: [securityDeposits] }],
      ['law', 'مكاتب المحاماة', { revenueName: 'أتعاب المحاماة', extras: [lia('2614', 'أمانات الموكلين'), exp('5626', 'رسوم المحاكم والقضايا')] }],
      ['accounting', 'مكاتب المحاسبة والتدقيق', { revenueName: 'أتعاب المحاسبة والتدقيق', extras: [unearned] }],
      ['engineering', 'المكاتب الهندسية', { revenueName: 'أتعاب التصميم والإشراف', extras: [unearned, subcontract] }],
      ['consulting', 'شركات الاستشارات', { revenueName: 'أتعاب الاستشارات', extras: [unearned, subcontract] }],
      ['marketing', 'شركات التسويق والإعلان', { revenueName: 'إيرادات الحملات والخدمات التسويقية', extras: [exp('5627', 'تكلفة الإعلانات المدفوعة للعملاء'), subcontract, unearned] }],
      ['software', 'شركات البرمجة وتقنية المعلومات', { revenueName: 'إيرادات المشاريع والخدمات التقنية', extras: [rev('4110', 'إيرادات الاشتراكات والدعم الفني'), software, unearned, subcontract] }],
      ['translation', 'مكاتب الترجمة', { revenueName: 'إيرادات الترجمة', extras: [subcontract] }],
      ['public_services', 'مكاتب الخدمات العامة', { revenueName: 'إيرادات الخدمات والتعقيب', extras: [exp('5628', 'رسوم حكومية مدفوعة عن العملاء')] }],
      ['travel', 'مكاتب السياحة والسفر', { revenueName: 'عمولات التذاكر والحجوزات', extras: [customerDeposits, lia('2615', 'مستحقات شركات الطيران والفنادق')] }],
      ['customs', 'مكاتب التخليص الجمركي', { revenueName: 'أتعاب التخليص', extras: [exp('5628', 'رسوم جمركية مدفوعة عن العملاء'), customerDeposits] }],
      ['recruitment', 'مكاتب التوظيف والموارد البشرية', { revenueName: 'إيرادات الاستقدام والتوظيف', extras: [customerDeposits, exp('5629', 'رسوم التأشيرات والاستقدام')] }],
    ],
  ),
  category(
    'health',
    'الصحة والطب',
    'عيادات ومراكز طبية ومختبرات',
    { kind: 'services', modules: ['pos', 'payroll', 'inventory', 'team'] },
    [
      ['clinic', 'العيادات الطبية', { revenueName: 'إيرادات الكشوفات والعلاج', extras: [ast('1213', 'مستحقات شركات التأمين الطبي'), exp('5630', 'المستلزمات الطبية المستهلكة')] }],
      ['dental', 'عيادات الأسنان', { revenueName: 'إيرادات علاج الأسنان', extras: [ast('1213', 'مستحقات شركات التأمين الطبي'), exp('5630', 'المستلزمات الطبية المستهلكة'), exp('5631', 'أجور معامل الأسنان')] }],
      ['physio', 'مراكز العلاج الطبيعي', { revenueName: 'إيرادات جلسات العلاج', extras: [ast('1213', 'مستحقات شركات التأمين الطبي'), unearned] }],
      ['lab', 'المختبرات الطبية', { revenueName: 'إيرادات التحاليل', extras: [ast('1213', 'مستحقات شركات التأمين الطبي'), exp('5630', 'المحاليل والمستلزمات المخبرية')] }],
      ['radiology', 'مراكز الأشعة', { revenueName: 'إيرادات الأشعة', extras: [ast('1213', 'مستحقات شركات التأمين الطبي'), exp('5632', 'صيانة الأجهزة الطبية')] }],
      ['hospital', 'المستشفيات', { revenueName: 'إيرادات الخدمات الطبية', extras: [ast('1213', 'مستحقات شركات التأمين الطبي'), rev('4110', 'إيرادات الإقامة والتنويم'), exp('5630', 'المستلزمات الطبية المستهلكة'), exp('5633', 'الأدوية المصروفة')] }],
      ['polyclinic', 'المراكز الطبية متعددة التخصصات', { revenueName: 'إيرادات الكشوفات والعلاج', extras: [ast('1213', 'مستحقات شركات التأمين الطبي'), exp('5630', 'المستلزمات الطبية المستهلكة'), exp('5634', 'نسب الأطباء')] }],
      ['optics', 'مراكز البصريات', { kind: 'trading', revenueName: 'مبيعات النظارات والعدسات', extras: [rev('4110', 'إيرادات فحص النظر')], modules: ['pos', 'inventory'] }],
      ['home_care', 'مراكز التمريض والرعاية المنزلية', { revenueName: 'إيرادات الرعاية والتمريض', extras: [fuel, unearned], modules: ['payroll'] }],
    ],
  ),
  category(
    'manufacturing',
    'الصناعة والتصنيع',
    'مصانع وورش إنتاج',
    { kind: 'manufacturing', modules: ['inventory', 'payroll', 'cheques', 'team'] },
    [
      ['beverages', 'مصانع المشروبات', { extras: [ast('1215', 'العبوات والتغليف'), damaged] }],
      ['food', 'مصانع المواد الغذائية', { extras: [ast('1215', 'العبوات والتغليف'), damaged] }],
      ['textiles', 'مصانع الملابس والمنسوجات'],
      ['detergents', 'مصانع مواد التنظيف', { extras: [ast('1215', 'العبوات والتغليف')] }],
      ['plastics', 'مصانع البلاستيك'],
      ['furniture', 'مصانع الأثاث', { extras: [customerDeposits] }],
      ['building_materials', 'مصانع مواد البناء', { extras: [fuel, delivery] }],
      ['pharma', 'مصانع الأدوية', { extras: [exp('5635', 'مصروفات الجودة والتسجيل الدوائي'), damaged] }],
      ['packaging', 'مصانع التعبئة والتغليف'],
      ['workshops', 'ورش الإنتاج والتصنيع', { extras: [customerDeposits] }],
    ],
  ),
  category(
    'agriculture',
    'الزراعة والثروة الحيوانية',
    'مزارع ومشاتل ودواجن ومواشٍ وأسماك',
    { kind: 'agriculture', modules: ['inventory', 'payroll'] },
    [
      ['crops', 'المزارع النباتية'],
      ['fruits_vegetables', 'مزارع الخضروات والفواكه', { revenueName: 'مبيعات الخضروات والفواكه' }],
      ['greenhouses', 'البيوت البلاستيكية', { extras: [exp('5636', 'صيانة البيوت البلاستيكية')] }],
      ['poultry', 'مزارع الدواجن', { revenueName: 'مبيعات الدواجن', extras: [rev('4110', 'مبيعات البيض'), exp('5637', 'نافق الدواجن')] }],
      ['livestock', 'مزارع الأبقار والأغنام', { revenueName: 'مبيعات المواشي', extras: [rev('4110', 'مبيعات الحليب ومشتقاته'), exp('5637', 'نافق المواشي')] }],
      ['fish', 'مزارع الأسماك', { revenueName: 'مبيعات الأسماك', extras: [exp('5637', 'نافق الأسماك')] }],
      ['nursery', 'مشاتل النباتات', { revenueName: 'مبيعات الشتلات والنباتات', modules: ['pos', 'inventory'] }],
      ['agri_production', 'شركات الإنتاج الزراعي', { modules: ['inventory', 'payroll', 'cheques'] }],
      ['agri_services', 'شركات الخدمات الزراعية', { kind: 'services', revenueName: 'إيرادات الخدمات الزراعية', extras: [fuel, exp('5638', 'صيانة المعدات الزراعية')], modules: ['payroll'] }],
    ],
  ),
  category(
    'real_estate',
    'العقارات والإنشاءات',
    'تطوير ومقاولات وتأجير وإدارة أملاك',
    { kind: 'contracting', modules: ['payroll', 'cheques', 'inventory', 'team'] },
    [
      ['developer', 'شركات التطوير العقاري', { revenueName: 'مبيعات الوحدات العقارية', extras: [ast('1216', 'عقارات تحت التطوير'), customerDeposits] }],
      ['contracting', 'شركات المقاولات'],
      ['rental_office', 'مكاتب تأجير العقارات', { kind: 'services', revenueName: 'إيرادات الإيجارات والعمولات', extras: [securityDeposits, unearned], modules: ['cheques'] }],
      ['property_management', 'إدارة الأملاك والعقارات', { kind: 'services', revenueName: 'أتعاب إدارة الأملاك', extras: [lia('2616', 'أمانات الملّاك'), securityDeposits, exp('5639', 'صيانة العقارات المُدارة')], modules: ['cheques', 'payroll'] }],
      ['finishing', 'شركات التشطيبات والديكور', { extras: [customerDeposits] }],
      ['maintenance', 'شركات الصيانة والإنشاءات'],
      ['brokerage', 'مكاتب الوساطة العقارية', { kind: 'services', revenueName: 'عمولات الوساطة العقارية', extras: [commissionsExp], modules: ['cheques'] }],
    ],
  ),
  category(
    'logistics',
    'النقل والخدمات اللوجستية',
    'نقل وشحن وتوصيل وتخزين وتأجير سيارات',
    { kind: 'services', modules: ['payroll', 'cheques', 'team'] },
    [
      ['land_transport', 'شركات النقل البري', { revenueName: 'إيرادات النقل', extras: [fuel, vehicleMaint, insurance] }],
      ['shipping_delivery', 'شركات الشحن والتوصيل', { revenueName: 'إيرادات الشحن والتوصيل', extras: [fuel, vehicleMaint, lia('2617', 'مبالغ محصّلة لصالح المتاجر (الدفع عند الاستلام)')] }],
      ['commercial_transport', 'شركات التوزيع والنقل التجاري', { revenueName: 'إيرادات النقل', extras: [fuel, vehicleMaint, insurance] }],
      ['warehousing', 'شركات التخزين والمستودعات', { revenueName: 'إيرادات التخزين', extras: [insurance, exp('5640', 'معدات المناولة والتشغيل')] }],
      ['tourist_transport', 'شركات النقل السياحي', { revenueName: 'إيرادات الرحلات والنقل', extras: [fuel, vehicleMaint, customerDeposits] }],
      ['car_rental', 'شركات تأجير السيارات', { revenueName: 'إيرادات تأجير السيارات', extras: [vehicleMaint, insurance, securityDeposits, exp('5641', 'المخالفات والأضرار')] }],
    ],
  ),
  category(
    'education',
    'التعليم والتدريب',
    'مدارس وحضانات ومراكز تدريب ومعاهد',
    { kind: 'services', modules: ['payroll', 'team'] },
    [
      ['private_school', 'المدارس الخاصة', { revenueName: 'الرسوم الدراسية', extras: [rev('4110', 'رسوم النقل المدرسي'), unearned, exp('5642', 'الكتب والمستلزمات التعليمية')] }],
      ['nursery', 'الحضانات ورياض الأطفال', { revenueName: 'رسوم الحضانة', extras: [unearned, supplies] }],
      ['training_center', 'مراكز التدريب', { revenueName: 'إيرادات الدورات التدريبية', extras: [unearned, exp('5643', 'أتعاب المدربين')] }],
      ['institute', 'المعاهد التعليمية', { revenueName: 'الرسوم الدراسية', extras: [unearned, exp('5643', 'أتعاب المدرسين المتعاونين')] }],
      ['tutoring', 'مراكز الدروس الخصوصية', { revenueName: 'رسوم الدروس', extras: [unearned, exp('5643', 'أتعاب المدرسين')] }],
      ['sports_academy', 'الأكاديميات الرياضية', { revenueName: 'رسوم الاشتراكات', extras: [unearned, exp('5643', 'أتعاب المدربين')] }],
      ['e_learning', 'مراكز التعليم الإلكتروني', { revenueName: 'إيرادات الاشتراكات والدورات', extras: [unearned, software] }],
    ],
  ),
  category(
    'other',
    'أنشطة أخرى',
    'جمعيات وفعاليات وأندية وإعلام وتجارة إلكترونية',
    { kind: 'services', modules: ['payroll'] },
    [
      ['nonprofit', 'الجمعيات والمؤسسات غير الربحية', { kind: 'nonprofit', modules: ['payroll', 'budget'] }],
      ['charity', 'المؤسسات الخيرية', { kind: 'nonprofit', extras: [exp('5644', 'الكفالات والمساعدات الشهرية')], modules: ['payroll', 'budget'] }],
      ['events', 'شركات تنظيم الفعاليات', { revenueName: 'إيرادات تنظيم الفعاليات', extras: [customerDeposits, subcontract, exp('5645', 'تكاليف تجهيز الفعاليات')] }],
      ['sports_club', 'الأندية الرياضية', { revenueName: 'اشتراكات الأعضاء', extras: [unearned, rev('4110', 'إيرادات الرعاية والإعلانات')] }],
      ['gym', 'مراكز اللياقة البدنية', { revenueName: 'اشتراكات الأعضاء', extras: [unearned, rev('4110', 'مبيعات المكملات والمنتجات')], modules: ['pos', 'payroll'] }],
      ['media', 'شركات الإعلام والإنتاج', { revenueName: 'إيرادات الإنتاج والإعلانات', extras: [subcontract, exp('5646', 'تكاليف الإنتاج المباشرة')] }],
      ['ecommerce', 'التجارة الإلكترونية', { kind: 'trading', extras: [delivery, exp('5647', 'عمولات بوابات الدفع والمنصات'), software], modules: ['inventory'] }],
      ['multi', 'الشركات متعددة الأنشطة', { kind: 'trading', extras: [rev('4110', 'إيرادات الخدمات')], modules: ['inventory', 'payroll', 'cheques', 'team'] }],
    ],
  ),
];

const BY_ID = new Map(ACTIVITY_CATEGORIES.flatMap((c) => c.activities.map((a) => [a.id, a] as const)));

export const findActivityTemplate = (id?: string | null): ActivityTemplate | undefined => (id ? BY_ID.get(id) : undefined);

export const findActivityCategory = (id?: string | null): ActivityCategory | undefined =>
  id ? ACTIVITY_CATEGORIES.find((c) => c.id === id || id.startsWith(`${c.id}.`)) : undefined;

/** الصفحات المخفية من القائمة: صفحات كل وحدة غير مفعّلة، والفوترة الإلكترونية في دولة لا تدعمها المنصة */
export const hiddenPaths = (enabled: ModuleKey[], country?: string): Set<string> => {
  const out = new Set(MODULE_KEYS.filter((m) => !enabled.includes(m)).flatMap((m) => MODULES[m].paths));
  if (country && !EINVOICE_COUNTRIES.includes(country)) MODULES.einvoice.paths.forEach((x) => out.add(x));
  // دولة بلا ضريبة قيمة مضافة (الكويت وقطر مثلاً) لا تحتاج صفحة الضرائب
  if (country && findTaxCountry(country)?.hasVat === false) out.add('/taxes');
  return out;
};

/** هل الرابط (مع ?query) يشير لصفحة مخفية */
export const isHiddenLink = (to: string | undefined, hidden?: Set<string>) => !!to && !!hidden?.has(to.split('?')[0]);
