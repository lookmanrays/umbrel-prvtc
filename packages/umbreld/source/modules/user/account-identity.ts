import {z} from 'zod'

import type Umbreld from '../../index.ts'
import {isValidMemberId, OWNER_USER_ID} from './constants.ts'

const oidcSubjectSchema = z.object({
	issuer: z.string().refine((issuer) => {
		return /^https:\/\/[^/@]+(?:\/|$)/.test(issuer) && !/[\s\\?#]/.test(issuer) && URL.canParse(issuer)
	}),
	subject: z
		.string()
		.min(1)
		.max(255)
		.regex(/^[\x00-\x7f]+$/),
})

const accountLinkSchema = oidcSubjectSchema
	.extend({
		version: z.literal(1),
		status: z.enum(['active', 'pending', 'disabled']),
	})
	.strict()

export type AccountId = string
export type OidcSubject = z.infer<typeof oidcSubjectSchema>
export type AccountLink = z.infer<typeof accountLinkSchema>

export type AccountAccess = {
	accountId: AccountId
	role: 'owner' | 'member'
	status: AccountLink['status'] | 'deleted'
	oidcSubject?: OidcSubject
}

const activeAccountSchema = z.object({
	name: z.string().min(1),
	hashedPassword: z.string().min(1),
	oidcLink: accountLinkSchema.optional(),
})

const memberIdSchema = z.string().refine(isValidMemberId)

const accountStateSchema = z.object({
	user: activeAccountSchema,
	members: z
		.array(
			z.union([
				activeAccountSchema.extend({id: memberIdSchema, deleted: z.undefined()}),
				z.object({id: memberIdSchema, deleted: z.literal(true), oidcLink: accountLinkSchema.optional()}),
			]),
		)
		.default([]),
})

const subjectKey = ({issuer, subject}: OidcSubject) => JSON.stringify([issuer, subject])

export function readAccounts(store: unknown) {
	const result = accountStateSchema.safeParse(store)
	if (!result.success) return undefined

	const byId = new Map<AccountId, AccountAccess>()
	const bySubject = new Map<string, AccountAccess>()
	const records = [{id: OWNER_USER_ID, deleted: undefined, oidcLink: result.data.user.oidcLink}, ...result.data.members]
	for (const {id, deleted, oidcLink} of records) {
		if (byId.has(id)) return undefined
		const access: AccountAccess = {
			accountId: id,
			role: id === OWNER_USER_ID ? 'owner' : 'member',
			status: deleted ? 'deleted' : (oidcLink?.status ?? 'active'),
		}
		if (oidcLink) {
			const {issuer, subject} = oidcLink
			const key = subjectKey({issuer, subject})
			if (bySubject.has(key)) return undefined
			bySubject.set(key, access)
			if (!deleted) access.oidcSubject = {issuer, subject}
		}
		byId.set(id, access)
	}
	return {byId, bySubject}
}

// Internal User boundary. The caller must verify the OIDC transaction and
// authorize enrollment before binding an issuer/subject to a native account.
export default class AccountIdentity {
	#store: Umbreld['store']

	constructor(store: Umbreld['store']) {
		this.#store = store
	}

	async getAccountAccess(accountId: AccountId): Promise<AccountAccess | undefined> {
		return readAccounts(await this.#store.get())?.byId.get(accountId)
	}

	async resolveOidcSubject(subject: OidcSubject): Promise<AccountAccess | undefined> {
		const parsed = oidcSubjectSchema.safeParse(subject)
		if (!parsed.success) return undefined
		const access = readAccounts(await this.#store.get())?.bySubject.get(subjectKey(parsed.data))
		return access?.status === 'active' ? access : undefined
	}

	async bindVerifiedSubject(
		accountId: AccountId,
		subject: OidcSubject,
		guard?: {
			withSessionLock: (commit: () => Promise<void>) => Promise<void>
			beforeCommit: () => void
		},
	): Promise<void> {
		const parsed = oidcSubjectSchema.safeParse(subject)
		if (!parsed.success) throw new Error('Invalid OIDC identity')
		const key = subjectKey(parsed.data)

		await this.#store.getWriteLock(async ({get, set}) => {
			const commit = async () => {
				guard?.beforeCommit()
				const store = await get()
				const accounts = readAccounts(store)
				if (!accounts) throw new Error('Invalid account identity state')

				const account = accounts.byId.get(accountId)
				if (account?.status !== 'active') throw new Error('Account is unavailable for linking')

				const linked = accounts.bySubject.get(key)
				if (linked?.accountId === accountId) {
					guard?.beforeCommit()
					return
				}
				if (linked || account.oidcSubject) throw new Error('Account identity link conflicts with an existing link')

				const oidcLink: AccountLink = {...parsed.data, version: 1, status: 'active'}
				if (accountId === OWNER_USER_ID) {
					await set('user.oidcLink', oidcLink, guard?.beforeCommit)
				} else {
					await set(
						'members',
						(store.members ?? []).map((member) => (member.id === accountId ? {...member, oidcLink} : member)),
						guard?.beforeCommit,
					)
				}
			}
			if (guard) await guard.withSessionLock(commit)
			else await commit()
		})
	}
}
