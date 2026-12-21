import { useId, useRef, useState } from 'react';
import { CheckCircle2, ChevronRight, FolderOpen, FolderSearch } from 'lucide-react';
import { open as openFolderPicker } from '@tauri-apps/plugin-dialog';
import { useI18n } from '../i18n';
import { api } from '../services/api';
import { allowPublicDomains } from '../services/publicDomains';
import { projectStore, useProjects, useServices } from '../state';
import type { NewProject } from '../state/projects';
import { useToast } from '../toast';
import type { DatabaseConfig, DetectionResult, Framework, Project } from '../types';
import { cn, extractErrorMessage, withTimeout } from '../utils';
import {
  checkDraft,
  domainModeOf,
  hasPublicDomain,
  normalizeDomain,
  reservedPorts,
  sharesPortWith,
  splitAliases,
  suggestDomain,
  suggestPort,
  type DomainMode,
  type ProjectDraft,
} from '../utils/projectForm';
import Spinner from './Spinner';
import Button from './ui/Button';
import Code from './ui/Code';
import Dialog from './ui/Dialog';
import ErrorDetails from './ui/ErrorDetails';
import FormRow from './ui/FormRow';
import Notice from './ui/Notice';
import Select from './ui/Select';
import Switch from './ui/Switch';
import TextField from './ui/TextField';

type RuntimeMode = NonNullable<Project['runtimeMode']>;
type DatabaseType = DatabaseConfig['type'];

const FRAMEWORKS: Framework[] = ['django', 'fastapi', 'flask', 'asgi', 'wsgi'];
const RUNTIMES: RuntimeMode[] = ['uv', 'conda', 'system', 'custom'];
const DATABASE_PORTS: Record<DatabaseType, number> = { postgres: 54329, mysql: 33069, none: 0 };
const DATABASES: DatabaseType[] = ['postgres', 'mysql', 'none'];
const DETECTION_TIMEOUT_MS = 12_000;

interface NewProjectForm extends ProjectDraft {
  framework: Framework;
  databaseType: DatabaseType;
  runtimeMode: RuntimeMode;
  condaEnv: string;
  customInterpreter: string;
}

const folderName = (path: string) => path.split(/[/\\]/).filter(Boolean).pop() ?? '';

interface AddProjectDialogProps {
  onClose: () => void;
  onAdded: (id: string | null) => void;
}

/** Choose a folder, check what was found, add it. Everything else has a sensible default. */
export default function AddProjectDialog({ onClose, onAdded }: AddProjectDialogProps) {
  const { t } = useI18n();
  const toast = useToast();
  const { projects } = useProjects();
  const { proxy } = useServices();
  const baseId = useId();
  const [path, setPath] = useState('');
  const [detecting, setDetecting] = useState(false);
  const [detection, setDetection] = useState<DetectionResult | null>(null);
  const [problem, setProblem] = useState<{ title: string; text?: string; details?: string } | null>(null);
  const [form, setForm] = useState<NewProjectForm | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [checked, setChecked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  /** Counts detections, so that a late answer about another folder is ignored. */
  const attempt = useRef(0);
  const words = t.add;

  const context = { projects, reservedPorts: reservedPorts(proxy) };
  const isDjango = form?.framework === 'django';
  const edit = (changes: Partial<NewProjectForm>) => {
    setProblem(null);
    setForm((current) => current && { ...current, ...changes });
  };

  const detect = async (folder: string) => {
    const target = folder.trim().replace(/(.)\/+$/, '$1');
    if (!target) {
      return;
    }
    const current = ++attempt.current;
    setPath(target);
    setProblem(null);
    setDetecting(true);
    try {
      const result = await withTimeout(api.detectProject(target), DETECTION_TIMEOUT_MS, words.detectionTimedOut);
      if (current !== attempt.current) {
        return;
      }
      if (result.found) {
        const framework = result.framework || 'django';
        const name = folderName(target) || 'My Project';
        setDetection(result);
        setForm({
          name,
          domain: suggestDomain(name),
          aliases: '',
          domainMode: 'local_only',
          httpsEnabled: true,
          debug: true,
          port: String(suggestPort(context)),
          settingsModule: result.settingsModules?.[0] ?? '',
          appModule: result.appModules?.[0] ?? '',
          framework,
          databaseType: 'postgres',
          runtimeMode: 'uv',
          condaEnv: '',
          customInterpreter: '',
        });
        setChecked(false);
      } else {
        setProblem({ title: words.notFoundTitle, text: words.notFoundText });
      }
    } catch (error) {
      if (current !== attempt.current) {
        return;
      }
      console.error('Detection failed:', error);
      const message = extractErrorMessage(error, t.common.unknownError);
      setProblem({
        title: words.notFoundTitle,
        ...(message === words.detectionTimedOut ? { text: message } : { details: message }),
      });
    }
    setDetecting(false);
  };

  const chooseFolder = async () => {
    try {
      const selected = await openFolderPicker({ directory: true, multiple: false, title: words.pickerTitle });
      if (typeof selected === 'string') {
        await detect(selected);
      }
    } catch (error) {
      console.error('Folder picker failed:', error);
      setProblem({ title: words.pickerFailed });
    }
  };

  const changeFolder = () => {
    attempt.current += 1;
    setForm(null);
    setDetection(null);
    setProblem(null);
  };

  const errors = form ? checkDraft(form, isDjango, context, t.form) : {};
  const runtimeError =
    form?.runtimeMode === 'conda' && !form.condaEnv.trim()
      ? t.form.condaRequired
      : form?.runtimeMode === 'custom' && !form.customInterpreter.trim()
        ? t.form.interpreterRequired
        : undefined;
  const shown = checked ? errors : {};
  const shownRuntimeError = checked ? runtimeError : undefined;
  const twin = form && sharesPortWith(Number(form.port), context);

  // One candidate needs no decision, so the module moves to the other options.
  const candidates = (isDjango ? detection?.settingsModules : detection?.appModules) ?? [];
  const moduleIsClear = candidates.length === 1;

  const submit = async () => {
    if (!form || submitting) {
      return;
    }
    setChecked(true);
    const hidden = errors.aliases || errors.port || runtimeError || (moduleIsClear && errors.appModule);
    if (Object.keys(errors).length > 0 || runtimeError) {
      if (hidden) {
        setMoreOpen(true);
      }
      return;
    }

    setSubmitting(true);
    setProblem(null);
    try {
      const domainMode = domainModeOf(form);
      if (domainMode === 'public_override') {
        await allowPublicDomains();
      }
      const domain = normalizeDomain(form.domain);
      const aliases = splitAliases(form.aliases);
      const name = form.name.trim();
      const project: NewProject = {
        name,
        path,
        framework: form.framework,
        settingsModule: isDjango ? form.settingsModule : '',
        appModule: isDjango ? '' : form.appModule.trim(),
        domain,
        aliases,
        port: Number(form.port),
        pythonVersion: '3.11',
        venvPath: `${path}/.venv`,
        debug: form.debug,
        allowedHosts: [domain, `www.${domain}`, ...aliases],
        httpsEnabled: form.httpsEnabled,
        certificatePath: '',
        staticPath: 'static',
        mediaPath: 'media',
        database: {
          type: form.databaseType,
          port: DATABASE_PORTS[form.databaseType],
          name: '',
          username: '',
          password: '',
        },
        cache: { type: 'none', port: 6389 },
        environmentVars: {},
        runtimeMode: form.runtimeMode,
        condaEnv: form.condaEnv.trim(),
        customInterpreter: form.customInterpreter.trim(),
        domainMode,
      };
      const id = await projectStore.add(project);
      toast.success(words.added(name));
      onAdded(id);
    } catch (error) {
      console.error('Failed to add project:', error);
      setProblem({ title: words.failed, details: extractErrorMessage(error, t.common.unknownError) });
      setSubmitting(false);
    }
  };

  const notice = problem && (
    <Notice tone="bad" title={problem.title} className="mt-4">
      {problem.text}
      {problem.details && <ErrorDetails text={problem.details} open />}
    </Notice>
  );

  if (!form) {
    return (
      <Dialog
        title={words.title}
        onClose={onClose}
        onSubmit={() => void detect(path)}
        className="max-w-[34rem]"
        footer={<Button onClick={onClose}>{t.common.cancel}</Button>}
      >
        <div className="mt-2 flex flex-col items-center rounded-xl border border-dashed border-[var(--line-strong)] bg-[var(--fill)] px-6 py-7 text-center">
          <FolderSearch size={34} strokeWidth={1.4} aria-hidden className="text-[var(--accent-text)]" />
          <h3 className="mt-3 text-[15px] font-semibold text-[var(--text-1)]">{words.folderTitle}</h3>
          <p className="mt-1 max-w-[24rem]">{words.folderText}</p>
          <Button
            variant="primary"
            icon={FolderOpen}
            onClick={() => void chooseFolder()}
            disabled={detecting}
            className="mt-4"
            data-autofocus
          >
            {words.chooseFolder}
          </Button>
        </div>

        <label htmlFor={`${baseId}-path`} className="mb-1.5 mt-4 block">
          {words.typePath}
        </label>
        <div className="flex gap-2">
          <TextField
            id={`${baseId}-path`}
            code
            value={path}
            onChange={(value) => {
              attempt.current += 1;
              setPath(value);
              setProblem(null);
              setDetecting(false);
            }}
            placeholder="~/Projects/my-project"
            className="flex-1"
          />
          <Button type="submit" disabled={!path.trim() || detecting}>
            {t.common.continue}
          </Button>
        </div>
        {detecting && (
          <p role="status" className="mt-3 flex items-center gap-2">
            <Spinner size={14} />
            {words.detecting}
          </p>
        )}
        {notice}
      </Dialog>
    );
  }

  const id = (name: string) => `${baseId}-${name}`;
  const moduleRow = isDjango ? (
    <FormRow label={t.python.settingsModule} id={id('module')} hint={t.python.settingsModuleHint}>
      {candidates.length > 0 ? (
        <Select
          id={id('module')}
          dir="ltr"
          value={form.settingsModule}
          onChange={(event) => edit({ settingsModule: event.target.value })}
        >
          {candidates.map((module) => (
            <option key={module} value={module}>
              {module}
            </option>
          ))}
        </Select>
      ) : (
        <TextField
          id={id('module')}
          code
          value={form.settingsModule}
          onChange={(settingsModule) => edit({ settingsModule })}
          placeholder="config.settings"
          hinted
        />
      )}
    </FormRow>
  ) : (
    <FormRow label={t.python.appModule} id={id('module')} error={shown.appModule} hint={t.python.appModuleHint}>
      <TextField
        id={id('module')}
        code
        value={form.appModule}
        onChange={(appModule) => edit({ appModule })}
        placeholder="main:app"
        list={id('modules')}
        invalid={Boolean(shown.appModule)}
        hinted
      />
      <datalist id={id('modules')}>
        {candidates.map((module) => (
          <option key={module} value={module} />
        ))}
      </datalist>
    </FormRow>
  );

  return (
    <Dialog
      key="details"
      title={words.title}
      busy={submitting}
      onClose={onClose}
      onSubmit={() => void submit()}
      className="w-[min(40rem,calc(100vw-3rem))]"
      footer={
        <>
          <Button onClick={onClose} disabled={submitting}>
            {t.common.cancel}
          </Button>
          <Button type="submit" variant="primary" busy={submitting}>
            {submitting ? words.submitting : words.submit}
          </Button>
        </>
      }
    >
      <div className="mb-5 mt-1 flex items-center gap-3 rounded-[10px] bg-[var(--ok-tint)] px-3.5 py-2.5">
        <CheckCircle2 size={18} aria-hidden className="shrink-0 text-[var(--ok-text)]" />
        <div className="min-w-0 flex-1">
          <p className="font-medium text-[var(--text-1)]">{words.found(t.common.frameworks[form.framework])}</p>
          <Code className="block truncate text-[12px]">{path}</Code>
        </div>
        <Button size="sm" onClick={changeFolder} disabled={submitting}>
          {words.changeFolder}
        </Button>
      </div>

      <div className="space-y-4 text-[var(--text-1)]">
        <FormRow label={t.general.name} id={id('name')} error={shown.name}>
          <TextField
            id={id('name')}
            value={form.name}
            onChange={(name) => edit({ name })}
            invalid={Boolean(shown.name)}
            dir="auto"
            data-autofocus
          />
        </FormRow>
        <FormRow label={t.domain.domain} id={id('domain')} error={shown.domain} hint={t.domain.domainHint}>
          <TextField
            id={id('domain')}
            code
            value={form.domain}
            onChange={(domain) => edit({ domain })}
            invalid={Boolean(shown.domain)}
            hinted
          />
        </FormRow>
        {hasPublicDomain(form) && (
          <Notice tone="warn" title={t.domain.publicDetected}>
            {t.domain.publicWarning}
          </Notice>
        )}
        <FormRow label={t.domain.https} id={id('https')} className="items-center">
          <span className="flex items-center gap-3 py-1.5">
            <Switch id={id('https')} checked={form.httpsEnabled} onChange={(httpsEnabled) => edit({ httpsEnabled })} />
            <span className="text-[var(--text-2)]">{t.domain.httpsHint}</span>
          </span>
        </FormRow>
        {!moduleIsClear && moduleRow}

        <FormRow
          label={words.databaseTitle}
          hint={form.databaseType === 'none' ? undefined : words.databaseNote}
        >
          <div role="radiogroup" aria-label={words.databaseTitle} className="grid grid-cols-3 gap-2">
            {DATABASES.map((type) => (
              <label
                key={type}
                className={cn(
                  'relative cursor-pointer rounded-[10px] border p-3 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--focus)]',
                  form.databaseType === type
                    ? 'border-[var(--accent-text)] bg-[var(--accent-tint)]'
                    : 'border-[var(--line-strong)] hover:bg-[var(--fill)]',
                )}
              >
                <input
                  type="radio"
                  name={id('database')}
                  value={type}
                  checked={form.databaseType === type}
                  onChange={() => edit({ databaseType: type })}
                  className="sr-only"
                />
                <span className="block font-medium">{t.common.databaseTypes[type]}</span>
                <span className="mt-0.5 block text-[12px] text-[var(--text-2)]">{words.databases[type]}</span>
              </label>
            ))}
          </div>
        </FormRow>

        <div className="border-t border-[var(--line)] pt-3">
          <button
            type="button"
            tabIndex={0}
            aria-expanded={moreOpen}
            aria-controls={moreOpen ? id('more') : undefined}
            onClick={() => setMoreOpen(!moreOpen)}
            className="flex items-center gap-1.5 rounded font-medium text-[var(--accent-text)]"
          >
            <ChevronRight
              size={15}
              aria-hidden
              className={cn('transition-transform', moreOpen ? 'rotate-90' : 'rtl:rotate-180')}
            />
            {words.moreOptions}
          </button>
          {moreOpen && (
            <div id={id('more')} className="mt-4 space-y-4">
              <FormRow label={t.general.framework} id={id('framework')}>
                <Select
                  id={id('framework')}
                  value={form.framework}
                  onChange={(event) => edit({ framework: event.target.value as Framework })}
                >
                  {FRAMEWORKS.map((framework) => (
                    <option key={framework} value={framework}>
                      {t.common.frameworks[framework]}
                    </option>
                  ))}
                </Select>
              </FormRow>
              {moduleIsClear && moduleRow}
              <FormRow label={t.domain.aliases} id={id('aliases')} error={shown.aliases} hint={t.domain.aliasesHint}>
                <TextField
                  id={id('aliases')}
                  code
                  value={form.aliases}
                  onChange={(aliases) => edit({ aliases })}
                  placeholder={t.domain.aliasesPlaceholder}
                  invalid={Boolean(shown.aliases)}
                  hinted
                />
              </FormRow>
              <FormRow label={t.domain.mode} id={id('domain-mode')}>
                <Select
                  id={id('domain-mode')}
                  value={domainModeOf(form)}
                  onChange={(event) => edit({ domainMode: event.target.value as DomainMode })}
                >
                  <option value="local_only" disabled={hasPublicDomain(form)}>
                    {t.domain.modes.local_only}
                  </option>
                  <option value="public_override">{t.domain.modes.public_override}</option>
                </Select>
              </FormRow>
              <FormRow
                label={t.python.port}
                id={id('port')}
                error={shown.port}
                hint={twin ? t.form.portShared(twin.name) : t.python.portHint}
              >
                <TextField
                  id={id('port')}
                  code
                  inputMode="numeric"
                  value={form.port}
                  onChange={(port) => edit({ port })}
                  invalid={Boolean(shown.port)}
                  hinted
                  className="max-w-[7rem]"
                />
              </FormRow>
              <FormRow label={t.python.runsWith} id={id('runtime')}>
                <Select
                  id={id('runtime')}
                  value={form.runtimeMode}
                  onChange={(event) => edit({ runtimeMode: event.target.value as RuntimeMode })}
                >
                  {RUNTIMES.map((runtime) => (
                    <option key={runtime} value={runtime}>
                      {words.runtimeOptions[runtime]}
                    </option>
                  ))}
                </Select>
              </FormRow>
              {form.runtimeMode === 'conda' && (
                <FormRow label={t.python.condaEnv} id={id('conda')} error={shownRuntimeError}>
                  <TextField
                    id={id('conda')}
                    code
                    value={form.condaEnv}
                    onChange={(condaEnv) => edit({ condaEnv })}
                    placeholder="my-env"
                    invalid={Boolean(shownRuntimeError)}
                  />
                </FormRow>
              )}
              {(form.runtimeMode === 'system' || form.runtimeMode === 'custom') && (
                <FormRow
                  label={t.python.interpreter}
                  id={id('interpreter')}
                  error={shownRuntimeError}
                  hint={form.runtimeMode === 'system' ? words.interpreterSystemHint : undefined}
                >
                  <TextField
                    id={id('interpreter')}
                    code
                    value={form.customInterpreter}
                    onChange={(customInterpreter) => edit({ customInterpreter })}
                    placeholder={form.runtimeMode === 'custom' ? '/path/to/python' : 'python3'}
                    invalid={Boolean(shownRuntimeError)}
                    hinted={form.runtimeMode === 'system'}
                  />
                </FormRow>
              )}
              <FormRow label={t.python.debug} id={id('debug')} className="items-center">
                <span className="flex items-center gap-3 py-1.5">
                  <Switch id={id('debug')} checked={form.debug} onChange={(debug) => edit({ debug })} />
                  <span className="text-[var(--text-2)]">{t.python.debugHint}</span>
                </span>
              </FormRow>
            </div>
          )}
        </div>
      </div>
      {notice}
    </Dialog>
  );
}
