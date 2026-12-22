import { useState } from 'react';
import { Database, Table2, TerminalSquare } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useOpeners } from '../../openers';
import type { ProjectService } from '../../types';
import { ownAddress, type DatabaseId } from '../../utils/addresses';
import Button from '../ui/Button';
import Card from '../ui/Card';
import Code from '../ui/Code';
import FormRow from '../ui/FormRow';
import Switch from '../ui/Switch';
import type { ProjectTabProps } from './tabProps';

interface DatabaseTabProps extends ProjectTabProps {
  onOpenDatabases: (id: string) => void;
}

type Server = Pick<ProjectService, 'address' | 'managed' | 'named'>;

/** The one of DJAMP PRO, which a project uses when its `.env` names no other. */
const ownServer = (address: string): Server => ({ address, managed: true, named: false });

interface ServerRowProps {
  id: DatabaseId;
  server: Server;
  hint?: string;
  onOpenDatabases: (id: string) => void;
}

/** Which server the project uses, and why it is that one. */
function ServerRow({ id, server: { address, managed, named }, hint, onOpenDatabases }: ServerRowProps) {
  const { t } = useI18n();
  const words = t.database;
  const reason = managed ? words.namedServer : words.otherServer(t.common.databaseTypes[id], ownAddress(id));

  return (
    <FormRow label={words.server} plain hint={named ? reason : hint}>
      <span className="-my-1 flex min-h-7 items-center gap-2">
        <Code className="min-w-0 [overflow-wrap:anywhere]">{address}</Code>
        {managed && (
          <Button size="sm" variant="quiet" onClick={() => onOpenDatabases(id)}>
            {t.notices.openDatabases}
          </Button>
        )}
      </span>
    </FormRow>
  );
}

function LoginRows({ project, condition }: Pick<ProjectTabProps, 'project' | 'condition'>) {
  const { t } = useI18n();
  const open = useOpeners();
  const [busy, setBusy] = useState<'shell' | 'admin' | null>(null);
  const { database } = project;
  const running = condition.status === 'running';

  const run = async (kind: 'shell' | 'admin', action: () => Promise<void>) => {
    setBusy(kind);
    try {
      await action();
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <FormRow label={t.database.name} plain>
        {database.name ? <Code>{database.name}</Code> : t.common.notSet}
      </FormRow>
      <FormRow label={t.database.user} plain hint={t.database.source}>
        {database.username ? <Code>{database.username}</Code> : t.common.notSet}
      </FormRow>
      <FormRow label={t.database.actions}>
        <div className="flex flex-wrap gap-2">
          <Button
            icon={TerminalSquare}
            disabled={!running || busy !== null}
            busy={busy === 'shell'}
            onClick={() => void run('shell', () => open.databaseShell(project))}
          >
            {t.general.dbShell}
          </Button>
          <Button
            icon={Table2}
            disabled={!running || busy !== null || database.type !== 'postgres'}
            busy={busy === 'admin'}
            onClick={() => void run('admin', () => open.databaseAdmin(project))}
          >
            {t.general.dbAdmin}
          </Button>
        </div>
        {(!running || database.type !== 'postgres') && (
          <p className="mt-2 text-[12px] text-[var(--text-3)]">
            {running
              ? t.database.adminPostgresOnly
              : condition.silent
                ? t.common.waitForAnswer
                : t.common.startFirst}
          </p>
        )}
      </FormRow>
    </>
  );
}

export default function DatabaseTab({ project, condition, draft, edit, onOpenDatabases }: DatabaseTabProps) {
  const { t } = useI18n();
  const words = t.database;
  const { database, services = [] } = project;
  const mysql = services.find(({ id }) => id === 'mysql');
  const redis = services.find(({ id }) => id === 'redis');
  // The `.env` can name DJAMP PRO's MySQL although the project was added without a database.
  const type = database.type === 'none' && mysql ? 'mysql' : database.type;

  return (
    <div className="space-y-4">
      {type === 'none' ? (
        <section className="card flex items-start gap-3.5 p-5">
          <Database size={20} strokeWidth={1.75} aria-hidden className="mt-px shrink-0 text-[var(--text-2)]" />
          <div>
            <h3 className="font-semibold">{words.noneTitle}</h3>
            <p className="mt-0.5 text-[var(--text-2)]">{words.noneText}</p>
          </div>
        </section>
      ) : (
        <Card className="space-y-4">
          <FormRow label={words.type} plain>
            <bdi>{t.common.databaseTypes[type]}</bdi>
          </FormRow>
          <ServerRow
            id={type}
            server={mysql ?? ownServer(`127.0.0.1:${database.port}`)}
            onOpenDatabases={onOpenDatabases}
          />
          {database.type !== 'none' && <LoginRows project={project} condition={condition} />}
        </Card>
      )}

      <Card className="space-y-4">
        {redis?.named ? (
          // Then the switch would change nothing.
          <FormRow label={words.type} plain>
            <bdi>{t.common.databaseTypes.redis}</bdi>
          </FormRow>
        ) : (
          <FormRow label={t.common.databaseTypes.redis} id="project-redis" className="items-center">
            <span className="flex items-center gap-3 py-1.5">
              <Switch id="project-redis" checked={draft.redis} onChange={(value) => edit({ redis: value })} />
              <span className="text-[var(--text-2)]">{words.redisHint}</span>
            </span>
          </FormRow>
        )}
        {(redis?.named || draft.redis) && (
          <ServerRow
            id="redis"
            server={redis ?? ownServer(ownAddress('redis'))}
            hint={words.redisAddress}
            onOpenDatabases={onOpenDatabases}
          />
        )}
      </Card>
    </div>
  );
}
