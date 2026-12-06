const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const privateAppIds = new Set(['nginx-proxy-manager', 'tailscale'])

export default class AppSubdomains {
	readonly domain: string | undefined
	readonly dashboardOrigin: string | undefined

	constructor(value: string | undefined) {
		const domain = value?.trim().toLowerCase()
		if (!domain) return

		const labels = domain.split('.')
		if (domain.length > 189 || labels.length < 2 || !labels.every((label) => dnsLabel.test(label))) {
			throw new Error('UMBREL_APP_SUBDOMAIN_DOMAIN must be a DNS hostname without a port, scheme, or path')
		}

		this.domain = domain
		this.dashboardOrigin = `https://${domain}`
	}

	appOrigin(appId: string) {
		if (!this.domain || !dnsLabel.test(appId) || privateAppIds.has(appId)) return

		return `https://${appId}.${this.domain}`
	}

	// undefined leaves requests for the dashboard and local addresses alone.
	// null marks a hostname in the configured namespace that cannot route to an app.
	matchHost(authority: string | undefined): string | null | undefined {
		if (!this.domain || !authority) return

		const normalized = authority.toLowerCase()
		const hostname = normalized.split(':', 1)[0].replace(/\.$/, '')
		const suffix = `.${this.domain}`
		if (!hostname.endsWith(suffix)) return
		if (normalized !== hostname && normalized !== `${hostname}:443`) return null

		const appId = hostname.slice(0, -suffix.length)
		return this.appOrigin(appId) ? appId : null
	}
}
