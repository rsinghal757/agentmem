/**
 * Thin re-export of Clerk's SignInButton (same control TopBar / Landing use)
 * so component tests can mock this module without fighting incomplete
 * `mock.module("@clerk/nextjs", …)` stubs from other suites.
 */
export { SignInButton } from "@clerk/nextjs";
