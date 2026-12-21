import type { ReactNode } from 'react';
import { Globe, Monitor, Moon, RefreshCw, ShieldCheck, SlidersHorizontal, Sun, Waypoints, Wrench } from 'lucide-react';
import { useI18n, type Locale } from '../i18n';
import { SETTINGS_TABS, type SettingsTab } from '../navigation';
import { useProjects, useServices } from '../state';
import { helperState, proxyState, rootCaState } from '../state/status';
import type { AppSettingsState, SettingsDraft } from '../state/useAppSettings';
import { useTheme, type ThemePreference } from '../theme';
import Button from './ui/Button';
import Card from './ui/Card';
import ErrorDetails from './ui/ErrorDetails';
import FormRow from './ui/FormRow';
import Notice from './ui/Notice';
import Pill, { type Tone } from './ui/Pill';
import Segmented from './ui/Segmented';
import Switch from './ui/Switch';
import TabPanel from './ui/TabPanel';
import Tabs from './ui/Tabs';
import TextField from './ui/TextField';

const TAB_ICONS = {
  general: SlidersHorizontal,
  proxy: Waypoints,
  domains: Globe,
  helper: Wrench,
  rootCa: ShieldCheck,
};

const THEMES: { value: ThemePreference; icon: typeof Sun }[] = [
  { value: 'system', icon: Monitor },
  { value: 'light', icon: Sun },
  { value: 'dark', icon: Moon },
];

// Each language is written in its own script, so that everyone finds theirs.
const LANGUAGES: { value: Locale; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'ar', label: 'العربية' },
];

interface SwitchRowProps {
  id: string;
  title: string;
  hint: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

function SwitchRow({ id, title, hint, checked, onChange }: SwitchRowProps) {
  return (
    <div className="flex items-center gap-4 px-5 py-3.5">
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="font-medium">
          {title}
        </label>
        <p id={`${id}-hint`} className="mt-0.5 text-[12px] text-[var(--text-2)]">
          {hint}
        </p>
      </div>
      <Switch id={id} checked={checked} onChange={onChange} describedBy={`${id}-hint`} />
    </div>
  );
}

function StatusRow({ label, tone, children }: { label: string; tone: Tone; children: ReactNode }) {
  return (
    <FormRow label={label} plain>
      <Pill tone={tone}>{children}</Pill>
    </FormRow>
  );
}

interface SettingsViewProps {
  tab: SettingsTab;
  onSelectTab: (tab: SettingsTab) => void;
  /** Whether the controller answers; without it only the look and the language can change. */
  ready: boolean;
  settings: AppSettingsState;
}

export default function SettingsView({ tab, onSelectTab, ready, settings }: SettingsViewProps) {
  const { t } = useI18n();
  const words = t.settings;
  const { draft, busy, failure } = settings;

  const needsController = tab !== 'general';
  const invalid = Object.keys(settings.errors).length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-6 pt-5">
        <h1 className="text-[19px] font-semibold leading-tight">{words.title}</h1>
        <p className="mt-1 text-[var(--text-2)]">{words.subtitle}</p>
        <div className="mt-4 pb-4">
          <Tabs
            idPrefix="settings"
            label={words.tabsLabel}
            tabs={SETTINGS_TABS.map((id) => ({ id, label: words.tabs[id], icon: TAB_ICONS[id] }))}
            active={tab}
            onSelect={onSelectTab}
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto border-t border-[var(--line)] px-6 py-5">
        {failure?.tab === tab && (
          <Notice tone={failure.tone} title={failure.title} onDismiss={settings.dismissFailure} className="mb-4">
            {failure.text}
            <ErrorDetails text={failure.details} open />
          </Notice>
        )}
        {needsController && !ready && <Notice tone="info" title={words.unavailable} className="mb-4" />}
        {needsController && ready && !draft && settings.loadError !== null && (
          <Notice
            tone="bad"
            title={words.loadFailed}
            className="mb-4"
            actions={
              <Button size="sm" onClick={settings.reload}>
                {t.common.tryAgain}
              </Button>
            }
          >
            <ErrorDetails text={settings.loadError} />
          </Notice>
        )}
        <TabPanel idPrefix="settings" active={tab}>
          {tab === 'general' && <GeneralSettings />}
          {tab === 'proxy' && <ProxySettings settings={settings} draft={draft} locked={!ready} />}
          {tab === 'domains' && <DomainSettings settings={settings} draft={draft} locked={!ready} />}
          {tab === 'helper' && <HelperSettings settings={settings} locked={!ready} />}
          {tab === 'rootCa' && <RootCaSettings settings={settings} locked={!ready} />}
        </TabPanel>
      </div>

      {settings.changed && (
        <div className="flex shrink-0 items-center gap-3 border-t border-[var(--line)] bg-[var(--toolbar)] px-6 py-3">
          <div role="status" className="min-w-0 flex-1">
            <p className="font-medium">{t.form.unsaved}</p>
            {invalid && <p className="text-[12px] text-[var(--text-2)]">{t.form.fixFirst}</p>}
          </div>
          <Button onClick={settings.revert} disabled={busy === 'save'}>
            {t.common.revert}
          </Button>
          <Button
            variant="primary"
            onClick={() => void settings.save()}
            disabled={!ready || invalid || (busy !== null && busy !== 'save')}
            busy={busy === 'save'}
          >
            {words.saveAndApply}
          </Button>
        </div>
      )}
    </div>
  );
}

function GeneralSettings() {
  const { locale, setLocale, t } = useI18n();
  const theme = useTheme();

  return (
    <Card className="space-y-4">
      <FormRow label={t.settings.appearance} hint={t.settings.appearanceHint}>
        <Segmented
          label={t.settings.appearance}
          options={THEMES.map(({ value, icon }) => ({ value, icon, label: t.common.themes[value] }))}
          value={theme.preference}
          onChange={theme.setPreference}
        />
      </FormRow>
      <FormRow label={t.settings.language}>
        <Segmented
          label={t.settings.language}
          options={LANGUAGES.map((language) => ({ ...language, lang: language.value }))}
          value={locale}
          onChange={setLocale}
        />
      </FormRow>
    </Card>
  );
}

interface PanelProps {
  settings: AppSettingsState;
  /** The controller does not answer, so nothing can be done. */
  locked: boolean;
}

interface DraftPanelProps extends PanelProps {
  draft: SettingsDraft | null;
}

function ProxySettings({ settings, draft, locked }: DraftPanelProps) {
  const { t } = useI18n();
  const { projects } = useProjects();
  const services = useServices();
  const proxy = locked ? null : services.proxy;
  const words = t.settings;
  const { busy, errors, edit } = settings;
  const state = proxyState(
    proxy,
    projects.some((project) => project.status === 'running'),
  );
  const standard = Boolean(proxy?.standardHttpActive && proxy.standardHttpsActive);

  return (
    <div className="space-y-4">
      <p className="text-[var(--text-2)]">{words.proxyIntro}</p>
      <Card className="space-y-4">
        <StatusRow
          label={words.status}
          tone={({ unknown: 'neutral', running: 'ok', idle: 'neutral', down: 'bad' } as const)[state]}
        >
          {locked ? t.services.unavailable : words.proxyStates[state]}
        </StatusRow>
        {proxy && (
          <FormRow
            label={words.standardPorts}
            plain
            hint={words.proxyListening(proxy.proxyHttpPort, proxy.proxyPort)}
          >
            {state === 'idle' ? words.standardIdle : standard ? words.standardActive : words.standardInactive}
          </FormRow>
        )}
        <FormRow label="">
          <div className="flex flex-wrap gap-2">
            <Button
              icon={RefreshCw}
              onClick={() => void settings.reloadProxy()}
              disabled={locked || busy !== null}
              busy={busy === 'reload-proxy'}
            >
              {words.reloadProxy}
            </Button>
            <Button
              onClick={() => void settings.releasePorts()}
              disabled={locked || busy !== null}
              busy={busy === 'release-ports'}
            >
              {words.releasePorts}
            </Button>
          </div>
        </FormRow>
      </Card>

      {draft && (
        <section className="card divide-y divide-[var(--line)]">
          <SwitchRow
            id="setting-standard-ports"
            title={words.enableStandardPorts}
            hint={words.enableStandardPortsHint}
            checked={draft.standardPortsEnabled}
            onChange={(standardPortsEnabled) => edit({ standardPortsEnabled })}
          />
          <div className="space-y-4 p-5">
            <FormRow label={words.httpPort} id="setting-http-port" error={errors.proxyHttpPort}>
              <TextField
                id="setting-http-port"
                code
                inputMode="numeric"
                value={draft.proxyHttpPort}
                onChange={(proxyHttpPort) => edit({ proxyHttpPort })}
                invalid={Boolean(errors.proxyHttpPort)}
                className="max-w-[7rem]"
              />
            </FormRow>
            <FormRow label={words.httpsPort} id="setting-https-port" error={errors.proxyPort}>
              <TextField
                id="setting-https-port"
                code
                inputMode="numeric"
                value={draft.proxyPort}
                onChange={(proxyPort) => edit({ proxyPort })}
                invalid={Boolean(errors.proxyPort)}
                className="max-w-[7rem]"
              />
            </FormRow>
          </div>
        </section>
      )}
    </div>
  );
}

function DomainSettings({ settings, draft, locked }: DraftPanelProps) {
  const { t } = useI18n();
  const words = t.settings;
  const { busy, edit } = settings;

  return (
    <div className="space-y-4">
      <p className="text-[var(--text-2)]">{words.domainsIntro}</p>
      <Card>
        <FormRow label={words.hostsFile}>
          <div className="flex flex-wrap gap-2">
            <Button
              icon={RefreshCw}
              onClick={() => void settings.syncHosts()}
              disabled={locked || busy !== null}
              busy={busy === 'sync-hosts'}
            >
              {words.syncHosts}
            </Button>
            <Button
              onClick={() => void settings.clearHosts()}
              disabled={locked || busy !== null}
              busy={busy === 'clear-hosts'}
            >
              {words.clearHosts}
            </Button>
          </div>
        </FormRow>
      </Card>

      {draft && (
        <section className="card divide-y divide-[var(--line)]">
          <SwitchRow
            id="setting-restore-on-quit"
            title={words.restoreOnQuit}
            hint={words.restoreOnQuitHint}
            checked={draft.restoreOnQuit}
            onChange={(restoreOnQuit) => edit({ restoreOnQuit })}
          />
          <SwitchRow
            id="setting-public-domains"
            title={words.allowPublic}
            hint={words.allowPublicHint}
            checked={draft.anyDomainOverrideEnabled}
            onChange={(anyDomainOverrideEnabled) => edit({ anyDomainOverrideEnabled })}
          />
        </section>
      )}
    </div>
  );
}

function HelperSettings({ settings, locked }: PanelProps) {
  const { t } = useI18n();
  const services = useServices();
  const helper = locked ? null : services.helper;
  const words = t.settings;
  const { busy } = settings;
  const state = helperState(helper);

  return (
    <div className="space-y-4">
      <p className="text-[var(--text-2)]">{words.helperIntro}</p>
      <Card className="space-y-4">
        <StatusRow
          label={words.status}
          tone={({ unknown: 'neutral', running: 'ok', stopped: 'warn', missing: 'warn' } as const)[state]}
        >
          {locked ? t.services.unavailable : words.helperStates[state]}
        </StatusRow>
        <FormRow label="">
          <div className="flex flex-wrap gap-2">
            {state !== 'running' && (
              <Button
                variant="primary"
                onClick={() => void settings.installHelper()}
                disabled={locked || busy !== null || state === 'unknown'}
                busy={busy === 'install-helper'}
              >
                {words.installHelper}
              </Button>
            )}
            {(state === 'running' || state === 'stopped') && (
              <Button
                onClick={() => void settings.uninstallHelper()}
                disabled={locked || busy !== null}
                busy={busy === 'uninstall-helper'}
              >
                {words.uninstallHelper}
              </Button>
            )}
          </div>
        </FormRow>
      </Card>
    </div>
  );
}

function RootCaSettings({ settings, locked }: PanelProps) {
  const { t } = useI18n();
  const services = useServices();
  const rootCa = locked ? null : services.rootCa;
  const words = t.settings;
  const { busy } = settings;
  const state = rootCaState(rootCa);

  return (
    <div className="space-y-4">
      <p className="text-[var(--text-2)]">{words.rootCaIntro}</p>
      <Card className="space-y-4">
        <StatusRow
          label={words.status}
          tone={({ unknown: 'neutral', trusted: 'ok', untrusted: 'warn' } as const)[state]}
        >
          {locked ? t.services.unavailable : words.rootCaStates[state]}
        </StatusRow>
        <FormRow label="">
          <div className="flex flex-wrap gap-2">
            {state !== 'trusted' && (
              <Button
                variant="primary"
                onClick={() => void settings.installRootCa()}
                disabled={locked || busy !== null || state === 'unknown'}
                busy={busy === 'install-root-ca'}
              >
                {words.installRootCa}
              </Button>
            )}
            {rootCa?.installed && (
              <Button
                onClick={() => void settings.uninstallRootCa()}
                disabled={locked || busy !== null}
                busy={busy === 'uninstall-root-ca'}
              >
                {words.uninstallRootCa}
              </Button>
            )}
          </div>
        </FormRow>
      </Card>
    </div>
  );
}
