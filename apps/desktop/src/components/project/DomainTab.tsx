import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { useI18n } from '../../i18n';
import type { SettingsTab } from '../../navigation';
import { useServices } from '../../state';
import { helperState, rootCaState } from '../../state/status';
import { expectedUrl, proxyPort } from '../../utils/addresses';
import { domainModeOf, hasPublicDomain, normalizeDomain, type DomainMode } from '../../utils/projectForm';
import Button from '../ui/Button';
import Card from '../ui/Card';
import Code from '../ui/Code';
import FormRow from '../ui/FormRow';
import Notice from '../ui/Notice';
import Select from '../ui/Select';
import Switch from '../ui/Switch';
import TextField from '../ui/TextField';
import type { ProjectTabProps } from './tabProps';

interface DomainTabProps extends ProjectTabProps {
  onOpenSettings: (tab: SettingsTab) => void;
}

export default function DomainTab({ project, draft, errors, edit, onOpenSettings }: DomainTabProps) {
  const { t } = useI18n();
  const { proxy, helper, rootCa } = useServices();
  const preview = { ...project, domain: normalizeDomain(draft.domain), httpsEnabled: draft.httpsEnabled };
  const url = expectedUrl(preview, proxy, helper);
  const needsPort = proxy !== null && url.endsWith(`:${proxyPort(preview, proxy)}`);
  const certificate = rootCaState(rootCa);
  const isPublic = hasPublicDomain(draft);

  return (
    <div className="space-y-4">
      <Card className="space-y-4">
        <FormRow label={t.domain.domain} id="project-domain" error={errors.domain} hint={t.domain.domainHint}>
          <TextField
            id="project-domain"
            code
            value={draft.domain}
            onChange={(domain) => edit({ domain })}
            invalid={Boolean(errors.domain)}
            hinted
            className="max-w-[26rem]"
          />
        </FormRow>
        <FormRow label={t.domain.aliases} id="project-aliases" error={errors.aliases} hint={t.domain.aliasesHint}>
          <TextField
            id="project-aliases"
            code
            value={draft.aliases}
            onChange={(aliases) => edit({ aliases })}
            placeholder={t.domain.aliasesPlaceholder}
            invalid={Boolean(errors.aliases)}
            hinted
            className="max-w-[26rem]"
          />
        </FormRow>
        <FormRow label={t.domain.mode} id="project-domain-mode">
          <div className="max-w-[26rem]">
            <Select
              id="project-domain-mode"
              value={domainModeOf(draft)}
              onChange={(event) => edit({ domainMode: event.target.value as DomainMode })}
            >
              <option value="local_only" disabled={isPublic}>
                {t.domain.modes.local_only}
              </option>
              <option value="public_override">{t.domain.modes.public_override}</option>
            </Select>
          </div>
          {isPublic && (
            <Notice tone="warn" title={t.domain.publicDetected} className="mt-3">
              {t.domain.publicWarning}
            </Notice>
          )}
        </FormRow>
      </Card>

      <Card className="space-y-4">
        <FormRow label={t.domain.https} id="project-https" className="items-center">
          <span className="flex items-center gap-3 py-1.5">
            <Switch
              id="project-https"
              checked={draft.httpsEnabled}
              onChange={(httpsEnabled) => edit({ httpsEnabled })}
            />
            <span className="text-[var(--text-2)]">{t.domain.httpsHint}</span>
          </span>
        </FormRow>
        {draft.httpsEnabled && certificate !== 'unknown' && (
          <FormRow label={t.domain.certificate} plain>
            <span className="flex items-start gap-2">
              {certificate === 'trusted' ? (
                <ShieldCheck size={16} aria-hidden className="mt-0.5 shrink-0 text-[var(--ok-text)]" />
              ) : (
                <ShieldAlert size={16} aria-hidden className="mt-0.5 shrink-0 text-[var(--warn-text)]" />
              )}
              {certificate === 'trusted' ? t.domain.certificateTrusted : t.domain.certificateUntrusted}
            </span>
            {certificate === 'untrusted' && (
              <Button size="sm" className="mt-2" onClick={() => onOpenSettings('rootCa')}>
                {t.domain.certificateSetUp}
              </Button>
            )}
          </FormRow>
        )}
        <FormRow label={t.domain.opensAt} plain>
          <Code className="break-all">{url}</Code>
          {needsPort && (
            <>
              <p className="mt-1 text-[12px] text-[var(--text-3)]">
                {proxy.standardPortsEnabled && helperState(helper) !== 'running'
                  ? t.domain.portNeeded(proxyPort(preview, proxy))
                  : t.domain.portNeededStandardOff(proxyPort(preview, proxy))}
              </p>
              <Button
                size="sm"
                className="mt-2"
                onClick={() => onOpenSettings(helperState(helper) === 'running' ? 'proxy' : 'helper')}
              >
                {helperState(helper) === 'running' ? t.domain.proxySettings : t.domain.setUpHelper}
              </Button>
            </>
          )}
        </FormRow>
      </Card>
    </div>
  );
}
