import { useCallback } from 'react';
import { Download } from 'lucide-react';
import { useI18n } from '../../i18n';
import { api } from '../../services/api';
import { localServiceStore } from '../../state';
import type { LocalService } from '../../types';
import AsyncButton from '../ui/AsyncButton';
import Card from '../ui/Card';
import Code from '../ui/Code';
import CopyButton from '../ui/CopyButton';
import LogView from '../ui/LogView';
import InstallProgress from './InstallProgress';

interface InstallPanelProps {
  service: LocalService;
  canInstall: boolean;
}

/** What a service is for and what it costs to install. Nothing is downloaded before the button is pressed. */
export default function InstallPanel({ service, canInstall }: InstallPanelProps) {
  const { t } = useI18n();
  const words = t.databases;
  const { id, name, kind, install } = service;
  const about = (words.about as Record<string, string | undefined>)[id] ?? words.kinds[kind];
  const loadOutput = useCallback(() => api.getLocalServiceLog(id, 'install'), [id]);

  if (install.running) {
    return (
      <div className="flex min-h-[18rem] flex-1 flex-col">
        <Card className="shrink-0">
          <InstallProgress service={service} />
        </Card>
        <h3 className="mb-2 mt-5 shrink-0 text-[12px] font-semibold text-[var(--text-2)]">{words.installOutput}</h3>
        <LogView load={loadOutput} label={words.installOutput} empty={words.installOutputEmpty} />
      </div>
    );
  }

  return (
    <Card>
      <p className="text-[14px]">{about}</p>
      <p className="mt-2 text-[var(--text-2)]">
        {words.installSize(install.downloadMegabytes, install.diskMegabytes)}
      </p>
      <AsyncButton
        variant="primary"
        icon={Download}
        disabled={!canInstall}
        action={() => localServiceStore.install(id)}
        className="mt-4"
      >
        {words.install(name)}
      </AsyncButton>
      <div className="mt-5 border-t border-[var(--line)] pt-3.5 text-[12px] text-[var(--text-2)]">
        {install.command ? (
          <>
            {words.installCommand}
            <div className="mt-1 flex items-center gap-1 text-[var(--text-1)]">
              <Code>{install.command}</Code>
              <CopyButton text={install.command} />
            </div>
          </>
        ) : (
          words.installOwnRecipe(name)
        )}
      </div>
    </Card>
  );
}
