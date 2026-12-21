import { KeyRound } from 'lucide-react';
import { useI18n } from '../../i18n';
import type { Project } from '../../types';

export default function EnvironmentTab({ project }: { project: Project }) {
  const { t } = useI18n();
  const variables = Object.entries(project.environmentVars ?? {}).sort(([a], [b]) => a.localeCompare(b));

  if (variables.length === 0) {
    return (
      <section className="card flex items-start gap-3.5 p-5">
        <KeyRound size={20} strokeWidth={1.75} aria-hidden className="mt-px shrink-0 text-[var(--text-2)]" />
        <div>
          <h3 className="font-semibold">{t.environment.emptyTitle}</h3>
          <p className="mt-0.5 text-[var(--text-2)]">{t.environment.emptyText}</p>
        </div>
      </section>
    );
  }

  return (
    <div>
      <p className="mb-3 text-[var(--text-2)]">
        {t.environment.intro} {t.environment.editHint}
      </p>
      <div className="card overflow-hidden">
        <table className="w-full table-fixed border-collapse text-start">
          <thead>
            <tr className="border-b border-[var(--line)] text-[12px] text-[var(--text-2)]">
              <th scope="col" className="w-[38%] px-4 py-2 text-start font-medium">
                {t.environment.name}
              </th>
              <th scope="col" className="px-4 py-2 text-start font-medium">
                {t.environment.value}
              </th>
            </tr>
          </thead>
          <tbody className="font-mono text-[12.5px]">
            {variables.map(([name, value]) => (
              <tr key={name} className="border-b border-[var(--line)] align-top last:border-0">
                <th scope="row" className="break-words px-4 py-2 text-start font-medium">
                  <bdi dir="ltr">{name}</bdi>
                </th>
                <td className="px-4 py-2 text-[var(--text-2)] [overflow-wrap:anywhere]">
                  <bdi dir="ltr">{value}</bdi>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
