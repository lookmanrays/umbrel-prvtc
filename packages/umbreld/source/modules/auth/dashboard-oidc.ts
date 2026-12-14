import {createHash, randomBytes} from 'node:crypto'
import {constants} from 'node:fs'
import {open} from 'node:fs/promises'
import {isAbsolute} from 'node:path'

import {createLocalJWKSet, jwtVerify} from 'jose'
import {z} from 'zod'

import {isValidMemberId, OWNER_USER_ID} from '../user/constants.ts'

export const DASHBOARD_OIDC_PATH = '/api/dashboard-oidc'
export const DASHBOARD_OIDC_CALLBACK = `${DASHBOARD_OIDC_PATH}/callback`
export const DASHBOARD_OIDC_FLOW_DURATION = 5 * 60_000
const CLOCK_SKEW = 30

const subjectSchema = z
	.string()
	.min(1)
	.max(255)
	.regex(/^[\x21-\x7e]+$/)

const configSchema = z
	.object({
		issuer: z.string().max(512),
		clientId: z.string().min(1).max(256),
		clientSecret: z.string().min(1).max(4096),
		redirectUri: z.string().max(512),
		algorithm: z.literal('EdDSA'),
		enrollmentSubjects: z
			.record(
				z.string().refine((id) => id === OWNER_USER_ID || isValidMemberId(id)),
				subjectSchema,
			)
			.optional(),
	})
	.strict()

const discoverySchema = z.object({
	issuer: z.string(),
	authorization_endpoint: z.string(),
	token_endpoint: z.string(),
	jwks_uri: z.string(),
	code_challenge_methods_supported: z.array(z.string()),
	token_endpoint_auth_methods_supported: z.array(z.string()),
	id_token_signing_alg_values_supported: z.array(z.string()),
	authorization_response_iss_parameter_supported: z.literal(true),
})

const tokenSchema = z.object({id_token: z.string().max(16_384)})
const jwksSchema = z.object({
	keys: z.array(z.object({kid: z.string().min(1)}).passthrough()).max(64),
})
const claimsSchema = z.object({
	sub: subjectSchema,
	aud: z.union([z.string(), z.tuple([z.string()])]),
	azp: z.string(),
	typ: z.literal('Id'),
	nonce: z.string(),
	iat: z.number().int(),
	exp: z.number().int(),
	auth_time: z.number().int(),
	amr: z.array(z.string()),
})

function exactHttps(value: string) {
	const url = new URL(value)
	if (url.protocol !== 'https:' || url.username || url.password || /[?#]/.test(value) || url.href !== value) {
		throw new Error('Expected a canonical HTTPS URL')
	}
	return url
}

export async function readDashboardOidc(path: string | undefined) {
	if (!path) return
	if (!isAbsolute(path)) throw new Error('Dashboard OIDC configuration path must be absolute')
	const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
	try {
		const info = await file.stat()
		if (!info.isFile() || info.uid !== 0 || (info.mode & 0o7777) !== 0o600 || info.size > 8192) {
			throw new Error('Dashboard OIDC configuration must be a private root-owned regular file')
		}
		return createDashboardOidc(JSON.parse(await file.readFile('utf8')))
	} finally {
		await file.close()
	}
}

export const randomOidcToken = () => randomBytes(32).toString('base64url')

async function json(url: string, init?: RequestInit): Promise<unknown> {
	const response = await fetch(url, {...init, redirect: 'error', signal: AbortSignal.timeout(5000)})
	if (!response.ok) throw new Error('Dashboard issuer request failed')
	return response.json()
}

export function createDashboardOidc(input: unknown) {
	const config = configSchema.parse(input)
	const issuer = exactHttps(config.issuer)
	const redirect = exactHttps(config.redirectUri)
	if (issuer.pathname !== '/auth/v1/' || redirect.pathname !== DASHBOARD_OIDC_CALLBACK) {
		throw new Error('Unexpected dashboard issuer or callback path')
	}
	const authorizeUrl = new URL('oidc/authorize', issuer)
	const tokenUrl = new URL('oidc/token', issuer).href
	const jwksUrl = new URL('oidc/certs', issuer).href
	const discoveryUrl = new URL('.well-known/openid-configuration', issuer).href

	const enrollmentSubjects = new Map(Object.entries(config.enrollmentSubjects ?? {}))
	return {
		enrollmentSubjectFor: (accountId: string) => enrollmentSubjects.get(accountId),
		issuer: config.issuer,
		origin: redirect.origin,
		begin() {
			const state = randomOidcToken()
			const nonce = randomOidcToken()
			const verifier = randomOidcToken()
			const authorization = new URL(authorizeUrl)
			authorization.search = new URLSearchParams({
				response_type: 'code',
				client_id: config.clientId,
				redirect_uri: config.redirectUri,
				scope: 'openid',
				state,
				nonce,
				code_challenge_method: 'S256',
				code_challenge: createHash('sha256').update(verifier).digest('base64url'),
				prompt: 'login',
				max_age: '0',
			}).toString()
			return {state, nonce, verifier, authorizationUrl: authorization.href, startedAt: Date.now()}
		},
		async exchange(code: string, {nonce, verifier, startedAt}: {nonce: string; verifier: string; startedAt: number}) {
			const metadata = discoverySchema.parse(await json(discoveryUrl))
			if (
				metadata.issuer !== config.issuer ||
				metadata.authorization_endpoint !== authorizeUrl.href ||
				metadata.token_endpoint !== tokenUrl ||
				metadata.jwks_uri !== jwksUrl ||
				!metadata.code_challenge_methods_supported.includes('S256') ||
				!metadata.token_endpoint_auth_methods_supported.includes('client_secret_post') ||
				!metadata.id_token_signing_alg_values_supported.includes(config.algorithm)
			) {
				throw new Error('Dashboard issuer metadata differs from the configured contract')
			}
			const {id_token} = tokenSchema.parse(
				await json(tokenUrl, {
					method: 'POST',
					body: new URLSearchParams({
						grant_type: 'authorization_code',
						client_id: config.clientId,
						client_secret: config.clientSecret,
						redirect_uri: config.redirectUri,
						code,
						code_verifier: verifier,
					}),
				}),
			)
			const {keys} = jwksSchema.parse(await json(jwksUrl))
			const verificationKeys = keys.filter(
				(key) =>
					key.kty === 'OKP' &&
					key.crv === 'Ed25519' &&
					key.alg === config.algorithm &&
					typeof key.x === 'string' &&
					key.d === undefined,
			)
			const {payload, protectedHeader} = await jwtVerify(id_token, createLocalJWKSet({keys: verificationKeys}), {
				algorithms: [config.algorithm],
				issuer: config.issuer,
				audience: config.clientId,
				maxTokenAge: '5m',
				clockTolerance: CLOCK_SKEW,
				requiredClaims: ['exp', 'iat', 'sub', 'nonce', 'auth_time'],
			})
			const claims = claimsSchema.parse(payload)
			const audience = typeof claims.aud === 'string' ? claims.aud : claims.aud[0]
			const authenticatedAt = claims.auth_time * 1000
			if (
				!protectedHeader.kid ||
				audience !== config.clientId ||
				claims.azp !== config.clientId ||
				claims.nonce !== nonce ||
				!claims.amr.includes('mfa') ||
				authenticatedAt < startedAt - CLOCK_SKEW * 1000 ||
				claims.auth_time > claims.iat
			) {
				throw new Error('Dashboard identity claims do not satisfy the login transaction')
			}
			return {
				identity: {issuer: config.issuer, subject: claims.sub},
				authenticatedAt,
				expiresAt: claims.exp * 1000,
			}
		},
	}
}
