import { createContext, useContext, useSyncExternalStore } from 'react';
import type { LabController, UiState } from '../app/LabController';
import type { Translate } from '../i18n';

export const LabContext = createContext<LabController | null>(null);

export function useLab(): { lab: LabController; s: UiState; t: Translate } {
  const lab = useContext(LabContext);
  if (!lab) throw new Error('LabContext is missing');
  const s = useSyncExternalStore(lab.subscribe, lab.getState);
  return { lab, s, t: lab.t };
}
