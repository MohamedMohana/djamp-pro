export const PROJECT_TABS = ['general', 'domain', 'python', 'database', 'environment', 'logs'] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number];

export const SETTINGS_TABS = ['general', 'proxy', 'domains', 'helper', 'rootCa'] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

export const TROUBLESHOOTING_URL =
  'https://github.com/MohamedMohana/djamp-pro/blob/main/docs/TROUBLESHOOTING.md';
export const INSTALL_UV_URL = 'https://docs.astral.sh/uv/getting-started/installation/';
