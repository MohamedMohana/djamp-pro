import type { AppSettings, CommandResult, Project, ProjectEnvironment, ProjectService } from '../types';
import { ownAddress } from '../utils/addresses';
import type { DjampApi } from './api';
import { createMockLocalServices } from './mockLocalServices';

/*
 * In-memory stand-in for the Tauri bridge, used when the UI runs in a plain
 * browser (`npm run dev` without the desktop shell).
 *
 * It copies the controller's habits, including the awkward ones, so the UI can
 * be reviewed in states that are hard to reach for real. Add `?mock=` with one
 * or more of these names, separated by commas:
 *
 *   empty              no projects yet
 *   many               a long list with long names
 *   slow               the controller needs 8 seconds to start
 *   not-found          the controller is missing from the app
 *   exited             the controller ends while starting
 *   timeout            the controller does not become healthy within 30 seconds
 *   lost               the controller goes away after 6 seconds and comes back later
 *   start-fails        every start fails with a traceback
 *   no-uv              every start fails because `uv` is missing
 *   no-conda           Conda projects do not start because `conda` is missing
 *   port-in-use        another program takes the port of a stopped project before it starts
 *   long-start         a start installs the project's packages first, for 20 seconds
 *   install-fails      a start fails because the project's packages contradict each other
 *   offline            a start fails because packages cannot be downloaded
 *   unlisted-packages  a start works, and installs packages that the project does not list
 *   unknown-modules    a start works, but leaves out modules that no known package provides
 *   uv-lock            the projects that run with uv list their packages in a uv.lock
 *   certificate-fails  a start works, but cannot create the project's certificate
 *   crashed            a running project no longer answers
 *   own-servers        the MySQL project names a MySQL and a Redis of the user in its `.env`
 *   own-server-silent  the same, but that MySQL does not answer, so the project does not start
 *   stop-fails         every stop fails
 *   proxy-down         projects run but the proxy does not
 *   ports-taken        another program holds ports 80 and 443; the second reload gets them
 *   hosts-fail         a start cannot update /etc/hosts
 *   no-helper          the DJAMP Helper is not installed; installing it works
 *   helper-fails       the DJAMP Helper is not installed; installing it fails
 *   no-ca              the root certificate is not trusted; installing it works
 *   ca-fails           the root certificate is not trusted; installing it fails
 *   no-homebrew        Homebrew is missing, and so are all databases
 *   db-none            no database is installed yet, so a PostgreSQL project does not start
 *   db-old             PostgreSQL 14 is installed, which pgvector does not support
 *   db-data            the PostgreSQL data needs a version that is not installed
 *   db-crashed         PostgreSQL ended on its own
 *   db-slow            PostgreSQL needs longer than usual to start
 *   db-port            another program uses the port of MySQL
 *   db-broken          MySQL is installed, but its program does not run
 *   db-fails           every start of a database fails
 *   db-install-fails   every installation of a database fails
 *   db-disk-full       no database fits on the disk any more
 *
 * Another program always uses port 9000.
 */

const scenarios = new Set(
  typeof window === 'undefined'
    ? []
    : (new URLSearchParams(window.location.search).get('mock') ?? '').split(','),
);
const is = (...names: string[]) => names.some((name) => scenarios.has(name));

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The host rejects with the controller's raw JSON answer, or with a plain sentence of its own. */
const refuse = (detail: string) => Promise.reject(JSON.stringify({ detail }));
const hostError = (message: string) => Promise.reject(message);

const done = (output = ''): CommandResult => ({ success: true, output, error: '' });
const failed = (error: string): CommandResult => ({ success: false, output: '', error });

const TRACEBACK = `# DJAMP PRO start
Traceback (most recent call last):
  File "/Users/dev/projects/storefront/main.py", line 4, in <module>
    from payments import router as payments_router
  File "/Users/dev/projects/storefront/payments.py", line 2, in <module>
    import stripe
ModuleNotFoundError: No module named 'stripe'`;

const NO_SERVER = `# DJAMP PRO start
Traceback (most recent call last):
  File "/Users/dev/projects/storefront/main.py", line 9, in <module>
    Base.metadata.create_all(engine)
sqlalchemy.exc.OperationalError: (pymysql.err.OperationalError) (2003, "Can't connect to MySQL server on '127.0.0.1' ([Errno 61] Connection refused)")`;

const CONFLICT = `  × No solution found when resolving dependencies:
  ╰─▶ Because django==4.2 depends on asgiref>=3.6.0,<4 and you require
      django==4.2, we can conclude that you require asgiref>=3.6.0,<4.
      And because you require asgiref==2.0, we can conclude that your
      requirements are unsatisfiable.`;

const NO_CONNECTION = `error: Failed to fetch: \`https://pypi.org/simple/django/\`
  Caused by: error sending request for url (https://pypi.org/simple/django/)
  Caused by: client error (Connect)
  Caused by: dns error: failed to lookup address information`;

function makeProject(overrides: Partial<Project>): Project {
  const path = overrides.path ?? '/Users/dev/projects/demo';
  return {
    id: crypto.randomUUID(),
    name: 'Demo Project',
    path,
    settingsModule: 'config.settings',
    domain: 'demo.test',
    aliases: [],
    port: 8001,
    pythonVersion: '3.11',
    venvPath: `${path}/.venv`,
    debug: true,
    allowedHosts: [],
    httpsEnabled: true,
    certificatePath: '',
    staticPath: 'static',
    mediaPath: 'media',
    database: { type: 'none', port: 0, name: '', username: '', password: '' },
    cache: { type: 'none', port: 6389 },
    status: 'stopped',
    environmentVars: {},
    createdAt: new Date().toISOString(),
    runtimeMode: 'uv',
    condaEnv: '',
    customInterpreter: '',
    domainMode: 'local_only',
    framework: 'django',
    appModule: '',
    ...overrides,
  };
}

/** The servers a project uses, as the controller finds them in its settings and its `.env`. */
function servicesOf({ database, cache }: Project): ProjectService[] {
  if (database.type === 'mysql' && is('own-servers', 'own-server-silent')) {
    return [
      { id: 'mysql', address: '127.0.0.1:3306', managed: false, named: true },
      { id: 'redis', address: '127.0.0.1:6379', managed: false, named: true },
    ];
  }
  const used = [database.type === 'mysql' && 'mysql', cache.type === 'redis' && 'redis'] as const;
  return used
    .filter((id): id is ProjectService['id'] => Boolean(id))
    .map((id) => ({ id, address: ownAddress(id), managed: true, named: false }));
}

function sampleProjects(): Project[] {
  if (is('empty')) {
    return [];
  }
  const samples = [
    makeProject({
      name: 'Acme Blog',
      domain: 'blog.test',
      path: '/Users/dev/projects/acme-blog',
      aliases: ['api.blog.test'],
      database: { type: 'postgres', port: 54329, name: 'acme_blog', username: 'acme', password: '' },
      environmentVars: {
        ALLOWED_HOSTS: 'blog.test,api.blog.test',
        DB_HOST: '127.0.0.1',
        DB_NAME: 'acme_blog',
        DB_PASSWORD: '********',
        DB_PORT: '54329',
        DB_USER: 'acme',
        DEBUG: 'True',
        DJANGO_SETTINGS_MODULE: 'config.settings',
        SECRET_KEY: '********',
      },
    }),
    makeProject({
      name: 'Storefront',
      domain: 'store.test',
      path: '/Users/dev/projects/storefront',
      port: 8002,
      framework: 'fastapi',
      settingsModule: '',
      appModule: 'main:app',
      database: { type: 'mysql', port: 33069, name: 'store', username: 'store', password: '' },
      environmentVars: { DATABASE_URL: '********', LOG_LEVEL: 'info' },
    }),
    makeProject({
      name: 'Intranet Portal',
      domain: 'portal.test',
      path: '/Users/dev/projects/portal',
      port: 8003,
      httpsEnabled: false,
      runtimeMode: 'conda',
      condaEnv: 'portal',
    }),
    makeProject({
      name: 'Recipe Box',
      domain: 'recipes.test',
      path: '/Users/dev/projects/recipe-box',
      port: 8004,
      framework: 'flask',
      settingsModule: '',
      appModule: 'app:app',
    }),
  ];
  if (is('many')) {
    for (let index = 1; index <= 20; index += 1) {
      samples.push(
        makeProject({
          name: `Regional Reporting Dashboard ${index}`,
          domain: `regional-reporting-dashboard-${index}.internal.test`,
          path: `/Users/dev/projects/clients/reporting/regional-reporting-dashboard-${index}`,
          port: 8010 + index,
        }),
      );
    }
  }
  return samples;
}

const LOG_LINES = [
  '"GET / HTTP/1.1" 200 12403',
  '"GET /static/app.css HTTP/1.1" 200 5210',
  '"GET /articles/ HTTP/1.1" 200 8814',
  '"POST /accounts/login/ HTTP/1.1" 302 0',
  '"GET /api/articles/?page=2 HTTP/1.1" 200 3391',
];

export function createMockApi(): DjampApi {
  const openedAt = Date.now();
  const projects = sampleProjects();
  /** Each project's server process: absent, or present and answering on its port or not. */
  const processes = new Map<string, { port: number; answers: boolean }>();
  /** Ports that other programs use. */
  const taken = new Set([9000]);
  const startedAt = new Map<string, number>();
  const failedLogs = new Map<string, string>();
  /** Projects being started, each with a token for that one start. */
  const starting = new Map<string, symbol>();
  /** The uv environments that were built, and what building them wrote into the project's log. */
  const environments = new Map<string, ProjectEnvironment>();
  const environmentLogs = new Map<string, string>();

  const settings: AppSettings = {
    caInstalled: !is('no-ca', 'ca-fails'),
    defaultPython: '3.11',
    autoStartProjects: [],
    proxyPort: 8443,
    proxyHttpPort: 8080,
    anyDomainOverrideEnabled: false,
    standardPortsEnabled: true,
    restoreOnQuit: true,
  };
  let helperInstalled = !is('no-helper', 'helper-fails');
  let rootCaTrusted = settings.caInstalled;
  let proxyRunning = false;
  let reloadsUntilPortsAreFree = is('ports-taken') ? 2 : 0;
  let standardPortsHeld = !is('ports-taken');

  if (projects.length > 0) {
    processes.set(projects[0].id, { port: projects[0].port, answers: !is('crashed') });
    startedAt.set(projects[0].id, openedAt);
    proxyRunning = !is('proxy-down');
  }
  const listFile = is('uv-lock') ? 'backend/uv.lock' : 'requirements.txt';
  if (!is('long-start', 'install-fails', 'offline', 'unlisted-packages')) {
    projects
      .filter((project) => project.runtimeMode === 'uv')
      .forEach((project) =>
        environments.set(project.id, {
          created: true,
          python: '3.12',
          source: listFile,
          packages: 31,
          added: [],
          notRecognized: is('unknown-modules') ? ['billing', 'reports_core'] : [],
        }),
      );
  }

  const find = (id: string) => {
    const project = projects.find((item) => item.id === id);
    if (!project) {
      throw JSON.stringify({ detail: 'Project not found' });
    }
    return project;
  };

  const isOpen = (port: number) =>
    taken.has(port) || [...processes.values()].some((process) => process.answers && process.port === port);

  /** Ends a project and, like the controller, whatever else answers on its port. */
  const end = ({ id, port }: Project) => {
    taken.delete(port);
    [...processes]
      .filter(([owner, process]) => owner === id || process.port === port)
      .forEach(([owner]) => processes.delete(owner));
  };

  /** Like the controller: whoever answers on the project's port, the project counts as running. */
  const status = (project: Project): Project['status'] => {
    if (starting.has(project.id)) {
      return 'starting';
    }
    if (isOpen(project.port)) {
      return 'running';
    }
    return processes.has(project.id) ? 'error' : 'stopped';
  };

  /** What every call goes through first: the host starts the controller when it is not there. */
  const controller = async () => {
    const elapsed = Date.now() - openedAt;
    if (is('not-found')) {
      await delay(400);
      return hostError(
        'controller not found; looked for /Applications/DJAMP PRO.app/Contents/Resources/controller/djamp-controller, /Applications/DJAMP PRO.app/services/controller/run_service.py',
      );
    }
    if (is('exited')) {
      await delay(1_500);
      return hostError('sidecar exited during startup (exit status: 1)');
    }
    if (is('timeout')) {
      await delay(30_000);
      return hostError('sidecar did not become healthy on time');
    }
    if (is('slow') && elapsed < 8_000) {
      await delay(8_000 - elapsed);
    }
    if (is('lost') && elapsed > 6_000 && elapsed < 20_000) {
      await delay(1_200);
      return hostError('request failed: error sending request for url (http://127.0.0.1:8765/api/projects)');
    }
    return undefined;
  };
  const localServices = createMockLocalServices({ is, delay, controller, refuse });

  /** Builds a project's uv environment the first time; later starts find it as it was. */
  const prepareEnvironment = async (project: Project): Promise<ProjectEnvironment> => {
    const note = (text: string) =>
      environmentLogs.set(project.id, `${environmentLogs.get(project.id) ?? ''}[DJAMP PRO] ${text}\n`);

    if (is('no-uv')) {
      await delay(500);
      return refuse(
        '`uv` is not installed or not in PATH, and this project runs with it. Install it with `brew install uv`, then start the project again.',
      );
    }
    const known = environments.get(project.id);
    if (known) {
      return { ...known, created: false };
    }

    const environment: ProjectEnvironment = {
      created: true,
      ...(project.condaEnv
        ? {
            python: '3.11',
            source: `conda environment ${project.condaEnv}`,
            packages: 24,
            added: ['django', 'django-environ', 'django-filter', 'djangorestframework', 'openpyxl', 'pillow'],
          }
        : {
            python: '3.12',
            source: listFile,
            packages: 31,
            added: is('unlisted-packages') ? ['pillow', 'python-dotenv'] : [],
          }),
      notRecognized: [],
    };
    note("Preparing the project's uv environment");
    await delay(600);
    note(`Created .venv with Python ${environment.python}`);
    note(
      project.condaEnv
        ? `Found all packages the code uses in ${environment.source}`
        : `Installing what ${environment.source} asks for`,
    );
    await delay(is('long-start') ? 18_000 : 1_200);
    if (is('install-fails', 'offline')) {
      const reason = is('offline') ? NO_CONNECTION : CONFLICT;
      note(`Could not install the packages in ${environment.source}:\n${reason}`);
      return refuse(`DJAMP PRO could not install the packages in ${environment.source}.\n\n${reason}`);
    }
    note(
      `Environment ready: Python ${environment.python} with ${environment.packages} packages, based on ${environment.source}.`,
    );
    environments.set(project.id, environment);
    return environment;
  };

  const standardPortsWarning = () => {
    if (!settings.standardPortsEnabled || (helperInstalled && standardPortsHeld)) {
      return '';
    }
    const reason = helperInstalled
      ? 'failed to bind 127.0.0.1:80: Address already in use (os error 48)'
      : 'DJAMP Helper is not installed/running. Install it from Settings to enable ports 80/443 without password prompts.';
    return `${reason} Use https://<domain>:${settings.proxyPort}`;
  };

  const start = async (project: Project, wanted: () => boolean) => {
    if (is('no-conda') && project.runtimeMode === 'conda') {
      await delay(500);
      return refuse('Conda runtime selected but `conda` is not in PATH');
    }
    const services = servicesOf(project);
    const needed = services.filter(({ managed }) => managed).map(({ id }) => id as string);
    for (const id of project.database.type === 'postgres' ? ['postgres', ...needed] : needed) {
      const { name, state, problem } = await localServices.startLocalService(id);
      if (state !== 'running') {
        return refuse(problem?.message ?? `${name} is not installed.`);
      }
    }
    const silent = is('own-server-silent') && services.some(({ managed }) => !managed);
    failedLogs.delete(project.id);
    const environment = project.runtimeMode === 'uv' ? await prepareEnvironment(project) : undefined;
    if (!wanted()) {
      return refuse('The project was stopped while it was starting.');
    }
    project.pythonVersion = environment?.python ?? project.pythonVersion;
    await delay(700);
    const { port } = project;
    processes.set(project.id, { port, answers: false });
    await delay(is('start-fails') ? 2_600 : 1_100);
    if (is('start-fails') || silent || !processes.has(project.id)) {
      const log = silent ? NO_SERVER : TRACEBACK;
      processes.delete(project.id);
      failedLogs.set(project.id, log);
      return refuse(`Project failed to start. Recent logs:\n${log}`);
    }
    processes.set(project.id, { port, answers: true });
    startedAt.set(project.id, Date.now());
    proxyRunning = !is('proxy-down');
    return {
      message: 'Project started',
      hosts: is('hosts-fail') ? failed('User canceled the password request.') : done(),
      proxy: is('proxy-down')
        ? failed('`caddy` was not found in PATH')
        : { ...done('Caddy reloaded'), warning: standardPortsWarning() },
      certificateWarning: !project.httpsEnabled
        ? ''
        : is('certificate-fails')
          ? 'Certificate setup failed. Check DJAMP PRO logs for details.'
          : rootCaTrusted
            ? ''
            : 'DJAMP PRO Root CA is not trusted yet. Go to Settings -> Install Root CA to enable trusted HTTPS.',
      environment,
    };
  };

  const launch = async (project: Project) => {
    if (starting.has(project.id)) {
      return { message: 'Project is already starting' };
    }
    if (is('port-in-use')) {
      taken.add(project.port);
    }
    if (processes.has(project.id) && isOpen(project.port)) {
      return { message: 'Project already running' };
    }
    processes.delete(project.id);
    if (isOpen(project.port)) {
      return {
        message: `Port ${project.port} is already in use. Stop the conflicting process or change project port.`,
      };
    }
    const token = Symbol(project.name);
    const wanted = () => starting.get(project.id) === token;
    starting.set(project.id, token);
    try {
      return await start(project, wanted);
    } finally {
      if (wanted()) {
        starting.delete(project.id);
      }
    }
  };

  const checkDomains = (project: Pick<Project, 'domain' | 'aliases' | 'domainMode'>) => {
    if (project.domainMode === 'public_override' && !settings.anyDomainOverrideEnabled) {
      return 'Public-domain overrides are disabled. Enable Settings -> Allow Public-Domain Overrides first.';
    }
    for (const domain of [project.domain, ...project.aliases]) {
      if (!domain) {
        return 'Domain is empty';
      }
      if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(domain)) {
        return "Invalid domain (only letters, numbers, '-' and '.' are allowed)";
      }
      if (!/(^|\.)(test|localhost)$/i.test(domain) && project.domainMode !== 'public_override') {
        return "This domain looks like a real/public domain. Use a .test domain, or switch Domain Mode to 'Public-domain override' and enable it in Settings.";
      }
    }
    return null;
  };

  const requireRunning = async (id: string, output: string) => {
    await delay(1_200);
    if (is('start-fails')) {
      return failed(TRACEBACK);
    }
    find(id);
    return done(output);
  };

  return {
    getProjects: async () => {
      await controller();
      await delay(200);
      return projects.map((project) => ({ ...project, status: status(project), services: servicesOf(project) }));
    },
    addProject: async (project) => {
      await delay(500);
      if (projects.some((item) => item.path === project.path)) {
        return refuse('Project path already registered');
      }
      if (!project.path.startsWith('/')) {
        return refuse('Project path must be an absolute path');
      }
      const problem = checkDomains(project);
      if (problem) {
        return refuse(problem);
      }
      projects.push(makeProject({ ...project, status: 'stopped' }));
    },
    updateProject: async (id, updates) => {
      await delay(300);
      const project = find(id);
      const problem = checkDomains({ ...project, ...updates });
      if (problem) {
        return refuse(problem);
      }
      Object.assign(project, updates);
    },
    deleteProject: async (id) => {
      await delay(400);
      projects.splice(projects.indexOf(find(id)), 1);
      processes.delete(id);
      starting.delete(id);
    },
    startProject: async (id) => launch(find(id)),
    stopProject: async (id) => {
      const project = find(id);
      if (is('stop-fails')) {
        await delay(900);
        return hostError('request failed: error sending request for url');
      }
      starting.delete(id);
      await delay(900);
      end(project);
    },
    restartProject: async (id) => {
      end(find(id));
      await delay(600);
      await launch(find(id));
    },
    runMigrate: (id) => requireRunning(id, 'Operations to perform:\n  Apply all migrations: OK'),
    runCollectstatic: (id) => requireRunning(id, '128 static files copied.'),
    runCreateSuperuser: (id) => requireRunning(id, ''),
    runTests: (id) => requireRunning(id, ''),
    openShell: () => delay(300),
    openDatabaseShell: () => delay(300),
    openVSCode: () => delay(300),
    openInBrowser: () => delay(150),
    getSettings: async () => {
      await controller();
      await delay(150);
      return { ...settings };
    },
    getProxyStatus: async () => {
      await controller();
      await delay(120);
      const standard = proxyRunning && helperInstalled && settings.standardPortsEnabled && standardPortsHeld;
      return {
        proxyHttpPort: settings.proxyHttpPort,
        proxyPort: settings.proxyPort,
        standardPortsEnabled: settings.standardPortsEnabled,
        standardHttpActive: standard,
        standardHttpsActive: standard,
        proxyHttpActive: proxyRunning,
        proxyHttpsActive: proxyRunning,
      };
    },
    reloadProxy: async () => {
      await delay(900);
      if (is('proxy-down')) {
        return failed('`caddy` was not found in PATH');
      }
      proxyRunning = true;
      reloadsUntilPortsAreFree -= 1;
      standardPortsHeld = reloadsUntilPortsAreFree <= 0;
      return done('Caddy reloaded');
    },
    disableStandardPorts: async () => {
      await delay(500);
      standardPortsHeld = false;
      if (helperInstalled) {
        settings.standardPortsEnabled = false;
      }
      return done();
    },
    getHelperStatus: async () => {
      await controller();
      await delay(150);
      const standard = proxyRunning && helperInstalled && settings.standardPortsEnabled && standardPortsHeld;
      return {
        installed: helperInstalled,
        running: helperInstalled,
        socketPath: '/var/run/djamp-pro/helper.sock',
        label: 'com.djamppro.helper',
        standardHttpActive: standard,
        standardHttpsActive: standard,
        bundledHelperPath: null,
      };
    },
    installHelper: async () => {
      await delay(1_800);
      if (is('helper-fails')) {
        return failed(
          'Helper Cargo.toml not found: /Applications/DJAMP PRO.app/Contents/Resources/services/priv-helper/Cargo.toml',
        );
      }
      helperInstalled = true;
      return done();
    },
    uninstallHelper: async () => {
      await delay(900);
      helperInstalled = false;
      return done();
    },
    updateSettings: async (updates) => {
      await delay(250);
      Object.assign(settings, updates);
    },
    addDomain: () => delay(200),
    removeDomain: () => delay(200),
    syncHosts: async () => {
      await delay(600);
      return is('hosts-fail') ? failed('User canceled the password request.') : done('Hosts file updated');
    },
    clearHosts: async () => {
      await delay(600);
      return done('Hosts file cleared');
    },
    generateCertificate: async (domain) => {
      await delay(900);
      return certificate(domain);
    },
    checkCertificateStatus: async (domain) => {
      await delay(300);
      return certificate(domain);
    },
    installRootCA: async () => {
      await delay(1_400);
      if (is('ca-fails')) {
        return refuse('User canceled the administrator password request.');
      }
      rootCaTrusted = true;
    },
    uninstallRootCA: async () => {
      await delay(900);
      rootCaTrusted = false;
      return done();
    },
    checkRootCAStatus: async () => {
      await controller();
      await delay(250);
      return { installed: rootCaTrusted, valid: rootCaTrusted };
    },
    startDatabase: () => delay(700),
    stopDatabase: () => delay(500),
    testDatabaseConnection: async () => {
      await delay(600);
      return done('accepting connections');
    },
    getDatabaseAdminUrl: async (id) => ({ url: `http://127.0.0.1:8765/api/databases/${find(id).id}/admin?key=mock` }),
    ...localServices,
    getLogs: async (id, source) => {
      await delay(180);
      const project = find(id);
      if (source === 'proxy') {
        return proxyRunning ? '{"level":"info","logger":"http.log.access","msg":"handled request","status":200}\n'.repeat(6) : '';
      }
      if (source === 'database') {
        return project.database.type === 'postgres' && startedAt.has(id)
          ? 'LOG:  database system was shut down\nLOG:  database system is ready to accept connections\n'
          : '';
      }
      const failedLog = failedLogs.get(id);
      if (failedLog) {
        return failedLog;
      }
      const environmentLog = environmentLogs.get(id) ?? '';
      const since = startedAt.get(id);
      if (!since) {
        return environmentLog;
      }
      const count = 6 + Math.min(Math.floor((Date.now() - since) / 4_000), 200);
      const lines = Array.from({ length: count }, (_, index) => {
        const time = new Date(since + index * 4_000).toTimeString().slice(0, 8);
        return `[${time}] ${LOG_LINES[index % LOG_LINES.length]}`;
      });
      return [
        `${environmentLog}Watching for file changes with StatReloader`,
        'System check identified no issues (0 silenced).',
        ...lines,
      ].join('\n');
    },
    detectProject: async (path) => {
      const lower = path.toLowerCase();
      await delay(lower.includes('endless') ? 20_000 : 900);
      if (lower.includes('empty') || lower.includes('nothing')) {
        return { found: false, framework: '', settingsModules: [], appModules: [] };
      }
      if (lower.includes('fastapi') || lower.includes('api')) {
        return { found: true, framework: 'fastapi', settingsModules: [], appModules: ['main:app', 'backend.api:app'] };
      }
      if (lower.includes('flask')) {
        return { found: true, framework: 'flask', settingsModules: [], appModules: ['app:app'] };
      }
      return {
        found: true,
        framework: 'django',
        managePyPath: `${path}/manage.py`,
        settingsModules: ['config.settings', 'config.settings.local'],
        appModules: [],
      };
    },
    createVenv: () => delay(1_500),
    installDependencies: async () => {
      await delay(2_000);
      return done();
    },
  };
}

function certificate(domain: string) {
  return {
    domain,
    certificatePath: `~/certs/${domain}.crt`,
    keyPath: `~/certs/${domain}.key`,
    expiresAt: new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString(),
    isValid: true,
  };
}
