import {useRef, useState, type ReactNode} from 'react'
import {useTranslation} from 'react-i18next'

import {Button} from '@/components/ui/button'
import {Input} from '@/components/ui/input'
import {listClass, listItemClass} from '@/components/ui/list'
import type {RouterOutput} from '@/trpc/trpc'

import type {prepareAppSso} from '../../../../../umbreld/source/modules/apps/app-sso'
import type {AccountAccess} from '../../../../../umbreld/source/modules/user/account-identity'

type Account = Pick<AccountAccess, 'accountId' | 'role' | 'status'> & {name: string}
type Group = {id: string; name: string; memberIds: readonly string[]}
type GrantTarget = {kind: 'account'; accountId: string} | {kind: 'group'; groupId: string}
type AppGrant = {kind: 'app'; appId: string; target: GrantTarget; access: 'launch'}
type FolderGrant = {kind: 'shared-path'; path: string; target: GrantTarget; access: 'read' | 'write'}
type Grant = AppGrant | FolderGrant
type GrantKey = Omit<AppGrant, 'access'> | Omit<FolderGrant, 'access'>
type Reconciliation = {reconciliation: 'notified' | 'pending'}
type AppStatus = Awaited<ReturnType<typeof prepareAppSso>> | 'unavailable'
type AccessSnapshot = {
	accounts: readonly Account[]
	groups: readonly Group[]
	grants: readonly Grant[]
	apps: readonly {id: string; name: string; sso?: AppStatus}[]
}

// These are component inputs, with the R2-12 per-target operation shapes. The
// Settings route must supply a real owner-authorized adapter before mounting it.
export type UsersAccessData = {
	state: {status: 'loading' | 'error'} | {status: 'ready'; snapshot: AccessSnapshot}
	refresh: () => Promise<unknown>
	actions?: {
		createGroup: (name: string) => Promise<string>
		setGroupMember: (groupId: string, accountId: string, included: boolean) => Promise<Reconciliation>
		setGrant: (grant: Grant) => Promise<Reconciliation>
		revokeGrant: (grant: GrantKey) => Promise<Reconciliation>
	}
}

type OperationStatus = 'saving' | 'saved' | 'pending' | 'failed'
const selectClass = 'min-h-9 w-full rounded-8 border border-white/10 bg-neutral-800 px-2 text-13'

function targetKey(target: GrantTarget) {
	return target.kind === 'account' ? `account:${target.accountId}` : `group:${target.groupId}`
}

function grantKey(grant: Grant): GrantKey {
	return grant.kind === 'app'
		? {kind: grant.kind, appId: grant.appId, target: grant.target}
		: {kind: grant.kind, path: grant.path, target: grant.target}
}

function AccessSection({title, children}: {title: string; children: ReactNode}) {
	return (
		<section className='flex flex-col gap-2'>
			<h3 className='text-13 font-medium text-white/60'>{title}</h3>
			{children}
		</section>
	)
}

export function UsersAccessPanel({
	state,
	refresh,
	actions,
	onManageSessions,
}: UsersAccessData & {onManageSessions: (accountId: string) => void}) {
	const {t} = useTranslation()
	const [groupName, setGroupName] = useState('')
	const [groupId, setGroupId] = useState('')
	const [recipient, setRecipient] = useState('')
	const [appId, setAppId] = useState('')
	const [folderPath, setFolderPath] = useState('')
	const [folderAccess, setFolderAccess] = useState<FolderGrant['access']>('read')
	const [status, setStatus] = useState<OperationStatus>()
	const [refreshFailed, setRefreshFailed] = useState(false)
	const inFlight = useRef(false)

	async function save(mutation: () => Promise<Reconciliation | string>, onSaved?: () => void) {
		if (inFlight.current) return
		inFlight.current = true
		setStatus('saving')
		try {
			let result: Reconciliation | string
			try {
				result = await mutation()
			} catch {
				setStatus('failed')
				return
			}
			onSaved?.()
			try {
				await refresh()
			} catch {
				setRefreshFailed(true)
			}
			setStatus(typeof result !== 'string' && result.reconciliation === 'pending' ? 'pending' : 'saved')
		} finally {
			inFlight.current = false
		}
	}

	const retryRefresh = async () => {
		if (inFlight.current) return
		inFlight.current = true
		try {
			await refresh()
			setRefreshFailed(false)
		} catch {
			setRefreshFailed(true)
		} finally {
			inFlight.current = false
		}
	}
	const heading = <h2 className='text-17 font-semibold -tracking-2'>{t('users.access.title')}</h2>
	if (state.status !== 'ready') {
		return (
			<div className='space-y-2'>
				{heading}
				{state.status === 'loading' ? (
					<p role='status'>{t('loading')}</p>
				) : (
					<div role='alert' className='flex flex-wrap items-center gap-2 text-13'>
						{t('users.load-failed')}
						<Button onClick={retryRefresh}>{t('users.access.retry')}</Button>
						{refreshFailed && <span>{t('users.access.refresh-failed')}</span>}
					</div>
				)}
			</div>
		)
	}

	const {accounts, groups, grants, apps} = state.snapshot
	const memberAccounts = accounts.filter(({role, status}) => role === 'member' && status !== 'deleted')
	const accountNames = new Map(accounts.map(({accountId, name}) => [accountId, name]))
	const groupNames = new Map(groups.map(({id, name}) => [id, name]))
	const targets = new Map<string, {target: GrantTarget; name: string}>()
	for (const {accountId, name, status} of memberAccounts) {
		const target = {kind: 'account', accountId} as const
		if (status === 'active') targets.set(targetKey(target), {target, name})
	}
	for (const {id, name} of groups) {
		const target = {kind: 'group', groupId: id} as const
		targets.set(targetKey(target), {target, name})
	}
	const selectedGroup = groups.find(({id}) => id === groupId)
	const selectedTarget = targets.get(recipient)?.target
	const selectedApp = apps.find(({id}) => id === appId)
	const busy = status === 'saving' || refreshFailed

	return (
		<div className='flex flex-col gap-4'>
			{heading}
			{status && (
				<p role={status === 'failed' ? 'alert' : 'status'} className='text-13 text-white/65'>
					{t(`users.access.${status}`)}
				</p>
			)}
			{refreshFailed && (
				<div role='alert' className='flex flex-wrap items-center gap-2 text-13'>
					{t('users.access.refresh-failed')}
					<Button onClick={retryRefresh}>{t('users.access.retry')}</Button>
				</div>
			)}
			<AccessSection title={t('account')}>
				<ul className={listClass}>
					{accounts.map(({accountId, name, role, status}) => (
						<li key={accountId} className={listItemClass}>
							<div className='min-w-0'>
								<p className='break-words'>{name}</p>
								<p className='text-12 text-white/60'>
									{t(role === 'owner' ? 'users.owner' : 'users.member')} · {t(`users.access.account-${status}`)}
								</p>
							</div>
							{role === 'member' && status !== 'deleted' && (
								<Button size='sm' onClick={() => onManageSessions(accountId)}>
									{t('active-logins.title')}
								</Button>
							)}
						</li>
					))}
				</ul>
			</AccessSection>

			<AccessSection title={t('users.access.groups')}>
				{groups.length ? (
					<label className='space-y-1 text-13'>
						{t('users.access.group')}
						<select className={selectClass} value={groupId} onChange={(event) => setGroupId(event.target.value)}>
							<option value=''>{t('users.access.choose-group')}</option>
							{groups.map(({id, name}) => (
								<option key={id} value={id}>
									{name}
								</option>
							))}
						</select>
					</label>
				) : (
					<p className='text-13 text-white/60'>{t('users.access.no-groups')}</p>
				)}
				{selectedGroup && (
					<ul className={listClass}>
						{memberAccounts.map(({accountId, name, status}) => {
							const included = selectedGroup.memberIds.includes(accountId)
							return (
								<li key={accountId} className={listItemClass}>
									<label className='flex flex-1 items-center justify-between gap-2'>
										{name}
										<input
											type='checkbox'
											checked={included}
											disabled={!actions || busy || (!included && status !== 'active')}
											onChange={(event) => {
												const next = event.target.checked
												if (actions) void save(() => actions.setGroupMember(selectedGroup.id, accountId, next))
											}}
										/>
									</label>
								</li>
							)
						})}
					</ul>
				)}
				{actions && (
					<form
						className='flex items-center gap-2'
						onSubmit={(event) => {
							event.preventDefault()
							if (groupName.trim())
								void save(
									() => actions.createGroup(groupName.trim()),
									() => setGroupName(''),
								)
						}}
					>
						<Input
							sizeVariant='short'
							aria-label={t('users.access.group-name')}
							placeholder={t('users.access.group-name')}
							value={groupName}
							disabled={busy}
							onValueChange={setGroupName}
						/>
						<Button type='submit' disabled={!groupName.trim() || busy}>
							{t('users.access.add-group')}
						</Button>
					</form>
				)}
			</AccessSection>

			<AccessSection title={t('users.access.grants')}>
				{grants.length ? (
					<ul className={listClass}>
						{grants.map((grant) => {
							const resource = grant.kind === 'app' ? grant.appId : grant.path
							const target = targetKey(grant.target)
							const targetName =
								grant.target.kind === 'account'
									? accountNames.get(grant.target.accountId)
									: groupNames.get(grant.target.groupId)
							return (
								<li key={JSON.stringify([grant.kind, resource, target])} className={listItemClass}>
									<div className='min-w-0'>
										<p className='break-words'>
											{grant.kind === 'app' ? (apps.find(({id}) => id === resource)?.name ?? resource) : resource}
										</p>
										<p className='text-12 text-white/60'>
											{targetName ?? t('unknown')} · {t(`users.access.grant-${grant.access}`)}
										</p>
									</div>
									{actions && (
										<Button
											disabled={busy}
											aria-label={t('users.access.remove-grant-for', {resource, name: targetName ?? t('unknown')})}
											onClick={() => void save(() => actions.revokeGrant(grantKey(grant)))}
										>
											{t('remove')}
										</Button>
									)}
								</li>
							)
						})}
					</ul>
				) : (
					<p className='text-13 text-white/60'>{t('users.access.no-grants')}</p>
				)}
				{actions && targets.size > 0 && (
					<fieldset disabled={busy} className='grid gap-2 rounded-12 bg-white/6 p-3 text-13'>
						<label className='space-y-1'>
							{t('users.access.recipient')}
							<select className={selectClass} value={recipient} onChange={(event) => setRecipient(event.target.value)}>
								<option value=''>{t('users.access.choose-recipient')}</option>
								{[...targets].map(([key, {target, name}]) => (
									<option key={key} value={key}>
										{name} · {t(target.kind === 'group' ? 'users.access.group' : 'users.member')}
									</option>
								))}
							</select>
						</label>
						<label className='space-y-1'>
							{t('users.access.app')}
							<select className={selectClass} value={appId} onChange={(event) => setAppId(event.target.value)}>
								<option value=''>{t('users.access.choose-app')}</option>
								{apps.map(({id, name}) => (
									<option key={id} value={id}>
										{name}
									</option>
								))}
							</select>
						</label>
						<Button
							disabled={!selectedTarget || !selectedApp}
							onClick={() => {
								if (selectedTarget && selectedApp) {
									void save(() =>
										actions.setGrant({kind: 'app', target: selectedTarget, appId: selectedApp.id, access: 'launch'}),
									)
								}
							}}
						>
							{t('users.access.save-app-grant')}
						</Button>
						<label className='space-y-1'>
							{t('users.access.folder-path')}
							<Input sizeVariant='short' placeholder='/Home/Shared' value={folderPath} onValueChange={setFolderPath} />
						</label>
						<label className='space-y-1'>
							{t('users.access.folder-access')}
							<select
								className={selectClass}
								value={folderAccess}
								onChange={(event) => setFolderAccess(event.target.value === 'write' ? 'write' : 'read')}
							>
								<option value='read'>{t('users.access.grant-read')}</option>
								<option value='write'>{t('users.access.grant-write')}</option>
							</select>
						</label>
						<Button
							disabled={!selectedTarget || !folderPath.trim()}
							onClick={() => {
								if (selectedTarget && folderPath.trim()) {
									void save(() =>
										actions.setGrant({
											kind: 'shared-path',
											target: selectedTarget,
											path: folderPath,
											access: folderAccess,
										}),
									)
								}
							}}
						>
							{t('users.access.save-folder-grant')}
						</Button>
					</fieldset>
				)}
			</AccessSection>

			<AccessSection title={t('users.access.app-sign-in')}>
				{apps.length ? (
					<ul className={listClass}>
						{apps.map(({id, name, sso}) => (
							<li className={listItemClass} key={id}>
								{name}
								<span className='text-12 text-white/60'>{t(`users.access.app-${sso ?? 'unavailable'}`)}</span>
							</li>
						))}
					</ul>
				) : (
					<p className='text-13 text-white/60'>{t('users.access.no-apps')}</p>
				)}
			</AccessSection>
		</div>
	)
}

export type SessionRevocationResult =
	| RouterOutput['user']['revokeAccountSession']
	| RouterOutput['user']['revokeAllAccountSessions']

export function LocalSessionRevocationNotice({result}: {result?: SessionRevocationResult | 'failed'}) {
	const {t} = useTranslation()
	if (!result) return null
	if (result === 'failed') return <p role='alert'>{t('active-logins.logout-error')}</p>
	const count = 'revokedCount' in result ? result.revokedCount : Number(result.revoked)
	return (
		<p role='status' className='text-13 text-white/65'>
			{t('users.access.sessions-revoked', {count})}
		</p>
	)
}
