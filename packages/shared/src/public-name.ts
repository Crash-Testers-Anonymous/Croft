/** PayPal donors recorded before names were cut to the first one still have their full legal name
 * in the database; tokenless routes pass stored names through this. */
export function publicName(platform: string, username: string): string {
  return platform === 'paypal' ? (username.trim().split(/\s+/)[0] ?? username) : username;
}
