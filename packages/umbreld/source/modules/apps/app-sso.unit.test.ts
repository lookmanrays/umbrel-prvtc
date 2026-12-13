import {isDeepStrictEqual} from 'node:util'

import {describe, expect, test, vi} from 'vitest'

import {OWNER_ACCOUNT_ID, type Principal} from '../auth/auth.ts'
import {prepareAppSso, type ImmichWebClient, type ImmichWebSso} from './app-sso.ts'
import {validateManifest} from './schema.ts'

const owner: Principal = {actor: 'account', sessionId: 'owner-session', accountId: OWNER_ACCOUNT_ID}
const issuer = 'https://issuer.example.test:8443/auth/v1/'
const appOrigin = 'https://immich.home.example.test'
const secret = 'fixture-client-secret'

function fixture(appId = 'immich', sso: unknown = 'immich-web') {
	let registered: ImmichWebClient | null = null
	let registrations = 0
	const app = {id: appId, readManifest: vi.fn(async () => validateManifest({id: appId, manifestVersion: 1, sso}))}
	const context = {
		apps: {getApp: vi.fn(() => app)},
		auth: {authorizeApp: vi.fn(async (principal: Principal) => principal)},
		lanIngress: {getAppSubdomainOrigin: vi.fn<() => string | undefined>(() => appOrigin)},
	}
	const immich = {
		app,
		issuer,
		readClient: vi.fn<ImmichWebSso['readClient']>(async () =>
			registered ? {state: 'owned', client: structuredClone(registered)} : {state: 'absent'},
		),
		createClientIfAbsent: vi.fn<ImmichWebSso['createClientIfAbsent']>(async (client) => {
			if (registered) return
			registered = {
				...structuredClone(client),
				enabled: true,
				flows: ['authorization_code'],
				scopes: ['openid', 'email', 'profile', 'groups'],
				defaultScopes: ['openid'],
				pkceMethods: ['S256'],
				idTokenAlgorithm: 'EdDSA',
				allowedOrigins: [],
				postLogoutRedirectUris: [],
			}
			registrations++
		}),
		updateClientScopes: vi.fn<ImmichWebSso['updateClientScopes']>(async (observed, scopes) => {
			const updated = {...observed, scopes}
			if (isDeepStrictEqual(registered, updated)) return
			if (!isDeepStrictEqual(registered, observed)) throw new Error('Client changed before update')
			registered = structuredClone(updated)
		}),
		readClientSecret: vi.fn<ImmichWebSso['readClientSecret']>(async (expected) => {
			if (!isDeepStrictEqual(registered, expected)) throw new Error('Client changed before secret read')
			return secret
		}),
		writeOAuthSettings: vi.fn<ImmichWebSso['writeOAuthSettings']>(async () => {}),
	}
	return {
		app,
		context,
		immich,
		prepare: (principal = owner) => prepareAppSso(context, principal, appId, immich),
		registrations: () => registrations,
	}
}

describe('app SSO preparation', () => {
	test('reuses one confidential web client across concurrent setup and retry', async () => {
		const {context, immich, prepare, registrations} = fixture()
		await expect(Promise.all([prepare(), prepare()])).resolves.toEqual(['immich-web-prepared', 'immich-web-prepared'])
		expect(registrations()).toBe(1)
		expect(immich.createClientIfAbsent).toHaveBeenCalledWith({
			id: 'umbrel-immich-web',
			confidential: true,
			redirectUris: [`${appOrigin}/auth/login`, `${appOrigin}/user-settings`],
		})
		expect(immich.updateClientScopes).toHaveBeenCalledWith(
			expect.objectContaining({id: 'umbrel-immich-web', scopes: ['openid', 'email', 'profile', 'groups']}),
			['openid', 'email', 'profile'],
		)
		expect(immich.readClientSecret).toHaveBeenCalledWith({
			id: 'umbrel-immich-web',
			enabled: true,
			confidential: true,
			redirectUris: [`${appOrigin}/auth/login`, `${appOrigin}/user-settings`],
			flows: ['authorization_code'],
			scopes: ['openid', 'email', 'profile'],
			defaultScopes: ['openid'],
			pkceMethods: ['S256'],
			idTokenAlgorithm: 'EdDSA',
			allowedOrigins: [],
			postLogoutRedirectUris: [],
		})
		expect(immich.writeOAuthSettings).toHaveBeenCalledWith({
			issuerUrl: `${issuer}.well-known/openid-configuration`,
			clientId: 'umbrel-immich-web',
			clientSecret: secret,
			scope: 'openid email profile',
			signingAlgorithm: 'EdDSA',
			tokenEndpointAuthMethod: 'client_secret_post',
			allowInsecureRequests: false,
			autoRegister: false,
			autoLaunch: false,
			mobileOverrideEnabled: false,
		})
		expect(context.auth.authorizeApp).toHaveBeenCalledWith(owner, 'immich')
		immich.createClientIfAbsent.mockClear()
		immich.updateClientScopes.mockClear()
		await expect(prepare()).resolves.toBe('immich-web-prepared')
		expect(immich.createClientIfAbsent).not.toHaveBeenCalled()
		expect(immich.updateClientScopes).not.toHaveBeenCalled()
	})

	test('retries a partially provisioned owned client and requires read-back before secret delivery', async () => {
		const {immich, prepare, registrations} = fixture()
		immich.updateClientScopes.mockRejectedValueOnce(new Error(secret))
		await expect(prepare()).rejects.toEqual(new Error('Could not narrow the managed Immich Web client scopes'))
		expect(registrations()).toBe(1)
		expect(immich.readClientSecret).not.toHaveBeenCalled()
		expect(immich.writeOAuthSettings).not.toHaveBeenCalled()

		immich.updateClientScopes.mockResolvedValueOnce(undefined)
		await expect(prepare()).rejects.toThrow('does not match the approved policy')
		expect(immich.readClientSecret).not.toHaveBeenCalled()
		expect(immich.writeOAuthSettings).not.toHaveBeenCalled()

		await expect(prepare()).resolves.toBe('immich-web-prepared')
		expect(immich.createClientIfAbsent).toHaveBeenCalledTimes(1)
		expect(immich.writeOAuthSettings).toHaveBeenCalledTimes(1)
	})

	test('refuses an unowned client before and after a registration race', async () => {
		const existing = fixture()
		existing.immich.readClient.mockResolvedValueOnce({state: 'unowned'})
		await expect(existing.prepare()).rejects.toThrow('already in use')
		expect(existing.immich.createClientIfAbsent).not.toHaveBeenCalled()
		expect(existing.immich.updateClientScopes).not.toHaveBeenCalled()
		expect(existing.immich.readClientSecret).not.toHaveBeenCalled()

		const raced = fixture()
		raced.immich.readClient.mockResolvedValueOnce({state: 'absent'}).mockResolvedValueOnce({state: 'unowned'})
		raced.immich.createClientIfAbsent.mockResolvedValueOnce(undefined)
		await expect(raced.prepare()).rejects.toThrow('already in use')
		expect(raced.registrations()).toBe(0)
		expect(raced.immich.updateClientScopes).not.toHaveBeenCalled()
		expect(raced.immich.readClientSecret).not.toHaveBeenCalled()
	})

	test('keeps a legacy app on the protected gateway with its own login', async () => {
		const {context, immich, prepare} = fixture('legacy-app', 'gateway-own-login')
		await expect(prepare()).resolves.toBe('gateway-own-login')
		expect(context.auth.authorizeApp).toHaveBeenCalledWith(owner, 'legacy-app')
		expect(immich.readClient).not.toHaveBeenCalled()
		expect(immich.writeOAuthSettings).not.toHaveBeenCalled()
		context.lanIngress.getAppSubdomainOrigin.mockReturnValue(undefined)
		await expect(prepare()).rejects.toThrow('ready HTTPS gateway route')
	})

	test('keeps old manifests valid and rejects declarations containing configuration', async () => {
		const context = fixture().context
		const app = {id: 'legacy', readManifest: vi.fn(async () => validateManifest({id: 'legacy', manifestVersion: 1}))}
		context.apps.getApp.mockReturnValue(app)
		await expect(prepareAppSso(context, owner, app.id)).resolves.toBe('unconfigured')
		expect(context.lanIngress.getAppSubdomainOrigin).not.toHaveBeenCalled()
		expect(() => validateManifest({manifestVersion: 1, sso: {mode: 'immich-web'}})).toThrow('SSO capability')
	})

	test('requires owner authorization, selected app identity, and exact HTTPS origins before provisioning', async () => {
		const {app, context, immich, prepare} = fixture()
		await expect(prepare({...owner, accountId: 'member'})).rejects.toThrow('Owner session required')
		await expect(prepare({...owner, actor: 'system'})).rejects.toThrow('Owner session required')
		context.auth.authorizeApp.mockRejectedValueOnce(new Error('Invalid session'))
		await expect(prepare()).rejects.toThrow('Invalid session')
		await expect(fixture('other-app').prepare()).rejects.toThrow('selected app')
		context.apps.getApp.mockReturnValueOnce({
			...app,
			readManifest: vi.fn(async () => validateManifest({id: 'other-app', manifestVersion: 1, sso: 'immich-web'})),
		})
		await expect(prepare()).rejects.toThrow('does not match')
		context.lanIngress.getAppSubdomainOrigin.mockReturnValueOnce(`${appOrigin}/albums`)
		await expect(prepare()).rejects.toThrow('ready HTTPS gateway route')
		context.apps.getApp.mockReturnValueOnce({...app})
		await expect(prepare()).rejects.toThrow('selected app')
		immich.issuer = issuer.slice(0, -1)
		await expect(prepare()).rejects.toThrow('canonical HTTPS issuer')
		expect(immich.readClient).not.toHaveBeenCalled()
	})

	test('holds on client policy drift or an unavailable secret without delivering settings', async () => {
		const {immich, prepare} = fixture()
		await prepare()
		const registered = await immich.readClient('umbrel-immich-web')
		if (registered.state !== 'owned') throw new Error('expected a registered fixture client')
		immich.readClientSecret.mockClear()
		immich.writeOAuthSettings.mockClear()
		immich.updateClientScopes.mockClear()
		immich.readClient.mockResolvedValueOnce({
			state: 'owned',
			client: {...registered.client, redirectUris: registered.client.redirectUris.slice(0, 1)},
		})
		await expect(prepare()).rejects.toThrow('does not match the approved policy')
		expect(immich.updateClientScopes).not.toHaveBeenCalled()
		expect(immich.readClientSecret).not.toHaveBeenCalled()
		immich.readClientSecret.mockResolvedValueOnce('')
		await expect(prepare()).rejects.toThrow('secret is unavailable')
		expect(immich.writeOAuthSettings).not.toHaveBeenCalled()
	})

	test('checks current authorization and target at registration and update', async () => {
		const beforeCreate = fixture()
		beforeCreate.context.auth.authorizeApp
			.mockResolvedValueOnce(owner)
			.mockRejectedValueOnce(new Error('Invalid session'))
		await expect(beforeCreate.prepare()).rejects.toThrow('Invalid session')
		expect(beforeCreate.immich.createClientIfAbsent).not.toHaveBeenCalled()

		const beforeUpdate = fixture()
		beforeUpdate.context.lanIngress.getAppSubdomainOrigin
			.mockReturnValueOnce(appOrigin)
			.mockReturnValueOnce(appOrigin)
			.mockReturnValueOnce(undefined)
		await expect(beforeUpdate.prepare()).rejects.toThrow('target changed')
		expect(beforeUpdate.registrations()).toBe(1)
		expect(beforeUpdate.immich.updateClientScopes).not.toHaveBeenCalled()
		expect(beforeUpdate.immich.readClientSecret).not.toHaveBeenCalled()
		await expect(beforeUpdate.prepare()).resolves.toBe('immich-web-prepared')
		expect(beforeUpdate.registrations()).toBe(1)
	})

	test('holds delivery after grant or target changes and retries a failed protected write with the same client', async () => {
		const {app, context, immich, prepare, registrations} = fixture()
		immich.readClientSecret.mockImplementationOnce(async () => {
			context.lanIngress.getAppSubdomainOrigin.mockReturnValueOnce(undefined)
			return secret
		})
		await expect(prepare()).rejects.toThrow('target changed')
		expect(immich.writeOAuthSettings).not.toHaveBeenCalled()
		immich.readClientSecret.mockImplementationOnce(async () => {
			app.readManifest.mockResolvedValueOnce(
				validateManifest({id: 'immich', manifestVersion: 1, sso: 'gateway-own-login'}),
			)
			return secret
		})
		await expect(prepare()).rejects.toThrow('target changed')
		expect(immich.writeOAuthSettings).not.toHaveBeenCalled()
		immich.readClientSecret.mockImplementationOnce(async () => {
			context.auth.authorizeApp.mockRejectedValueOnce(new Error('Invalid session'))
			return secret
		})
		await expect(prepare()).rejects.toThrow('Invalid session')
		expect(immich.writeOAuthSettings).not.toHaveBeenCalled()
		immich.writeOAuthSettings.mockRejectedValueOnce(new Error(secret))
		await expect(prepare()).rejects.toEqual(new Error('Could not deliver the Immich Web OAuth settings'))
		await expect(prepare()).resolves.toBe('immich-web-prepared')
		expect(registrations()).toBe(1)
	})
})
