import {useState} from 'react'
import {useLocation} from 'react-router-dom'

import {use2fa} from '@/hooks/use-2fa'
import TwoFactorDisableDialog from '@/routes/settings/2fa-disable'
import TwoFactorEnableDialog from '@/routes/settings/2fa-enable'
import {DashboardIdentityLinkDialog} from '@/routes/settings/dashboard-identity-link'

export function TwoFactorDialog() {
	const {isEnabled} = use2fa()
	const location = useLocation()
	const requestedReturnTo = (location.state as {settingsReturnTo?: unknown} | null)?.settingsReturnTo
	const closeTo =
		typeof requestedReturnTo === 'string' && requestedReturnTo.startsWith('/settings') ? requestedReturnTo : '/settings'

	// Need to do this because when the child component `isEnabled` changes, the other dialog will appear for a split second before the dialog closes
	const [mountEnabled, setMountEnabled] = useState(isEnabled)
	if (mountEnabled === undefined && isEnabled !== undefined) setMountEnabled(isEnabled)

	const identityLink = new URLSearchParams(location.search).get('identity-link')
	if (identityLink === 'complete' || identityLink === 'failed') {
		return <DashboardIdentityLinkDialog key={identityLink} returned={identityLink} closeTo={closeTo} />
	}

	if (mountEnabled === undefined) return null
	if (mountEnabled) {
		return <TwoFactorDisableDialog closeTo={closeTo} />
	} else {
		return <TwoFactorEnableDialog closeTo={closeTo} />
	}
}
