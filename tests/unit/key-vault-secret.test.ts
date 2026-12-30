import { beforeEach, describe, expect, it, vi } from "vitest";

const getSecretMock = vi.fn();
const secretClientCtorArgs: unknown[][] = [];

vi.mock("@azure/identity", () => ({
  DefaultAzureCredential: vi.fn(),
}));

vi.mock("@azure/keyvault-secrets", () => ({
  SecretClient: class {
    constructor(...args: unknown[]) {
      secretClientCtorArgs.push(args);
    }
    getSecret = getSecretMock;
  },
}));

const VAULT_URL = "https://aioshq-keyvalt.vault.azure.net/";

describe("resolveWorkerSecretFromKeyVault", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    secretClientCtorArgs.length = 0;
  });

  it("does nothing when AZURE_KEY_VAULT_URL is unset (env value rules, as today)", async () => {
    const { resolveWorkerSecretFromKeyVault } = await import("@/lib/azure/key-vault-secret");
    const env: NodeJS.ProcessEnv = { SUPABASE_SERVICE_ROLE_KEY: "from-container-apps-secret" };

    const result = await resolveWorkerSecretFromKeyVault(env);

    expect(result).toMatchObject({ source: "env", secretName: "supabase-service-role-key", targetEnvVar: "SUPABASE_SERVICE_ROLE_KEY", vaultUrl: null });
    expect(secretClientCtorArgs).toHaveLength(0);
    expect(env.SUPABASE_SERVICE_ROLE_KEY).toBe("from-container-apps-secret");
  });

  it("reports unset when neither vault nor env carries the secret", async () => {
    const { resolveWorkerSecretFromKeyVault } = await import("@/lib/azure/key-vault-secret");

    const result = await resolveWorkerSecretFromKeyVault({});

    expect(result.source).toBe("unset");
    expect(secretClientCtorArgs).toHaveLength(0);
  });

  it("populates the env var from Key Vault when the vault is configured", async () => {
    const { resolveWorkerSecretFromKeyVault } = await import("@/lib/azure/key-vault-secret");
    getSecretMock.mockResolvedValue({ value: "vault-value-never-logged" });
    const env: NodeJS.ProcessEnv = { AZURE_KEY_VAULT_URL: VAULT_URL, SUPABASE_SERVICE_ROLE_KEY: "stale-env-value" };
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      const result = await resolveWorkerSecretFromKeyVault(env);

      expect(result.source).toBe("key_vault");
      expect(secretClientCtorArgs[0]?.[0]).toBe(VAULT_URL);
      expect(getSecretMock).toHaveBeenCalledWith("supabase-service-role-key");
      expect(env.SUPABASE_SERVICE_ROLE_KEY).toBe("vault-value-never-logged");
      // The value must never reach the logs.
      expect(JSON.stringify(infoSpy.mock.calls)).not.toContain("vault-value-never-logged");
    } finally {
      infoSpy.mockRestore();
    }
  });

  it("falls back to the env value when the vault read fails — and never throws", async () => {
    const { resolveWorkerSecretFromKeyVault } = await import("@/lib/azure/key-vault-secret");
    getSecretMock.mockRejectedValue(new Error("vault_unreachable"));
    const env: NodeJS.ProcessEnv = { AZURE_KEY_VAULT_URL: VAULT_URL, SUPABASE_SERVICE_ROLE_KEY: "env-fallback" };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const result = await resolveWorkerSecretFromKeyVault(env);

      expect(result.source).toBe("env");
      expect(env.SUPABASE_SERVICE_ROLE_KEY).toBe("env-fallback");
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("falls back to unset when the vault read fails and no env value exists", async () => {
    const { resolveWorkerSecretFromKeyVault } = await import("@/lib/azure/key-vault-secret");
    getSecretMock.mockRejectedValue(new Error("secret_not_found"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const result = await resolveWorkerSecretFromKeyVault({ AZURE_KEY_VAULT_URL: VAULT_URL });
      expect(result.source).toBe("unset");
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("derives the target env var from a custom secret name", async () => {
    const { resolveWorkerSecretFromKeyVault, keyVaultTargetEnvVar } = await import("@/lib/azure/key-vault-secret");
    expect(keyVaultTargetEnvVar("my-api-key", {})).toBe("MY_API_KEY");
    expect(keyVaultTargetEnvVar("my-api-key", { AIOS_KEY_VAULT_SECRET_ENV_VAR: "CUSTOM_VAR" })).toBe("CUSTOM_VAR");

    getSecretMock.mockResolvedValue({ value: "v" });
    const env: NodeJS.ProcessEnv = { AZURE_KEY_VAULT_URL: VAULT_URL, AIOS_KEY_VAULT_SECRET_NAME: "openai-api-key" };
    const result = await resolveWorkerSecretFromKeyVault(env);

    expect(result).toMatchObject({ source: "key_vault", secretName: "openai-api-key", targetEnvVar: "OPENAI_API_KEY" });
    expect(env.OPENAI_API_KEY).toBe("v");
  });
});
