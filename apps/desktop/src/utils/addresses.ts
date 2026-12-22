import type { HelperStatus, Project, ProxyStatus } from '../types';

// When the proxy (or the privileged standard-ports forwarder) is not active on
// 80/443, the domain is only reachable on the explicit proxy port.
export function computeProjectUrl(project: Project, status: ProxyStatus | null, path = ''): string {
  const protocol = project.httpsEnabled ? 'https' : 'http';
  let host = project.domain;
  if (status) {
    const proxyActive = project.httpsEnabled ? status.proxyHttpsActive : status.proxyHttpActive;
    const standardActive = project.httpsEnabled ? status.standardHttpsActive : status.standardHttpActive;
    if (!proxyActive || !standardActive) {
      host = `${project.domain}:${proxyPort(project, status)}`;
    }
  }
  return `${protocol}://${host}${path}`;
}

export function proxyPort(project: Project, status: ProxyStatus): number {
  return project.httpsEnabled ? status.proxyPort : status.proxyHttpPort;
}

/**
 * The address to show for a project, also before the proxy runs. The proxy
 * starts with the first project and then uses ports 80 and 443 if the DJAMP
 * Helper runs, so an idle proxy does not mean that a port number is needed.
 */
export function expectedUrl(project: Project, proxy: ProxyStatus | null, helper: HelperStatus | null): string {
  const idle = proxy && !proxy.proxyHttpActive && !proxy.proxyHttpsActive;
  if (idle && proxy.standardPortsEnabled && helper?.running) {
    return computeProjectUrl(project, null);
  }
  return computeProjectUrl(project, proxy);
}
