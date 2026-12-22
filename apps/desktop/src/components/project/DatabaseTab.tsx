import { useState } from 'react';
import { Database, Table2, TerminalSquare } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useOpeners } from '../../openers';
import Button from '../ui/Button';
import Card from '../ui/Card';
import Code from '../ui/Code';
import FormRow from '../ui/FormRow';
import type { ProjectTabProps } from './tabProps';

interface DatabaseTabProps extends ProjectTabProps {
  onOpenDatabases: (id: string) => void;
}

export default function DatabaseTab({ project, condition, onOpenDatabases }: DatabaseTabProps) {
  const { t } = useI18n();
  const open = useOpeners();
  const [busy, setBusy] = useState<'shell' | 'admin' | null>(null);
  const { database } = project;
  const running = condition.status === 'running';

  if (database.type === 'none') {
    return (
      <section className="card flex items-start gap-3.5 p-5">
        <Database size={20} strokeWidth={1.75} aria-hidden className="mt-px shrink-0 text-[var(--text-2)]" />
        <div>
          <h3 className="font-semibold">{t.database.noneTitle}</h3>
          <p className="mt-0.5 text-[var(--text-2)]">{t.database.noneText}</p>
        </div>
      </section>
    );
  }

  const run = async (kind: 'shell' | 'admin', action: () => Promise<void>) => {
    setBusy(kind);
    try {
      await action();
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card className="space-y-4">
      <FormRow label={t.database.type} plain>
        <bdi>{t.common.databaseTypes[database.type]}</bdi>
      </FormRow>
      <FormRow label={t.database.server} plain>
        <span className="-my-1 flex items-center gap-2">
          <Code>{`127.0.0.1:${database.port}`}</Code>
          <Button size="sm" variant="quiet" onClick={() => onOpenDatabases(database.type)}>
            {t.notices.openDatabases}
          </Button>
        </span>
      </FormRow>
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
    </Card>
  );
}
