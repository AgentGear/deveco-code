/*
 * Copyright (c) 2026 Huawei Device Co., Ltd.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import fs from "fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "path"
import { findDevEcoHome } from "./env"
import { DEVECO_API_URL, getTaskDefaultModelMap } from "@/plugin/deveco-models"
import { devecoAuth, ACCESS_TOKEN_EXPIRES_MS } from "@/plugin/deveco"

function addon() {
  const execDir = path.dirname(process.execPath)
  // 1. vendor directory (npm / production mode)
  const vendorMarker = path.join(execDir, "..", "vendor", "mcp-bridge-native", "package.json")
  if (fs.existsSync(vendorMarker)) {
    const r = createRequire(vendorMarker)
    return r("./napi_bridge.node") as typeof import("@deveco-codegenie/mcp-bridge")
  }
  // 2. next to binary (legacy standalone mode)
  const legacyMarker = path.join(execDir, "mcp-bridge-native", "package.json")
  if (fs.existsSync(legacyMarker)) {
    const r = createRequire(legacyMarker)
    return r("./napi_bridge.node") as typeof import("@deveco-codegenie/mcp-bridge")
  }
  // 3. node_modules (dev mode)
  return createRequire(import.meta.url)("@deveco-codegenie/mcp-bridge")
}

// Load the native bridge lazily, on first use. There is no Linux build of
// @deveco-codegenie/mcp-bridge yet, so importing this module must not fail:
// the CLI has to start on Linux and only UI verification (which needs the
// bridge) reports the missing native module.
let cachedBridge: typeof import("@deveco-codegenie/mcp-bridge") | undefined
function bridge(): typeof import("@deveco-codegenie/mcp-bridge") {
  if (cachedBridge) return cachedBridge
  let loaded: typeof import("@deveco-codegenie/mcp-bridge")
  try {
    loaded = addon()
  } catch (error) {
    throw new Error(
      `The HarmonyOS UI verification bridge (@deveco-codegenie/mcp-bridge) is not available on this platform (${process.platform}/${process.arch}). ` +
        `It currently ships for macOS and Windows only; all other DevEco Code features work without it.`,
      { cause: error },
    )
  }
  cachedBridge = loaded
  return loaded
}

let gate: Promise<void> = Promise.resolve()
let bound = ""

export async function resolveUIVerifyParams(worktree: string) {
  try {
    const { Effect } = await import("effect")
    const { AppRuntime } = await import("@/effect/app-runtime")
    const { Config } = await import("@/config/config")
    const { Provider } = await import("@/provider/provider")
    const { InstanceStore } = await import("@/project/instance-store")
    const result = await AppRuntime.runPromise(
      InstanceStore.Service.use((store) =>
        store.provide({ directory: worktree }, Effect.gen(function* () {
          const config = yield* Config.Service
          const cfg = yield* config.get()
          const modelStr = cfg.agent?.["ui_verification"]?.model
          if (!modelStr) {
            return null as unknown as { baseURL: string | null; apiKey: string | null; modelName: string | null }
          }
          const { providerID, modelID } = Provider.parseModel(modelStr)
          const svc = yield* Provider.Service
          const provider = yield* svc.getProvider(providerID).pipe(Effect.catch(() => Effect.succeed(null)))
          const model = yield* svc.getModel(providerID, modelID).pipe(Effect.catch(() => Effect.succeed(null)))
          if (provider && model) {
            const baseURL = (provider.options?.baseURL as string | undefined) ?? model.api.url ?? null
            const apiKey = provider.key ?? (provider.options?.apiKey as string | undefined) ?? null
            const modelName = model.api.id ?? null
            return { baseURL, apiKey, modelName }
          }
          return null as unknown as { baseURL: string | null; apiKey: string | null; modelName: string | null }
        }))
      )
    )
    if (result) { return result }
  } catch {}

  // fallback 1: 环境变量
  if (process.env.UI_VERIFY_BASE_URL && process.env.UI_VERIFY_API_KEY && process.env.UI_VERIFY_MODEL_NAME) {
    return {
      baseURL: process.env.UI_VERIFY_BASE_URL ?? null,
      apiKey: process.env.UI_VERIFY_API_KEY ?? null,
      modelName: process.env.UI_VERIFY_MODEL_NAME ?? null,
    }
  }

  // fallback 2: deveco 登录态内置模型
  try {
    const { Effect } = await import("effect")
    const { AppRuntime } = await import("@/effect/app-runtime")
    const { Auth } = await import("@/auth")
    const getAuth = () => AppRuntime.runPromise(Effect.gen(function* () { const svc = yield* Auth.Service; return yield* svc.get("deveco") })).catch(() => undefined)
    let auth = await getAuth()
    if (auth instanceof Auth.Oauth && auth.access) {
      if (!auth.access || auth.expires < Date.now()) {
        const tokens = await devecoAuth.refreshToken()
        if (tokens) {
          await AppRuntime.runPromise(Effect.gen(function* () {
            const svc = yield* Auth.Service
            yield* svc.set("deveco", new Auth.Oauth({
              type: "oauth",
              access: tokens.accessToken,
              refresh: tokens.refreshToken,
              expires: Date.now() + ACCESS_TOKEN_EXPIRES_MS,
            }))
          }))
          auth = await getAuth()
        }
      }
      if (auth instanceof Auth.Oauth && auth.access && auth.expires > Date.now()) {
        return {
          baseURL: DEVECO_API_URL + "/no-stream",
          apiKey: auth.access,
          modelName: getTaskDefaultModelMap()["ui_verification"] ?? "Qwen3_VL_235B_A22B_Instruct",
        }
      }
    }
  } catch {}

  return {
    baseURL: null,
    apiKey: null,
    modelName: null,
  }
}

async function runInit(worktree: string) {
  const devecoHome = await findDevEcoHome()
  if (!devecoHome) {
    throw new Error(
      "DevEco Studio or the HarmonyOS Command Line Tools not found. Please set DEVECO_HOME (or DEVECO_CLI_CLT_PATH on Linux) to your installation directory.",
    )
  }
  const logDir = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share', 'deveco'), 'log', 'deveco-mcp')
  fs.mkdirSync(logDir, { recursive: true })
  const { baseURL, apiKey, modelName } = await resolveUIVerifyParams(worktree)
  const { Effect } = await import("effect")
  const { AppRuntime } = await import("@/effect/app-runtime")
  await AppRuntime.runPromise(Effect.logInfo("ui_verification model", { service: "harmony-napi", baseURL, modelName }))
  await bridge().init(logDir, worktree, devecoHome, baseURL, apiKey, modelName)
}

/** Re-runs native bridge init when worktree changes or deveco token expires. */
export async function ensureInitialized(worktree: string): Promise<void> {
  gate = gate.then(async () => {
    if (bound === worktree) {
      const { Effect } = await import("effect")
      const { AppRuntime } = await import("@/effect/app-runtime")
      const { Auth } = await import("@/auth")
      const auth = await AppRuntime.runPromise(Effect.gen(function* () { const svc = yield* Auth.Service; return yield* svc.get("deveco") })).catch(() => undefined)
      if (!(auth instanceof Auth.Oauth) || auth.expires > Date.now()) return
    }
    bound = worktree
    await runInit(worktree)
  })
  await gate
}

export async function callHarmonyNapiTool(params: {
  worktree: string
  toolName: string
  args: Record<string, unknown>
}): Promise<unknown> {
  await ensureInitialized(params.worktree)
  const resultJson = await bridge().callTool(params.toolName, JSON.stringify(params.args))
  return JSON.parse(resultJson)
}

export async function listTools(worktree: string): Promise<unknown> {
  await ensureInitialized(worktree)
  return JSON.parse(bridge().listTools())
}

export async function callTool(
  worktree: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  return callHarmonyNapiTool({ worktree, toolName, args })
}

export async function napiBridgeStop(): Promise<void> {
  try {
    await cachedBridge?.stop?.();
  } catch (error) {

  }
}
