import { useI18n } from '../i18n';
import type { DraftErrors, ProjectDraft, RuntimeMode } from '../utils/projectForm';
import FormRow from './ui/FormRow';
import Select from './ui/Select';
import TextField from './ui/TextField';

const RUNTIMES: RuntimeMode[] = ['uv', 'conda', 'system', 'custom'];

interface RuntimeFieldsProps {
  /** The IDs of the fields start with it. */
  idPrefix: string;
  draft: Pick<ProjectDraft, 'runtimeMode' | 'condaEnv' | 'customInterpreter'>;
  errors: DraftErrors;
  edit: (changes: Partial<ProjectDraft>) => void;
}

/** Which Python a project runs with. */
export default function RuntimeFields({ idPrefix, draft, errors, edit }: RuntimeFieldsProps) {
  const { t } = useI18n();
  const words = t.python;
  const id = (name: string) => `${idPrefix}-${name}`;

  return (
    <>
      <FormRow label={words.runsWith} id={id('runtime')} hint={words.runtimeHints[draft.runtimeMode]}>
        <div className="max-w-[26rem]">
          <Select
            id={id('runtime')}
            value={draft.runtimeMode}
            onChange={(event) => edit({ runtimeMode: event.target.value as RuntimeMode })}
            aria-describedby={id('runtime-hint')}
          >
            {RUNTIMES.map((runtime) => (
              <option key={runtime} value={runtime}>
                {words.runtimes[runtime]}
              </option>
            ))}
          </Select>
        </div>
      </FormRow>
      {draft.runtimeMode === 'conda' && (
        <FormRow label={words.condaEnv} id={id('conda')} error={errors.condaEnv}>
          <TextField
            id={id('conda')}
            code
            value={draft.condaEnv}
            onChange={(condaEnv) => edit({ condaEnv })}
            placeholder="my-env"
            invalid={Boolean(errors.condaEnv)}
            className="max-w-[26rem]"
          />
        </FormRow>
      )}
      {draft.runtimeMode === 'custom' && (
        <FormRow label={words.interpreter} id={id('interpreter')} error={errors.customInterpreter}>
          <TextField
            id={id('interpreter')}
            code
            value={draft.customInterpreter}
            onChange={(customInterpreter) => edit({ customInterpreter })}
            placeholder="/path/to/python"
            invalid={Boolean(errors.customInterpreter)}
            className="max-w-[26rem]"
          />
        </FormRow>
      )}
    </>
  );
}
