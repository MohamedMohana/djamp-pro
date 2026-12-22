import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Play, Square } from 'lucide-react';
import { useI18n } from '../../i18n';
import { localServiceStore, useLocalServices } from '../../state';
import { isInstalled, shownService, stateOf } from '../../state/localServices';
import type { LocalService, LocalServiceState } from '../../types';
import { cn } from '../../utils';
import Spinner from '../Spinner';
import Button from '../ui/Button';
import ErrorDetails from '../ui/ErrorDetails';
import Notice from '../ui/Notice';
import ServiceDetails, { type DatabaseTab } from './ServiceDetails';
import ServiceTile from './ServiceTile';
import { STATE_STYLES, useStateWord } from './serviceState';

interface ServiceRowProps {
  service: LocalService;
  state: LocalServiceState;
  selected: boolean;
  onSelect: () => void;
}

function ServiceRow({ service, state, selected, onSelect }: ServiceRowProps) {
  const { t } = useI18n();
  const stateWord = useStateWord();
  const { id, name, kind, install } = service;
  const installed = isInstalled(service);
  const busy = state === 'starting' || state === 'stopping' || state === 'installing';
  const stops = state === 'running';
  const PowerIcon = stops ? Square : Play;
  const powerLabel = stops ? t.toolbar.stopName(name) : t.toolbar.startName(name);
  const line = install.running
    ? t.databases.states.installing
    : installed
      ? stateWord(state)
      : t.databases.kinds[kind];

  return (
    <li className={cn('source-row flex items-center pe-1.5', selected && 'source-row-selected')}>
      <button
        type="button"
        data-service={id}
        // The arrow keys reach the other rows.
        tabIndex={selected ? 0 : -1}
        aria-current={selected || undefined}
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-[7px] text-start"
      >
        <span className="relative">
          <ServiceTile kind={kind} muted={!installed} />
          {installed && (
            <span
              className={cn(
                'dot absolute -bottom-1 -end-1 h-[13px] w-[13px] border-2 border-[var(--content)]',
                STATE_STYLES[state].dot,
              )}
            />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">
            <bdi>{name}</bdi>
          </span>
          <span
            className={cn(
              'block truncate text-[12px]',
              state === 'error' ? 'text-[var(--bad-text)]' : 'text-[var(--text-2)]',
            )}
          >
            {line}
          </span>
        </span>
      </button>
      {busy ? (
        <span className="flex h-[26px] w-[26px] items-center justify-center text-[var(--text-2)]">
          <Spinner size={14} />
        </span>
      ) : (
        installed && (
          <button
            type="button"
            tabIndex={selected ? 0 : -1}
            aria-label={powerLabel}
            title={powerLabel}
            onClick={() => void (stops ? localServiceStore.stop(id) : localServiceStore.start(id))}
            className={cn('icon-btn', stops ? 'hover:text-[var(--bad-text)]' : 'hover:text-[var(--ok-text)]')}
          >
            <PowerIcon size={stops ? 11 : 13} fill="currentColor" aria-hidden />
          </button>
        )
      )}
    </li>
  );
}

interface DatabasesViewProps {
  selectedId: string | null;
  onSelect: (id: string) => void;
}

/** The databases DJAMP PRO runs for all projects, like the server list in MAMP PRO. */
export default function DatabasesView({ selectedId, onSelect }: DatabasesViewProps) {
  const { t } = useI18n();
  const words = t.databases;
  const local = useLocalServices();
  const [tab, setTab] = useState<DatabaseTab>('general');
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => localServiceStore.watch(), []);

  const services = local.overview?.services ?? [];
  const selected = shownService(local, selectedId);
  const groups = [
    { title: words.installed, services: services.filter(isInstalled) },
    { title: words.notInstalled, services: services.filter((service) => !isInstalled(service)) },
  ].filter((group) => group.services.length > 0);
  const states = services.map((service) => stateOf(service, local));

  const moveSelection = (event: KeyboardEvent) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step === 0 || !selected) {
      return;
    }
    event.preventDefault();
    const rows = groups.flatMap((group) => group.services);
    const next = rows[Math.min(Math.max(rows.indexOf(selected) + step, 0), rows.length - 1)];
    onSelect(next.id);
    listRef.current?.querySelector<HTMLElement>(`[data-service="${next.id}"]`)?.focus();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-start gap-6 border-b border-[var(--line)] px-6 pb-4 pt-5">
        <div className="min-w-0 flex-1">
          <h1 className="text-[19px] font-semibold leading-tight">{words.title}</h1>
          <p className="mt-1 text-[var(--text-2)]">{words.subtitle}</p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button
            icon={Play}
            disabled={!states.some((state) => state === 'stopped' || state === 'error')}
            onClick={() => void localServiceStore.startAll()}
          >
            {words.startAll}
          </Button>
          <Button
            icon={Square}
            disabled={!states.includes('running')}
            onClick={() => void localServiceStore.stopAll()}
          >
            {words.stopAll}
          </Button>
        </div>
      </div>

      {selected && local.overview ? (
        <div className="flex min-h-0 flex-1">
          <div
            ref={listRef}
            onKeyDown={moveSelection}
            className="w-[250px] shrink-0 space-y-4 overflow-y-auto border-e border-[var(--line)] px-2 py-3"
          >
            {groups.map((group) => (
              <section key={group.title} aria-label={group.title}>
                <h2 className="source-title pb-1.5">{group.title}</h2>
                <ul role="list" className="space-y-0.5">
                  {group.services.map((service) => (
                    <ServiceRow
                      key={service.id}
                      service={service}
                      state={stateOf(service, local)}
                      selected={service === selected}
                      onSelect={() => onSelect(service.id)}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
          <ServiceDetails
            key={selected.id}
            service={selected}
            state={stateOf(selected, local)}
            homebrew={local.overview.homebrew}
            tab={tab}
            onSelectTab={setTab}
          />
        </div>
      ) : local.error !== null ? (
        <Notice
          tone="bad"
          title={words.loadFailed}
          className="m-6"
          actions={
            <Button size="sm" onClick={() => void localServiceStore.refresh()}>
              {t.common.tryAgain}
            </Button>
          }
        >
          <ErrorDetails text={local.error} />
        </Notice>
      ) : (
        <div role="status" aria-label={words.loading} className="w-[250px] space-y-3 px-4 py-5">
          {[0, 1, 2, 3].map((item) => (
            <div key={item} className="flex items-center gap-2.5">
              <div className="skeleton h-8 w-8 rounded-lg" />
              <div className="flex-1 space-y-1.5">
                <div className="skeleton h-3 w-24" />
                <div className="skeleton h-2.5 w-16" />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
