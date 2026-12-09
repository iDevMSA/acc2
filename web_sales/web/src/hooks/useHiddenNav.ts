import { useMemo } from 'react';
import { useLedger } from '../context/LedgerContext';
import { hiddenPaths } from '../lib/activities';

/** صفحات تُخفى من القائمة والأقسام حسب وحدات النشاط المختار (الإعداد القديم بلا وحدات = لا شيء مخفي) */
export const useHiddenNav = (): Set<string> | undefined => {
  const { profile } = useLedger();
  const modules = profile?.modules;
  const country = profile?.country;
  return useMemo(() => (modules ? hiddenPaths(modules, country) : undefined), [modules, country]);
};
