import {execFile} from 'node:child_process'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import {once} from 'node:events'
import {promisify} from 'node:util'

import {describe, expect, test, vi} from 'vitest'
import fse from 'fs-extra'
import getPort from 'get-port'
import type {AppGatewayConfig} from '../app-gateway/app-gateway.ts'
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

test('routes ready apps on the shared TLS listener and drops the host when the app is removed', async () => {
	const directory = temporaryDirectory()
	await directory.createRoot()
	const logger = {createChildLogger: () => logger, log: vi.fn(), error: vi.fn(), verbose: vi.fn()}
	const apps = {instances: [{id: 'photos', state: 'ready'}]}
	const auth = {
		authenticate: async (token: string | undefined) => {
			if (token !== 'valid-test-session') throw new Error('Unauthorized')
			return {accountId: 'owner'}
		},
		authorizeApp: vi.fn(),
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
	const app = http.createServer((_request, response) => response.end('application')).listen(0, '127.0.0.1')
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
		listener = await internals.createHttpsProxyServer(port, {routeAppSubdomains: true})
		listener.listen(0, '127.0.0.1')
		await once(listener, 'listening')
		const tlsPort = (listener.address() as net.AddressInfo).port
		const request = (host: string, cookie?: string) =>
			new Promise<{status?: number; location?: string; body: string}>((resolve, reject) => {
				https
					.get(
						{
							host: '127.0.0.1',
							port: tlsPort,
							servername: 'umbrel.local',
							ca,
							headers: {host, ...(cookie ? {cookie} : {})},
							agent: false,
						},
						(response) => {
							let body = ''
							response.setEncoding('utf8')
							response.on('data', (chunk) => (body += chunk))
							response.on('end', () =>
								resolve({status: response.statusCode, location: response.headers.location, body}),
							)
						},
					)
					.on('error', reject)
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
		await internals.updateAppMuxServers([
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
					auth: false,
					authWhitelist: ['*'],
					authBlacklist: [],
					trustUpstream: false,
					timeout: 0,
				},
			},
		])
		expect(ingress.getAppSubdomainOrigin('photos')).toBe('https://photos.home.example.com')
		const denied = await request('photos.home.example.com')
		expect(denied.status).toBe(302)
		expect(denied.location).toBe('https://home.example.com/app-auth?origin=subdomain&app=photos&path=%2F')
		const allowed = await request('photos.home.example.com', '__Host-UMBREL_APP_SESSION_HTTPS=valid-test-session')
		expect(allowed).toMatchObject({status: 200, body: 'application'})
		expect(auth.authorizeApp).toHaveBeenCalledWith({accountId: 'owner'}, 'photos')
		const local = await fetch(`http://127.0.0.1:${publicPort}/`)
		expect(await local.text()).toBe('application')

		await internals.updateAppMuxServers([])
		expect(ingress.getAppSubdomainOrigin('photos')).toBeUndefined()
		expect((await request('photos.home.example.com')).status).toBe(404)
	} finally {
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
