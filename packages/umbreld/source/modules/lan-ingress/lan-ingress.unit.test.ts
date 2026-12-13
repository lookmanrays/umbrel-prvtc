import {execFile} from 'node:child_process'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import {once} from 'node:events'
import type {ConnectionOptions} from 'node:tls'
import {promisify} from 'node:util'

import {describe, expect, test, vi} from 'vitest'
import fse from 'fs-extra'
import getPort from 'get-port'
import {WebSocket, WebSocketServer} from 'ws'
import type {AppGatewayConfig} from '../app-gateway/app-gateway.ts'
import type {Principal} from '../auth/auth.ts'
import temporaryDirectory from '../utilities/temporary-directory.ts'

const {execaDollar, inspectContainer, getContainer, listContainers} = vi.hoisted(() => {
	const inspectContainer = vi.fn()
	return {
		execaDollar: vi.fn(),
		inspectContainer,
		getContainer: vi.fn((id: string) => ({inspect: () => inspectContainer(id)})),
		listContainers: vi.fn(),
	}
})

vi.mock('execa', () => ({$: execaDollar}))
vi.mock('node:dns/promises', () => ({lookup: vi.fn(async () => Promise.reject(new Error('ENOTFOUND')))}))
vi.mock('dockerode', () => ({
	default: vi.fn(function () {
		return {getContainer, listContainers}
	}),
}))

import LanIngress, {appAuthDashboardRedirect} from './lan-ingress.ts'

test('enforces app grants across public TLS and protected direct routes', async () => {
	const directory = temporaryDirectory()
	await directory.createRoot()
	const logger = {createChildLogger: () => logger, log: vi.fn(), error: vi.fn(), verbose: vi.fn()}
	const apps = {instances: [{id: 'photos', state: 'ready'}]}
	const member: Principal = {accountId: 'member', sessionId: 'test-session', actor: 'account'}
	const token = 'valid-test-session'
	let granted = false
	const auth = {
		authenticate: async (candidate: string | undefined) => {
			if (candidate !== token) throw new Error('Unauthorized')
			return member
		},
		authorizeApp: vi.fn(async (_principal: Principal, appId: string) => {
			if (appId !== 'photos' || !granted) throw new Error('App access denied')
		}),
		consumeAppHandoff: vi.fn(async (_appId: string, _handoff: string) => ({
			principal: member,
			appGatewayToken: token,
		})),
		appAccessRevision: 7,
		registerAppSocket: vi.fn(() => true),
	}
	vi.stubEnv('UMBREL_APP_SUBDOMAIN_DOMAIN', 'home.example.com')
	const ingress = new LanIngress({dataDirectory: await directory.create(), logger, apps, auth} as never)
	const internals = ingress as unknown as {
		createHttpsProxyServer(upstreamPort: number, options: {routeAppSubdomains: boolean}): Promise<https.Server>
		updateAppMuxServers(
			routes: Array<{id: string; publicPort: number; hiddenPort: number; gateway: AppGatewayConfig}>,
		): Promise<void>
		closeAllServers(): Promise<void>
	}
	const received: Array<{url?: string; headers: http.IncomingHttpHeaders}> = []
	const record = ({url, headers}: http.IncomingMessage) => received.push({url, headers})
	const app = http
		.createServer((request, response) => {
			record(request)
			response.end('application')
		})
		.listen(0, '127.0.0.1')
	const webSockets = new WebSocketServer({server: app})
	webSockets.on('connection', (socket, request) => {
		record(request)
		socket.send('application')
	})
	const dashboard = http.createServer((_request, response) => response.end('dashboard')).listen(0, '127.0.0.1')
	await Promise.all([once(app, 'listening'), once(dashboard, 'listening')])
	let listener: https.Server | undefined

	try {
		await fse.ensureDir(ingress.directory)
		await promisify(execFile)('openssl', [
			'req',
			'-x509',
			'-newkey',
			'rsa:2048',
			'-nodes',
			'-days',
			'1',
			'-subj',
			'/CN=umbrel.local',
			'-keyout',
			ingress.serverKeyPath,
			'-out',
			ingress.serverCertificatePath,
		])
		const ca = await fse.readFile(ingress.serverCertificatePath)
		const port = (dashboard.address() as net.AddressInfo).port
		listener = await internals.createHttpsProxyServer(port, {
			routeAppSubdomains: true,
		})
		listener.listen(0, '127.0.0.1')
		await once(listener, 'listening')
		const tlsPort = (listener.address() as net.AddressInfo).port
		const request = (
			host: string,
			{
				cookie,
				path = '/',
				body,
				port = tlsPort,
			}: {
				cookie?: string
				path?: string
				body?: URLSearchParams
				port?: number
			} = {},
		) =>
			new Promise<{
				status?: number
				location?: string
				cookies?: string[]
				body: string
			}>((resolve, reject) => {
				https
					.request(
						{
							host: '127.0.0.1',
							port,
							path,
							method: body ? 'POST' : 'GET',
							servername: 'umbrel.local',
							ca,
							headers: {
								host,
								...(cookie ? {cookie} : {}),
								...(body ? {'content-type': 'application/x-www-form-urlencoded'} : {}),
							},
							agent: false,
						},
						(response) => {
							let body = ''
							response.setEncoding('utf8')
							response.on('data', (chunk) => (body += chunk))
							response.on('end', () =>
								resolve({
									status: response.statusCode,
									location: response.headers.location,
									cookies: response.headers['set-cookie'],
									body,
								}),
							)
						},
					)
					.on('error', reject)
					.end(body?.toString())
			})

		expect((await request('home.example.com')).body).toBe('dashboard')
		expect((await request('photos.home.example.com')).status).toBe(404)
		const appPort = (app.address() as net.AddressInfo).port
		const portReservations = Array.from({length: 2}, () => net.createServer().listen(0, '127.0.0.1'))
		await Promise.all(portReservations.map((reservation) => once(reservation, 'listening')))
		const [publicPort, hiddenPort] = portReservations.map(
			(reservation) => (reservation.address() as net.AddressInfo).port,
		)
		await Promise.all(
			portReservations.map((reservation) => new Promise<void>((resolve) => reservation.close(() => resolve()))),
		)
		const configureRoute = (auth: boolean, trustUpstream = false) =>
			internals.updateAppMuxServers([
				{
					id: 'photos',
					publicPort,
					hiddenPort,
					gateway: {
						appId: 'photos',
						appName: 'Photos',
						appIcon: '',
						targetProtocol: 'http',
						targetHost: '127.0.0.1',
						targetPort: appPort,
						auth,
						authWhitelist: [],
						authBlacklist: [],
						trustUpstream,
						timeout: 0,
					},
				},
			])
		await configureRoute(false)
		expect(ingress.getAppSubdomainOrigin('photos')).toBe('https://photos.home.example.com')
		const host = 'photos.home.example.com'
		const path = '/albums/2026?view=grid&sort=date'
		const secureCookie = `__Host-UMBREL_APP_SESSION_HTTPS=${token}; app-view=grid`
		const denied = await request(host, {path, cookie: secureCookie})
		expect(denied.status).toBe(302)
		expect(denied.location).toBe(
			`https://home.example.com/app-auth?${new URLSearchParams({origin: 'subdomain', app: 'photos', path})}`,
		)
		expect(received).toHaveLength(0)
		granted = true
		const handoff = await request(host, {
			path: '/umbrel_/api/v1/auth/handoff',
			body: new URLSearchParams({handoff: 'test-handoff', r: path}),
		})
		expect(handoff).toMatchObject({status: 302, location: path})
		expect(handoff.cookies?.[0]).toContain(`__Host-UMBREL_APP_SESSION_HTTPS=${token}`)
		expect(handoff.cookies?.[0]).toContain('; Secure;')
		expect(auth.consumeAppHandoff).toHaveBeenCalledWith('photos', 'test-handoff')
		const allowed = await request(host, {path, cookie: secureCookie})
		expect(allowed).toMatchObject({status: 200, body: 'application'})
		expect(auth.authorizeApp).toHaveBeenCalledWith(member, 'photos')
		const tlsOptions: ConnectionOptions = {ca, servername: 'umbrel.local'}
		const socket = new WebSocket(`wss://127.0.0.1:${tlsPort}${path}`, {
			...tlsOptions,
			headers: {host, cookie: secureCookie},
		})
		try {
			const [message] = await once(socket, 'message')
			expect(message.toString()).toBe('application')
		} finally {
			socket.terminate()
		}
		expect(auth.registerAppSocket).toHaveBeenCalledWith(member, 'photos', expect.any(net.Socket), 7)
		expect(received).toHaveLength(2)
		for (const request of received) {
			expect(request).toMatchObject({
				url: path,
				headers: {
					cookie: 'app-view=grid',
					'x-forwarded-for': '127.0.0.1',
					'x-forwarded-host': host,
					'x-forwarded-proto': 'https',
				},
			})
			expect(request.headers).not.toHaveProperty('x-umbrel-lan-ingress')
		}
		const local = await fetch(`http://127.0.0.1:${publicPort}/`)
		expect(await local.text()).toBe('application')

		await internals.updateAppMuxServers([])
		await configureRoute(true)
		const localOrigin = `http://127.0.0.1:${publicPort}`
		const localUrl = `${localOrigin}${path}`
		const forwardingHeaders = {
			'x-forwarded-host': 'photos.proxy.example',
			'x-forwarded-proto': 'https',
			'x-forwarded-for': '192.0.2.10',
			forwarded: 'proto=https;host=photos.proxy.example',
		}
		const localHeaders = {...forwardingHeaders, cookie: `UMBREL_APP_SESSION=${token}; app-view=grid`}
		const direct = await fetch(localUrl, {redirect: 'manual'})
		expect(direct.status).toBe(302)
		expect(direct.headers.get('location')).toBe(
			`http://127.0.0.1:2000/app-auth?${new URLSearchParams({origin: 'host', app: 'photos', path})}`,
		)
		const directHttp = await fetch(localUrl, {
			headers: localHeaders,
			redirect: 'manual',
		})
		expect(await directHttp.text()).toBe('application')
		expect(received.at(-1)).toMatchObject({
			url: path,
			headers: {
				cookie: 'app-view=grid',
				'x-forwarded-host': `127.0.0.1:${publicPort}`,
				'x-forwarded-proto': 'http',
				'x-forwarded-for': '127.0.0.1',
			},
		})
		expect(received.at(-1)?.headers).not.toHaveProperty('forwarded')
		const directTls = await request(`127.0.0.1:${publicPort}`, {
			port: publicPort,
			path,
			cookie: secureCookie,
		})
		expect(directTls).toMatchObject({status: 200, body: 'application'})
		granted = false
		expect(
			(
				await request(`127.0.0.1:${publicPort}`, {
					port: publicPort,
					path,
					cookie: secureCookie,
				})
			).status,
		).toBe(302)

		await internals.updateAppMuxServers([])
		await configureRoute(true, true)
		const trustedLogin = await fetch(localUrl, {headers: forwardingHeaders, redirect: 'manual'})
		expect(trustedLogin.status).toBe(302)
		expect(trustedLogin.headers.get('location')).toBe(direct.headers.get('location'))
		const trustedHandoff = await fetch(`${localOrigin}/umbrel_/api/v1/auth/handoff`, {
			method: 'POST',
			headers: forwardingHeaders,
			body: new URLSearchParams({handoff: 'test-handoff', r: path}),
			redirect: 'manual',
		})
		expect(trustedHandoff.status).toBe(302)
		expect(trustedHandoff.headers.get('location')).toBe(path)
		expect(trustedHandoff.headers.get('set-cookie')).toMatch(new RegExp(`^UMBREL_APP_SESSION=${token};`))
		expect(trustedHandoff.headers.get('set-cookie')).not.toContain('; Secure;')
		granted = true
		const trustedHttp = await fetch(localUrl, {headers: localHeaders, redirect: 'manual'})
		expect(await trustedHttp.text()).toBe('application')
		const trustedSocket = new WebSocket(`ws://127.0.0.1:${publicPort}${path}`, {headers: localHeaders})
		try {
			const [message] = await once(trustedSocket, 'message')
			expect(message.toString()).toBe('application')
		} finally {
			trustedSocket.terminate()
		}
		for (const request of received.slice(-2)) {
			expect(request).toMatchObject({url: path, headers: {...forwardingHeaders, cookie: 'app-view=grid'}})
			expect(request.headers).not.toHaveProperty('x-umbrel-lan-ingress')
		}

		await internals.updateAppMuxServers([])
		expect(ingress.getAppSubdomainOrigin('photos')).toBeUndefined()
		expect((await request('photos.home.example.com')).status).toBe(404)
	} finally {
		for (const socket of webSockets.clients) socket.terminate()
		webSockets.close()
		await internals.closeAllServers()
		await Promise.all(
			[app, dashboard, listener].map((server) =>
				server ? new Promise<void>((resolve) => server.close(() => resolve())) : undefined,
			),
		)
		await directory.destroyRoot()
		vi.unstubAllEnvs()
	}
})

describe('app gateway TCP readiness', () => {
	function createIngress() {
		const logger = {createChildLogger: () => logger}
		return new LanIngress({dataDirectory: '/tmp', logger} as never)
	}

	const config = (targetPort: number) => ({targetHost: '127.0.0.1', targetPort}) as AppGatewayConfig

	test('waits for a closed TCP port, independently of another app, without requesting HTTP', async () => {
		const ingress = createIngress()
		const controller = new AbortController()
		const port = await getPort({host: '127.0.0.1'})
		const onRequest = vi.fn((_request, response) => response.writeHead(302, {location: '/login'}).end())
		const upstream = http.createServer(onRequest)
		const otherUpstream = http.createServer(onRequest).listen(0, '127.0.0.1')
		await once(otherUpstream, 'listening')
		let ready = false
		const waiting = ingress.waitForAppGateway('slow', config(port), {}, controller.signal).then(() => {
			ready = true
		})
		try {
			const otherPort = (otherUpstream.address() as net.AddressInfo).port
			await ingress.waitForAppGateway('fast', config(otherPort), {}, controller.signal)
			expect(ready).toBe(false)
			upstream.listen(port, '127.0.0.1')
			await once(upstream, 'listening')
			await waiting
			expect(ready).toBe(true)
			expect(onRequest).not.toHaveBeenCalled()
		} finally {
			controller.abort()
			await waiting.catch(() => {})
			await Promise.all(
				[upstream, otherUpstream].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
			)
		}
	})

	test('re-resolves a container address and aborts a pending wait promptly', async () => {
		const ingress = createIngress()
		const internals = ingress as unknown as {resolveAppTarget(): Promise<string | null>}
		const resolveTarget = vi
			.spyOn(internals, 'resolveAppTarget')
			.mockResolvedValueOnce(null)
			.mockResolvedValue('127.0.0.1')
		const controller = new AbortController()
		const upstream = net.createServer((socket) => socket.end()).listen(0, '127.0.0.1')
		await once(upstream, 'listening')
		try {
			await ingress.waitForAppGateway(
				'app',
				config((upstream.address() as net.AddressInfo).port),
				{},
				controller.signal,
			)
			expect(resolveTarget).toHaveBeenCalledTimes(2)
			resolveTarget.mockResolvedValue(null)
			const waiting = ingress.waitForAppGateway('app', config(1), {}, controller.signal)
			const cancelled = expect(waiting).rejects.toThrow(/abort/i)
			await new Promise((resolve) => setImmediate(resolve))
			controller.abort()
			await cancelled
		} finally {
			controller.abort()
			await new Promise<void>((resolve) => upstream.close(() => resolve()))
		}
	})
})

describe('LAN ingress shutdown', () => {
	test('drains an active HTTP response while closing an upgraded socket', async () => {
		let releaseResponse = () => {}
		const waitForRelease = new Promise<void>((resolve) => (releaseResponse = resolve))
		let markRequestStarted = () => {}
		const requestStarted = new Promise<void>((resolve) => (markRequestStarted = resolve))
		const server = http.createServer(async (_request, response) => {
			markRequestStarted()
			await waitForRelease
			response.end('accepted')
		})
		server.on('upgrade', (_request, socket) => {
			socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n')
		})
		const logger = {createChildLogger: () => logger}
		const ingress = new LanIngress({dataDirectory: '/tmp', logger} as never) as unknown as {
			trackServerSockets(server: http.Server): void
			closeServer(server: http.Server, options: {drainActiveResponses: boolean}): Promise<void>
		}
		ingress.trackServerSockets(server)
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
		const address = server.address()
		if (!address || typeof address === 'string') throw new Error('Test server did not bind a TCP port')
		const upgradedSocket = net.createConnection({host: '127.0.0.1', port: address.port})
		const upgradedSocketClosed = new Promise<void>((resolve) => upgradedSocket.once('close', resolve))
		upgradedSocket.write('GET /events HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n')
		await new Promise<void>((resolve) => upgradedSocket.once('data', () => resolve()))

		const responsePromise = fetch(`http://127.0.0.1:${address.port}`)
		await requestStarted
		const closeStartedAt = Date.now()
		const closePromise = ingress.closeServer(server, {drainActiveResponses: true})
		releaseResponse()

		const response = await responsePromise
		expect(await response.text()).toBe('accepted')
		await closePromise
		await upgradedSocketClosed
		expect(Date.now() - closeStartedAt).toBeLessThan(1000)
	})
})

describe('app auth navigation redirect', () => {
	test.each([
		{
			name: 'HTTP root',
			input: {protocol: 'http' as const, host: 'umbrel.local:2000', url: '/', method: 'GET', accept: 'text/html'},
			expected: 'http://umbrel.local/',
		},
		{
			name: 'HTTPS dashboard path',
			input: {
				protocol: 'https' as const,
				host: 'umbrel.local:2000',
				url: '/settings?dialog=about',
				method: 'GET',
				accept: 'text/html,application/xhtml+xml',
			},
			expected: 'https://umbrel.local/settings?dialog=about',
		},
		{
			name: 'IPv6 host',
			input: {protocol: 'http' as const, host: '[fd00::1]:2000', url: '/', method: 'GET', accept: 'text/html'},
			expected: 'http://[fd00::1]/',
		},
		{
			name: 'HTTP protocol-relative request target',
			input: {
				protocol: 'http' as const,
				host: 'umbrel.local:2000',
				url: '//attacker.example:2000/phish?from=umbrel',
				method: 'GET',
				accept: 'text/html',
			},
			expected: 'http://umbrel.local/phish?from=umbrel',
		},
		{
			name: 'HTTPS protocol-relative request target',
			input: {
				protocol: 'https' as const,
				host: 'umbrel.local:2000',
				url: '//attacker.example:2000/phish?from=umbrel',
				method: 'GET',
				accept: 'text/html',
			},
			expected: 'https://umbrel.local/phish?from=umbrel',
		},
	])('redirects a $name navigation to the main dashboard origin', ({input, expected}) => {
		expect(appAuthDashboardRedirect(input)).toBe(expected)
	})

	test.each([
		{
			name: 'allowed app-auth page',
			input: {
				protocol: 'http' as const,
				host: 'umbrel.local:2000',
				url: '/app-auth?app=files',
				method: 'GET',
				accept: 'text/html',
			},
		},
		{
			name: 'Tor auth hidden service',
			input: {
				protocol: 'http' as const,
				host: `${'a'.repeat(56)}.onion`,
				url: '/',
				method: 'GET',
				accept: 'text/html',
			},
		},
		{
			name: 'API request',
			input: {
				protocol: 'http' as const,
				host: 'umbrel.local:2000',
				url: '/unexpected',
				method: 'POST',
				accept: 'application/json',
			},
		},
	])('does not redirect an $name', ({input}) => {
		expect(appAuthDashboardRedirect(input)).toBeUndefined()
	})
})

describe('LAN ingress app targets', () => {
	function createIngress() {
		const logger = {createChildLogger: () => logger}
		return new LanIngress({dataDirectory: '/tmp', logger} as never) as unknown as {
			inspectContainerAddress(container: string): Promise<string | null>
			resolveAppTarget(appId: string, host: string, compose: unknown): Promise<string | null>
		}
	}
	const networks = (Networks: Record<string, {IPAddress: string}>) => ({NetworkSettings: {Networks}})
	const notFound = () => Object.assign(new Error('no such container'), {statusCode: 404})

	test('resolves a compose container on the Umbrel network', async () => {
		inspectContainer.mockResolvedValue(
			networks({other_network: {IPAddress: '172.18.0.2'}, umbrel_main_network: {IPAddress: '10.21.0.3'}}),
		)

		await expect(createIngress().inspectContainerAddress('transmission_server_1')).resolves.toBe('10.21.0.3')
		expect(getContainer).toHaveBeenLastCalledWith('transmission_server_1')
	})

	test('treats a missing container or one without an address as unavailable', async () => {
		const ingress = createIngress()
		inspectContainer.mockRejectedValueOnce(notFound())
		await expect(ingress.inspectContainerAddress('gone_web_1')).resolves.toBeNull()
		inspectContainer.mockResolvedValueOnce(networks({umbrel_main_network: {IPAddress: ''}}))
		await expect(ingress.inspectContainerAddress('starting_web_1')).resolves.toBeNull()
		inspectContainer.mockResolvedValueOnce({NetworkSettings: {}})
		await expect(ingress.inspectContainerAddress('host_network_1')).resolves.toBeNull()
	})

	test('escapes the container name in the API request', async () => {
		inspectContainer.mockRejectedValue(notFound())

		await expect(createIngress().inspectContainerAddress('my app/../web?x')).resolves.toBeNull()
		expect(getContainer).toHaveBeenLastCalledWith('my%20app%2F..%2Fweb%3Fx')
	})

	test('falls back to the running compose service container', async () => {
		inspectContainer.mockImplementation(async (id: string) => {
			if (id === 'abc123') return networks({umbrel_main_network: {IPAddress: '10.21.0.7'}})
			throw notFound()
		})
		listContainers.mockResolvedValue([{Id: 'abc123'}, {Id: 'older'}])

		await expect(createIngress().resolveAppTarget('files', 'web', {services: {web: {}}})).resolves.toBe('10.21.0.7')
		expect(listContainers).toHaveBeenLastCalledWith({
			filters: JSON.stringify({label: ['com.docker.compose.project=files', 'com.docker.compose.service=web']}),
		})
	})

	// Every docker CLI call forks umbreld and blocks its event loop until the child
	// exec's. These lookups run once a second per waiting app and for every app on
	// each refresh, so they must stay in-process.
	test('looks up containers without spawning processes', async () => {
		inspectContainer.mockRejectedValue(notFound())
		listContainers.mockRejectedValue(new Error('Docker is down'))
		execaDollar.mockClear()

		await expect(createIngress().resolveAppTarget('files', 'web', {services: {web: {}}})).resolves.toBeNull()
		expect(execaDollar).not.toHaveBeenCalled()
	})

	test('coalesces failures and refreshes as soon as a replacement container gets a new IP', async () => {
		const logger = {createChildLogger: () => logger, log: vi.fn(), error: vi.fn()}
		const ingress = new LanIngress({dataDirectory: '/tmp', logger} as never)
		const internals = ingress as unknown as {
			resolveAppTarget(appId: string, host: string, compose: unknown): Promise<string | null>
			requestAppTargetRecovery(config: {
				appId: string
				targetHost: string
				targetAddress: string
			}): Promise<void> | undefined
		}
		const resolveTarget = vi
			.spyOn(internals, 'resolveAppTarget')
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce('10.21.0.9')
		const refresh = vi.spyOn(ingress, 'refresh').mockResolvedValue()
		const config = {appId: 'files', targetHost: 'files_web_1', targetAddress: '10.21.0.3'}

		const recovery = internals.requestAppTargetRecovery(config)
		expect(internals.requestAppTargetRecovery(config)).toBe(recovery)
		await recovery

		expect(resolveTarget).toHaveBeenCalledTimes(2)
		expect(refresh).toHaveBeenCalledTimes(1)

		// Further failures during the cooldown do not start another Docker probe.
		expect(internals.requestAppTargetRecovery(config)).toBeUndefined()
		expect(resolveTarget).toHaveBeenCalledTimes(2)
	})
})
