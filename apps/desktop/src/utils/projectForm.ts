import type { Messages } from '../i18n';
import type { Project } from '../types';
import { DATABASE_PORTS } from './addresses';

export type DomainMode = NonNullable<Project['domainMode']>;
export type RuntimeMode = NonNullable<Project['runtimeMode']>;

/** The settings of a project that can be changed, as they are being typed. */
export interface ProjectDraft {
  name: string;
  domain: string;
  /** Several domains, separated by commas. */
  aliases: string;
  domainMode: DomainMode;
  httpsEnabled: boolean;
  debug: boolean;
  /** Text, because the field may be empty for a moment. */
  port: string;
  settingsModule: string;
  appModule: string;
  runtimeMode: RuntimeMode;
  condaEnv: string;
  customInterpreter: string;
  /** Whether the Redis of DJAMP PRO starts with the project. */
  redis: boolean;
}

export type DraftErrors = Partial<Record<keyof ProjectDraft, string>>;

export interface FormContext {
  projects: Project[];
  /** The project being edited; its own domain and port are not taken. */
  projectId?: string;
  reservedPorts: readonly number[];
}

/** The controller, and the services DJAMP PRO can run (docs/SERVICES.md). */
const OWN_PORTS = [8765, ...Object.values(DATABASE_PORTS), 6343, 6344, 18000, 9210, 9310];
const FIRST_PROJECT_PORT = 8001;

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const HOSTNAME = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})*$`);

export function draftOf(project: Project): ProjectDraft {
  return {
    name: project.name,
    domain: project.domain,
    aliases: project.aliases.join(', '),
    domainMode: project.domainMode ?? 'local_only',
    httpsEnabled: project.httpsEnabled,
    debug: project.debug,
    port: String(project.port),
    settingsModule: project.settingsModule,
    appModule: project.appModule ?? '',
    runtimeMode: project.runtimeMode ?? 'uv',
    condaEnv: project.condaEnv ?? '',
    customInterpreter: project.customInterpreter ?? '',
    redis: project.cache.type === 'redis',
  };
}

/** Accepts a pasted address such as https://blog.test:8443/admin/ as well. */
export function normalizeDomain(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d*$/, '')
    .replace(/^\.+|\.+$/g, '');
}

export function splitAliases(input: string): string[] {
  return [...new Set(input.split(/[\s,،;]+/).map(normalizeDomain).filter(Boolean))];
}

/** The controller accepts these names without the public-domain override. */
export function isLocalDomain(domain: string): boolean {
  return domain === 'localhost' || domain === '127.0.0.1' || /\.(test|localhost)$/.test(domain);
}

/** Real internet domains need the override, whatever the project says so far. */
export function hasPublicDomain({ domain, aliases }: Pick<ProjectDraft, 'domain' | 'aliases'>): boolean {
  return [normalizeDomain(domain), ...splitAliases(aliases)].some((name) => name && !isLocalDomain(name));
}

export function domainModeOf(draft: Pick<ProjectDraft, 'domain' | 'aliases' | 'domainMode'>): DomainMode {
  return hasPublicDomain(draft) ? 'public_override' : draft.domainMode;
}

/** Turns a folder name into a domain: "Acme_Blog" becomes "acme-blog.test". */
export function suggestDomain(folder: string): string {
  const label = folder
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
  return `${label || 'my-project'}.test`;
}

export function reservedPorts(proxy: { proxyPort: number; proxyHttpPort: number } | null): number[] {
  return [...OWN_PORTS, proxy?.proxyPort ?? 8443, proxy?.proxyHttpPort ?? 8080];
}

/** The first port no other project uses. Other programs may still use it. */
export function suggestPort({ projects, reservedPorts: reserved }: FormContext): number {
  const taken = new Set([...reserved, ...projects.map((project) => project.port)]);
  let port = FIRST_PROJECT_PORT;
  while (taken.has(port)) {
    port += 1;
  }
  return port;
}

const others = ({ projects, projectId }: FormContext) => projects.filter((project) => project.id !== projectId);

/** Another project with the same port. Allowed, but only one of them can run at a time. */
export function sharesPortWith(port: number, context: FormContext): Project | undefined {
  return others(context).find((project) => project.port === port);
}

/** Every name a project answers to: the proxy adds `www.` to its domain. */
function servedNames(domain: string, aliases: string[]): string[] {
  return [domain, ...aliases, ...(domain.startsWith('www.') ? [] : [`www.${domain}`])];
}

export function checkDraft(
  draft: ProjectDraft,
  isDjango: boolean,
  context: FormContext,
  t: Messages['form'],
): DraftErrors {
  const errors: DraftErrors = {};
  const domain = normalizeDomain(draft.domain);
  const aliases = splitAliases(draft.aliases);
  const port = Number(draft.port);
  const stored = context.projects.find((project) => project.id === context.projectId);

  // The web proxy refuses its whole configuration when two sites share a name.
  const owner = (name: string) =>
    others(context).find((project) => servedNames(project.domain, project.aliases).includes(name));

  if (!draft.name.trim()) {
    errors.name = t.nameRequired;
  }

  if (!domain) {
    errors.domain = t.domainRequired;
  } else if (!HOSTNAME.test(domain)) {
    errors.domain = t.domainInvalid;
  } else {
    const taken = servedNames(domain, []).map(owner).find(Boolean);
    if (taken) {
      errors.domain = t.domainTaken(taken.name);
    }
  }

  const takenAlias = aliases.map(owner).find(Boolean);
  if (aliases.some((alias) => !HOSTNAME.test(alias))) {
    errors.aliases = t.domainInvalid;
  } else if (takenAlias) {
    errors.aliases = t.domainTaken(takenAlias.name);
  }

  if (!/^\d+$/.test(draft.port.trim()) || port < 1024 || port > 65535) {
    errors.port = t.portInvalid;
  } else if (context.reservedPorts.includes(port) && port !== stored?.port) {
    // A project may keep such a port, because the service it is for may never be used.
    errors.port = t.portReserved;
  }

  if (!isDjango && !draft.appModule.trim()) {
    errors.appModule = t.moduleRequired;
  }

  if (draft.runtimeMode === 'conda' && !draft.condaEnv.trim()) {
    errors.condaEnv = t.condaRequired;
  }
  if (draft.runtimeMode === 'custom' && !draft.customInterpreter.trim()) {
    errors.customInterpreter = t.interpreterRequired;
  }

  return errors;
}

/** The changed settings, written the way the controller stores them. */
export function changesOf(project: Project, draft: ProjectDraft): Partial<Project> {
  const next: Partial<Project> = {
    name: draft.name.trim(),
    domain: normalizeDomain(draft.domain),
    aliases: splitAliases(draft.aliases),
    domainMode: domainModeOf(draft),
    httpsEnabled: draft.httpsEnabled,
    debug: draft.debug,
    port: Number(draft.port),
    settingsModule: draft.settingsModule.trim(),
    appModule: draft.appModule.trim(),
    runtimeMode: draft.runtimeMode,
    condaEnv: draft.condaEnv.trim(),
    customInterpreter: draft.customInterpreter.trim(),
  };
  const current: Partial<Project> = {
    ...project,
    domainMode: project.domainMode ?? 'local_only',
    appModule: project.appModule ?? '',
    runtimeMode: project.runtimeMode ?? 'uv',
    condaEnv: project.condaEnv ?? '',
    customInterpreter: project.customInterpreter ?? '',
  };
  const changes: Partial<Project> = Object.fromEntries(
    Object.entries(next).filter(
      ([key, value]) => String(value) !== String(current[key as keyof Project]),
    ),
  );
  if (draft.redis !== draftOf(project).redis) {
    changes.cache = { ...project.cache, type: draft.redis ? 'redis' : 'none' };
  }
  return changes;
}

/** A new name is only a label; everything else reaches the project when it starts. */
export function needsRestart(changes: Partial<Project>): boolean {
  return Object.keys(changes).some((key) => key !== 'name');
}
