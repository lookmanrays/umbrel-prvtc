import express from 'express'

import type Umbreld from '../../index.ts'
import {setAppGatewayCookie} from '../auth/app-gateway-cookie.ts'
import {setBrowserSessionCookie} from '../auth/browser-session-cookie.ts'
import {
	DASHBOARD_OIDC_CALLBACK,
	DASHBOARD_OIDC_FLOW_DURATION,
	randomOidcToken,
	type createDashboardOidc,
} from '../auth/dashboard-oidc.ts'

const FLOW_COOKIE = '__Host-UMBREL_DASHBOARD_OIDC'
const FLOW_COOKIE_OPTIONS = {secure: true, httpOnly: true, sameSite: 'lax', path: '/'} as const
const MAX_FLOWS = 128
const COMPLETION_DURATION = 60_000
const LOGIN_FAILURE = '/login?oidc=failed'
const LOGIN_COMPLETION = '/login/oidc-complete'

type DashboardOidc = ReturnType<typeof createDashboardOidc>
type Flow =
	| {phase: 'authorize'; expiresAt: number; challenge: ReturnType<DashboardOidc['begin']>}
	| {
			phase: 'complete'
			expiresAt: number
			handoff: NonNullable<Awaited<ReturnType<Umbreld['auth']['acquireOidcBrowserHandoff']>>>
	  }

export default function createDashboardOidcRouter(auth: Umbreld['auth'], oidc?: DashboardOidc) {
	const router = express.Router()
	const host = oidc && new URL(oidc.origin).host
	router.use((request, response, next) => {
		response.set({'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer'})
		if (!oidc || !request.secure || request.get('host') !== host) return response.sendStatus(404)
		next()
	})
	if (!oidc) return router

	const flows = new Map<string, Flow>()
	const cookie = (request: express.Request): string => {
		const value = request.cookies?.[FLOW_COOKIE]
		return typeof value === 'string' ? value : ''
	}
	const readFlow = (id: string) => {
		const flow = flows.get(id)
		if (flow && flow.expiresAt > Date.now()) return flow
		flows.delete(id)
	}
	const sameOriginPost = (request: express.Request) =>
		request.get('origin') === oidc.origin && request.get('x-umbrel-oidc') === '1'

	router.get('/status', (_request, response) => response.json({enabled: true}))

	router.post('/start', (request, response) => {
		if (!sameOriginPost(request)) return response.sendStatus(403)
		const now = Date.now()
		for (const [id, flow] of flows) {
			if (flow.expiresAt <= now) flows.delete(id)
		}
		flows.delete(cookie(request))
		if (flows.size >= MAX_FLOWS) return response.sendStatus(429)
		const id = randomOidcToken()
		const challenge = oidc.begin()
		flows.set(id, {phase: 'authorize', expiresAt: now + DASHBOARD_OIDC_FLOW_DURATION, challenge})
		response.cookie(FLOW_COOKIE, id, {...FLOW_COOKIE_OPTIONS, maxAge: DASHBOARD_OIDC_FLOW_DURATION})
		response.json({authorizationUrl: challenge.authorizationUrl})
	})

	router.get('/callback', async (request, response) => {
		if (request.method !== 'GET') return response.sendStatus(405)
		const [path, query] = request.originalUrl.split('?', 2)
		if (path !== DASHBOARD_OIDC_CALLBACK) return response.redirect(303, LOGIN_FAILURE)
		const params = new URLSearchParams(query)
		const id = cookie(request)
		const flow = readFlow(id)
		const states = params.getAll('state')
		if (flow?.phase !== 'authorize' || states.length !== 1 || states[0] !== flow.challenge.state) {
			return response.redirect(303, LOGIN_FAILURE)
		}
		// Delete before exchange. A duplicate callback cannot retry the code or
		// consume the new browser handoff.
		flows.delete(id)
		const codes = params.getAll('code')
		const issuers = params.getAll('iss')
		try {
			if (
				params.has('error') ||
				issuers.length !== 1 ||
				issuers[0] !== oidc.issuer ||
				codes.length !== 1 ||
				!codes[0] ||
				codes[0].length > 4096
			) {
				throw new Error('Invalid dashboard authorization response')
			}
			const {identity, authenticatedAt, expiresAt: tokenExpiry} = await oidc.exchange(codes[0], flow.challenge)
			const expiresAt = Math.min(flow.expiresAt, Date.now() + COMPLETION_DURATION, tokenExpiry)
			const handoff = await auth.acquireOidcBrowserHandoff({identity, authenticatedAt, validUntil: expiresAt})
			if (!handoff || flows.size >= MAX_FLOWS) throw new Error('Dashboard login is unavailable')
			flows.set(id, {phase: 'complete', expiresAt, handoff})
			return response.redirect(303, LOGIN_COMPLETION)
		} catch {
			response.clearCookie(FLOW_COOKIE, FLOW_COOKIE_OPTIONS)
			return response.redirect(303, LOGIN_FAILURE)
		}
	})

	router.post('/complete', async (request, response) => {
		if (!sameOriginPost(request)) return response.sendStatus(403)
		const id = cookie(request)
		const flow = readFlow(id)
		if (flow?.phase !== 'complete') return response.sendStatus(401)
		flows.delete(id)
		response.clearCookie(FLOW_COOKIE, FLOW_COOKIE_OPTIONS)
		try {
			const session = await auth.createOidcBrowserSession(flow.handoff, request.get('user-agent'))
			if (!session) return response.sendStatus(401)
			const expires = new Date(session.expiresAt)
			setAppGatewayCookie(response, request, session.appGatewayToken, expires)
			setBrowserSessionCookie(response, request, session.browserSessionToken, expires)
			return response.json({dashboardToken: session.dashboardToken})
		} catch {
			return response.sendStatus(401)
		}
	})
	return router
}
