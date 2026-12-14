// @vitest-environment jsdom

import {act} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'

import {DashboardIdentityLink} from './dashboard-identity-link'

vi.mock('react-i18next', () => ({useTranslation: () => ({t: (key: string) => key})}))
vi.mock('@/modules/auth/http-auth', () => ({
	dashboardAuthHeaders: () => ({Authorization: 'Bearer fixture-browser-token'}),
}))
vi.mock('@/routes/settings/_components/shared', () => ({useSettingsDialogProps: () => ({})}))

const request = vi.fn<typeof fetch>()
let root: Root
let container: HTMLDivElement

beforeEach(() => {
	;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true
	vi.stubGlobal('fetch', request)
	container = document.createElement('div')
	document.body.appendChild(container)
	root = createRoot(container)
})

afterEach(() => {
	act(() => root.unmount())
	container.remove()
	request.mockReset()
	vi.unstubAllGlobals()
})

test('the default-off link status leaves the authenticated settings entry hidden', async () => {
	request.mockResolvedValueOnce(Response.json({enabled: false}))
	await act(async () => root.render(<DashboardIdentityLink />))
	expect(container.textContent).toBe('')
	expect(request).toHaveBeenCalledWith(
		'/api/dashboard-oidc/link/status',
		expect.objectContaining({headers: {Authorization: 'Bearer fixture-browser-token'}}),
	)
})

test('the existing browser credential and the freshly submitted native proof complete the link', async () => {
	request.mockResolvedValueOnce(Response.json({enabled: true})).mockResolvedValueOnce(new Response(null, {status: 204}))
	await act(async () => root.render(<DashboardIdentityLink returned='complete' />))
	container.querySelector<HTMLInputElement>('[name=password]')!.value = 'synthetic-password'
	container.querySelector<HTMLInputElement>('[name=totpToken]')!.value = '123456'
	await act(async () =>
		container.querySelector('form')!.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true})),
	)
	expect(request).toHaveBeenLastCalledWith(
		'/api/dashboard-oidc/link/complete',
		expect.objectContaining({
			body: JSON.stringify({password: 'synthetic-password', totpToken: '123456'}),
			headers: {
				Authorization: 'Bearer fixture-browser-token',
				'X-Umbrel-OIDC': '1',
				'Content-Type': 'application/json',
			},
		}),
	)
	expect(container.textContent).toContain('2fa.identity-linked')
	expect(container.querySelector('form')).toBeNull()
})
