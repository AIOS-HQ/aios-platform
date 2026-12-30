import "server-only";

import { DefaultAzureCredential } from "@azure/identity";
import { SecretClient } from "@azure/keyvault-secrets";

/**
 * Key Vault secret resolution for the standalone event-mesh worker.
 *
 * Today the worker receives its secrets as Container Apps secrets injected
 * into environment variables (e.g. SUPABASE_SERVICE_ROLE_KEY from the
 * `supabase-service-role-key` app secret). When AZURE_KEY_VAULT_URL is set,
 * the worker ADDITIONALLY resolves one named secret from Key Vault at
 * startup — through its managed identity (DefaultAzureCredential) — and
 * places the value into the environment variable the rest of the code
 * already reads. That is a real Key Vault read on the production path: it
 * carries the worker's most load-bearing credential.
 *
 * Contract:
 * - AZURE_KEY_VAULT_URL unset → nothing happens; the environment value (or
 *   its absence) is exactly as today.
 * - Secret name: AIOS_KEY_VAULT_SECRET_NAME (default
 *   "supabase-service-role-key", the worker's existing Container Apps secret
 *   name for the Supabase service-role key).
 * - Target env var: AIOS_KEY_VAULT_SECRET_ENV_VAR, or derived from the
 *   secret name (upper-case, non-alphanumerics → "_"), so
 *   "supabase-service-role-key" → SUPABASE_SERVICE_ROLE_KEY.
 * - Vault read fails or returns empty → log the fallback and keep the
 *   existing environment value. This function NEVER throws and NEVER logs
 *   the secret value: a vault outage must not take the worker down when a
 *   perfectly good env secret is already present.
 */

export const DEFAULT_KEY_VAULT_SECRET_NAME = "supabase-service-role-key";

export interface KeyVaultSecretResolution {
  source: "key_vault" | "env" | "unset";
  secretName: string;
  targetEnvVar: string;
  vaultUrl: string | null;
}

export function keyVaultTargetEnvVar(secretName: string, env: NodeJS.ProcessEnv = process.env): string {
  const override = env.AIOS_KEY_VAULT_SECRET_ENV_VAR?.trim();
  if (override) return override;
  return secretName.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
}

export async function resolveWorkerSecretFromKeyVault(
  env: NodeJS.ProcessEnv = process.env,
): Promise<KeyVaultSecretResolution> {
  const secretName = env.AIOS_KEY_VAULT_SECRET_NAME?.trim() || DEFAULT_KEY_VAULT_SECRET_NAME;
  const targetEnvVar = keyVaultTargetEnvVar(secretName, env);
  const vaultUrl = env.AZURE_KEY_VAULT_URL?.trim() || null;

  if (!vaultUrl) {
    return { source: env[targetEnvVar] ? "env" : "unset", secretName, targetEnvVar, vaultUrl };
  }

  try {
    const client = new SecretClient(vaultUrl, new DefaultAzureCredential());
    const secret = await client.getSecret(secretName);
    if (secret.value) {
      env[targetEnvVar] = secret.value;
      console.info("[worker-secrets] secret resolved from Key Vault", {
        secretName,
        targetEnvVar,
        vaultUrl,
      });
      return { source: "key_vault", secretName, targetEnvVar, vaultUrl };
    }
    console.warn("[worker-secrets] Key Vault secret was empty; falling back to environment", {
      secretName,
      targetEnvVar,
      vaultUrl,
    });
  } catch (error) {
    console.warn("[worker-secrets] Key Vault read failed; falling back to environment", {
      secretName,
      targetEnvVar,
      vaultUrl,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return { source: env[targetEnvVar] ? "env" : "unset", secretName, targetEnvVar, vaultUrl };
}
