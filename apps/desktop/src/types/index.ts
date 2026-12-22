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
  /** A file of the project, an environment it ran in before, or "code". */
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
