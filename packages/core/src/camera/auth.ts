import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import type { CameraAccount } from "./process.js";

const require = createRequire(import.meta.url);

export function cameraAuthDir(): string {
  return process.env.HOPPER_CAMERA_AUTH_DIR ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "hopper", "camera");
}

const OPTS = () => {
  const { Titles } = require("prismarine-auth");
  return { flow: "live", authTitle: Titles.MinecraftNintendoSwitch, deviceType: "Nintendo" };
};

const OWNS = /^(product_minecraft|game_minecraft)$/;

/** Interactive Microsoft device-code login; stores tokens in the auth dir. */
export async function cameraLogin(onCode: (url: string, code: string) => void): Promise<CameraAccount> {
  const { Authflow } = require("prismarine-auth");
  const dir = cameraAuthDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const flow = new Authflow("hopper-camera", dir, OPTS(), (res: any) => onCode(res.verification_uri, res.user_code));
  return fetchAccount(flow);
}

async function fetchAccount(flow: any): Promise<CameraAccount> {
  const r = await flow.getMinecraftJavaToken({ fetchProfile: true, fetchEntitlements: true });
  const owns = (r.entitlements?.items ?? []).some((i: any) => OWNS.test(i.name));
  if (!owns) throw new Error("this Microsoft account does not own Minecraft: Java Edition");
  if (!r.profile?.name) throw new Error("this Microsoft account has no Minecraft profile yet; start the game once to create one");
  return { name: r.profile.name, uuid: r.profile.id, token: r.token };
}

/** The logged-in account, without prompting. Null when nobody logged in or the tokens can't be refreshed. */
export async function cameraAccount(): Promise<CameraAccount | null> {
  const fromEnv = process.env.HOPPER_CAMERA_ACCOUNT;
  if (fromEnv) {
    try {
      const a = JSON.parse(fromEnv);
      if (a.name && a.uuid && a.token) return a;
    } catch {
      return null;
    }
  }
  const dir = cameraAuthDir();
  if (!existsSync(dir) || !readdirSync(dir).some((f) => f.endsWith(".json"))) return null;
  const { Authflow } = require("prismarine-auth");
  const flow = new Authflow("hopper-camera", dir, OPTS(), () => {
    throw new Error("camera login expired; run hopper camera login");
  });
  try {
    return await fetchAccount(flow);
  } catch (e) {
    process.stderr.write(`camera: ${(e as Error).message}\n`);
    return null;
  }
}

export function hasCameraLogin(): boolean {
  if (process.env.HOPPER_CAMERA_ACCOUNT) return true;
  const dir = cameraAuthDir();
  return existsSync(dir) && readdirSync(dir).some((f) => f.endsWith(".json") && readFileSync(join(dir, f), "utf8").length > 2);
}
