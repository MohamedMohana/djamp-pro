import { useI18n } from '../../i18n';
import { localServiceStore } from '../../state';
import type { LocalService } from '../../types';
import { cn } from '../../utils';
import Button from '../ui/Button';

/** How far a running installation is, and the way to end it. */
export default function InstallProgress({ service }: { service: LocalService }) {
  const { t } = useI18n();
  const words = t.databases;
  const { step, downloadedMegabytes, downloadMegabytes } = service.install;
  const label = words.steps[step || 'waiting'];
  // The size is an estimate, so the bar stops short of its end until the next step begins.
  const percent =
    step === 'downloading' ? Math.min(Math.round((downloadedMegabytes / downloadMegabytes) * 100), 97) : null;

  return (
    <div>
      <div className="flex min-h-[26px] items-center gap-3">
        <span role="status" className="font-medium">
          {label}
        </span>
        {percent !== null && (
          <span className="text-[var(--text-2)]">
            {words.downloaded(Math.min(downloadedMegabytes, downloadMegabytes), downloadMegabytes)}
          </span>
        )}
        <span className="flex-1" />
        <Button
          size="sm"
          disabled={step === 'cancelling'}
          onClick={() => void localServiceStore.cancelInstall(service.id)}
        >
          {t.common.cancel}
        </Button>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        className={cn('progress mt-2.5', percent === null && 'progress-unknown')}
      >
        <div style={percent === null ? undefined : { width: `${percent}%` }} />
      </div>
    </div>
  );
}
