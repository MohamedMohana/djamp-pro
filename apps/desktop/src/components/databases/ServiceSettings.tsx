import type { ReactNode } from 'react';
import { Download, FolderOpen } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useOpeners } from '../../openers';
import { localServiceStore } from '../../state';
import type { LocalService, LocalServiceFeature, LocalServiceState, LocalServiceVersion } from '../../types';
import AsyncButton from '../ui/AsyncButton';
import Card from '../ui/Card';
import { LongCode } from '../ui/Code';
import CopyButton from '../ui/CopyButton';
import FormRow from '../ui/FormRow';
import IconButton from '../ui/IconButton';
import Select from '../ui/Select';
import SwitchRow from '../ui/SwitchRow';
import InstallProgress from './InstallProgress';
import { missingPart } from './missingPart';

/** Labels here are short, and the pane is narrower than a project's page. */
const ROW = 'grid-cols-[7rem_minmax(0,1fr)]';

const hasPgvector = ({ features }: { features: LocalServiceFeature[] }) =>
  features.some(({ id, available }) => id === 'pgvector' && available);

interface PanelProps {
  service: LocalService;
  state: LocalServiceState;
}

/** A value that people paste somewhere else. */
function ValueRow({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  const { t } = useI18n();
  return (
    <FormRow label={label} plain className={ROW}>
      <div className="-my-1 flex items-center gap-1">
        <LongCode text={value} className="min-w-0" />
        <CopyButton text={value} label={`${t.common.copy}: ${label}`} />
        {children}
      </div>
    </FormRow>
  );
}

function ConnectCard({ service: { connection } }: { service: LocalService }) {
  const { t } = useI18n();
  const words = t.databases;

  return (
    <Card title={words.connectTitle}>
      <div className="space-y-3">
        <ValueRow label={words.address} value={connection.url} />
        <ValueRow label={words.host} value={connection.host} />
        <ValueRow label={words.portLabel} value={String(connection.port)} />
        {connection.user && <ValueRow label={words.user} value={connection.user} />}
        <FormRow label={words.password} plain className={ROW}>
          {connection.password ? <LongCode text={connection.password} /> : words.noPassword}
        </FormRow>
        {connection.database && <ValueRow label={words.database} value={connection.database} />}
      </div>
      <h4 className="mb-1.5 mt-5 text-[12px] font-semibold text-[var(--text-2)]">{words.pythonTitle}</h4>
      <div className="relative">
        <pre dir="ltr" tabIndex={0} aria-label={words.pythonTitle} className="console pr-11">
          {connection.python}
        </pre>
        {/* On the right in every language, like the end of the lines. */}
        <div className="absolute right-2 top-2">
          <CopyButton text={connection.python} label={`${t.common.copy}: ${words.pythonTitle}`} onDark />
        </div>
      </div>
    </Card>
  );
}

function VersionRow({ service, state }: PanelProps) {
  const { t } = useI18n();
  const words = t.databases;
  const { id, name, versions, problem } = service;
  const needed = problem?.code === 'data_version' ? String(problem.params.version) : '';
  const current = versions.find((version) => version.selected)?.series ?? needed;
  const locked = state !== 'stopped' && state !== 'error';

  const describe = (version: LocalServiceVersion) => {
    if (!version.installed) {
      return words.versionGone(version.series);
    }
    return hasPgvector(version) ? words.versionWith(version.version, 'pgvector') : version.version;
  };

  if (versions.length < 2) {
    return service.version ? (
      <FormRow label={words.versionLabel} plain className={ROW}>
        <bdi dir="ltr">{service.version}</bdi>
      </FormRow>
    ) : null;
  }
  return (
    <FormRow
      label={words.versionLabel}
      id="database-version"
      className={ROW}
      // Only these tie their data to the version.
      hint={service.kind === 'database' ? (locked ? words.versionLocked(name) : words.versionHint) : undefined}
    >
      <div className="max-w-[17rem]">
        <Select
          id="database-version"
          value={current}
          disabled={locked}
          aria-describedby="database-version-hint"
          onChange={(event) => void localServiceStore.change(id, { version: event.target.value })}
        >
          {versions.map((version) => (
            <option key={version.series} value={version.series}>
              {describe(version)}
            </option>
          ))}
        </Select>
      </div>
    </FormRow>
  );
}

function ExtrasRow({ service }: { service: LocalService }) {
  const { t } = useI18n();
  const words = t.databases;
  const { id, features, versions, install } = service;
  const names = words.features as Record<string, string | undefined>;
  const present = features
    .filter((feature) => feature.available)
    .map((feature) => `${names[feature.id] ?? feature.name} ${feature.version}`.trim());
  const missing = new Set(features.filter((feature) => !feature.available).map((feature) => feature.id));
  const elsewhere = versions.find((version) => version.installed && hasPgvector(version));
  const part = missingPart(service, words);

  if (features.length === 0 && install.formulas.length === 0) {
    return null;
  }
  return (
    <FormRow label={words.extras} plain className={ROW}>
      {present.length > 0 && words.extrasList(present)}
      {install.formulas.length > 0 ? (
        <>
          <p>{words.noPgvector}</p>
          <div className="mt-2.5">
            {install.running ? (
              <InstallProgress service={service} />
            ) : (
              <>
                <AsyncButton size="sm" icon={Download} action={() => localServiceStore.install(id)}>
                  {words.install(part)}
                </AsyncButton>
                <p className="mt-1.5 text-[12px] text-[var(--text-3)]">
                  {part !== words.features.pgvector && `${words.addedNextTo} `}
                  {words.installSize(install.downloadMegabytes, install.diskMegabytes)}
                </p>
              </>
            )}
          </div>
        </>
      ) : (
        <>
          {missing.has('pgvector') && (
            <p>
              {words.noPgvector} {elsewhere && words.pgvectorElsewhere(elsewhere.version)}
            </p>
          )}
          {missing.has('knn') && <p>{words.noKnn}</p>}
        </>
      )}
    </FormRow>
  );
}

/** How to reach a service, and how it should run. */
export default function ServiceSettings({ service, state }: PanelProps) {
  const { t } = useI18n();
  const open = useOpeners();
  const words = t.databases;
  const { id, dataFolder, dataFolderExists } = service;

  return (
    <div className="space-y-4">
      <ConnectCard service={service} />
      <section className="card divide-y divide-[var(--line)]">
        <SwitchRow
          id="database-start-on-launch"
          title={words.startOnLaunch}
          hint={words.startOnLaunchHint}
          checked={service.startOnLaunch}
          onChange={(startOnLaunch) => void localServiceStore.change(id, { startOnLaunch })}
        />
        <div className="space-y-4 p-5">
          <VersionRow service={service} state={state} />
          <div>
            <ValueRow label={words.dataFolder} value={dataFolder}>
              {dataFolderExists && (
                <IconButton
                  icon={FolderOpen}
                  label={t.general.openFolder}
                  onClick={() => void open.path(dataFolder, words.openFolderFailed)}
                />
              )}
            </ValueRow>
            {!dataFolderExists && (
              <FormRow label="" plain className={ROW}>
                <p className="mt-1 text-[12px] text-[var(--text-3)]">{words.dataFolderHint}</p>
              </FormRow>
            )}
          </div>
          <ExtrasRow service={service} />
        </div>
      </section>
    </div>
  );
}
