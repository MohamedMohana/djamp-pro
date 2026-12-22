import type { ProjectCondition } from '../../state';
import type { Project } from '../../types';
import type { DraftErrors, ProjectDraft } from '../../utils/projectForm';

export interface ProjectTabProps {
  project: Project;
  condition: ProjectCondition;
  /** The project's settings with the changes that are not saved yet. */
  draft: ProjectDraft;
  errors: DraftErrors;
  edit: (changes: Partial<ProjectDraft>) => void;
}
