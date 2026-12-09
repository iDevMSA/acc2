// إدارة الفريق من حساب المالك. كل كتابة تمر بدوال الخادم (members/ في المستودع):
// إنشاء حساب الدخول، العضوية، مرآة الهاتف، سجل نقطة البيع، وسجل التعديلات. المتصفح لا يكتب العضوية أبداً.
import { useEffect, useState } from 'react';
import { sendPasswordResetEmail } from 'firebase/auth';
import { httpsCallable } from 'firebase/functions';
import { auth, functions } from '../config/firebase';
import { watchValue } from './offlineStore';
import { parseMember, Perms, TeamMember, TeamRole } from './team';
import { Actor } from './audit';
import { playSound } from './sounds';

/** أعضاء فريق المالك من memberships (استعلام ownerUid — القواعد لا تسمح بغيره) */
export const useTeam = (ownerUid: string | null) => {
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState(false);
  useEffect(() => {
    if (!ownerUid) return;
    return watchValue(
      'memberships',
      (v) => {
        setMembers(
          Object.entries((v as Record<string, any>) || {})
            .filter(([, m]) => m && typeof m === 'object' && m.ownerUid === ownerUid && !m.removedAt)
            .map(([k, m]) => parseMember(k, m))
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
        );
        setLoading(false);
        setDenied(false);
      },
      () => {
        setDenied(true);
        setLoading(false);
      },
      { child: 'ownerUid', equals: ownerUid },
    );
  }, [ownerUid]);
  return { members, loading, denied };
};

export interface MemberDraft {
  name: string;
  email: string;
  phone?: string;
  role: TeamRole;
  perms: Perms;
  branchId?: string | null;
  cashRegisterId?: string | null;
  tradeSide?: 'sale' | 'purchase' | null;
  /** يرسله المالك وحده (الخادم يرفضه من المفوَّض) */
  manageTeam?: boolean;
}

const DEPLOY_MSG = 'خدمة الفريق لم تُنشر بعد على الخادم (firebase deploy --only functions:members)';

const call = async <T,>(name: string, data: Record<string, unknown>): Promise<T> => {
  try {
    const res = await httpsCallable(functions, name)(data);
    return res.data as T;
  } catch (e: any) {
    const code = String(e?.code || '');
    if (code === 'functions/not-found' || code === 'functions/unavailable') throw new Error(DEPLOY_MSG);
    throw new Error(e?.message || 'تعذّر الحفظ');
  }
};

const draftData = (d: MemberDraft) => ({
  name: d.name.trim(),
  phone: d.phone?.trim() || null,
  role: d.role,
  perms: d.perms,
  branchId: d.branchId || null,
  cashRegisterId: d.cashRegisterId || null,
  tradeSide: d.tradeSide === 'sale' || d.tradeSide === 'purchase' ? d.tradeSide : 'all',
  ...(d.manageTeam === undefined ? {} : { manageTeam: d.manageTeam }),
});

// actor يبقى في التوقيع للتوافق: المنفّذ يحدده الخادم من رمز الدخول، لا المتصفح
export const createMember = async (_ownerUid: string, _actor: Actor, d: MemberDraft, password: string) => {
  const { uid } = await call<{ uid: string }>('membersCreate', { ...draftData(d), email: d.email.trim(), password });
  playSound('success');
  return uid;
};

/** تعديل عضو، أو منح صلاحيات لموظف نقطة بيع قديم (أنشأه الهاتف) فيصبح له سجل عضوية */
export const saveMember = async (_ownerUid: string, _actor: Actor, uid: string, d: MemberDraft, _prev?: TeamMember) => {
  await call('membersUpdate', { uid, ...draftData(d) });
  playSound('success');
};

/** الإيقاف يسحب الوصول فوراً ويلغي جلسات الدخول، والتفعيل يعيده */
export const setMemberActive = async (_ownerUid: string, _actor: Actor, m: TeamMember, active: boolean) => {
  await call('membersUpdate', { uid: m.uid, active });
  playSound('success');
};

/** تعديل حقول محددة (من شاشة نقطة البيع) */
export const updateMemberFields = async (uid: string, data: Record<string, unknown>) => {
  await call('membersUpdate', { uid, ...data });
  playSound('success');
};

/** الحذف نهائي: العضوية تُغلق ويُعطَّل حساب الدخول */
export const removeMember = async (uid: string) => {
  await call('membersRemove', { uid });
  playSound('success');
};

export const resetPassword = (email: string) => sendPasswordResetEmail(auth, email);
