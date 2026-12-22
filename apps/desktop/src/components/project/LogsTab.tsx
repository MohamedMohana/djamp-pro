import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown } from 'lucide-react';
import { useI18n } from '../../i18n';
import { api } from '../../services/api';
import { createPoller } from '../../state/poller';
import type { Project } from '../../types';
import { cn } from '../../utils';
import Button from '../ui/Button';
import CopyButton from '../ui/CopyButton';
import Segmented from '../ui/Segmented';

type LogSource = Parameters<typeof api.getLogs>[1];

const SOURCES: LogSource[] = ['django', 'proxy', 'database'];
const POLL_MS = 2_000;
/** How close to the end counts as "at the end", in pixels. */
const END_MARGIN = 24;

interface LogViewProps {
  projectId: string;
  source: LogSource;
}

function LogView({ projectId, source }: LogViewProps) {
  const { t } = useI18n();
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [atEnd, setAtEnd] = useState(true);
  const consoleRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    const poller = createPoller({
      load: () => api.getLogs(projectId, source),
      onData: (next) => {
        // New lines would clear a selection that is about to be copied.
        const selection = document.getSelection();
        if (selection && !selection.isCollapsed && consoleRef.current?.contains(selection.anchorNode)) {
          return;
        }
        setText(next);
        setFailed(false);
      },
      onError: (error) => {
        console.error('Failed to load logs:', error);
        setFailed(true);
      },
      delay: () => POLL_MS,
    });
    return () => poller.stop();
  }, [projectId, source]);

  useLayoutEffect(() => {
    const element = consoleRef.current;
    if (element && atEnd) {
      element.scrollTop = element.scrollHeight;
    }
  }, [text, atEnd]);

  const empty = { django: t.logs.empty, proxy: t.logs.emptyProxy, database: t.logs.emptyDatabase }[source];

  return (
    <div className="relative flex min-h-[14rem] flex-1 flex-col">
      <pre
        ref={consoleRef}
        dir="ltr"
        tabIndex={0}
        aria-label={t.logs.sources[source]}
        onScroll={({ currentTarget: element }) =>
          setAtEnd(element.scrollHeight - element.scrollTop - element.clientHeight < END_MARGIN)
        }
        className="console min-h-0 flex-1 basis-0"
      >
        {text || (
          <span dir="auto" className="block font-sans text-[13px] text-[#a9a9b4]">
            {text === null ? (failed ? t.logs.failed : '') : empty}
          </span>
        )}
      </pre>
      {!atEnd && (
        <div className="absolute inset-x-0 bottom-3 flex justify-center">
          <Button size="sm" icon={ArrowDown} onClick={() => setAtEnd(true)}>
            {t.logs.jump}
          </Button>
        </div>
      )}
      <div className="mt-2 flex items-center justify-between text-[12px] text-[var(--text-2)]">
        <span className="flex items-center gap-2">
          <span className={cn('dot h-[7px] w-[7px]', failed ? 'dot-error' : 'dot-running')} />
          {failed ? t.logs.paused : t.logs.live}
        </span>
        <CopyButton text={text ?? ''} label={t.logs.copy} />
      </div>
    </div>
  );
}

export default function LogsTab({ project }: { project: Project }) {
  const { t } = useI18n();
  const [source, setSource] = useState<LogSource>('django');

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
      <LogView key={`${project.id}:${source}`} projectId={project.id} source={source} />
    </div>
  );
}
