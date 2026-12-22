import { useCallback } from 'react';
import { ExternalLink, Play, Square } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useOpeners } from '../../openers';
import { api } from '../../services/api';
import { localServiceStore } from '../../state';
import { isInstalled } from '../../state/localServices';
import { useToast } from '../../toast';
import type { LocalService, LocalServiceState } from '../../types';
import { cn } from '../../utils';
import Spinner from '../Spinner';
import Button from '../ui/Button';
import LogView from '../ui/LogView';
import Pill from '../ui/Pill';
import TabPanel from '../ui/TabPanel';
import Tabs from '../ui/Tabs';
import InstallPanel from './InstallPanel';
import ServiceNotices from './ServiceNotices';
import ServiceSettings from './ServiceSettings';
import ServiceTile from './ServiceTile';
import { STATE_STYLES, useStateWord } from './serviceState';

export type DatabaseTab = 'general' | 'log';
const TABS: DatabaseTab[] = ['general', 'log'];

function PowerButton({ service, state }: { service: LocalService; state: LocalServiceState }) {
  const { t } = useI18n();
  const { id, name, problem } = service;
  // One that needs longer than usual can be stopped; otherwise it is a matter of seconds.
  const busy = state === 'stopping' || (state === 'starting' && problem?.code !== 'start_timeout');
  const stops = state === 'running' || state === 'starting';
  const Icon = stops ? Square : Play;
  const look = 'h-8 min-w-[6rem] rounded-lg px-3 text-[13px]';

  if (busy) {
    return (
      <button type="button" tabIndex={0} aria-disabled aria-busy className={cn('power power-busy', look)}>
        <Spinner size={14} />
        {t.common.status[state]}
      </button>
    );
  }
  return (
    <button
      type="button"
      tabIndex={0}
      aria-label={stops ? t.toolbar.stopName(name) : t.toolbar.startName(name)}
      onClick={() => void (stops ? localServiceStore.stop(id) : localServiceStore.start(id))}
      className={cn('power', stops ? 'power-stop' : 'power-start', look)}
    >
      <Icon size={stops ? 11 : 13} fill="currentColor" aria-hidden />
      {stops ? t.toolbar.stop : t.toolbar.start}
    </button>
  );
}

interface ServiceDetailsProps {
  service: LocalService;
  state: LocalServiceState;
  homebrew: { installed: boolean; url: string };
  tab: DatabaseTab;
  onSelectTab: (tab: DatabaseTab) => void;
}

export default function ServiceDetails({ service, state, homebrew, tab, onSelectTab }: ServiceDetailsProps) {
  const { t } = useI18n();
  const toast = useToast();
  const open = useOpeners();
  const stateWord = useStateWord();
  const words = t.databases;
  const { id, name, kind, version, port, consoleUrl } = service;
  const installed = isInstalled(service);
  const { tone, dot } = STATE_STYLES[state];
  const facts = [words.kinds[kind], version && words.version(version), installed && words.port(port)].filter(Boolean);
  const loadLog = useCallback(() => api.getLocalServiceLog(id, 'service'), [id]);
  const fills = installed ? tab === 'log' : service.install.running;

  const viewLog = () => {
    onSelectTab('log');
    // The button that was pressed goes away, so the keyboard goes on from the tab.
    document.getElementById('database-tab-log')?.focus();
  };

  const openConsole = async (url: string) => {
    if (!(await open.page(url))) {
      toast.info(t.project.manualOpen(url));
    }
  };

  return (
    <section aria-labelledby="database-name" className="flex min-w-0 flex-1 flex-col">
      <div className="shrink-0 px-6 pb-4 pt-5">
        <div className="flex items-center gap-3.5">
          <ServiceTile kind={kind} muted={!installed} size="md" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-3">
              <h2 id="database-name" className="truncate text-[17px] font-semibold leading-tight">
                <bdi>{name}</bdi>
              </h2>
              <Pill tone={tone}>
                {installed && <span className={cn('dot', dot)} />}
                {stateWord(state)}
              </Pill>
            </div>
            <p className="mt-0.5 truncate text-[var(--text-2)]">
              {facts.map((fact, index) => (
                <span key={index}>
                  {index > 0 && <span aria-hidden>{' · '}</span>}
                  <bdi>{fact}</bdi>
                </span>
              ))}
            </p>
          </div>
          {installed && (
            <div className="flex shrink-0 items-center gap-2">
              {consoleUrl && (
                <Button icon={ExternalLink} disabled={state !== 'running'} onClick={() => void openConsole(consoleUrl)}>
                  {words.openConsole}
                </Button>
              )}
              <PowerButton service={service} state={state} />
            </div>
          )}
        </div>
        {installed && (
          <div className="mt-4">
            <Tabs
              idPrefix="database"
              label={words.tabsLabel}
              tabs={TABS.map((value) => ({ id: value, label: words.tabs[value] }))}
              active={tab}
              onSelect={onSelectTab}
            />
          </div>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pb-5 pt-1">
        <ServiceNotices
          service={service}
          homebrew={homebrew}
          onViewLog={tab === 'log' ? undefined : viewLog}
        />
        {installed ? (
          <TabPanel
            idPrefix="database"
            active={tab}
            className={cn(fills && 'flex min-h-[18rem] flex-1 flex-col')}
          >
            {tab === 'general' ? (
              <ServiceSettings service={service} state={state} />
            ) : (
              <LogView load={loadLog} label={words.tabs.log} empty={words.logEmpty} />
            )}
          </TabPanel>
        ) : (
          <InstallPanel service={service} canInstall={homebrew.installed} />
        )}
      </div>
    </section>
  );
}
