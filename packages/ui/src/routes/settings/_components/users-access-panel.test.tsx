// @vitest-environment jsdom

import {createInstance} from 'i18next'
import {act, type ComponentProps} from 'react'
import {createRoot} from 'react-dom/client'
import {I18nextProvider} from 'react-i18next'
import {afterEach, beforeAll, beforeEach, expect, test, vi} from 'vitest'

import english from '../../../../public/locales/en.json'
import {LocalSessionRevocationNotice, UsersAccessPanel, type UsersAccessData} from './users-access-panel'
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

const i18n = createInstance()
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeAll(async () => {
	await i18n.init({lng: 'en', resources: {en: {translation: english}}, interpolation: {escapeValue: false}})
})

beforeEach(() => {
	container = document.createElement('div')
	document.body.appendChild(container)
	root = createRoot(container)
})

afterEach(() => {
	act(() => root.unmount())
	container.remove()
})

function fixture() {
	type Actions = NonNullable<UsersAccessData['actions']>
	const actions = {
		createGroup: vi.fn<Actions['createGroup']>(async () => 'group-2'),
		setGroupMember: vi.fn<Actions['setGroupMember']>(async () => ({reconciliation: 'notified'})),
		setGrant: vi.fn<Actions['setGrant']>(async () => ({reconciliation: 'pending'})),
		revokeGrant: vi.fn<Actions['revokeGrant']>(async () => ({reconciliation: 'notified'})),
	}
	const target = {kind: 'group', groupId: 'group-1'} as const
	const data: UsersAccessData = {
		state: {
			status: 'ready',
			snapshot: {
				accounts: [
					{accountId: '0', name: 'Owner', role: 'owner', status: 'active'},
					{accountId: 'member-1', name: 'Ada', role: 'member', status: 'active'},
					{accountId: 'member-2', name: 'Lee', role: 'member', status: 'pending'},
				],
				groups: [{id: 'group-1', name: 'Household', memberIds: ['member-1']}],
				grants: [{kind: 'shared-path', path: '/Home/Shared', target, access: 'read'}],
				apps: [
					{id: 'immich', name: 'Immich', sso: 'immich-web-prepared'},
					{id: 'legacy', name: 'Legacy app', sso: 'gateway-own-login'},
					{id: 'other', name: 'Other app'},
				],
			},
		},
		refresh: vi.fn(async () => {}),
		actions,
	}
	const manageSessions = vi.fn()
	return {
		data,
		actions,
		target,
		manageSessions,
		render: (override?: Partial<UsersAccessData>) =>
			act(() =>
				root.render(
					<I18nextProvider i18n={i18n}>
						<UsersAccessPanel {...data} {...override} onManageSessions={manageSessions} />
					</I18nextProvider>,
				),
			),
	}
}

function button(name: string) {
	const result = [...container.querySelectorAll('button')].find(
		(button) => (button.getAttribute('aria-label') ?? button.textContent) === name,
	)
	if (!result) throw new Error(`Missing button ${name}`)
	return result
}

function select(label: string, value: string) {
	const control = [...container.querySelectorAll('label')].find((item) => item.firstChild?.textContent === label)
		?.control as HTMLSelectElement | undefined
	if (!control) throw new Error(`Missing selector ${label}`)
	act(() => {
		control.value = value
		control.dispatchEvent(new Event('change', {bubbles: true}))
	})
}

function changeInput(placeholder: string, value: string) {
	const control = container.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`)
	if (!control) throw new Error(`Missing input ${placeholder}`)
	act(() => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(control, value)
		control.dispatchEvent(new Event('input', {bubbles: true}))
	})
}

test('shows native account, grant and app results with a read-only snapshot', () => {
	const {render, manageSessions} = fixture()
	render({actions: undefined})
	expect(container.textContent).toContain('Pending enrollment')
	expect(container.textContent).toContain('/Home/Shared')
	expect(container.textContent).toContain('Household · Read only')
	expect(container.textContent).toContain('OAuth settings prepared')
	expect(container.textContent).toContain('Uses its own login')
	expect(container.textContent).toContain('Status unavailable')
	expect(container.querySelector('button[aria-label^="Remove grant"]')).toBeNull()
	expect(container.textContent).not.toContain('Save folder grant')
	act(() => button('Active logins').click())
	expect(manageSessions).toHaveBeenCalledWith('member-1')
})

test('saves and revokes an individual Files grant and shows pending reconciliation', async () => {
	const {render, actions, target} = fixture()
	render()
	select('Grant recipient', 'group:group-1')
	changeInput('/Home/Shared', '/Home/Shared')
	select('Folder access', 'write')
	await act(async () => button('Save folder grant').click())
	expect(actions.setGrant).toHaveBeenCalledWith({kind: 'shared-path', path: '/Home/Shared', target, access: 'write'})
	expect(container.querySelector('[role="status"]')?.textContent).toContain('still being applied')

	await act(async () => button('Remove grant for Household on /Home/Shared').click())
	expect(actions.revokeGrant).toHaveBeenCalledWith({kind: 'shared-path', path: '/Home/Shared', target})
	expect(container.querySelector('[role="status"]')?.textContent).toBe('Access change saved')
})

test('uses native group membership and retains a failed save for retry', async () => {
	const {render, actions} = fixture()
	render()
	select('Group', 'group-1')
	const checkbox = [...container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')]
	expect(checkbox.map(({checked, disabled}) => ({checked, disabled}))).toEqual([
		{checked: true, disabled: false},
		{checked: false, disabled: true},
	])
	actions.setGroupMember.mockRejectedValueOnce(new Error('private service diagnostic'))
	await act(async () => checkbox[0].click())
	expect(actions.setGroupMember).toHaveBeenCalledWith('group-1', 'member-1', false)
	expect(checkbox[0].checked).toBe(true)
	expect(container.querySelector('[role="alert"]')?.textContent).toBe("Couldn't save the access change")
	expect(container.textContent).not.toContain('private service diagnostic')
})

test('creates a group and grants app launch to an active member', async () => {
	const {render, actions} = fixture()
	render()
	changeInput('Group name', 'Guests')
	await act(async () => button('Add group').click())
	expect(actions.createGroup).toHaveBeenCalledWith('Guests')
	expect(container.querySelector<HTMLInputElement>('input[placeholder="Group name"]')?.value).toBe('')

	select('Grant recipient', 'account:member-1')
	select('App', 'immich')
	await act(async () => button('Save app grant').click())
	expect(actions.setGrant).toHaveBeenCalledWith({
		kind: 'app',
		appId: 'immich',
		target: {kind: 'account', accountId: 'member-1'},
		access: 'launch',
	})
})

test('keeps mutation and refresh outcomes distinct', async () => {
	const {render, data} = fixture()
	vi.mocked(data.refresh).mockRejectedValueOnce(new Error('offline'))
	render()
	select('Grant recipient', 'group:group-1')
	select('App', 'immich')
	await act(async () => button('Save app grant').click())
	expect(container.querySelector('[role="status"]')?.textContent).toContain('still being applied')
	expect(container.querySelector('[role="alert"]')?.textContent).toContain("Couldn't refresh access details")
	expect(button('Save app grant').closest('fieldset')?.disabled).toBe(true)
	await act(async () => button('Retry').click())
	expect(container.querySelector('[role="alert"]')).toBeNull()
})

test('shows load states and Umbrel session revocation counts', async () => {
	const {render, data} = fixture()
	render({state: {status: 'loading'}})
	expect(container.querySelector('[role="status"]')).not.toBeNull()
	render({state: {status: 'error'}})
	expect(container.querySelector('[role="alert"]')?.textContent).toContain("Couldn't load")
	await act(async () => button('Retry').click())
	expect(data.refresh).toHaveBeenCalledOnce()

	const result = (value: ComponentProps<typeof LocalSessionRevocationNotice>['result']) =>
		act(() =>
			root.render(
				<I18nextProvider i18n={i18n}>
					<LocalSessionRevocationNotice result={value} />
				</I18nextProvider>,
			),
		)
	result({revoked: false, revokedCurrent: false})
	expect(container.textContent).toBe('No Umbrel sessions revoked')
	result({revokedCount: 2, revokedCurrent: false})
	expect(container.textContent).toBe('2 Umbrel sessions revoked')
	result('failed')
	expect(container.querySelector('[role="alert"]')?.textContent).toBe("Couldn't log out")
})
