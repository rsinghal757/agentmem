/**
 * Thin re-export so client components can depend on a local module that tests
 * mock without fighting incomplete `mock.module("@clerk/nextjs", …)` stubs from
 * other files (bun keeps the first mock's export surface).
 */
export { useAuth } from "@clerk/nextjs";
