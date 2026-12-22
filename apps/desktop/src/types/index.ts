export type Framework = 'django' | 'fastapi' | 'flask' | 'asgi' | 'wsgi';

export interface Project {
  id: string;
  name: string;
  path: string;
  framework?: Framework;
  settingsModule: string;
  appModule?: string;
  domain: string;
  aliases: string[];
  port: number;
  pythonVersion: string;
  venvPath: string;
  debug: boolean;
  allowedHosts: string[];
  httpsEnabled: boolean;
  certificatePath: string;
  staticPath: string;
  mediaPath: string;
  database: DatabaseConfig;
  cache: CacheConfig;
  /** The controller works these out, so a project that is being added has none. */
  services?: ProjectService[];
  status: ProjectStatus;
  environmentVars: Record<string, string>;
  createdAt: string;
  runtimeMode?: 'uv' | 'conda' | 'system' | 'custom';
  condaEnv?: string;
  customInterpreter?: string;
  domainMode?: 'local_only' | 'public_override';
}

export type ProjectStatus = 'stopped' | 'starting' | 'running' | 'stopping' | 'error';

/** What a project's uv environment holds, as the answer to a start reports it. */
export interface ProjectEnvironment {
  /** Whether this start built the environment or changed it. */
  created: boolean;
  python: string;
  /** A file of the project, an environment it ran in before, or "code". Empty in some older records. */
  source: string;
  packages: number;
  /** Packages the project needs but does not declare. */
  added: string[];
  /** Modules that were not installed, because no known package provides them. */
  notRecognized: string[];
}

export interface DatabaseConfig {
  type: 'postgres' | 'mysql' | 'none';
  port: number;
  name: string;
  username: string;
  password: string;
}

export interface CacheConfig {
  type: 'redis' | 'none';
  port: number;
}

/** A MySQL or Redis server that a project uses. */
export interface ProjectService {
  id: 'mysql' | 'redis';
  /** Host and port, or the path of a socket. */
  address: string;
  /** Whether it is the one of DJAMP PRO, which starts with the project. */
  managed: boolean;
  /** Whether the project's `.env` names it. */
  named: boolean;
}

export type LocalServiceState =
  | 'not_installed'
  | 'installing'
  | 'stopped'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'error';

/** Something the user has to know. The window puts it into words by its `code`. */
export interface LocalServiceProblem {
  code: string;
  /** The same in English, for codes this window does not know. */
  message: string;
  params: Record<string, unknown>;
}

export interface LocalServiceFeature {
  id: string;
  name: string;
  available: boolean;
  version: string;
}

export interface LocalServiceVersion {
  /** The version line, such as "18" for every PostgreSQL 18.x. */
  series: string;
  /** Empty for a version that is no longer installed but left data behind. */
  version: string;
  installed: boolean;
  hasData: boolean;
  selected: boolean;
  features: LocalServiceFeature[];
}

export interface LocalServiceInstall {
  running: boolean;
  /** How far a running install is, otherwise empty. */
  step: '' | 'waiting' | 'preparing' | 'downloading' | 'installing' | 'cancelling';
  downloadedMegabytes: number;
  problem: LocalServiceProblem | null;
  /** What is missing, by its Homebrew names. */
  formulas: string[];
  /** The command that does the same in Terminal, if there is one. */
  command: string;
  downloadMegabytes: number;
  diskMegabytes: number;
}

/** A database, or a similar server, that DJAMP PRO runs for all projects. */
export interface LocalService {
  id: string;
  name: string;
  kind: 'database' | 'cache' | 'vector' | 'search';
  state: LocalServiceState;
  problem: LocalServiceProblem | null;
  startOnLaunch: boolean;
  /** The version that runs or starts next. Empty while none is installed. */
  version: string;
  versions: LocalServiceVersion[];
  features: LocalServiceFeature[];
  port: number;
  pid: number | null;
  dataFolder: string;
  dataFolderExists: boolean;
  logPath: string;
  connection: {
    host: string;
    port: number;
    user: string;
    password: string;
    database: string;
    url: string;
    python: string;
  };
  /** The web page to look at its data, if it has one. */
  consoleUrl: string | null;
  install: LocalServiceInstall;
}

export interface LocalServicesOverview {
  services: LocalService[];
  homebrew: { installed: boolean; url: string };
}

export interface AppSettings {
  caInstalled: boolean;
  defaultPython: string;
  autoStartProjects: string[];
  proxyPort: number;
  proxyHttpPort: number;
  anyDomainOverrideEnabled: boolean;
  standardPortsEnabled: boolean;
  restoreOnQuit: boolean;
}

export interface ProxyStatus {
  proxyHttpPort: number;
  proxyPort: number;
  standardPortsEnabled: boolean;
  standardHttpActive: boolean;
  standardHttpsActive: boolean;
  proxyHttpActive: boolean;
  proxyHttpsActive: boolean;
}

export interface CertificateInfo {
  domain: string;
  certificatePath: string;
  keyPath: string;
  expiresAt: string;
  isValid: boolean;
}

export interface LogEntry {
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'debug';
  source: 'django' | 'proxy' | 'database' | 'system';
  message: string;
  projectId?: string;
}

export interface CommandResult {
  success: boolean;
  output: string;
  error?: string;
  warning?: string;
}

export interface DetectionResult {
  found: boolean;
  framework?: Framework | '';
  managePyPath?: string;
  settingsModules?: string[];
  appModules?: string[];
}

export interface HelperStatus {
  installed: boolean;
  running: boolean;
  socketPath: string;
  label: string;
  standardHttpActive: boolean;
  standardHttpsActive: boolean;
  /** The helper inside this app that Install Helper uses; null when running from a checkout. */
  bundledHelperPath: string | null;
}
