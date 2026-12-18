import {useEffect, useState, type FormEvent} from 'react'
import {useTranslation} from 'react-i18next'

import {Button} from '@/components/ui/button'
import {Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle} from '@/components/ui/dialog'
import {Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle} from '@/components/ui/drawer'
import {Input, Labeled} from '@/components/ui/input'
import {useIsPhone} from '@/hooks/use-is-mobile'
import {dashboardAuthHeaders} from '@/modules/auth/http-auth'
import {useSettingsDialogProps} from '@/routes/settings/_components/shared'

const API = '/api/dashboard-oidc/link'

async function linkPost(path: 'start' | 'complete', body?: FormData) {
	const response = await fetch(`${API}/${path}`, {
		method: 'POST',
		mode: 'same-origin',
		credentials: 'same-origin',
		redirect: 'error',
		referrerPolicy: 'same-origin',
		headers: {
			...dashboardAuthHeaders(),
			'X-Umbrel-OIDC': '1',
			...(body ? {'Content-Type': 'application/json'} : {}),
		},
		body: body ? JSON.stringify(Object.fromEntries(body)) : undefined,
	})
	if (!response.ok) throw new Error('Identity link failed')
	return response
}

export function DashboardIdentityLink({returned}: {returned?: 'complete' | 'failed'}) {
	const {t} = useTranslation()
	const [enabled, setEnabled] = useState(false)
	const [state, setState] = useState<'idle' | 'starting' | 'saving' | 'failed' | 'linked'>(
		returned === 'failed' ? 'failed' : 'idle',
	)

	useEffect(() => {
		const controller = new AbortController()
		void fetch(`${API}/status`, {
			headers: dashboardAuthHeaders(),
			signal: controller.signal,
			mode: 'same-origin',
			redirect: 'error',
		})
			.then(async (response) => {
				if (response.ok && (await response.json()).enabled === true) setEnabled(true)
			})
			.catch(() => {})
		return () => controller.abort()
	}, [])

	async function start() {
		setState('starting')
		try {
			const {authorizationUrl} = await (await linkPost('start')).json()
			const target = new URL(authorizationUrl)
			if (target.protocol !== 'https:') throw new Error('Invalid identity sign-in destination')
			window.location.assign(target.href)
		} catch {
			setState('failed')
		}
	}

	async function complete(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		if (state !== 'idle') return
		const form = event.currentTarget
		const proof = new FormData(form)
		form.reset()
		setState('saving')
		try {
			await linkPost('complete', proof)
			setState('linked')
		} catch {
			setState('failed')
		}
	}

	if (!enabled) return null
	if (state === 'linked') return <p role='status'>{t('2fa.identity-linked')}</p>

	return (
		<div className='flex w-full flex-col gap-3'>
			{returned === 'complete' && (state === 'idle' || state === 'saving') ? (
				<form onSubmit={complete} className='flex flex-col gap-3'>
					<Labeled label={t('change-password.current-password')}>
						<Input type='password' name='password' autoComplete='current-password' required maxLength={1024} />
					</Labeled>
					<Labeled label={t('2fa.enter-code')}>
						<Input name='totpToken' inputMode='numeric' autoComplete='one-time-code' required pattern='[0-9]{6}' />
					</Labeled>
					<Button type='submit' disabled={state === 'saving'}>
						{t('2fa.identity-link')}
					</Button>
				</form>
			) : (
				<Button type='button' disabled={state === 'starting'} onClick={() => void start()}>
					{t('2fa.identity-link')}
				</Button>
			)}
			{state === 'failed' && <p role='alert'>{t('2fa.identity-link-failed')}</p>}
		</div>
	)
}

export function DashboardIdentityLinkDialog({returned, closeTo}: {returned: 'complete' | 'failed'; closeTo: string}) {
	const {t} = useTranslation()
	const isPhone = useIsPhone()
	const props = useSettingsDialogProps({closeTo})
	const title = t('2fa.identity-link')
	const description = t('2fa.identity-link-confirm')
	return isPhone ? (
		<Drawer {...props}>
			<DrawerContent fullHeight>
				<DrawerHeader>
					<DrawerTitle>{title}</DrawerTitle>
					<DrawerDescription>{description}</DrawerDescription>
				</DrawerHeader>
				<div className='px-5'>
					<DashboardIdentityLink returned={returned} />
				</div>
			</DrawerContent>
		</Drawer>
	) : (
		<Dialog {...props}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>{description}</DialogDescription>
				</DialogHeader>
				<DashboardIdentityLink returned={returned} />
			</DialogContent>
		</Dialog>
	)
}
