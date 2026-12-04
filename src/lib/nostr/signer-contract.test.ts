import { describeNostrSignerContract } from "./signer-contract";
import { MemoryNostrSigner } from "./signers/memory-signer";
import { LocalKeyNostrSigner } from "./signers/local-key-signer";
import { generateSecretKey } from "nostr-tools/pure";

describeNostrSignerContract("MemoryNostrSigner", () => new MemoryNostrSigner());

describeNostrSignerContract("LocalKeyNostrSigner", () =>
  LocalKeyNostrSigner.fromSecretKey(generateSecretKey()),
);