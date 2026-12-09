import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { auth } from '../config/firebase';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { clearOfflineCache, watchValue } from '../lib/offlineStore';
import { parseMember, TeamMember } from '../lib/team';
import { Actor } from '../lib/audit';
import { SubscriptionInfo, WebAccess, parseSubscription, webAccessOf } from '../lib/subscription';

interface User {
  uid: string;
  email?: string;
  displayName?: string;
}

interface AppContextType {
  user: User | null;
  loading: boolean;
  logout: () => Promise<void>;
  companyInfo: any;
  currency: string;
  /**
   * صاحب البيانات: للمالك هو نفسه، وللكاشير هو المالك المسجّل في employeeOwnerMap
   * (نفس آلية تطبيق الهاتف). الكاشير لا يرى إلا واجهة نقطة البيع.
   */
  ownerUid: string | null;
  isCashier: boolean;
  /**
   * عضو الفريق (محاسب، مدير فرع، مدقق ...) من memberships/{uid} الذي يكتبه الخادم: يرى واجهة المنصة حسب صلاحياته.
   * null للمالك، وللكاشير (ومدير الفرع القديم) الذي ليس له سجل في الفريق.
   */
  member: TeamMember | null;
  /** عضو أوقفه المالك */
  suspended: boolean;
  /** من يقوم بالتعديل (لسجل التعديلات) */
  actor: Actor | null;
  /** اشتراك الموبايل (users/{uid}/subscription) واشتراك المتصفح (users/{uid}/webSubscription) */
  mobileSubscription: SubscriptionInfo | null;
  webSubscription: SubscriptionInfo | null;
  webAccess: WebAccess;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [companyInfo, setCompanyInfo] = useState<any>(null);
  const [currency, setCurrency] = useState('SAR');
  // undefined = لم يصل الرد بعد، null = لا يوجد.
  // memberships/{uid}: العضوية التي يكتبها الخادم (المرحلة 1). employeeOwnerMap: كاشير قديم من الهاتف.
  const [membershipRaw, setMembershipRaw] = useState<any>(undefined);
  const [mapRaw, setMapRaw] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    let subs: Array<() => void> = [];
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      subs.forEach((u) => u());
      subs = [];
      if (currentUser) {
        setUser({
          uid: currentUser.uid,
          email: currentUser.email || undefined,
          displayName: currentUser.displayName || undefined,
        });
        setMembershipRaw(undefined);
        setMapRaw(undefined);
        subs.push(
          watchValue(`memberships/${currentUser.uid}`, (v) => setMembershipRaw(v && typeof v === 'object' ? v : null), () => setMembershipRaw(null)),
          watchValue(`employeeOwnerMap/${currentUser.uid}`, (v) => setMapRaw(typeof v === 'string' && v ? v : null), () => setMapRaw(null)),
        );
        // بدون اتصال وبدون نسخة محلية: لا ننتظر للأبد — نعامله كمالك حتى يصل الرد
        const t = setTimeout(() => {
          setMembershipRaw((v: any) => (v === undefined ? null : v));
          setMapRaw((v) => (v === undefined ? null : v));
        }, 6000);
        subs.push(() => clearTimeout(t));
      } else {
        setUser(null);
        setMembershipRaw(null);
        setMapRaw(null);
      }
      setAuthLoading(false);
    });

    return () => {
      subs.forEach((u) => u());
      unsubscribe();
    };
  }, []);

  // العضو المحذوف (removedAt) لا يرتبط بأي منشأة
  const membership = membershipRaw && membershipRaw.ownerUid && !membershipRaw.removedAt ? membershipRaw : null;
  const employerUid: string | null | undefined =
    membershipRaw === undefined ? undefined : membership ? membership.ownerUid : mapRaw === undefined ? undefined : mapRaw;
  const memberRaw = membership;

  const ownerUid = user ? employerUid || user.uid : null;

  useEffect(() => {
    if (!ownerUid || employerUid === undefined) return;
    return watchValue(`users/${ownerUid}/companyInfo`, (data) => data && setCompanyInfo(data), () => undefined);
  }, [ownerUid, employerUid]);

  const teamEntry = useMemo(() => (user && memberRaw ? parseMember(user.uid, memberRaw) : null), [user, memberRaw]);
  const suspended = !!teamEntry && !teamEntry.active;
  const member = teamEntry && teamEntry.active && teamEntry.role !== 'cashier' ? teamEntry : null;
  const actor: Actor | null = useMemo(
    () =>
      user
        ? {
            uid: user.uid,
            name: teamEntry?.name || user.displayName || user.email || '',
            role: employerUid ? teamEntry?.role || 'cashier' : 'owner',
          }
        : null,
    [user, teamEntry, employerUid],
  );

  useEffect(() => {
    if (!ownerUid || employerUid === undefined) return;
    // عملة نقطة البيع: المحفوظة لها، وإلا العملة الرئيسية للمنشأة، وإلا الريال
    let pos: string | null = null;
    let main: string | null = null;
    const apply = () => setCurrency(pos || main || 'SAR');
    const a = watchValue(`sales/${ownerUid}/settings/currency`, (value) => {
      pos = typeof value === 'string' && value ? value : null;
      apply();
    });
    const b = watchValue(
      `users/${ownerUid}/erp/settings/mainCurrency`,
      (value) => {
        main = typeof value === 'string' && value ? value : null;
        apply();
      },
      () => undefined,
    );
    return () => {
      a();
      b();
    };
  }, [ownerUid, employerUid]);

  const [mobileSubscription, setMobileSubscription] = useState<SubscriptionInfo | null>(null);
  const [webSubscription, setWebSubscription] = useState<SubscriptionInfo | null>(null);
  const [subLoaded, setSubLoaded] = useState({ mobile: false, web: false });
  const subUid = user && employerUid === null ? user.uid : null;

  // الكاشير لا يقرأ عقدة المالك (قواعد Firebase) — الحدود تخص المالك فقط
  useEffect(() => {
    setMobileSubscription(null);
    setWebSubscription(null);
    setSubLoaded({ mobile: false, web: false });
    if (!subUid) return;
    const subs = [
      watchValue(`users/${subUid}/subscription`, (v) => {
        setMobileSubscription(v ? parseSubscription(v) : null);
        setSubLoaded((l) => ({ ...l, mobile: true }));
      }),
      watchValue(`users/${subUid}/webSubscription`, (v) => {
        setWebSubscription(v ? parseSubscription(v) : null);
        setSubLoaded((l) => ({ ...l, web: true }));
      }),
    ];
    return () => subs.forEach((u) => u());
  }, [subUid]);

  // قبل وصول الاشتراك (بدون اتصال ولا نسخة محلية) لا نمنع الكتابة — الحدود تُطبَّق حين نعرف الخطة
  const webAccess = useMemo(
    () =>
      subLoaded.mobile && subLoaded.web
        ? webAccessOf(subUid, mobileSubscription, webSubscription)
        : { source: null, kind: null, unlimited: true, expired: null },
    [subUid, mobileSubscription, webSubscription, subLoaded],
  );

  const logout = async () => {
    await signOut(auth);
    await clearOfflineCache();
  };

  const loading = authLoading || (!!user && employerUid === undefined);

  return (
    <AppContext.Provider
      value={{
        user,
        loading,
        logout,
        companyInfo,
        currency,
        ownerUid: loading ? null : ownerUid,
        // كاشير الهاتف القديم (ربط بلا عضوية)، أو عضو مستواه في نقطة البيع "بيع": واجهة الصندوق وحدها
        isCashier: (!!employerUid && !member) || member?.perms.pos === 'sell',
        member,
        suspended,
        actor,
        mobileSubscription,
        webSubscription,
        webAccess,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within AppProvider');
  }
  return context;
};
