import { AlertTriangle } from 'lucide-react';
import djampMark from '../assets/djamp-mark.svg';
import { useLasting } from '../hooks';
import { useI18n, type Messages } from '../i18n';
import { TROUBLESHOOTING_URL } from '../navigation';
import { useOpeners } from '../openers';
import { projectStore } from '../state';
import Spinner from './Spinner';
import Button from './ui/Button';
import ErrorDetails from './ui/ErrorDetails';

type Reason = keyof Messages['startup']['reasons'];

/** The messages the desktop host uses when it cannot start the controller. */
function reasonOf(error: string): Reason {
  if (error.startsWith('controller not found')) return 'missing';
  if (error.startsWith('unable to spawn sidecar')) return 'blocked';
  if (error.startsWith('sidecar exited during startup')) return 'ended';
  if (error.startsWith('sidecar did not become healthy')) return 'slow';
  return 'other';
}

/** Fills the window until the controller has answered for the first time. */
export default function StartupScreen({ error }: { error: string | null }) {
  const { t } = useI18n();
  const open = useOpeners();
  const starting = error === null;
  const slow = useLasting(starting, 5_000);
  const verySlow = useLasting(starting, 12_000);

  if (starting) {
    return (
      <div role="status" className="flex flex-1 flex-col items-center justify-center px-8 pb-16 text-center">
        <img src={djampMark} alt="" className="h-[72px] w-[72px]" />
        <h1 className="mt-5 flex items-center gap-2.5 text-[19px] font-semibold">
          <Spinner size={18} className="text-[var(--accent-text)]" />
          {t.startup.title}
        </h1>
        <p className="mt-1.5 max-w-[27rem] text-[var(--text-2)]">
          {verySlow ? t.startup.verySlow : slow ? t.startup.slow : t.startup.normal}
        </p>
      </div>
    );
  }

  const reason = t.startup.reasons[reasonOf(error)];
  return (
    <div role="alert" className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-8 py-10">
      <div className="my-auto w-full max-w-[34rem]">
        <span className="flex h-12 w-12 items-center justify-center rounded-[13px] bg-[var(--bad-tint)] text-[var(--bad-text)]">
          <AlertTriangle size={24} aria-hidden />
        </span>
        <h1 className="mt-4 text-[19px] font-semibold">{t.startup.failedTitle}</h1>
        <p className="mt-1.5 text-[14px]">{reason.cause}</p>
        <p className="mt-1.5 text-[14px] text-[var(--text-2)]">{reason.next}</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => projectStore.retry()} data-autofocus>
            {t.common.tryAgain}
          </Button>
          <Button onClick={() => void open.page(TROUBLESHOOTING_URL)}>{t.startup.guide}</Button>
        </div>
        <div className="mt-4">
          <ErrorDetails text={error} />
        </div>
      </div>
    </div>
  );
}
