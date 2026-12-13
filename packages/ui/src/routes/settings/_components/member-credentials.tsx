import {useState} from 'react'
import {useTranslation} from 'react-i18next'

import {Button} from '@/components/ui/button'

// The authenticated adapter owns destination selection and rechecks the member session.
export type MemberCredentials = {userId: string; open: () => Promise<void>}

export function MemberCredentialsButton({open}: Pick<MemberCredentials, 'open'>) {
	const {t} = useTranslation()
	const [pending, setPending] = useState(false)
	const [failed, setFailed] = useState(false)

	async function openCredentials() {
		setPending(true)
		setFailed(false)
		try {
			await open()
		} catch {
			setFailed(true)
		} finally {
			setPending(false)
		}
	}

	return (
		<div className='flex flex-col items-start gap-2'>
			<Button type='button' aria-busy={pending} disabled={pending} onClick={() => void openCredentials()}>
				{t('settings.manage-identity-credentials')}
			</Button>
			{failed && (
				<p role='status' className='text-13'>
					{t('settings.manage-identity-credentials-failed')}
				</p>
			)}
		</div>
	)
}
