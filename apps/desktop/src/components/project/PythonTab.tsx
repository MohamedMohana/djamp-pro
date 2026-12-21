import { useI18n } from '../../i18n';
import Card from '../ui/Card';
import Code from '../ui/Code';
import FormRow from '../ui/FormRow';
import Switch from '../ui/Switch';
import TextField from '../ui/TextField';
import type { ProjectTabProps } from './tabProps';

export default function PythonTab({ project, draft, errors, edit }: ProjectTabProps) {
  const { t } = useI18n();
  const isDjango = (project.framework ?? 'django') === 'django';
  const runtime = project.runtimeMode ?? 'uv';

  return (
    <div className="space-y-4">
      <Card className="space-y-4">
        {isDjango ? (
          <FormRow label={t.python.settingsModule} id="project-module" hint={t.python.settingsModuleHint}>
            <TextField
              id="project-module"
              code
              value={draft.settingsModule}
              onChange={(settingsModule) => edit({ settingsModule })}
              hinted
              className="max-w-[26rem] font-mono text-[12.5px]"
            />
          </FormRow>
        ) : (
          <FormRow
            label={t.python.appModule}
            id="project-module"
            error={errors.appModule}
            hint={t.python.appModuleHint}
          >
            <TextField
              id="project-module"
              code
              value={draft.appModule}
              onChange={(appModule) => edit({ appModule })}
              invalid={Boolean(errors.appModule)}
              hinted
              className="max-w-[26rem] font-mono text-[12.5px]"
            />
          </FormRow>
        )}
        <FormRow label={t.python.debug} id="project-debug" className="items-center">
          <span className="flex items-center gap-3 py-1.5">
            <Switch id="project-debug" checked={draft.debug} onChange={(debug) => edit({ debug })} />
            <span className="text-[var(--text-2)]">{t.python.debugHint}</span>
          </span>
        </FormRow>
        <FormRow label={t.python.port} id="project-port" error={errors.port} hint={t.python.portHint}>
          <TextField
            id="project-port"
            code
            inputMode="numeric"
            value={draft.port}
            onChange={(port) => edit({ port })}
            invalid={Boolean(errors.port)}
            hinted
            className="max-w-[7rem]"
          />
        </FormRow>
      </Card>

      <Card className="space-y-4">
        <FormRow label={t.python.runsWith} plain>
          <bdi>{t.common.runtimeModes[runtime]}</bdi>
        </FormRow>
        {runtime === 'conda' && (
          <FormRow label={t.python.condaEnv} plain>
            {project.condaEnv ? <Code>{project.condaEnv}</Code> : t.common.notSet}
          </FormRow>
        )}
        {(runtime === 'system' || runtime === 'custom') && (
          <FormRow label={t.python.interpreter} plain>
            <Code className="break-all">{project.customInterpreter || 'python3'}</Code>
          </FormRow>
        )}
        {runtime === 'uv' && (
          <FormRow label={t.python.packages} plain hint={t.python.packagesHint}>
            <Code className="break-all">{project.venvPath || `${project.path}/.venv`}</Code>
          </FormRow>
        )}
      </Card>
    </div>
  );
}
