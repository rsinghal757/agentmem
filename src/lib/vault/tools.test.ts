import { describe, expect, it } from "bun:test";
import { createVaultTools } from "./tools";

describe("createVaultTools", () => {
  const userId = "tools-contract-user";

  it("defines server execute for hosted mode", () => {
    const tools = createVaultTools(userId, { execution: "server" });
    expect(tools.vault_read.execute).toBeDefined();
    expect(tools.vault_write.execute).toBeDefined();
  });

  it("omits server execute for client-local mode", () => {
    const tools = createVaultTools(userId, { execution: "client" });
    expect(tools.vault_read.execute).toBeUndefined();
    expect(tools.vault_write.execute).toBeUndefined();
    expect(tools.vault_search.execute).toBeUndefined();
    expect(tools.vault_list.execute).toBeUndefined();
    expect(tools.vault_link.execute).toBeUndefined();
    expect(tools.vault_delete.execute).toBeUndefined();
  });
});