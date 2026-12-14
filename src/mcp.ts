import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
export function seal(data: Buffer, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([Buffer.from("RAL1"), iv, cipher.getAuthTag(), encrypted]);
}
export function unseal(data: Buffer, key: Buffer): Buffer {
  if (data.subarray(0, 4).toString() !== "RAL1") throw new Error("Invalid encrypted data format");
  const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(4, 16));
  cipher.setAuthTag(data.subarray(16, 32));
  return Buffer.concat([cipher.update(data.subarray(32)), cipher.final()]);
}
const origin = (s: HilanSecrets) => `https://${s.employer}.hilan.co.il`;
export const hilanPins = {
  shaon: "c1737101901ec63ae1d625e83497d58d538e0f39",
  documents: "981219ab8cc31fe3ad2dc1aab6630e2989ed68d3",
};
export interface HilanMonitorReview {
  date?: string;
  covered: boolean;
  kind: "none" | "proposal" | "unknown";
  delivery?: string;
  error?: boolean;
  excludeDate?: (date: string, signal: AbortSignal) => Promise<boolean>;
}
export interface HilanBackend {
  close?(): Promise<void>;
  call(
    provider: "shaon" | "documents",
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown>;
}
interface HilanSecrets {
  employer: string;
  employee: string;
  password: string;
  masterKey: string;
  dbKey: string;
}
function credentialsKeyFile(dataDir: string): string {
  const filename = process.env.HILAN_CREDENTIAL_KEY;
  if (!filename || !path.isAbsolute(filename)) throw Error("Set a separate absolute Hilan credential key path");
  if (path.resolve(filename).startsWith(path.resolve(dataDir) + path.sep)) throw Error("Hilan key must be stored outside the state directory");
  return filename;
}
function readProviderKey(dataDir: string): Buffer {
  const keyFile = credentialsKeyFile(dataDir);
  const attrs = lstatSync(keyFile);
  if (!attrs.isFile() || (attrs.mode & 0o077) !== 0 || attrs.size !== 32)
    throw Error("Use a private 32-byte Hilan credential key file");
  return readFileSync(keyFile);
}
export function saveHilanSecrets(
  dataDir: string,
  employee: string,
  // The private setup CLI supplies this; model requests never accept credentials.
  password: string,
  employer: string,
): void {
  if (!/^\d{1,20}$/.test(employee) || !password || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(employer))
    throw Error("Employee number and password are required");
  const dir = path.join(dataDir, "hilan");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const keyFile = credentialsKeyFile(dataDir);
  const credentialFile = path.join(dir, "credentials.enc");
  const existing = existsSync(credentialFile);
  if (!existsSync(keyFile)) {
    if (existing) throw Error("Original Hilan credential key missing. Restore it from backup.");
    mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
    writeFileSync(keyFile, randomBytes(32), { mode: 0o600, flag: "wx" });
  }
  const old = existing ? readHilanSecrets(dataDir) : undefined;
  if (old && (old.employee !== employee || old.employer !== employer))
    throw Error("Changing the Hilan employee requires a separate account migration");
  const secrets: HilanSecrets = {
    employee,
    employer,
    password,
    masterKey: old?.masterKey ?? randomBytes(32).toString("base64"),
    dbKey: old?.dbKey ?? randomBytes(32).toString("base64"),
  };
  const tmp = path.join(dir, "credentials.tmp");
  writeFileSync(tmp, seal(Buffer.from(JSON.stringify(secrets)), readProviderKey(dataDir)), {
    mode: 0o600,
  });
  renameSync(tmp, path.join(dir, "credentials.enc"));
  const configDir = path.join(dir, "shaon");
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  writeFileSync(
    path.join(configDir, "config.toml"),
    `subdomain = "${employer}"\nusername = "${employee}"\n`,
    { mode: 0o600 },
  );
}
export function readHilanSecrets(dataDir: string): HilanSecrets {
  const dir = path.join(dataDir, "hilan");
  return JSON.parse(
    unseal(
      readFileSync(path.join(dir, "credentials.enc")),
      readProviderKey(dataDir),
    ).toString(),
  ) as HilanSecrets;
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Unexpected Hilan response");
  return value as Record<string, unknown>;
}
function text(value: unknown, re: RegExp, label: string): string {
  if (typeof value !== "string" || !re.test(value)) throw Error(`Invalid ${label}`);
  return value;
}
function date(value: unknown): string {
  const v = text(value, /^\d{4}-\d{2}-\d{2}$/, "date");
  if (new Date(v + "T12:00:00Z").toISOString().slice(0, 10) !== v) throw Error("Invalid date");
  return v;
}
function today(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jerusalem",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
function month(value: unknown): string {
  return text(value, /^\d{4}-(0[1-9]|1[0-2])$/, "month");
}
const addCodes = new Set([
  "add_pre_validation",
  "add_pre_bootstrap",
  "add_pre_selection",
  "add_pre_identity",
  "add_pre_snapshot",
  "add_pre_stale",
  "add_pre_fields",
  "add_pre_save_control",
  "add_pre_row_shape",
  "add_pre_type",
  "add_pre_form_state",
  "add_pre_dirty",

  "add_post_save",
  "add_post_readback",
  "add_post_verify",
  "add_reconcile_required",
]);
const updateCodes = new Set([
  "update_pre_bootstrap","update_pre_selection","update_pre_identity","update_pre_snapshot",
  "update_pre_stale","update_pre_row","update_pre_form","update_pre_type",
  "update_post_save","update_post_rejected",
]);
export class HilanWriteError extends Error {
  readonly code: string;
  constructor(code: string, auth = false) {
    super(auth ? "Hilan login paused" : code);
    this.code = code;
  }
}
export function isNoSaveError(error: unknown): boolean {
  return error instanceof HilanWriteError &&
    ((addCodes.has(error.code) && error.code.startsWith("add_pre_")) ||
     (updateCodes.has(error.code) && error.code.startsWith("update_pre_")));
}
export class HilanMcp implements HilanBackend {
  private idleDocuments?: { client: Client; generation: string; timer: NodeJS.Timeout };

  async close(): Promise<void> {
    const idle = this.idleDocuments;
    delete this.idleDocuments;
    if (idle) {
      clearTimeout(idle.timer);
      await idle.client.close().catch(() => {});
    }
  }

  private readonly dataDir: string;
  constructor(dataDir: string) { this.dataDir = dataDir; }
  async call(
    provider: "shaon" | "documents",
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const dir = path.join(this.dataDir, "hilan");
    const toolsDir = process.env.HILAN_TOOLS ?? path.join(dir, "tools");
    const credentialFile = path.join(dir, "credentials.enc");
    const encrypted = readFileSync(credentialFile);
    const generation = createHash("sha256").update(encrypted).digest("hex");
    const secrets = JSON.parse(
      unseal(encrypted, readProviderKey(this.dataDir)).toString(),
    ) as HilanSecrets;
    const breaker = path.join(dir, `${provider}-auth-block.json`);
    if (
      existsSync(breaker) &&
      record(JSON.parse(readFileSync(breaker, "utf8"))).generation === generation
    )
      throw Error("Hilan login paused. Run private credential setup to resume.");
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: process.env.HOME ?? "",
      LANG: "C.UTF-8",
      TZ: "Asia/Jerusalem",
      XDG_DATA_HOME: path.join(dir, "data"),
      SHAON_CONFIG_DIR: path.join(dir, "shaon"),
      ...(process.env.PLAYWRIGHT_BROWSERS_PATH ? { PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH } : {}),
    };
    if (provider === "shaon")
      Object.assign(env, { SHAON_PASSWORD: secrets.password, SHAON_MASTER_KEY: secrets.masterKey });
    else Object.assign(env, { HILAN_DB_KEY: secrets.dbKey, COMPANY_URL: origin(secrets) });
    const transport = new StdioClientTransport({
      command: provider === "shaon" ? path.join(toolsDir, "shaon") : process.execPath,
      args:
        provider === "shaon"
          ? ["serve"]
          : [path.join(toolsDir, "documents", "dist", "cli", "index.js")],
      env,
      stderr: "ignore",
      maxBufferSize: 4 * 1024 * 1024,
    });
    const idle = provider === "documents" ? this.idleDocuments : undefined;
    if (idle) {
      clearTimeout(idle.timer);
      delete this.idleDocuments;
      if (idle.generation !== generation) await idle.client.close().catch(() => {});
    }
    const warmed = idle?.generation === generation;
    const client = warmed ? idle.client : new Client({ name: "hilan-telegram-bot", version: "1.0.0" });
    let reusable = false;
    let diagnosticCode: string | undefined;
    let addCode: string | undefined;
    let updateCode: string | undefined;
    try {
      signal?.throwIfAborted();
      if (!warmed)
        await client.connect(transport, { timeout: 30_000, ...(signal ? { signal } : {}) });
      const r = await client.callTool({ name: tool, arguments: args }, undefined, {
        timeout: 90_000,
        ...(signal ? { signal } : {}),
      });
      const blocks = r.content as { type: string; text?: string }[];
      const raw = JSON.parse(
        blocks
          .filter((b) => b.type === "text")
          .map((b) => b.text ?? "")
          .join("\n"),
      ) as unknown;
      const obj = record(raw);
      if (r.isError || obj.error || obj.success === false) {
        const code =
          obj.error && typeof obj.error === "object"
            ? (obj.error as Record<string, unknown>).code
            : undefined;
        if (
          (tool === "shaon_add" || tool === "shaon_add_preflight") &&
          typeof code === "string" &&
          addCodes.has(code)
        )
          addCode = code;
        if ((tool === "shaon_update_type" || tool === "shaon_update_times") && typeof code === "string" && updateCodes.has(code))
          updateCode = code;
        if (
          tool === "shaon_day_diagnostic" &&
          typeof code === "string" &&
          [
            "diagnostic_bootstrap",
            "diagnostic_selection",
            "diagnostic_parse",
            "diagnostic_asset_page",
            "diagnostic_asset_fetch",
            "diagnostic_bounds",
          ].includes(code)
        )
          diagnosticCode = code;
        throw Error(JSON.stringify(obj.error ?? obj));
      }
      if (!encrypted.equals(readFileSync(credentialFile))) throw Error("Credentials changed");
      reusable = provider === "documents";
      return obj.data ?? obj;
    } catch (error) {
      if (
        /captcha|otp|one.time.code|password|login failed|authentication|temporary login error|forbidden|HTTP 403|user_nm/i.test(
          String(error),
        )
      ) {
        writeFileSync(breaker, JSON.stringify({ generation }), { mode: 0o600 });
        if (addCode) throw new HilanWriteError(addCode, true);
        if (updateCode) throw new HilanWriteError(updateCode, true);
        // eslint-disable-next-line preserve-caught-error -- Provider errors can contain login fields or session headers.
        throw Error("Hilan login paused. Run private credential setup to resume.");
      }
      if (addCode) throw new HilanWriteError(addCode);
      if (updateCode) throw new HilanWriteError(updateCode);
      if (diagnosticCode)
        // eslint-disable-next-line preserve-caught-error -- Only a fixed allowlisted stage code crosses this boundary.
        throw Error(`Hilan selected-day diagnostic failed: ${diagnosticCode}`);
      // eslint-disable-next-line preserve-caught-error -- Never return raw provider errors to a model or routine log.
      throw Error(
        "Hilan backend unavailable or rejected the request. Check login and provider compatibility.",
      );
    } finally {
      if (reusable) {
        await this.close();
        const timer = setTimeout(() => {
          if (this.idleDocuments?.client === client) void this.close();
        }, 60_000).unref();
        this.idleDocuments = { client, generation, timer };
      } else {
        await client.close().catch(() => {});
        if (!warmed) await transport.close().catch(() => {});
      }
    }
  }
}
