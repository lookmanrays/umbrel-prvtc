export const OWNER_USER_ID = '0'

// Member IDs serve as single path segments for members' Home and Trash.
export function isValidMemberId(id: string): boolean {
	return /^[A-Za-z][A-Za-z0-9-]*$/.test(id)
}
