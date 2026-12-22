import { useEffect } from 'react';
import { useI18n } from '../../i18n';
import { localServiceStore } from '../../state';
import { useToast } from '../../toast';
import { missingPart } from './missingPart';

/** Says how starts and installations ended. `visibleId`: the database whose page is on screen. */
export function useDatabaseToasts(visibleId: string | null): void {
  const { t } = useI18n();
  const toast = useToast();

  useEffect(
    () =>
      localServiceStore.onEvent((event) => {
        const words = t.databases;
        const { service } = event;
        // The database's own page explains what went wrong.
        const elsewhere = service?.id !== visibleId;
        switch (event.type) {
          case 'installed': {
            const added = missingPart(event.before, words);
            const newer = event.service.versions.find(
              (version) => version.features.some(({ id, available }) => id === 'pgvector' && available),
            );
            const needsChoice = added !== event.service.name && newer && !newer.selected;
            toast.success(words.installedToast(added), needsChoice ? words.chooseVersion(newer.version) : undefined);
            break;
          }
          case 'install-failed':
            if (elsewhere) {
              toast.error(words.problems.installTitle(event.service.name), words.seeWhy);
            }
            break;
          case 'start-failed':
            if (elsewhere) {
              toast.error(t.notices.startTitle(event.service.name), words.seeWhy);
            }
            break;
          case 'request-failed':
            toast.error(words.requestFailed, event.message || t.common.unknownError);
        }
      }),
    [t, toast, visibleId],
  );
}
