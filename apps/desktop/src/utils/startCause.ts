import type { Messages } from '../i18n';
import type { ProjectService } from '../types';
import { ownAddress, type DatabaseId } from './addresses';

export interface StartCause {
  text: string;
  /**
   * What to change. `python` is for a project that needs another Python than the
   * one it was told to use, `uv` and `packages` are for one that uv could not help.
   */
  fix?: 'module' | 'domain' | 'uv' | 'packages' | 'python' | 'env';
  /** The one to look at on the Databases page. */
  database?: DatabaseId;
}

/** Messages in which the technical part names the cause: log lines, or what uv or a database said. */
const TELLING_DETAILS =
  /Recent logs|Traceback|^DJAMP PRO could not|(PostgreSQL|MySQL|Redis)(?! is not installed)|^psql: /;

export const detailsSayMore = (message: string) => TELLING_DETAILS.test(message);

const DATABASES = { PostgreSQL: 'postgres', MySQL: 'mysql', Redis: 'redis' } as const;

/** What a project writes into its log when its server does not answer. */
const NO_ANSWER = {
  mysql: { name: 'MySQL', log: /Can't connect to .*server|Unknown .*server host/ },
  redis: { name: 'Redis', log: /redis\.exceptions\.ConnectionError|Error \S+ connecting to / },
};

/** A database that did not start, or that the project could not reach. */
function explainDatabase(
  message: string,
  services: ProjectService[],
  causes: Messages['notices']['startCauses'],
): StartCause | undefined {
  if (/Recent logs/.test(message)) {
    // DJAMP PRO's own answered before the project started.
    const silent = services.find(({ id, managed }) => !managed && NO_ANSWER[id].log.test(message));
    return (
      silent && {
        text: causes.serverSilent(NO_ANSWER[silent.id].name, silent.address, ownAddress(silent.id)),
        fix: 'env',
      }
    );
  }
  const name = (/PostgreSQL|MySQL|Redis/.exec(message)?.[0] ??
    (/^Postgres tools|^psql: /.test(message) ? 'PostgreSQL' : undefined)) as keyof typeof DATABASES | undefined;
  if (!name) {
    return undefined;
  }
  if (/ is not ready for this project/.test(message)) {
    return { text: causes.databaseNotReady(name), fix: 'env' };
  }
  const missing = /^\w+ is not installed|^Postgres tools/.test(message);
  return {
    text: missing ? causes.databaseMissing(name) : causes.databaseFailed(name),
    database: DATABASES[name],
  };
}

/** Puts a failed start into words. The controller's own message stays available below. */
export function explainStart(
  message: string,
  usesUv: boolean,
  services: ProjectService[],
  t: Messages['notices'],
): StartCause {
  const missing = /ModuleNotFoundError: No module named '([^'.]+)|^'([^']+)' is not installed/.exec(message);
  const causes = t.startCauses;

  if (/`uv` is not installed/.test(message)) return { text: causes.uv, fix: 'uv' };
  if (/^DJAMP PRO could not/.test(message)) {
    const offline = /Failed to (fetch|download)|error sending request|dns error/i.test(message);
    return offline ? { text: causes.offline } : { text: causes.environment, fix: 'packages' };
  }
  const database = explainDatabase(message, services, causes);
  if (database) return database;
  if (/conda/i.test(message) && !/Recent logs/.test(message)) return { text: causes.conda, fix: 'python' };
  if (/^(Custom (interpreter|runtime)|No Python interpreter)/.test(message)) {
    return { text: causes.interpreter, fix: 'python' };
  }
  if (/manage\.py not found/.test(message)) return { text: causes.managePy };
  if (/appModule/.test(message)) return { text: causes.appModule, fix: 'module' };
  if (missing) {
    const name = missing[1] ?? missing[2];
    return usesUv ? { text: causes.package(name) } : { text: causes.packageElsewhere(name), fix: 'python' };
  }
  if (/Address already in use|port is already in use/i.test(message)) return { text: causes.port };
  if (/domain/i.test(message) && !/Recent logs/.test(message)) return { text: causes.domain, fix: 'domain' };
  if (/^request failed/.test(message)) return { text: causes.noAnswer };
  return { text: causes.other };
}
