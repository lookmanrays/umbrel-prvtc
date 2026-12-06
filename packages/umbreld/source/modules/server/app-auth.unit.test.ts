import {once} from 'node:events'
import type {AddressInfo} from 'node:net'
import nodePath from 'node:path'

import express from 'express'
import cookieParser from 'cookie-parser'
import fse from 'fs-extra'
import got from 'got'
import {afterAll, beforeAll, describe, expect, test, vi} from 'vitest'

import Umbreld from '../../index.ts'
import temporaryDirectory from '../utilities/temporary-directory.ts'
import {resolveWallpaperAppearance} from '../user/wallpapers.ts'
import createAppAuthRouter, {rewriteAppAuthDevProxyPath} from './app-auth.ts'

const accountAvatarPath = (umbreld: Umbreld, userId: string, hash: string) =>
	nodePath.join(umbreld.dataDirectory, 'avatars', userId, `${hash}.webp`)

describe('app auth development proxy', () => {
	test.each([
		['/', '/app-auth/'],
		['/?origin=host&app=files', '/app-auth/?origin=host&app=files'],
		['/app-auth', '/app-auth/'],
		['/app-auth?origin=host', '/app-auth/?origin=host'],
		['/app-auth/', '/app-auth/'],
		['/app-auth/?origin=tor', '/app-auth/?origin=tor'],
		['/app-auth/src/app-auth.tsx', '/src/app-auth.tsx'],
		['/app-auth/@vite/client?direct', '/@vite/client?direct'],
		['/src/app-auth.tsx', '/src/app-auth.tsx'],
		['/@vite/client', '/@vite/client'],
	])('rewrites %s to %s', (input, expected) => {
		expect(rewriteAppAuthDevProxyPath(input)).toBe(expected)
	})
})

describe('app auth account avatars', () => {
	const directory = temporaryDirectory()
	const hash = 'a'.repeat(64)
	const image = Buffer.from('app-auth-avatar')
	let server: ReturnType<express.Express['listen']>
	let origin: string

	beforeAll(async () => {
		await directory.createRoot()
		const umbreld = new Umbreld({dataDirectory: await directory.create()})
		await umbreld.store.set('user', {
			name: 'Owner',
			hashedPassword: 'unused',
			wallpaper: '16',
			avatarHash: hash,
		})
		await fse.outputFile(accountAvatarPath(umbreld, '0', hash), image)

		const app = express()
		app.use(createAppAuthRouter(umbreld))
		server = app.listen(0, '127.0.0.1')
		await once(server, 'listening')
		origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
	})

	afterAll(async () => {
		await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
		await directory.destroyRoot()
	})

	test('returns app-auth-relative account URLs without exposing storage metadata', async () => {
		const response = await got(`${origin}/v1/account/accounts`, {responseType: 'json'})
		expect(response.headers['cache-control']).toBe('no-store')
		expect(response.body).toEqual([
			expect.objectContaining({
				userId: '0',
				wallpaper: resolveWallpaperAppearance('16'),
				avatarUrl: `/v1/account/avatar/0/${hash}.webp`,
			}),
		])
		expect(JSON.stringify(response.body)).not.toContain('avatarHash')
	})

	test('serves the same immutable bytes without inheriting the JSON no-store policy', async () => {
		const response = await got(`${origin}/v1/account/avatar/0/${hash}.webp`, {responseType: 'buffer'})
		expect(response.body).toEqual(image)
		expect(response.headers['cache-control']).toBe('private, max-age=31536000, immutable')
		expect(response.headers.etag).toBe(`"${hash}"`)
		expect(response.headers['x-content-type-options']).toBe('nosniff')
	})

	test('returns the account wallpaper appearance', async () => {
		const response = await got(`${origin}/v1/account/wallpaper`, {responseType: 'json'})
		expect(response.body).toEqual(resolveWallpaperAppearance('16'))
	})
})

test('returns an app-bound HTTPS handoff only on the configured public dashboard host', async () => {
	const issueAppHandoff = vi.fn(async () => 'one-time-code')
	const umbreld = {
		lanIngress: {
			appSubdomains: {domain: 'home.example.com'},
			getAppSubdomainOrigin: (appId: string) => (appId === 'photos' ? 'https://photos.home.example.com' : undefined),
		},
		auth: {authenticate: vi.fn(), issueAppHandoff},
	} as unknown as Umbreld

	const app = express()
	app.use(cookieParser())
	app.set('trust proxy', 'loopback')
	app.use((_request, response, next) => {
		response.set('Content-Security-Policy', "form-action 'self'")
		next()
	})
	app.use('/app-auth', createAppAuthRouter(umbreld))
	const server = app.listen(0, '127.0.0.1')
	await once(server, 'listening')
	try {
		const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/app-auth/v1/account/session`
		const options = {
			searchParams: {origin: 'subdomain', app: 'photos', path: '/albums?order=new'},
			headers: {
				host: 'home.example.com',
				cookie: '__Host-UMBREL_APP_SESSION_HTTPS=test-session',
				'x-forwarded-proto': 'https',
			},
			throwHttpErrors: false,
		}
		const response = await got(url, options)
		expect(response.statusCode).toBe(200)
		expect(response.headers['content-security-policy']).toBe("form-action 'self' https://photos.home.example.com")
		expect(JSON.parse(response.body)).toEqual({
			url: 'https://photos.home.example.com/umbrel_/api/v1/auth/handoff',
			params: {r: '/albums?order=new', handoff: 'one-time-code'},
		})
		expect(issueAppHandoff).toHaveBeenCalledWith('photos', 'test-session')

		const wrongHost = await got(url, {...options, headers: {...options.headers, host: 'different.example.com'}})
		expect(wrongHost.statusCode).toBe(403)
		const insecure = await got(url, {
			...options,
			headers: {host: 'home.example.com', cookie: 'UMBREL_APP_SESSION=test-session'},
		})
		expect(insecure.statusCode).toBe(403)
		expect(insecure.headers['set-cookie']).toBeUndefined()
		const missing = await got(url, {...options, searchParams: {...options.searchParams, app: 'uninstalled'}})
		expect(missing.statusCode).toBe(403)
		expect(issueAppHandoff).toHaveBeenCalledTimes(1)
	} finally {
		await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
	}
})
