import { useCallback, useState } from 'react';
import { useI18n } from '../../i18n';
import { api } from '../../services/api';
import type { Project } from '../../types';
import LogView from '../ui/LogView';
import Segmented from '../ui/Segmented';

type LogSource = Parameters<typeof api.getLogs>[1];

const SOURCES: LogSource[] = ['django', 'proxy', 'database'];

export default function LogsTab({ project: { id } }: { project: Project }) {
  const { t } = useI18n();
  const [source, setSource] = useState<LogSource>('django');
  const load = useCallback(() => api.getLogs(id, source), [id, source]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mb-3">
        <Segmented
          label={t.logs.sourceLabel}
          options={SOURCES.map((value) => ({ value, label: t.logs.sources[value] }))}
          value={source}
          onChange={setSource}
        />
      </div>
      <LogView
        key={`${id}:${source}`}
        load={load}
        label={t.logs.sources[source]}
        empty={{ django: t.logs.empty, proxy: t.logs.emptyProxy, database: t.logs.emptyDatabase }[source]}
      />
    </div>
  );
}
