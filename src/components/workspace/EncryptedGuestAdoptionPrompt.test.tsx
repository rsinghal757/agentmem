import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { Window } from "happy-dom";
import { createElement } from "react";
import {
  beginEncryptedGuestAdoptionPrompt,
  reportEncryptedGuestAdoptionFailure,
  resetEncryptedGuestAdoptionGateForTests,
} from "@/lib/account/guest-adoption-consent";

const dom = new Window();
Object.assign(globalThis as object, {
  window: dom.window,
  document: dom.document,
  localStorage: dom.window.localStorage,
});

type ReactDomClient = typeof import("react-dom/client");
type ReactModule = typeof import("react");

let createRoot: ReactDomClient["createRoot"];
let act: ReactModule["act"];
let EncryptedGuestAdoptionPrompt: typeof import("./EncryptedGuestAdoptionPrompt").EncryptedGuestAdoptionPrompt;
let describeRollbackConflictBody: typeof import("./EncryptedGuestAdoptionPrompt").describeRollbackConflictBody;

beforeAll(async () => {
  const [reactDom, react, prompt] = await Promise.all([
    import("react-dom/client"),
    import("react"),
    import("./EncryptedGuestAdoptionPrompt"),
  ]);
  createRoot = reactDom.createRoot;
  act = react.act;
  EncryptedGuestAdoptionPrompt = prompt.EncryptedGuestAdoptionPrompt;
  describeRollbackConflictBody = prompt.describeRollbackConflictBody;
});

describe("EncryptedGuestAdoptionPrompt rollback conflict UI", () => {
  let mountTarget: ReturnType<typeof dom.document.createElement>;
  let root: ReturnType<ReactDomClient["createRoot"]>;

  beforeEach(() => {
    resetEncryptedGuestAdoptionGateForTests();
    mountTarget = dom.document.createElement("div");
    dom.document.body.appendChild(
      mountTarget as unknown as Parameters<typeof dom.document.body.appendChild>[0],
    );
    root = createRoot(mountTarget as unknown as HTMLElement);
  });

  afterEach(() => {
    act(() => root.unmount());
    mountTarget.remove();
    resetEncryptedGuestAdoptionGateForTests();
  });

  test("shows conflict list and guest passphrase explanation for rollback_conflict", async () => {
    beginEncryptedGuestAdoptionPrompt({
      guestUserId: "local-guest:ui",
      clerkUserId: "user_clerk_ui",
      needsGuestPassphrase: true,
      needsDestinationPassphrase: true,
    });
    reportEncryptedGuestAdoptionFailure({
      guestUserId: "local-guest:ui",
      clerkUserId: "user_clerk_ui",
      needsGuestPassphrase: true,
      needsDestinationPassphrase: true,
      code: "rollback_conflict",
      message: "adoption_rollback_incomplete",
      rollbackConflicts: [
        {
          kind: "sealed_head_restore",
          path: "existing.md",
          reason: "destination_head_changed_during_rollback",
        },
        {
          kind: "encryption_binding_retained",
          reason: "surviving_ciphertext_depends_on_installed_key",
        },
      ],
    });

    await act(async () => {
      root.render(createElement(EncryptedGuestAdoptionPrompt));
    });

    const text = mountTarget.textContent ?? "";
    expect(text).toContain("Adoption rolled back with conflicts");
    expect(text).toContain("existing.md");
    expect(text).toContain("encryption_binding_retained");
    expect(text).toContain("guest vault passphrase");
    expect(text).toContain(
      "Use the guest vault passphrase to unlock the encryption that was kept",
    );
    // Must not ask for a misleading "Account vault passphrase" after rollback retained the guest key.
    expect(text).not.toContain("Account vault passphrase");
    expect(text).toContain("Keep guest separate");
    expect(text).not.toContain("Adopt vault");

    const hint = describeRollbackConflictBody(
      {
        code: "rollback_conflict",
        message: "adoption_rollback_incomplete",
        rollbackConflicts: [
          {
            kind: "encryption_binding_retained",
            reason: "surviving_ciphertext_depends_on_installed_key",
          },
        ],
      },
      true,
    );
    expect(hint).toContain("guest vault passphrase");
    expect(hint).toContain("not a separate account passphrase");
  });

  test("surfaces non-conflict failure codes on the consent prompt", async () => {
    beginEncryptedGuestAdoptionPrompt({
      guestUserId: "local-guest:ui-decrypt",
      clerkUserId: "user_clerk_ui_decrypt",
    });
    reportEncryptedGuestAdoptionFailure({
      guestUserId: "local-guest:ui-decrypt",
      clerkUserId: "user_clerk_ui_decrypt",
      code: "guest_decrypt_failed",
      message: "wrong_guest_passphrase",
    });

    await act(async () => {
      root.render(createElement(EncryptedGuestAdoptionPrompt));
    });

    const text = mountTarget.textContent ?? "";
    expect(text).toContain("guest_decrypt_failed");
    expect(text).toContain("wrong_guest_passphrase");
    expect(text).toContain("Adopt vault");
  });
});
