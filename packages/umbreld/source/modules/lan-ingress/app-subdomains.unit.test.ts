import {describe, expect, test} from 'vitest'

import AppSubdomains from './app-subdomains.ts'

describe('app subdomain names', () => {
	test('distinguishes the dashboard, direct LAN addresses and one-label app hosts', () => {
		const subdomains = new AppSubdomains('home.example.com')
		expect(subdomains.dashboardOrigin).toBe('https://home.example.com')
		expect(subdomains.matchHost('home.example.com')).toBeUndefined()
		expect(subdomains.matchHost('umbrel.local:2283')).toBeUndefined()
		expect(subdomains.matchHost('immich.home.example.com:443')).toBe('immich')
		expect(subdomains.appOrigin('immich')).toBe('https://immich.home.example.com')
		expect(subdomains.matchHost('nested.immich.home.example.com')).toBeNull()
		expect(subdomains.matchHost('unknown.home.example.com:8443')).toBeNull()
		expect(subdomains.matchHost('unknown.home.example.com.')).toBeNull()
	})

	test('does not resolve infrastructure apps or enable routing without a domain', () => {
		const subdomains = new AppSubdomains('home.example.com')
		expect(subdomains.matchHost('nginx-proxy-manager.home.example.com')).toBeNull()
		expect(subdomains.matchHost('tailscale.home.example.com')).toBeNull()
		expect(new AppSubdomains(undefined).matchHost('immich.home.example.com')).toBeUndefined()
		expect(() => new AppSubdomains('home.example.com:40080')).toThrow()
	})
})
