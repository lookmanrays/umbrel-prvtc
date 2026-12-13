import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {createServer, type Server} from 'node:https'
import type {AddressInfo} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {getCACertificates, setDefaultCACertificates} from 'node:tls'

import cookieParser from 'cookie-parser'
import express from 'express'
import {exportJWK, generateKeyPair, SignJWT} from 'jose'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'
import {z} from 'zod'

import type Umbreld from '../../index.ts'
import createDashboardOidcRouter from '../server/dashboard-oidc.ts'
import AccountIdentity from '../user/account-identity.ts'
import FileStore from '../utilities/file-store.ts'
import {APP_GATEWAY_HTTPS_COOKIE_NAME} from './app-gateway-cookie.ts'
import Auth, {SESSION_DURATION} from './auth.ts'
import {BROWSER_SESSION_HTTPS_COOKIE_NAME} from './browser-session-cookie.ts'
import {createDashboardOidc, DASHBOARD_OIDC_CALLBACK, DASHBOARD_OIDC_PATH} from './dashboard-oidc.ts'

const clientId = 'synthetic-dashboard'
const clientSecret = 'synthetic-confidential-client'
const activeMember = 'Cedar'

type ProviderCase =
	| 'healthy'
	| 'discovery-unavailable'
	| 'issuer'
	| 'audience'
	| 'nonce'
	| 'signing-key'
	| 'other-algorithm'
	| 'expired'
	| 'password-only'
	| 'otp-only'

let lab: string
let dashboard: string
let issuer: string
let callback: string
let native: Auth
let nativeStore: Umbreld['store']
let servers: Server[]
let priorCertificates: string[]
let providerCase: ProviderCase
let selectedSubject: string
let authenticatedAt: number
let exchanges: number
const authorizations = new Map<string, URLSearchParams>()

function deferred() {
	let resolve!: () => void
	const promise = new Promise<void>((done) => (resolve = done))
	return {promise, resolve}
}

function listen(server: Server) {
	servers.push(server)
	return new Promise<string>((resolve) =>
		server.listen(0, '127.0.0.1', () => {
			resolve(`https://127.0.0.1:${(server.address() as AddressInfo).port}`)
		}),
	)
}

beforeEach(async () => {
	lab = await mkdtemp(join(tmpdir(), 'dashboard-oidc-'))
	servers = []
	providerCase = 'healthy'
	selectedSubject = 'fixture-owner'
	exchanges = 0
	authorizations.clear()
	execFileSync(
		'openssl',
		[
			'req',
			'-x509',
			'-newkey',
			'rsa:2048',
			'-nodes',
			'-days',
			'1',
			'-subj',
			'/CN=Umbrel synthetic OIDC fixture',
			'-addext',
			'subjectAltName=IP:127.0.0.1',
			'-keyout',
			join(lab, 'tls.key'),
			'-out',
			join(lab, 'tls.crt'),
		],
		{stdio: 'ignore'},
	)
	const tls = {key: await readFile(join(lab, 'tls.key')), cert: await readFile(join(lab, 'tls.crt'))}
	priorCertificates = getCACertificates('default')
	setDefaultCACertificates([...priorCertificates, tls.cert.toString()])
	const trusted = await generateKeyPair('EdDSA', {crv: 'Ed25519'})
	const other = await generateKeyPair('EdDSA', {crv: 'Ed25519'})
	const rsa = await generateKeyPair('RS256')
	const provider = express()
	issuer = `${await listen(createServer(tls, provider))}/auth/v1/`
	provider.get('/auth/v1/.well-known/openid-configuration', (_request, response) => {
		if (providerCase === 'discovery-unavailable') return response.sendStatus(503)
		return response.json({
			issuer,
			authorization_endpoint: issuer + 'oidc/authorize',
			token_endpoint: issuer + 'oidc/token',
			jwks_uri: issuer + 'oidc/certs',
			authorization_response_iss_parameter_supported: true,
			id_token_signing_alg_values_supported: ['EdDSA'],
			code_challenge_methods_supported: ['S256'],
			token_endpoint_auth_methods_supported: ['client_secret_post'],
		})
	})
	provider.get('/auth/v1/oidc/certs', async (_request, response) => {
		response.json({
			keys: [
				{...(await exportJWK(trusted.publicKey)), alg: 'EdDSA', kid: 'trusted'},
				{...(await exportJWK(rsa.publicKey)), alg: 'RS256', kid: 'rsa'},
			],
		})
	})
	provider.post('/auth/v1/oidc/token', express.urlencoded({extended: false}), async (request, response) => {
		exchanges++
		const {code, code_verifier, client_id, client_secret, redirect_uri, grant_type} = request.body
		const challenge = authorizations.get(code)
		authorizations.delete(code)
		if (
			!challenge ||
			client_id !== clientId ||
			client_secret !== clientSecret ||
			redirect_uri !== callback ||
			redirect_uri !== challenge.get('redirect_uri') ||
			grant_type !== 'authorization_code' ||
			challenge.get('code_challenge_method') !== 'S256' ||
			createHash('sha256').update(code_verifier).digest('base64url') !== challenge.get('code_challenge')
		) {
			return response.sendStatus(400)
		}
		authenticatedAt = Math.floor(Date.now() / 1000)
		const claims = {
			azp: clientId,
			typ: 'Id',
			auth_time: authenticatedAt,
			nonce: providerCase === 'nonce' ? 'different-authorization' : challenge.get('nonce'),
			amr: [providerCase === 'password-only' ? 'pwd' : providerCase === 'otp-only' ? 'otp' : 'mfa'],
			email: 'fixture-owner@identity.test',
			roles: ['rauthy_admin'],
		}
		const signer =
			providerCase === 'other-algorithm'
				? {alg: 'RS256', kid: 'rsa', key: rsa.privateKey}
				: providerCase === 'signing-key'
					? {alg: 'EdDSA', kid: 'other', key: other.privateKey}
					: {alg: 'EdDSA', kid: 'trusted', key: trusted.privateKey}
		const token = await new SignJWT(claims)
			.setProtectedHeader({alg: signer.alg, kid: signer.kid})
			.setIssuer(providerCase === 'issuer' ? issuer.slice(0, -1) : issuer)
			.setAudience(providerCase === 'audience' ? 'different-client' : clientId)
			.setSubject(selectedSubject)
			.setIssuedAt(authenticatedAt)
			.setExpirationTime(authenticatedAt + (providerCase === 'expired' ? -120 : 120))
			.sign(signer.key)
		return response.json({id_token: token})
	})

	const account = (name: string, subject: string, status = 'active') => ({
		name,
		hashedPassword: 'fixture',
		oidcLink: {version: 1, issuer, subject, status},
	})
	const user = account('Owner', 'fixture-owner')
	const members = [
		{id: activeMember, ...account('Member', 'fixture-member')},
		{id: 'Disabled', ...account('Disabled', 'fixture-disabled', 'disabled')},
		{id: 'Pending', ...account('Pending', 'fixture-pending', 'pending')},
		{id: 'Deleted', deleted: true, oidcLink: account('Deleted', 'fixture-deleted').oidcLink},
	]
	const accountStorePath = join(lab, 'accounts.yaml')
	await writeFile(accountStorePath, JSON.stringify({user, members}))
	const store: Umbreld['store'] = new FileStore({filePath: accountStorePath})
	nativeStore = store
	const identity = new AccountIdentity(store)
	native = new Auth({
		dataDirectory: lab,
		store,
		user: {
			identity,
			exists: async () => true,
			getMember: async (id: string) => members.find((record) => record.id === id),
		},
	} as unknown as Umbreld)
	await native.start()

	const app = express()
	dashboard = await listen(createServer(tls, app))
	callback = dashboard + DASHBOARD_OIDC_CALLBACK
	app.use(cookieParser())
	app.use('/held', createDashboardOidcRouter(native))
	app.use(
		DASHBOARD_OIDC_PATH,
		createDashboardOidcRouter(
			native,
			createDashboardOidc({
				issuer,
				clientId,
				clientSecret,
				redirectUri: callback,
				algorithm: 'EdDSA',
			}),
		),
	)
})

afterEach(async () => {
	await native?.stop()
	await Promise.all(
		servers.map(
			(server) =>
				new Promise<void>((resolve) => {
					server.close(() => resolve())
					server.closeAllConnections()
				}),
		),
	)
	setDefaultCACertificates(priorCertificates)
	await rm(lab, {recursive: true, force: true})
})

function post(path: string, cookie?: string, origin = dashboard) {
	return fetch(dashboard + DASHBOARD_OIDC_PATH + path, {
		method: 'POST',
		redirect: 'manual',
		headers: {Origin: origin, 'X-Umbrel-OIDC': '1', ...(cookie ? {Cookie: cookie} : {})},
	})
}

async function begin(name: string) {
	const response = await post('/start')
	expect(response.status).toBe(200)
	const trackingCookie = response.headers.getSetCookie()[0]!
	expect(trackingCookie).toMatch(/^__Host-.*; Path=\/;.*HttpOnly; Secure; SameSite=Lax/)
	const {authorizationUrl} = z.object({authorizationUrl: z.string()}).parse(await response.json())
	const parameters = new URL(authorizationUrl).searchParams
	expect(parameters.get('prompt')).toBe('login')
	expect(parameters.get('max_age')).toBe('0')
	expect(parameters.get('scope')).toBe('openid')
	expect(parameters.get('client_secret')).toBeNull()
	authorizations.set(name, parameters)
	const url = new URL(callback)
	url.search = new URLSearchParams({state: parameters.get('state')!, code: name, iss: issuer}).toString()
	return {
		cookie: trackingCookie.split(';')[0]!,
		finish: (cookie: string, target = url) => fetch(target, {redirect: 'manual', headers: {Cookie: cookie}}),
		url,
	}
}

test('default-off routes issue no OIDC state and native sessions retain their credentials', async () => {
	const held = await fetch(dashboard + '/held/start', {method: 'POST'})
	expect(held.status).toBe(404)
	expect(held.headers.getSetCookie()).toEqual([])
	const session = await native.createSession()
	await expect(
		native.authenticateDashboardCredentials(session.dashboardToken, session.browserSessionToken),
	).resolves.toMatchObject({accountId: '0'})
})

test('binds owner and member dashboard credentials to their own native sessions and caps renewal', async () => {
	for (const [subject, accountId] of [
		['fixture-owner', '0'],
		['fixture-member', activeMember],
	]) {
		selectedSubject = subject!
		const flow = await begin(subject!)
		const callbackResponse = await flow.finish(flow.cookie)
		expect(callbackResponse.status).toBe(303)
		expect(callbackResponse.headers.get('location')).toBe('/login/oidc-complete')
		expect(callbackResponse.headers.getSetCookie()).toEqual([])
		const completed = await post('/complete', flow.cookie)
		expect(completed.status).toBe(200)
		expect(completed.headers.get('cache-control')).toBe('no-store')
		const cookies = completed.headers.getSetCookie()
		const browserCookie = cookies.find((cookie) => cookie.startsWith(BROWSER_SESSION_HTTPS_COOKIE_NAME + '='))!
		expect(browserCookie).toMatch(/HttpOnly; Secure; SameSite=Lax/)
		expect(cookies.some((cookie) => cookie.startsWith(APP_GATEWAY_HTTPS_COOKIE_NAME + '='))).toBe(true)
		const browserToken = decodeURIComponent(browserCookie.split(';')[0]!.split('=')[1]!)
		const {dashboardToken} = z.object({dashboardToken: z.string()}).parse(await completed.json())
		await expect(native.authenticateDashboardCredentials(dashboardToken)).rejects.toThrow()
		const principal = await native.authenticateDashboardCredentials(dashboardToken, browserToken)
		expect(principal.accountId).toBe(accountId)
		await expect(native.renewSession(principal)).resolves.toMatchObject({
			expiresAt: authenticatedAt * 1000 + SESSION_DURATION,
		})
		expect((await post('/complete', flow.cookie)).status).toBe(401)
	}
})

test('requires the initiating browser, exact response issuer and one-time state and completion', async () => {
	expect((await post('/start', undefined, 'https://other.example.test')).status).toBe(403)
	const first = await begin('first')
	const second = await begin('second')
	expect((await fetch(first.url, {method: 'HEAD', headers: {Cookie: first.cookie}})).status).toBe(405)
	expect((await first.finish(second.cookie)).headers.get('location')).toBe('/login?oidc=failed')
	expect(exchanges).toBe(0)
	const otherIssuer = new URL(second.url)
	otherIssuer.searchParams.set('iss', issuer.slice(0, -1))
	expect((await second.finish(second.cookie, otherIssuer)).headers.get('location')).toBe('/login?oidc=failed')
	expect(exchanges).toBe(0)
	const callbacks = await Promise.all([first.finish(first.cookie), first.finish(first.cookie)])
	expect(callbacks.map((response) => response.headers.get('location')).sort()).toEqual([
		'/login/oidc-complete',
		'/login?oidc=failed',
	])
	expect(exchanges).toBe(1)
	const crossOrigin = await post('/complete', first.cookie, 'https://other.example.test')
	expect(crossOrigin.status).toBe(403)
	const completions = await Promise.all([post('/complete', first.cookie), post('/complete', first.cookie)])
	expect(completions.map((response) => response.status).sort()).toEqual([200, 401])
})

test('holds on provider failures, wrong signed claims or signing key, and missing or inactive native links', async () => {
	for (const value of [
		'discovery-unavailable',
		'issuer',
		'audience',
		'nonce',
		'signing-key',
		'other-algorithm',
		'expired',
		'password-only',
		'otp-only',
	] as const) {
		providerCase = value
		const flow = await begin(value)
		expect((await flow.finish(flow.cookie)).headers.get('location')).toBe('/login?oidc=failed')
		expect((await post('/complete', flow.cookie)).status).toBe(401)
	}
	providerCase = 'healthy'
	for (const subject of ['fixture-unlinked', 'fixture-disabled', 'fixture-pending', 'fixture-deleted']) {
		selectedSubject = subject
		const flow = await begin(subject)
		expect((await flow.finish(flow.cookie)).headers.get('location')).toBe('/login?oidc=failed')
		const result = await post('/complete', flow.cookie)
		expect(result.status).toBe(401)
		expect(result.headers.getSetCookie().some((cookie) => cookie.startsWith(BROWSER_SESSION_HTTPS_COOKIE_NAME))).toBe(
			false,
		)
	}
	await expect(readFile(join(lab, 'secrets/auth/sessions.yaml'))).rejects.toMatchObject({code: 'ENOENT'})
})

test('reads the current native link again when the browser completes the callback', async () => {
	selectedSubject = 'fixture-member'
	const flow = await begin('disable-before-completion')
	expect((await flow.finish(flow.cookie)).headers.get('location')).toBe('/login/oidc-complete')
	await nativeStore.getWriteLock(async ({get, set}) => {
		const members = (await get('members')) ?? []
		await set(
			'members',
			members.map((member) =>
				member.id === activeMember && member.oidcLink
					? {...member, oidcLink: {...member.oidcLink, status: 'disabled' as const}}
					: member,
			),
		)
	})
	expect((await post('/complete', flow.cookie)).status).toBe(401)
	await expect(readFile(join(lab, 'secrets/auth/sessions.yaml'))).rejects.toMatchObject({code: 'ENOENT'})
})

test('revoking account sessions invalidates an acquired handoff, even with no sessions to revoke', async () => {
	selectedSubject = 'fixture-member'
	const flow = await begin('before-revocation')
	expect((await flow.finish(flow.cookie)).headers.get('location')).toBe('/login/oidc-complete')
	await expect(native.revokeAllForAccount(activeMember)).resolves.toBe(0)
	const denied = await post('/complete', flow.cookie)
	expect(denied.status).toBe(401)
	expect(denied.headers.getSetCookie().some((cookie) => cookie.startsWith(BROWSER_SESSION_HTTPS_COOKIE_NAME))).toBe(
		false,
	)
	expect((await post('/complete', flow.cookie)).status).toBe(401)
	await expect(readFile(join(lab, 'secrets/auth/sessions.yaml'))).rejects.toMatchObject({code: 'ENOENT'})

	const fresh = await begin('after-revocation')
	expect((await fresh.finish(fresh.cookie)).headers.get('location')).toBe('/login/oidc-complete')
	expect((await post('/complete', fresh.cookie)).status).toBe(200)
})

test('a handoff that expires in the native write queue leaves the durable session file unchanged', async () => {
	const owner = await native.createSession()
	const sessionPath = join(lab, 'secrets/auth/sessions.yaml')
	const previous = await readFile(sessionPath)
	selectedSubject = 'fixture-member'
	const flow = await begin('queued-completion')
	expect((await flow.finish(flow.cookie)).headers.get('location')).toBe('/login/oidc-complete')

	const release = deferred()
	const queued = deferred()
	const getWriteLock = FileStore.prototype.getWriteLock
	const lockSpy = vi.spyOn(FileStore.prototype, 'getWriteLock').mockImplementation(function (
		this: typeof FileStore.prototype,
		job,
	) {
		if (this.filePath !== sessionPath) return getWriteLock.call(this, job)
		void getWriteLock.call(this, () => release.promise)
		const pending = getWriteLock.call(this, job)
		queued.resolve()
		return pending
	})
	const completion = post('/complete', flow.cookie)
	try {
		await Promise.race([
			queued.promise,
			completion.then(() => {
				throw new Error('Completion returned before entering the native session write queue')
			}),
		])
		const deadlinePassed = Date.now() + 61_000
		const clock = vi.spyOn(Date, 'now').mockReturnValue(deadlinePassed)
		try {
			release.resolve()
			const denied = await completion
			expect(denied.status).toBe(401)
			expect(denied.headers.getSetCookie().some((cookie) => cookie.startsWith(BROWSER_SESSION_HTTPS_COOKIE_NAME))).toBe(
				false,
			)
		} finally {
			clock.mockRestore()
		}
	} finally {
		release.resolve()
		lockSpy.mockRestore()
	}

	expect((await post('/complete', flow.cookie)).status).toBe(401)
	expect(await readFile(sessionPath)).toEqual(previous)
	await expect(
		native.authenticateDashboardCredentials(owner.dashboardToken, owner.browserSessionToken),
	).resolves.toMatchObject({
		accountId: '0',
	})
})
