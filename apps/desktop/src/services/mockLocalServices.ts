import type { LocalService, LocalServiceProblem, LocalServiceVersion } from '../types';
import type { DjampApi } from './api';

/* The databases of the in-memory stand-in; its scenarios are listed in mock.ts. */

type MockLocalServices = Pick<
  DjampApi,
  | 'getLocalServices'
  | 'startAllLocalServices'
  | 'stopAllLocalServices'
  | 'startLocalService'
  | 'stopLocalService'
  | 'updateLocalService'
  | 'installLocalService'
  | 'cancelLocalServiceInstall'
  | 'getLocalServiceLog'
>;

interface Tools {
  is: (...names: string[]) => boolean;
  delay: (ms: number) => Promise<void>;
  /** What every call goes through first. */
  controller: () => Promise<unknown>;
  refuse: (detail: string) => Promise<never>;
}

const DATA = '/Users/dev/Library/Application Support/DJAMP PRO';

const problem = (code: string, message: string, params: Record<string, unknown> = {}): LocalServiceProblem => ({
  code,
  message,
  params,
});

const pgvector = (version: string) => ({
  id: 'pgvector',
  name: 'pgvector',
  available: version !== '',
  version,
});

function version(text: string, details: Partial<LocalServiceVersion> = {}): LocalServiceVersion {
  return {
    series: text.split('.')[0],
    version: text,
    installed: true,
    hasData: false,
    selected: false,
    features: [],
    ...details,
  };
}

type Definition = Pick<LocalService, 'id' | 'name' | 'kind' | 'port'> & {
  formulas: string[];
  own?: boolean;
  /** Megabytes to download and on the disk. */
  size: [number, number];
  latest: LocalServiceVersion;
  user?: string;
  database?: string;
  scheme: string;
  python: (url: string) => string;
  console?: string;
};

const DEFINITIONS: Definition[] = [
  {
    id: 'postgres',
    name: 'PostgreSQL',
    kind: 'database',
    port: 54329,
    formulas: ['postgresql@18', 'pgvector'],
    size: [80, 250],
    latest: version('18.7', { features: [pgvector('1.0.0')] }),
    user: 'dev',
    database: 'postgres',
    scheme: 'postgresql',
    python: (url) => `import psycopg\n\nconnection = psycopg.connect("${url}")`,
  },
  {
    id: 'mysql',
    name: 'MySQL',
    kind: 'database',
    port: 33069,
    formulas: ['mysql@8.4'],
    size: [135, 460],
    latest: version('8.4.13', { series: '8.4' }),
    user: 'root',
    scheme: 'mysql',
    python: () =>
      'import MySQLdb\n\nconnection = MySQLdb.connect(host="127.0.0.1", port=33069, user="root")',
  },
  {
    id: 'redis',
    name: 'Redis',
    kind: 'cache',
    port: 6389,
    formulas: ['redis'],
    size: [25, 60],
    latest: version('8.12.2', {
      features: ['search', 'json', 'timeseries', 'bloom'].map((id) => ({
        id,
        name: id,
        available: true,
        version: '',
      })),
    }),
    database: '0',
    scheme: 'redis',
    python: (url) => `import redis\n\nclient = redis.Redis.from_url("${url}")`,
  },
  {
    id: 'qdrant',
    name: 'Qdrant',
    kind: 'vector',
    port: 6343,
    formulas: ['mohamedmohana/djamp/qdrant'],
    own: true,
    size: [40, 95],
    latest: version('1.21.0'),
    scheme: 'http',
    python: (url) =>
      `from qdrant_client import QdrantClient\n\nclient = QdrantClient(url="${url}", grpc_port=6344)`,
    console: '/dashboard',
  },
  {
    id: 'chroma',
    name: 'Chroma',
    kind: 'vector',
    port: 18000,
    formulas: ['mohamedmohana/djamp/chromadb'],
    own: true,
    size: [60, 60],
    latest: version('1.4.4'),
    scheme: 'http',
    python: () => 'import chromadb\n\nclient = chromadb.HttpClient(host="127.0.0.1", port=18000)',
  },
  {
    id: 'opensearch',
    name: 'OpenSearch',
    kind: 'search',
    port: 9210,
    formulas: ['opensearch'],
    size: [450, 840],
    latest: version('3.10.1', {
      features: [{ id: 'knn', name: 'Vector search', available: false, version: '' }],
    }),
    scheme: 'http',
    python: (url) => `from opensearchpy import OpenSearch\n\nclient = OpenSearch("${url}")`,
  },
];

const LOGS: Record<string, string> = {
  postgres: `LOG:  starting PostgreSQL 18.7 (Homebrew) on aarch64-apple-darwin
LOG:  listening on IPv4 address "127.0.0.1", port 54329
LOG:  database system was shut down
LOG:  database system is ready to accept connections`,
  mysql: `[System] [MY-010116] [Server] mysqld (mysqld 8.4.13) starting as process 5120
[System] [MY-013576] [InnoDB] InnoDB initialization has started.
[System] [MY-010931] [Server] mysqld: ready for connections. Version: '8.4.13'  port: 33069`,
  redis: `* Redis version=8.12.2, bits=64, modified=0, just started
* Running mode=standalone, port=6389.
* Ready to accept connections tcp`,
};

/** Problems that a start finds again, however often it is tried. */
const LASTING = ['port_in_use', 'program_broken', 'data_version'];

const NO_SPACE = `FATAL:  could not write lock file "postmaster.pid": No space left on device`;

function newService(definition: Definition, installed: LocalServiceVersion[]): LocalService {
  const { id, name, kind, port, user = '', database = '', own, formulas, size } = definition;
  const address = `127.0.0.1:${port}`;
  const url = `${definition.scheme}://${user && `${user}@`}${address}${
    database ? `/${database}` : id === 'mysql' ? '/' : ''
  }`;
  const [current] = installed;
  return {
    id,
    name,
    kind,
    port,
    state: current ? 'stopped' : 'not_installed',
    problem: null,
    startOnLaunch: false,
    version: current?.version ?? '',
    versions: installed.map((item, index) => ({ ...item, selected: index === 0 })),
    features: current?.features ?? [],
    pid: null,
    dataFolder: `${DATA}/services/${id}`,
    dataFolderExists: Boolean(current),
    logPath: `${DATA}/logs/database/${id}.log`,
    connection: { host: '127.0.0.1', port, user, password: '', database, url, python: definition.python(url) },
    consoleUrl: current && definition.console ? url + definition.console : null,
    install: {
      running: false,
      step: '',
      downloadedMegabytes: 0,
      problem: null,
      formulas: current ? [] : formulas,
      command: current || own ? '' : `brew install ${formulas.join(' ')}`,
      downloadMegabytes: size[0],
      diskMegabytes: size[1],
    },
  };
}

function sampleServices(is: Tools['is']): LocalService[] {
  const nothing = is('no-homebrew', 'db-none');
  const old = version('14.24', { hasData: true, features: [pgvector('')] });

  const services = DEFINITIONS.map((definition) => {
    const { id, latest } = definition;
    if (nothing || id === 'chroma' || id === 'opensearch') {
      return newService(definition, []);
    }
    if (id !== 'postgres') {
      return newService(definition, [latest]);
    }
    if (is('db-old')) {
      const service = newService(definition, [old]);
      const { formulas, size } = definition;
      const command = `brew install ${formulas.join(' ')}`;
      service.install = { ...service.install, formulas, command, downloadMegabytes: size[0], diskMegabytes: size[1] };
      return service;
    }
    return newService(definition, [{ ...latest, hasData: true }, old]);
  });

  const [postgres, mysql, redis, qdrant] = services;
  if (nothing) {
    return services;
  }
  postgres.startOnLaunch = true;
  [postgres, redis, qdrant].forEach((service, index) => {
    service.state = 'running';
    service.pid = 4_210 + index;
  });

  if (is('db-data')) {
    postgres.state = 'error';
    postgres.pid = null;
    postgres.version = '';
    postgres.versions = [
      { ...DEFINITIONS[0].latest },
      { ...old, version: '', installed: false, features: [] },
    ];
    postgres.features = [];
    postgres.problem = problem(
      'data_version',
      'The data folder was created by PostgreSQL 14, which is not installed. Installed: 18.',
      { version: '14', installed: ['18'], folder: postgres.dataFolder },
    );
  }
  if (is('db-crashed')) {
    postgres.state = 'error';
    postgres.pid = null;
    postgres.problem = problem('stopped_unexpectedly', `PostgreSQL stopped unexpectedly. ${NO_SPACE}`, {
      detail: NO_SPACE,
    });
  }
  if (is('db-slow')) {
    postgres.state = 'starting';
    postgres.problem = problem('start_timeout', 'PostgreSQL has not answered yet. It is still starting.', {
      seconds: 60,
    });
  }
  if (is('db-port')) {
    mysql.state = 'error';
    mysql.problem = problem('port_in_use', 'MySQL needs port 33069, which is used by mysqld (PID 812).', {
      port: 33069,
      process: 'mysqld',
      pid: 812,
    });
  }
  if (is('db-broken')) {
    const detail = 'dyld: Library not loaded: /opt/homebrew/opt/icu4c@76/lib/libicuuc.76.dylib';
    mysql.state = 'error';
    mysql.problem = problem('program_broken', `MySQL 8.4.13 is installed but does not run: ${detail}`, {
      formula: 'mysql@8.4',
      detail,
    });
  }
  return services;
}

export function createMockLocalServices({ is, delay, controller, refuse }: Tools): MockLocalServices {
  const services = sampleServices(is);
  const homebrew = { installed: !is('no-homebrew'), url: 'https://brew.sh' };
  const installLogs = new Map<string, string>();
  /** The install whose turn it is, and the ones that wait for it. */
  let queue: Promise<void> = Promise.resolve();
  let nextPid = 5_120;

  const find = (id: string) => {
    const service = services.find((item) => item.id === id);
    if (!service) {
      throw JSON.stringify({ detail: 'Unknown service' });
    }
    return service;
  };
  const definitionOf = ({ id }: LocalService) => DEFINITIONS.find((item) => item.id === id) as Definition;
  const answer = <T>(value: T): T => structuredClone(value);
  const overview = () => answer({ services, homebrew });

  const start = async (service: LocalService) => {
    const lasting = LASTING.includes(service.problem?.code ?? '');
    if (lasting || !['stopped', 'error'].includes(service.state)) {
      await delay(300);
      return;
    }
    service.state = 'starting';
    service.problem = null;
    await delay(service.id === 'mysql' ? 2_600 : 900);
    if (is('db-fails')) {
      service.state = 'error';
      service.problem = problem('start_failed', `${service.name} stopped while it was starting. ${NO_SPACE}`, {
        detail: NO_SPACE,
      });
      return;
    }
    service.state = 'running';
    service.dataFolderExists = true;
    service.pid = nextPid;
    nextPid += 1;
  };

  const stop = async (service: LocalService) => {
    if (service.state !== 'running' && service.problem?.code !== 'start_timeout') {
      return;
    }
    service.state = 'stopping';
    service.problem = null;
    await delay(700);
    service.state = 'stopped';
    service.pid = null;
  };

  const select = (service: LocalService, series: string) => {
    service.versions = service.versions.map((item) => ({ ...item, selected: item.series === series }));
    const selected = service.versions.find((item) => item.selected);
    service.version = selected?.version ?? '';
    service.features = selected?.features ?? [];
    service.dataFolderExists = Boolean(selected?.hasData);
    service.dataFolder = `${DATA}/services/${service.id}${selected?.hasData === false ? `-${series}` : ''}`;
    service.state = 'stopped';
    service.problem = null;
  };

  /** Installs a service in the steps that Homebrew takes. */
  const install = async (service: LocalService) => {
    const { install: job } = service;
    const { latest, console: consolePath } = definitionOf(service);
    const names = job.formulas.join(' ');
    const isNew = service.versions.length === 0;
    const print = (line: string) =>
      installLogs.set(service.id, `${installLogs.get(service.id) ?? ''}${line}\n`);
    const cancelled = () => job.step === 'cancelling';
    const end = (failure: LocalServiceProblem | null) => {
      Object.assign(job, { running: false, step: '', downloadedMegabytes: 0, problem: failure });
      if (isNew) {
        service.state = failure || cancelled() || job.formulas.length > 0 ? 'not_installed' : 'stopped';
      }
    };

    installLogs.set(service.id, '');
    job.step = 'preparing';
    print(`$ brew install ${names}`);
    await delay(1_500);
    if (!cancelled()) {
      job.step = 'downloading';
      print(`==> Fetching downloads for: ${names}`);
    }
    while (!cancelled() && job.downloadedMegabytes < job.downloadMegabytes) {
      await delay(400);
      job.downloadedMegabytes = Math.min(
        job.downloadedMegabytes + Math.ceil(job.downloadMegabytes / 14),
        job.downloadMegabytes,
      );
    }
    if (cancelled()) {
      await delay(500);
      end(null);
      return;
    }
    if (is('db-install-fails')) {
      const detail = `Error: Failed to download resource "${job.formulas[0]} (${latest.version})"\nDownload failed: Operation timed out`;
      print(detail);
      end(problem('install_failed', `Homebrew could not install ${names}: ${detail}`, { formulas: names, detail }));
      return;
    }
    job.step = 'installing';
    print(`==> Pouring ${job.formulas[0]}--${latest.version}.arm64_tahoe.bottle.tar.gz`);
    await delay(2_500);
    if (cancelled()) {
      end(null);
      return;
    }
    print(`==> Summary\n/opt/homebrew/Cellar/${job.formulas[0]}/${latest.version}`);
    job.formulas = [];
    job.command = '';
    service.versions = [{ ...latest, selected: isNew }, ...service.versions];
    if (isNew) {
      service.version = latest.version;
      service.features = latest.features;
      service.consoleUrl = consolePath ? service.connection.url + consolePath : null;
    }
    end(null);
  };

  return {
    getLocalServices: async () => {
      await controller();
      await delay(120);
      return overview();
    },
    startAllLocalServices: async () => {
      await Promise.all(services.filter((item) => item.versions.length > 0).map(start));
      return overview();
    },
    stopAllLocalServices: async () => {
      await Promise.all(services.map(stop));
      return overview();
    },
    startLocalService: async (id) => {
      await start(find(id));
      return answer(find(id));
    },
    stopLocalService: async (id) => {
      await stop(find(id));
      return answer(find(id));
    },
    updateLocalService: async (id, changes) => {
      await delay(200);
      const service = find(id);
      if (changes.version !== undefined && service.state === 'running') {
        return refuse('Stop the service before you change its version');
      }
      if (changes.version !== undefined) {
        select(service, changes.version);
      }
      service.startOnLaunch = changes.startOnLaunch ?? service.startOnLaunch;
      return answer(service);
    },
    installLocalService: async (id) => {
      await delay(200);
      const service = find(id);
      const { install: job } = service;
      const needed = job.downloadMegabytes + job.diskMegabytes;
      if (!homebrew.installed) {
        job.problem = problem('homebrew_missing', `Homebrew is not installed. Get it from ${homebrew.url}.`, {
          url: homebrew.url,
        });
      } else if (is('db-disk-full')) {
        const free = Math.round(needed / 3);
        job.problem = problem(
          'disk_full',
          `${service.name} needs about ${needed} MB, but only ${free} MB are free on this Mac.`,
          { needed, free },
        );
      } else if (!job.running) {
        Object.assign(job, { running: true, step: 'waiting', problem: null });
        if (service.versions.length === 0) {
          service.state = 'installing';
        }
        queue = queue.then(() => (job.running ? install(service) : undefined));
      }
      return answer(service);
    },
    cancelLocalServiceInstall: async (id) => {
      await delay(150);
      const service = find(id);
      if (service.install.step === 'waiting') {
        Object.assign(service.install, { running: false, step: '' });
        service.state = service.versions.length > 0 ? service.state : 'not_installed';
      } else if (service.install.running) {
        service.install.step = 'cancelling';
      }
    },
    getLocalServiceLog: async (id, source) => {
      await delay(120);
      const service = find(id);
      if (source === 'install') {
        return installLogs.get(id) ?? '';
      }
      if (service.problem?.params.detail) {
        return `${LOGS[id] ?? ''}\n${String(service.problem.params.detail)}\n`;
      }
      const { name, version: running, port, dataFolderExists } = service;
      return dataFolderExists ? (LOGS[id] ?? `${name} ${running} is listening on port ${port}`) : '';
    },
  };
}
