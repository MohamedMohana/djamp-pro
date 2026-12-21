import { useEffect, useRef, useState } from 'react';
import { useConfirm, type ConfirmOptions } from '../confirm';
import { useI18n } from '../i18n';
import type { SettingsTab } from '../navigation';
import { api } from '../services/api';
import { useToast } from '../toast';
import type { AppSettings, CommandResult } from '../types';
import { commandDetails, extractErrorMessage, withoutSaved, withTimeout } from '../utils';
import { projectStore, serviceStore } from '.';
import type { SharedWarning } from './projects';

/** The settings that wait for "Save & Apply", as they are being changed. */
export interface SettingsDraft {
  standardPortsEnabled: boolean;
  restoreOnQuit: boolean;
  anyDomainOverrideEnabled: boolean;
  proxyHttpPort: string;
  proxyPort: string;
}

export type SettingsAction =
  | 'save'
  | 'reload-proxy'
  | 'release-ports'
  | 'sync-hosts'
  | 'clear-hosts'
  | 'install-helper'
  | 'uninstall-helper'
  | 'install-root-ca'
  | 'uninstall-root-ca';

/** What went wrong last, shown on the tab where the action began until the next action. */
export interface SettingsFailure {
  tab: SettingsTab;
  tone: 'warn' | 'bad';
  title: string;
  text?: string;
  details: string;
}

interface ActionPlan {
  id: SettingsAction;
  tab: SettingsTab;
  timeout: number;
  request: () => Promise<CommandResult | void>;
  success: string;
  failure: string;
  confirm?: ConfirmOptions;
  /** The warning on the projects' pages that a success makes untrue. */
  solves?: SharedWarning;
  /** A setting that the controller stores as part of the action. */
  stores?: keyof SettingsDraft;
}

export interface AppSettingsState {
  draft: SettingsDraft | null;
  changed: boolean;
  errors: Partial<Record<'proxyHttpPort' | 'proxyPort', string>>;
  loadError: string | null;
  busy: SettingsAction | null;
  failure: SettingsFailure | null;
  reload: () => void;
  edit: (changes: Partial<SettingsDraft>) => void;
  revert: () => void;
  save: () => Promise<void>;
  dismissFailure: () => void;
  reloadProxy: () => Promise<void>;
  releasePorts: () => Promise<void>;
  syncHosts: () => Promise<void>;
  clearHosts: () => Promise<void>;
  installHelper: () => Promise<void>;
  uninstallHelper: () => Promise<void>;
  installRootCa: () => Promise<void>;
  uninstallRootCa: () => Promise<void>;
}

const draftOf = (settings: AppSettings): SettingsDraft => ({
  standardPortsEnabled: settings.standardPortsEnabled,
  restoreOnQuit: settings.restoreOnQuit,
  anyDomainOverrideEnabled: settings.anyDomainOverrideEnabled,
  proxyHttpPort: String(settings.proxyHttpPort),
  proxyPort: String(settings.proxyPort),
});

const isPort = (text: string) => /^\d+$/.test(text.trim()) && Number(text) >= 1 && Number(text) <= 65535;

/**
 * The app's own settings and the actions around them. It lives above the
 * settings pane, so that leaving the pane loses neither unsaved changes nor the
 * outcome of an action that takes a while, such as installing the helper.
 */
export function useAppSettings(ready: boolean, tab: SettingsTab | null): AppSettingsState {
  const { t } = useI18n();
  const toast = useToast();
  const confirm = useConfirm();
  const [saved, setSaved] = useState<AppSettings | null>(null);
  const [edits, setEdits] = useState<Partial<SettingsDraft>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState<SettingsAction | null>(null);
  const [failure, setFailure] = useState<SettingsFailure | null>(null);
  const tabRef = useRef(tab);
  const open = tab !== null;
  const words = t.settings;

  useEffect(() => {
    tabRef.current = tab;
  }, [tab]);

  // Opening the pane loads them again: adding a project can change them too.
  useEffect(() => {
    if (!ready) {
      return;
    }
    let current = true;
    api.getSettings().then(
      (settings) => {
        if (current) {
          setSaved(settings);
          setLoadError(null);
        }
      },
      (error: unknown) => {
        if (current) {
          setLoadError(extractErrorMessage(error, ''));
        }
      },
    );
    return () => {
      current = false;
    };
  }, [ready, open, attempt]);

  const base = saved && draftOf(saved);
  const draft = base && { ...base, ...edits };
  const changedKeys = base
    ? (Object.keys(edits) as Array<keyof SettingsDraft>).filter((key) => draft?.[key] !== base[key])
    : [];

  const errors: AppSettingsState['errors'] = {};
  if (draft) {
    if (!isPort(draft.proxyHttpPort)) {
      errors.proxyHttpPort = words.portInvalid;
    }
    if (!isPort(draft.proxyPort)) {
      errors.proxyPort = words.portInvalid;
    } else if (Number(draft.proxyPort) === Number(draft.proxyHttpPort)) {
      errors.proxyPort = words.portsDiffer;
    }
  }

  const reload = () => setAttempt((count) => count + 1);

  const report = (next: SettingsFailure) => {
    setFailure(next);
    if (tabRef.current !== next.tab) {
      // The action took a while and its tab is no longer on screen.
      const announce = next.tone === 'bad' ? toast.error : toast.warning;
      announce(next.title, next.text);
    }
  };

  const run = async (plan: ActionPlan) => {
    if (busy || (plan.confirm && !(await confirm(plan.confirm)))) {
      return;
    }
    setBusy(plan.id);
    setFailure(null);
    const fail = (details: string) => report({ tab: plan.tab, tone: 'bad', title: plan.failure, details });
    try {
      const result = await withTimeout(plan.request(), plan.timeout, words.timedOut);
      if (result && !result.success) {
        fail(commandDetails(result));
      } else {
        toast.success(plan.success);
        if (plan.solves) {
          projectStore.settle(plan.solves);
        }
        const { stores } = plan;
        if (stores) {
          setEdits((current) => withoutSaved(current, { [stores]: current[stores] }));
          reload();
        }
        if (result?.warning) {
          toast.warning(result.warning);
        }
      }
    } catch (error) {
      fail(extractErrorMessage(error, t.common.unknownError));
    }
    await serviceStore.refresh();
    setBusy(null);
  };

  return {
    draft,
    changed: changedKeys.length > 0,
    errors,
    loadError,
    busy,
    failure,
    reload,
    edit: (changes) => setEdits((current) => ({ ...current, ...changes })),
    revert: () => setEdits({}),
    dismissFailure: () => setFailure(null),

    save: async () => {
      if (!draft || busy || changedKeys.length === 0 || Object.keys(errors).length > 0) {
        return;
      }
      const values: Partial<AppSettings> = {
        ...draft,
        proxyHttpPort: Number(draft.proxyHttpPort),
        proxyPort: Number(draft.proxyPort),
      };
      const changes = Object.fromEntries(changedKeys.map((key) => [key, values[key]])) as Partial<AppSettings>;
      const fail = (title: string, details: string) =>
        report({ tab: tab ?? 'proxy', tone: 'bad', title, details });
      setBusy('save');
      setFailure(null);
      try {
        await withTimeout(api.updateSettings(changes), 20_000, words.timedOut);
      } catch (error) {
        fail(words.saveFailed, extractErrorMessage(error, t.common.unknownError));
        setBusy(null);
        return;
      }
      setSaved((current) => current && { ...current, ...changes });
      // Anything typed since the click is still unsaved.
      setEdits((current) => withoutSaved(current, edits));
      try {
        const result = await withTimeout(api.reloadProxy(), 30_000, words.timedOut);
        if (result.success) {
          projectStore.settle('proxy');
          toast.success(words.saved);
        } else {
          fail(words.applyFailed, commandDetails(result));
        }
      } catch (error) {
        fail(words.applyFailed, extractErrorMessage(error, t.common.unknownError));
      }
      await serviceStore.refresh();
      setBusy(null);
    },

    reloadProxy: () =>
      run({
        id: 'reload-proxy',
        tab: 'proxy',
        timeout: 30_000,
        request: api.reloadProxy,
        success: words.proxyReloaded,
        failure: words.proxyReloadFailed,
        solves: 'proxy',
      }),
    releasePorts: () =>
      run({
        id: 'release-ports',
        tab: 'proxy',
        timeout: 30_000,
        request: api.disableStandardPorts,
        success: words.portsReleased,
        failure: words.portsReleaseFailed,
        confirm: { title: words.releasePorts, message: words.releaseConfirm, tone: 'danger' },
        stores: 'standardPortsEnabled',
      }),
    syncHosts: () =>
      run({
        id: 'sync-hosts',
        tab: 'domains',
        timeout: 30_000,
        request: api.syncHosts,
        success: words.hostsSynced,
        failure: words.hostsSyncFailed,
        solves: 'hosts',
      }),
    clearHosts: () =>
      run({
        id: 'clear-hosts',
        tab: 'domains',
        timeout: 30_000,
        request: api.clearHosts,
        success: words.hostsCleared,
        failure: words.hostsClearFailed,
        confirm: { title: words.clearHosts, message: words.clearConfirm, tone: 'danger' },
      }),
    installRootCa: () =>
      run({
        id: 'install-root-ca',
        tab: 'rootCa',
        timeout: 120_000,
        request: api.installRootCA,
        success: words.rootCaInstalled,
        failure: words.rootCaInstallFailed,
        confirm: { title: words.installRootCa, message: words.installRootCaConfirm },
      }),
    uninstallRootCa: () =>
      run({
        id: 'uninstall-root-ca',
        tab: 'rootCa',
        timeout: 30_000,
        request: api.uninstallRootCA,
        success: words.rootCaUninstalled,
        failure: words.rootCaUninstallFailed,
        confirm: { title: words.uninstallRootCa, message: words.uninstallRootCaConfirm, tone: 'danger' },
      }),
    uninstallHelper: () =>
      run({
        id: 'uninstall-helper',
        tab: 'helper',
        timeout: 60_000,
        request: api.uninstallHelper,
        success: words.helperUninstalled,
        failure: words.helperUninstallFailed,
        confirm: { title: words.uninstallHelper, message: words.uninstallHelperConfirm, tone: 'danger' },
      }),

    installHelper: async () => {
      if (busy || !(await confirm({ title: words.installHelper, message: words.installHelperConfirm }))) {
        return;
      }
      setBusy('install-helper');
      setFailure(null);
      try {
        const result = await withTimeout(api.installHelper(), 180_000, words.timedOut);
        if (!result.success) {
          report({
            tab: 'helper',
            tone: 'bad',
            title: words.helperInstallFailed,
            text: words.helperInstallFailedNext,
            details: commandDetails(result),
          });
        } else {
          const helper = await withTimeout(api.getHelperStatus(), 10_000, words.timedOut);
          if (helper.running) {
            toast.success(words.helperInstalled);
          } else {
            report({
              tab: 'helper',
              tone: 'warn',
              title: words.helperNotRunningYet,
              text: words.helperNotRunningNext,
              details: '',
            });
          }
          // The proxy takes over ports 80 and 443 now that the helper allows it.
          const reload = await withTimeout(api.reloadProxy(), 30_000, words.timedOut);
          if (reload.success) {
            projectStore.settle('proxy');
          }
          if (!reload.success || reload.warning) {
            report({
              tab: 'helper',
              tone: 'warn',
              title: words.helperPortsFailed,
              details: reload.warning || commandDetails(reload),
            });
          }
        }
      } catch (error) {
        report({
          tab: 'helper',
          tone: 'bad',
          title: words.helperInstallFailed,
          text: words.helperInstallFailedNext,
          details: extractErrorMessage(error, t.common.unknownError),
        });
      }
      await serviceStore.refresh();
      setBusy(null);
    },
  };
}
