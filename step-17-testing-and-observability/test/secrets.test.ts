import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  connectionSecretValues,
  redactErrorMessage,
  redactSecrets,
  safeErrorForLog,
  secretValuesFromEnv,
} from "../src/redaction";
import { callTool, createUser, mintToken } from "./helpers";

describe("secret redaction", () => {
  it("removes exact secret values and credential-shaped strings", () => {
    const exact = "exact-secret-value-1234567890";
    const url = "postgresql://stockroom_app:s3cretPass%21@db.example.com/neondb";
    const text = [
      `value=${exact}`,
      `db ${url}`,
      "Authorization: Bearer abc.def-ghi_123456",
      `secret=whsec_${btoa("a".repeat(32))}`,
      "password=hunter2",
      "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature123",
    ].join("\n");

    const redacted = redactSecrets(text, [exact, ...connectionSecretValues(url)]);
    expect(redacted).not.toContain(exact);
    expect(redacted).not.toContain("s3cretPass");
    expect(redacted).not.toContain("abc.def-ghi_123456");
    expect(redacted).not.toContain("whsec_");
    expect(redacted).not.toContain("hunter2");
    expect(redacted).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(redacted).toContain("[REDACTED]");
  });

  it("keeps database errors to a safe code and redacts error text", () => {
    expect(
      safeErrorForLog({
        code: "28P01",
        message: "password authentication failed for postgresql://u:p@host/db",
      }),
    ).toBe("database error 28P01");

    const secret = "another-secret-value-987654321";
    const logged = safeErrorForLog(
      new Error(`request failed with token=${secret}`),
      [secret],
    );
    expect(logged).not.toContain(secret);
    expect(redactErrorMessage(new Error(`Bearer abcdefghijklmnop`))).toBe(
      "Bearer [REDACTED]",
    );

    const fromEnv = secretValuesFromEnv({
      BETTER_AUTH_SECRET: "env-secret-value-1234567890",
      DEV_DATABASE_URL: "postgresql://owner:ownersecret@host/db",
    });
    expect(fromEnv).toContain("env-secret-value-1234567890");
    expect(fromEnv).toContain("ownersecret");
  });

  it("never returns a Worker secret or confirmation key in tool results", async () => {
    const user = await createUser("Secret Result Check");
    const token = await mintToken(user);
    const response = await callTool(token, "clear_draft", {});
    expect(response.body.result.isError).toBeUndefined();

    const resultText = JSON.stringify(response.body.result);
    const secrets = [
      env.BETTER_AUTH_SECRET,
      env.REQUEST_STATE_SECRET,
    ].filter((value): value is string => typeof value === "string" && value.length > 0);
    expect(secrets.length).toBeGreaterThan(0);
    for (const secret of secrets) {
      expect(resultText).not.toContain(secret);
    }
    // The fallback confirmation token is a sealed value, not the HMAC key.
    expect(resultText).toContain("confirmationToken");
  });
});
