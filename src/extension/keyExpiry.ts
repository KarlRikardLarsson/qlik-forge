import * as vscode from "vscode";
import {
  daysUntil,
  isUnauthorizedError,
  jwtExpiry,
  readStoredApiKey,
  RENEW_WITHIN_DAYS,
  SHORT_KEY_DAYS,
} from "../core/context/apiKey";
import { connectTenant, formatConnectedUser } from "../core/context/connect";
import type { QlikContext } from "../core/types";
import { askApiKey } from "./apiKeyPrompt";
import type { Session } from "./session";

const RENEW = "Renew";
const warnedShort = new Set<string>();
const remindedSoon = new Set<string>();

export async function expiryOf(context: QlikContext): Promise<Date | undefined> {
  const key = await readStoredApiKey(context.name);
  return key ? jwtExpiry(key) : undefined;
}

export async function expiryLabel(context: QlikContext): Promise<string> {
  const host = context.server ? hostOf(context.server) : "";
  const expires = await expiryOf(context);
  if (!expires) {
    return host;
  }
  const days = daysUntil(expires);
  if (days < 0) {
    return [host, "expired"].filter(Boolean).join(" · ");
  }
  return [host, `expires in ${days} day${days === 1 ? "" : "s"}`].filter(Boolean).join(" · ");
}

/** After a successful connect, warn once when the key lasts less than 90 days. */
export async function warnIfShortLived(apiKey: string, contextName: string): Promise<void> {
  const expires = jwtExpiry(apiKey);
  if (!expires) {
    return;
  }
  const days = daysUntil(expires);
  if (days >= SHORT_KEY_DAYS || warnedShort.has(contextName)) {
    return;
  }
  warnedShort.add(contextName);
  void vscode.window.showWarningMessage(
    `This Qlik key expires in ${Math.max(days, 0)} days. An admin can raise the maximum under Administration > Settings > Security > API keys.`,
  );
}

/** On activation and before commands: remind when the current key expires within 7 days, or is already gone. */
export async function remindIfExpiring(
  session: Session,
  refreshAll: () => Promise<void>,
): Promise<boolean> {
  const tenant = session.tenant();
  if (!tenant) {
    return true;
  }
  const expires = await expiryOf(tenant);
  if (!expires) {
    return true;
  }
  const days = daysUntil(expires);
  if (days > RENEW_WITHIN_DAYS) {
    return true;
  }
  if (days < 0) {
    return renewCurrentKey(session, refreshAll, "Your Qlik key has expired.");
  }
  const stamp = `${tenant.name}:${expires.toISOString().slice(0, 10)}`;
  if (remindedSoon.has(stamp)) {
    return true;
  }
  remindedSoon.add(stamp);
  const choice = await vscode.window.showWarningMessage(
    `Your Qlik key expires in ${days} day${days === 1 ? "" : "s"}.`,
    RENEW,
  );
  if (choice === RENEW) {
    return renewCurrentKey(session, refreshAll);
  }
  return true;
}

/** Reopens the API keys page, picks up a new key, and updates the same context. */
export async function renewCurrentKey(
  session: Session,
  refreshAll: () => Promise<void>,
  reason?: string,
): Promise<boolean> {
  const tenant = session.tenant();
  if (!tenant?.server) {
    return false;
  }
  if (reason) {
    const choice = await vscode.window.showWarningMessage(reason, RENEW);
    if (choice !== RENEW) {
      return false;
    }
  }
  const apiKey = await askApiKey("Renew API Key", tenant.server);
  if (!apiKey) {
    return false;
  }
  try {
    const { user } = await connectTenant(session.cli(), {
      name: tenant.name,
      tenantUrl: tenant.server,
      authMethod: "api-key",
      apiKey,
      replace: true,
    });
    await warnIfShortLived(apiKey, tenant.name);
    await refreshAll();
    void vscode.window.showInformationMessage(`Connected as ${user.name || formatConnectedUser(user)}`);
    return true;
  } catch (error) {
    session.showError(error);
    return false;
  }
}

export async function offerRenewOnUnauthorized(
  session: Session,
  refreshAll: () => Promise<void>,
  error: unknown,
): Promise<boolean> {
  if (!isUnauthorizedError(error) || !session.tenant()) {
    return false;
  }
  return renewCurrentKey(session, refreshAll, "Qlik Cloud rejected the current key.");
}

function hostOf(server: string): string {
  try {
    return new URL(server).host;
  } catch {
    return server;
  }
}
