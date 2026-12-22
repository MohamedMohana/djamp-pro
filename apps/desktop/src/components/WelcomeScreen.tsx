import { CheckCircle2, Plus, ShieldCheck, Wrench, type LucideIcon } from 'lucide-react';
import djampMark from '../assets/djamp-mark.svg';
import { useI18n } from '../i18n';
import type { SettingsTab } from '../navigation';
import { useServices } from '../state';
import { helperState, rootCaState } from '../state/status';
import Button from './ui/Button';

interface SetupRowProps {
  icon: LucideIcon;
  title: string;
  text: string;
  done: boolean;
  onSetUp: () => void;
}

function SetupRow({ icon: Icon, title, text, done, onSetUp }: SetupRowProps) {
  const { t } = useI18n();
  return (
    <li className="flex items-center gap-3.5 px-4 py-3">
      <Icon size={19} strokeWidth={1.75} aria-hidden className="shrink-0 text-[var(--text-2)]" />
      <div className="min-w-0 flex-1 text-start">
        <h3 className="font-medium">{title}</h3>
        <p className="text-[12px] text-[var(--text-2)]">{text}</p>
      </div>
      {done ? (
        <span className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--ok-text)]">
          <CheckCircle2 size={16} aria-hidden />
          {t.welcome.done}
        </span>
      ) : (
        <Button size="sm" onClick={onSetUp} aria-label={`${t.welcome.setUp}: ${title}`}>
          {t.welcome.setUp}
        </Button>
      )}
    </li>
  );
}

interface WelcomeScreenProps {
  onAdd: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
}

/** The first thing a new user sees: one clear step, and the setup that pays off once. */
export default function WelcomeScreen({ onAdd, onOpenSettings }: WelcomeScreenProps) {
  const { t } = useI18n();
  const { helper, rootCa } = useServices();

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-8 py-8">
      <div className="my-auto flex w-full max-w-[33rem] flex-col items-center text-center">
        <img src={djampMark} alt="" className="h-[84px] w-[84px]" />
        <h1 className="mt-5 text-[22px] font-semibold">{t.welcome.title}</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-[var(--text-2)]">{t.welcome.text}</p>
        <Button variant="primary" icon={Plus} onClick={onAdd} className="mt-6 min-h-[38px] px-5 text-[14px]">
          {t.welcome.addFirst}
        </Button>

        {helper && rootCa && (
          <section className="mt-10 w-full">
            <h2 className="mb-2 px-1 text-start text-[12px] font-semibold text-[var(--text-2)]">
              {t.welcome.setupTitle}
            </h2>
            <ul role="list" className="card divide-y divide-[var(--line)]">
              <SetupRow
                icon={Wrench}
                title={t.welcome.helperTitle}
                text={t.welcome.helperText}
                done={helperState(helper) === 'running'}
                onSetUp={() => onOpenSettings('helper')}
              />
              <SetupRow
                icon={ShieldCheck}
                title={t.welcome.rootCaTitle}
                text={t.welcome.rootCaText}
                done={rootCaState(rootCa) === 'trusted'}
                onSetUp={() => onOpenSettings('rootCa')}
              />
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
