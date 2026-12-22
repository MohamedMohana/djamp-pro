import { useMemo } from 'react';
import { useI18n } from './i18n';
import { api } from './services/api';
import { useToast } from './toast';
import type { Project, ProxyStatus } from './types';
import { copyText, extractErrorMessage } from './utils';
import { computeProjectUrl } from './utils/addresses';

export interface Openers {
  site: (project: Project) => Promise<void>;
  folder: (project: Project) => Promise<void>;
  editor: (project: Project) => Promise<void>;
  terminal: (project: Project) => Promise<void>;
  databaseShell: (project: Project) => Promise<void>;
  databaseAdmin: (project: Project) => Promise<void>;
  /** A folder that belongs to no project. */
  path: (folder: string, failure: string) => Promise<void>;
  /** A web page outside the app. Resolves with false when no browser opened. */
  page: (url: string) => Promise<boolean>;
}

async function readProxyStatus(): Promise<ProxyStatus | null> {
  try {
    return await api.getProxyStatus();
  } catch (error) {
    console.error('Failed to detect proxy status:', error);
    return null;
  }
}

async function openPage(url: string): Promise<boolean> {
  try {
    await api.openInBrowser(url);
    return true;
  } catch (error) {
    console.error('The system did not open the browser, trying window.open:', error);
    return window.open(url, '_blank') !== null;
  }
}

/** Opens a project somewhere else: browser, Finder, editor or Terminal. */
export function useOpeners(): Openers {
  const { t } = useI18n();
  const toast = useToast();

  return useMemo(() => {
    const attempt = async (open: () => Promise<void>, failure: string, hint?: string) => {
      try {
        await open();
      } catch (error) {
        console.error(failure, error);
        const reason = extractErrorMessage(error, t.common.unknownError);
        toast.error(failure, hint ? `${hint}\n\n${reason}` : reason);
      }
    };

    return {
      site: async (project) => {
        const url = computeProjectUrl(project, await readProxyStatus());
        if (!(await openPage(url))) {
          toast.info(t.project.manualOpen(url));
        }
      },
      folder: (project) => attempt(() => api.openInBrowser(project.path), t.project.openFolderFailed),
      editor: (project) => attempt(() => api.openVSCode(project.id), t.project.openEditorFailed),
      terminal: (project) => attempt(() => api.openShell(project.id), t.project.openTerminalFailed),
      databaseShell: (project) =>
        attempt(() => api.openDatabaseShell(project.id), t.general.dbShellFailed, t.general.dbShellFailedNext),
      databaseAdmin: async (project) => {
        let url = computeProjectUrl(project, await readProxyStatus(), '/phpmyadmin/');
        try {
          url = (await api.getDatabaseAdminUrl(project.id))?.url || url;
        } catch (error) {
          console.error('Failed to resolve the database admin address, using the computed one:', error);
        }
        if (!(await openPage(url))) {
          await copyText(url);
          toast.info(t.general.dbAdminManual, url);
        }
      },
      path: (folder, failure) => attempt(() => api.openInBrowser(folder), failure),
      page: openPage,
    };
  }, [t, toast]);
}
