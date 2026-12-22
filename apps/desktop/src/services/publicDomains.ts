import { api } from './api';

/** The controller refuses real internet domains until the setting that allows them is on. */
export async function allowPublicDomains(): Promise<void> {
  const settings = await api.getSettings();
  if (!settings.anyDomainOverrideEnabled) {
    await api.updateSettings({ anyDomainOverrideEnabled: true });
  }
}
