import type { ReactNode } from 'react';
import { useI18n } from '../../i18n';
import { useOpeners } from '../../openers';
import { localServiceStore } from '../../state';
import { isInstalled } from '../../state/localServices';
import type { LocalService, LocalServiceProblem } from '../../types';
import AsyncButton from '../ui/AsyncButton';
import Button from '../ui/Button';
import Code from '../ui/Code';
import CopyButton from '../ui/CopyButton';
import ErrorDetails from '../ui/ErrorDetails';
import Notice from '../ui/Notice';
import { missingPart } from './missingPart';

interface ServiceNoticesProps {
  service: LocalService;
  homebrew: { installed: boolean; url: string };
  /** Left out while the log is on screen. */
  onViewLog?: () => void;
}

interface Explanation {
  title: string;
  text?: ReactNode;
  /** It is still going on, so there is nothing to try again. */
  waiting?: boolean;
  /** Its own next steps, next to "Try Again". */
  actions?: ReactNode;
  retry?: boolean;
  /** The technical part, when it is not the one that came along. */
  details?: string;
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const number = (value: unknown) => (typeof value === 'number' ? value : 0);
const detail = (params: LocalServiceProblem['params']) => text(params.detail);

/** What needs attention about a service, each with its next step. */
export default function ServiceNotices({ service, homebrew, onViewLog }: ServiceNoticesProps) {
  const { t } = useI18n();
  const open = useOpeners();
  const words = t.databases.problems;
  const { id, name, install } = service;

  const viewLog = onViewLog && (
    <Button size="sm" onClick={onViewLog}>
      {t.databases.viewLog}
    </Button>
  );
  const openFolder = (folder: string) =>
    folder && (
      <Button size="sm" onClick={() => void open.path(folder, t.databases.openFolderFailed)}>
        {t.general.openFolder}
      </Button>
    );

  const explain = ({ code, message, params }: LocalServiceProblem): Explanation => {
    switch (code) {
      case 'port_in_use': {
        const port = number(params.port);
        const process = text(params.process);
        const owner = process ? words.process(process, number(params.pid)) : words.somebody;
        return { title: t.notices.portTitle(port), text: words.portText(name, port, owner), retry: true };
      }
      case 'program_broken': {
        const command = text(params.formula) && `brew reinstall ${text(params.formula)}`;
        return {
          title: words.brokenTitle(name),
          text: command ? (
            <>
              {words.brokenRepair}
              <span className="mt-1 flex items-center gap-1 text-[var(--text-1)]">
                <Code>{command}</Code>
                <CopyButton text={command} />
              </span>
            </>
          ) : (
            words.brokenText
          ),
          retry: true,
        };
      }
      case 'data_version': {
        const needed = `${name} ${text(params.version)}`;
        return {
          title: words.dataVersionTitle(needed),
          text: (
            <>
              {words.dataVersionText(needed)}{' '}
              {service.versions.some((version) => version.installed) && words.dataVersionOther}
            </>
          ),
        };
      }
      case 'data_unknown':
        return {
          title: words.dataUnknownTitle(name),
          text: words.dataUnknownText,
          actions: openFolder(text(params.folder)),
        };
      case 'folder_not_empty':
        return {
          title: words.folderTitle,
          text: words.folderText(name),
          actions: openFolder(text(params.folder)),
          retry: true,
        };
      case 'create_failed':
        return { title: words.createTitle(name), text: words.brokenText, retry: true };
      case 'start_failed':
        return { title: t.notices.startTitle(name), text: words.startText, actions: viewLog, retry: true };
      case 'start_timeout':
        return { title: words.slowStartTitle(name), text: words.slowStartText, actions: viewLog, waiting: true };
      case 'stopped_unexpectedly':
        return { title: words.stoppedTitle(name), text: words.stoppedText, actions: viewLog, retry: true };
      case 'stop_timeout':
        return { title: words.slowStopTitle(name), text: words.slowStopText, actions: viewLog, waiting: true };
      default:
        // The controller's English sentence is better than none.
        return { title: words.otherTitle(name), actions: viewLog, retry: true, details: detail(params) || message };
    }
  };

  const notices: ReactNode[] = [];

  if (service.problem) {
    const {
      title,
      text: explanation,
      waiting,
      actions,
      retry,
      details = detail(service.problem.params),
    } = explain(service.problem);
    notices.push(
      <Notice
        key="problem"
        tone={waiting ? 'warn' : 'bad'}
        title={title}
        actions={
          (retry || actions) && (
            <>
              {retry && (
                <Button size="sm" variant="primary" onClick={() => void localServiceStore.start(id)}>
                  {t.common.tryAgain}
                </Button>
              )}
              {actions}
            </>
          )
        }
      >
        {explanation}
        <ErrorDetails text={details} open />
      </Notice>,
    );
  }

  if (install.problem?.code === 'homebrew_missing' || (!homebrew.installed && !isInstalled(service))) {
    notices.push(
      <Notice
        key="homebrew"
        tone="info"
        title={t.databases.homebrewTitle}
        actions={
          <Button size="sm" variant="primary" onClick={() => void open.page(homebrew.url)}>
            {t.databases.getHomebrew}
          </Button>
        }
      >
        {t.databases.homebrewText}
      </Notice>,
    );
  } else if (install.problem && !install.running) {
    const { code, message, params } = install.problem;
    const part = missingPart(service, t.databases);
    const full = code === 'disk_full';
    notices.push(
      <Notice
        key="install"
        tone="bad"
        title={full ? words.diskTitle : words.installTitle(part)}
        actions={
          // A service that is not installed has its install button right below.
          isInstalled(service) && (
            <AsyncButton size="sm" variant="primary" action={() => localServiceStore.install(id)}>
              {t.common.tryAgain}
            </AsyncButton>
          )
        }
      >
        {full ? (
          words.diskText(part, number(params.needed), number(params.free))
        ) : (
          <>
            {words.installText}
            <ErrorDetails text={detail(params) || message} open />
          </>
        )}
      </Notice>,
    );
  }

  if (notices.length === 0) {
    return null;
  }
  return <div className="mb-4 shrink-0 space-y-2.5">{notices}</div>;
}
