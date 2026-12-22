import { useI18n } from '../../i18n';
import type { LocalServiceState } from '../../types';
import type { Tone } from '../ui/Pill';

export const STATE_STYLES: Record<LocalServiceState, { tone: Tone; dot: string }> = {
  not_installed: { tone: 'neutral', dot: '' },
  installing: { tone: 'warn', dot: '' },
  stopped: { tone: 'neutral', dot: 'dot-stopped' },
  starting: { tone: 'warn', dot: 'dot-busy' },
  running: { tone: 'ok', dot: 'dot-running' },
  stopping: { tone: 'warn', dot: 'dot-busy' },
  error: { tone: 'bad', dot: 'dot-error' },
};

/** The state in a word. A database's own states use the same words as a project's. */
export function useStateWord(): (state: LocalServiceState) => string {
  const { t } = useI18n();
  return (state) =>
    state === 'not_installed' || state === 'installing' ? t.databases.states[state] : t.common.status[state];
}
