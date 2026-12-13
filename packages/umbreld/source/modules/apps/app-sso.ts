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

type ImmichWebRegistration = Pick<ImmichWebClient, 'id' | 'confidential' | 'redirectUris'>
type ImmichWebClientReadback = {state: 'absent'} | {state: 'unowned'} | {state: 'owned'; client: ImmichWebClient}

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
	// Ownership comes from the scoped issuer authority, independent of ID and policy.
	readClient(id: ImmichWebClient['id']): Promise<ImmichWebClientReadback>
	// A concurrent registration must leave the existing client intact.
	createClientIfAbsent(client: ImmichWebRegistration): Promise<void>
	// Recheck ownership and the observed policy in the scoped issuer writer.
	// Preserve other fields when mapping the scopes change to the provider PUT.
	updateClientScopes(observed: ImmichWebClient, scopes: readonly string[]): Promise<void>
	// Recheck ownership and policy before releasing this client's secret.
	readClientSecret(expected: ImmichWebClient): Promise<string>
	// Apply the same OAuth settings safely on retry through protected delivery.
	writeOAuthSettings(settings: ImmichWebOAuthSettings): Promise<void>
}

async function callIssuer<T>(operation: () => Promise<T>, failure: string) {
	try {
		return await operation()
	} catch {
		throw new Error(failure)
	}
}

async function readOwnedClient(immich: ImmichWebSso) {
	const readback = await callIssuer(
		() => immich.readClient(IMMICH_WEB_CLIENT_ID),
		'Could not read the managed Immich Web client',
	)
	if (readback.state === 'unowned') throw new Error('Immich Web client ID is already in use')
	if (readback.state === 'absent') return null
	if (readback.state === 'owned' && readback.client?.id === IMMICH_WEB_CLIENT_ID) return readback.client
	throw new Error('Could not verify ownership of the managed Immich Web client')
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
	const authorizeTarget = async () => {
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
	}

	let client = await readOwnedClient(immich)
	if (!client) {
		await authorizeTarget()
		const {id, confidential, redirectUris} = expected
		await callIssuer(
			() => immich.createClientIfAbsent({id, confidential, redirectUris}),
			'Could not register the managed Immich Web client',
		)
		client = await readOwnedClient(immich)
	}
	// Pinned Rauthy POST applies the default scopes. Only that known intermediate
	// policy is eligible for the scoped PUT, including on retry after creation.
	const registrationDefaults = {...expected, scopes: [...expected.scopes, 'groups']}
	if (client && matchesClient(client, registrationDefaults)) {
		const observed = client
		await authorizeTarget()
		await callIssuer(
			() => immich.updateClientScopes(observed, expected.scopes),
			'Could not narrow the managed Immich Web client scopes',
		)
		client = await readOwnedClient(immich)
	}
	if (!client || !matchesClient(client, expected)) {
		throw new Error('Managed Immich Web client does not match the approved policy')
	}

	await authorizeTarget()
	const clientSecret = await callIssuer(
		() => immich.readClientSecret(expected),
		'Could not read the Immich Web client secret',
	)
	if (typeof clientSecret !== 'string' || !clientSecret.trim()) {
		throw new Error('Immich Web client secret is unavailable')
	}
	await authorizeTarget()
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
