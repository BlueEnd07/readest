/**
 * A build made with NEXT_PUBLIC_DISABLE_SIGN_IN=true has no accounts: nothing
 * offers sign-in or opens the sign-in page. For a personal build that keeps
 * every book and voice on the reader's own devices.
 */
export const isSignInEnabled = (): boolean => process.env['NEXT_PUBLIC_DISABLE_SIGN_IN'] !== 'true';
