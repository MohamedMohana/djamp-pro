import type { Messages } from '../../i18n';
import { isInstalled } from '../../state/localServices';
import type { LocalService } from '../../types';

/** What an installation would add: the service itself, or what its installed version lacks. */
export function missingPart(service: LocalService, t: Messages['databases']): string {
  if (!isInstalled(service)) {
    return service.name;
  }
  const [, newer] = /^postgresql@(\d+)$/.exec(service.install.formulas[0] ?? '') ?? [];
  return newer ? t.postgresWithPgvector(newer) : t.features.pgvector;
}
