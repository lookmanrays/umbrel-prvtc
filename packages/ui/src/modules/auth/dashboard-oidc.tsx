import {useEffect, useState} from 'react'
import {useTranslation} from 'react-i18next'

import {Button} from '@/components/ui/button'

import {storeAuthToken} from './token-renewal'

const API = '/api/dashboard-oidc'
export const DASHBOARD_OIDC_COMPLETION_PATH = '/login/oidc-complete'

async function post(path: 'start' | 'complete') {
	const response = await fetch(`${API}/${path}`, {
		method: 'POST',
		mode: 'same-origin',
		credentials: 'same-origin',
		redirect: 'error',
		referrerPolicy: 'same-origin',
		headers: {'X-Umbrel-OIDC': '1'},
	})
	if (!response.ok) throw new Error('Identity sign-in did not complete')
	return response.json()
}

export async function completeDashboardOidc() {
	try {
		const {dashboardToken} = await post('complete')
		if (typeof dashboardToken !== 'string' || !dashboardToken) throw new Error('Missing dashboard credential')
		storeAuthToken(localStorage, dashboardToken)
		window.location.replace('/')
	} catch {
		window.location.replace('/login?oidc=failed')
	}
}

const outcomeMessages = {
	'enrollment-required': 'login.identity-provider-enrollment-required',
	'reconnect-required': 'login.identity-provider-reconnect-required',
	denied: 'login.identity-provider-denied',
	'issuer-unavailable': 'login.identity-provider-unavailable',
} as const

// Display-only outcome from a trusted sign-in transaction, without account details.
export type DashboardOidcOutcome = keyof typeof outcomeMessages

export function DashboardOidcButton({disabled, outcome}: {disabled: boolean; outcome?: DashboardOidcOutcome}) {
	const {t} = useTranslation()
	const [enabled, setEnabled] = useState(false)
	const [attempt, setAttempt] = useState<'returned' | 'starting' | 'failed'>('returned')
	const pending = attempt === 'starting'
	useEffect(() => {
		const controller = new AbortController()
		void fetch(`${API}/status`, {signal: controller.signal, mode: 'same-origin', redirect: 'error'})
			.then(async (response) => {
				if (response.ok && (await response.json()).enabled === true) setEnabled(true)
			})
			.catch(() => {})
		return () => controller.abort()
	}, [])
	if (!enabled) return null

	const returnedFailure = new URLSearchParams(location.search).get('oidc') === 'failed'
	const outcomeMessage = attempt === 'returned' && outcome ? outcomeMessages[outcome] : undefined
	const showGenericFailure = attempt === 'failed' || (attempt === 'returned' && returnedFailure)

	async function start() {
		setAttempt('starting')
		try {
			const {authorizationUrl} = await post('start')
			const target = new URL(authorizationUrl)
			if (target.protocol !== 'https:') throw new Error('Invalid identity sign-in destination')
			window.location.assign(target.href)
		} catch {
			setAttempt('failed')
		}
	}

	return (
		<div className='my-2 flex w-full max-w-[352px] flex-col items-center gap-2 px-4'>
			<Button
				type='button'
				variant='primary'
				size='lg'
				className='w-full'
				disabled={disabled || pending}
				onClick={() => void start()}
			>
				{t('login.sign-in-with-rauthy')}
			</Button>
			{(outcomeMessage || showGenericFailure) && (
				<p role='status' className='text-center text-13'>
					{outcomeMessage
						? t(outcomeMessage)
						: t('login.identity-provider-failed', {defaultValue: 'Identity sign-in could not be completed.'})}
				</p>
			)}
		</div>
	)
}
