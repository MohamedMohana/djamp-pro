import { useI18n } from '../../i18n';
import RuntimeFields from '../RuntimeFields';
import AsyncButton from '../ui/AsyncButton';
import Card from '../ui/Card';
import { LongCode } from '../ui/Code';
import FormRow from '../ui/FormRow';
import Notice from '../ui/Notice';
import Switch from '../ui/Switch';
import TextField from '../ui/TextField';
import type { ProjectTabProps } from './tabProps';

interface PythonTabProps extends ProjectTabProps {
  onSwitchToUv: () => Promise<void>;
}

export default function PythonTab({ project, condition, draft, errors, edit, onSwitchToUv }: PythonTabProps) {
  const { t } = useI18n();
  const isDjango = (project.framework ?? 'django') === 'django';

  return (
    <div className="space-y-4">
      <Card className="space-y-4">
        <RuntimeFields idPrefix="project" draft={draft} errors={errors} edit={edit} />
        {draft.runtimeMode === 'uv' && (
          <FormRow label={t.python.environmentFolder} plain>
            <LongCode text={project.venvPath || `${project.path}/.venv`} />
          </FormRow>
        )}
        {/* Known for certain only after a start, which chooses the version. */}
        {draft.runtimeMode === 'uv' && project.runtimeMode === 'uv' && condition.status === 'running' && (
          <FormRow label={t.python.version} plain>
            <bdi dir="ltr">{project.pythonVersion}</bdi>
          </FormRow>
        )}
        {/* Below the fields, so that they stay in place when it comes and goes. */}
        {draft.runtimeMode === 'conda' && project.runtimeMode === 'conda' && (
          <Notice
            tone="info"
            title={t.python.switchTitle}
            actions={
              <AsyncButton size="sm" action={onSwitchToUv} disabled={condition.busy}>
                {condition.mainAction === 'stop' ? t.python.switchAndRestart : t.python.switch}
              </AsyncButton>
            }
          >
            {t.python.switchText(draft.condaEnv.trim() || (project.condaEnv ?? ''))}
          </Notice>
        )}
      </Card>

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
    </div>
  );
}
