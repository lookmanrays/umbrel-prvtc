import {isDeepStrictEqual} from 'node:util'

import type Umbreld from '../../index.ts'
import {OWNER_ACCOUNT_ID, type Principal} from '../auth/auth.ts'
import type App from './app.ts'

const IMMICH_APP_ID = 'immich'
const IMMICH_WEB_CLIENT_ID = 'umbrel-immich-web'
const IMMICH_WEB_SCOPES = ['openid', 'email', 'profile'] as const

type InstalledApp = Pick<App, 'id' | 'readManifest'>
type AppSsoContext = {
	apps: {getApp(appId: string): InstalledApp}
	auth: Pick<Umbreld['auth'], 'authorizeApp'>
	lanIngress: Pick<Umbreld['lanIngress'], 'getAppSubdomainOrigin'>
}

export type ImmichWebClient = {
	id: typeof IMMICH_WEB_CLIENT_ID
	enabled: boolean
	confidential: boolean
	redirectUris: readonly string[]
	flows: readonly string[]
	scopes: readonly string[]
	defaultScopes: readonly string[]
	pkceMethods: readonly string[]
	idTokenAlgorithm: string
	allowedOrigins: readonly string[]
	postLogoutRedirectUris: readonly string[]
}

type ImmichWebOAuthSettings = {
	issuerUrl: string
	clientId: typeof IMMICH_WEB_CLIENT_ID
	clientSecret: string
	scope: string
	signingAlgorithm: 'EdDSA'
	tokenEndpointAuthMethod: 'client_secret_post'
	allowInsecureRequests: false
	autoRegister: false
	autoLaunch: false
	mobileOverrideEnabled: false
}

// Bound by the trusted caller to the selected installation and A's managed
// issuer/client namespace. Provider API keys stay behind these operations.
export type ImmichWebSso = {
	readonly app: InstalledApp
	readonly issuer: string
	// Throw for an unowned client. An absent record is the only null result.
	readClient(id: ImmichWebClient['id']): Promise<ImmichWebClient | null>
	// Keep an existing record intact on concurrent create. The adapter verifies
	// the final policy before it requests the secret or prepares the app.
	createClientIfAbsent(client: ImmichWebClient): Promise<void>
	readClientSecret(id: ImmichWebClient['id']): Promise<string>
	// Apply the same OAuth settings safely on retry through protected delivery.
	writeOAuthSettings(settings: ImmichWebOAuthSettings): Promise<void>
}

function matchesClient(client: ImmichWebClient, expected: ImmichWebClient) {
	return (
		client.id === expected.id &&
		client.enabled === expected.enabled &&
		client.confidential === expected.confidential &&
		client.idTokenAlgorithm === expected.idTokenAlgorithm &&
		isDeepStrictEqual([...client.redirectUris].sort(), [...expected.redirectUris].sort()) &&
		isDeepStrictEqual([...client.flows].sort(), [...expected.flows].sort()) &&
		isDeepStrictEqual([...client.scopes].sort(), [...expected.scopes].sort()) &&
		isDeepStrictEqual([...client.defaultScopes].sort(), [...expected.defaultScopes].sort()) &&
		isDeepStrictEqual([...client.pkceMethods].sort(), [...expected.pkceMethods].sort()) &&
		client.allowedOrigins.length === 0 &&
		client.postLogoutRedirectUris.length === 0
	)
}

// Explicit provisioning entry point. Merely reading a manifest, launching an
// app, or granting access must never register a client or enable app login.
export async function prepareAppSso(
	{apps, auth, lanIngress}: AppSsoContext,
	principal: Principal,
	appId: string,
	immich?: ImmichWebSso,
): Promise<'unconfigured' | 'gateway-own-login' | 'immich-web-prepared'> {
	if (principal.actor !== 'account' || principal.accountId !== OWNER_ACCOUNT_ID) {
		throw new Error('Owner session required for app SSO')
	}
	await auth.authorizeApp(principal, appId)
	const app = apps.getApp(appId)
	const {id, sso} = await app.readManifest()
	if (sso === undefined) return 'unconfigured'
	if (id !== appId || app.id !== appId) throw new Error('App SSO manifest does not match the installed app')

	const appOrigin = lanIngress.getAppSubdomainOrigin(appId)
	const origin = URL.parse(appOrigin ?? '')
	if (origin?.protocol !== 'https:' || origin.origin !== appOrigin) {
		throw new Error('App SSO requires a ready HTTPS gateway route')
	}
	if (sso === 'gateway-own-login') return sso
	if (sso !== 'immich-web' || appId !== IMMICH_APP_ID || immich?.app !== app) {
		throw new Error('Immich Web SSO requires the selected app and scoped issuer access')
	}

	const issuer = URL.parse(immich.issuer)
	if (issuer?.protocol !== 'https:' || immich.issuer !== `${issuer.origin}/auth/v1/`) {
		throw new Error('Immich Web SSO requires the canonical HTTPS issuer')
	}
	const expected: ImmichWebClient = {
		id: IMMICH_WEB_CLIENT_ID,
		enabled: true,
		confidential: true,
		redirectUris: [`${appOrigin}/auth/login`, `${appOrigin}/user-settings`],
		flows: ['authorization_code'],
		scopes: IMMICH_WEB_SCOPES,
		defaultScopes: ['openid'],
		pkceMethods: ['S256'],
		idTokenAlgorithm: 'EdDSA',
		allowedOrigins: [],
		postLogoutRedirectUris: [],
	}
	let client: ImmichWebClient | null
	try {
		client = await immich.readClient(expected.id)
		if (!client) {
			await immich.createClientIfAbsent(expected)
			client = await immich.readClient(expected.id)
		}
	} catch {
		throw new Error('Could not provision the managed Immich Web client')
	}
	if (!client || !matchesClient(client, expected)) {
		throw new Error('Managed Immich Web client does not match the approved policy')
	}

	let clientSecret: string
	try {
		clientSecret = await immich.readClientSecret(expected.id)
	} catch {
		throw new Error('Could not read the Immich Web client secret')
	}
	if (typeof clientSecret !== 'string' || !clientSecret.trim()) {
		throw new Error('Immich Web client secret is unavailable')
	}
	const currentManifest = await app.readManifest()
	await auth.authorizeApp(principal, appId)
	if (
		currentManifest.id !== appId ||
		currentManifest.sso !== 'immich-web' ||
		apps.getApp(appId) !== app ||
		lanIngress.getAppSubdomainOrigin(appId) !== appOrigin
	) {
		throw new Error('Immich Web target changed during provisioning')
	}
	try {
		await immich.writeOAuthSettings({
			issuerUrl: new URL('.well-known/openid-configuration', issuer).href,
			clientId: expected.id,
			clientSecret,
			scope: IMMICH_WEB_SCOPES.join(' '),
			signingAlgorithm: 'EdDSA',
			tokenEndpointAuthMethod: 'client_secret_post',
			allowInsecureRequests: false,
			autoRegister: false,
			autoLaunch: false,
			mobileOverrideEnabled: false,
		})
	} catch {
		throw new Error('Could not deliver the Immich Web OAuth settings')
	}
	return 'immich-web-prepared'
}
